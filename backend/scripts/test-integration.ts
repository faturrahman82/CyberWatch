import "dotenv/config";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TEST_DATABASE_URL wajib menunjuk database terisolasi.");
const cli = resolve("node_modules/vitest/vitest.mjs");
const requestedArgs = process.argv.slice(2);
const hasExplicitFile = requestedArgs.some((argument) => !argument.startsWith("-"));
const testArgs = hasExplicitFile ? requestedArgs : ["src/api.test.ts", "src/backup-storage.test.ts", "src/external-monitoring.test.ts", "src/staging-preflight.test.ts", ...requestedArgs];
const result = spawnSync(process.execPath, [cli, ...testArgs], { stdio: "inherit", env: { ...process.env, NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: databaseUrl } });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
