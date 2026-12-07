import type { PermissionKey } from '@careview/shared';
import { mfaDisableSchema, mfaVerifyLoginSchema, totpSchema } from '@careview/validation';
import { Router, type Request, type RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { createAuthenticate } from '../../middleware/authenticate.ts';
import { AppError } from '../../utils/app-error.ts';
import type { AuthService, RequestMeta } from './auth.service.ts';
import { clearMfaPendingCookie, COOKIE, setSessionCookies } from './cookies.ts';
import type { MfaService } from './mfa.service.ts';
import { randomToken } from './tokens.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function requireAuth(req: Request): { userId: string; sessionId: string } {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth;
}

/** Paths and messages only, so submitted codes are never echoed back. */
function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => ({ path: i.path, message: i.message }));
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request', details);
  }
  return parsed.data;
}

/**
 * Stand-in for Task 9's `requirePermission`: loads the caller's effective permissions the same
 * way `/auth/me` does. Task 9 replaces this with `requirePermission('session:revoke_any')`.
 */
function requirePermissionKey(service: AuthService, key: PermissionKey): RequestHandler {
  return async (req, _res, next) => {
    const me = await service.me(requireAuth(req).userId);
    if (!me.permissions.includes(key)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this');
    }
    next();
  };
}

/** Mounted at /api/v1/auth/mfa. CSRF is applied app-wide (verify-login is exempt). */
export function mfaRoutes(authService: AuthService, mfa: MfaService): Router {
  const router = Router();
  const authenticate = createAuthenticate(authService);

  // Scoped (enrollment) and full sessions may both enroll.
  const allowEnroll = authenticate({ allowScopes: ['MFA_ENROLL'] });

  router.post('/enroll/start', allowEnroll, async (req, res) => {
    res.json(await mfa.enrollStart(requireAuth(req).userId));
  });

  router.post('/enroll/confirm', allowEnroll, async (req, res) => {
    const { code } = parse(totpSchema, req.body);
    const { userId, sessionId } = requireAuth(req);
    const result = await mfa.enrollConfirm(userId, sessionId, code, meta(req));
    if (result.session) {
      setSessionCookies(res, {
        accessToken: result.session.accessToken,
        refreshToken: result.session.refreshToken,
        csrfToken: randomToken(),
        sessionMaxAgeMs: result.session.sessionMaxAgeMs,
      });
    }
    res.json({ recoveryCodes: result.recoveryCodes });
  });

  // Public: authenticated only by the short-lived cv_mfa cookie.
  router.post('/verify-login', async (req, res) => {
    const input = parse(mfaVerifyLoginSchema, req.body);
    const token: unknown = req.cookies?.[COOKIE.mfa];
    const { me, session } = await mfa.verifyLogin(
      typeof token === 'string' && token !== '' ? token : undefined,
      input,
      meta(req),
    );
    clearMfaPendingCookie(res);
    setSessionCookies(res, {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      csrfToken: randomToken(),
      sessionMaxAgeMs: session.sessionMaxAgeMs,
    });
    res.json({ user: me });
  });

  router.post(
    '/disable',
    authenticate(),
    requirePermissionKey(authService, 'session:revoke_any'),
    async (req, res) => {
      await mfa.disable(requireAuth(req).userId, parse(mfaDisableSchema, req.body), meta(req));
      res.status(204).end();
    },
  );

  return router;
}
