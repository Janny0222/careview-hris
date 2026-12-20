import type { RoleCode } from '@careview/shared';
import type { Express } from 'express';
import request, { type Response } from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { SignJWT } from 'jose';
import { authRepository } from '../src/modules/auth/auth.repository.ts';
import { createAuthService, hashPassword } from '../src/modules/auth/index.ts';
import { signMfaPendingToken, verifyAccessToken } from '../src/modules/auth/tokens.ts';
import { Role, UserRole } from '../src/modules/rbac/rbac.models.ts';
import { User } from '../src/modules/users/users.models.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const PASSWORD = 'Correct-Horse-9';
const H = 60 * 60 * 1000;

afterAll(async () => {
  await testSequelize.close();
});

interface Clock {
  now: () => Date;
  advance: (ms: number) => void;
}

function clock(): Clock {
  let t = Date.now();
  return { now: () => new Date(t), advance: (ms) => (t += ms) };
}

function makeApp(c: Clock = clock()): Express {
  return createApp({ authService: createAuthService({ now: c.now }) });
}

async function createUser(
  email: string,
  opts: { roles?: RoleCode[]; status?: 'ACTIVE' | 'DISABLED'; mfaEnabled?: boolean } = {},
): Promise<User> {
  const user = await User.create({
    email,
    passwordHash: await hashPassword(PASSWORD),
    status: opts.status ?? 'ACTIVE',
    mfaEnabled: opts.mfaEnabled ?? false,
  });
  for (const code of opts.roles ?? []) {
    const role = await Role.findOne({ where: { code } });
    await UserRole.create({ userId: user.id, roleId: role!.id });
  }
  return user;
}

/** Parses Set-Cookie headers into name -> { value, raw }. */
function cookies(res: Response): Record<string, { value: string; raw: string }> {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  const out: Record<string, { value: string; raw: string }> = {};
  for (const raw of header ?? []) {
    const [pair] = raw.split(';');
    const idx = pair!.indexOf('=');
    out[pair!.slice(0, idx)] = { value: decodeURIComponent(pair!.slice(idx + 1)), raw };
  }
  return out;
}

