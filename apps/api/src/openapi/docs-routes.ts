import { createRequire } from 'node:module';
import express, { Router } from 'express';
import { generateOpenApi } from './generate.ts';

const require = createRequire(import.meta.url);

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Careview HRIS API</title>
    <link rel="stylesheet" href="/api/docs/assets/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="/api/docs/assets/swagger-ui-bundle.js"></script>
    <script src="/api/docs/init.js"></script>
  </body>
</html>
`;

// External script, not inline, so helmet's default CSP (`script-src 'self'`) needs no relaxing.
const INIT = `window.ui = SwaggerUIBundle({ url: '/api/docs/openapi.json', dom_id: '#swagger-ui' });\n`;

/**
 * Swagger UI and the spec. Dev/test only: `createApp` mounts this unless NODE_ENV is production.
 * Lives outside /api/v1, so it needs neither authentication nor CSRF.
 */
export function docsRoutes(): Router {
  const router = Router();
  const spec = generateOpenApi();
  const assets = (
    require('swagger-ui-dist') as { getAbsoluteFSPath(): string }
  ).getAbsoluteFSPath();
  router.get('/api/docs', (_req, res) => {
    res.type('html').send(PAGE);
  });
  router.get('/api/docs/init.js', (_req, res) => {
    res.type('js').send(INIT);
  });
  router.get('/api/docs/openapi.json', (_req, res) => {
    res.json(spec);
  });
  router.use('/api/docs/assets', express.static(assets, { index: false }));
  return router;
}
