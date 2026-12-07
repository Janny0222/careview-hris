import type { RequestHandler } from 'express';
import type { SessionScope } from '../modules/auth/auth.models.ts';
import { authService, type AuthService } from '../modules/auth/auth.service.ts';
import { COOKIE } from '../modules/auth/cookies.ts';
import { verifyAccessToken, type AccessClaims } from '../modules/auth/tokens.ts';
import { AppError } from '../utils/app-error.ts';

export interface AuthenticateOptions {
  /** Restricted session scopes this route accepts in addition to FULL. */
  allowScopes?: readonly SessionScope[];
}

const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Authentication required');

/** Builds `authenticate` bound to an auth service (tests inject one with a fake clock). */
export function createAuthenticate(service: AuthService) {
  return (opts: AuthenticateOptions = {}): RequestHandler =>
    async (req, _res, next) => {
      const token: unknown = req.cookies?.[COOKIE.access];
      if (typeof token !== 'string' || token === '') throw unauthenticated();
      let claims: AccessClaims;
      try {
        claims = await verifyAccessToken(token);
      } catch {
        throw unauthenticated();
      }
      const session = await service.authenticate(claims.userId, claims.sessionId);
      if (session.scope !== 'FULL' && !opts.allowScopes?.includes(session.scope)) {
        throw new AppError(403, 'MFA_ENROLLMENT_REQUIRED', 'MFA enrollment is required');
      }
      req.auth = { userId: claims.userId, sessionId: claims.sessionId };
      next();
    };
}

/**
 * Reads `cv_at`, verifies it, checks the session (not revoked, not expired, user ACTIVE) and sets
 * `req.auth`. Sessions with a restricted scope are rejected unless the route opts in, e.g.
 * `authenticate({ allowScopes: ['MFA_ENROLL'] })`.
 */
export const authenticate = createAuthenticate(authService);
