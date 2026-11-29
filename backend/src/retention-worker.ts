import "dotenv/config";
import { prisma } from "./db.js";
import { pruneTelemetry, TELEMETRY_RETENTION_MS } from "./telemetry-retention.js";

let stopping = false;
let timer: NodeJS.Timeout | undefined;
let wakeWorker: (() => void) | undefined;

function stop() {
  stopping = true;
  if (timer) clearTimeout(timer);
  wakeWorker?.();
}

process.once("SIGTERM", stop);
process.once("SIGINT", stop);

async function wait(ms: number) {
  await new Promise<void>((resolve) => {
    wakeWorker = resolve;
    timer = setTimeout(() => {
      wakeWorker = undefined;
      timer = undefined;
      resolve();
    }, ms);
  });
  wakeWorker = undefined;
  timer = undefined;
}

async function run() {
  console.info("Worker retensi telemetry cloud aktif.");
  while (!stopping) {
    let delay = TELEMETRY_RETENTION_MS;
    try {
      const removed = await pruneTelemetry();
      const total = removed.serverMetrics + removed.agentHeartbeats + removed.serviceChecks;
      if (total > 0) console.info(`Telemetry lebih lama dari 2 jam dihapus: ${total} baris.`);
    } catch (error) {
      delay = 60_000;
      console.error("Pembersihan telemetry gagal; dicoba kembali dalam satu menit.", error instanceof Error ? error.message : "unknown");
    }
    if (!stopping) await wait(delay);
  }
}

run().catch((error: unknown) => {
  console.error("Worker retensi berhenti.", error instanceof Error ? error.message : "unknown");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
