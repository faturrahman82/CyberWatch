import { createHash, randomBytes } from 'node:crypto'
import { ulid } from 'ulid'
import { z } from 'zod'
import { prisma } from '../db.js'
import { Prisma } from '../generated/prisma/client.js'
import type { ApiRouteContext } from './context.js'
import type { Express, NextFunction, Request, Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { evaluateServiceProbe, serviceHealth, serviceProbes } from '../service-monitoring.js'
import { evaluateTrafficWindow } from '../traffic-detection.js'
import { evaluatePasswordSpray, pseudonymizeSource } from '../security-detection.js'

type AgentRequest = Request & { agent?: { id: bigint; assetId: bigint; publicId: string } }
const agentIngestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 1800,
  keyGenerator: (req) => (req as AgentRequest).agent?.id.toString() ?? 'unauthenticated',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})
const customProbeKey = z.string().regex(/^tcp_[a-z0-9_]{1,48}$/);

export function registerInfrastructureRoutes(app: Express, context: ApiRouteContext) {
  const { auth, roles, data, problem, validate, audit, pathParam, scope, freshness, staleSeconds } = context;

  const serviceMaxAgeMs = staleSeconds * 2 * 1000;
  const describeService = (service: Parameters<typeof serviceHealth>[0] & { checks: { observedAt: Date; result: string; latencyMs: number | null }[] }) => {
    const { status, lastKnown } = serviceHealth(service, Date.now(), serviceMaxAgeMs);
    const latest = service.checks[0];
    return { status, lastKnown, checkedAt: (service.probeObservedAt ?? latest?.observedAt)?.toISOString() ?? null, latencyMs: latest?.latencyMs ?? null };
  };

  app.get("/api/v1/overview", auth, async (req, res) => {
    const environment = await scope(req);
    if (!environment) return data(res, { environment: null, source: null, total_assets: 0, online_agents: 0, total_agents: 0, stale_agents: 0, offline_agents: 0, unknown_agents: 0, critical_alerts: 0, open_incidents: 0, active_rules: 0, metrics: [], availability: null, coverage: 0, demo: false, last_updated_at: null });
    const now = Date.now();
    const [assets, agents, alerts, incidents, metrics, rulesCount] = await Promise.all([
      prisma.asset.count({ where: { environmentId: environment.id, archivedAt: null } }),
      prisma.agent.findMany({ where: { asset: { environmentId: environment.id, archivedAt: null }, revokedAt: null }, select: { lastFreshHeartbeatAt: true, createdAt: true } }),
      prisma.alert.count({ where: { environmentId: environment.id, severity: { in: ["high", "critical"] }, conditionState: "active", triageStatus: { notIn: ["dismissed", "resolved"] } } }),
      prisma.incident.count({ where: { environmentId: environment.id, status: { notIn: ["closed", "resolved"] } } }),
      prisma.$queryRaw<Array<{ bucket_at: Date; last_observed_at: Date; cpu: Prisma.Decimal | null; ram: Prisma.Decimal | null; disk: Prisma.Decimal | null; sample_count: bigint }>>`
        SELECT FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(m.observed_at) / 300) * 300) AS bucket_at,
               MAX(m.observed_at) AS last_observed_at,
               AVG(m.cpu_pct) AS cpu, AVG(m.ram_pct) AS ram, AVG(m.disk_pct) AS disk,
               COUNT(*) AS sample_count
        FROM server_metrics m INNER JOIN assets a ON a.id = m.asset_id
        WHERE a.environment_id = ${environment.id} AND a.archived_at IS NULL
          AND m.observed_at >= ${new Date(now - 12 * 60 * 60 * 1000)}
        GROUP BY bucket_at ORDER BY bucket_at ASC LIMIT 145
      `,
      prisma.detectionRule.count({ where: { enabled: true } }),
    ]);
    const states = agents.map((agent) => freshness(agent.lastFreshHeartbeatAt));
    const online = states.filter((state) => state === "fresh").length;
    const byBucket = new Map(metrics.map((point) => [point.bucket_at.getTime(), point]));
    const firstBucket = Math.floor((now - 12 * 60 * 60 * 1000) / 300_000) * 300_000;
    const chart = Array.from({ length: 145 }, (_, index) => {
      const timestamp = firstBucket + index * 300_000;
      const point = byBucket.get(timestamp);
      return { at: new Date(timestamp).toISOString(), cpu: point?.cpu === null || point?.cpu === undefined ? null : Number(point.cpu), memory: point?.ram === null || point?.ram === undefined ? null : Number(point.ram), disk: point?.disk === null || point?.disk === undefined ? null : Number(point.disk), samples: point ? Number(point.sample_count) : 0 };
    });
    data(res, { environment: environment.publicId, environment_name: environment.name, source: environment.source, demo: environment.source === "demo", total_assets: assets, online_agents: online, total_agents: agents.length, unknown_agents: states.filter((state) => state === "unknown").length, stale_agents: states.filter((state) => state === "stale").length, offline_agents: states.filter((state) => state === "offline").length, critical_alerts: alerts, open_incidents: incidents, active_rules: rulesCount, availability: agents.length ? Number(((online / agents.length) * 100).toFixed(1)) : null, coverage: agents.length ? Math.round((agents.filter((agent) => agent.lastFreshHeartbeatAt).length / agents.length) * 100) : 0, last_updated_at: metrics.at(-1)?.last_observed_at.toISOString() ?? null, metrics: chart, generated_at: new Date(now).toISOString() });
  });

  app.get("/api/v1/monitoring/traffic", auth, async (req, res) => {
    const environment = await scope(req);
    if (!environment) return data(res, { points: [], requests: null, errors: null, minutes: 0, last_received_at: null });
    const end = Math.floor(Date.now() / 60_000) * 60_000;
    const start = end - 3_600_000;
    const rows = await prisma.trafficWindow.groupBy({
      by: ["windowStart"],
      where: { asset: { environmentId: environment.id, archivedAt: null }, windowStart: { gte: new Date(start), lt: new Date(end) } },
      _sum: { requestCount: true, error5xxCount: true },
      _max: { receivedAt: true },
    });
    const byMinute = new Map(rows.map((row) => [row.windowStart.getTime(), row]));
    const points = Array.from({ length: 60 }, (_, index) => {
      const timestamp = start + index * 60_000;
      const row = byMinute.get(timestamp);
      return { at: new Date(timestamp).toISOString(), requests: row?._sum.requestCount ?? null, errors: row?._sum.error5xxCount ?? null };
    });
    const lastReceived = Math.max(0, ...rows.map((row) => row._max.receivedAt?.getTime() ?? 0));
    data(res, {
      points, minutes: rows.length,
      requests: rows.length ? rows.reduce((total, row) => total + (row._sum.requestCount ?? 0), 0) : null,
      errors: rows.length ? rows.reduce((total, row) => total + (row._sum.error5xxCount ?? 0), 0) : null,
      last_received_at: lastReceived ? new Date(lastReceived).toISOString() : null,
    });
  });

  app.get("/api/v1/monitoring/websites", auth, async (req, res) => {
    const environment = await scope(req);
    if (!environment) return data(res, []);
    const assets = await prisma.asset.findMany({
      where: { environmentId: environment.id, archivedAt: null },
      select: { id: true, publicId: true, name: true },
    });
    const now = Date.now();
    const assetIds = assets.map((asset) => asset.id);
    const [sources, counts] = await Promise.all([
      prisma.trafficWindow.groupBy({
        by: ["assetId", "website"], where: { assetId: { in: assetIds } }, _max: { receivedAt: true },
      }),
      prisma.trafficWindow.groupBy({
        by: ["assetId", "website"],
        where: { assetId: { in: assetIds }, windowStart: { gte: new Date(Math.floor(now / 60_000) * 60_000 - 3_600_000) } },
        _sum: { requestCount: true, error5xxCount: true }, _count: true,
      }),
    ]);
    const byAsset = new Map(assets.map((asset) => [asset.id, asset]));
    const bySource = new Map(counts.map((row) => [`${row.assetId}:${row.website}`, row]));
    data(res, sources.map((row) => {
      const asset = byAsset.get(row.assetId)!;
      const count = bySource.get(`${row.assetId}:${row.website}`);
      const receivedAt = row._max.receivedAt!;
      return {
        asset_id: asset.publicId, server: asset.name, website: row.website || null,
        status: now - receivedAt.getTime() <= 180_000 ? "online" : "stale",
        received_at: receivedAt.toISOString(), windows: count?._count ?? 0,
        requests: count?._sum.requestCount ?? null, errors: count?._sum.error5xxCount ?? null,
      };
    }).sort((a, b) => a.server.localeCompare(b.server) || (a.website ?? "").localeCompare(b.website ?? "")));
  });

  app.get("/api/v1/monitoring", auth, async (req, res) => {
    const environment = await scope(req);
    if (!environment) return data(res, []);
    const assets = await prisma.asset.findMany({ where: { environmentId: environment.id, archivedAt: null }, include: { agents: { orderBy: { createdAt: "desc" }, take: 1 }, services: { where: { active: true }, include: { checks: { orderBy: [{ observedAt: "desc" }, { id: "asc" }], take: 1 } } }, metrics: { orderBy: { observedAt: "desc" }, take: 1 } }, orderBy: { name: "asc" } });
    data(res, assets.map((asset) => {
      const agent = asset.agents[0]; const metric = asset.metrics[0];
      return { id: asset.publicId, name: asset.name, external_monitor_key: asset.externalMonitorKey, type: asset.type, criticality: asset.criticality, agent_status: freshness(agent?.lastFreshHeartbeatAt), agent_seen_at: agent?.lastFreshHeartbeatAt?.toISOString() ?? null, cpu_pct: metric?.cpuPct == null ? null : Number(metric.cpuPct), ram_pct: metric?.ramPct == null ? null : Number(metric.ramPct), disk_pct: metric?.diskPct == null ? null : Number(metric.diskPct), metric_at: metric?.observedAt.toISOString() ?? null, services: asset.services.map((service) => {
        const { status, lastKnown, checkedAt, latencyMs } = describeService(service);
        return { id: service.publicId, name: service.name, status, last_known_status: lastKnown, checked_at: checkedAt, latency_ms: latencyMs };
      }) };
    }));
  });

  const assetInput = z.object({ name: z.string().trim().min(2).max(120), type: z.enum(["server", "database", "network", "application", "backup"]), criticality: z.enum(["low", "medium", "high", "critical"]), location: z.string().trim().max(120).optional(), environment_id: z.string().length(26) });
  app.get("/api/v1/assets", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return data(res, [], 200, { page: 1, page_size: 25, total: 0 });
    const page = Math.max(1, Number(req.query.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size) || 25));
    const term = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const type = typeof req.query.type === "string" && ["server", "database", "network", "application", "backup"].includes(req.query.type) ? req.query.type : undefined;
    const criticality = typeof req.query.criticality === "string" && ["low", "medium", "high", "critical"].includes(req.query.criticality) ? req.query.criticality : undefined;
    const where: Prisma.AssetWhereInput = { environmentId: environment.id, archivedAt: null, ...(term ? { name: { contains: term } } : {}), ...(type ? { type } : {}), ...(criticality ? { criticality } : {}) };
    const [items, total] = await Promise.all([prisma.asset.findMany({ where, include: { agents: { orderBy: { createdAt: "desc" }, take: 1 }, services: { where: { active: true } } }, orderBy: { name: "asc" }, skip: (page - 1) * pageSize, take: pageSize }), prisma.asset.count({ where })]);
    data(res, items.map((asset) => ({ id: asset.publicId, name: asset.name, external_monitor_key: asset.externalMonitorKey, type: asset.type, criticality: asset.criticality, location: asset.location, agent_status: freshness(asset.agents[0]?.lastFreshHeartbeatAt), agent_seen_at: asset.agents[0]?.lastFreshHeartbeatAt?.toISOString() ?? null, services: asset.services.length, updated_at: asset.updatedAt.toISOString() })), 200, { page, page_size: pageSize, total, environment_id: environment.publicId, source: environment.source });
  });
  app.post("/api/v1/assets", auth, roles("ADM"), async (req, res) => {
    const input = validate(assetInput, req.body, res); if (!input) return;
    const environment = await prisma.environment.findUnique({ where: { publicId: input.environment_id } });
    if (!environment || environment.source !== "live") return problem(res, 422, "INVALID_ENVIRONMENT", "Aset operasional hanya dapat dibuat pada lingkungan lab aktif.");
    const asset = await prisma.$transaction(async (tx) => {
      const created = await tx.asset.create({ data: { publicId: ulid(), environmentId: environment.id, name: input.name, type: input.type, criticality: input.criticality, location: input.location } });
      await audit(tx, req, "asset.created", "asset", created.publicId);
      return created;
    });
    data(res, asset, 201);
  });
  app.post("/api/v1/assets/:id/services", auth, roles("ADM"), async (req, res) => {
    const input = validate(z.object({ name: z.string().trim().min(2).max(120), probe_config_key: customProbeKey }).strict(), req.body, res);
    if (!input) return;
    const asset = await prisma.asset.findFirst({
      where: { publicId: pathParam(req, "id"), archivedAt: null, environment: { active: true, source: "live" } },
    });
    if (!asset) return problem(res, 404, "NOT_FOUND", "Aset live tidak ditemukan.");
    const service = await prisma.$transaction(async (tx) => {
      const active = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM assets WHERE id = ${asset.id} AND archived_at IS NULL FOR UPDATE`;
      if (!active.length) return null;
      const saved = await tx.service.create({ data: {
        publicId: ulid(), assetId: asset.id, name: input.name, probeConfigKey: input.probe_config_key,
      } });
      await audit(tx, req, "service.created", "service", saved.publicId);
      return saved;
    });
    if (!service) return problem(res, 404, "NOT_FOUND", "Aset live tidak ditemukan.");
    data(res, { id: service.publicId, name: service.name, probe_config_key: service.probeConfigKey }, 201);
  });

  app.patch("/api/v1/assets/:id", auth, roles("ADM"), async (req, res) => {
    const input = validate(z.object({ name: z.string().trim().min(2).max(120).optional(), type: z.enum(["server", "database", "network", "application", "backup"]).optional(), criticality: z.enum(["low", "medium", "high", "critical"]).optional(), location: z.string().trim().max(120).nullable().optional() }).refine((body) => Object.keys(body).length > 0), req.body, res); if (!input) return;
    const asset = await prisma.asset.findFirst({ where: { publicId: pathParam(req, "id"), archivedAt: null, environment: { source: "live" } } });
    if (!asset) return problem(res, 404, "NOT_FOUND", "Aset live tidak ditemukan.");
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.asset.update({ where: { id: asset.id }, data: input });
      await audit(tx, req, "asset.updated", "asset", asset.publicId, { fields: Object.keys(input) });
      return row;
    });
    data(res, updated);
  });
  app.post("/api/v1/assets/:id/archive", auth, roles("ADM"), async (req, res) => {
    const asset = await prisma.asset.findFirst({ where: { publicId: pathParam(req, "id"), archivedAt: null, environment: { source: "live" } } });
    if (!asset) return problem(res, 404, "NOT_FOUND", "Aset live tidak ditemukan.");
    const activeIncidents = await prisma.incidentAsset.count({ where: { assetId: asset.id, incident: { status: { notIn: ["closed", "resolved"] } } } });
    if (activeIncidents) return problem(res, 409, "ACTIVE_INCIDENTS", "Selesaikan insiden aktif sebelum mengarsipkan aset.");
    await prisma.$transaction(async (tx) => {
      const archivedAt = new Date();
      await tx.asset.update({ where: { id: asset.id }, data: { archivedAt } });
      await tx.agent.updateMany({ where: { assetId: asset.id, revokedAt: null }, data: { revokedAt: archivedAt } });
      await tx.service.updateMany({ where: { assetId: asset.id, active: true }, data: { active: false } });
      await audit(tx, req, "asset.archived", "asset", asset.publicId);
    });
    res.sendStatus(204);
  });
  app.get("/api/v1/assets/:id", auth, async (req, res) => {
    const asset = await prisma.asset.findFirst({ where: { publicId: pathParam(req, "id"), archivedAt: null }, include: { environment: true, agents: { orderBy: { createdAt: "desc" } }, services: { where: { active: true }, include: { checks: { orderBy: [{ observedAt: "desc" }, { id: "asc" }], take: 1 } } }, metrics: { orderBy: { observedAt: "desc" }, take: 48 } } });
    if (!asset) return problem(res, 404, "NOT_FOUND", "Aset tidak ditemukan.");
    const latestAgent = asset.agents.find((agent) => !agent.revokedAt);
    data(res, { id: asset.publicId, name: asset.name, type: asset.type, criticality: asset.criticality, location: asset.location, environment: asset.environment.name, source: asset.environment.source, agent_status: freshness(latestAgent?.lastFreshHeartbeatAt), agents: asset.agents.map((agent) => ({ id: agent.publicId, name: agent.name, revoked: Boolean(agent.revokedAt), last_seen_at: agent.lastFreshHeartbeatAt?.toISOString() ?? null })), services: asset.services.map((service) => {
      const { lastKnown, ...health } = describeService(service);
      return { id: service.publicId, name: service.name, probeConfigKey: service.probeConfigKey, lastKnownStatus: lastKnown, ...health };
    }), metrics: asset.metrics.map((point) => ({ at: point.observedAt.toISOString(), cpu: point.cpuPct === null ? null : Number(point.cpuPct), memory: point.ramPct === null ? null : Number(point.ramPct), disk: point.diskPct === null ? null : Number(point.diskPct), network_sent_bytes: point.networkBytesSent?.toString() ?? null, network_recv_bytes: point.networkBytesRecv?.toString() ?? null })) });
  });
  app.post("/api/v1/assets/:id/agents", auth, roles("ADM"), async (req, res) => {
    const input = validate(z.object({ name: z.string().trim().min(2).max(120) }), req.body, res); if (!input) return;
    const asset = await prisma.asset.findFirst({ where: { publicId: pathParam(req, "id"), archivedAt: null, environment: { source: "live" } } });
    if (!asset) return problem(res, 404, "NOT_FOUND", "Aset live tidak ditemukan.");
    const token = `cw_agent_${randomBytes(32).toString("base64url")}`;
    const agent = await prisma.$transaction(async (tx) => {
      const created = await tx.agent.create({ data: { publicId: ulid(), assetId: asset.id, name: input.name, credentialHash: createHash("sha256").update(token).digest("hex"), tokenPrefix: token.slice(0, 12) } });
      await audit(tx, req, "agent.enrolled", "agent", created.publicId, { asset_id: asset.publicId }); return created;
    });
    data(res, { id: agent.publicId, name: agent.name, token, warning: "Kredensial ini hanya ditampilkan sekali." }, 201);
  });
  app.post("/api/v1/agents/:id/revoke", auth, roles("ADM"), async (req, res) => {
    const agent = await prisma.agent.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!agent) return problem(res, 404, "NOT_FOUND", "Agent tidak ditemukan.");
    await prisma.$transaction(async (tx) => { await tx.agent.update({ where: { id: agent.id }, data: { revokedAt: new Date() } }); await audit(tx, req, "agent.revoked", "agent", agent.publicId); });
    res.sendStatus(204);
  });

  const bearer = async (req: Request, res: Response, next: NextFunction) => {
    const token = req.get("Authorization")?.match(/^Bearer (cw_agent_[A-Za-z0-9_-]{32,})$/)?.[1];
    if (!token) return problem(res, 401, "AGENT_UNAUTHORIZED", "Kredensial agent tidak valid.");
    const credentialHash = createHash("sha256").update(token).digest("hex");
    const agent = await prisma.agent.findUnique({ where: { credentialHash } });
    if (!agent || agent.revokedAt) return problem(res, 401, "AGENT_UNAUTHORIZED", "Kredensial agent telah dicabut atau tidak dikenal.");
    (req as AgentRequest).agent = { id: agent.id, assetId: agent.assetId, publicId: agent.publicId };
    next();
  };
  const ingestId = z.string().min(8).max(100).regex(/^[a-zA-Z0-9_.:-]+$/);
  app.post("/api/v1/ingest/heartbeat", bearer, agentIngestLimiter, async (req, res) => {
    const input = validate(z.object({ event_id: ingestId, observed_at: z.string().datetime().optional() }), req.body, res); if (!input) return;
    const agent = (req as AgentRequest).agent!; const observedAt = input.observed_at ? new Date(input.observed_at) : new Date();
    if (observedAt.getTime() > Date.now() + 5 * 60 * 1000) return problem(res, 422, "FUTURE_TIMESTAMP", "Waktu heartbeat terlalu jauh di masa depan.");
    try {
      await prisma.$transaction(async (tx) => {
        await tx.agentHeartbeat.create({ data: { agentId: agent.id, eventId: input.event_id, observedAt } });
        const receivedAt = new Date();
        await tx.agent.update({ where: { id: agent.id }, data: { lastReceivedAt: receivedAt, lastFreshHeartbeatAt: receivedAt } });
      });
      data(res, { accepted: true, agent_id: agent.publicId, received_at: new Date().toISOString() }, 202);
    } catch (error) { if ((error as { code?: string }).code === "P2002") return data(res, { accepted: true, duplicate: true }, 200); throw error; }
  });
  app.post("/api/v1/ingest/metrics", bearer, agentIngestLimiter, async (req, res) => {
    const input = validate(z.object({ event_id: ingestId, observed_at: z.string().datetime(), cpu_pct: z.number().min(0).max(100).nullable(), ram_pct: z.number().min(0).max(100).nullable(), disk_pct: z.number().min(0).max(100).nullable(), disk_mount: z.string().max(255).nullable().optional(), uptime_s: z.number().int().nonnegative().nullable(), network_bytes_sent: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(), network_bytes_recv: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional() }), req.body, res); if (!input) return;
    const agent = (req as AgentRequest).agent!;
    try {
      const result = await prisma.$transaction(async (tx) => {
        const created = await tx.serverMetric.create({ data: { assetId: agent.assetId, agentId: agent.id, eventId: input.event_id, observedAt: new Date(input.observed_at), cpuPct: input.cpu_pct, ramPct: input.ram_pct, diskPct: input.disk_pct, diskMount: input.disk_mount, uptimeS: input.uptime_s === null ? null : BigInt(input.uptime_s), networkBytesSent: input.network_bytes_sent == null ? null : BigInt(input.network_bytes_sent), networkBytesRecv: input.network_bytes_recv == null ? null : BigInt(input.network_bytes_recv) } });
        await tx.agent.update({ where: { id: agent.id }, data: { lastReceivedAt: new Date(), lastFreshHeartbeatAt: new Date() } }); return created;
      });
      data(res, { accepted: true, metric_id: result.id.toString() }, 202);
    } catch (error) { if ((error as { code?: string }).code === "P2002") return data(res, { accepted: true, duplicate: true }, 200); throw error; }
  });
  app.post("/api/v1/ingest/service-checks", bearer, agentIngestLimiter, async (req, res) => {
    const input = validate(z.object({ event_id: ingestId, probe_config_key: z.union([z.enum(serviceProbes), customProbeKey]), observed_at: z.string().datetime(), result: z.enum(["online", "offline"]), latency_ms: z.number().int().nonnegative().max(120000).nullable(), reason_code: z.enum(["connection_refused", "timeout", "unavailable"]).nullable() }), req.body, res);
    if (!input) return;
    const agent = (req as AgentRequest).agent!;
    const observedAt = new Date(input.observed_at);
    const receivedAt = new Date();
    if (observedAt.getTime() > receivedAt.getTime() + 300_000) return problem(res, 422, "FUTURE_TIMESTAMP", "Waktu probe terlalu jauh di masa depan.");

    try {
      const outcome = await prisma.$transaction(async (tx) => {
        // Use the same lock order as asset archival and serialize probes from agents on this asset.
        const assets = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT id FROM assets WHERE id = ${agent.assetId} AND archived_at IS NULL FOR UPDATE
        `;
        if (!assets.length) return "unauthorized";
        const service = await tx.service.findUnique({
          where: { assetId_probeConfigKey: { assetId: agent.assetId, probeConfigKey: input.probe_config_key } },
          include: { asset: { select: { environmentId: true } } },
        });
        if (!service?.active) return "not_configured";
        const sender = await tx.agent.updateMany({ where: { id: agent.id, revokedAt: null }, data: { lastReceivedAt: receivedAt } });
        if (!sender.count) return "unauthorized";
        const probe = await tx.serviceCheck.create({ data: {
          serviceId: service.id, eventId: input.event_id, observedAt, receivedAt,
          result: input.result, latencyMs: input.latency_ms, reasonCode: input.reason_code,
        } });
        await evaluateServiceProbe(tx, service, probe, receivedAt, serviceMaxAgeMs);
        return "accepted";
      });
      if (outcome === "unauthorized") return problem(res, 401, "AGENT_UNAUTHORIZED", "Agent atau aset tidak lagi aktif.");
      if (outcome === "not_configured") return problem(res, 422, "SERVICE_NOT_CONFIGURED", "Probe layanan belum dikonfigurasi untuk aset ini.");
      data(res, { accepted: true }, 202);
    } catch (error) { if ((error as { code?: string }).code === "P2002") return data(res, { accepted: true, duplicate: true }, 200); throw error; }
  });
  app.post("/api/v1/ingest/traffic-windows", bearer, agentIngestLimiter, async (req, res) => {
    const input = validate(z.object({
      window_start: z.string().datetime(), request_count: z.number().int().min(0).max(1_000_000),
      error_5xx_count: z.number().int().min(0).max(1_000_000),
      website: z.string().trim().toLowerCase().max(253).regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/).optional(),
    }).strict().refine((body) => body.error_5xx_count <= body.request_count, { path: ["error_5xx_count"], message: "Jumlah error melebihi jumlah request." }), req.body, res);
    if (!input) return;
    const windowStart = new Date(input.window_start);
    const receivedAt = new Date();
    if (windowStart.getUTCSeconds() !== 0 || windowStart.getUTCMilliseconds() !== 0 || windowStart.getTime() + 60_000 > receivedAt.getTime()) {
      return problem(res, 422, "INVALID_TRAFFIC_WINDOW", "Kirim hanya jendela menit UTC yang sudah lengkap.");
    }
    if (receivedAt.getTime() - windowStart.getTime() > 180_000) return data(res, { accepted: false, stale: true }, 202);
    const agent = (req as AgentRequest).agent!;
    try {
      const result = await prisma.$transaction(async (tx) => {
        const assets = await tx.$queryRaw<{ id: bigint; public_id: string; environment_id: bigint }[]>`
          SELECT id, public_id, environment_id FROM assets WHERE id = ${agent.assetId} AND archived_at IS NULL FOR UPDATE
        `;
        const asset = assets[0];
        if (!asset) return "unauthorized";
        const sender = await tx.agent.updateMany({ where: { id: agent.id, assetId: asset.id, revokedAt: null }, data: { lastReceivedAt: receivedAt } });
        if (!sender.count) return "unauthorized";
        const saved = await tx.trafficWindow.create({ data: {
          assetId: asset.id, windowStart, receivedAt, website: input.website ?? "",
          requestCount: input.request_count, error5xxCount: input.error_5xx_count,
        } });
        await evaluateTrafficWindow(tx, { id: asset.id, publicId: asset.public_id, environmentId: asset.environment_id }, saved);
        return "accepted";
      });
      if (result === "unauthorized") return problem(res, 401, "AGENT_UNAUTHORIZED", "Agent atau aset tidak lagi aktif.");
      data(res, { accepted: true }, 202);
    } catch (error) { if ((error as { code?: string }).code === "P2002") return data(res, { accepted: true, duplicate: true }, 200); throw error; }
  });
  app.post("/api/v1/ingest/events", bearer, agentIngestLimiter, async (req, res) => {
    const input = validate(z.object({ event_id: ingestId, category: z.string().trim().min(2).max(64).regex(/^[a-z0-9_.-]+$/), actor_ref: z.string().max(160).nullable().optional(), source_ref: z.string().max(160).nullable().optional(), source_type: z.enum(["agent", "website_auth", "firewall", "reverse_proxy"]).optional(), website: z.string().trim().toLowerCase().max(253).regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/).optional(), observed_at: z.string().datetime(), metadata: z.record(z.string().regex(/^(event_type|result|protocol|port|action|decision)$/), z.union([z.string().max(80), z.number(), z.boolean(), z.null()])).optional() }), req.body, res); if (!input) return;
    const agent = (req as AgentRequest).agent!;
    const sourceCategories: Record<string, string[]> = {
      agent: ["security.login_failed", "security.login_succeeded", "security.firewall.denied", "network.connection_limited", "security.reverse_proxy.blocked"],
      website_auth: ["security.login_failed", "security.login_succeeded"],
      firewall: ["security.firewall.denied", "network.connection_limited"],
      reverse_proxy: ["security.firewall.denied", "security.reverse_proxy.blocked", "network.connection_limited"],
    };
    if (input.source_type && !sourceCategories[input.source_type]?.includes(input.category)) return problem(res, 422, "EVENT_SOURCE_MISMATCH", "Kategori event tidak sesuai dengan sumber log.");
    if (input.source_type === "website_auth" && input.category === "security.login_failed" && !input.source_ref) return problem(res, 422, "SOURCE_REF_REQUIRED", "Event login gagal perlu identitas sumber agar deteksi dapat mengelompokkan percobaan.");
    if (new Date(input.observed_at).getTime() > Date.now() + 5 * 60 * 1000) return problem(res, 422, "FUTURE_TIMESTAMP", "Waktu event terlalu jauh di masa depan.");
    const asset = await prisma.asset.findUnique({ where: { id: agent.assetId } }); if (!asset) return problem(res, 401, "AGENT_UNAUTHORIZED", "Aset agent tidak tersedia.");
    try {
      const event = await prisma.$transaction(async (tx) => {
        const actorRef = input.actor_ref ? pseudonymizeSource(input.actor_ref) : null;
        const created = await tx.securityEvent.create({ data: { environmentId: asset.environmentId, assetId: asset.id, source: input.source_type ?? "agent", eventId: input.event_id, category: input.category, actorRef, sourceRef: input.source_ref ? pseudonymizeSource(input.source_ref) : null, website: input.website ?? null, observedAt: new Date(input.observed_at), metadata: input.metadata ?? undefined } });
        if (input.source_type === "website_auth" && input.category === "security.login_failed" && created.sourceRef) {
          await evaluatePasswordSpray(tx, { id: created.id, environmentId: created.environmentId, assetId: created.assetId, source: created.source, sourceRef: created.sourceRef, website: created.website, observedAt: created.observedAt });
        }
        const rule = await tx.detectionRule.findFirst({ where: { enabled: true, category: input.category, key: { notIn: serviceProbes.map((key) => `service.${key}`) } } });
        if (rule) {
          const config = rule.config && typeof rule.config === "object" && !Array.isArray(rule.config) ? rule.config as Record<string, unknown> : {};
          const windowMinutes = Math.min(60, Math.max(1, Number(config.window_minutes ?? 10)));
          const threshold = Math.min(100, Math.max(1, Number(config.threshold ?? 1)));
          const lowerBound = new Date(created.observedAt.getTime() - windowMinutes * 60 * 1000);
          const sourceBurstCategory = ["security.firewall.denied", "network.connection_limited", "security.reverse_proxy.blocked"].includes(input.category);
          const eventCount = input.category === "security.login_failed"
            ? await tx.securityEvent.count({ where: { environmentId: asset.environmentId, assetId: asset.id, category: input.category, actorRef, observedAt: { gte: lowerBound, lte: created.observedAt } } })
            : sourceBurstCategory && created.sourceRef
              ? await tx.securityEvent.count({ where: { environmentId: asset.environmentId, assetId: asset.id, source: created.source, category: input.category, sourceRef: created.sourceRef, observedAt: { gte: lowerBound, lte: created.observedAt } } })
              : 1;
          if (eventCount >= threshold) {
            const bucket = Math.floor(created.observedAt.getTime() / (windowMinutes * 60 * 1000));
            const subjectRef = input.category === "security.login_failed" ? actorRef : sourceBurstCategory ? created.sourceRef : null;
            const subjectKey = subjectRef ? `:${subjectRef.slice(-12)}` : "";
            const episodeKey = `${rule.key}:${asset.publicId}${subjectKey}:${bucket}`.slice(0, 128);
            const severity = ["low", "medium", "high", "critical"].includes(String(config.severity)) ? String(config.severity) : "medium";
            await tx.alert.upsert({
              where: { ruleId_episodeKey: { ruleId: rule.id, episodeKey } },
              create: { publicId: ulid(), environmentId: asset.environmentId, assetId: asset.id, ruleId: rule.id, ruleVersion: rule.version, episodeKey, severity, triageStatus: "new", conditionState: "active", firstSeenAt: lowerBound, lastSeenAt: created.observedAt, eventCount: BigInt(eventCount), evidence: { source: created.source, website: created.website, source_ref: created.sourceRef, threshold, window_minutes: windowMinutes, observed_count: eventCount } },
              update: { lastSeenAt: created.observedAt, eventCount: BigInt(eventCount), conditionState: "active", resolvedAt: null, evidence: { source: created.source, website: created.website, source_ref: created.sourceRef, threshold, window_minutes: windowMinutes, observed_count: eventCount }, version: { increment: 1 } },
            });
          }
        }
        return created;
      });
      data(res, { accepted: true, event_id: event.id.toString() }, 202);
    } catch (error) { if ((error as { code?: string }).code === "P2002") return data(res, { accepted: true, duplicate: true }, 200); throw error; }
  });
}
