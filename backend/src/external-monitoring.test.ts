import { afterEach, describe, expect, it, vi } from "vitest";

const token = "test-user@pam!readonly=test-only-secret";
let stopCollector: (() => void) | undefined;

const endpointData: Record<string, unknown> = {
  "/api2/json/cluster/resources": [{ id: "node/home", type: "node", node: "home", status: "online", cpu: 0.25, mem: 50, maxmem: 100, disk: 20, maxdisk: 100, uptime: 3_600 }],
  "/api2/json/nodes/home/status": { node: "home", cpu: 0.3, memory: { used: 60, total: 100 }, uptime: 7_200 },
  "/api2/json/thermal": { node: "home", cpu_temp: 70, sensors: { x86_pkg_temp: 70, acpitz: 74 }, unit: "celsius" },
  "/api2/json/nodes/home/lxc/101/status/current": { name: "container-101", status: "running", cpu: 0.2, mem: 40, maxmem: 100, disk: 20, maxdisk: 80, uptime: 900 },
  "/api2/json/nodes/home/storage/local-lvm/status": { active: true, type: "lvm", used: 40, total: 100, used_fraction: 0.4 },
};

function mockFetch(overrides: Record<string, Response> = {}) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const override = overrides[path];
    if (override) return override;
    const data = endpointData[path];
    if (data === undefined) throw new Error(`Unexpected fixture URL: ${path}`);
    return Response.json({ data });
  });
}

async function startCollector(fetchMock: ReturnType<typeof mockFetch>, baseUrl = "https://proxmox.example.com") {
  vi.resetModules();
  vi.stubEnv("HMON_API_KEY", "");
  vi.stubEnv("HMON_BASE_URL", "https://monitoring.example.com/api/monitor/v1");
  vi.stubEnv("HMON_ALLOWED_HOSTS", "monitoring.example.com");
  vi.stubEnv("PROXMOX_API_TOKEN", token);
  vi.stubEnv("PROXMOX_BASE_URL", baseUrl);
  vi.stubEnv("PROXMOX_ALLOWED_HOSTS", "proxmox.example.com");
  vi.stubEnv("HMON_POLL_INTERVAL_MS", "15000");
  vi.stubGlobal("fetch", fetchMock);
  const monitoring = await import("./external-monitoring.js");
  stopCollector = monitoring.startExternalMonitoring();
  return monitoring;
}

afterEach(() => {
  stopCollector?.();
  stopCollector = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Proxmox external monitoring collector", () => {
  it("polls the five allowlisted endpoints with read-only auth and normalizes telemetry", async () => {
    const fetchMock = mockFetch();
    const monitoring = await startCollector(fetchMock);
    await vi.waitFor(() => expect(monitoring.getExternalMonitoringSnapshot().proxmox.state).toBe("online"));

    const snapshot = monitoring.getExternalMonitoringSnapshot();
    const requests = fetchMock.mock.calls.map(([input, init]) => ({ path: new URL(String(input)).pathname, init }));
    expect(requests).toHaveLength(5);
    expect(requests.map((item) => item.path).sort()).toEqual(Object.keys(endpointData).sort());
    for (const { init } of requests) {
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe(`PVEAPIToken=${token}`);
    }
    expect(snapshot.proxmox.data).toMatchObject({
      node: { name: "home", cpuPercent: 30, memoryUsedBytes: 60, memoryTotalBytes: 100 },
      thermal: { cpuCelsius: 70, unit: "celsius", sensors: { x86_pkg_temp: 70 } },
      container: { id: "101", name: "container-101", status: "running", cpuPercent: 20 },
      storage: { name: "local-lvm", active: true, usedPercent: 40 },
      resources: [{ id: "node/home", type: "node", cpuPercent: 25 }],
    });
    expect(snapshot.proxmox.history).toHaveLength(1);
    expect(JSON.stringify(snapshot)).not.toContain(token);
  });

  it("keeps partial endpoint failures visible without returning their body or credentials", async () => {
    const fetchMock = mockFetch({ "/api2/json/thermal": new Response(token, { status: 502 }) });
    const monitoring = await startCollector(fetchMock);
    await vi.waitFor(() => expect(monitoring.getExternalMonitoringSnapshot().proxmox.state).toBe("partial"));

    const snapshot = monitoring.getExternalMonitoringSnapshot();
    expect(snapshot.proxmox.errorCode).toBe("HTTP_502");
    expect(snapshot.proxmox.endpoints.thermal).toBe("HTTP_502");
    expect(snapshot.proxmox.data?.node).toMatchObject({ name: "home", cpuPercent: 30 });
    expect(JSON.stringify(snapshot)).not.toContain(token);
  });

  it("stops reading a response as soon as it exceeds the configured byte cap", async () => {
    const fetchMock = mockFetch({ "/api2/json/thermal": new Response("x".repeat(512_001)) });
    const monitoring = await startCollector(fetchMock);
    await vi.waitFor(() => expect(monitoring.getExternalMonitoringSnapshot().proxmox.state).toBe("partial"));

    const snapshot = monitoring.getExternalMonitoringSnapshot();
    expect(snapshot.proxmox.endpoints.thermal).toBe("RESPONSE_TOO_LARGE");
    expect(snapshot.proxmox.errorCode).toBe("RESPONSE_TOO_LARGE");
  });

  it("rejects a Proxmox URL outside the configured host before making a request", async () => {
    const fetchMock = mockFetch();
    const monitoring = await startCollector(fetchMock, "https://example.invalid");
    await vi.waitFor(() => expect(monitoring.getExternalMonitoringSnapshot().proxmox.state).toBe("offline"));

    expect(monitoring.getExternalMonitoringSnapshot().proxmox.errorCode).toBe("SOURCE_URL_NOT_ALLOWED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports malformed Proxmox URL configuration as unavailable without a rejected poll", async () => {
    const fetchMock = mockFetch();
    const monitoring = await startCollector(fetchMock, "not a URL");
    await vi.waitFor(() => expect(monitoring.getExternalMonitoringSnapshot().proxmox.state).toBe("offline"));

    expect(monitoring.getExternalMonitoringSnapshot().proxmox.errorCode).toBe("SOURCE_URL_NOT_ALLOWED");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
