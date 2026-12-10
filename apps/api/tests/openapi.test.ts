import { readFileSync } from 'node:fs';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp, PUBLIC_ROUTES, routeRegistry } from '../src/app.ts';
import { parseEnv } from '../src/config/env.ts';
import { generateOpenApi, renderOpenApi } from '../src/openapi/generate.ts';
import { toOpenApiPath } from '../src/openapi/registry.ts';

type Operation = Record<string, unknown> & { security?: unknown[]; 'x-permission'?: string };
const spec = generateOpenApi();
const op = (path: string, method: string): Operation | undefined =>
  (spec.paths?.[path] as Record<string, Operation> | undefined)?.[method.toLowerCase()];

describe('openapi generation', () => {
  it('is OpenAPI 3.1 titled Careview HRIS API with the package version', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBe('Careview HRIS API');
    expect(spec.info.version).toBe(pkg.version);
  });

  it('contains every route in routeRegistry and PUBLIC_ROUTES, with {param} paths', () => {
    for (const r of [...routeRegistry, ...PUBLIC_ROUTES]) {
      expect(op(toOpenApiPath(r.path), r.method), `${r.method} ${r.path}`).toBeDefined();
    }
    const documented = Object.values(spec.paths ?? {}).flatMap((p) => Object.keys(p));
    expect(documented).toHaveLength(routeRegistry.length + PUBLIC_ROUTES.length);
    expect(Object.keys(spec.paths ?? {}).some((p) => p.includes(':'))).toBe(false);
  });

  it('gives every protected path an x-permission and every public path none', () => {
    for (const r of routeRegistry) {
      const o = op(toOpenApiPath(r.path), r.method);
      expect(o?.['x-permission'], `${r.method} ${r.path}`).toBe(
        r.docs.permissionNote ?? r.permission ?? 'authenticated',
      );
      expect(o?.security?.length).toBeGreaterThan(0);
    }
    for (const r of PUBLIC_ROUTES) {
      const o = op(toOpenApiPath(r.path), r.method);
      expect(o?.['x-permission']).toBeUndefined();
      expect(o?.security).toEqual([]);
    }
    expect(op('/api/v1/jobs/{id}', 'GET')?.['x-permission']).toBe('job:read or creator');
    expect(op('/api/v1/users', 'GET')?.['x-permission']).toBe('user:read');
    expect(op('/api/v1/auth/me', 'GET')?.['x-permission']).toBe('authenticated');
  });

  it('describes the cookie and CSRF security and the error envelope', () => {
    const schemes = spec.components?.securitySchemes as Record<string, unknown>;
    expect(schemes.cookieAuth).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'cv_at' });
    expect(schemes.csrfToken).toMatchObject({ type: 'apiKey', in: 'header', name: 'X-CSRF-Token' });
    expect(op('/api/v1/users', 'POST')?.security).toEqual([{ cookieAuth: [], csrfToken: [] }]);
    expect(JSON.stringify(op('/api/v1/users', 'GET'))).toContain(
      '#/components/schemas/ErrorEnvelope',
    );
  });

  it('derives request bodies and queries from the zod schemas', () => {
    expect(JSON.stringify(op('/api/v1/users', 'POST')?.requestBody)).toContain('roles');
    expect(JSON.stringify(op('/api/v1/audit-logs', 'GET')?.parameters)).toContain('pageSize');
  });

  it('matches the committed docs/api/openapi.json (run `pnpm --filter @careview/api openapi`)', () => {
    const committed = readFileSync(
      new URL('../../../docs/api/openapi.json', import.meta.url),
      'utf8',
    );
    expect(renderOpenApi()).toBe(committed);
  });
});

describe('api docs endpoints', () => {
  it('serves Swagger UI and the spec outside production, under the default CSP', async () => {
    const app = createApp({});
    const page = await request(app).get('/api/docs');
    expect(page.status).toBe(200);
    expect(page.text).toContain('swagger-ui');
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
    const json = await request(app).get('/api/docs/openapi.json');
    expect(json.status).toBe(200);
    expect(json.body.info.title).toBe('Careview HRIS API');
    expect((await request(app).get('/api/docs/init.js')).status).toBe(200);
    expect((await request(app).get('/api/docs/assets/swagger-ui-bundle.js')).status).toBe(200);
  });

  it('returns 404 for the docs routes in production mode', async () => {
    const app = createApp({
      env: parseEnv({
        ...process.env,
        NODE_ENV: 'production',
        PUBLIC_BASE_URL: 'https://hris.example.com',
        FILE_STORAGE_DIR: '/var/lib/careview/files',
      }),
    });
    for (const path of ['/api/docs', '/api/docs/openapi.json', '/api/docs/init.js']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });
});
