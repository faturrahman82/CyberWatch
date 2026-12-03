/// <reference path="./types.d.ts" />
import "dotenv/config";
import { registerAuthRoutes } from './routes/auth.js'
import { registerInfrastructureRoutes } from './routes/infrastructure.js'
import { registerIncidentsRoutes } from './routes/incidents.js'
import { registerRecoveryReportsRoutes } from './routes/recovery-reports.js'
import { registerAdministrationRoutes } from './routes/administration.js'
import { registerExternalMonitoringRoutes } from './routes/external-monitoring.js'
import { startExternalMonitoring } from './external-monitoring.js'
import type { ApiRouteContext } from './routes/context.js'
import { createHash, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import session from "express-session";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import pino from "pino";
import { pinoHttp } from "pino-http";
import { ulid } from "ulid";
import { z } from "zod";
import { Prisma } from "./generated/prisma/client.js";
import { prisma } from "./db.js";
import { PrismaSessionStore } from "./session-store.js";
import { pseudonymizeSource } from "./security-detection.js";
import { evaluatePasswordSpray } from "./security-detection.js";

const app = express();
app.set("trust proxy", 1);
const logger = pino({ level: process.env.LOG_LEVEL ?? "info", redact: ["req.headers.cookie", "req.headers.authorization", "*.password", "*.passwordHash", "*.credential"] });
const unsafe = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const staleSeconds = Number(process.env.AGENT_STALE_SECONDS ?? 90);
const sessionCookieName = process.env.SESSION_SECURE === "true" ? "__Host-cyberwatch.sid" : "cyberwatch.sid";
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 180, standardHeaders: "draft-8", legacyHeaders: false });
const dashboardReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 1200,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.session.userId!,
});
const dashboardReads = new Set(["/api/v1/overview", "/api/v1/monitoring/traffic", "/api/v1/monitoring/websites", "/api/v1/monitoring", "/api/v1/integrations/monitoring"]);
const pathParam = (req: Request, name: string) => {
  const value = req.params[name];
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
};

app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "same-site" } }));
app.use((req, res, next) => {
  const origin = process.env.FRONTEND_ORIGIN ?? "http://localhost:5173";
  if (req.headers.origin === origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-CSRF-Token, X-Request-ID, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "256kb", strict: true }));
app.use((req, res, next) => {
  req.requestId = /^[a-zA-Z0-9_-]{8,64}$/.test(String(req.headers["x-request-id"] ?? "")) ? String(req.headers["x-request-id"]) : ulid();
  res.setHeader("X-Request-ID", req.requestId);
  next();
});
app.use(pinoHttp({ logger, genReqId: (req) => (req as Request).requestId ?? ulid(), serializers: { req: (req) => ({ method: req.method, url: req.url?.split("?")[0], id: req.id }), res: (res) => ({ statusCode: res.statusCode }) } }));
app.use(session({
  name: sessionCookieName,
  secret: process.env.SESSION_SECRET ?? "",
  store: new PrismaSessionStore(),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { httpOnly: true, secure: process.env.SESSION_SECURE === "true", sameSite: "lax", path: "/", maxAge: 8 * 60 * 60 * 1000 },
}));
app.use((req, res, next) => {
  if (req.path.startsWith("/api/v1/ingest/")) return next();
  if (req.method === "GET" && req.session.userId && (process.env.NODE_ENV === "development" || dashboardReads.has(req.path))) {
    return dashboardReadLimiter(req, res, next);
  }
  return limiter(req, res, next);
});

