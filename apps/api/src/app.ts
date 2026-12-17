import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type RequestHandler } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Sequelize } from 'sequelize';
import { env as defaultEnv, type Env } from './config/env.ts';
import { sequelize as defaultSequelize } from './db/sequelize.ts';
import { csrf } from './middleware/csrf.ts';
import { errorHandler } from './middleware/error-handler.ts';
import { noStore } from './middleware/no-store.ts';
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
import { createAuthenticate } from './middleware/authenticate.ts';
import { auditRoutes } from './modules/audit/index.ts';
import { companyRoutes, settingsRoutes, settingsService } from './modules/settings/index.ts';
import { organizationRoutes, organizationService } from './modules/organization/index.ts';
import { periodsRoutes, periodsService } from './modules/payroll-periods/index.ts';
import {
  employeeScheduleRoutes,
  ownScheduleRoutes,
  scheduleAssignmentsRoutes,
  scheduleOverridesRoutes,
  schedulesRoutes,
  schedulesService,
} from './modules/schedules/index.ts';
import {
  holidaysRoutes,
  holidaysService,
  ownHolidaysRoutes,
  payRulesRoutes,
  payRulesService,
  policiesRoutes,
  policiesService,
} from './modules/holidays/index.ts';
import {
  attendanceRoutes,
  attendanceService,
  createCorrectionsService,
  discrepanciesService,
  ownAttendanceRoutes,
  periodApprovalService,
  resolutionsService,
} from './modules/attendance/index.ts';
import {
  createDtrImportsService,
  dtrImportsRoutes,
  unmatchedLogsRoutes,
} from './modules/attendance-imports/index.ts';
import { employeesRoutes, employeesService, selfRoutes } from './modules/employees/index.ts';
import { createDocumentsService, documentsRoutes } from './modules/documents/index.ts';
import {
  createImportsService,
  importsRoutes,
  mappingProfilesRoutes,
} from './modules/employee-imports/index.ts';
import { storage as defaultStorage, type StorageDriver } from './integrations/storage/index.ts';
import { jobsRoutes } from './modules/jobs/jobs.routes.ts';
import { rbacService } from './modules/rbac/index.ts';
import {
  activationRoutes,
  createUsersService,
  rolesRoutes,
  usersRoutes,
  type UsersService,
} from './modules/users/index.ts';
import { docsRoutes } from './openapi/docs-routes.ts';
import { createRouteBinder } from './routes/route-binder.ts';
import { healthRoutes } from './modules/health/health.routes.ts';
import { logger as defaultLogger } from './utils/logger.ts';

export { PUBLIC_ROUTES, routeRegistry, type RouteSpec } from './routes/registry.ts';

export interface AppDeps {
  /** Validated environment; tests inject one (e.g. NODE_ENV=production) instead of mutating process.env. */
  env?: Env;
  logger?: Logger;
  /** Database used by /readyz; defaults to the app instance. */
  sequelize?: Sequelize;
  /** Auth service; tests inject one with a controllable clock. */
  authService?: AuthService;
  /** MFA service; defaults to one sharing the auth service's clock. */
  mfaService?: MfaService;
  /** User admin service; defaults to one sharing the auth service's clock. */
  usersService?: UsersService;
  /**
   * Rate limiter for POST /api/v1/auth/login. Defaults to a fresh in-memory limiter per app, so
   * each createApp() call (and each test) has its own counters.
   */
  loginRateLimiter?: RequestHandler;
  /** File store for employee documents; tests inject a temp-dir driver. */
  storage?: StorageDriver;
  /** Mounts extra routes before 404 handling (used by tests). */
  extraRoutes?: (router: express.Router) => void;
}

