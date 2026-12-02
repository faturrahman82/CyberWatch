import { ulid } from "ulid";
import { z } from "zod";
import type { Prisma } from "./generated/prisma/client.js";

export const serviceProbes = ["mysql_laragon", "cyberwatch_api"] as const;
export const serviceRuleConfig = z.object({
  consecutive_failures: z.number().int().min(1).max(10),
  severity: z.enum(["low", "medium", "high", "critical"]),
}).strict();

type Probe = { observedAt: Date; result: string };
type ProbeState = {
  probeStatus: string | null;
  probeObservedAt: Date | null;
  probeStreak: number;
  probeStreakStartedAt: Date | null;
};

export function serviceHealth(service: ProbeState & { checks: Probe[] }, now: number, maxAgeMs: number) {
  const observedAt = service.probeObservedAt ?? service.checks[0]?.observedAt;
  const lastKnown = service.probeStatus ?? (service.checks[0]?.result === "offline" ? "degraded" : observedAt ? "healthy" : null);
  return {
    status: observedAt && now - observedAt.getTime() <= maxAgeMs ? lastKnown : "unknown",
    lastKnown,
  };
}

function nextProbeState(previous: ProbeState, probe: Probe, threshold: number, maxAgeMs: number): ProbeState {
  const failed = probe.result === "offline";
  const withinWindow = previous.probeObservedAt && probe.observedAt.getTime() - previous.probeObservedAt.getTime() <= maxAgeMs;
  const continues = withinWindow && (failed ? previous.probeStreak < 0 : previous.probeStreak > 0);
  const count = continues ? Math.min(10, Math.abs(previous.probeStreak) + 1) : 1;
  let probeStatus = previous.probeStatus;
  if (failed) {
    probeStatus = count >= threshold || probeStatus === "unavailable" ? "unavailable" : "degraded";
  } else if (!probeStatus || count >= 2) {
    probeStatus = "healthy";
  }

  return {
    probeStatus,
    probeObservedAt: probe.observedAt,
    probeStreak: failed ? -count : count,
    probeStreakStartedAt: continues ? previous.probeStreakStartedAt : probe.observedAt,
  };
}

export async function evaluateServiceProbe(
  tx: Prisma.TransactionClient,
  service: ProbeState & { id: bigint; publicId: string; assetId: bigint; probeConfigKey: string; asset: { environmentId: bigint } },
  probe: Probe & { id: bigint },
  receivedAt: Date,
  maxAgeMs: number,
) {
  const oldest = new Date(receivedAt.getTime() - maxAgeMs);
  if (probe.observedAt < oldest || (service.probeObservedAt && probe.observedAt <= service.probeObservedAt)) return;

  const rule = await tx.detectionRule.findUnique({ where: { key: `service.${service.probeConfigKey}` } });
  const config = serviceRuleConfig.safeParse(rule?.config).data;
  const threshold = config?.consecutive_failures ?? 3;
  const episodePrefix = `service:${service.publicId}`;
  const active = rule && await tx.alert.findFirst({
    where: { ruleId: rule.id, assetId: service.assetId, conditionState: "active", OR: [
      { episodeKey: episodePrefix },
      { episodeKey: { startsWith: `${episodePrefix}:` } },
    ] },
    select: { id: true },
  });

  let previous: ProbeState = service;
  if (!service.probeObservedAt) {
    const history = await tx.serviceCheck.findMany({
      where: { serviceId: service.id, id: { not: probe.id }, observedAt: { gte: oldest, lte: new Date(receivedAt.getTime() + 300_000) } },
      orderBy: [{ observedAt: "desc" }, { id: "desc" }],
      take: Math.max(threshold, 2),
    });
    const latest = history[0];
    if (latest && latest.observedAt >= probe.observedAt) return;
    for (const check of history.reverse()) {
      if (previous.probeObservedAt && check.observedAt <= previous.probeObservedAt) continue;
      previous = nextProbeState(previous, check, threshold, maxAgeMs);
    }
    if (active) previous = { ...previous, probeStatus: "unavailable" };
  }

  const state = nextProbeState(previous, probe, threshold, maxAgeMs);
  await tx.service.update({ where: { id: service.id }, data: state });

  if (active) {
    if (state.probeStreak === 2) {
      await tx.alert.update({ where: { id: active.id }, data: {
        conditionState: "recovered", resolvedAt: probe.observedAt, version: { increment: 1 },
      } });
    } else if (state.probeStreak < 0) {
      await tx.alert.update({ where: { id: active.id }, data: {
        lastSeenAt: probe.observedAt, eventCount: { increment: 1 },
      } });
    }
  } else if (rule?.enabled && state.probeStreak <= -threshold) {
    await tx.alert.create({ data: {
      publicId: ulid(), environmentId: service.asset.environmentId, assetId: service.assetId,
      ruleId: rule.id, ruleVersion: rule.version, episodeKey: `${episodePrefix}:${probe.id}`,
      severity: config?.severity ?? "high", triageStatus: "new", conditionState: "active",
      firstSeenAt: state.probeStreakStartedAt ?? probe.observedAt, lastSeenAt: probe.observedAt,
      eventCount: BigInt(-state.probeStreak),
    } });
  }
}
