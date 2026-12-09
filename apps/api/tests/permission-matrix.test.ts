import { DEFAULT_ROLE_PERMISSIONS, ROLE_CODES, type RoleCode } from '@careview/shared';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, PUBLIC_ROUTES, routeRegistry } from '../src/app.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { joinPath } from '../src/routes/route-binder.ts';
import { actorWith, call, createUser } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

afterAll(async () => {
  await testSequelize.close();
});

interface ListedRoute {
  path: string | RegExp;
  methods: string[] | undefined;
  router: { listRoutes(): ListedRoute[] } | undefined;
}

/** Every (method, full path) Express will dispatch, via router@2's public `listRoutes()`. */
function mountedRoutes(app: Express): string[] {
  const root = (app as unknown as { router: { listRoutes?: () => ListedRoute[] } }).router;
  if (typeof root.listRoutes !== 'function') {
    throw new Error('router.listRoutes() is unavailable; the route audit cannot run');
  }
  const out: string[] = [];
  const walk = (routes: ListedRoute[], base: string) => {
    for (const r of routes) {
      if (typeof r.path !== 'string')
        throw new Error(`Regex route under ${base} cannot be audited`);
      const full = joinPath(base, r.path);
      if (r.router) walk(r.router.listRoutes(), full);
      for (const m of r.methods ?? []) {
        if (m !== 'HEAD' && m !== 'OPTIONS') out.push(`${m} ${full}`);
      }
    }
  };
  walk(root.listRoutes(), '');
  return out;
}

/** Fills route params: `:kind` with a real collection, `:id` / `:docId` with the target uuid. */
function fillParams(path: string, targetId: string): string {
  return path.replace(':kind', 'branches').replace(/:(id|docId)/g, targetId);
}

const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

describe('route registry', () => {
  it('every mounted /api/v1 route is registered or public, and every entry is mounted', () => {
    const mounted = mountedRoutes(createApp());
    const api = mounted.filter((k) => k.split(' ')[1]!.startsWith('/api/v1/'));
    const known = new Set([...routeRegistry.map(key), ...PUBLIC_ROUTES.map(key)]);
    expect(api.filter((k) => !known.has(k))).toEqual([]);
    expect([...known].filter((k) => !api.includes(k))).toEqual([]);
    // Outside /api/v1 only the health probes and the dev-only API docs exist.
    expect(mounted.filter((k) => !k.split(' ')[1]!.startsWith('/api/v1/')).sort()).toEqual([
      'GET /api/docs',
      'GET /api/docs/init.js',
      'GET /api/docs/openapi.json',
      'GET /healthz',
      'GET /readyz',
    ]);
  });

  it('the public allow-list is exactly the four pre-session routes', () => {
    expect(PUBLIC_ROUTES.map(key).sort()).toEqual([
      'POST /api/v1/auth/activate',
      'POST /api/v1/auth/login',
      'POST /api/v1/auth/mfa/verify-login',
      'POST /api/v1/auth/refresh',
    ]);
  });

  it('createApp refuses to start with a route outside the registry', async () => {
    const { createRouteBinder } = await import('../src/routes/route-binder.ts');
    const express = (await import('express')).default;
    const binder = createRouteBinder(express(), () => (_req, _res, next) => next());
    expect(() => binder.mount('/api/v1/rogue', (r) => r.get('/', (_q, s) => s.end()))).toThrow(
      /neither in routeRegistry nor in PUBLIC_ROUTES/,
    );
  });
});

describe('permission matrix', () => {
  let app: Express;
  let targetId: string;

  beforeAll(async () => {
    await resetDb();
    rbacService.clearCache();
    app = createApp();
    targetId = (await createUser(['EMPLOYEE'])).id;
  });

  const cases = routeRegistry.flatMap((route) =>
    ROLE_CODES.map((role) => ({
      method: route.method,
      path: route.path,
      permission: route.permission,
      role,
      holds: route.permission === null || DEFAULT_ROLE_PERMISSIONS[role].includes(route.permission),
    })),
  );

  it.each(cases)(
    '$method $path as $role (needs $permission)',
    async ({ method, path, permission, role, holds }) => {
      // A fresh session per call: logout and session revokes end the caller's session.
      const actor = await actorWith([role as RoleCode]);
      const res = await call(app, actor, method, fillParams(path, targetId), {});
      if (holds) {
        expect(res.status, JSON.stringify(res.body)).not.toBe(403);
        expect(res.status).toBeLessThan(500);
      } else {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
        expect(res.body.error.details).toEqual({ required: [permission] });
      }
    },
  );
});
