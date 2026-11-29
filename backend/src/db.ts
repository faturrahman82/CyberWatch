import "dotenv/config";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "./generated/prisma/client.js";

const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
const caBase64 = process.env.DATABASE_SSL_CA_BASE64?.trim();
const caPath = process.env.DATABASE_SSL_CA_PATH?.trim();
const ca = caBase64
  ? Buffer.from(caBase64, "base64")
  : caPath
    ? readFileSync(resolve(process.cwd(), caPath))
    : undefined;
if (ca && !ca.toString("utf8").includes("-----BEGIN CERTIFICATE-----")) {
  throw new Error("DATABASE_SSL_CA_BASE64 or DATABASE_SSL_CA_PATH must contain a PEM certificate.");
}

const isLocalDatabase = ["localhost", "127.0.0.1", "::1"].includes(databaseUrl.hostname);
if (process.env.NODE_ENV === "production" && !isLocalDatabase && !ca) {
  throw new Error("A CA certificate is required for a remote production database connection.");
}

const adapter = new PrismaMariaDb({
  host: databaseUrl.hostname,
  port: Number(databaseUrl.port || 3306),
  user: decodeURIComponent(databaseUrl.username),
  password: decodeURIComponent(databaseUrl.password),
  database: databaseUrl.pathname.slice(1),
  connectionLimit: 10,
  connectTimeout: 10_000,
  acquireTimeout: 10_000,
  idleTimeout: 60,
  timezone: "Z",
  ...(ca ? { ssl: { ca } } : databaseUrl.searchParams.get("ssl-mode")?.toLowerCase() === "required" ? { ssl: true } : {}),
});

export const prisma = new PrismaClient({ adapter, log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"] });
