import type { PermissionKey } from '@careview/shared';
import type { SessionScope } from '../modules/auth/auth.models.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RouteRef {
  method: HttpMethod;
  /** Full path, as Express sees it (e.g. `/api/v1/users/:id`). */
  path: string;
}

export type RouteSpec = RouteRef &
  (
    | {
        /** `null`: any authenticated caller, no permission needed. */
        permission: PermissionKey | null;
        /** Restricted session scopes accepted in addition to FULL. */
        scopes?: readonly SessionScope[];
        selfAuthenticated?: never;
      }
    | {
        permission: null;
        scopes?: never;
        /**
         * The handler identifies the caller's own session itself, so `authenticate` is not run.
         * Only for logout, which must work with an expired access token (cv_rt fallback).
         */
        selfAuthenticated: true;
      }
  );

/** The only `/api/v1` routes reachable without a session. Everything else is in the registry. */
export const PUBLIC_ROUTES: readonly RouteRef[] = [
  { method: 'POST', path: '/api/v1/auth/login' },
  { method: 'POST', path: '/api/v1/auth/refresh' },
  { method: 'POST', path: '/api/v1/auth/activate' },
  { method: 'POST', path: '/api/v1/auth/mfa/verify-login' },
];

/**
 * The permission matrix: single source of truth. `createApp` mounts every protected route
 * through it (authenticate + requirePermission are added from here) and refuses to start if a
 * route is missing from it or an entry is never mounted.
 */
export const routeRegistry: readonly RouteSpec[] = [
  // Auth: the caller's own session.
  { method: 'POST', path: '/api/v1/auth/logout', permission: null, selfAuthenticated: true },
  { method: 'GET', path: '/api/v1/auth/me', permission: null, scopes: ['MFA_ENROLL'] },
  { method: 'POST', path: '/api/v1/auth/sessions/revoke-all', permission: null },
  {
    method: 'POST',
    path: '/api/v1/auth/mfa/enroll/start',
    permission: null,
    scopes: ['MFA_ENROLL'],
  },
  {
    method: 'POST',
    path: '/api/v1/auth/mfa/enroll/confirm',
    permission: null,
    scopes: ['MFA_ENROLL'],
  },
  { method: 'POST', path: '/api/v1/auth/mfa/disable', permission: 'session:revoke_any' },

  // Users and roles.
  { method: 'GET', path: '/api/v1/users', permission: 'user:read' },
  { method: 'POST', path: '/api/v1/users', permission: 'user:create' },
  { method: 'PATCH', path: '/api/v1/users/:id', permission: 'user:update' },
  { method: 'POST', path: '/api/v1/users/:id/disable', permission: 'user:disable' },
  { method: 'POST', path: '/api/v1/users/:id/enable', permission: 'user:disable' },
  { method: 'PUT', path: '/api/v1/users/:id/roles', permission: 'role:assign' },
  { method: 'POST', path: '/api/v1/users/:id/sessions/revoke', permission: 'session:revoke_any' },
  { method: 'GET', path: '/api/v1/roles', permission: 'role:read' },

  // Company profile and system settings.
  { method: 'GET', path: '/api/v1/company', permission: 'company:read' },
  { method: 'PUT', path: '/api/v1/company', permission: 'company:update' },
  { method: 'GET', path: '/api/v1/settings', permission: 'settings:read' },
  { method: 'PUT', path: '/api/v1/settings/:key', permission: 'settings:update' },

  // Background jobs. `permission: null` on purpose: the creator may read their own job even
  // without `job:read`, so the controller enforces "job:read OR creator" (403 FORBIDDEN otherwise).
  { method: 'GET', path: '/api/v1/jobs/:id', permission: null },

  // Audit.
  { method: 'GET', path: '/api/v1/audit-logs', permission: 'audit:read' },
];

export const routeKey = (r: RouteRef): string => `${r.method} ${r.path}`;
