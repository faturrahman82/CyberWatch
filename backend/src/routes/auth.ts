import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rateLimit } from 'express-rate-limit'
import argon2 from 'argon2'
import { z } from 'zod'
import { prisma } from '../db.js'
import type { ApiRouteContext } from './context.js'
import type { Express } from 'express'

export function registerAuthRoutes(app: Express, context: ApiRouteContext) {
  const { auth, data, problem, validate, audit, recordApplicationEvent, sessionCookieName, safe } = context;

  app.get("/health", async (_req, res) => {
    try { await prisma.$queryRaw`SELECT 1`; res.json({ status: "ok", database: "connected", checked_at: new Date().toISOString() }); }
    catch { res.status(503).json({ status: "degraded", database: "unavailable" }); }
  });
  app.get("/api/openapi.yaml", (_req, res) => res.type("text/yaml").send(readFileSync(resolve(process.cwd(), "openapi.yaml"), "utf8")));
  app.get("/api/v1/csrf", (req, res) => {
    req.session.csrfToken ??= randomBytes(32).toString("base64url");
    res.json({ data: { token: req.session.csrfToken } });
  });
  app.post("/api/v1/login", rateLimit({ windowMs: 10 * 60 * 1000, limit: process.env.NODE_ENV === "test" ? 100 : 8, standardHeaders: "draft-8", legacyHeaders: false }), async (req, res) => {
    const input = validate(z.object({ email: z.string().email().max(254), password: z.string().min(1).max(256) }), req.body, res);
    if (!input) return;
    const user = await prisma.user.findUnique({ where: { email: input.email.trim().toLowerCase() }, include: { role: true } });
    const valid = user?.active ? await argon2.verify(user.passwordHash, input.password).catch(() => false) : false;
    if (!user || !valid) {
      await audit(prisma, req, "auth.login_failed", "user", undefined, { reason: "invalid_credentials" });
      await recordApplicationEvent(req, "security.login_failed", input.email.trim().toLowerCase(), { result: "failed" }, req.ip);
      return problem(res, 401, "INVALID_CREDENTIALS", "Email atau kata sandi tidak sesuai.");
    }
    await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
    req.session.userId = user.id.toString();
    req.session.csrfToken = randomBytes(32).toString("base64url");
    await new Promise<void>((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve()));
    await audit(prisma, req, "auth.login", "user", user.publicId);
    await recordApplicationEvent(req, "security.login_succeeded", user.id.toString(), { result: "succeeded" }, req.ip);
    data(res, { id: user.publicId, name: user.name, email: user.email, role: user.role.key, csrf_token: req.session.csrfToken });
  });
  app.post("/api/v1/logout", auth, async (req, res) => {
    await audit(prisma, req, "auth.logout", "user", req.actor?.publicId);
    req.session.destroy(() => { res.clearCookie(sessionCookieName, { path: "/" }); res.sendStatus(204); });
  });
  app.get("/api/v1/me", auth, async (req, res) => {
    const envs = await prisma.environment.findMany({ where: { active: true }, orderBy: { name: "asc" } });
    data(res, { ...req.actor, environments: safe(envs) });
  });
  app.post("/api/v1/me/password", auth, async (req, res) => {
    const input = validate(z.object({ current_password: z.string().min(1).max(256), new_password: z.string().min(12).max(128) }), req.body, res); if (!input) return;
    const user = await prisma.user.findUnique({ where: { id: req.actor!.id } });
    if (!user || !await argon2.verify(user.passwordHash, input.current_password).catch(() => false)) return problem(res, 422, "CURRENT_PASSWORD_INVALID", "Kata sandi saat ini tidak sesuai.");
    if (input.current_password === input.new_password) return problem(res, 422, "PASSWORD_UNCHANGED", "Gunakan kata sandi baru yang berbeda.");
    const passwordHash = await argon2.hash(input.new_password);
    await prisma.$transaction(async (tx) => {
      const changed = await tx.user.updateMany({ where: { id: user.id, passwordHash: user.passwordHash }, data: { passwordHash } });
      if (!changed.count) throw Object.assign(new Error("conflict"), { status: 409 });
      await tx.session.deleteMany({ where: { userId: user.id } });
      await audit(tx, req, "auth.password_changed", "user", user.publicId);
    });
    await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
    req.session.userId = user.id.toString();
    req.session.csrfToken = randomBytes(32).toString("base64url");
    await new Promise<void>((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve()));
    data(res, { changed: true, csrf_token: req.session.csrfToken });
  });
  app.get("/api/v1/environments", auth, async (_req, res) => data(res, await prisma.environment.findMany({ where: { active: true }, orderBy: [{ source: "asc" }, { name: "asc" }] })));
}
