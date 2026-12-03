import { ulid } from 'ulid'
import { z } from 'zod'
import { prisma } from '../db.js'
import type { ApiRouteContext } from './context.js'
import type { Express, Request } from 'express'

export function registerRecoveryReportsRoutes(app: Express, context: ApiRouteContext) {
  const { auth, roles, data, problem, validate, audit, pathParam, scope, staleSeconds } = context;

  app.get("/api/v1/backup-jobs", auth, async (_req, res) => data(res, await prisma.backupJob.findMany({ include: { asset: { select: { publicId: true, name: true } }, records: { orderBy: { startedAt: "desc" }, take: 5 } }, orderBy: { createdAt: "asc" } })));
  app.post("/api/v1/backup-jobs/:id/runs", auth, roles("ADM", "OPS"), async (req, res) => {
    const job = await prisma.backupJob.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!job?.enabled) return problem(res, 404, "NOT_FOUND", "Jadwal backup aktif tidak ditemukan.");
    const runId = ulid();
    const record = await prisma.$transaction(async (tx) => {
      const row = await tx.backupRecord.create({ data: { publicId: ulid(), jobId: job.id, runId, status: "queued", verificationStatus: "pending", startedAt: new Date() } });
      await tx.backgroundJob.create({ data: { publicId: ulid(), jobType: "backup_run", payload: { backup_record_id: row.publicId }, status: "queued", availableAt: new Date() } });
      await audit(tx, req, "backup.requested", "backup_record", row.publicId); return row;
    });
    data(res, record, 202);
  });
  app.get("/api/v1/backup-records", auth, async (req, res) => {
    const eligibleForRestore = req.query.eligible_for_restore === "true";
    const where = eligibleForRestore ? { status: "succeeded", verificationStatus: "verified", storageKey: { not: null }, sha256: { not: null } } : {};
    data(res, await prisma.backupRecord.findMany({ where, include: { job: { include: { asset: { select: { name: true } } } } }, orderBy: { startedAt: "desc" }, take: 100 }));
  });
  app.post("/api/v1/backup-records/:id/verify", auth, roles("ADM", "OPS"), async (req, res) => {
    const record = await prisma.backupRecord.findUnique({ where: { publicId: pathParam(req, "id") } }); if (!record?.storageKey || record.status !== "succeeded") return problem(res, 409, "BACKUP_NOT_READY", "Berkas backup belum berhasil dibuat.");
    await prisma.backgroundJob.create({ data: { publicId: ulid(), jobType: "backup_verify", payload: { backup_record_id: record.publicId }, status: "queued", availableAt: new Date() } });
    data(res, { id: record.publicId, verification_status: "queued" }, 202);
  });
  app.get("/api/v1/recovery-tests", auth, async (_req, res) => data(res, await prisma.recoveryTest.findMany({ include: { backupRecord: { select: { publicId: true, status: true, verificationStatus: true, sha256: true } }, requester: { select: { name: true } }, incident: { select: { publicId: true, title: true } } }, orderBy: { createdAt: "desc" }, take: 100 })));
  app.post("/api/v1/recovery-tests", auth, roles("ADM", "OPS"), async (req, res) => {
    const input = validate(z.object({ backup_record_id: z.string().length(26), target_config_key: z.literal("bgcw_recovery"), confirmed: z.literal(true), incident_id: z.string().length(26).optional() }), req.body, res); if (!input) return;
    const backup = await prisma.backupRecord.findUnique({ where: { publicId: input.backup_record_id }, include: { job: true } });
    if (!backup || backup.status !== "succeeded" || backup.verificationStatus !== "verified" || !backup.storageKey || !backup.sha256) return problem(res, 409, "BACKUP_UNVERIFIED", "Pemulihan hanya dapat dimulai dari backup yang sudah diverifikasi.");
    const incident = input.incident_id ? await prisma.incident.findUnique({ where: { publicId: input.incident_id } }) : null;
    if (input.incident_id && !incident) return problem(res, 422, "INVALID_INCIDENT", "Insiden tidak ditemukan.");
    const record = await prisma.$transaction(async (tx) => {
      const row = await tx.recoveryTest.create({ data: { publicId: ulid(), backupRecordId: backup.id, requestedBy: req.actor!.id, targetConfigKey: "bgcw_recovery", status: "queued", targetRtoS: backup.job.targetRtoS, targetRpoS: backup.job.targetRpoS, incidentId: incident?.id } });
      await tx.backgroundJob.create({ data: { publicId: ulid(), jobType: "recovery_test", payload: { recovery_test_id: row.publicId }, status: "queued", availableAt: new Date() } });
      await audit(tx, req, "recovery.requested", "recovery_test", row.publicId, { target: "bgcw_recovery" }); return row;
    });
    data(res, record, 202);
  });
  const reportRange = (req: Request) => {
    const start = typeof req.query.from === "string" && !Number.isNaN(Date.parse(req.query.from)) ? new Date(req.query.from) : new Date(Date.now() - 7 * 86400000);
    const end = typeof req.query.to === "string" && !Number.isNaN(Date.parse(req.query.to)) ? new Date(req.query.to) : new Date();
    return end > start && end.getTime() - start.getTime() <= 90 * 86400000 ? { start, end } : null;
  };
  app.get("/api/v1/reports", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return data(res, { events: [], coverage: 0, source: null });
    const range = reportRange(req); if (!range) return problem(res, 422, "INVALID_RANGE", "Rentang laporan maksimal 90 hari.");
    const { start, end } = range;
    const [events, incidents, backupCount, metricsCount] = await Promise.all([prisma.securityEvent.count({ where: { environmentId: environment.id, observedAt: { gte: start, lt: end } } }), prisma.incident.count({ where: { environmentId: environment.id, createdAt: { gte: start, lt: end } } }), prisma.backupRecord.count({ where: { startedAt: { gte: start, lt: end }, status: "succeeded", verificationStatus: "verified" } }), prisma.serverMetric.count({ where: { asset: { environmentId: environment.id }, observedAt: { gte: start, lt: end } } })]);
    data(res, { source: environment.source, environment: environment.publicId, from: start.toISOString(), to: end.toISOString(), security_events: events, incidents, verified_backups: backupCount, metric_samples: metricsCount, telemetry_coverage: await prisma.agent.count({ where: { asset: { environmentId: environment.id, archivedAt: null }, revokedAt: null, lastFreshHeartbeatAt: { gte: new Date(Date.now() - staleSeconds * 1000) } } }), note: metricsCount ? null : "Belum ada sampel metrik pada rentang ini." });
  });
  app.get("/api/v1/reports/export.csv", auth, async (req, res) => {
    const environment = await scope(req); if (!environment) return problem(res, 404, "ENVIRONMENT_NOT_FOUND", "Lingkungan tidak tersedia.");
    const range = reportRange(req); if (!range) return problem(res, 422, "INVALID_RANGE", "Rentang laporan maksimal 90 hari.");
    const rows = await prisma.securityEvent.findMany({ where: { environmentId: environment.id, observedAt: { gte: range.start, lt: range.end } }, include: { asset: { select: { name: true } } }, orderBy: { observedAt: "desc" }, take: 5000 });
    const csvCell = (value: unknown) => { const text = String(value ?? "").replace(/[\r\n]+/g, " "); const guarded = /^[=+@-]/.test(text) ? `'${text}` : text; return `"${guarded.replaceAll('"', '""')}"`; };
    const csv = ["waktu_utc,kategori,sumber,aset,actor_redacted", ...rows.map((row) => [row.observedAt.toISOString(), row.category, row.source, row.asset?.name ?? "", row.actorRef ?? ""].map(csvCell).join(","))].join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename=cyberwatch-events-${range.start.toISOString().slice(0, 10)}-${range.end.toISOString().slice(0, 10)}.csv`); res.send(`\uFEFF${csv}`);
  });
}
