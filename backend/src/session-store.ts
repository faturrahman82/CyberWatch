import { createHash } from "node:crypto";
import session from "express-session";
import { Prisma } from "./generated/prisma/client.js";
import { prisma } from "./db.js";

const hashSid = (sid: string) => createHash("sha256").update(sid).digest("hex");

export class PrismaSessionStore extends session.Store {
  get(sid: string, callback: (error?: unknown, session?: session.SessionData | null) => void) {
    prisma.session.findUnique({ where: { sidHash: hashSid(sid) } }).then(async (record) => {
      if (!record || record.expiresAt <= new Date()) {
        if (record) await prisma.session.deleteMany({ where: { sidHash: record.sidHash } });
        callback(null, null);
        return;
      }
      callback(null, record.data as unknown as session.SessionData);
    }).catch(callback);
  }

  set(sid: string, data: session.SessionData, callback?: (error?: unknown) => void) {
    const expiresAt = data.cookie?.expires ? new Date(data.cookie.expires) : new Date(Date.now() + 8 * 60 * 60 * 1000);
    const userId = typeof data.userId === "string" && /^\d+$/.test(data.userId) ? BigInt(data.userId) : null;
    prisma.session.upsert({
      where: { sidHash: hashSid(sid) },
      create: { sidHash: hashSid(sid), userId, expiresAt, data: data as unknown as Prisma.InputJsonValue },
      update: { userId, expiresAt, data: data as unknown as Prisma.InputJsonValue, lastSeen: new Date() },
    }).then(() => callback?.()).catch((error: unknown) => callback?.(error));
  }

  destroy(sid: string, callback?: (error?: unknown) => void) {
    prisma.session.deleteMany({ where: { sidHash: hashSid(sid) } }).then(() => callback?.()).catch((error: unknown) => callback?.(error));
  }

  touch(sid: string, data: session.SessionData, callback?: () => void) {
    const expiresAt = data.cookie?.expires ? new Date(data.cookie.expires) : new Date(Date.now() + 8 * 60 * 60 * 1000);
    prisma.session.updateMany({ where: { sidHash: hashSid(sid) }, data: { expiresAt, lastSeen: new Date() } }).then(() => callback?.()).catch(() => callback?.());
  }
}
