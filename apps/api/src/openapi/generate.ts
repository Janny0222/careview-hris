import { readFileSync } from 'node:fs';
import { OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { openApiRegistry } from './registry.ts';

const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

/** Builds the OpenAPI 3.1 document from `routeRegistry` + `PUBLIC_ROUTES` and their zod schemas. */
export function generateOpenApi() {
  const doc = new OpenApiGeneratorV31(openApiRegistry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Careview HRIS API',
      version,
      description:
        'Cookie-authenticated API. Mutating requests to protected routes also need the X-CSRF-Token header.',
    },
    servers: [{ url: '/' }],
  });
  return doc;
}

/** The committed `docs/api/openapi.json` format: pretty-printed with a trailing newline. */
export function renderOpenApi(): string {
  return `${JSON.stringify(generateOpenApi(), null, 2)}\n`;
}
