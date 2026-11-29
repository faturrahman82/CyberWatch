import type { Express } from "express";
import type { ApiRouteContext } from "./context.js";
import { getExternalMonitoringSnapshot } from "../external-monitoring.js";

export function registerExternalMonitoringRoutes(app: Express, context: ApiRouteContext) {
  app.get("/api/v1/integrations/monitoring", context.auth, (_req, res) => {
    context.data(res, getExternalMonitoringSnapshot());
  });
}