export function createApp(deps: AppDeps = {}): express.Express {
  const env = deps.env ?? defaultEnv;
  const logger = deps.logger ?? defaultLogger;
  const app = express();
  app.disable('x-powered-by');
  // Behind nginx (TRUST_PROXY=1) so req.ip, the login rate limiter and audit actor_ip see the client.
  if (env.TRUST_PROXY !== false) app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  // Before the body parser, so its error responses are covered too.
  app.use('/api/v1', noStore);
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(requestId);
  app.use(auditContext);
  app.use(pinoHttp({ logger, genReqId: (req) => req.id }));
  app.use(healthRoutes(deps.sequelize ?? defaultSequelize));
  // API docs: never in production.
  if (env.NODE_ENV !== 'production') app.use(docsRoutes());
  app.use('/api/v1', csrf);
  const authService = deps.authService ?? defaultAuthService;
  const mfaService = deps.mfaService ?? createMfaService({ auth: authService });
  const usersService = deps.usersService ?? createUsersService({ now: authService.now });
  const loginRateLimiter = deps.loginRateLimiter ?? createLoginRateLimiter();
  // Every /api/v1 route is mounted through the binder: guards come from routeRegistry.
  const routes = createRouteBinder(app, createAuthenticate(authService));
  routes.mount('/api/v1/auth', (r) => authRoutes(r, authService, loginRateLimiter));
  routes.mount('/api/v1/auth', (r) => activationRoutes(r, usersService, rbacService));
  routes.mount('/api/v1/auth/mfa', (r) => mfaRoutes(r, mfaService));
  routes.mount('/api/v1/users', (r) => usersRoutes(r, usersService, rbacService));
  routes.mount('/api/v1/roles', (r) => rolesRoutes(r, usersService, rbacService));
  routes.mount('/api/v1/company', (r) => companyRoutes(r, settingsService));
  routes.mount('/api/v1/settings', (r) => settingsRoutes(r, settingsService));
  routes.mount('/api/v1/org', (r) => organizationRoutes(r, organizationService));
  routes.mount('/api/v1/payroll-periods', (r) =>
    periodsRoutes(r, periodsService, periodApprovalService),
  );
  routes.mount('/api/v1/employees', (r) => employeesRoutes(r, employeesService, rbacService));
  routes.mount('/api/v1/employees', (r) => employeeScheduleRoutes(r, schedulesService));
  routes.mount('/api/v1/schedules', (r) => schedulesRoutes(r, schedulesService));
  routes.mount('/api/v1/schedule-assignments', (r) =>
    scheduleAssignmentsRoutes(r, schedulesService),
  );
  routes.mount('/api/v1/schedule-overrides', (r) => scheduleOverridesRoutes(r, schedulesService));
  const storage = deps.storage ?? defaultStorage;
  const documentsService = createDocumentsService({ storage });
  routes.mount('/api/v1/employees', (r) => documentsRoutes(r, documentsService));
  routes.mount('/api/v1/me', (r) => selfRoutes(r, employeesService, rbacService, documentsService));
  routes.mount('/api/v1/me', (r) => ownScheduleRoutes(r, schedulesService));
  routes.mount('/api/v1/me', (r) => ownHolidaysRoutes(r, holidaysService));
  const correctionsService = createCorrectionsService({ storage });
  routes.mount('/api/v1/me', (r) => ownAttendanceRoutes(r, attendanceService, correctionsService));
  routes.mount('/api/v1/holidays', (r) => holidaysRoutes(r, holidaysService));
  routes.mount('/api/v1/attendance-policies', (r) => policiesRoutes(r, policiesService));
  routes.mount('/api/v1/holiday-pay-rules', (r) => payRulesRoutes(r, payRulesService));
  routes.mount('/api/v1/attendance', (r) =>
    attendanceRoutes(
      r,
      attendanceService,
      {
        discrepancies: discrepanciesService,
        resolutions: resolutionsService,
      },
      correctionsService,
    ),
  );
  const importsService = createImportsService({ storage });
  routes.mount('/api/v1/employee-imports', (r) => importsRoutes(r, importsService));
  routes.mount('/api/v1/import-mapping-profiles', (r) => mappingProfilesRoutes(r, importsService));
  const dtrImportsService = createDtrImportsService({ storage });
  routes.mount('/api/v1/attendance-imports', (r) => dtrImportsRoutes(r, dtrImportsService));
  routes.mount('/api/v1/attendance/unmatched-logs', (r) =>
    unmatchedLogsRoutes(r, dtrImportsService),
  );
  routes.mount('/api/v1/jobs', (r) => jobsRoutes(r));
  routes.mount('/api/v1/audit-logs', (r) => auditRoutes(r));
  routes.assertComplete();
  if (deps.extraRoutes) {
    const router = express.Router();
    deps.extraRoutes(router);
    app.use(router);
  }
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
