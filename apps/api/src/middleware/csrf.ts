import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { COOKIE } from '../modules/auth/cookies.ts';
import { AppError } from '../utils/app-error.ts';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Paths relative to /api/v1 that run before the client holds a CSRF cookie or session. */
const EXEMPT = new Set([
  '/auth/login',
  '/auth/refresh',
  '/auth/activate',
  '/auth/mfa/verify-login',
]);

function normalize(path: string): string {
  // Express matches routes case-insensitively and ignores a trailing slash; mirror that here.
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return trimmed.toLowerCase();
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Double-submit check for mutating requests (mount it at /api/v1): the X-CSRF-Token header must
 * equal the cv_csrf cookie.
 */
export const csrf: RequestHandler = (req, _res, next) => {
  if (!MUTATING.has(req.method) || EXEMPT.has(normalize(req.path))) {
    next();
    return;
  }
  const header = req.get('x-csrf-token');
  const cookie: unknown = req.cookies?.[COOKIE.csrf];
  if (!header || typeof cookie !== 'string' || cookie === '' || !safeEqual(header, cookie)) {
    throw new AppError(403, 'CSRF_INVALID', 'Missing or invalid CSRF token');
  }
  next();
};
