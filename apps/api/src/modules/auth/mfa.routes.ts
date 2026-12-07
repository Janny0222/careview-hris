import { mfaDisableSchema, mfaVerifyLoginSchema, totpSchema } from '@careview/validation';
import type { Request } from 'express';
import type { ZodType } from 'zod';
import { getAuditContext } from '../../middleware/audit-context.ts';
import type { RouteTable } from '../../routes/route-binder.ts';
import { AppError } from '../../utils/app-error.ts';
import type { RequestMeta } from './auth.service.ts';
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
 * Mounted at /api/v1/auth/mfa. Guards come from routeRegistry: enroll accepts MFA_ENROLL-scoped
 * and full sessions, disable requires session:revoke_any. CSRF is applied app-wide (verify-login
 * is exempt).
 */
export function mfaRoutes(router: RouteTable, mfa: MfaService): void {
  router.post('/enroll/start', async (req, res) => {
    res.json(await mfa.enrollStart(requireAuth(req).userId));
  });

  router.post('/enroll/confirm', async (req, res) => {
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

  router.post('/disable', async (req, res) => {
    await mfa.disable(requireAuth(req).userId, parse(mfaDisableSchema, req.body), meta(req));
    res.status(204).end();
  });
}
