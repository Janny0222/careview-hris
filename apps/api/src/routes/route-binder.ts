import { Router, type Express, type RequestHandler } from 'express';
import type { createAuthenticate } from '../middleware/authenticate.ts';
import { requirePermission } from '../modules/rbac/require-permission.ts';
import {
  PUBLIC_ROUTES,
  routeKey,
  routeRegistry,
  type HttpMethod,
  type RouteSpec,
} from './registry.ts';

/** What route modules receive instead of a raw Router: every route goes through the registry. */
export interface RouteTable {
  get(path: string, ...handlers: RequestHandler[]): void;
  post(path: string, ...handlers: RequestHandler[]): void;
  put(path: string, ...handlers: RequestHandler[]): void;
  patch(path: string, ...handlers: RequestHandler[]): void;
  delete(path: string, ...handlers: RequestHandler[]): void;
}

export function joinPath(base: string, path: string): string {
  const full = `${base}${path === '/' ? '' : path}`;
  return full.length > 1 ? full.replace(/\/+$/, '') : full;
}

const registered = new Map(routeRegistry.map((r) => [routeKey(r), r]));
const publicKeys = new Set(PUBLIC_ROUTES.map(routeKey));

/**
 * Mounts route modules on `app`. A route in the registry gets `authenticate` (with its scopes)
 * and `requirePermission` (when it names a permission) in front of its handlers; a public route
 * gets nothing; any other route throws at startup.
 */
export function createRouteBinder(
  app: Express,
  authenticate: ReturnType<typeof createAuthenticate>,
) {
  const mounted = new Set<string>();

  function guards(spec: RouteSpec): RequestHandler[] {
    if (spec.selfAuthenticated) return [];
    const auth = authenticate(spec.scopes ? { allowScopes: spec.scopes } : {});
    return spec.permission ? [auth, requirePermission(spec.permission)] : [auth];
  }

  return {
    /** Builds the routes of one module under `base` and mounts them there. */
    mount(base: string, build: (routes: RouteTable) => void): void {
      const router = Router();
      const add =
        (method: HttpMethod) =>
        (path: string, ...handlers: RequestHandler[]): void => {
          const key = routeKey({ method, path: joinPath(base, path) });
          const spec = registered.get(key);
          if (!spec && !publicKeys.has(key)) {
            throw new Error(`${key} is neither in routeRegistry nor in PUBLIC_ROUTES`);
          }
          if (mounted.has(key)) throw new Error(`${key} is mounted twice`);
          mounted.add(key);
          const m = method.toLowerCase() as Lowercase<HttpMethod>;
          router[m](path, ...(spec ? guards(spec) : []), ...handlers);
        };
      build({
        get: add('GET'),
        post: add('POST'),
        put: add('PUT'),
        patch: add('PATCH'),
        delete: add('DELETE'),
      });
      app.use(base, router);
    },

    /** Throws if a registry or public entry was never mounted (a stale matrix). */
    assertComplete(): void {
      const missing = [...registered.keys(), ...publicKeys].filter((k) => !mounted.has(k));
      if (missing.length > 0) {
        throw new Error(`Registered routes that are not mounted: ${missing.join(', ')}`);
      }
    },
  };
}
