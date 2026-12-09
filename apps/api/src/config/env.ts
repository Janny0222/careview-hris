import { isIP } from 'node:net';
import { z } from 'zod';

const TRUST_PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** One entry of a TRUST_PROXY list: an IP, an IP/prefix CIDR, or an express subnet name. */
function isTrustedProxyEntry(entry: string): boolean {
  if (TRUST_PROXY_NAMES.has(entry)) return true;
  const [addr = '', prefix, ...rest] = entry.split('/');
  const family = isIP(addr);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * Express `trust proxy`: unset/'false' -> false (default; req.ip is the socket peer), digits ->
 * hop count (e.g. '1' behind one nginx), or a comma list of proxy IPs/CIDRs/subnet names.
 * 'true' (trust every hop, so any client can spoof X-Forwarded-For) is rejected.
 */
const trustProxy = z
  .string()
  .optional()
  .transform((v, ctx): false | number | string => {
    const t = v?.trim();
    if (t === undefined || t === '' || t === 'false') return false;
    if (/^\d+$/.test(t)) return Number(t);
    const entries = t.split(',').map((e) => e.trim());
    if (t !== 'true' && entries.every(isTrustedProxyEntry)) return entries.join(', ');
    ctx.addIssue({
      code: 'custom',
      message: "must be 'false', a hop count, or a list of proxy IPs/CIDRs ('true' is not allowed)",
    });
    return z.NEVER;
  });

export const DEV_PUBLIC_BASE_URL = 'http://localhost:5173';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    /** The app role (DML only). The only database URL the api and worker need in production. */
    DATABASE_URL: z.string().min(1),
    /** Owner/DDL role. Only migrate-cli and the demo seeder need it; see requireEnv. */
    DATABASE_URL_MIGRATOR: z.string().min(1).optional(),
    /** Test database URLs: only the test harness (NODE_ENV=test) needs them. */
    DATABASE_URL_TEST: z.string().min(1).optional(),
    DATABASE_URL_TEST_MIGRATOR: z.string().min(1).optional(),
    JWT_SECRET: z.string().min(32),
    DATA_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be base64 of exactly 32 bytes'),
    MFA_ISSUER: z.string().min(1).default('Careview HRIS'),
    CORS_ORIGIN: z.string().min(1),
    DEMO_PASSWORD: z.string().min(1).optional(),
    ARGON2_MEMORY_COST: z.coerce.number().int().positive().default(19456),
    ARGON2_TIME_COST: z.coerce.number().int().positive().default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().positive().default(1),
    TRUST_PROXY: trustProxy,
    /**
     * Public origin of the web app, used to build one-time activation links. Required in
     * production; defaults to the Vite dev origin elsewhere.
     */
    PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
    /** Private file store root. Defaults to ./var/files outside production; required there. */
    FILE_STORAGE_DIR: z.string().min(1).optional(),
    /**
     * clamd host. Optional here so the api boots without it; the worker (the only scanner) must
     * have it in production, which `requireWorkerEnv` checks at its startup.
     */
    CLAMAV_HOST: z.string().min(1).optional(),
    CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
    UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(10_485_760),
    IMPORT_MAX_ROWS: z.coerce.number().int().positive().default(50_000),
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.DEMO_PASSWORD !== undefined), {
    message: 'DEMO_PASSWORD must not be set when NODE_ENV=production',
    path: ['DEMO_PASSWORD'],
  })
  .refine((e) => e.NODE_ENV !== 'test' || e.DATABASE_URL_TEST !== undefined, {
    message: 'DATABASE_URL_TEST is required when NODE_ENV=test',
    path: ['DATABASE_URL_TEST'],
  })
  .refine((e) => e.NODE_ENV !== 'production' || e.PUBLIC_BASE_URL !== undefined, {
    message: 'PUBLIC_BASE_URL is required when NODE_ENV=production',
    path: ['PUBLIC_BASE_URL'],
  })
  .refine((e) => e.NODE_ENV !== 'production' || e.FILE_STORAGE_DIR !== undefined, {
    message: 'FILE_STORAGE_DIR is required when NODE_ENV=production',
    path: ['FILE_STORAGE_DIR'],
  })
  .transform((e) => ({
    ...e,
    FILE_STORAGE_DIR: e.FILE_STORAGE_DIR ?? './var/files',
    PUBLIC_BASE_URL: (e.PUBLIC_BASE_URL ?? DEV_PUBLIC_BASE_URL).replace(/\/+$/, ''),
  }));

export type Env = Readonly<z.infer<typeof schema>>;

type OptionalKey = 'DATABASE_URL_MIGRATOR' | 'DATABASE_URL_TEST' | 'DATABASE_URL_TEST_MIGRATOR';

/** An optional setting that this entrypoint needs: returns it, or fails with a clear message. */
export function requireEnv(e: Env, key: OptionalKey): string {
  const value = e[key];
  if (value === undefined) throw new Error(`${key} is required here but not set`);
  return value;
}

/**
 * The worker is the only process that scans files, so only it needs clamd in production. Throws
 * with a clear message; called from the worker bootstrap, never from the shared schema.
 */
export function requireWorkerEnv(e: Env): void {
  if (e.NODE_ENV === 'production' && e.CLAMAV_HOST === undefined) {
    throw new Error('CLAMAV_HOST is required for the worker when NODE_ENV=production');
  }
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  return Object.freeze(schema.parse(source));
}

export const env: Env = parseEnv(process.env);
