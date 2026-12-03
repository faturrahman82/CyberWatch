import "dotenv/config";
import { hostname } from "node:os";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { ulid } from "ulid";
import { prisma } from "../src/db.js";

const machineName = (process.env.CYBERWATCH_HOSTNAME ?? hostname()).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 100);
const endpoint = process.env.CYBERWATCH_AGENT_API ?? "http://127.0.0.1:4000";

async function apacheAccessLogPath() {
  const configured = process.env.CYBERWATCH_APACHE_ACCESS_LOG?.trim();
  if (configured) return configured;
  if (process.platform !== "win32") return undefined;
  const root = "C:/laragon/bin/apache";
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const apacheDirs = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith("httpd-"));
    for (const filename of ["cyberwatch-websites.log", "access.log"]) {
      const logs = await Promise.all(apacheDirs.map(async (entry) => {
        const path = resolve(root, entry.name, "logs", filename);
        try { const details = await stat(path); return details.isFile() ? { path, modifiedAt: details.mtimeMs } : null; } catch { return null; }
      }));
      const latest = logs.filter((entry): entry is { path: string; modifiedAt: number } => entry !== null).sort((left, right) => right.modifiedAt - left.modifiedAt)[0];
      if (latest) return latest.path;
    }
    return undefined;
  } catch { return undefined; }
}

try {
  const environment = await prisma.environment.findUnique({ where: { name: "Lab Lokal" } });
  if (!environment) throw new Error("Jalankan npm run db:seed terlebih dahulu.");
  const asset = await prisma.asset.upsert({ where: { environmentId_name: { environmentId: environment.id, name: machineName } }, create: { publicId: ulid(), environmentId: environment.id, name: machineName, type: "server", criticality: "medium", location: "Lab lokal" }, update: { archivedAt: null } });
  for (const service of [{ name: "MySQL Laragon", key: "mysql_laragon" }, { name: "CyberWatch API", key: "cyberwatch_api" }]) {
    await prisma.service.upsert({ where: { assetId_probeConfigKey: { assetId: asset.id, probeConfigKey: service.key } }, create: { publicId: ulid(), assetId: asset.id, name: service.name, probeConfigKey: service.key }, update: { name: service.name, active: true } });
  }
  const existingJob = await prisma.backupJob.findFirst({ where: { assetId: asset.id, sourceConfigKey: "cyberwatch_lab" } });
  if (!existingJob) await prisma.backupJob.create({ data: { publicId: ulid(), assetId: asset.id, sourceConfigKey: "cyberwatch_lab", schedule: "manual", graceMinutes: 15, targetRtoS: 300, targetRpoS: 3600, retentionDays: 7, enabled: true } });
  const token = `cw_agent_${randomBytes(32).toString("base64url")}`;
  const agent = await prisma.$transaction(async (tx) => {
    await tx.agent.updateMany({ where: { assetId: asset.id, name: `Agent ${machineName}`, revokedAt: null }, data: { revokedAt: new Date() } });
    return tx.agent.create({ data: { publicId: ulid(), assetId: asset.id, name: `Agent ${machineName}`, credentialHash: createHash("sha256").update(token).digest("hex"), tokenPrefix: token.slice(0, 12) } });
  });
  const configDir = fileURLToPath(new URL("../agent/", import.meta.url));
  await mkdir(configDir, { recursive: true });
  const configPath = resolve(configDir, "config.json");
  const trafficLogPath = await apacheAccessLogPath();
  const securitySources: Array<[string, string]> = [
    ["CYBERWATCH_WEBSITE_AUTH_LOG", "website_auth"],
    ["CYBERWATCH_FIREWALL_LOG", "firewall"],
    ["CYBERWATCH_REVERSE_PROXY_LOG", "reverse_proxy"],
  ];
  const securityLogs = securitySources.flatMap(([variable, source]) => process.env[variable]?.trim() ? [{ path: process.env[variable]!.trim(), source }] : []);
  await writeFile(configPath, `${JSON.stringify({ api_url: endpoint, token, interval_seconds: 30, probes: ["mysql_laragon", "cyberwatch_api"], ...(trafficLogPath ? { traffic_log_path: trafficLogPath } : {}), security_logs: securityLogs }, null, 2)}\n`, { mode: 0o600 });
  console.info(`Agent aktif dibuat untuk host ${machineName}; ID agent ${agent.publicId}.`);
  console.info(trafficLogPath ? `Log trafik Apache terhubung: ${trafficLogPath}` : "Log trafik Apache belum ditemukan; atur CYBERWATCH_APACHE_ACCESS_LOG sebelum setup agent.");
  console.info(`${securityLogs.length} sumber log keamanan dikonfigurasi.`);
  console.info(`Konfigurasi rahasia disimpan di ${configPath}; jangan dibagikan atau commit.`);
} catch (error) {
  console.error("Setup agent lab gagal:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }
