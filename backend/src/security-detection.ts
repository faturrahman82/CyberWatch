import { createHash, createHmac } from "node:crypto";
import { ulid } from "ulid";
import { prisma } from "./db.js";
import type { Prisma } from "./generated/prisma/client.js";

export function pseudonymizeSource(value: string | undefined) {
  if (!value) return null;
  const key = process.env.DETECTION_HMAC_SECRET || process.env.SESSION_SECRET;
  if (!key) throw new Error("A detection pseudonym key must be configured.");
  return `[redacted:${createHmac("sha256", key).update(value).digest("hex").slice(0, 32)}]`;
}

export async function evaluatePasswordSpray(
  tx: Prisma.TransactionClient,
  event: { id: bigint; environmentId: bigint; assetId?: bigint | null; sourceRef: string; source?: string; website?: string | null; observedAt: Date },
) {
  const rule = await tx.detectionRule.findUnique({ where: { key: "security.password_spray" } });
  if (!rule?.enabled || !event.sourceRef) return;
  const config = rule.config && typeof rule.config === "object" && !Array.isArray(rule.config) ? rule.config as Record<string, unknown> : {};
  const threshold = Math.min(100, Math.max(3, Number(config.threshold ?? 5)));
  const windowMinutes = Math.min(15, Math.max(1, Number(config.window_minutes ?? 5)));
  const windowStart = new Date(event.observedAt.getTime() - windowMinutes * 60_000);
  const websiteKey = event.website ? `${createHash("sha256").update(event.website).digest("hex").slice(0, 12)}:` : "";
  const assetKey = event.assetId == null ? "none" : event.assetId.toString();
  const sourcePrefix = `security.password_spray:${event.source ?? "application"}:asset-${assetKey}:${websiteKey}${event.sourceRef.slice(-24)}:`;
  const [sourceEvents, active] = await Promise.all([
    tx.securityEvent.findMany({
      where: { environmentId: event.environmentId, assetId: event.assetId ?? null, source: event.source ?? "application", category: "security.login_failed", sourceRef: event.sourceRef, website: event.website ?? null, observedAt: { gte: windowStart, lte: event.observedAt } },
      select: { actorRef: true, observedAt: true },
      orderBy: { observedAt: "asc" },
    }),
    tx.alert.findFirst({ where: { ruleId: rule.id, environmentId: event.environmentId, assetId: event.assetId ?? null, conditionState: "active", episodeKey: { startsWith: sourcePrefix } }, orderBy: { lastSeenAt: "desc" } }),
  ]);
  const accountCount = new Set(sourceEvents.flatMap((row) => row.actorRef ? [row.actorRef] : [])).size;
  const previousEvidence = active?.evidence && typeof active.evidence === "object" && !Array.isArray(active.evidence) ? active.evidence as Record<string, unknown> : {};
  const severity = ["low", "medium", "high", "critical"].includes(String(config.severity)) ? String(config.severity) : "high";
  const evidence = {
    source: event.source === "website_auth" ? "website_auth" : "cyberwatch_login",
    website: event.website ?? null,
    source_ref: event.sourceRef,
    failed_attempts: sourceEvents.length,
    distinct_accounts: accountCount,
    distinct_account_threshold: threshold,
    window_minutes: windowMinutes,
    window_start: windowStart.toISOString(),
    window_end: event.observedAt.toISOString(),
  };

  if (active && event.observedAt.getTime() - active.lastSeenAt.getTime() <= windowMinutes * 60_000) {
    await tx.alert.update({ where: { id: active.id }, data: {
      lastSeenAt: event.observedAt,
      eventCount: BigInt(sourceEvents.length),
      evidence: { ...previousEvidence, ...evidence } as Prisma.InputJsonValue,
      version: { increment: 1 },
    } });
    return;
  }

  if (active) await tx.alert.update({ where: { id: active.id }, data: {
    conditionState: "recovered", resolvedAt: event.observedAt, evidence: { ...previousEvidence, recovery_at: event.observedAt.toISOString() } as Prisma.InputJsonValue, version: { increment: 1 },
  } });

  if (accountCount < threshold) return;
  const keySuffix = ulid();
  const lastEvent = sourceEvents.at(-1)?.observedAt ?? event.observedAt;
  await tx.alert.create({ data: {
    publicId: ulid(), environmentId: event.environmentId, assetId: event.assetId ?? null, ruleId: rule.id, ruleVersion: rule.version,
    episodeKey: `${sourcePrefix}${keySuffix}`, severity, triageStatus: "new", conditionState: "active",
    firstSeenAt: sourceEvents[0]?.observedAt ?? event.observedAt, lastSeenAt: lastEvent,
    eventCount: BigInt(sourceEvents.length), evidence: { ...evidence, recovery_windows: 0 },
  } });
}

export async function recoverQuietPasswordSprayAlerts(now = new Date()) {
  const rules = await prisma.detectionRule.findMany({ where: { key: "security.password_spray" }, select: { id: true, config: true } });
  let recovered = 0;
  for (const rule of rules) {
    const config = rule.config && typeof rule.config === "object" && !Array.isArray(rule.config) ? rule.config as Record<string, unknown> : {};
    const windowMinutes = Math.min(15, Math.max(1, Number(config.window_minutes ?? 5)));
    const result = await prisma.alert.updateMany({
      where: {
        ruleId: rule.id,
        conditionState: "active",
        episodeKey: { startsWith: "security.password_spray:" },
        lastSeenAt: { lt: new Date(now.getTime() - windowMinutes * 60_000) },
      },
      data: { conditionState: "recovered", resolvedAt: now, version: { increment: 1 } },
    });
    recovered += result.count;
  }
  return recovered;
}
