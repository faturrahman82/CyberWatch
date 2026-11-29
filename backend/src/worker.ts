import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { ulid } from "ulid";
import { Prisma } from "./generated/prisma/client.js";
import { verifyBackupFile } from "./backup-integrity.js";
import { backupLocalPath, backupStorageDriver, deleteBackup, downloadBackup, uploadBackup } from "./backup-storage.js";
import { prisma } from "./db.js";
import { pruneTelemetry, TELEMETRY_RETENTION_MS } from "./telemetry-retention.js";

const workerId = `${process.env.COMPUTERNAME ?? process.env.HOSTNAME ?? "lab"}-${randomUUID().slice(0, 8)}`;
const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backupDir = resolve(process.env.BACKUP_TMP_DIR ?? resolve(backendRoot, "storage", "backups"));
const mysqlDump = process.env.MYSQLDUMP_PATH ?? (process.platform === "win32" ? "C:/laragon/bin/mysql/mysql-8.0.30-winx64/bin/mysqldump.exe" : "mariadb-dump");
const mysql = process.env.MYSQL_PATH ?? (process.platform === "win32" ? "C:/laragon/bin/mysql/mysql-8.0.30-winx64/bin/mysql.exe" : "mariadb");
const recoveryDatabase = process.env.RECOVERY_DATABASE ?? "bgcw_recovery";
const sourceDatabase = process.env.BACKUP_SOURCE_DATABASE ?? "bgcw_lab";
const sourceConfigKey = process.env.BACKUP_SOURCE_CONFIG_KEY ?? "cyberwatch_lab";
const backupDriver = backupStorageDriver();
if (process.env.NODE_ENV === "production" && backupDriver !== "blob") throw new Error("BACKUP_BLOB_REQUIRED_IN_PRODUCTION");
if (process.env.NODE_ENV === "production" && backupDriver === "blob" && !process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_STORE_ID) throw new Error("BACKUP_BLOB_NOT_CONFIGURED");
let nextHealthScan = 0;
let nextTelemetryPrune = 0;
let nextBackupRetention = 0;

const BACKUP_RETENTION_SCAN_MS = 60 * 60 * 1000;

type ClaimedJob = { id: bigint; public_id: string; job_type: string; payload: Prisma.JsonValue; attempts: number };

function dbCredentials() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.pathname.slice(1) !== sourceDatabase) throw new Error("BACKUP_SOURCE_NOT_ALLOWED");
  return { host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
}

async function withCredentials<T>(run: (optionFile: string) => Promise<T>): Promise<T> {
  const credentials = dbCredentials();
  await mkdir(backupDir, { recursive: true });
  const optionFile = resolve(backupDir, `.mysql-${workerId}.cnf`);
  const configuredCaPath = process.env.DATABASE_SSL_CA_PATH?.trim();
  const caBase64 = process.env.DATABASE_SSL_CA_BASE64?.trim();
  let temporaryCaPath: string | null = null;
  let caPath: string | null = configuredCaPath ? resolve(process.cwd(), configuredCaPath) : null;
  if (caBase64) {
    const ca = Buffer.from(caBase64, "base64");
    if (!ca.toString("utf8").includes("-----BEGIN CERTIFICATE-----")) throw new Error("DATABASE_SSL_CA_BASE64_INVALID");
    temporaryCaPath = resolve(backupDir, `.mysql-${workerId}.ca.pem`);
    await writeFile(temporaryCaPath, ca, { mode: 0o600, flag: "wx" });
    caPath = temporaryCaPath;
  }
  const password = credentials.password.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const tlsOptions = caPath ? `ssl-ca="${caPath}"\nssl-verify-server-cert\n` : "";
  await writeFile(optionFile, `[client]\nhost=${credentials.host}\nport=${credentials.port}\nuser=${credentials.user}\npassword="${password}"\nprotocol=tcp\n${tlsOptions}`, { mode: 0o600, flag: "wx" });
  try { return await run(optionFile); } finally {
    await rm(optionFile, { force: true });
    if (temporaryCaPath) await rm(temporaryCaPath, { force: true });
  }
}

async function runDump(optionFile: string, destination: string): Promise<void> {
  const child = spawn(mysqlDump, [
    `--defaults-extra-file=${optionFile}`,
    "--single-transaction",
    "--skip-lock-tables",
    "--no-tablespaces",
    "--add-drop-table",
    "--routines=0",
    "--events=0",
    sourceDatabase,
  ], { windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-12000); });
  const closed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
  try {
    await pipeline(child.stdout, createWriteStream(destination, { flags: "wx", mode: 0o600 }));
    const [code] = await closed;
    if (code !== 0) throw new Error(stderr.toLowerCase().includes("access denied") ? "MYSQLDUMP_ACCESS_DENIED" : "MYSQLDUMP_FAILED");
  } catch (error) { child.kill(); throw error; }
}

async function runRestore(optionFile: string, source: string): Promise<void> {
  const child = spawn(mysql, [
    `--defaults-extra-file=${optionFile}`,
    `--database=${recoveryDatabase}`,
    "--binary-mode=1",
    "--batch",
  ], { windowsHide: true, shell: false, stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-12000); });
  const closed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
  try {
    await pipeline(createReadStream(source), child.stdin);
    const [code] = await closed;
    if (code !== 0) throw new Error(stderr.toLowerCase().includes("access denied") ? "MYSQL_RESTORE_ACCESS_DENIED" : "MYSQL_RESTORE_FAILED");
  } catch (error) { child.kill(); throw error; }
}

async function checksum(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function header(file: string) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally { await handle.close(); }
}

async function runBackup(recordId: string) {
  const record = await prisma.backupRecord.findUnique({ where: { publicId: recordId }, include: { job: true } });
  if (!record || record.job.sourceConfigKey !== sourceConfigKey) throw new Error("BACKUP_SOURCE_NOT_ALLOWED");
  if (record.status === "succeeded" && record.storageKey) return;
  const storageKey = `${record.publicId}.sql`;
  const destination = backupLocalPath(storageKey, backupDir);
  await prisma.backupRecord.update({ where: { id: record.id }, data: { status: "running", verificationStatus: "pending", storageKey } });
  let uploaded = false;
  try {
    await withCredentials((optionFile) => runDump(optionFile, destination));
    const file = await stat(destination);
    if (file.size < 16) throw new Error("BACKUP_EMPTY");
    const digest = await checksum(destination);
    const firstBytes = await header(destination);
    if (!firstBytes.includes("MySQL dump") && !firstBytes.includes("MariaDB dump")) throw new Error("BACKUP_FORMAT_INVALID");
    await uploadBackup(storageKey, destination);
    uploaded = backupDriver === "blob";
    await prisma.$transaction(async (tx) => {
      await tx.backupRecord.update({ where: { id: record.id }, data: { status: "succeeded", verificationStatus: "pending", finishedAt: new Date(), recoveryPointAt: new Date(), storageKey, byteSize: BigInt(file.size), sha256: digest } });
      await tx.backgroundJob.create({ data: { publicId: ulid(), jobType: "backup_verify", payload: { backup_record_id: record.publicId }, status: "queued", availableAt: new Date() } });
    });
  } catch (error) {
    await rm(destination, { force: true });
    if (uploaded) await deleteBackup(storageKey, backupDir).catch(() => undefined);
    await prisma.backupRecord.update({ where: { id: record.id }, data: { status: "failed", verificationStatus: "failed", finishedAt: new Date(), errorCode: error instanceof Error ? error.message.slice(0, 64) : "BACKUP_FAILED", storageKey: null } });
    throw error;
  } finally {
    if (backupDriver === "blob") await rm(destination, { force: true });
  }
}

async function verifyBackup(recordId: string) {
  const record = await prisma.backupRecord.findUnique({ where: { publicId: recordId } });
  if (!record || record.status !== "succeeded" || !record.sha256 || !record.storageKey) throw new Error("BACKUP_NOT_READY");
  const file = backupLocalPath(record.storageKey, backupDir);
  try {
    await downloadBackup(record.storageKey, file);
    await verifyBackupFile(file, Number(record.byteSize), record.sha256);
  } catch {
    await prisma.backupRecord.update({ where: { id: record.id }, data: { verificationStatus: "failed", errorCode: "CHECKSUM_MISMATCH" } });
    throw new Error("BACKUP_CHECKSUM_FAILED");
  } finally {
    if (backupDriver === "blob") await rm(file, { force: true });
  }
  await prisma.backupRecord.update({ where: { id: record.id }, data: { verificationStatus: "verified" } });
}

