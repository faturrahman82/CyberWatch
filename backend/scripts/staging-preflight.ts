import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const reservedDatabases = new Set(["bgcw_development", "bgcw_shadow", "bgcw_test", "bgcw_lab", "bgcw_recovery"]);
type Environment = Record<string, string | undefined>;

function httpsOrigin(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

function databaseName(value: string | undefined): { valid: boolean; name: string | null } {
  if (!value) return { valid: false, name: null };
  try {
    const url = new URL(value);
    const name = decodeURIComponent(url.pathname.slice(1));
    return { valid: url.protocol === "mysql:" && Boolean(url.username && url.password && url.hostname && name), name: name || null };
  } catch {
    return { valid: false, name: null };
  }
}

function allowedHttpsBase(value: string | undefined, hostList: string | undefined, allowPath: boolean): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    const hosts = new Set((hostList ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
    return url.protocol === "https:" && hosts.has(url.hostname.toLowerCase()) && !url.username && !url.password && !url.search && !url.hash && (allowPath || url.pathname === "/");
  } catch {
    return false;
  }
}

export function stagingPreflightFailures(env: Environment): string[] {
  const failures: string[] = [];
  const frontend = httpsOrigin(env.STAGING_BASE_URL);
  const api = httpsOrigin(env.STAGING_API_URL);
  const frontendOrigin = httpsOrigin(env.FRONTEND_ORIGIN);
  const database = databaseName(env.DATABASE_URL);
  const secret = env.SESSION_SECRET?.trim() ?? "";
  const databaseCa = env.DATABASE_SSL_CA_BASE64?.trim() ?? "";
  const databaseCaPem = databaseCa ? Buffer.from(databaseCa, "base64").toString("utf8") : "";

  if (env.NODE_ENV !== "production") failures.push("NODE_ENV harus production untuk build staging.");
  if (!frontend) failures.push("STAGING_BASE_URL harus origin HTTPS staging tanpa path atau kredensial.");
  if (!api) failures.push("STAGING_API_URL harus origin HTTPS API staging tanpa path atau kredensial.");
  if (!frontendOrigin || !frontend || frontendOrigin.origin !== frontend.origin) failures.push("FRONTEND_ORIGIN harus sama dengan origin STAGING_BASE_URL.");
  if (env.SESSION_SECURE !== "true") failures.push("SESSION_SECURE harus true.");
  if (secret.length < 48 || new Set(secret).size < 12) failures.push("SESSION_SECRET perlu minimal 48 karakter dengan variasi yang cukup.");
  if (!database.valid) failures.push("DATABASE_URL harus berisi URL MySQL staging dengan nama user dan password.");
  if (!databaseCaPem.includes("-----BEGIN CERTIFICATE-----")) failures.push("DATABASE_SSL_CA_BASE64 harus berisi CA PEM database staging dalam format base64.");
  if (!database.name || reservedDatabases.has(database.name)) failures.push("Database staging harus terpisah dari seluruh database bgcw lab/test lokal.");
  if (!database.name || env.STAGING_DATABASE_NAME !== database.name) failures.push("STAGING_DATABASE_NAME harus sama dengan database di DATABASE_URL.");
  if (!env.HMON_API_KEY?.trim()) failures.push("HMON_API_KEY belum diisi pada secret environment staging.");
  if (!allowedHttpsBase(env.HMON_BASE_URL, env.HMON_ALLOWED_HOSTS, true)) failures.push("HMON_BASE_URL harus HTTPS dan host-nya ada pada HMON_ALLOWED_HOSTS.");
  const pveToken = env.PROXMOX_API_TOKEN?.trim() ?? "";
  if (!/^[^!\s]+![^=\s]+=.+$/.test(pveToken) || pveToken.startsWith("PVEAPIToken=")) failures.push("PROXMOX_API_TOKEN harus berisi token penuh tanpa prefix header PVEAPIToken=.");
  if (!allowedHttpsBase(env.PROXMOX_BASE_URL, env.PROXMOX_ALLOWED_HOSTS, false)) failures.push("PROXMOX_BASE_URL harus HTTPS dan host-nya ada pada PROXMOX_ALLOWED_HOSTS.");

  return failures;
}

async function checkHealth(apiUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(`${apiUrl}/health`, { method: "GET", redirect: "error", signal: controller.signal });
    const body = await response.json() as { status?: string; database?: string };
    return response.ok && body.status === "ok" && body.database === "connected";
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function run() {
  const failures = stagingPreflightFailures(process.env);
  if (failures.length) {
    console.error("Staging preflight gagal:");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exitCode = 1;
    return;
  }

  console.info("Staging preflight konfigurasi lulus.");
  if (!process.argv.includes("--health")) {
    console.info("Health check jaringan belum dijalankan. Tambahkan --health setelah API staging tersedia.");
    return;
  }

  const api = httpsOrigin(process.env.STAGING_API_URL)!;
  if (!await checkHealth(api.origin)) {
    console.error("Health check staging gagal atau database tidak tersambung.");
    process.exitCode = 1;
    return;
  }
  console.info("Health check staging lulus; API dan database tersambung.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void run();
