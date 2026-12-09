import { mkdirSync, writeFileSync } from 'node:fs';
import { renderOpenApi } from './generate.ts';

/** `docs/api/openapi.json` at the repo root. */
export const OPENAPI_OUT = new URL('../../../../docs/api/openapi.json', import.meta.url);

mkdirSync(new URL('./', OPENAPI_OUT), { recursive: true });
writeFileSync(OPENAPI_OUT, renderOpenApi());
console.log('wrote docs/api/openapi.json');
