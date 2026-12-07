import { Router, type RequestHandler } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.ts';
import { authController } from './auth.controller.ts';
import type { AuthService } from './auth.service.ts';

/** Mounted at /api/v1/auth. CSRF is applied app-wide under /api/v1 by createApp. */
export function authRoutes(service: AuthService, loginRateLimiter: RequestHandler): Router {
  const router = Router();
  const c = authController(service);
  const authenticate = createAuthenticate(service);
  const allowEnroll = authenticate({ allowScopes: ['MFA_ENROLL'] });

  router.post('/login', loginRateLimiter, c.login);
  router.post('/refresh', c.refresh);
  // No authenticate: logout must work with an expired access token (falls back to cv_rt).
  router.post('/logout', c.logout);
  router.get('/me', allowEnroll, c.me);
  router.post('/sessions/revoke-all', authenticate(), c.revokeAll);
  return router;
}
