const MAX_RESPONSE_BYTES = 512_000;
const configuredInterval = Number(process.env.HMON_POLL_INTERVAL_MS ?? 15_000);
const POLL_INTERVAL_MS = Number.isFinite(configuredInterval) ? Math.min(300_000, Math.max(15_000, configuredInterval)) : 15_000;

type SourceState = "connecting" | "online" | "partial" | "stale" | "offline" | "not_configured";
type JsonRecord = Record<string, unknown>;

function allowedHttpsBase(value: string | undefined, hostList: string | undefined, allowPath: boolean): URL | null {
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const hosts = new Set((hostList ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
  if (url.protocol !== "https:" || !hosts.has(url.hostname.toLowerCase()) || url.username || url.password || url.search || url.hash || (!allowPath && url.pathname !== "/")) return null;
  return url;
}

type SourceSnapshot = {
  state: SourceState;
  checkedAt: string | null;
  lastSuccessAt: string | null;
  errorCode: string | null;
};

type MonitoringSnapshot = {
  sampledAt: string | null;
  refreshIntervalSeconds: number;
  hmps: SourceSnapshot & { metrics: JsonRecord | null; history: JsonRecord[] };
  proxmox: SourceSnapshot & { endpoints: Record<string, string>; data: JsonRecord | null; history: JsonRecord[] };
};

const snapshot: MonitoringSnapshot = {
  sampledAt: null,
  refreshIntervalSeconds: POLL_INTERVAL_MS / 1000,
  hmps: { state: process.env.HMON_API_KEY ? "connecting" : "not_configured", checkedAt: null, lastSuccessAt: null, errorCode: null, metrics: null, history: [] },
  proxmox: { state: process.env.PROXMOX_API_TOKEN ? "connecting" : "not_configured", checkedAt: null, lastSuccessAt: null, errorCode: null, endpoints: {}, data: null, history: [] },
};
let activePoll: Promise<void> | null = null;

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function safeText(value: unknown, maxLength = 120): string | null {
  return typeof value === "string" ? value.replace(/[\r\n\0]/g, " ").slice(0, maxLength) : null;
}

function unwrap(value: unknown): unknown {
  return record(value)?.data;
}

function errorCode(error: unknown) {
  if (error instanceof Error && error.name === "AbortError") return "TIMEOUT";
  if (error instanceof Error && error.name === "TimeoutError") return "TIMEOUT";
  if (error instanceof Error && error.message.startsWith("HTTP_")) return error.message;
  if (error instanceof Error && error.message === "RESPONSE_TOO_LARGE") return error.message;
  return "SOURCE_UNAVAILABLE";
}

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(url, { method: "GET", headers, redirect: "error", signal: controller.signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP_${response.status}`);
    }
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
      await response.body?.cancel();
      throw new Error("RESPONSE_TOO_LARGE");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("EMPTY_RESPONSE");
    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        byteLength += value.byteLength;
        if (byteLength > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new Error("RESPONSE_TOO_LARGE");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks, byteLength).toString("utf8")) as unknown;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeHmps(summaryInput: unknown, metricsInput: unknown, historyInput: unknown) {
  const summary = record(unwrap(summaryInput));
  const metrics = record(unwrap(metricsInput));
  const cpu = record(summary?.cpu) ?? record(metrics?.cpu);
  const cpuUsage = record(cpu?.usage);
  const memory = record(summary?.memory) ?? record(metrics?.memory);
  const disk = record(summary?.disk) ?? record(metrics?.disk);
  const network = record(summary?.network) ?? record(metrics?.network);
  const health = record(metrics?.health);
  const history = record(unwrap(historyInput));
  const points = Array.isArray(history?.points) ? history.points : [];
  const normalizedHistory = points.slice(-240).flatMap((raw) => {
    const point = record(raw);
    const timestamp = finite(point?.time) ?? finite(point?.t);
    if (timestamp === null) return [];
    return [{
      at: new Date(timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp).toISOString(),
      cpu: finite(point?.cpu),
      memory: finite(point?.memPct),
      load: finite(point?.load1),
      receiveBytesPerSecond: finite(point?.rxBps),
      transmitBytesPerSecond: finite(point?.txBps),
    }];
  });

  return {
    status: safeText(summary?.status ?? health?.status, 32),
    system: {
      os: safeText(record(metrics?.system)?.os, 64),
      platform: safeText(record(metrics?.system)?.platform, 32),
      uptimeSeconds: finite(summary?.uptimeSeconds) ?? finite(record(metrics?.system)?.uptimeSeconds),
    },
    cpu: {
      model: safeText(cpu?.model, 100),
      cores: finite(cpu?.cores) ?? finite(cpu?.logicalCores),
      usagePercent: finite(cpu?.usagePercent) ?? finite(cpuUsage?.usagePercent),
      load1: finite(cpu?.load1) ?? finite(record(cpu?.loadAverage)?.m1),
    },
    memory: {
      totalBytes: finite(memory?.totalBytes),
      usedBytes: finite(memory?.usedBytes),
      usedPercent: finite(memory?.usedPercent),
      swapUsedPercent: finite(memory?.swapUsedPercent) ?? finite(record(memory?.swap)?.usedPercent),
    },
    disk: {
      mount: safeText(disk?.mount, 80),
      totalBytes: finite(disk?.totalBytes),
      usedBytes: finite(disk?.usedBytes),
      usedPercent: finite(disk?.usedPercent),
    },
    network: {
      receiveBytesPerSecond: finite(network?.rxBytesPerSec) ?? finite(network?.totalRxBytesPerSec),
      transmitBytesPerSecond: finite(network?.txBytesPerSec) ?? finite(network?.totalTxBytesPerSec),
    },
    history: normalizedHistory,
  } satisfies JsonRecord;
}

function pveData(value: unknown): unknown {
  return unwrap(value);
}

function normalizePve(responses: Record<string, unknown>) {
  const cluster = pveData(responses.cluster);
  const nodeStatus = record(pveData(responses.node));
  const thermal = record(pveData(responses.thermal));
  const container = record(pveData(responses.container));
  const storage = record(pveData(responses.storage));
  const nodeMemory = record(nodeStatus?.memory);
  const cpuRaw = finite(nodeStatus?.cpu);
  const sensorsSource = record(thermal?.sensors) ?? {};
  const sensors = Object.fromEntries(Object.entries(sensorsSource).slice(0, 20).map(([name, value]) => [safeText(name, 40) ?? "sensor", finite(value)]));
  const clusterResources = Array.isArray(cluster) ? cluster.flatMap((entry) => {
    const resource = record(entry);
    if (!resource || !safeText(resource.type, 16) || !safeText(resource.id, 100)) return [];
    return [{
      id: safeText(resource.id, 100), type: safeText(resource.type, 16), node: safeText(resource.node, 64),
      name: safeText(resource.name, 120), status: safeText(resource.status, 32),
      cpuPercent: finite(resource.cpu) === null ? null : Math.round(Number(resource.cpu) * 1000) / 10,
      memoryBytes: finite(resource.mem), memoryTotalBytes: finite(resource.maxmem),
      diskBytes: finite(resource.disk), diskTotalBytes: finite(resource.maxdisk), uptimeSeconds: finite(resource.uptime),
      receiveBytesTotal: finite(resource.netin), transmitBytesTotal: finite(resource.netout),
    }];
  }) : [];
  const fractionPercent = (value: unknown) => {
    const number = finite(value);
    return number === null ? null : number <= 1 ? number * 100 : number;
  };

  return {
    node: {
      name: safeText(nodeStatus?.node ?? thermal?.node, 64),
      cpuPercent: cpuRaw === null ? null : Math.round(cpuRaw * 1000) / 10,
      memoryUsedBytes: finite(nodeMemory?.used),
      memoryTotalBytes: finite(nodeMemory?.total),
      uptimeSeconds: finite(nodeStatus?.uptime),
    },
    thermal: {
      cpuCelsius: finite(thermal?.cpu_temp),
      unit: safeText(thermal?.unit, 16),
      sensors,
    },
    container: {
      id: "101",
      name: safeText(container?.name, 120),
      status: safeText(container?.status, 32),
      cpuPercent: fractionPercent(container?.cpu),
      memoryBytes: finite(container?.mem), memoryTotalBytes: finite(container?.maxmem),
      diskBytes: finite(container?.disk), diskTotalBytes: finite(container?.maxdisk),
      uptimeSeconds: finite(container?.uptime),
    },
    storage: {
      name: "local-lvm",
      active: typeof storage?.active === "boolean" ? storage.active : null,
      type: safeText(storage?.type, 32),
      usedBytes: finite(storage?.used), totalBytes: finite(storage?.total),
      usedPercent: fractionPercent(storage?.used_fraction),
    },
    resources: clusterResources,
  } satisfies JsonRecord;
}

async function pollHmps() {
  const key = process.env.HMON_API_KEY;
  if (!key) return;
  const base = allowedHttpsBase(process.env.HMON_BASE_URL, process.env.HMON_ALLOWED_HOSTS, true);
  if (!base) {
    snapshot.hmps.state = "offline";
    snapshot.hmps.errorCode = "SOURCE_URL_NOT_ALLOWED";
    return;
  }
  const baseUrl = base.href.replace(/\/$/, "");
  const checkedAt = new Date().toISOString();
  const results = await Promise.allSettled(["summary", "metrics", "history"].map((endpoint) => getJson(`${baseUrl}/${endpoint}`, { "X-API-Key": key })));
  const values = results.map((result) => result.status === "fulfilled" ? result.value : null);
  const failures = results.flatMap((result) => result.status === "rejected" ? [errorCode(result.reason)] : []);
  const succeeded = values.filter((value) => value !== null).length;
  snapshot.hmps.checkedAt = checkedAt;
  snapshot.hmps.errorCode = failures[0] ?? null;
  if (succeeded) {
    snapshot.hmps.metrics = normalizeHmps(values[0], values[1], values[2]);
    snapshot.hmps.history = ((snapshot.hmps.metrics.history as JsonRecord[]) ?? []).slice(-240);
    snapshot.hmps.lastSuccessAt = checkedAt;
  }
  snapshot.hmps.state = succeeded === 3 ? "online" : succeeded > 0 ? "partial" : "offline";
}

async function pollProxmox() {
  const token = process.env.PROXMOX_API_TOKEN;
  if (!token) {
    snapshot.proxmox.state = "not_configured";
    return;
  }
  const configuredBase = allowedHttpsBase(process.env.PROXMOX_BASE_URL, process.env.PROXMOX_ALLOWED_HOSTS, false);
  if (!configuredBase) {
    snapshot.proxmox.state = "offline";
    snapshot.proxmox.errorCode = "SOURCE_URL_NOT_ALLOWED";
    return;
  }
  const checkedAt = new Date().toISOString();
  const endpoints = {
    cluster: "/api2/json/cluster/resources",
    node: "/api2/json/nodes/home/status",
    thermal: "/api2/json/thermal",
    container: "/api2/json/nodes/home/lxc/101/status/current",
    storage: "/api2/json/nodes/home/storage/local-lvm/status",
  };
  const headers = { Authorization: `PVEAPIToken=${token}` };
  const entries = await Promise.all(Object.entries(endpoints).map(async ([key, path]) => {
    try { return [key, await getJson(`${configuredBase.origin}${path}`, headers), "online"] as const; }
    catch (error) { return [key, null, errorCode(error)] as const; }
  }));
  const succeeded = entries.filter(([, value]) => value !== null).length;
  snapshot.proxmox.checkedAt = checkedAt;
  snapshot.proxmox.endpoints = Object.fromEntries(entries.map(([key, , state]) => [key, state]));
  snapshot.proxmox.errorCode = entries.find(([, value]) => value === null)?.[2] ?? null;
  if (succeeded) {
    const normalized = normalizePve(Object.fromEntries(entries.flatMap(([key, value]) => value === null ? [] : [[key, value]])));
    const clusterReceived = entries.some(([key, value]) => key === "cluster" && Array.isArray(pveData(value)));
    const previousResources = Array.isArray(snapshot.proxmox.data?.resources) ? snapshot.proxmox.data.resources : [];
    const previousAt = typeof snapshot.proxmox.data?.resourceSampledAt === "string" ? Date.parse(snapshot.proxmox.data.resourceSampledAt) : NaN;
    const elapsed = (Date.parse(checkedAt) - previousAt) / 1000;
    const resources = normalized.resources.map((current) => {
      const previous = previousResources.map(record).find((item) => item?.id === current.id);
      const currentUptime = finite(current.uptimeSeconds);
      const previousUptime = finite(previous?.uptimeSeconds);
      const rate = (value: number | null, oldValue: unknown) => {
        const old = finite(oldValue);
        return current.status === "running" && previous?.status === "running" && currentUptime !== null && previousUptime !== null && currentUptime >= previousUptime && elapsed > 0 && elapsed <= 180 && value !== null && old !== null && value >= old ? (value - old) / elapsed : null;
      };
      return { ...current, receiveBytesPerSecond: rate(current.receiveBytesTotal, previous?.receiveBytesTotal), transmitBytesPerSecond: rate(current.transmitBytesTotal, previous?.transmitBytesTotal) };
    });
    snapshot.proxmox.data = {
      ...normalized,
      resources: clusterReceived ? resources : snapshot.proxmox.data?.resources ?? [],
      resourceSampledAt: clusterReceived ? checkedAt : snapshot.proxmox.data?.resourceSampledAt ?? null,
    };
    const normalizedNode = record(snapshot.proxmox.data.node);
    const normalizedThermal = record(snapshot.proxmox.data.thermal);
    const memoryUsed = finite(normalizedNode?.memoryUsedBytes);
    const memoryTotal = finite(normalizedNode?.memoryTotalBytes);
    snapshot.proxmox.history = [...snapshot.proxmox.history, {
      at: checkedAt,
      cpu: finite(normalizedNode?.cpuPercent),
      memory: memoryUsed !== null && memoryTotal ? memoryUsed / memoryTotal * 100 : null,
      temperature: finite(normalizedThermal?.cpuCelsius),
    }].slice(-240);
    snapshot.proxmox.lastSuccessAt = checkedAt;
  }
  snapshot.proxmox.state = succeeded === entries.length ? "online" : succeeded > 0 ? "partial" : "offline";
}

function freshness(state: SourceState, lastSuccessAt: string | null): SourceState {
  if (state === "not_configured" || state === "connecting") return state;
  if (!lastSuccessAt) return "offline";
  const age = Date.now() - new Date(lastSuccessAt).getTime();
  return age > 180_000 ? "offline" : age > 45_000 || state === "offline" ? "stale" : state;
}

export function getExternalMonitoringSnapshot(): MonitoringSnapshot {
  return {
    ...snapshot,
    hmps: { ...snapshot.hmps, state: freshness(snapshot.hmps.state, snapshot.hmps.lastSuccessAt), history: [...snapshot.hmps.history] },
    proxmox: { ...snapshot.proxmox, state: freshness(snapshot.proxmox.state, snapshot.proxmox.lastSuccessAt), endpoints: { ...snapshot.proxmox.endpoints }, history: [...snapshot.proxmox.history] },
  };
}

export function getExternalMonitoredServers() {
  const { hmps, proxmox } = getExternalMonitoringSnapshot();
  const rows = [];
  if (hmps.metrics) {
    const network = record(hmps.metrics.network);
    rows.push({
      key: "hmps:host", name: "Host Linux HMPS", kind: "host", source: "HMPS", status: hmps.state,
      sampledAt: hmps.lastSuccessAt,
      cpuPercent: finite(record(hmps.metrics.cpu)?.usagePercent),
      memoryPercent: finite(record(hmps.metrics.memory)?.usedPercent),
      diskPercent: finite(record(hmps.metrics.disk)?.usedPercent),
      receiveBytesPerSecond: finite(network?.receiveBytesPerSecond), transmitBytesPerSecond: finite(network?.transmitBytesPerSecond),
      receiveBytesTotal: null, transmitBytesTotal: null,
    });
  }
  const resources = proxmox.data?.resources;
  const resourceSampledAt = safeText(proxmox.data?.resourceSampledAt, 64);
  for (const raw of Array.isArray(resources) ? resources : []) {
    const resource = record(raw);
    const id = resource?.id;
    const kind = resource?.type;
    if (typeof id !== "string" || !/^(node\/[a-zA-Z0-9._-]+|(?:lxc|qemu)\/\d+)$/.test(id)) continue;
    if (kind !== "node" && kind !== "lxc" && kind !== "qemu") continue;
    const memoryPercent = usagePercent(resource?.memoryBytes, resource?.memoryTotalBytes);
    rows.push({
      key: "proxmox:" + id,
      name: "Proxmox · " + (safeText(resource?.name, 90) ?? id) + " (" + id + ")",
      kind, source: "Proxmox",
      status: proxmox.state === "stale" || proxmox.state === "offline" ? proxmox.state : proxmox.endpoints.cluster !== "online" ? "stale" : safeText(resource?.status, 32) ?? "unknown",
      sampledAt: resourceSampledAt,
      cpuPercent: finite(resource?.cpuPercent),
      memoryPercent,
      diskPercent: usagePercent(resource?.diskBytes, resource?.diskTotalBytes),
      receiveBytesPerSecond: finite(resource?.receiveBytesPerSecond), transmitBytesPerSecond: finite(resource?.transmitBytesPerSecond),
      receiveBytesTotal: finite(resource?.receiveBytesTotal), transmitBytesTotal: finite(resource?.transmitBytesTotal),
    });
  }
  return rows;
}

function usagePercent(used: unknown, capacity: unknown) {
  const bytesUsed = finite(used);
  const bytesTotal = finite(capacity);
  return bytesUsed !== null && bytesTotal !== null && bytesTotal > 0 ? bytesUsed / bytesTotal * 100 : null;
}

export async function refreshExternalMonitoring(ifDue = false) {
  if (activePoll) return activePoll;
  if (ifDue && snapshot.sampledAt && Date.now() - Date.parse(snapshot.sampledAt) < POLL_INTERVAL_MS) return;
  activePoll = (async () => {
    snapshot.sampledAt = new Date().toISOString();
    await Promise.allSettled([pollHmps(), pollProxmox()]);
  })();
  try {
    await activePoll;
  } finally {
    activePoll = null;
  }
}

export function startExternalMonitoring() {
  void refreshExternalMonitoring();
  const timer = setInterval(() => { void refreshExternalMonitoring(true); }, POLL_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
