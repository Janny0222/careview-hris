import type { Express } from 'express';
import { generate, generateSecret } from 'otplib';
import request, { type Response } from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createAuthService, hashPassword } from '../src/modules/auth/index.ts';
import { Role, UserRole } from '../src/modules/rbac/rbac.models.ts';
import { User } from '../src/modules/users/users.models.ts';
import { encrypt } from '../src/utils/crypto.ts';
import { createLogger } from '../src/utils/logger.ts';
import { resetDb, testSequelize } from './setup/db.ts';

// pino-http logs res.getHeaders() on "request completed", so without redaction every Set-Cookie
// (cv_at, cv_rt, cv_csrf, cv_mfa) would reach the logs in plaintext.

const PASSWORD = 'Log-Redaction-Pass-9';

afterAll(async () => {
  await testSequelize.close();
});

function captureApp(): { app: Express; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger('trace', { write: (s: string) => void lines.push(s) });
  const app = createApp({ logger, authService: createAuthService() });
  return { app, lines };
}

/** Every cookie value set by the response. */
function cookieValues(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of (res.headers['set-cookie'] as unknown as string[] | undefined) ?? []) {
    const pair = raw.split(';')[0]!;
    const idx = pair.indexOf('=');
    const value = decodeURIComponent(pair.slice(idx + 1));
    if (value !== '') out[pair.slice(0, idx)] = value;
  }
  return out;
}

async function createUser(
  email: string,
  roleCode: 'EMPLOYEE' | 'PAYROLL_OFFICER',
  secret?: string,
) {
  const user = await User.create({
    email,
    passwordHash: await hashPassword(PASSWORD),
    status: 'ACTIVE',
    mfaEnabled: secret !== undefined,
    mfaSecretEnc: secret !== undefined ? encrypt(secret) : null,
  });
  const role = await Role.findOne({ where: { code: roleCode } });
  await UserRole.create({ userId: user.id, roleId: role!.id });
  return user;
}

describe('log redaction', () => {
  it('masks employee gov IDs and pay by path', () => {
    const lines: string[] = [];
    const log = createLogger('info', { write: (s: string) => void lines.push(s) });
    log.info({ employee: { sss: '3412345678', baseRate: '25000.00' } }, 'employee loaded');
    const text = lines.join('');
    expect(text).not.toContain('3412345678');
    expect(text).not.toContain('25000.00');
    expect(text).toContain('[REDACTED]');
  });

  beforeEach(resetDb);

  it('no cookie, token, password or TOTP value reaches the logs', async () => {
    const { app, lines } = captureApp();
    const secrets: string[] = [PASSWORD];

    // Plain login, then refresh with the CSRF header.
    await createUser('emp@example.test', 'EMPLOYEE');
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'emp@example.test', password: PASSWORD });
    expect(login.status).toBe(200);
    const c1 = cookieValues(login);
    expect(Object.keys(c1).sort()).toEqual(['cv_at', 'cv_csrf', 'cv_rt']);
    secrets.push(...Object.values(c1));

    const refresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `cv_rt=${c1.cv_rt}; cv_csrf=${c1.cv_csrf}`)
      .set('X-CSRF-Token', c1.cv_csrf!);
    expect(refresh.status).toBe(200);
    const c2 = cookieValues(refresh);
    expect(c2.cv_rt).toBeDefined();
    secrets.push(...Object.values(c2));

    // MFA login: password step, then TOTP step.
    const secret = generateSecret();
    secrets.push(secret);
    await createUser('po@example.test', 'PAYROLL_OFFICER', secret);
    const step1 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'po@example.test', password: PASSWORD });
    expect(step1.status).toBe(200);
    const mfa = cookieValues(step1).cv_mfa!;
    secrets.push(mfa);
    const code = await generate({ secret, epoch: Math.floor(Date.now() / 1000) });
    const step2 = await request(app)
      .post('/api/v1/auth/mfa/verify-login')
      .set('Cookie', `cv_mfa=${mfa}`)
      .send({ code });
    expect(step2.status).toBe(200);
    secrets.push(...Object.values(cookieValues(step2)));

    const log = lines.join('');
    // Sanity: the completion lines were captured and carry the redacted header.
    const completed = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === 'request completed');
    expect(completed.length).toBeGreaterThanOrEqual(4);
    expect(log).toContain('"set-cookie":"[REDACTED]"');
    expect(log).toContain('"x-csrf-token":"[REDACTED]"');

    // A 6-digit code could match inside a timestamp by chance: look for it as a JSON string.
    expect(log).not.toContain(`"${code}"`);
    for (const value of secrets) {
      expect(value.length).toBeGreaterThanOrEqual(8);
      expect(log).not.toContain(value);
    }
  });
});
