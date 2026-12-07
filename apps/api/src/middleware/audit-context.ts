import type { Request, RequestHandler } from 'express';
import 'pino-http'; // augments IncomingMessage with `id`

export interface AuditContext {
  actorUserId: string | null;
  actorIp: string | undefined;
  correlationId: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Populated by the authentication middleware (Task 7), which extends this shape. */
      user?: { id: string };
      auditContext?: AuditContext;
    }
  }
}

export function getAuditContext(req: Request): AuditContext {
  return {
    actorUserId: req.user?.id ?? null,
    actorIp: req.ip,
    correlationId: String(req.id),
  };
}

/**
 * Exposes `req.auditContext`. It is a getter so it reflects `req.user` as set by auth middleware
 * that runs after this one.
 */
export const auditContext: RequestHandler = (req, _res, next) => {
  Object.defineProperty(req, 'auditContext', {
    configurable: true,
    enumerable: true,
    get: () => getAuditContext(req),
  });
  next();
};
