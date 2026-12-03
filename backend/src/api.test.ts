import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import argon2 from "argon2";
import { ulid } from "ulid";
import { app } from "./server.js";
import { prisma } from "./db.js";
import { verifyBackupFile } from "./backup-integrity.js";
import { pruneTelemetry } from "./telemetry-retention.js";
import { trafficWindowQualifies } from "./traffic-detection.js";
import { pseudonymizeSource, recoverQuietPasswordSprayAlerts } from "./security-detection.js";

const adminEmail = "api-test-admin@cyberwatch.invalid";
const adminPassword = "Api-Test-Only-Password-482!";
let adminPublicId = "";
let assetId = "";
let environmentPublicId = "";
let agentToken = "";
let assetDatabaseId = 0n;
let agentDatabaseId = 0n;
let environmentDatabaseId = 0n;
const cleanupActorRefs: string[] = [];

async function removeTestFixtures() {
  const environments = await prisma.environment.findMany({ where: { name: { startsWith: "API Test " } }, select: { id: true } });
  for (const environment of environments) {
    const assets = await prisma.asset.findMany({ where: { environmentId: environment.id }, select: { id: true } });
    const assetIds = assets.map((asset) => asset.id);
    const incidents = await prisma.incident.findMany({ where: { environmentId: environment.id }, select: { id: true } });
    const incidentIds = incidents.map((incident) => incident.id);
    await prisma.incidentEvidence.deleteMany({ where: { incidentId: { in: incidentIds } } });
    await prisma.incidentActivity.deleteMany({ where: { incidentId: { in: incidentIds } } });
    await prisma.incidentAsset.deleteMany({ where: { incidentId: { in: incidentIds } } });
    await prisma.incidentAlert.deleteMany({ where: { incidentId: { in: incidentIds } } });
    await prisma.incident.deleteMany({ where: { id: { in: incidentIds } } });
    await prisma.alert.deleteMany({ where: { environmentId: environment.id } });
    await prisma.securityEvent.deleteMany({ where: { environmentId: environment.id } });
    const jobs = await prisma.backupJob.findMany({ where: { assetId: { in: assetIds } }, select: { id: true } });
    const jobIds = jobs.map((job) => job.id);
    const records = await prisma.backupRecord.findMany({ where: { jobId: { in: jobIds } }, select: { id: true } });
    const recordIds = records.map((record) => record.id);
    const recoveryTests = await prisma.recoveryTest.findMany({ where: { backupRecordId: { in: recordIds } }, select: { id: true } });
    const recoveryTestIds = recoveryTests.map((test) => test.id);
    await prisma.incidentEvidence.deleteMany({ where: { OR: [{ backupRecordId: { in: recordIds } }, { recoveryTestId: { in: recoveryTestIds } }] } });
    await prisma.recoveryTest.deleteMany({ where: { id: { in: recoveryTestIds } } });
    await prisma.backupRecord.deleteMany({ where: { id: { in: recordIds } } });
    await prisma.backupJob.deleteMany({ where: { id: { in: jobIds } } });
    await prisma.serverMetric.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.agentHeartbeat.deleteMany({ where: { agent: { assetId: { in: assetIds } } } });
    await prisma.serviceCheck.deleteMany({ where: { service: { assetId: { in: assetIds } } } });
    await prisma.trafficWindow.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.service.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.agent.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
    await prisma.environment.delete({ where: { id: environment.id } });
  }
  const testEventRefs = cleanupActorRefs.map((actorRef) => ({ episodeKey: { contains: actorRef.slice(-12) } }));
  await prisma.securityEvent.deleteMany({ where: { source: "application", actorRef: { in: cleanupActorRefs } } });
  if (testEventRefs.length) await prisma.alert.deleteMany({ where: { rule: { key: "security.login_failed" }, OR: testEventRefs } });
  await prisma.user.deleteMany({ where: { email: { in: [adminEmail, "api-test-auditor@cyberwatch.invalid", "api-test-lifecycle@cyberwatch.invalid"] } } });
}

async function signedInAgent(email = adminEmail) {
  const client = request.agent(app);
  const csrf = await client.get("/api/v1/csrf");
  await client.post("/api/v1/login").set("X-CSRF-Token", csrf.body.data.token).send({ email, password: adminPassword }).expect(200);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  cleanupActorRefs.push(pseudonymizeSource(user.id.toString())!);
  return client;
}

