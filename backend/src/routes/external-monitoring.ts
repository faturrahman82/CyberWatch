import type { Express } from "express";
import { ulid } from "ulid";
import { z } from "zod";
import type { ApiRouteContext } from "./context.js";
import { prisma } from "../db.js";
import { getExternalMonitoredServers, getExternalMonitoringSnapshot, refreshExternalMonitoring } from "../external-monitoring.js";

export function registerExternalMonitoringRoutes(app: Express, context: ApiRouteContext) {
  app.get("/api/v1/integrations/monitoring", context.auth, async (_req, res) => {
    await refreshExternalMonitoring(true);
    context.data(res, { ...getExternalMonitoringSnapshot(), servers: getExternalMonitoredServers() });
  });

  app.post("/api/v1/integrations/monitoring/assets", context.auth, context.roles("ADM"), async (req, res) => {
    const input = context.validate(z.object({ environment_id: z.string().length(26), key: z.string().max(120) }).strict(), req.body, res);
    if (!input) return;
    const environment = await prisma.environment.findFirst({ where: { publicId: input.environment_id, source: "live", active: true } });
    if (!environment) return context.problem(res, 422, "INVALID_ENVIRONMENT", "Pilih lingkungan live aktif.");
    await refreshExternalMonitoring();
    const server = getExternalMonitoredServers().find((item) => item.key === input.key);
    if (!server) return context.problem(res, 404, "EXTERNAL_SERVER_NOT_FOUND", "Server belum tersedia dari integrasi.");
    const asset = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM environments WHERE id = ${environment.id} FOR UPDATE`;
      const existing = await tx.asset.findUnique({
        where: { environmentId_externalMonitorKey: { environmentId: environment.id, externalMonitorKey: server.key } },
      });
      if (existing) return existing;
      const created = await tx.asset.create({ data: {
        publicId: ulid(), environmentId: environment.id, name: server.name.slice(0, 120),
        externalMonitorKey: server.key, type: "server", criticality: "medium", location: server.source,
      } });
      await context.audit(tx, req, "asset.external_registered", "asset", created.publicId, { external_key: server.key });
      return created;
    });
    if (asset.archivedAt) return context.problem(res, 409, "ASSET_ARCHIVED", "Aset terkait sudah diarsipkan.");
    return context.data(res, { id: asset.publicId, name: asset.name, external_monitor_key: asset.externalMonitorKey });
  });
}
