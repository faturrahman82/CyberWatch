import "dotenv/config";
import { hostname } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { prisma } from "../src/db.js";

const minute = (timestamp: number) => Math.floor(timestamp / 60_000) * 60_000;

async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) || database.pathname !== "/bgcw_lab") {
    throw new Error("Pemeriksaan hanya untuk database Lab Lokal.");
  }

  const name = (process.env.CYBERWATCH_HOSTNAME ?? hostname()).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 100);
  const asset = await prisma.asset.findFirst({
    where: { name, archivedAt: null, environment: { name: "Lab Lokal", source: "live", active: true } },
    select: { id: true, name: true },
  });
  if (!asset) throw new Error("Aset desktop belum terdaftar di Lab Lokal.");

  const started = Date.now();
  const response = await fetch("http://127.0.0.1/", { redirect: "manual", signal: AbortSignal.timeout(5_000) });
  const finished = Date.now();
  await response.body?.cancel();
  console.log(`Satu request HTTP ke Laragon selesai dengan status ${response.status}. Menunggu rekap agent.`);
  const deadline = finished + 90_000;

  while (Date.now() < deadline) {
    const result = await prisma.trafficWindow.findFirst({
      where: {
        assetId: asset.id,
        website: "laragon",
        windowStart: { gte: new Date(minute(started)), lte: new Date(minute(finished)) },
        receivedAt: { gte: new Date(started) },
        requestCount: { gt: 0 },
      },
      orderBy: { windowStart: "desc" },
    });
    if (result) {
      console.log(JSON.stringify({
        server: asset.name,
        website: result.website,
        minute: result.windowStart,
        requests: result.requestCount,
        errors5xx: result.error5xxCount,
        receivedAt: result.receivedAt,
      }, null, 2));
      return;
    }
    await wait(3_000);
  }
  throw new Error("Belum menerima rekap trafik. Periksa agent dan log Apache Laragon.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Pemeriksaan gagal.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