const safe = <T>(value: T): T => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item)) as T;
const data = (res: Response, value: unknown, status = 200, meta?: Record<string, unknown>) => {
  const envelope: Record<string, unknown> = { data: safe(value) };
  if (meta) Object.assign(envelope, meta);
  envelope.request_id = String(res.getHeader("X-Request-ID") ?? "");
  return res.status(status).json(envelope);
};
const problem = (res: Response, status: number, code: string, message: string, fields?: Record<string, string>) => res.status(status).json({ error: { code, message, ...(fields ? { field_errors: fields } : {}) }, request_id: res.getHeader("X-Request-ID") });
const validate = <T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null => {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) fields[String(issue.path[0] ?? "request")] = issue.message;
  problem(res, 422, "VALIDATION_ERROR", "Periksa kembali data yang dikirim.", fields);
  return null;
};
const audit = (tx: Pick<typeof prisma, "auditLog">, req: Request, action: string, targetType?: string, targetId?: string, metadata?: Record<string, unknown>) => tx.auditLog.create({
  data: {
    actorType: req.actor ? "user" : "system", actorId: req.actor?.id,
    action, targetType, targetId, result: "success", correlationId: req.requestId ?? ulid(),
    metadata: metadata ? safe(metadata) as Prisma.InputJsonValue : undefined,
  },
});
const recordApplicationEvent = async (req: Request, category: string, actor: string, metadata: Record<string, string>, sourceIdentifier?: string) => {
  const environment = await prisma.environment.findFirst({ where: { active: true, source: "live" }, orderBy: { name: "asc" } });
  if (!environment) return;
  const actorRef = `[redacted:${createHash("sha256").update(actor).digest("hex").slice(0, 12)}]`;
  const observedAt = new Date();
  await prisma.$transaction(async (tx) => {
    if (category === "security.login_failed") {
      await tx.$queryRaw`SELECT id FROM environments WHERE id = ${environment.id} FOR UPDATE`;
    }
    const sourceRef = pseudonymizeSource(sourceIdentifier ?? (category === "security.login_failed" ? req.ip : undefined));
    const event = await tx.securityEvent.create({ data: { environmentId: environment.id, source: "application", eventId: ulid(), category, actorRef, sourceRef, observedAt, metadata: safe(metadata) as Prisma.InputJsonValue } });
    if (category === "security.login_failed" && sourceRef) await evaluatePasswordSpray(tx, event as typeof event & { sourceRef: string });
    const rule = await tx.detectionRule.findFirst({ where: { enabled: true, category } });
    if (!rule) return;
    const config = rule.config && typeof rule.config === "object" && !Array.isArray(rule.config) ? rule.config as Record<string, unknown> : {};
    const windowMinutes = Math.min(60, Math.max(1, Number(config.window_minutes ?? 10)));
    const threshold = Math.min(100, Math.max(1, Number(config.threshold ?? 1)));
    const lowerBound = new Date(event.observedAt.getTime() - windowMinutes * 60_000);
    const eventCount = await tx.securityEvent.count({ where: { environmentId: environment.id, category, actorRef, observedAt: { gte: lowerBound, lte: event.observedAt } } });
    if (eventCount < threshold) return;
    const bucket = Math.floor(event.observedAt.getTime() / (windowMinutes * 60_000));
    const severity = ["low", "medium", "high", "critical"].includes(String(config.severity)) ? String(config.severity) : "medium";
    const episodeKey = `${rule.key}:application:${actorRef.slice(-12)}:${bucket}`.slice(0, 128);
    await tx.alert.upsert({
      where: { ruleId_episodeKey: { ruleId: rule.id, episodeKey } },
      create: { publicId: ulid(), environmentId: environment.id, ruleId: rule.id, ruleVersion: rule.version, episodeKey, severity, triageStatus: "new", conditionState: "active", firstSeenAt: lowerBound, lastSeenAt: event.observedAt, eventCount: BigInt(eventCount) },
      update: { lastSeenAt: event.observedAt, eventCount: BigInt(eventCount), conditionState: "active", resolvedAt: null, version: { increment: 1 } },
    });
  });
};
const auth = async (req: Request, res: Response, next: NextFunction) => {
  if (!req.session.userId || !/^\d+$/.test(req.session.userId)) return problem(res, 401, "UNAUTHENTICATED", "Silakan masuk kembali.");
  const user = await prisma.user.findUnique({ where: { id: BigInt(req.session.userId) }, include: { role: true } });
  if (!user?.active) {
    req.session.destroy(() => undefined);
    return problem(res, 401, "UNAUTHENTICATED", "Akun tidak aktif atau sesi telah berakhir.");
  }
  req.actor = { id: user.id, publicId: user.publicId, name: user.name, email: user.email, role: user.role.key };
  next();
};
const roles = (...allowed: string[]) => (req: Request, res: Response, next: NextFunction) => {
  if (!req.actor || !allowed.includes(req.actor.role)) {
    void recordApplicationEvent(req, "security.authorization_denied", req.actor?.id.toString() ?? req.ip ?? "unknown", { method: req.method }).catch(() => undefined);
    return problem(res, 403, "FORBIDDEN", "Peran Anda tidak memiliki izin untuk tindakan ini.");
  }
  next();
};
const csrf = (req: Request, res: Response, next: NextFunction) => {
  if (!unsafe.has(req.method) || req.path.startsWith("/api/v1/ingest/")) return next();
  const expected = req.session.csrfToken;
  const actual = req.get("X-CSRF-Token");
  if (!expected || !actual) return problem(res, 403, "CSRF_INVALID", "Token keamanan tidak tersedia. Muat ulang halaman.");
  const left = Buffer.from(expected); const right = Buffer.from(actual);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return problem(res, 403, "CSRF_INVALID", "Token keamanan tidak valid. Muat ulang halaman.");
  next();
};
app.use(csrf);

