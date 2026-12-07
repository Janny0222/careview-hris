import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type RequestHandler } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Sequelize } from 'sequelize';
import { env } from './config/env.ts';
import { sequelize as defaultSequelize } from './db/sequelize.ts';
import { csrf } from './middleware/csrf.ts';
import { errorHandler } from './middleware/error-handler.ts';
import { notFound } from './middleware/not-found.ts';
import { auditContext } from './middleware/audit-context.ts';
import { createLoginRateLimiter } from './middleware/rate-limit.ts';
import { requestId } from './middleware/request-id.ts';
import {
  authRoutes,
  authService as defaultAuthService,
  type AuthService,
} from './modules/auth/index.ts';
import { createMfaService, mfaRoutes, type MfaService } from './modules/auth/index.ts';
import { healthRoutes } from './modules/health/health.routes.ts';
import { logger as defaultLogger } from './utils/logger.ts';

export interface AppDeps {
  logger?: Logger;
  /** Database used by /readyz; defaults to the app instance. */
  sequelize?: Sequelize;
  /** Auth service; tests inject one with a controllable clock. */
  authService?: AuthService;
  /** MFA service; defaults to one sharing the auth service's clock. */
  mfaService?: MfaService;
  /**
   * Rate limiter for POST /api/v1/auth/login. Defaults to a fresh in-memory limiter per app, so
   * each createApp() call (and each test) has its own counters.
   */
  loginRateLimiter?: RequestHandler;
  /** Mounts extra routes before 404 handling (used by tests). */
  extraRoutes?: (router: express.Router) => void;
}

export function createApp(deps: AppDeps = {}): express.Express {
  const logger = deps.logger ?? defaultLogger;
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(requestId);
  app.use(auditContext);
  app.use(pinoHttp({ logger, genReqId: (req) => req.id }));
  app.use(healthRoutes(deps.sequelize ?? defaultSequelize));
  app.use('/api/v1', csrf);
  const authService = deps.authService ?? defaultAuthService;
  app.use(
    '/api/v1/auth',
    authRoutes(authService, deps.loginRateLimiter ?? createLoginRateLimiter()),
  );
  app.use(
    '/api/v1/auth/mfa',
    mfaRoutes(authService, deps.mfaService ?? createMfaService({ auth: authService })),
  );
  if (deps.extraRoutes) {
    const router = express.Router();
    deps.extraRoutes(router);
    app.use(router);
  }
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
