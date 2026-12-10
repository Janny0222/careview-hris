import { describe, expect, it } from 'vitest';
import { parseEnv, requireEnv, requireWorkerEnv } from './env.ts';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://a:b@localhost:5434/careview',
  DATABASE_URL_MIGRATOR: 'postgres://a:b@localhost:5434/careview',
  DATABASE_URL_TEST: 'postgres://a:b@localhost:5434/careview_test',
  DATABASE_URL_TEST_MIGRATOR: 'postgres://a:b@localhost:5434/careview_test',
  JWT_SECRET: 'x'.repeat(32),
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  CORS_ORIGIN: 'http://localhost:5173',
};

describe('parseEnv', () => {
  it('parses a valid source with defaults', () => {
    const env = parseEnv(base);
    expect(env.PORT).toBe(4000);
    expect(env.MFA_ISSUER).toBe('Careview HRIS');
    expect(env.ARGON2_MEMORY_COST).toBe(19456);
    expect(env.ARGON2_TIME_COST).toBe(2);
    expect(env.ARGON2_PARALLELISM).toBe(1);
  });

  it('fails when JWT_SECRET is shorter than 32', () => {
    expect(() => parseEnv({ ...base, JWT_SECRET: 'short' })).toThrow();
  });

  it('fails when DATA_ENCRYPTION_KEY is not 32 bytes of base64', () => {
    expect(() => parseEnv({ ...base, DATA_ENCRYPTION_KEY: 'abcd' })).toThrow();
  });

  it('fails when DEMO_PASSWORD is set in production', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', DEMO_PASSWORD: 'x' })).toThrow();
  });

  it('allows DEMO_PASSWORD outside production', () => {
    expect(parseEnv({ ...base, DEMO_PASSWORD: 'x' }).DEMO_PASSWORD).toBe('x');
  });

  it('parses without the migrator and test URLs outside test mode (api/worker in production)', () => {
    const appOnly = Object.fromEntries(
      Object.entries(base).filter(([k]) => !k.startsWith('DATABASE_URL_')),
    );
    expect(Object.keys(appOnly)).not.toContain('DATABASE_URL_MIGRATOR');
    const env = parseEnv({
      ...appOnly,
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://hris.example.com',
      FILE_STORAGE_DIR: '/var/lib/careview/files',
    });
    expect(env.CLAMAV_HOST).toBeUndefined(); // only the worker needs it
    expect(env.DATABASE_URL_MIGRATOR).toBeUndefined();
    expect(env.DATABASE_URL_TEST).toBeUndefined();
    expect(() => requireEnv(env, 'DATABASE_URL_MIGRATOR')).toThrow(/DATABASE_URL_MIGRATOR/);
  });

  it('PUBLIC_BASE_URL is required in production and defaults to the dev origin elsewhere', () => {
    expect(parseEnv(base).PUBLIC_BASE_URL).toBe('http://localhost:5173');
    expect(
      parseEnv({ ...base, PUBLIC_BASE_URL: 'https://hris.example.com/' }).PUBLIC_BASE_URL,
    ).toBe('https://hris.example.com');
    expect(() => parseEnv({ ...base, PUBLIC_BASE_URL: 'ftp://x.example' })).toThrow();
    expect(() => parseEnv({ ...base, NODE_ENV: 'production' })).toThrow(/PUBLIC_BASE_URL/);
  });

  it('file storage and scanner settings', () => {
    const prod = { ...base, NODE_ENV: 'production', PUBLIC_BASE_URL: 'https://hris.example.com' };
    expect(() => parseEnv(prod)).toThrow(/FILE_STORAGE_DIR/);
    expect(parseEnv(base).FILE_STORAGE_DIR).toBe('./var/files');
    const e = parseEnv(base);
    expect([e.CLAMAV_PORT, e.UPLOAD_MAX_BYTES, e.IMPORT_MAX_ROWS]).toEqual([3310, 10485760, 50000]);
  });

  it('the worker, not the api, requires CLAMAV_HOST in production', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://hris.example.com',
      FILE_STORAGE_DIR: '/var/lib/careview/files',
    };
    expect(() => requireWorkerEnv(parseEnv(prod))).toThrow(/CLAMAV_HOST/);
    expect(() => requireWorkerEnv(parseEnv({ ...prod, CLAMAV_HOST: 'clamav' }))).not.toThrow();
    expect(() => requireWorkerEnv(parseEnv(base))).not.toThrow();
  });

  it('requires DATABASE_URL_TEST when NODE_ENV=test', () => {
    expect(() => parseEnv({ ...base, DATABASE_URL_TEST: undefined })).toThrow(/DATABASE_URL_TEST/);
  });

  it('requireEnv returns a set optional URL', () => {
    expect(requireEnv(parseEnv(base), 'DATABASE_URL_MIGRATOR')).toBe(base.DATABASE_URL_MIGRATOR);
  });
});

describe('production image environment', () => {
  it('migrate (app env example + Dockerfile ENV only) passes env validation', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
    const kv = (text: string, re: RegExp) =>
      Object.fromEntries(
        text
          .split('\n')
          .map((l) => re.exec(l))
          .filter((m): m is RegExpExecArray => m !== null)
          .map((m) => [m[1]!, m[2]!]),
      );
    const example = kv(
      read('../../../../infrastructure/compose/.env.production.app.example'),
      /^([A-Z_]+)=(.*)$/,
    );
    const docker = kv(
      read('../../../../infrastructure/docker/api.Dockerfile'),
      /^ENV ([A-Z_]+)=(.*)$/,
    );
    const env = {
      ...example,
      ...docker,
      DATA_ENCRYPTION_KEY: base.DATA_ENCRYPTION_KEY,
      JWT_SECRET: base.JWT_SECRET,
    };
    expect(() => parseEnv(env)).not.toThrow();
    expect(docker.FILE_STORAGE_DIR).toBe('/var/lib/careview/files');
  });
});
