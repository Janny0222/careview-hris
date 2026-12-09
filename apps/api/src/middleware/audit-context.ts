import type { Request, RequestHandler } from 'express';
import 'pino-http'; // augments IncomingMessage with `id`

export interface AuditContext {
  actorUserId: string | null;
  actorIp: string | undefined;
  correlationId: string;
}

/** The authenticated identity, set by the `authenticate` middleware. */
export interface RequestAuth {
  userId: string;
  sessionId: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by `authenticate`; the single source of truth for who is calling. */
      auth?: RequestAuth;
      auditContext?: AuditContext;
    }
  }
}

export function getAuditContext(req: Request): AuditContext {
  return {
    actorUserId: req.auth?.userId ?? null,
    actorIp: req.ip,
    correlationId: String(req.id),
  };
}

/**
 * Exposes `req.auditContext`. It is a getter so it reflects `req.auth` as set by the
 * authenticate middleware, which runs after this one.
 */
export const auditContext: RequestHandler = (req, _res, next) => {
  Object.defineProperty(req, 'auditContext', {
    configurable: true,
    enumerable: true,
    get: () => getAuditContext(req),
  });
  next();
};
