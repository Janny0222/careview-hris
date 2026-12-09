import type { CookieOptions, Response } from 'express';
import { env } from '../../config/env.ts';
import { ACCESS_TOKEN_TTL_SECONDS, MFA_PENDING_TTL_SECONDS } from './tokens.ts';

export const COOKIE = {
  access: 'cv_at',
  refresh: 'cv_rt',
  csrf: 'cv_csrf',
  mfa: 'cv_mfa',
} as const;

const secure = env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test';

const OPTIONS: Record<keyof typeof COOKIE, CookieOptions> = {
  access: { httpOnly: true, secure, sameSite: 'strict', path: '/api' },
  refresh: { httpOnly: true, secure, sameSite: 'strict', path: '/api/v1/auth' },
  // Readable by JS so the client can echo it in X-CSRF-Token.
  csrf: { httpOnly: false, secure, sameSite: 'strict', path: '/' },
  mfa: { httpOnly: true, secure, sameSite: 'strict', path: '/api/v1/auth' },
};

export interface SessionCookies {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  /** Remaining absolute session lifetime; cv_rt and cv_csrf live exactly as long. */
  sessionMaxAgeMs: number;
}

export function setSessionCookies(res: Response, c: SessionCookies): void {
  res.cookie(COOKIE.access, c.accessToken, {
    ...OPTIONS.access,
    maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  res.cookie(COOKIE.refresh, c.refreshToken, { ...OPTIONS.refresh, maxAge: c.sessionMaxAgeMs });
  res.cookie(COOKIE.csrf, c.csrfToken, { ...OPTIONS.csrf, maxAge: c.sessionMaxAgeMs });
}

export function setMfaPendingCookie(res: Response, token: string): void {
  res.cookie(COOKIE.mfa, token, { ...OPTIONS.mfa, maxAge: MFA_PENDING_TTL_SECONDS * 1000 });
}

export function clearMfaPendingCookie(res: Response): void {
  res.clearCookie(COOKIE.mfa, OPTIONS.mfa);
}

export function clearAuthCookies(res: Response): void {
  for (const key of Object.keys(COOKIE) as (keyof typeof COOKIE)[]) {
    res.clearCookie(COOKIE[key], OPTIONS[key]);
  }
}
