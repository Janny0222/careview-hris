import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Sequelize } from 'sequelize';
import { env } from './config/env.ts';
import { sequelize as defaultSequelize } from './db/sequelize.ts';
import { errorHandler } from './middleware/error-handler.ts';
import { notFound } from './middleware/not-found.ts';
import { auditContext } from './middleware/audit-context.ts';
import { requestId } from './middleware/request-id.ts';
import { healthRoutes } from './modules/health/health.routes.ts';
import { logger as defaultLogger } from './utils/logger.ts';

export interface AppDeps {
  logger?: Logger;
  /** Database used by /readyz; defaults to the app instance. */
  sequelize?: Sequelize;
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
  if (deps.extraRoutes) {
    const router = express.Router();
    deps.extraRoutes(router);
    app.use(router);
  }
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
