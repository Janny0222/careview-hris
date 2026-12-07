import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import type { AuthService, IssuedSession, RequestMeta } from './auth.service.ts';
import { clearAuthCookies, COOKIE, setMfaPendingCookie, setSessionCookies } from './cookies.ts';
import { randomToken } from './tokens.ts';

const loginBody = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
});

const CSRF_TOKEN = /^[A-Za-z0-9_-]{43}$/;

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function requireAuth(req: Request): { userId: string; sessionId: string } {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth;
}

function sendSessionCookies(res: Response, s: IssuedSession, csrfToken: string): void {
  setSessionCookies(res, {
    accessToken: s.accessToken,
    refreshToken: s.refreshToken,
    csrfToken,
    sessionMaxAgeMs: s.sessionMaxAgeMs,
  });
}

export function authController(service: AuthService) {
  const login: RequestHandler = async (req, res) => {
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) {
      // Paths and messages only, so submitted values are never echoed back.
      const details = parsed.error.issues.map((i) => ({ path: i.path, message: i.message }));
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid login request', details);
    }
    const result = await service.login(parsed.data.email, parsed.data.password, meta(req));
    if (result.kind === 'mfa_required') {
      setMfaPendingCookie(res, result.mfaPendingToken);
      res.json({ mfaRequired: true });
    } else if (result.kind === 'mfa_enrollment_required') {
      sendSessionCookies(res, result.session, randomToken());
      res.json({ mfaEnrollmentRequired: true });
    } else {
      sendSessionCookies(res, result.session, randomToken());
      res.json({ user: result.me });
    }
  };

  const refresh: RequestHandler = async (req, res) => {
    const token: unknown = req.cookies?.[COOKIE.refresh];
    if (typeof token !== 'string' || token === '') {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    const session = await service.refresh(token, meta(req));
    // Keep the existing CSRF token; mint one only if the cookie is gone or malformed.
    const existing: unknown = req.cookies?.[COOKIE.csrf];
    const csrf =
      typeof existing === 'string' && CSRF_TOKEN.test(existing) ? existing : randomToken();
    sendSessionCookies(res, session, csrf);
    res.json({ refreshed: true });
  };

  /** Always clears the cookies and returns 204, even when no session could be identified. */
  const logout: RequestHandler = async (req, res) => {
    const cookie = (name: string): string | undefined => {
      const v: unknown = req.cookies?.[name];
      return typeof v === 'string' && v !== '' ? v : undefined;
    };
    await service.logout(
      { accessToken: cookie(COOKIE.access), refreshToken: cookie(COOKIE.refresh) },
      meta(req),
    );
    clearAuthCookies(res);
    res.status(204).end();
  };

  const me: RequestHandler = async (req, res) => {
    res.json(await service.me(requireAuth(req).userId));
  };

  const revokeAll: RequestHandler = async (req, res) => {
    const { userId, sessionId } = requireAuth(req);
    res.json({ revoked: await service.revokeOtherSessions(userId, sessionId, meta(req)) });
  };

  return { login, refresh, logout, me, revokeAll };
}
