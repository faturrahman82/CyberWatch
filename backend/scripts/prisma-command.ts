import "dotenv/config";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const urls: Record<string, string | undefined> = {
  development: process.env.DEV_DATABASE_URL,
  lab: process.env.LAB_DATABASE_URL,
  test: process.env.TEST_DATABASE_URL,
  staging: process.env.STAGING_DATABASE_URL,
};
const args = process.argv.slice(2);
const targetIndex = args.findIndex((argument) => Object.hasOwn(urls, argument));
const target = targetIndex >= 0 ? args.splice(targetIndex, 1)[0] : undefined;
const databaseUrl = target ? urls[target] : undefined;
if (!databaseUrl || args.length === 0) {
  console.error("Perintah membutuhkan target database development, lab, test, atau staging.");
  process.exit(2);
}
const cli = resolve("node_modules/prisma/build/index.js");
const commandArgs = args[0] === "migrate" && args[1] === "dev" && !args.includes("--name") ? [...args, "--name", process.env.MIGRATION_NAME ?? "change"] : args;
const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl };
if (target === "staging" && process.env.STAGING_DATABASE_SSL_CA_PATH) {
  env.DATABASE_SSL_CA_PATH = process.env.STAGING_DATABASE_SSL_CA_PATH;
}
const result = spawnSync(process.execPath, [cli, ...commandArgs], { stdio: "inherit", env });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
