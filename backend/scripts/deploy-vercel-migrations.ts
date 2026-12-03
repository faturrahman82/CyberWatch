import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

if (process.env.VERCEL_ENV !== "production") {
  console.info("Skipping production database migrations outside a production deployment.");
  process.exit(0);
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required for production migrations.");
}

const cli = resolve("node_modules/prisma/build/index.js");
const result = spawnSync(process.execPath, [cli, "migrate", "deploy"], { stdio: "inherit", env: process.env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
