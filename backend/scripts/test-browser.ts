import "dotenv/config";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import argon2 from "argon2";
import { ulid } from "ulid";

const backendDir = process.cwd();
const frontendDir = resolve(backendDir, "..", "frontend");
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL wajib menunjuk database terisolasi.");

process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.DATABASE_URL = testDatabaseUrl;
process.env.PORT = "4100";
process.env.FRONTEND_ORIGIN = "http://127.0.0.1:5174";
process.env.SESSION_SECRET = randomBytes(48).toString("base64url");
process.env.VITE_API_BASE_URL = "http://127.0.0.1:4100";

const email = "browser-admin@cyberwatch.invalid";
const password = "Browser-Test-Only-Password-734!";
const environmentName = "E2E Terisolasi";
const tsxCli = resolve(backendDir, "node_modules", "tsx", "dist", "cli.mjs");
const migration = spawnSync(process.execPath, [tsxCli, "scripts/prisma-command.ts", "migrate", "deploy", "test"], {
  cwd: backendDir,
  env: { ...process.env, DATABASE_URL: testDatabaseUrl },
  stdio: "inherit",
});
if (migration.status !== 0) throw new Error("Migrasi database test gagal.");

const { prisma } = await import("../src/db.js");
const { app } = await import("../src/server.js");
let apiServer: ReturnType<typeof app.listen> | undefined;
let vite: { listen: () => Promise<void>; close: () => Promise<void> } | undefined;

async function removeFixture() {
  const environment = await prisma.environment.findUnique({ where: { name: environmentName } });
  if (environment) {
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
    await prisma.service.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.agent.deleteMany({ where: { assetId: { in: assetIds } } });
    await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
    await prisma.auditLog.deleteMany({ where: { environmentId: environment.id } });
    await prisma.environment.delete({ where: { id: environment.id } });
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (user) {
    await prisma.auditLog.deleteMany({ where: { actorId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

function upsertRule(key: string, name: string, category: string, config: object) {
  return prisma.detectionRule.upsert({
    where: { key },
    create: { key, name, category, enabled: true, version: 1, config },
    update: {},
  });
}

async function prepareFixture() {
  await removeFixture();
  const adminRole = await prisma.role.upsert({ where: { key: "ADM" }, create: { key: "ADM", label: "Administrator" }, update: {} });
  await prisma.role.upsert({ where: { key: "ANA" }, create: { key: "ANA", label: "Analis Keamanan" }, update: {} });
  await prisma.role.upsert({ where: { key: "OPS" }, create: { key: "OPS", label: "Operator Infrastruktur" }, update: {} });
  await prisma.role.upsert({ where: { key: "AUD" }, create: { key: "AUD", label: "Auditor" }, update: {} });
  const environment = await prisma.environment.create({ data: { publicId: ulid(), name: environmentName, source: "demo" } });
  const admin = await prisma.user.create({ data: { publicId: ulid(), name: "Browser Test Admin", email, passwordHash: await argon2.hash(password), roleId: adminRole.id } });
  const rules = [
    ["agent.missed_heartbeat", "Agent tidak mengirim heartbeat", "agent.missed_heartbeat", { stale_seconds: 90, severity: "medium" }],
    ["service.mysql_laragon", "Layanan MySQL tidak tersedia", "service.mysql_laragon", { consecutive_failures: 3, severity: "high" }],
    ["security.login_failed", "Kegagalan autentikasi berulang", "security.login_failed", { threshold: 5, window_minutes: 10, severity: "high" }],
  ] as const;
  for (const [key, name, category, config] of rules) {
    const rule = await upsertRule(key, name, category, config);
    await prisma.ruleVersion.upsert({ where: { ruleId_version: { ruleId: rule.id, version: rule.version } }, create: { ruleId: rule.id, version: rule.version, config }, update: {} });
  }
  const asset = await prisma.asset.create({ data: { publicId: ulid(), environmentId: environment.id, name: "Browser E2E Server", type: "server", criticality: "high", location: "Lab terisolasi" } });
  const now = new Date();
  const token = `cw_agent_${randomBytes(32).toString("base64url")}`;
  const agent = await prisma.agent.create({ data: { publicId: ulid(), assetId: asset.id, name: "Agent E2E", tokenPrefix: token.slice(0, 12), credentialHash: createHash("sha256").update(token).digest("hex"), lastReceivedAt: now, lastFreshHeartbeatAt: now } });
  await prisma.agentHeartbeat.create({ data: { agentId: agent.id, eventId: "e2e-heartbeat-1", observedAt: now } });
  await prisma.serverMetric.create({ data: { assetId: asset.id, agentId: agent.id, eventId: "e2e-metric-1", observedAt: now, cpuPct: 37.5, ramPct: 61.2, diskPct: 48.4, uptimeS: 7200n } });
  const service = await prisma.service.create({ data: { publicId: ulid(), assetId: asset.id, name: "Probe HTTPS local", probeConfigKey: "http.localhost" } });
  await prisma.serviceCheck.create({ data: { serviceId: service.id, eventId: "e2e-service-1", observedAt: now, result: "healthy", latencyMs: 8 } });
}

function runPlaywright() {
  return new Promise<void>((resolveRun, rejectRun) => {
    const cli = resolve(frontendDir, "node_modules", "@playwright", "test", "cli.js");
    const child = spawn(process.execPath, [cli, "test"], { cwd: frontendDir, env: process.env, stdio: "inherit" });
    child.once("error", rejectRun);
    child.once("exit", (code) => code === 0 ? resolveRun() : rejectRun(new Error(`Playwright berakhir dengan kode ${code ?? 1}.`)));
  });
}

async function waitFor(url: string) {
  const expiresAt = Date.now() + 30_000;
  while (Date.now() < expiresAt) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch { /* Server belum siap. */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error("Server browser test tidak siap dalam 30 detik.");
}

try {
  await prepareFixture();
  const { createServer } = await import(pathToFileURL(resolve(frontendDir, "node_modules", "vite", "dist", "node", "index.js")).href);
  apiServer = app.listen(4100, "127.0.0.1");
  const viteServer = await createServer({ root: frontendDir, configFile: resolve(frontendDir, "vite.config.ts"), server: { host: "127.0.0.1", port: 5174, strictPort: true } });
  vite = viteServer;
  await viteServer.listen();
  await Promise.all([waitFor("http://127.0.0.1:4100/health"), waitFor("http://127.0.0.1:5174/login")]);
  await runPlaywright();
  console.info("Browser test selesai: 16 layar, detail aset dan insiden, screenshot tersimpan.");
} finally {
  await vite?.close();
  if (apiServer) await new Promise<void>((resolveClose) => apiServer!.close(() => resolveClose()));
  await removeFixture();
  await prisma.$disconnect();
}
