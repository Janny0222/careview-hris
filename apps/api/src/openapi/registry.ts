import { OpenAPIRegistry, extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z, type ZodType } from 'zod';
import { PUBLIC_ROUTES, routeRegistry, type RouteRef, type RouteSpec } from '../routes/registry.ts';
import { genericObject } from '../routes/route-docs.ts';

extendZodWithOpenApi(z);

/** The OpenAPI registry. Named apart from `routeRegistry`, which it is derived from. */
export const openApiRegistry = new OpenAPIRegistry();

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const errorEnvelope = openApiRegistry.register(
  'ErrorEnvelope',
  z.object({
    error: z.object({
      code: z.string().meta({ example: 'VALIDATION_FAILED' }),
      message: z.string(),
      details: z.unknown().optional(),
      correlationId: z.string().meta({ description: 'Equals the X-Request-Id response header.' }),
    }),
  }),
);

openApiRegistry.registerComponent('securitySchemes', 'cookieAuth', {
  type: 'apiKey',
  in: 'cookie',
  name: 'cv_at',
  description: 'Access JWT set by POST /auth/login (HttpOnly, 10 minutes).',
});
openApiRegistry.registerComponent('securitySchemes', 'csrfToken', {
  type: 'apiKey',
  in: 'header',
  name: 'X-CSRF-Token',
  description:
    'Must equal the cv_csrf cookie on every mutating request to a protected route (double-submit).',
});

/** `/api/v1/users/:id` -> `/api/v1/users/{id}` */
export function toOpenApiPath(expressPath: string): string {
  return expressPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function pathParamsOf(expressPath: string): ZodType | undefined {
  const names = [...expressPath.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1] as string);
  if (names.length === 0) return undefined;
  return z.object(Object.fromEntries(names.map((n) => [n, z.string()])));
}

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: errorEnvelope } },
});

function permissionLabel(route: RouteRef | RouteSpec): string | undefined {
  if (!('permission' in route)) return undefined; // public
  return route.docs.permissionNote ?? route.permission ?? 'authenticated';
}

function registerRoute(route: RouteRef | RouteSpec, isPublic: boolean): void {
  const { docs } = route;
  const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  const status = docs.status ?? 200;
  const params = docs.params ?? pathParamsOf(route.path);
  const hasInput = docs.body !== undefined || docs.query !== undefined;
  const permission = isPublic ? undefined : permissionLabel(route);

  const responses: Record<string, unknown> = {
    [status]:
      status === 204
        ? { description: 'No content' }
        : {
            description: 'Success',
            content: { 'application/json': { schema: docs.response ?? genericObject } },
          },
  };
  if (hasInput) responses['400'] = errorResponse('Validation failed');
  if (isPublic) {
    responses['401'] = errorResponse('Invalid credentials or token');
    responses['429'] = errorResponse('Rate limited');
  } else {
    responses['401'] = errorResponse('Not authenticated');
    responses['403'] = errorResponse('Forbidden (permission or CSRF)');
  }

  const security = isPublic
    ? []
    : MUTATING.has(route.method)
      ? [{ cookieAuth: [], csrfToken: [] }]
      : [{ cookieAuth: [] }];

  openApiRegistry.registerPath({
    method,
    path: toOpenApiPath(route.path),
    summary: docs.summary,
    ...(docs.description ? { description: docs.description } : {}),
    tags: [route.path.split('/')[3] ?? 'api'],
    security,
    ...(permission ? { 'x-permission': permission } : {}),
    request: {
      ...(params ? { params: params as z.ZodObject } : {}),
      ...(docs.query ? { query: docs.query as z.ZodObject } : {}),
      ...(docs.body
        ? { body: { required: true, content: { 'application/json': { schema: docs.body } } } }
        : {}),
    },
    responses: responses as never,
  });
}

for (const r of PUBLIC_ROUTES) registerRoute(r, true);
for (const r of routeRegistry) registerRoute(r, false);
