import { ulid } from "ulid";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "./generated/prisma/client.js";

export const trafficRuleConfig = z.object({
  request_threshold: z.number().int().min(10).max(1_000_000),
  error_rate_percent: z.number().min(1).max(100),
  burst_multiplier: z.number().int().min(2).max(10).default(2),
  severity: z.enum(["low", "medium", "high", "critical"]),
}).strict();

export function trafficWindowQualifies(requestCount: number, error5xxCount: number, config: { request_threshold: number; error_rate_percent: number; burst_multiplier?: number }) {
  if (requestCount < config.request_threshold || requestCount <= 0) return false;
  const errorRate = error5xxCount / requestCount * 100;
  return errorRate >= config.error_rate_percent || requestCount >= config.request_threshold * (config.burst_multiplier ?? 2);
}

export async function evaluateTrafficWindow(
  tx: Prisma.TransactionClient,
  asset: { id: bigint; publicId: string; environmentId: bigint },
  window: { id: bigint; website: string; windowStart: Date; requestCount: number; error5xxCount: number },
) {
  const rule = await tx.detectionRule.findUnique({ where: { key: "security.http_traffic_anomaly" } });
  const config = trafficRuleConfig.safeParse(rule?.config).data;
  if (!rule || !config) return;

  const prefix = window.website
    ? `website-traffic:${asset.publicId}:${createHash("sha256").update(window.website).digest("hex").slice(0, 32)}:`
    : `traffic:${asset.publicId}:`;
  const [active, previousWindow] = await Promise.all([
    tx.alert.findFirst({ where: { ruleId: rule.id, assetId: asset.id, conditionState: "active", episodeKey: { startsWith: prefix } }, orderBy: { lastSeenAt: "desc" } }),
    tx.trafficWindow.findFirst({ where: { assetId: asset.id, website: window.website, id: { not: window.id } }, orderBy: { windowStart: "desc" } }),
  ]);
  if (previousWindow && previousWindow.windowStart > window.windowStart) return;
  const consecutive = Boolean(previousWindow && window.windowStart.getTime() - previousWindow.windowStart.getTime() === 60_000);
  const qualified = rule.enabled && trafficWindowQualifies(window.requestCount, window.error5xxCount, config);
  const errorRate = window.requestCount ? Number((window.error5xxCount / window.requestCount * 100).toFixed(1)) : 0;
  const latestWindow = {
    source: "apache_access_log",
    website: window.website || null,
    window_start: window.windowStart.toISOString(),
    request_count: window.requestCount,
    error_5xx_count: window.error5xxCount,
    error_rate_percent: errorRate,
    request_threshold: config.request_threshold,
    error_rate_threshold_percent: config.error_rate_percent,
    burst_threshold_requests: config.request_threshold * config.burst_multiplier,
    detection_reason: errorRate >= config.error_rate_percent ? "high_5xx_rate" : window.requestCount >= config.request_threshold * config.burst_multiplier ? "request_burst" : "below_threshold",
  };

  if (active) {
    const currentEvidence = active.evidence && typeof active.evidence === "object" && !Array.isArray(active.evidence) ? active.evidence as Record<string, unknown> : {};
    const triggerWindow = currentEvidence.trigger_window && typeof currentEvidence.trigger_window === "object" && !Array.isArray(currentEvidence.trigger_window)
      ? currentEvidence.trigger_window as Record<string, unknown>
      : currentEvidence;
    const recoveryWindows = qualified || !consecutive ? 0 : Number(currentEvidence.recovery_windows ?? 0) + 1;
    const recovered = recoveryWindows >= 2;
    await tx.alert.update({ where: { id: active.id }, data: {
      ...(qualified ? { lastSeenAt: new Date(window.windowStart.getTime() + 60_000), eventCount: { increment: BigInt(window.requestCount) } } : {}),
      ...(recovered ? { conditionState: "recovered", resolvedAt: new Date(window.windowStart.getTime() + 60_000) } : {}),
      evidence: {
        ...currentEvidence,
        latest_window: latestWindow,
        trigger_window: triggerWindow,
        peak_request_count: Math.max(Number(currentEvidence.peak_request_count ?? triggerWindow.request_count ?? 0), window.requestCount),
        recovery_windows: recoveryWindows,
      } as Prisma.InputJsonValue,
      version: { increment: 1 },
    } });
    return;
  }

  if (!qualified) return;
  await tx.alert.create({ data: {
    publicId: ulid(), environmentId: asset.environmentId, assetId: asset.id, ruleId: rule.id,
    ruleVersion: rule.version, episodeKey: `${prefix}${window.windowStart.getTime()}`,
    severity: config.severity, triageStatus: "new", conditionState: "active",
    firstSeenAt: window.windowStart, lastSeenAt: new Date(window.windowStart.getTime() + 60_000),
    eventCount: BigInt(window.requestCount), evidence: { ...latestWindow, trigger_window: latestWindow, latest_window: latestWindow, peak_request_count: window.requestCount, recovery_windows: 0 },
  } });
}