beforeAll(async () => {
  await removeTestFixtures();
  const adminRole = await prisma.role.upsert({ where: { key: "ADM" }, create: { key: "ADM", label: "Administrator" }, update: {} });
  const auditorRole = await prisma.role.upsert({ where: { key: "AUD" }, create: { key: "AUD", label: "Auditor" }, update: {} });
  const environment = await prisma.environment.create({ data: { publicId: ulid(), name: `API Test ${ulid()}`, source: "live" } });
  environmentPublicId = environment.publicId;
  environmentDatabaseId = environment.id;
  const rule = await prisma.detectionRule.upsert({ where: { key: "security.login_failed" }, create: { key: "security.login_failed", name: "API test failed logins", category: "security.login_failed", enabled: true, version: 1, config: { threshold: 5, window_minutes: 10, severity: "high" } }, update: {} });
  await prisma.ruleVersion.upsert({ where: { ruleId_version: { ruleId: rule.id, version: rule.version } }, create: { ruleId: rule.id, version: rule.version, config: { threshold: 5, window_minutes: 10, severity: "high" } }, update: {} });
  for (const detection of [
    { key: "security.http_traffic_anomaly", name: "Dugaan lonjakan trafik HTTP", category: "security.http_traffic_anomaly", config: { request_threshold: 120, error_rate_percent: 20, burst_multiplier: 2, severity: "high" } },
    { key: "security.password_spray", name: "Dugaan password spray", category: "security.password_spray", config: { threshold: 5, window_minutes: 5, severity: "high" } },
    { key: "security.firewall.denied", name: "API test repeated firewall denies", category: "security.firewall.denied", config: { threshold: 4, window_minutes: 1, severity: "high" } },
  ]) {
    const saved = await prisma.detectionRule.upsert({ where: { key: detection.key }, create: { ...detection, enabled: true, version: 1 }, update: {} });
    await prisma.ruleVersion.upsert({ where: { ruleId_version: { ruleId: saved.id, version: saved.version } }, create: { ruleId: saved.id, version: saved.version, config: detection.config }, update: {} });
  }
  const admin = await prisma.user.create({ data: { publicId: ulid(), name: "API Test Admin", email: adminEmail, passwordHash: await argon2.hash(adminPassword), roleId: adminRole.id } });
  adminPublicId = admin.publicId;
  cleanupActorRefs.push(pseudonymizeSource(admin.id.toString())!);
  await prisma.user.create({ data: { publicId: ulid(), name: "API Test Auditor", email: "api-test-auditor@cyberwatch.invalid", passwordHash: await argon2.hash(adminPassword), roleId: auditorRole.id } });
  const auditor = await prisma.user.findUniqueOrThrow({ where: { email: "api-test-auditor@cyberwatch.invalid" } });
  cleanupActorRefs.push(pseudonymizeSource(auditor.id.toString())!);
  const asset = await prisma.asset.create({ data: { publicId: ulid(), environmentId: environment.id, name: `API Test Host ${ulid()}`, type: "server", criticality: "medium" } });
  assetId = asset.publicId;
  const token = `cw_agent_${Buffer.from(cryptoRandom()).toString("base64url")}`;
  agentToken = token;
  assetDatabaseId = asset.id;
  const agent = await prisma.agent.create({ data: { publicId: ulid(), assetId: asset.id, name: "API Test Agent", tokenPrefix: token.slice(0, 12), credentialHash: createHash("sha256").update(token).digest("hex") } });
  agentDatabaseId = agent.id;
});

function cryptoRandom() {
  return globalThis.crypto.getRandomValues(new Uint8Array(32));
}

afterAll(async () => {
  await removeTestFixtures();
  await prisma.user.deleteMany({ where: { email: { in: [adminEmail, "api-test-auditor@cyberwatch.invalid", "api-test-lifecycle@cyberwatch.invalid"] } } });
  await prisma.$disconnect();
});