async function pruneExpiredBackups() {
  const jobs = await prisma.backupJob.findMany({ select: { id: true, retentionDays: true } });
  const now = Date.now();
  for (const job of jobs) {
    const records = await prisma.backupRecord.findMany({
      where: { jobId: job.id, status: "succeeded", verificationStatus: "verified", storageKey: { not: null } },
      orderBy: { finishedAt: "desc" },
      include: { _count: { select: { tests: true, incidentEvidence: true } } },
    });
    const newest = records[0];
    const cutoff = now - job.retentionDays * 24 * 60 * 60 * 1000;
    for (const record of records) {
      if (record.id === newest?.id || !record.finishedAt || record.finishedAt.getTime() >= cutoff || record._count.tests || record._count.incidentEvidence || !record.storageKey) continue;
      try {
        await deleteBackup(record.storageKey, backupDir);
        await prisma.backupRecord.update({ where: { id: record.id }, data: { status: "expired", verificationStatus: "expired", storageKey: null } });
      } catch (error) {
        console.error("Penghapusan backup lama gagal; dicoba pada siklus berikutnya.", error instanceof Error ? error.message : "unknown");
      }
    }
  }
}

async function evaluateMonitoringConditions() {
  const rules = await prisma.detectionRule.findMany({ where: { enabled: true, category: { in: ["agent.missed_heartbeat", "service.mysql_laragon"] } } });
  const agentRule = rules.find((rule) => rule.category === "agent.missed_heartbeat");
  if (agentRule) {
    const agents = await prisma.agent.findMany({ where: { revokedAt: null, asset: { archivedAt: null, environment: { source: "live", active: true } } }, include: { asset: { include: { environment: true } } } });
    const config = agentRule.config && typeof agentRule.config === "object" && !Array.isArray(agentRule.config) ? agentRule.config as Record<string, unknown> : {};
    const cutoffMs = Number(config.stale_seconds ?? 90) * 1000;
    for (const agent of agents) {
      const lastSeen = agent.lastFreshHeartbeatAt ?? agent.createdAt;
      const stale = Date.now() - lastSeen.getTime() > cutoffMs;
      const episodeKey = `agent:${agent.publicId}`;
      const existing = await prisma.alert.findUnique({ where: { ruleId_episodeKey: { ruleId: agentRule.id, episodeKey } } });
      if (stale && (!existing || existing.conditionState !== "active")) {
        await prisma.alert.upsert({
          where: { ruleId_episodeKey: { ruleId: agentRule.id, episodeKey } },
          create: { publicId: ulid(), environmentId: agent.asset.environmentId, assetId: agent.assetId, ruleId: agentRule.id, ruleVersion: agentRule.version, episodeKey, severity: String(config.severity ?? "medium"), triageStatus: "new", conditionState: "active", firstSeenAt: lastSeen, lastSeenAt: new Date() },
          update: { conditionState: "active", triageStatus: "new", firstSeenAt: lastSeen, lastSeenAt: new Date(), resolvedAt: null, version: { increment: 1 } },
        });
      } else if (!stale && existing?.conditionState === "active") {
        await prisma.alert.update({ where: { id: existing.id }, data: { conditionState: "resolved", triageStatus: "resolved", resolvedAt: new Date(), lastSeenAt: new Date(), version: { increment: 1 } } });
      }
    }
  }

  const serviceRule = rules.find((rule) => rule.category === "service.mysql_laragon");
  if (!serviceRule) return;
  const ruleConfig = serviceRule.config && typeof serviceRule.config === "object" && !Array.isArray(serviceRule.config) ? serviceRule.config as Record<string, unknown> : {};
  const threshold = Number(ruleConfig.consecutive_failures ?? 3);
  const services = await prisma.service.findMany({ where: { active: true, probeConfigKey: "mysql_laragon", asset: { archivedAt: null, environment: { source: "live", active: true } } }, include: { asset: { include: { environment: true } }, checks: { orderBy: { observedAt: "desc" }, take: threshold } } });
  for (const service of services) {
    const failed = service.checks.length >= threshold && service.checks.every((check) => check.result === "offline");
    const episodeKey = `service:${service.publicId}`;
    const existing = await prisma.alert.findUnique({ where: { ruleId_episodeKey: { ruleId: serviceRule.id, episodeKey } } });
    if (failed && (!existing || existing.conditionState !== "active")) {
      const firstSeenAt = service.checks.at(-1)?.observedAt ?? new Date();
      const lastSeenAt = service.checks[0]?.observedAt ?? new Date();
      await prisma.alert.upsert({
        where: { ruleId_episodeKey: { ruleId: serviceRule.id, episodeKey } },
        create: { publicId: ulid(), environmentId: service.asset.environmentId, assetId: service.assetId, ruleId: serviceRule.id, ruleVersion: serviceRule.version, episodeKey, severity: String(ruleConfig.severity ?? "high"), triageStatus: "new", conditionState: "active", firstSeenAt, lastSeenAt },
        update: { conditionState: "active", triageStatus: "new", firstSeenAt, lastSeenAt, resolvedAt: null, version: { increment: 1 } },
      });
    } else if (!failed && existing?.conditionState === "active") {
      await prisma.alert.update({ where: { id: existing.id }, data: { conditionState: "resolved", triageStatus: "resolved", resolvedAt: new Date(), version: { increment: 1 } } });
    }
  }
}

