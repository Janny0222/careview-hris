import type { RequestHandler } from 'express';
import type { RouteTable } from '../../routes/route-binder.ts';
import { authController } from './auth.controller.ts';
import type { AuthService } from './auth.service.ts';

/**
 * Mounted at /api/v1/auth. Authentication, scopes and permissions come from routeRegistry; CSRF
 * is applied app-wide under /api/v1 by createApp.
 */
export function authRoutes(
  r: RouteTable,
  service: AuthService,
  loginRateLimiter: RequestHandler,
): void {
  const c = authController(service);
  r.post('/login', loginRateLimiter, c.login);
  r.post('/refresh', c.refresh);
  // Self-authenticated in the registry: must work with an expired access token (cv_rt fallback).
  r.post('/logout', c.logout);
  r.get('/me', c.me);
  r.post('/sessions/revoke-all', c.revokeAll);
}