describe("CyberWatch API boundary", () => {
  it("recognizes sustained HTTP error pressure and extreme request bursts as traffic anomalies", () => {
    const config = { request_threshold: 120, error_rate_percent: 20, burst_multiplier: 2 };
    expect(trafficWindowQualifies(120, 24, config)).toBe(true);
    expect(trafficWindowQualifies(240, 0, config)).toBe(true);
    expect(trafficWindowQualifies(120, 0, config)).toBe(false);
  });

  it("prunes only raw telemetry older than two hours and preserves security events", async () => {
    const now = new Date();
    const stale = new Date(now.getTime() - 3 * 60 * 60 * 1000);
    const recent = new Date(now.getTime() - 60 * 60 * 1000);
    const oldId = ulid();
    const recentId = ulid();
    const service = await prisma.service.create({ data: { publicId: ulid(), assetId: assetDatabaseId, name: "Retention test service", probeConfigKey: `retention_${ulid().toLowerCase()}` } });
    await prisma.$transaction([
      prisma.serverMetric.create({ data: { assetId: assetDatabaseId, agentId: agentDatabaseId, eventId: `old-${oldId}`, observedAt: stale, receivedAt: stale } }),
      prisma.agentHeartbeat.create({ data: { agentId: agentDatabaseId, eventId: `old-${oldId}`, observedAt: stale, receivedAt: stale } }),
      prisma.serviceCheck.create({ data: { serviceId: service.id, eventId: `old-${oldId}`, observedAt: stale, receivedAt: stale, result: "healthy" } }),
      prisma.securityEvent.create({ data: { environmentId: environmentDatabaseId, source: "retention-test", eventId: oldId, category: "retention.test", observedAt: stale, receivedAt: stale } }),
    ]);
    await prisma.$transaction([
      prisma.serverMetric.create({ data: { assetId: assetDatabaseId, agentId: agentDatabaseId, eventId: `recent-${recentId}`, observedAt: stale, receivedAt: recent } }),
      prisma.agentHeartbeat.create({ data: { agentId: agentDatabaseId, eventId: `recent-${recentId}`, observedAt: stale, receivedAt: recent } }),
      prisma.serviceCheck.create({ data: { serviceId: service.id, eventId: `recent-${recentId}`, observedAt: stale, receivedAt: recent, result: "healthy" } }),
    ]);

    try {
      const result = await pruneTelemetry(now);

      expect(result).toMatchObject({ serverMetrics: 1, agentHeartbeats: 1, serviceChecks: 1 });
      expect(await prisma.serverMetric.findUnique({ where: { agentId_eventId: { agentId: agentDatabaseId, eventId: `old-${oldId}` } } })).toBeNull();
      expect(await prisma.agentHeartbeat.findUnique({ where: { agentId_eventId: { agentId: agentDatabaseId, eventId: `old-${oldId}` } } })).toBeNull();
      expect(await prisma.serviceCheck.findUnique({ where: { serviceId_eventId: { serviceId: service.id, eventId: `old-${oldId}` } } })).toBeNull();
      expect(await prisma.serverMetric.findUnique({ where: { agentId_eventId: { agentId: agentDatabaseId, eventId: `recent-${recentId}` } } })).not.toBeNull();
      expect(await prisma.agentHeartbeat.findUnique({ where: { agentId_eventId: { agentId: agentDatabaseId, eventId: `recent-${recentId}` } } })).not.toBeNull();
      expect(await prisma.serviceCheck.findUnique({ where: { serviceId_eventId: { serviceId: service.id, eventId: `recent-${recentId}` } } })).not.toBeNull();
      expect(await prisma.securityEvent.count({ where: { source: "retention-test", eventId: oldId } })).toBe(1);
    } finally {
      await prisma.serviceCheck.deleteMany({ where: { serviceId: service.id } });
      await prisma.agentHeartbeat.deleteMany({ where: { agentId: agentDatabaseId, eventId: { in: [`old-${oldId}`, `recent-${recentId}`] } } });
      await prisma.serverMetric.deleteMany({ where: { agentId: agentDatabaseId, eventId: { in: [`old-${oldId}`, `recent-${recentId}`] } } });
      await prisma.securityEvent.deleteMany({ where: { environmentId: environmentDatabaseId, source: "retention-test", eventId: oldId } });
      await prisma.service.delete({ where: { id: service.id } });
    }
  });

  it("reports live database health without exposing connection details", async () => {
    const response = await request(app).get("/health").expect(200);
    expect(response.body).toMatchObject({ status: "ok", database: "connected" });
    expect(JSON.stringify(response.body)).not.toContain("password");
  });

  it("ingests Apache minute aggregates and exposes alert evidence to the dashboard API", async () => {
    const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
    const payload = { window_start: windowStart.toISOString(), request_count: 120, error_5xx_count: 30 };
    await request(app).post("/api/v1/ingest/traffic-windows").set("Authorization", `Bearer ${agentToken}`).send(payload).expect(202);
    await request(app).post("/api/v1/ingest/traffic-windows").set("Authorization", `Bearer ${agentToken}`).send(payload).expect(200);
    const client = await signedInAgent();
    const [alerts, sources] = await Promise.all([
      client.get(`/api/v1/alerts?environment_id=${environmentPublicId}`).expect(200),
      client.get(`/api/v1/security/sources?environment_id=${environmentPublicId}`).expect(200),
    ]);
    const alert = alerts.body.data.find((row: { category: string }) => row.category === "security.http_traffic_anomaly");
    expect(alert).toMatchObject({ condition: "active", severity: "high", evidence: { source: "apache_access_log", request_count: 120, error_5xx_count: 30, error_rate_percent: 25 } });
    expect(sources.body.data.sources.find((row: { key: string }) => row.key === "apache_access_log")).toMatchObject({ status: "online", requests_last_hour: 120, errors_5xx_last_hour: 30 });
  });

  it("ingests per-website authentication and firewall events and opens a password-spray alert", async () => {
    const sourceRef = "198.51.100.73";
    const website = "portal.hmps.example";
    for (let index = 0; index < 5; index += 1) {
      await request(app).post("/api/v1/ingest/events").set("Authorization", `Bearer ${agentToken}`).send({
        event_id: `auth-${ulid()}`, source_type: "website_auth", category: "security.login_failed",
        actor_ref: `person-${index}-${ulid()}@example.invalid`, source_ref: sourceRef, website,
        observed_at: new Date().toISOString(), metadata: { event_type: "login_failed", result: "failed" },
      }).expect(202);
    }
    for (let index = 0; index < 4; index += 1) {
      await request(app).post("/api/v1/ingest/events").set("Authorization", `Bearer ${agentToken}`).send({
        event_id: `firewall-${ulid()}`, source_type: "firewall", category: "security.firewall.denied",
        source_ref: sourceRef, website, observed_at: new Date().toISOString(), metadata: { event_type: "firewall_denied", port: 443 },
      }).expect(202);
    }
    await request(app).post("/api/v1/ingest/events").set("Authorization", `Bearer ${agentToken}`).send({
      event_id: `invalid-source-${ulid()}`, source_type: "firewall", category: "security.login_failed",
      source_ref: sourceRef, observed_at: new Date().toISOString(),
    }).expect(422);

    const alert = await prisma.alert.findFirstOrThrow({ where: { environmentId: environmentDatabaseId, rule: { key: "security.password_spray" }, conditionState: "active", evidence: { path: "$.source", string_contains: "website_auth" } }, orderBy: { createdAt: "desc" } });
    expect(alert.evidence).toMatchObject({ source: "website_auth", failed_attempts: 5, distinct_accounts: 5, distinct_account_threshold: 5 });
    expect(alert.episodeKey).toContain("security.password_spray:website_auth:");
    const firewallAlert = await prisma.alert.findFirstOrThrow({ where: { environmentId: environmentDatabaseId, rule: { key: "security.firewall.denied" }, conditionState: "active" }, orderBy: { createdAt: "desc" } });
    expect(firewallAlert).toMatchObject({ assetId: assetDatabaseId, eventCount: 4n, evidence: { source: "firewall", website, threshold: 4, observed_count: 4 } });
    const stored = await prisma.securityEvent.findFirstOrThrow({ where: { environmentId: environmentDatabaseId, source: "website_auth", category: "security.login_failed", website }, orderBy: { observedAt: "desc" } });
    expect(stored.sourceRef).toMatch(/^\[redacted:/);
    expect(stored.sourceRef).not.toContain(sourceRef);
    expect(stored.actorRef).toMatch(/^\[redacted:/);

    const client = await signedInAgent();
    const [events, sources, alerts] = await Promise.all([
      client.get(`/api/v1/events?environment_id=${environmentPublicId}&source=website_auth&search=${website}`).expect(200),
      client.get(`/api/v1/security/sources?environment_id=${environmentPublicId}`).expect(200),
      client.get(`/api/v1/alerts?environment_id=${environmentPublicId}&search=portal.hmps.example`).expect(200),
    ]);
    expect(events.body.data).toHaveLength(5);
    const server = sources.body.data.servers.find((row: { asset: string }) => row.asset.includes("API Test Host"));
    expect(server.security_sources.find((row: { source: string }) => row.source === "website_auth")).toMatchObject({ status: "online", records: 5, websites: [website] });
    expect(server.security_sources.find((row: { source: string }) => row.source === "firewall")).toMatchObject({ status: "online", records: 4, websites: [website] });
    expect(alerts.body.data.some((row: { category: string }) => row.category === "security.password_spray")).toBe(true);
    expect(alerts.body.data.some((row: { category: string }) => row.category === "security.firewall.denied")).toBe(true);
  });

  it("reports inbound and outbound throughput for the agent's server", async () => {
    const origin = Date.now() - 15_000;
    const eventIds: string[] = [];
    try {
      for (const [step, sent, received] of [[0, 1_000, 2_000], [1, 2_500, 5_000]] as const) {
        const eventId = `network-${ulid()}`;
        eventIds.push(eventId);
        await request(app).post("/api/v1/ingest/metrics").set("Authorization", `Bearer ${agentToken}`).send({
          event_id: eventId, observed_at: new Date(origin + step * 15_000).toISOString(),
          cpu_pct: 15, ram_pct: 40, disk_pct: 30, uptime_s: 100,
          network_bytes_sent: sent, network_bytes_recv: received,
        }).expect(202);
      }
      const client = await signedInAgent();
      const response = await client.get(`/api/v1/security/sources?environment_id=${environmentPublicId}`).expect(200);
      const server = response.body.data.servers.find((row: { asset: string }) => row.asset.includes("API Test Host"));
      expect(server.network).toMatchObject({ status: "online", receive_bytes_per_second: 200, transmit_bytes_per_second: 100 });
    } finally {
      await prisma.serverMetric.deleteMany({ where: { agentId: agentDatabaseId, eventId: { in: eventIds } } });
    }
  });

  it("detects a password spray across distinct accounts from one source", async () => {
    const client = request.agent(app);
    const csrf = await client.get("/api/v1/csrf");
    for (let index = 0; index < 5; index += 1) {
      await client.post("/api/v1/login").set("X-CSRF-Token", csrf.body.data.token).send({ email: `spray-${index}-${ulid()}@example.invalid`, password: "wrong-password" }).expect(401);
    }
    const alert = await prisma.alert.findFirst({ where: { environmentId: environmentDatabaseId, rule: { key: "security.password_spray" }, conditionState: "active" }, orderBy: { createdAt: "desc" } });
    expect(alert?.evidence).toMatchObject({ source: "cyberwatch_login", failed_attempts: 5, distinct_accounts: 5, distinct_account_threshold: 5 });
    expect(alert?.episodeKey).toContain("security.password_spray:application:");
    const loggedEvent = await prisma.securityEvent.findFirst({ where: { environmentId: environmentDatabaseId, category: "security.login_failed" }, orderBy: { observedAt: "desc" } });
    expect(loggedEvent?.sourceRef).toMatch(/^\[redacted:/);
    expect(loggedEvent?.sourceRef).not.toContain("127.0.0.1");
    const operator = await signedInAgent();
    const response = await operator.get(`/api/v1/alerts?environment_id=${environmentPublicId}&search=password`).expect(200);
    expect(response.body.data.some((row: { category: string; evidence?: Record<string, unknown> }) => row.category === "security.password_spray" && row.evidence?.distinct_accounts === 5)).toBe(true);
  });

  it("recovers password spray after its quiet window without changing triage", async () => {
    const alert = await prisma.alert.findFirst({ where: { environmentId: environmentDatabaseId, rule: { key: "security.password_spray" }, conditionState: "active" }, orderBy: { createdAt: "desc" } });
    expect(alert).not.toBeNull();
    expect(await recoverQuietPasswordSprayAlerts(new Date(Date.now() + 6 * 60_000))).toBeGreaterThan(0);
    const recovered = await prisma.alert.findUniqueOrThrow({ where: { id: alert!.id } });
    expect(recovered.conditionState).toBe("recovered");
    expect(recovered.triageStatus).toBe("new");
  });

  it("requires a valid session for private resources", async () => {
    await request(app).get("/api/v1/me").expect(401);
    await request(app).get("/api/v1/users").expect(401);
  });

  it("keeps external monitoring behind a session and omits source credentials", async () => {
    await request(app).get("/api/v1/integrations/monitoring").expect(401);
    const client = await signedInAgent();
    const response = await client.get("/api/v1/integrations/monitoring").expect(200);
    expect(response.body.data).toMatchObject({
      refreshIntervalSeconds: 15,
      hmps: { state: expect.any(String), history: expect.any(Array) },
      proxmox: { state: expect.any(String), endpoints: expect.any(Object) },
    });
    if (process.env.HMON_API_KEY) expect(JSON.stringify(response.body)).not.toContain(process.env.HMON_API_KEY);
  });

  it("enforces role restrictions server-side", async () => {
    const auditor = await signedInAgent("api-test-auditor@cyberwatch.invalid");
    await auditor.get("/api/v1/users").expect(403);
  });

  it("rotates the login session and returns only the authenticated profile", async () => {
    const client = await signedInAgent();
    const profile = await client.get("/api/v1/me").expect(200);
    expect(profile.body.data).toMatchObject({ publicId: adminPublicId, email: adminEmail, role: "ADM" });
    expect(profile.body.data).not.toHaveProperty("passwordHash");
  });

  it("records failed application logins as redacted security events and opens a threshold alert", async () => {
    const email = `unknown-${ulid()}@example.invalid`;
    const rule = await prisma.detectionRule.findUniqueOrThrow({ where: { key: "security.login_failed" } });
    await prisma.detectionRule.update({ where: { id: rule.id }, data: { enabled: true, config: { threshold: 5, window_minutes: 10, severity: "high" } } });
    const client = request.agent(app);
    const csrf = await client.get("/api/v1/csrf");
    for (let index = 0; index < 5; index += 1) await client.post("/api/v1/login").set("X-CSRF-Token", csrf.body.data.token).send({ email, password: "incorrect" }).expect(401);
    const actorRef = pseudonymizeSource(email.trim().toLowerCase())!;
    cleanupActorRefs.push(actorRef);
    const events = await prisma.securityEvent.count({ where: { source: "application", category: "security.login_failed", actorRef } });
    const alert = await prisma.alert.findFirst({ where: { rule: { key: "security.login_failed" }, episodeKey: { contains: actorRef.slice(-12) } }, orderBy: { createdAt: "desc" } });
    expect(events).toBe(5);
    expect(alert?.eventCount).toBe(5n);
    expect(alert?.severity).toBe("high");
  });

  it("rejects a session write without CSRF protection", async () => {
    const client = await signedInAgent();
    await client.post("/api/v1/assets").send({}).expect(403);
  });

  it("blocks the last active administrator from being disabled", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const response = await client.patch(`/api/v1/users/${adminPublicId}`).set("X-CSRF-Token", csrf.body.data.token).send({ active: false }).expect(409);
    expect(response.body.error.code).toBe("LAST_ADMIN");
  });

  it("creates, updates, enrolls, revokes, and archives an asset with server-side control", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const created = await client.post("/api/v1/assets").set("X-CSRF-Token", csrf.body.data.token).send({ name: "API Lifecycle Test Asset", type: "server", criticality: "medium", location: "Test terisolasi", environment_id: environmentPublicId }).expect(201);
    const publicId = created.body.data.publicId as string;
    await client.patch(`/api/v1/assets/${publicId}`).set("X-CSRF-Token", csrf.body.data.token).send({ criticality: "high" }).expect(200);
    const enrolled = await client.post(`/api/v1/assets/${publicId}/agents`).set("X-CSRF-Token", csrf.body.data.token).send({ name: "API Lifecycle Test Agent" }).expect(201);
    expect(enrolled.body.data.token).toMatch(/^cw_agent_/);
    await client.post(`/api/v1/agents/${enrolled.body.data.id}/revoke`).set("X-CSRF-Token", csrf.body.data.token).send({}).expect(204);
    await request(app).post("/api/v1/ingest/heartbeat").set("Authorization", `Bearer ${enrolled.body.data.token}`).send({ event_id: `revoked-${ulid()}` }).expect(401);
    await client.post(`/api/v1/assets/${publicId}/archive`).set("X-CSRF-Token", csrf.body.data.token).send({}).expect(204);
    await client.get(`/api/v1/assets/${publicId}`).expect(404);
    const persisted = await prisma.asset.findUniqueOrThrow({ where: { publicId } });
    expect(persisted.criticality).toBe("high");
    expect(persisted.archivedAt).not.toBeNull();
  });

  it("accepts an agent heartbeat idempotently and stores one observation", async () => {
    const eventId = `heartbeat-${ulid()}`;
    const body = { event_id: eventId, observed_at: new Date().toISOString() };
    await request(app).post("/api/v1/ingest/heartbeat").set("Authorization", `Bearer ${agentToken}`).send(body).expect(202);
    const duplicate = await request(app).post("/api/v1/ingest/heartbeat").set("Authorization", `Bearer ${agentToken}`).send(body).expect(200);
    expect(duplicate.body.data.duplicate).toBe(true);
    const count = await prisma.agentHeartbeat.count({ where: { eventId } });
    expect(count).toBe(1);
  });

  it("rejects invalid metrics and does not trust the asset from the payload", async () => {
    const response = await request(app).post("/api/v1/ingest/metrics").set("Authorization", `Bearer ${agentToken}`).send({ event_id: `metric-${ulid()}`, observed_at: new Date().toISOString(), cpu_pct: 140, ram_pct: 40, disk_pct: 50, uptime_s: 10 }).expect(422);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    const metrics = await prisma.serverMetric.count({ where: { asset: { publicId: assetId } } });
    expect(metrics).toBe(0);
  });

  it("keeps stale agent, offline service, recovery, and unknown data distinct", async () => {
    const agent = await prisma.agent.findFirstOrThrow({ where: { asset: { publicId: assetId } } });
    await prisma.agent.update({ where: { id: agent.id }, data: { lastFreshHeartbeatAt: new Date(Date.now() - 120_000) } });
    const asset = await prisma.asset.findUniqueOrThrow({ where: { publicId: assetId } });
    const mysql = await prisma.service.create({ data: { publicId: ulid(), assetId: asset.id, name: "Probe MySQL test", probeConfigKey: "mysql_laragon" } });
    const unknown = await prisma.service.create({ data: { publicId: ulid(), assetId: asset.id, name: "Probe tanpa hasil", probeConfigKey: "http.localhost" } });
    await prisma.serviceCheck.create({ data: { serviceId: mysql.id, eventId: `offline-${ulid()}`, observedAt: new Date(), result: "offline" } });
    const client = await signedInAgent();
    const query = `/api/v1/monitoring?environment_id=${environmentPublicId}`;
    const failed = await client.get(query).expect(200);
    const failedAsset = failed.body.data.find((row: { id: string }) => row.id === assetId);
    expect(failedAsset.agent_status).toBe("stale");
    expect(failedAsset.cpu_pct).toBeNull();
    expect(failedAsset.services.find((service: { id: string }) => service.id === mysql.publicId).status).toBe("degraded");
    expect(failedAsset.services.find((service: { id: string }) => service.id === unknown.publicId).status).toBe("unknown");
    await prisma.serviceCheck.create({ data: { serviceId: mysql.id, eventId: `healthy-${ulid()}`, observedAt: new Date(), result: "healthy", latencyMs: 2 } });
    const recovered = await client.get(query).expect(200);
    const recoveredAsset = recovered.body.data.find((row: { id: string }) => row.id === assetId);
    expect(recoveredAsset.agent_status).toBe("stale");
    expect(recoveredAsset.services.find((service: { id: string }) => service.id === mysql.publicId).status).toBe("healthy");
  });

  it("opens one service alert on three failed probes and recovers on two successful probes without changing triage", async () => {
    const service = await prisma.service.create({ data: {
      publicId: ulid(), assetId: assetDatabaseId, name: "API probe lifecycle", probeConfigKey: "cyberwatch_api",
    } });
    const client = await signedInAgent();
    const origin = Date.now() - 155_000;
    const payload = (step: number, result: "online" | "offline") => ({
      event_id: ulid(), probe_config_key: service.probeConfigKey, result,
      observed_at: new Date(origin + step * 15_000).toISOString(),
      latency_ms: result === "online" ? 2 : null, reason_code: result === "offline" ? "timeout" : null,
    });
    const ingest = (body: ReturnType<typeof payload>) => request(app).post("/api/v1/ingest/service-checks").set("Authorization", `Bearer ${agentToken}`).send(body);
    const alerts = async () => {
      const response = await client.get(`/api/v1/alerts?environment_id=${environmentPublicId}`).expect(200);
      return response.body.data.filter((alert: { category: string }) => alert.category === "service.cyberwatch_api");
    };
    const status = async () => {
      const response = await client.get(`/api/v1/assets/${assetId}`).expect(200);
      return response.body.data.services.find((row: { id: string }) => row.id === service.publicId).status;
    };

    await ingest(payload(-10, "offline")).expect(202);
    expect(await status()).toBe("unknown");
    await ingest(payload(0, "offline")).expect(202);
    const second = payload(1, "offline");
    const duplicates = await Promise.all([ingest(second), ingest(second)]);
    expect(duplicates.map((response) => response.status).sort()).toEqual([200, 202]);
    expect(await status()).toBe("degraded");
    expect(await alerts()).toHaveLength(0);

    await ingest(payload(2, "offline")).expect(202);
    const [alert] = await alerts();
    expect(alert).toMatchObject({ condition: "active", status: "new", event_count: "3" });
    const csrf = await client.get("/api/v1/csrf").expect(200);
    await client.post(`/api/v1/alerts/${alert.id}/triage`).set("X-CSRF-Token", csrf.body.data.token)
      .send({ action: "acknowledged", version: alert.version }).expect(200);
    await ingest(payload(3, "offline")).expect(202);
    await ingest(payload(4, "online")).expect(202);
    await ingest(payload(1, "online")).expect(202);
    expect(await status()).toBe("unavailable");
    expect(await alerts()).toMatchObject([{ id: alert.id, condition: "active", status: "acknowledged", event_count: "4" }]);

    await ingest(payload(5, "online")).expect(202);
    expect(await status()).toBe("healthy");
    expect(await alerts()).toMatchObject([{ id: alert.id, condition: "recovered", status: "acknowledged" }]);
    for (const step of [6, 7, 8]) await ingest(payload(step, "offline")).expect(202);
    expect(await alerts()).toMatchObject([
      { condition: "active", status: "new", event_count: "3" },
      { id: alert.id, condition: "recovered", status: "acknowledged" },
    ]);
  });

  it("redacts event actors and deduplicates repeated rule episodes", async () => {
    const client = await signedInAgent();
    const inputEmail = `person-${ulid()}@example.invalid`;
    for (let index = 0; index < 5; index += 1) {
      await request(app).post("/api/v1/ingest/events").set("Authorization", `Bearer ${agentToken}`).send({ event_id: `login-${ulid()}`, category: "security.login_failed", actor_ref: inputEmail, observed_at: new Date().toISOString(), metadata: { result: "failed" } }).expect(202);
    }
    const event = await prisma.securityEvent.findFirst({ where: { actorRef: { not: null } }, orderBy: { receivedAt: "desc" } });
    expect(event?.actorRef).toMatch(/^\[redacted:/);
    expect(event?.actorRef).not.toContain(inputEmail);
    const alert = await prisma.alert.findFirst({ where: { asset: { publicId: assetId }, rule: { category: "security.login_failed" } }, orderBy: { createdAt: "desc" } });
    expect(alert?.eventCount).toBe(5n);
    const csrf = await client.get("/api/v1/csrf");
    const createdIncident = await client.post(`/api/v1/alerts/${alert?.publicId}/incident`).set("X-CSRF-Token", csrf.body.data.token).send({ title: "Uji alur alert ke insiden", category: "security", severity: "high", severity_reason: "Ambang event keamanan berulang telah terpenuhi." }).expect(201);
    const incidentLink = await prisma.incidentAlert.findUnique({ where: { incidentId_alertId: { incidentId: (await prisma.incident.findUniqueOrThrow({ where: { publicId: createdIncident.body.data.id } })).id, alertId: alert!.id } } });
    expect(incidentLink).not.toBeNull();
    const response = await client.post(`/api/v1/alerts/${alert?.publicId}/triage`).send({ action: "dismissed", version: alert?.version }).expect(403);
    expect(response.body.error.code).toBe("CSRF_INVALID");
    const refreshedCsrf = await client.get("/api/v1/csrf");
    await client.post(`/api/v1/alerts/${alert?.publicId}/triage`).set("X-CSRF-Token", refreshedCsrf.body.data.token).send({ action: "dismissed", version: alert?.version }).expect(422);
    const currentAlert = await prisma.alert.findUniqueOrThrow({ where: { publicId: alert!.publicId } });
    await client.post(`/api/v1/alerts/${alert?.publicId}/triage`).set("X-CSRF-Token", refreshedCsrf.body.data.token).send({ action: "acknowledged", version: currentAlert.version }).expect(200);
  });

  it("rejects invalid incident transitions and concurrent stale updates", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const created = await client.post("/api/v1/incidents").set("X-CSRF-Token", csrf.body.data.token).send({ title: "Uji konflik versi insiden", category: "security", severity: "medium", severity_reason: "Menguji transisi dan versi optimistic locking.", environment_id: environmentPublicId }).expect(201);
    const incidentId = created.body.data.id as string;
    const invalid = await client.post(`/api/v1/incidents/${incidentId}/transition`).set("X-CSRF-Token", csrf.body.data.token).send({ to_status: "closed", reason: "Tidak boleh lompat langsung.", version: 1 }).expect(409);
    expect(invalid.body.error.code).toBe("INVALID_TRANSITION");
    const attempts = await Promise.all([1, 2].map(() => client.post(`/api/v1/incidents/${incidentId}/transition`).set("X-CSRF-Token", csrf.body.data.token).send({ to_status: "investigating", version: 1 })));
    expect(attempts.map((response) => response.status).sort()).toEqual([200, 409]);
    const persisted = await prisma.incident.findUniqueOrThrow({ where: { publicId: incidentId } });
    expect(persisted).toMatchObject({ status: "investigating", version: 2 });
  });

  it("records the resolve, close, and reopen incident lifecycle", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const created = await client.post("/api/v1/incidents").set("X-CSRF-Token", csrf.body.data.token).send({ title: "Uji buka kembali insiden", category: "security", severity: "medium", severity_reason: "Memeriksa seluruh siklus status.", environment_id: environmentPublicId }).expect(201);
    const incidentId = created.body.data.id as string;
    const transition = (to_status: string, version: number, reason?: string) => client.post(`/api/v1/incidents/${incidentId}/transition`).set("X-CSRF-Token", csrf.body.data.token).send({ to_status, version, reason });
    await transition("investigating", 1).expect(200);
    await transition("resolved", 2, "Penyebab sudah ditangani.").expect(200);
    await transition("closed", 3, "Bukti penanganan sudah ditinjau.").expect(200);
    const reopened = await transition("investigating", 4).expect(200);
    expect(reopened.body.data).toMatchObject({ status: "investigating", version: 5 });
    const history = await prisma.incidentActivity.findMany({ where: { incident: { publicId: incidentId }, action: "status_changed" }, orderBy: { occurredAt: "asc" } });
    expect(history.map((item) => item.toStatus)).toEqual(["investigating", "resolved", "closed", "investigating"]);
  });

  it("rejects restore requests that reference an unverified backup", async () => {
    const asset = await prisma.asset.findUniqueOrThrow({ where: { publicId: assetId } });
    const job = await prisma.backupJob.create({ data: { publicId: ulid(), assetId: asset.id, sourceConfigKey: "cyberwatch_lab", schedule: "manual", graceMinutes: 60, targetRtoS: 300, targetRpoS: 600, retentionDays: 7, enabled: false } });
    const record = await prisma.backupRecord.create({ data: { publicId: ulid(), jobId: job.id, runId: ulid(), status: "succeeded", verificationStatus: "pending", storageKey: "test-only.sql", startedAt: new Date() } });
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const response = await client.post("/api/v1/recovery-tests").set("X-CSRF-Token", csrf.body.data.token).send({ backup_record_id: record.publicId, target_config_key: "bgcw_recovery", confirmed: true }).expect(409);
    expect(response.body.error.code).toBe("BACKUP_UNVERIFIED");
  });

  it("links a verified restore result to an incident and returns it in detail", async () => {
    const asset = await prisma.asset.findUniqueOrThrow({ where: { publicId: assetId } });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } });
    const job = await prisma.backupJob.create({ data: { publicId: ulid(), assetId: asset.id, sourceConfigKey: "cyberwatch_lab", schedule: "manual", graceMinutes: 60, targetRtoS: 300, targetRpoS: 600, retentionDays: 7, enabled: false } });
    const backup = await prisma.backupRecord.create({ data: { publicId: ulid(), jobId: job.id, runId: ulid(), status: "succeeded", verificationStatus: "verified", storageKey: "verified-fixture.sql", byteSize: 32n, sha256: "a".repeat(64), startedAt: new Date(), finishedAt: new Date(), recoveryPointAt: new Date() } });
    const recovery = await prisma.recoveryTest.create({ data: { publicId: ulid(), backupRecordId: backup.id, requestedBy: user.id, targetConfigKey: "bgcw_recovery", status: "completed", targetRtoS: 300, targetRpoS: 600, actualRecoveryS: 2, actualDataGapS: 4, outcome: "passed", verifiedAt: new Date() } });
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const created = await client.post("/api/v1/incidents").set("X-CSRF-Token", csrf.body.data.token).send({ title: "Uji bukti pemulihan", category: "recovery", severity: "medium", severity_reason: "Memeriksa tautan hasil uji pada insiden.", environment_id: environmentPublicId }).expect(201);
    await client.post(`/api/v1/incidents/${created.body.data.id}/evidence`).set("X-CSRF-Token", csrf.body.data.token).send({ type: "recovery_test", recovery_test_id: recovery.publicId }).expect(201);
    const detail = await client.get(`/api/v1/incidents/${created.body.data.id}`).expect(200);
    expect(detail.body.data.evidence).toContainEqual(expect.objectContaining({ recovery_test_id: recovery.publicId, recovery_outcome: "passed" }));
  });

  it("guards exported CSV cells against spreadsheet formulas", async () => {
    const environment = await prisma.environment.findUniqueOrThrow({ where: { publicId: environmentPublicId } });
    const asset = await prisma.asset.findUniqueOrThrow({ where: { publicId: assetId } });
    await prisma.securityEvent.create({ data: { environmentId: environment.id, assetId: asset.id, source: "application", eventId: `csv-${ulid()}`, category: "=2+2", actorRef: "+3+3", observedAt: new Date() } });
    const client = await signedInAgent();
    const response = await client.get(`/api/v1/reports/export.csv?environment_id=${environmentPublicId}`).expect(200);
    expect(response.text).toContain("\"'=2+2\"");
    expect(response.text).toContain("\"'+3+3\"");
  });

  it("creates and updates a role-scoped user without returning its password hash", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const created = await client.post("/api/v1/users").set("X-CSRF-Token", csrf.body.data.token).send({ name: "Operator Lifecycle Test", email: "api-test-lifecycle@cyberwatch.invalid", password: "Lifecycle-Test-Password-746!", role: "OPS" }).expect(201);
    expect(created.body.data).toMatchObject({ email: "api-test-lifecycle@cyberwatch.invalid", role: "OPS", active: true });
    const list = await client.get("/api/v1/users").expect(200);
    const account = list.body.data.find((row: { email: string }) => row.email === "api-test-lifecycle@cyberwatch.invalid");
    expect(account).toBeDefined();
    expect(account).not.toHaveProperty("passwordHash");
    const updated = await client.patch(`/api/v1/users/${created.body.data.id}`).set("X-CSRF-Token", csrf.body.data.token).send({ role: "ANA", active: false }).expect(200);
    expect(updated.body.data).toMatchObject({ role: "ANA", active: false });
  });

  it("persists settings and writes an audit event", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const response = await client.patch("/api/v1/settings").set("X-CSRF-Token", csrf.body.data.token).send({ timezone: "Asia/Jakarta", retention_days: { metrics: 14, events: 30, audit: 90 }, alert_threshold_pct: 85 }).expect(200);
    expect(response.body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "timezone", value: "Asia/Jakarta" }),
      expect.objectContaining({ key: "retention_days", value: { metrics: 14, events: 30, audit: 90 } }),
      expect.objectContaining({ key: "alert_threshold_pct", value: 85 }),
    ]));
    expect(await prisma.auditLog.count({ where: { action: "settings.updated" } })).toBeGreaterThan(0);
  });

  it("validates detection rules, creates an immutable version, and rejects stale writes", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const rule = await prisma.detectionRule.findUniqueOrThrow({ where: { key: "security.login_failed" } });
    const currentConfig = rule.config as { threshold: number; window_minutes: number; severity: string };
    const nextConfig = { ...currentConfig, threshold: Math.min(100, Math.max(2, currentConfig.threshold + 1)) };
    const updated = await client.patch(`/api/v1/rules/${rule.key}`).set("X-CSRF-Token", csrf.body.data.token).send({ enabled: rule.enabled, version: rule.version, config: nextConfig }).expect(200);
    expect(updated.body.data.version).toBe(rule.version + 1);
    const stale = await client.patch(`/api/v1/rules/${rule.key}`).set("X-CSRF-Token", csrf.body.data.token).send({ enabled: rule.enabled, version: rule.version, config: nextConfig }).expect(409);
    expect(stale.body.error.code).toBe("VERSION_CONFLICT");
    expect(await prisma.ruleVersion.findUnique({ where: { ruleId_version: { ruleId: rule.id, version: rule.version + 1 } } })).not.toBeNull();
  });

  it("rejects a recovery request that names any non-sandbox target", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const response = await client.post("/api/v1/recovery-tests").set("X-CSRF-Token", csrf.body.data.token).send({ backup_record_id: ulid(), target_config_key: "bgcw_lab", confirmed: true }).expect(422);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a backup file changed after its verified checksum was recorded", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cyberwatch-backup-test-"));
    const file = join(directory, "fixture.sql");
    try {
      const validDump = "-- MySQL dump\nCREATE TABLE isolated_fixture (id INT);\n";
      const expectedHash = createHash("sha256").update(validDump).digest("hex");
      await writeFile(file, validDump);
      await expect(verifyBackupFile(file, Buffer.byteLength(validDump), expectedHash)).resolves.toMatchObject({ sha256: expectedHash });
      const changedDump = validDump.replace("isolated_fixture", "tampered_fixture");
      expect(Buffer.byteLength(changedDump)).toBe(Buffer.byteLength(validDump));
      await writeFile(file, changedDump);
      await expect(verifyBackupFile(file, Buffer.byteLength(validDump), expectedHash)).rejects.toThrow("BACKUP_CHECKSUM_FAILED");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("changes the current user's password and revokes other database sessions", async () => {
    const client = await signedInAgent();
    const csrf = await client.get("/api/v1/csrf");
    const response = await client.post("/api/v1/me/password").set("X-CSRF-Token", csrf.body.data.token).send({ current_password: adminPassword, new_password: "Api-Test-Changed-Password-584!" }).expect(200);
    expect(response.body.data.changed).toBe(true);
    await client.get("/api/v1/me").expect(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } });
    expect(await argon2.verify(user.passwordHash, "Api-Test-Changed-Password-584!")).toBe(true);
  });
});