async function restoreTest(testId: string) {
  const test = await prisma.recoveryTest.findUnique({ where: { publicId: testId }, include: { backupRecord: true } });
  if (!test || test.targetConfigKey !== recoveryDatabase) throw new Error("RECOVERY_TARGET_NOT_ALLOWED");
  const backup = test.backupRecord;
  if (backup.status !== "succeeded" || backup.verificationStatus !== "verified" || !backup.sha256 || !backup.storageKey) throw new Error("BACKUP_UNVERIFIED");
  const source = backupLocalPath(backup.storageKey, backupDir);
  await prisma.recoveryTest.update({ where: { id: test.id }, data: { status: "running", startedAt: new Date(), disruptionAt: new Date(), recoveryPointAt: backup.recoveryPointAt } });
  const started = Date.now();
  try {
    await downloadBackup(backup.storageKey, source);
    if (await checksum(source) !== backup.sha256) throw new Error("BACKUP_CHECKSUM_FAILED");
    await withCredentials((optionFile) => runRestore(optionFile, source));
    const elapsedSeconds = Math.max(0, Math.round((Date.now() - started) / 1000));
    const gapSeconds = backup.recoveryPointAt ? Math.max(0, Math.round((Date.now() - backup.recoveryPointAt.getTime()) / 1000)) : null;
    const verifiedAt = new Date();
    const record = await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*) AS count FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${recoveryDatabase}`;
    const tableCount = Number(record[0]?.count ?? 0);
    if (tableCount === 0) throw new Error("RESTORE_EMPTY_SCHEMA");
    const outcome = elapsedSeconds <= test.targetRtoS && gapSeconds !== null && gapSeconds <= test.targetRpoS ? "passed" : "failed";
    await prisma.recoveryTest.update({ where: { id: test.id }, data: { status: "completed", verifiedAt, actualRecoveryS: elapsedSeconds, actualDataGapS: gapSeconds, outcome, evidence: { target_database: recoveryDatabase, table_count: tableCount, backup_sha256: backup.sha256, checked_at: verifiedAt.toISOString() } } });
  } catch (error) {
    await prisma.recoveryTest.update({ where: { id: test.id }, data: { status: "failed", verifiedAt: new Date(), outcome: "failed", evidence: { target_database: recoveryDatabase, error_code: error instanceof Error ? error.message.slice(0, 64) : "RESTORE_FAILED" } } });
    throw error;
  } finally {
    if (backupDriver === "blob") await rm(source, { force: true });
  }
}

async function claimJob() {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<ClaimedJob[]>`SELECT id, public_id, job_type, payload, attempts FROM background_jobs WHERE (status = 'queued' AND available_at <= NOW(3)) OR (status = 'running' AND locked_until < NOW(3)) ORDER BY available_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED`;
    const row = rows[0];
    if (!row) return null;
    await tx.backgroundJob.update({ where: { id: row.id }, data: { status: "running", attempts: { increment: 1 }, lockedBy: workerId, lockedUntil: new Date(Date.now() + 5 * 60 * 1000), startedAt: new Date() } });
    return row;
  });
}

function payloadId(payload: Prisma.JsonValue, key: string) {
  if (payload && typeof payload === "object" && !Array.isArray(payload) && typeof payload[key] === "string") return payload[key] as string;
  throw new Error("JOB_PAYLOAD_INVALID");
}

async function execute(job: ClaimedJob) {
  const payload = job.payload;
  switch (job.job_type) {
    case "backup_run": await runBackup(payloadId(payload, "backup_record_id")); break;
    case "backup_verify": await verifyBackup(payloadId(payload, "backup_record_id")); break;
    case "recovery_test": await restoreTest(payloadId(payload, "recovery_test_id")); break;
    default: throw new Error("JOB_TYPE_NOT_ALLOWED");
  }
}

async function loop() {
  console.info(`Worker CyberWatch aktif (${workerId}).`);
  while (true) {
    if (Date.now() >= nextTelemetryPrune) {
      try {
        const removed = await pruneTelemetry();
        nextTelemetryPrune = Date.now() + TELEMETRY_RETENTION_MS;
        const total = removed.serverMetrics + removed.agentHeartbeats + removed.serviceChecks;
        if (total > 0) console.info(`Telemetry lebih lama dari 2 jam dihapus: ${total} baris.`);
      } catch (error) {
        nextTelemetryPrune = Date.now() + 60_000;
        console.error("Pembersihan telemetry gagal; dicoba kembali dalam satu menit.", error instanceof Error ? error.message : "unknown");
      }
    }
    if (Date.now() >= nextBackupRetention) {
      nextBackupRetention = Date.now() + BACKUP_RETENTION_SCAN_MS;
      await pruneExpiredBackups().catch((error: unknown) => console.error("Evaluasi retensi backup gagal.", error instanceof Error ? error.message : "unknown"));
    }
    if (Date.now() >= nextHealthScan) {
      nextHealthScan = Date.now() + 15_000;
      await evaluateMonitoringConditions().catch((error: unknown) => console.error("Evaluasi monitoring gagal.", error instanceof Error ? error.message : "unknown"));
    }
    const job = await claimJob().catch((error: unknown) => { console.error("Klaim job gagal.", error instanceof Error ? error.message : "unknown"); return null; });
    if (!job) { await new Promise((resolvePromise) => setTimeout(resolvePromise, 1500)); continue; }
    try {
      await execute(job);
      await prisma.backgroundJob.update({ where: { id: job.id }, data: { status: "succeeded", finishedAt: new Date(), lockedUntil: null, lockedBy: null, errorCode: null } });
      console.info(`Job selesai: ${job.job_type}.`);
    } catch (error) {
      const errorCode = error instanceof Error ? error.message.slice(0, 64) : "JOB_FAILED";
      const retry = job.attempts < 2 && ["MYSQLDUMP_FAILED", "MYSQL_RESTORE_FAILED"].includes(errorCode);
      await prisma.backgroundJob.update({ where: { id: job.id }, data: { status: retry ? "queued" : "failed", availableAt: new Date(Date.now() + 15_000), finishedAt: retry ? null : new Date(), lockedUntil: null, lockedBy: null, errorCode } });
      console.error(`Job ${job.job_type} gagal (${errorCode}).`);
    }
  }
}

loop().catch((error: unknown) => { console.error("Worker berhenti.", error instanceof Error ? error.message : "unknown"); process.exitCode = 1; }).finally(() => prisma.$disconnect());
