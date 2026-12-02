import type { Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';
import { prisma } from '../db.js';

export interface ApiRouteContext {
  auth: RequestHandler;
  roles: (...allowed: string[]) => RequestHandler;
  data: (res: Response, value: unknown, status?: number, meta?: Record<string, unknown>) => Response;
  problem: (res: Response, status: number, code: string, message: string, fields?: Record<string, string>) => Response;
  validate: <T>(schema: ZodType<T>, body: unknown, res: Response) => T | null;
  audit: (tx: Pick<typeof prisma, 'auditLog'>, req: Request, action: string, targetType?: string, targetId?: string, metadata?: Record<string, unknown>) => Promise<unknown>;
  recordApplicationEvent: (req: Request, category: string, actor: string, metadata: Record<string, string>, sourceIdentifier?: string) => Promise<void>;
  scope: (req: Request) => Promise<Awaited<ReturnType<typeof prisma.environment.findFirst>>>;
  freshness: (at?: Date | null) => string;
  staleSeconds: number;
  pathParam: (req: Request, name: string) => string;
  safe: <T>(value: T) => T;
  sessionCookieName: string;
}