const scope = async (req: Request) => {
  const requested = typeof req.query.environment_id === "string" ? req.query.environment_id : undefined;
  if (requested) return prisma.environment.findFirst({ where: { publicId: requested, active: true } });
  return prisma.environment.findFirst({ where: { active: true, source: "live" }, orderBy: { name: "asc" } });
};
const freshness = (at?: Date | null) => {
  if (!at) return "unknown";
  const age = Date.now() - at.getTime();
  return age <= staleSeconds * 1000 ? "fresh" : age <= staleSeconds * 2 * 1000 ? "stale" : "offline";
};

const routeContext: ApiRouteContext = { auth, roles, data, problem, validate, audit, recordApplicationEvent, scope, freshness, staleSeconds, pathParam, safe, sessionCookieName };
registerAuthRoutes(app, routeContext);
registerInfrastructureRoutes(app, routeContext);
registerIncidentsRoutes(app, routeContext);
registerRecoveryReportsRoutes(app, routeContext);
registerAdministrationRoutes(app, routeContext);
registerExternalMonitoringRoutes(app, routeContext);

app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
  const status = typeof error === "object" && error && "status" in error ? Number((error as { status: unknown }).status) : 500;
  if (typeof error === "object" && error && "code" in error && (error as { code?: string }).code === "LAST_ADMIN") return problem(res, 409, "LAST_ADMIN", "Admin aktif terakhir tidak dapat dinonaktifkan atau diturunkan perannya.");
  if (status === 409) return problem(res, 409, "VERSION_CONFLICT", "Data berubah sejak dibuka. Muat ulang sebelum melanjutkan.");
  if (typeof error === "object" && error && "code" in error && (error as { code?: string }).code === "P2002") return problem(res, 409, "DUPLICATE_RECORD", "Record dengan kunci tersebut sudah tersedia.");
  logger.error({ error_name: error instanceof Error ? error.name : "UnknownError", error_code: typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code).slice(0, 40) : undefined, request_id: req.requestId }, "request failed");
  if (res.headersSent) return;
  problem(res, 500, "INTERNAL_ERROR", "Terjadi kendala saat memproses permintaan.");
});

export { app };
export default app;

if (process.env.NODE_ENV !== "test" && process.env.VERCEL !== "1") {
  const port = Number(process.env.PORT ?? 4000);
  const stopMonitoring = startExternalMonitoring();
  const server = app.listen(port, "127.0.0.1", () => logger.info({ port }, "CyberWatch API listening"));
  const stop = () => { stopMonitoring(); server.close(() => { void prisma.$disconnect().finally(() => process.exit(0)); }); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
}
