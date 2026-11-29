import { prisma } from "./db.js";

export const TELEMETRY_RETENTION_MS = 2 * 60 * 60 * 1000;

export async function pruneTelemetry(now = new Date()) {
  const cutoff = new Date(now.getTime() - TELEMETRY_RETENTION_MS);
  const [serverMetrics, agentHeartbeats, serviceChecks] = await prisma.$transaction([
    prisma.serverMetric.deleteMany({ where: { receivedAt: { lt: cutoff } } }),
    prisma.agentHeartbeat.deleteMany({ where: { receivedAt: { lt: cutoff } } }),
    prisma.serviceCheck.deleteMany({ where: { receivedAt: { lt: cutoff } } }),
  ]);

  return { cutoff, serverMetrics: serverMetrics.count, agentHeartbeats: agentHeartbeats.count, serviceChecks: serviceChecks.count };
}