function cookieHeader(values: Record<string, string | undefined>): string {
  return Object.entries(values)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

interface LoggedIn {
  res: Response;
  at: string;
  rt: string;
  csrf: string;
}

async function login(app: Express, email: string, password = PASSWORD): Promise<LoggedIn> {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  const c = cookies(res);
  return { res, at: c.cv_at?.value ?? '', rt: c.cv_rt?.value ?? '', csrf: c.cv_csrf?.value ?? '' };
}

function me(app: Express, at: string) {
  return request(app)
    .get('/api/v1/auth/me')
    .set('Cookie', cookieHeader({ cv_at: at }));
}

function refresh(app: Express, rt: string, csrf?: string) {
  return request(app)
    .post('/api/v1/auth/refresh')
    .set('Cookie', cookieHeader({ cv_rt: rt, cv_csrf: csrf }));
}

async function auditRows(action?: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    `SELECT * FROM audit.audit_logs ${action ? 'WHERE action = :action' : ''} ORDER BY id`,
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

async function sessionRows(userId: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM sessions WHERE user_id = :userId ORDER BY created_at',
    { replacements: { userId } },
  );
  return rows as Record<string, unknown>[];
}

describe('auth', () => {
  beforeEach(resetDb);

  describe('login', () => {
    it('login sets cookies with the required flags and returns the MeDto', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const { res } = await login(makeApp(), 'emp@example.test');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        user: {
          id: user.id,
          email: 'emp@example.test',
          roles: ['EMPLOYEE'],
          permissions: ['self:attendance', 'self:read'],
          mfaEnabled: false,
          mustEnrollMfa: false,
        },
      });
      const c = cookies(res);
      for (const name of ['cv_at', 'cv_rt']) {
        expect(c[name]?.raw).toMatch(/HttpOnly/);
        expect(c[name]?.raw).toMatch(/SameSite=Strict/);
        // NODE_ENV=test drops Secure.
        expect(c[name]?.raw).not.toMatch(/Secure/);
      }
      expect(c.cv_at?.raw).toMatch(/Path=\/api(;|$)/);
      expect(c.cv_at?.raw).toMatch(/Max-Age=600/);
      expect(c.cv_rt?.raw).toMatch(/Path=\/api\/v1\/auth(;|$)/);
      expect(c.cv_csrf?.raw).toMatch(/Path=\/(;|$)/);
      expect(c.cv_csrf?.raw).toMatch(/SameSite=Strict/);
      expect(c.cv_csrf?.raw).not.toMatch(/HttpOnly/);
      expect(c.cv_csrf?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(c.cv_rt?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const [audit] = await auditRows('auth.login');
      expect(audit?.actor_user_id).toBe(user.id);
      expect(audit?.correlation_id).toBe(res.headers['x-request-id']);
    });

    it('employee-only sessions last 7 days; privileged sessions 8 hours; rt Max-Age matches', async () => {
      const c = clock();
      const app = makeApp(c);
      const emp = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const none = await createUser('none@example.test');
      const hr = await createUser('hr@example.test', { roles: ['SUPER_ADMIN'], mfaEnabled: false });
      const empLogin = await login(app, 'emp@example.test');
      await login(app, 'none@example.test');
      await login(app, 'hr@example.test');
      const t0 = c.now().getTime();
      const exp = async (id: string) =>
        new Date((await sessionRows(id))[0]!.expires_at as string).getTime();
      expect(await exp(emp.id)).toBe(t0 + 7 * 24 * H);
      expect(await exp(none.id)).toBe(t0 + 7 * 24 * H);
      expect(await exp(hr.id)).toBe(t0 + 8 * H);
      expect(cookies(empLogin.res).cv_rt?.raw).toMatch(/Max-Age=604800/);
    });

    it('wrong password returns 401 INVALID_CREDENTIALS and audits auth.login_failed', async () => {
      const user = await createUser('emp@example.test');
      const { res } = await login(makeApp(), 'emp@example.test', 'nope');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
      const rows = await auditRows('auth.login_failed');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.actor_user_id).toBeNull();
      expect(rows[0]?.resource_id).toBe(user.id);
      expect(JSON.stringify(rows)).not.toContain('nope');
      expect(cookies(res).cv_at).toBeUndefined();
    });

    it('unknown email returns the same 401 body as a wrong password', async () => {
      await createUser('emp@example.test');
      const app = makeApp();
      const wrong = await login(app, 'emp@example.test', 'nope');
      const unknown = await login(app, 'ghost@example.test', 'nope');
      expect(unknown.res.status).toBe(401);
      const strip = (b: { error: Record<string, unknown> }) => ({
        ...b.error,
        correlationId: undefined,
      });
      expect(strip(unknown.res.body)).toEqual(strip(wrong.res.body));
      const rows = await auditRows('auth.login_failed');
      expect(rows).toHaveLength(2);
      expect(rows[1]?.actor_user_id).toBeNull();
      expect(rows[1]?.after).toEqual({ reason: 'unknown_user' });
      expect(JSON.stringify(rows[1])).not.toContain('ghost');
    });

    it('locked account rejects correct password with 423 and creates no session', async () => {
      const user = await createUser('emp@example.test');
      const app = makeApp();
      for (let i = 0; i < 5; i += 1) {
        expect((await login(app, 'emp@example.test', 'wrong')).res.status).toBe(401);
      }
      await user.reload();
      expect(user.lockedUntil).not.toBeNull();
      const { res } = await login(app, 'emp@example.test');
      expect(res.status).toBe(423);
      expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
      expect(await sessionRows(user.id)).toHaveLength(0);
      expect(cookies(res).cv_at).toBeUndefined();
    });

    it('the lock expires after 15 minutes and a correct password resets the counter', async () => {
      const user = await createUser('emp@example.test');
      const c = clock();
      const app = makeApp(c);
      for (let i = 0; i < 5; i += 1) await login(app, 'emp@example.test', 'wrong');
      c.advance(14 * 60 * 1000);
      expect((await login(app, 'emp@example.test')).res.status).toBe(423);
      c.advance(2 * 60 * 1000);
      expect((await login(app, 'emp@example.test')).res.status).toBe(200);
      await user.reload();
      expect(user.failedAttempts).toBe(0);
      expect(user.lockedUntil).toBeNull();
    });

    it('a failure after an expired lock restarts the counter instead of relocking', async () => {
      const user = await createUser('emp@example.test');
      const c = clock();
      const app = makeApp(c);
      for (let i = 0; i < 5; i += 1) await login(app, 'emp@example.test', 'wrong');
      c.advance(16 * 60 * 1000);
      expect((await login(app, 'emp@example.test', 'wrong')).res.status).toBe(401);
      await user.reload();
      expect(user.failedAttempts).toBe(1);
      expect(user.lockedUntil).toBeNull();
      expect((await login(app, 'emp@example.test')).res.status).toBe(200);
    });

    it('a lock that lands while the password is being verified wins: 423 and no session', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = createApp({
        authService: createAuthService({
          repo: {
            ...authRepository,
            // Simulates the 5th failure of a parallel request landing during argon2 verify.
            async reserveAttempt(userId, at) {
              const n = await authRepository.reserveAttempt(userId, at);
              await testSequelize.query(
                "UPDATE users SET locked_until = now() + interval '15 minutes' WHERE id = :id",
                { replacements: { id: userId } },
              );
              return n;
            },
          },
        }),
      });
      const { res } = await login(app, 'emp@example.test');
      expect(res.status).toBe(423);
      expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
      expect(cookies(res).cv_at).toBeUndefined();
      expect(await sessionRows(user.id)).toHaveLength(0);
      await user.reload();
      expect(user.lockedUntil).not.toBeNull();
      expect(await auditRows('auth.login')).toHaveLength(0);
    });

    it('parallel wrong guesses: at most 5 are evaluated and the user ends up locked', async () => {
      const user = await createUser('emp@example.test');
      const app = makeApp();
      const results = await Promise.all(
        Array.from({ length: 8 }, () => login(app, 'emp@example.test', 'wrong')),
      );
      const statuses = results.map((r) => r.res.status);
      expect(statuses.filter((s) => s === 401)).toHaveLength(5);
      expect(statuses.filter((s) => s === 423)).toHaveLength(3);
      const evaluated = (await auditRows('auth.login_failed')).filter(
        (r) => (r.after as { reason: string }).reason === 'bad_password',
      );
      expect(evaluated).toHaveLength(5);
      await user.reload();
      expect(user.lockedUntil).not.toBeNull();
      expect((await login(app, 'emp@example.test')).res.status).toBe(423);
    });

    it('a disabled user with the correct password gets the same 401', async () => {
      await createUser('off@example.test', { status: 'DISABLED' });
      const { res } = await login(makeApp(), 'off@example.test');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('rejects a malformed body with 400', async () => {
      const res = await request(makeApp()).post('/api/v1/auth/login').send({ email: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('MFA branches', () => {
    it('MFA enabled: returns mfaRequired, sets only cv_mfa, creates no session', async () => {
      const user = await createUser('hr@example.test', {
        roles: ['SUPER_ADMIN'],
        mfaEnabled: true,
      });
      const { res } = await login(makeApp(), 'hr@example.test');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ mfaRequired: true });
      const c = cookies(res);
      expect(c.cv_at).toBeUndefined();
      expect(c.cv_rt).toBeUndefined();
      expect(c.cv_mfa?.raw).toMatch(/HttpOnly/);
      expect(c.cv_mfa?.raw).toMatch(/SameSite=Strict/);
      expect(c.cv_mfa?.raw).toMatch(/Max-Age=300/);
      expect(await sessionRows(user.id)).toHaveLength(0);
      // The pending token is not an access token.
      await expect(verifyAccessToken(c.cv_mfa!.value)).rejects.toThrow();
    });

    it('verifyAccessToken rejects an mfa-pending token even when given a sid-like shape', async () => {
      const token = await signMfaPendingToken('0197a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b');
      await expect(verifyAccessToken(token)).rejects.toThrow();
    });

    it('MFA required but not enrolled: MFA_ENROLL session limited to opted-in routes', async () => {
      const user = await createUser('pay@example.test', { roles: ['PAYROLL_OFFICER'] });
      const app = makeApp();
      const { res, at, csrf } = await login(app, 'pay@example.test');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ mfaEnrollmentRequired: true });
      expect((await sessionRows(user.id))[0]?.scope).toBe('MFA_ENROLL');

      const meRes = await me(app, at);
      expect(meRes.status).toBe(200);
      expect(meRes.body.mustEnrollMfa).toBe(true);

      const revokeAll = await request(app)
        .post('/api/v1/auth/sessions/revoke-all')
        .set('Cookie', cookieHeader({ cv_at: at, cv_csrf: csrf }))
        .set('X-CSRF-Token', csrf);
      expect(revokeAll.status).toBe(403);
      expect(revokeAll.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');

      const logout = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader({ cv_at: at, cv_csrf: csrf }))
        .set('X-CSRF-Token', csrf);
      expect(logout.status).toBe(204);
    });
  });

  describe('me', () => {
    it('returns the permission union across roles, loaded from the DB', async () => {
      await createUser('multi@example.test', {
        roles: ['BOOKKEEPER', 'EMPLOYEE'],
        mfaEnabled: false,
      });
      const app = makeApp();
      // BOOKKEEPER without MFA gets an MFA_ENROLL session, which /me accepts.
      const { at } = await login(app, 'multi@example.test');
      const res = await me(app, at);
      expect(res.status).toBe(200);
      expect(res.body.roles).toEqual(['BOOKKEEPER', 'EMPLOYEE']);
      expect(res.body.permissions).toEqual([
        'company:read',
        'employee:read:directory',
        'job:read',
        'org:read',
        'payroll_period:read',
        'self:attendance',
        'self:read',
        'settings:read',
      ]);
      expect(res.body.mustEnrollMfa).toBe(true);
    });

    it('returns 401 UNAUTHENTICATED without a token or with a garbage token', async () => {
      const app = makeApp();
      const none = await request(app).get('/api/v1/auth/me');
      expect(none.status).toBe(401);
      expect(none.body.error.code).toBe('UNAUTHENTICATED');
      expect((await me(app, 'garbage')).status).toBe(401);
    });

    it('treats a session idle for more than 8 hours as expired', async () => {
      await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const c = clock();
      const app = makeApp(c);
      const { at, rt } = await login(app, 'emp@example.test');
      c.advance(8 * H + 1000);
      expect((await me(app, at)).status).toBe(401);
      expect((await refresh(app, rt)).status).toBe(401);
    });
  });

  describe('refresh', () => {
    it('refresh rotates; reuse of the old token after 11 s revokes the family', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const c = clock();
      const app = makeApp(c);
      const first = await login(app, 'emp@example.test');
      const other = await login(app, 'emp@example.test'); // separate family

      c.advance(H);
      const r1 = await refresh(app, first.rt, first.csrf);
      expect(r1.status).toBe(200);
      const rt1 = cookies(r1).cv_rt!.value;
      const at1 = cookies(r1).cv_at!.value;
      expect(rt1).not.toBe(first.rt);
      expect(cookies(r1).cv_rt?.raw).toMatch(/Path=\/api\/v1\/auth/);
      // Rotation does not extend the absolute lifetime: 7 d minus the hour that passed.
      expect(cookies(r1).cv_rt?.raw).toMatch(/Max-Age=601200/);
      expect(cookies(r1).cv_csrf?.value).toBe(first.csrf);

      c.advance(11_000);
      const reuse = await refresh(app, first.rt);
      expect(reuse.status).toBe(401);
      expect(reuse.body.error.code).toBe('UNAUTHENTICATED');

      // Both holders of the family are now out.
      expect((await refresh(app, rt1)).status).toBe(401);
      expect((await me(app, at1)).status).toBe(401);
      expect((await me(app, first.at)).status).toBe(401);

      const rows = await sessionRows(user.id);
      const revoked = rows.filter((r) => r.revoke_reason === 'refresh_reuse');
      expect(revoked).toHaveLength(1);
      // The unrelated session survives.
      expect((await me(app, other.at)).status).toBe(200);
      const audit = await auditRows('auth.refresh_reuse_detected');
      expect(audit).toHaveLength(1);
      expect(audit[0]?.correlation_id).toBe(reuse.headers['x-request-id']);
    });

    it('refresh grace window: the previous token within 10 s returns the current pair', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const c = clock();
      const app = makeApp(c);
      const first = await login(app, 'emp@example.test');
      const r1 = await refresh(app, first.rt);
      const rt1 = cookies(r1).cv_rt!.value;

      c.advance(5_000);
      const r2 = await refresh(app, first.rt);
      expect(r2.status).toBe(200);
      expect(cookies(r2).cv_rt?.value).toBe(rt1);
      expect(cookies(r2).cv_at?.value).toBeTruthy();
      const [session] = await sessionRows(user.id);
      expect(session?.revoked_at).toBeNull();
      expect((await me(app, cookies(r2).cv_at!.value)).status).toBe(200);
      // The current token still rotates normally afterwards.
      expect((await refresh(app, rt1)).status).toBe(200);
      expect(await auditRows('auth.refresh_reuse_detected')).toHaveLength(0);
    });

    it('two tabs refreshing the same token at once both succeed with one pair', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = makeApp();
      const first = await login(app, 'emp@example.test');
      const [a, b] = await Promise.all([refresh(app, first.rt), refresh(app, first.rt)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(cookies(a).cv_rt?.value).toBe(cookies(b).cv_rt?.value);
      expect((await sessionRows(user.id))[0]?.revoked_at).toBeNull();
    });

    it('a grace hit with no cached token returns 401 without revoking', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const c = clock();
      const first = await login(makeApp(c), 'emp@example.test');
      await refresh(makeApp(c), first.rt);
      // A fresh service has an empty grace cache (e.g. another process).
      const res = await refresh(makeApp(c), first.rt);
      expect(res.status).toBe(401);
      expect((await sessionRows(user.id))[0]?.revoked_at).toBeNull();
    });

    it('rejects a missing or unknown refresh token', async () => {
      const app = makeApp();
      expect((await request(app).post('/api/v1/auth/refresh')).status).toBe(401);
      expect((await refresh(app, 'unknown-token')).status).toBe(401);
    });

    it('refuses refresh after the absolute expiry', async () => {
      await createUser('hr@example.test', { roles: ['SUPER_ADMIN'] });
      const c = clock();
      const app = makeApp(c);
      const { rt } = await login(app, 'hr@example.test');
      let current = rt;
      // Keep the session from going idle, but pass the 8 h absolute lifetime.
      for (let i = 0; i < 3; i += 1) {
        c.advance(3 * H);
        const res = await refresh(app, current);
        if (i < 2) {
          expect(res.status).toBe(200);
          current = cookies(res).cv_rt!.value;
        } else {
          expect(res.status).toBe(401);
        }
      }
    });
  });

  describe('csrf', () => {
    it('a POST without the header returns 403 CSRF_INVALID', async () => {
      await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = makeApp();
      const { at, csrf } = await login(app, 'emp@example.test');
      const noHeader = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader({ cv_at: at, cv_csrf: csrf }));
      expect(noHeader.status).toBe(403);
      expect(noHeader.body.error.code).toBe('CSRF_INVALID');

      const mismatch = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader({ cv_at: at, cv_csrf: csrf }))
        .set('X-CSRF-Token', 'x'.repeat(43));
      expect(mismatch.status).toBe(403);

      const noCookie = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader({ cv_at: at }))
        .set('X-CSRF-Token', csrf);
      expect(noCookie.status).toBe(403);
    });

    it('GET requests and the exempt auth routes need no header', async () => {
      await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = makeApp();
      const { at, rt } = await login(app, 'emp@example.test');
      expect((await me(app, at)).status).toBe(200);
      expect((await refresh(app, rt)).status).toBe(200);
      const verify = await request(app).post('/api/v1/auth/mfa/verify-login');
      expect(verify.body.error?.code).not.toBe('CSRF_INVALID');
    });
  });

  describe('logout and sessions', () => {
    it('logout makes /auth/me return 401 and clears all cookies', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = makeApp();
      const { at, csrf } = await login(app, 'emp@example.test');
      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader({ cv_at: at, cv_csrf: csrf }))
        .set('X-CSRF-Token', csrf);
      expect(res.status).toBe(204);
      const c = cookies(res);
      for (const name of ['cv_at', 'cv_rt', 'cv_csrf', 'cv_mfa']) {
        expect(c[name]?.raw).toMatch(/Expires=Thu, 01 Jan 1970/);
      }
      expect(c.cv_rt?.raw).toMatch(/Path=\/api\/v1\/auth/);
      // The old access token is dead server-side, not just in the browser.
      expect((await me(app, at)).status).toBe(401);
      expect((await sessionRows(user.id))[0]?.revoke_reason).toBe('logout');
      expect(await auditRows('auth.logout')).toHaveLength(1);
    });

    it('logout with an expired access token falls back to cv_rt and revokes the session', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = makeApp();
      const { rt, csrf } = await login(app, 'emp@example.test');
      const sessionId = (await sessionRows(user.id))[0]!.id as string;
      const expiredAt = await new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
        .setSubject(user.id)
        .setIssuedAt(Math.floor(Date.now() / 1000) - 1200)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 600)
        .sign(new TextEncoder().encode(process.env.JWT_SECRET));
      await expect(verifyAccessToken(expiredAt)).rejects.toThrow();

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader({ cv_at: expiredAt, cv_rt: rt, cv_csrf: csrf }))
        .set('X-CSRF-Token', csrf);
      expect(res.status).toBe(204);
      expect(cookies(res).cv_rt?.raw).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect((await sessionRows(user.id))[0]?.revoke_reason).toBe('logout');
      expect((await refresh(app, rt)).status).toBe(401);
    });

    it('logout with no usable cookies still clears cookies and returns 204', async () => {
      const app = makeApp();
      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieHeader({ cv_csrf: 'c'.repeat(43), cv_rt: 'unknown' }))
        .set('X-CSRF-Token', 'c'.repeat(43));
      expect(res.status).toBe(204);
      expect(cookies(res).cv_at?.raw).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect(await auditRows('auth.logout')).toHaveLength(0);
    });

    it('revoke-all revokes the other sessions only and audits session.revoked', async () => {
      await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = makeApp();
      const a = await login(app, 'emp@example.test');
      const b = await login(app, 'emp@example.test');
      const res = await request(app)
        .post('/api/v1/auth/sessions/revoke-all')
        .set('Cookie', cookieHeader({ cv_at: a.at, cv_csrf: a.csrf }))
        .set('X-CSRF-Token', a.csrf);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ revoked: 1 });
      expect((await me(app, a.at)).status).toBe(200);
      expect((await me(app, b.at)).status).toBe(401);
      expect(await auditRows('session.revoked')).toHaveLength(1);
    });

    it('disabled user: an existing access token returns 401 on the next request', async () => {
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const app = makeApp();
      const { at } = await login(app, 'emp@example.test');
      expect((await me(app, at)).status).toBe(200);
      await user.update({ status: 'DISABLED' });
      const res = await me(app, at);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });
  });

  describe('rate limit', () => {
    it('the 11th login in a minute from the same IP returns 429 RATE_LIMITED', async () => {
      const app = makeApp();
      for (let i = 0; i < 10; i += 1) {
        expect((await login(app, 'ghost@example.test', 'x')).res.status).toBe(401);
      }
      const { res } = await login(app, 'ghost@example.test', 'x');
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect(res.body.error.correlationId).toBe(res.headers['x-request-id']);
    });

    it('does not limit other auth routes', async () => {
      const app = makeApp();
      for (let i = 0; i < 12; i += 1) {
        expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
      }
    });
  });

  describe('access token', () => {
    it('carries only sub, sid, iat and exp', async () => {
      await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const { at } = await login(makeApp(), 'emp@example.test');
      const payload = JSON.parse(Buffer.from(at.split('.')[1]!, 'base64url').toString()) as object;
      expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'sid', 'sub']);
      const verified = await verifyAccessToken(at);
      expect(verified.sessionId).toBeTruthy();
    });
  });
});
