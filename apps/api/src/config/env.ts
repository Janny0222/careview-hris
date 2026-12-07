import { z } from 'zod';

/**
 * Express `trust proxy` value: unset/'false' -> false (default), 'true' -> true, digits -> hop
 * count (e.g. '1' behind one nginx), anything else -> passed through (IP/subnet list).
 */
function parseTrustProxy(v: string | undefined): boolean | number | string {
  const t = v?.trim();
  if (t === undefined || t === '' || t === 'false') return false;
  if (t === 'true') return true;
  if (/^\d+$/.test(t)) return Number(t);
  return t;
}

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().min(1),
    DATABASE_URL_MIGRATOR: z.string().min(1),
    DATABASE_URL_TEST: z.string().min(1),
    DATABASE_URL_TEST_MIGRATOR: z.string().min(1),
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
    TRUST_PROXY: z.string().optional().transform(parseTrustProxy),
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.DEMO_PASSWORD !== undefined), {
    message: 'DEMO_PASSWORD must not be set when NODE_ENV=production',
    path: ['DEMO_PASSWORD'],
  });

export type Env = Readonly<z.infer<typeof schema>>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  return Object.freeze(schema.parse(source));
}

export const env: Env = parseEnv(process.env);
