import { ulid } from 'ulid'
import { z } from 'zod'
import { prisma } from '../db.js'
import { Prisma } from '../generated/prisma/client.js'
import { getExternalMonitoringSnapshot, getExternalMonitoredServers } from '../external-monitoring.js'
import type { ApiRouteContext } from './context.js'
import type { Express } from 'express'

export function registerIncidentsRoutes(app: Express, context: ApiRouteContext) {
  const { auth, roles, data, problem, validate, audit, pathParam, scope } = context;

  app.get("/api/v1/security/sources", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return data(res, { sources: [] });
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const [assets, trafficSummary, latestLoginEvent, failedLogins, successfulLogins] = await Promise.all([
      prisma.asset.findMany({ where: { environmentId: environment.id, archivedAt: null }, select: { id: true, name: true, externalMonitorKey: true }, orderBy: { name: "asc" } }),
      prisma.trafficWindow.aggregate({ where: { asset: { environmentId: environment.id }, windowStart: { gte: hourAgo } }, _sum: { requestCount: true, error5xxCount: true }, _count: { _all: true } }),
      prisma.securityEvent.findFirst({ where: { environmentId: environment.id, source: "application", category: { in: ["security.login_failed", "security.login_succeeded"] } }, orderBy: { observedAt: "desc" }, select: { observedAt: true } }),
      prisma.securityEvent.count({ where: { environmentId: environment.id, source: "application", category: "security.login_failed", observedAt: { gte: hourAgo } } }),
      prisma.securityEvent.count({ where: { environmentId: environment.id, source: "application", category: "security.login_succeeded", observedAt: { gte: hourAgo } } }),
    ]);
    const requestCount = trafficSummary._sum.requestCount ?? 0;
    const errorCount = trafficSummary._sum.error5xxCount ?? 0;
    const assetIds = assets.map((asset) => asset.id);
    const [trafficGroups, eventGroups, latestMetrics] = await Promise.all([
      assetIds.length ? prisma.trafficWindow.groupBy({ by: ["assetId", "website"], where: { assetId: { in: assetIds }, windowStart: { gte: hourAgo } }, _sum: { requestCount: true, error5xxCount: true }, _max: { receivedAt: true }, _count: { _all: true } }) : [],
      prisma.securityEvent.groupBy({ by: ["source", "assetId", "website"], where: { environmentId: environment.id, source: { in: ["website_auth", "firewall", "reverse_proxy"] } }, _count: { _all: true }, _max: { observedAt: true } }),
      Promise.all(assets.map(async (asset) => {
        const latest = await prisma.serverMetric.findFirst({ where: { assetId: asset.id }, orderBy: { observedAt: "desc" }, select: { agentId: true, observedAt: true, receivedAt: true, networkBytesRecv: true, networkBytesSent: true } });
        const previous = latest ? await prisma.serverMetric.findFirst({ where: { assetId: asset.id, agentId: latest.agentId, observedAt: { lt: latest.observedAt } }, orderBy: { observedAt: "desc" }, select: { observedAt: true, networkBytesRecv: true, networkBytesSent: true } }) : null;
        const elapsed = previous ? (latest!.observedAt.getTime() - previous.observedAt.getTime()) / 1000 : 0;
        const rate = (current: bigint | null, prior: bigint | null) => current != null && prior != null && elapsed > 0 && current >= prior ? Number(current - prior) / elapsed : null;
        return { asset_id: asset.id, latest, previous, receive_bytes_per_second: rate(latest?.networkBytesRecv ?? null, previous?.networkBytesRecv ?? null), transmit_bytes_per_second: rate(latest?.networkBytesSent ?? null, previous?.networkBytesSent ?? null) };
      })),
    ]);
    const websiteNames = new Map<bigint, Set<string>>();
    for (const group of trafficGroups) {
      const names = websiteNames.get(group.assetId) ?? new Set<string>();
      names.add(group.website);
      websiteNames.set(group.assetId, names);
    }
    for (const group of eventGroups) {
      if (group.assetId === null) continue;
      const names = websiteNames.get(group.assetId) ?? new Set<string>();
      if (group.website) names.add(group.website);
      websiteNames.set(group.assetId, names);
    }
    const hmps = environment.source === "live" ? getExternalMonitoringSnapshot().hmps : null;
    const hmpsNetwork = hmps?.metrics?.network as Record<string, unknown> | undefined;
    const hmpsReceive = typeof hmpsNetwork?.receiveBytesPerSecond === "number" && Number.isFinite(hmpsNetwork.receiveBytesPerSecond) ? hmpsNetwork.receiveBytesPerSecond : null;
    const hmpsTransmit = typeof hmpsNetwork?.transmitBytesPerSecond === "number" && Number.isFinite(hmpsNetwork.transmitBytesPerSecond) ? hmpsNetwork.transmitBytesPerSecond : null;
    const externalServers = environment.source === "live" ? getExternalMonitoredServers() : [];
    const serverSources = assets.map((asset) => {
      const websites = [...(websiteNames.get(asset.id) ?? new Set<string>([""]))].sort();
      const network = latestMetrics.find((row) => row.asset_id === asset.id)!;
      const metric = network.latest;
      const hasNetwork = metric?.networkBytesRecv != null && metric.networkBytesSent != null;
      const networkFresh = hasNetwork && now.getTime() - metric!.receivedAt.getTime() <= 90_000;
      const siteTraffic = websites.map((website) => {
        const group = trafficGroups.find((row) => row.assetId === asset.id && row.website === website);
        const fresh = group?._max.receivedAt && now.getTime() - group._max.receivedAt.getTime() <= 180_000;
        return { website: website || null, status: !group ? "waiting" : fresh ? "online" : "stale", last_seen_at: group?._max.receivedAt?.toISOString() ?? null, requests_last_hour: group?._sum.requestCount ?? 0, errors_5xx_last_hour: group?._sum.error5xxCount ?? 0, windows_last_hour: group?._count._all ?? 0 };
      });
      const security = ["website_auth", "firewall", "reverse_proxy"].map((source) => {
        const groups = eventGroups.filter((row) => row.assetId === asset.id && row.source === source);
        const count = groups.reduce((total, row) => total + row._count._all, 0);
        const latest = groups.reduce<Date | null>((max, row) => row._max.observedAt && (!max || row._max.observedAt > max) ? row._max.observedAt : max, null);
        return { source, status: latest ? (now.getTime() - latest.getTime() <= 300_000 ? "online" : "stale") : "waiting", last_event_at: latest?.toISOString() ?? null, records: count, websites: groups.map((row) => row.website).filter((value): value is string => Boolean(value)).sort() };
      });
      const useHmps = asset.externalMonitorKey === "hmps:host" && hmps?.lastSuccessAt && (hmpsReceive !== null || hmpsTransmit !== null) && !networkFresh;
      const pve = asset.externalMonitorKey?.startsWith("proxmox:") ? externalServers.find((row) => row.key === asset.externalMonitorKey) : undefined;
      const pveHasRate = pve && (pve.receiveBytesPerSecond !== null || pve.transmitBytesPerSecond !== null);
      const pveStale = pve && (pve.status === "stale" || pve.status === "offline" || !pve.sampledAt || now.getTime() - Date.parse(pve.sampledAt) > 45_000);
      const pveNetwork = pve && !networkFresh ? { source: "Proxmox API", status: pveStale ? "stale" : pveHasRate ? "online" : "waiting", last_seen_at: pve.sampledAt, receive_bytes_per_second: pve.receiveBytesPerSecond, transmit_bytes_per_second: pve.transmitBytesPerSecond, detail: pve.receiveBytesTotal === null && pve.transmitBytesTotal === null ? "API tidak menyediakan counter jaringan" : pve.status !== "running" ? "Kontainer tidak berjalan" : null } : null;
      return { asset: asset.name, network: useHmps ? { source: "HMPS API", status: hmps.state === "online" || hmps.state === "partial" ? "online" : "stale", last_seen_at: hmps.lastSuccessAt, receive_bytes_per_second: hmpsReceive, transmit_bytes_per_second: hmpsTransmit } : pveNetwork ?? { source: hasNetwork ? "Agent" : null, status: !hasNetwork ? "waiting" : networkFresh ? "online" : "stale", last_seen_at: hasNetwork ? metric!.receivedAt.toISOString() : null, receive_bytes_per_second: network.receive_bytes_per_second, transmit_bytes_per_second: network.transmit_bytes_per_second }, websites: siteTraffic, security_sources: security };
    });
    const latestTrafficReceived = trafficGroups.reduce<Date | null>((latest, row) => row._max.receivedAt && (!latest || row._max.receivedAt > latest) ? row._max.receivedAt : latest, null);
    const latestNetworkReceived = latestMetrics.reduce<Date | null>((latest, row) => row.latest && (!latest || row.latest.receivedAt > latest) ? row.latest.receivedAt : latest, null);
    const hasRecentNetwork = latestMetrics.some((row) => row.latest?.networkBytesRecv != null && row.latest.networkBytesSent != null && now.getTime() - row.latest.receivedAt.getTime() <= 90_000);
    const hasNetwork = latestMetrics.some((row) => row.latest?.networkBytesRecv != null && row.latest.networkBytesSent != null);
    data(res, { environment: { id: environment.publicId, name: environment.name, source: environment.source }, sources: [
      { key: "apache_access_log", name: "Log trafik Apache", status: environment.source === "demo" ? "not_configured" : !latestTrafficReceived ? "waiting" : now.getTime() - latestTrafficReceived.getTime() <= 180_000 ? "online" : "stale", last_seen_at: latestTrafficReceived?.toISOString() ?? null, asset_count: new Set(trafficGroups.map((row) => row.assetId)).size, website_count: trafficGroups.length, requests_last_hour: requestCount, errors_5xx_last_hour: errorCount, error_rate_percent: requestCount ? Number((errorCount / requestCount * 100).toFixed(1)) : 0, windows_last_hour: trafficSummary._count._all },
      { key: "cyberwatch_login", name: "Log autentikasi CyberWatch", status: environment.source === "live" ? "connected" : "not_configured", last_event_at: latestLoginEvent?.observedAt.toISOString() ?? null, failed_last_hour: failedLogins, succeeded_last_hour: successfulLogins },
      { key: "host_network", name: "Metrik jaringan agent", status: hasRecentNetwork ? "online" : hasNetwork ? "stale" : "waiting", last_seen_at: latestNetworkReceived?.toISOString() ?? null, asset_count: latestMetrics.filter((row) => row.latest?.networkBytesRecv != null && row.latest.networkBytesSent != null).length },
      ...["website_auth", "firewall", "reverse_proxy"].map((key) => {
        const groups = eventGroups.filter((row) => row.source === key);
        const latest = groups.reduce<Date | null>((max, row) => row._max.observedAt && (!max || row._max.observedAt > max) ? row._max.observedAt : max, null);
        return { key, name: key === "website_auth" ? "Log autentikasi website" : key === "firewall" ? "Event firewall" : "Log reverse proxy", status: !latest ? "waiting" : now.getTime() - latest.getTime() <= 300_000 ? "online" : "stale", last_event_at: latest?.toISOString() ?? null, records: groups.reduce((total, row) => total + row._count._all, 0) };
      }),
    ], servers: serverSources });
  });

  app.get("/api/v1/events", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return data(res, []);
    const page = Math.max(1, Number(req.query.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size) || 25));
    const category = typeof req.query.category === "string" ? req.query.category.slice(0, 64) : undefined;
    const source = typeof req.query.source === "string" && /^[a-z_]{1,32}$/.test(req.query.source) ? req.query.source : undefined;
    const assetId = typeof req.query.asset_id === "string" ? req.query.asset_id.slice(0, 26) : undefined;
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const from = typeof req.query.from === "string" && !Number.isNaN(Date.parse(req.query.from)) ? new Date(req.query.from) : undefined;
    const to = typeof req.query.to === "string" && !Number.isNaN(Date.parse(req.query.to)) ? new Date(req.query.to) : undefined;
    if (from && to && to <= from) return problem(res, 422, "INVALID_RANGE", "Rentang waktu event tidak valid.");
    const where: Prisma.SecurityEventWhereInput = { environmentId: environment.id, ...(category ? { category } : {}), ...(source ? { source } : {}), ...(assetId ? { asset: { publicId: assetId } } : {}), ...(from || to ? { observedAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}), ...(search ? { OR: [{ category: { contains: search } }, { website: { contains: search.toLowerCase() } }, { actorRef: { contains: search } }, { asset: { name: { contains: search } } }] } : {}) };
    const [events, total] = await Promise.all([prisma.securityEvent.findMany({ where, include: { asset: true }, orderBy: { observedAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }), prisma.securityEvent.count({ where })]);
    data(res, events.map((event) => ({ id: event.id.toString(), category: event.category, source: event.source, actor_ref: event.actorRef, asset: event.asset?.name ?? "—", website: event.website, observed_at: event.observedAt.toISOString(), received_at: event.receivedAt.toISOString(), metadata: event.metadata })), 200, { page, page_size: pageSize, total });
  });
  app.get("/api/v1/alerts", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return data(res, []);
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const severity = typeof req.query.severity === "string" && ["low", "medium", "high", "critical"].includes(req.query.severity) ? req.query.severity : undefined;
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const where: Prisma.AlertWhereInput = { environmentId: environment.id, ...(status ? { triageStatus: status } : {}), ...(severity ? { severity } : {}), ...(search ? { OR: [
      { episodeKey: { contains: search } }, { rule: { name: { contains: search } } }, { asset: { name: { contains: search } } },
      { evidence: { path: "$.website", string_contains: search.toLowerCase() } },
    ] } : {}) };
    const [alerts, total] = await Promise.all([prisma.alert.findMany({ where, include: { asset: true, rule: true }, orderBy: [{ severity: "desc" }, { lastSeenAt: "desc" }], take: 100 }), prisma.alert.count({ where })]);
    data(res, alerts.map((alert) => ({ id: alert.publicId, rule: alert.rule.name, rule_version: alert.ruleVersion, category: alert.rule.category, asset: alert.asset?.name ?? "—", severity: alert.severity, status: alert.triageStatus, condition: alert.conditionState, event_count: alert.eventCount.toString(), first_seen_at: alert.firstSeenAt.toISOString(), last_seen_at: alert.lastSeenAt.toISOString(), evidence: alert.evidence, version: alert.version })), 200, { total, page: 1, page_size: alerts.length });
  });
  app.post("/api/v1/alerts/:id/triage", auth, roles("ADM", "ANA"), async (req, res) => {
    const input = validate(z.object({ action: z.enum(["acknowledged", "dismissed", "resolved"]), reason: z.string().trim().max(500).optional(), version: z.number().int().positive() }), req.body, res); if (!input) return;
    if (input.action === "dismissed" && !input.reason) return problem(res, 422, "REASON_REQUIRED", "Alasan dismiss wajib diisi.");
    const alert = await prisma.alert.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!alert) return problem(res, 404, "NOT_FOUND", "Alert tidak ditemukan.");
    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.alert.updateMany({ where: { id: alert.id, version: input.version }, data: { triageStatus: input.action, triagedBy: req.actor!.id, reason: input.reason, version: { increment: 1 }, ...(input.action === "resolved" ? { resolvedAt: new Date() } : {}) } });
      if (!result.count) throw Object.assign(new Error("conflict"), { status: 409 });
      await audit(tx, req, `alert.${input.action}`, "alert", alert.publicId); return tx.alert.findUnique({ where: { id: alert.id } });
    });
    data(res, updated);
  });
  app.post("/api/v1/alerts/:id/incident", auth, roles("ADM", "ANA"), async (req, res) => {
    const input = validate(z.object({ title: z.string().trim().min(5).max(200), category: z.string().trim().min(2).max(64), severity: z.enum(["low", "medium", "high", "critical"]), severity_reason: z.string().trim().min(5).max(500) }), req.body, res); if (!input) return;
    const alert = await prisma.alert.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!alert) return problem(res, 404, "NOT_FOUND", "Alert tidak ditemukan.");
    if (alert.triageStatus === "dismissed" || alert.triageStatus === "resolved") return problem(res, 409, "ALERT_NOT_ACTIONABLE", "Alert yang dihentikan atau selesai tidak dapat ditautkan ke insiden baru.");
    const result = await prisma.$transaction(async (tx) => {
      if (alert.assetId !== null) {
        await tx.$queryRaw`SELECT id FROM assets WHERE id = ${alert.assetId} FOR UPDATE`;
      }
      await tx.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM alerts WHERE id = ${alert.id} FOR UPDATE`;
      const prior = await tx.incidentAlert.findFirst({ where: { alertId: alert.id, incident: { status: { notIn: ["closed", "resolved"] } } }, include: { incident: true } });
      if (prior) return { incident: prior.incident, created: false };
      const created = await tx.incident.create({ data: { publicId: ulid(), environmentId: alert.environmentId, title: input.title, category: input.category, severity: input.severity, severityReason: input.severity_reason, status: "open", reportedBy: req.actor!.id, assets: alert.assetId ? { create: { assetId: alert.assetId } } : undefined, alerts: { create: { alertId: alert.id } }, activities: { create: { actorId: req.actor!.id, action: "created_from_alert", reason: `Alert ${alert.publicId}` } } } });
      await tx.alert.update({ where: { id: alert.id }, data: { triageStatus: "confirmed", triagedBy: req.actor!.id, version: { increment: 1 } } });
      await audit(tx, req, "incident.created_from_alert", "incident", created.publicId, { alert_id: alert.publicId }); return { incident: created, created: true };
    });
    data(res, { id: result.incident.publicId, title: result.incident.title, category: result.incident.category, severity: result.incident.severity, status: result.incident.status, version: result.incident.version }, result.created ? 201 : 200);
  });

  app.get("/api/v1/incidents", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return data(res, []);
    const status = typeof req.query.status === "string" && ["open", "investigating", "contained", "recovering", "resolved", "closed"].includes(req.query.status) ? req.query.status : undefined;
    const severity = typeof req.query.severity === "string" && ["low", "medium", "high", "critical"].includes(req.query.severity) ? req.query.severity : undefined;
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const where: Prisma.IncidentWhereInput = { environmentId: environment.id, ...(status ? { status } : {}), ...(severity ? { severity } : {}), ...(search ? { OR: [{ title: { contains: search } }, { category: { contains: search } }] } : {}) };
    const [rows, total] = await Promise.all([prisma.incident.findMany({ where, include: { owner: { select: { name: true } }, reporter: { select: { name: true } }, assets: { include: { asset: { select: { name: true } } } }, alerts: { include: { alert: { select: { publicId: true } } } } }, orderBy: { updatedAt: "desc" }, take: 100 }), prisma.incident.count({ where })]);
    data(res, rows.map((incident) => ({ id: incident.publicId, title: incident.title, category: incident.category, severity: incident.severity, status: incident.status, owner: incident.owner?.name ?? "Belum ditugaskan", reported_by: incident.reporter.name, assets: incident.assets.map((link) => link.asset.name), alerts: incident.alerts.map((link) => link.alert.publicId), updated_at: incident.updatedAt.toISOString(), version: incident.version })), 200, { total, page: 1, page_size: rows.length });
  });
  app.post("/api/v1/incidents", auth, roles("ADM", "ANA", "OPS"), async (req, res) => {
    const input = validate(z.object({ title: z.string().trim().min(5).max(200), category: z.string().trim().min(2).max(64), severity: z.enum(["low", "medium", "high", "critical"]), severity_reason: z.string().trim().min(5).max(500), environment_id: z.string().length(26), asset_id: z.string().length(26).optional() }), req.body, res); if (!input) return;
    const env = await prisma.environment.findUnique({ where: { publicId: input.environment_id } }); const asset = input.asset_id ? await prisma.asset.findUnique({ where: { publicId: input.asset_id } }) : null;
    if (!env || (asset && asset.environmentId !== env.id)) return problem(res, 422, "INVALID_SCOPE", "Lingkungan atau aset tidak sesuai.");
    const item = await prisma.$transaction(async (tx) => {
      const created = await tx.incident.create({ data: { publicId: ulid(), environmentId: env.id, title: input.title, category: input.category, severity: input.severity, severityReason: input.severity_reason, status: "open", reportedBy: req.actor!.id, assets: asset ? { create: { assetId: asset.id } } : undefined, activities: { create: { actorId: req.actor!.id, action: "created" } } } });
      await audit(tx, req, "incident.created", "incident", created.publicId); return created;
    });
    data(res, { id: item.publicId, title: item.title, category: item.category, severity: item.severity, status: item.status, version: item.version }, 201);
  });
  app.get("/api/v1/incidents/:id", auth, async (req, res) => {
    const incident = await prisma.incident.findUnique({ where: { publicId: pathParam(req, "id") }, include: { environment: true, owner: { select: { publicId: true, name: true } }, reporter: { select: { name: true } }, assets: { include: { asset: true } }, alerts: { include: { alert: true } }, activities: { include: { actor: { select: { name: true } } }, orderBy: { occurredAt: "asc" } }, evidence: { include: { author: { select: { name: true } }, backupRecord: { select: { publicId: true, verificationStatus: true } }, recoveryTest: { select: { publicId: true, outcome: true } } }, orderBy: { createdAt: "asc" } } } });
    if (!incident) return problem(res, 404, "NOT_FOUND", "Insiden tidak ditemukan.");
    data(res, { id: incident.publicId, title: incident.title, category: incident.category, severity: incident.severity, severity_reason: incident.severityReason, status: incident.status, version: incident.version, owner: incident.owner, reported_by: incident.reporter.name, environment: incident.environment.name, assets: incident.assets.map((link) => ({ id: link.asset.publicId, name: link.asset.name })), alerts: incident.alerts.map((link) => ({ id: link.alert.publicId, severity: link.alert.severity, status: link.alert.triageStatus })), activities: incident.activities.map((row) => ({ action: row.action, from_status: row.fromStatus, to_status: row.toStatus, reason: row.reason, actor: row.actor.name, at: row.occurredAt.toISOString() })), evidence: incident.evidence.map((row) => ({ type: row.type, note: row.note, author: row.author.name, backup_id: row.backupRecord?.publicId ?? null, backup_status: row.backupRecord?.verificationStatus ?? null, recovery_test_id: row.recoveryTest?.publicId ?? null, recovery_outcome: row.recoveryTest?.outcome ?? null, at: row.createdAt.toISOString() })), updated_at: incident.updatedAt.toISOString() });
  });
  app.post("/api/v1/incidents/:id/assignment", auth, roles("ADM", "ANA"), async (req, res) => {
    const input = validate(z.object({ assignee_id: z.string().length(26).nullable(), reason: z.string().trim().max(500).optional(), version: z.number().int().positive() }), req.body, res); if (!input) return;
    const incident = await prisma.incident.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!incident) return problem(res, 404, "NOT_FOUND", "Insiden tidak ditemukan.");
    const user = input.assignee_id ? await prisma.user.findUnique({ where: { publicId: input.assignee_id }, include: { role: true } }) : null;
    if (input.assignee_id && (!user?.active || !["ANA", "OPS"].includes(user.role.key))) return problem(res, 422, "INVALID_ASSIGNEE", "Petugas harus akun aktif dengan peran ANA atau OPS.");
    await prisma.$transaction(async (tx) => {
      const updated = await tx.incident.updateMany({ where: { id: incident.id, version: input.version }, data: { ownerId: user?.id ?? null, version: { increment: 1 } } });
      if (!updated.count) throw Object.assign(new Error("conflict"), { status: 409 });
      await tx.incidentActivity.create({ data: { incidentId: incident.id, actorId: req.actor!.id, action: "assigned", reason: input.reason } });
      await audit(tx, req, "incident.assigned", "incident", incident.publicId, { assignee_id: user?.publicId ?? null });
    });
    data(res, await prisma.incident.findUnique({ where: { id: incident.id }, include: { owner: { select: { publicId: true, name: true } } } }));
  });
  app.get("/api/v1/operators", auth, async (_req, res) => data(res, await prisma.user.findMany({ where: { active: true, role: { key: { in: ["ANA", "OPS"] } } }, select: { publicId: true, name: true, role: { select: { key: true } } }, orderBy: { name: "asc" } })));
  app.post("/api/v1/incidents/:id/transition", auth, roles("ADM", "ANA"), async (req, res) => {
    const input = validate(z.object({ to_status: z.enum(["open", "investigating", "contained", "recovering", "resolved", "closed"]), reason: z.string().trim().max(1000).optional(), version: z.number().int().positive() }), req.body, res); if (!input) return;
    const incident = await prisma.incident.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!incident) return problem(res, 404, "NOT_FOUND", "Insiden tidak ditemukan.");
    const transitions: Record<string, string[]> = { open: ["investigating"], investigating: ["contained", "recovering", "resolved"], contained: ["recovering", "resolved"], recovering: ["resolved"], resolved: ["closed", "investigating"], closed: ["investigating"] };
    if (!transitions[incident.status]?.includes(input.to_status)) return problem(res, 409, "INVALID_TRANSITION", `Perubahan ${incident.status} ke ${input.to_status} tidak diizinkan.`);
    if (["resolved", "closed"].includes(input.to_status) && !input.reason) return problem(res, 422, "REASON_REQUIRED", "Alasan penyelesaian wajib diisi.");
    if (input.to_status === "closed") {
      const activeAlerts = await prisma.incidentAlert.count({ where: { incidentId: incident.id, alert: { triageStatus: { notIn: ["resolved", "dismissed"] } } } });
      if (activeAlerts > 0) return problem(res, 409, "ACTIVE_ALERTS_REMAIN", "Selesaikan atau hentikan alert yang tertaut sebelum menutup insiden.");
    }
    await prisma.$transaction(async (tx) => {
      const changedAt = new Date();
      const updated = await tx.incident.updateMany({ where: { id: incident.id, version: input.version }, data: { status: input.to_status, version: { increment: 1 }, ...(input.to_status === "resolved" ? { resolvedAt: changedAt } : {}), ...(input.to_status === "closed" ? { closedAt: changedAt } : {}), ...(incident.status === "open" ? { firstResponseAt: changedAt } : {}) } });
      if (!updated.count) throw Object.assign(new Error("conflict"), { status: 409 });
      await tx.incidentActivity.create({ data: { incidentId: incident.id, actorId: req.actor!.id, action: "status_changed", fromStatus: incident.status, toStatus: input.to_status, reason: input.reason } });
      await audit(tx, req, "incident.status_changed", "incident", incident.publicId, { from: incident.status, to: input.to_status });
    });
    data(res, await prisma.incident.findUnique({ where: { id: incident.id } }));
  });
  app.post("/api/v1/incidents/:id/evidence", auth, roles("ADM", "ANA", "OPS"), async (req, res) => {
    const input = validate(z.object({ type: z.enum(["note", "backup", "recovery_test"]), note: z.string().trim().max(1000).optional(), backup_record_id: z.string().length(26).optional(), recovery_test_id: z.string().length(26).optional() }).superRefine((value, context) => {
      if (value.type === "note" && (!value.note || value.note.length < 3 || value.backup_record_id || value.recovery_test_id)) context.addIssue({ code: "custom", message: "Catatan bukti minimal 3 karakter dan tidak menerima ID referensi." });
      if (value.type === "backup" && (!value.backup_record_id || value.recovery_test_id)) context.addIssue({ code: "custom", message: "Pilih satu ID backup." });
      if (value.type === "recovery_test" && (!value.recovery_test_id || value.backup_record_id)) context.addIssue({ code: "custom", message: "Pilih satu ID uji pemulihan." });
    }), req.body, res); if (!input) return;
    const incident = await prisma.incident.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!incident) return problem(res, 404, "NOT_FOUND", "Insiden tidak ditemukan.");
    const backup = input.backup_record_id ? await prisma.backupRecord.findUnique({ where: { publicId: input.backup_record_id }, include: { job: { include: { asset: true } } } }) : null;
    const recoveryTest = input.recovery_test_id ? await prisma.recoveryTest.findUnique({ where: { publicId: input.recovery_test_id }, include: { backupRecord: { include: { job: { include: { asset: true } } } } } }) : null;
    if (input.backup_record_id && (!backup || backup.status !== "succeeded" || backup.verificationStatus !== "verified" || backup.job.asset.environmentId !== incident.environmentId)) return problem(res, 422, "INVALID_EVIDENCE", "Backup harus terverifikasi dan berasal dari environment insiden ini.");
    if (input.recovery_test_id && (!recoveryTest || recoveryTest.status !== "completed" || recoveryTest.backupRecord.job.asset.environmentId !== incident.environmentId)) return problem(res, 422, "INVALID_EVIDENCE", "Uji pemulihan harus selesai dan berasal dari environment insiden ini.");
    const item = await prisma.$transaction(async (tx) => { const row = await tx.incidentEvidence.create({ data: { incidentId: incident.id, authorId: req.actor!.id, type: input.type, note: input.note, backupRecordId: backup?.id, recoveryTestId: recoveryTest?.id } }); await audit(tx, req, "incident.evidence_added", "incident", incident.publicId, { evidence_type: input.type }); return row; });
    data(res, item, 201);
  });
  app.post("/api/v1/incidents/:id/activities", auth, roles("ADM", "ANA", "OPS"), async (req, res) => {
    const input = validate(z.object({ note: z.string().trim().min(3).max(1000) }), req.body, res); if (!input) return;
    const incident = await prisma.incident.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!incident) return problem(res, 404, "NOT_FOUND", "Insiden tidak ditemukan.");
    const activity = await prisma.$transaction(async (tx) => { const row = await tx.incidentActivity.create({ data: { incidentId: incident.id, actorId: req.actor!.id, action: "note_added", reason: input.note } }); await audit(tx, req, "incident.note_added", "incident", incident.publicId); return row; });
    data(res, activity, 201);
  });
}
