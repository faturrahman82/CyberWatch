import { serviceRuleConfig } from "../service-monitoring.js";
import { trafficRuleConfig } from "../traffic-detection.js";
import argon2 from 'argon2'
import { ulid } from 'ulid'
import { z } from 'zod'
import { prisma } from '../db.js'
import { Prisma } from '../generated/prisma/client.js'
import type { ApiRouteContext } from './context.js'
import type { Express } from 'express'

export function registerAdministrationRoutes(app: Express, context: ApiRouteContext) {
  const { auth, roles, data, problem, validate, audit, pathParam, safe, scope } = context;

  app.get("/api/v1/users", auth, roles("ADM"), async (_req, res) => data(res, await prisma.user.findMany({ orderBy: { name: "asc" }, select: { publicId: true, name: true, email: true, active: true, role: { select: { key: true, label: true } }, createdAt: true, updatedAt: true } })));
  app.post("/api/v1/users", auth, roles("ADM"), async (req, res) => {
    const input = validate(z.object({ name: z.string().trim().min(2).max(120), email: z.string().email().max(254), password: z.string().min(12).max(128), role: z.enum(["ADM", "ANA", "OPS", "AUD"]) }), req.body, res); if (!input) return;
    const role = await prisma.role.findUnique({ where: { key: input.role } }); if (!role) return problem(res, 422, "INVALID_ROLE", "Peran tidak tersedia.");
    const user = await prisma.$transaction(async (tx) => { const row = await tx.user.create({ data: { publicId: ulid(), name: input.name, email: input.email.trim().toLowerCase(), passwordHash: await argon2.hash(input.password), roleId: role.id } }); await audit(tx, req, "user.created", "user", row.publicId, { role: input.role }); return row; });
    data(res, { id: user.publicId, name: user.name, email: user.email, role: input.role, active: user.active }, 201);
  });
  app.patch("/api/v1/users/:id", auth, roles("ADM"), async (req, res) => {
    const input = validate(z.object({ active: z.boolean().optional(), role: z.enum(["ADM", "ANA", "OPS", "AUD"]).optional() }).refine((body) => Object.keys(body).length > 0), req.body, res); if (!input) return;
    const user = await prisma.user.findUnique({ where: { publicId: pathParam(req, "id") }, include: { role: true } }); if (!user) return problem(res, 404, "NOT_FOUND", "Pengguna tidak ditemukan.");
    const newRole = input.role ? await prisma.role.findUnique({ where: { key: input.role } }) : null;
    const updated = await prisma.$transaction(async (tx) => {
      const lockedAdmins = await tx.$queryRaw<Array<{ id: bigint }>>`SELECT u.id FROM users u INNER JOIN roles r ON r.id = u.role_id WHERE u.active = TRUE AND r.key = 'ADM' FOR UPDATE`;
      const current = await tx.user.findUnique({ where: { id: user.id }, include: { role: true } });
      if (!current) throw Object.assign(new Error("conflict"), { status: 409 });
      const removesAdmin = current.role.key === "ADM" && ((input.active === false) || (input.role && input.role !== "ADM"));
      if (removesAdmin && lockedAdmins.length <= 1) throw Object.assign(new Error("last-admin"), { status: 409, code: "LAST_ADMIN" });
      const row = await tx.user.update({ where: { id: user.id }, data: { ...(input.active === undefined ? {} : { active: input.active }), ...(newRole ? { roleId: newRole.id } : {}) }, include: { role: true } });
      await audit(tx, req, "user.updated", "user", user.publicId, { active: row.active, role: row.role.key }); return row;
    });
    data(res, { id: updated.publicId, name: updated.name, email: updated.email, active: updated.active, role: updated.role.key });
  });
  app.get("/api/v1/audit-logs", auth, async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size) || 25));
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const action = typeof req.query.action === "string" ? req.query.action.trim().slice(0, 80) : "";
    const from = typeof req.query.from === "string" && !Number.isNaN(Date.parse(req.query.from)) ? new Date(req.query.from) : undefined;
    const to = typeof req.query.to === "string" && !Number.isNaN(Date.parse(req.query.to)) ? new Date(req.query.to) : undefined;
    const where: Prisma.AuditLogWhereInput = { ...(action ? { action } : {}), ...(from || to ? { occurredAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}), ...(search ? { OR: [{ action: { contains: search } }, { targetId: { contains: search } }, { actor: { name: { contains: search } } }] } : {}) };
    const [logs, total] = await Promise.all([prisma.auditLog.findMany({ where, include: { actor: { select: { name: true } } }, orderBy: { occurredAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }), prisma.auditLog.count({ where })]);
    data(res, logs.map((row) => ({ id: row.id.toString(), actor: row.actor?.name ?? row.actorType, action: row.action, target_type: row.targetType, target_id: row.targetId, result: row.result, correlation_id: row.correlationId, occurred_at: row.occurredAt.toISOString(), metadata: row.metadata })), 200, { page, page_size: pageSize, total });
  });
  app.get("/api/v1/settings", auth, async (_req, res) => data(res, await prisma.appSetting.findMany({ orderBy: { key: "asc" } })));
  app.patch("/api/v1/settings", auth, roles("ADM"), async (req, res) => {
    const input = validate(z.object({ timezone: z.enum(["Asia/Jakarta", "UTC"]), retention_days: z.object({ metrics: z.number().int().min(1).max(90), events: z.number().int().min(1).max(365), audit: z.number().int().min(30).max(730) }), alert_threshold_pct: z.number().min(50).max(100) }), req.body, res); if (!input) return;
    const rows = await prisma.$transaction(async (tx) => { const values = Object.entries(input); for (const [key, value] of values) await tx.appSetting.upsert({ where: { key }, create: { key, value: safe(value), updatedBy: req.actor!.id }, update: { value: safe(value), updatedBy: req.actor!.id } }); await audit(tx, req, "settings.updated", "settings", "general"); return tx.appSetting.findMany({ orderBy: { key: "asc" } }); });
    data(res, rows);
  });
  app.get("/api/v1/rules", auth, async (_req, res) => {
    const rules = await prisma.detectionRule.findMany({ include: { versions: { include: { changer: { select: { name: true } } }, orderBy: { version: "desc" }, take: 10 } }, orderBy: [{ category: "asc" }, { name: "asc" }] });
    data(res, rules.map((rule) => ({ ...rule, history: rule.versions.map((version) => ({ version: version.version, changed_at: version.changedAt.toISOString(), changed_by: version.changer?.name ?? "Sistem", config: version.config })) })));
  });
  app.patch("/api/v1/rules/:id", auth, roles("ADM"), async (req, res) => {
    const input = validate(z.object({ enabled: z.boolean(), version: z.number().int().positive(), config: z.record(z.string(), z.unknown()) }), req.body, res); if (!input) return;
    const rule = await prisma.detectionRule.findUnique({ where: { key: pathParam(req, "id") } }); if (!rule) return problem(res, 404, "NOT_FOUND", "Aturan tidak ditemukan.");
    const configSchemas: Record<string, z.ZodType> = {
      "agent.missed_heartbeat": z.object({ stale_seconds: z.number().int().min(30).max(600), severity: z.enum(["low", "medium", "high", "critical"]) }).strict(),
      "service.mysql_laragon": serviceRuleConfig,
      "service.cyberwatch_api": serviceRuleConfig,
      "security.login_failed": z.object({ threshold: z.number().int().min(2).max(100), window_minutes: z.number().int().min(1).max(60), severity: z.enum(["low", "medium", "high", "critical"]) }).strict(),
      "security.http_traffic_anomaly": trafficRuleConfig,
      "security.password_spray": z.object({ threshold: z.number().int().min(3).max(100), window_minutes: z.number().int().min(1).max(15), severity: z.enum(["low", "medium", "high", "critical"]) }).strict(),
      "security.firewall.denied": z.object({ threshold: z.number().int().min(2).max(10_000), window_minutes: z.number().int().min(1).max(60), severity: z.enum(["low", "medium", "high", "critical"]) }).strict(),
      "network.connection_limited": z.object({ threshold: z.number().int().min(2).max(10_000), window_minutes: z.number().int().min(1).max(60), severity: z.enum(["low", "medium", "high", "critical"]) }).strict(),
      "security.reverse_proxy.blocked": z.object({ threshold: z.number().int().min(2).max(10_000), window_minutes: z.number().int().min(1).max(60), severity: z.enum(["low", "medium", "high", "critical"]) }).strict(),
    };
    const config = configSchemas[rule.key]?.safeParse(input.config);
    if (!config?.success) return problem(res, 422, "INVALID_RULE_CONFIG", "Konfigurasi tidak sesuai skema aturan ini.");
    const result = await prisma.$transaction(async (tx) => {
      const nextVersion = input.version + 1;
      const changed = await tx.detectionRule.updateMany({ where: { id: rule.id, version: input.version }, data: { enabled: input.enabled, config: safe(config.data) as Prisma.InputJsonValue, version: nextVersion, modifiedBy: req.actor!.id } });
      if (!changed.count) throw Object.assign(new Error("conflict"), { status: 409 });
      const updated = await tx.detectionRule.findUniqueOrThrow({ where: { id: rule.id } });
      await tx.ruleVersion.create({ data: { ruleId: rule.id, version: nextVersion, config: safe(config.data) as Prisma.InputJsonValue, changedBy: req.actor!.id } });
      await audit(tx, req, "detection_rule.updated", "detection_rule", rule.key, { version: nextVersion });
      return updated;
    });
    data(res, result);
  });
  app.get("/api/v1/topology", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return data(res, { preview: true, nodes: [], edges: [] });
    const assets = await prisma.asset.findMany({ where: { environmentId: environment.id, archivedAt: null }, orderBy: { name: "asc" } });
    data(res, { preview: true, label: "Pratinjau P2", environment: environment.name, nodes: assets.map((asset) => ({ id: asset.publicId, label: asset.name, type: asset.type, criticality: asset.criticality })), edges: [] });
  });
}
