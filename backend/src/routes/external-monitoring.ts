import type { Express } from "express";
import type { ApiRouteContext } from "./context.js";
import { getExternalMonitoringSnapshot, refreshExternalMonitoring } from "../external-monitoring.js";

export function registerExternalMonitoringRoutes(app: Express, context: ApiRouteContext) {
  app.get("/api/v1/integrations/monitoring", context.auth, async (_req, res) => {
    await refreshExternalMonitoring();
    context.data(res, getExternalMonitoringSnapshot());
  });
}
