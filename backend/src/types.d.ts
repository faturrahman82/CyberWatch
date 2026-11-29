import "express-session";

declare module "express-session" {
  interface SessionData {
    userId?: string;
    csrfToken?: string;
  }
}

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      actor?: { id: bigint; publicId: string; name: string; email: string; role: string };
    }
  }
}

export {};
