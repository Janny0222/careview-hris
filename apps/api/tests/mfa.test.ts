import type { RoleCode } from '@careview/shared';
import type { Express } from 'express';
import { generate, generateSecret } from 'otplib';
import request, { type Response } from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createAuthService, hashPassword } from '../src/modules/auth/index.ts';
import { authenticate } from '../src/middleware/authenticate.ts';
import { RecoveryCode } from '../src/modules/auth/auth.models.ts';
import { Role, UserRole } from '../src/modules/rbac/rbac.models.ts';
import { User } from '../src/modules/users/users.models.ts';
import { encrypt } from '../src/utils/crypto.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const PASSWORD = 'Correct-Horse-9';
const MIN = 60 * 1000;
const RECOVERY_FORMAT = /^[A-Z2-7]{4}-[A-Z2-7]{4}$/;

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
  return createApp({
    authService: createAuthService({ now: c.now }),
    extraRoutes: (router) => {
      // A stand-in business route: FULL sessions only.
      router.get('/api/v1/_business', authenticate(), (_req, res) => {
        res.json({ ok: true });
      });
    },
  });
}

async function createUser(
  email: string,
  opts: { roles?: RoleCode[]; secret?: string } = {},
): Promise<User> {
  const user = await User.create({
    email,
    passwordHash: await hashPassword(PASSWORD),
    status: 'ACTIVE',
    mfaEnabled: opts.secret !== undefined,
    mfaSecretEnc: opts.secret !== undefined ? encrypt(opts.secret) : null,
  });
  for (const code of opts.roles ?? []) {
    const role = await Role.findOne({ where: { code } });
    await UserRole.create({ userId: user.id, roleId: role!.id });
  }
  return user;
}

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

interface Auth {
  at: string;
  rt: string;
  csrf: string;
}

function authOf(res: Response): Auth {
  const c = cookies(res);
  return { at: c.cv_at?.value ?? '', rt: c.cv_rt?.value ?? '', csrf: c.cv_csrf?.value ?? '' };
}

const jar = (a: Auth) => `cv_at=${a.at}; cv_rt=${a.rt}; cv_csrf=${a.csrf}`;

function post(app: Express, path: string, a: Auth, body: object = {}) {
  return request(app)
    .post(`/api/v1/auth/mfa/${path}`)
    .set('Cookie', jar(a))
    .set('X-CSRF-Token', a.csrf)
    .send(body);
}

function loginReq(app: Express, email: string) {
  return request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
}

function verifyLogin(app: Express, mfaCookie: string, body: object) {
  // No CSRF header or cookie: the route is exempt.
  return request(app)
    .post('/api/v1/auth/mfa/verify-login')
    .set('Cookie', `cv_mfa=${mfaCookie}`)
    .send(body);
}

const totp = (secret: string, epochMs = Date.now()) =>
  generate({ secret, epoch: Math.floor(epochMs / 1000) });

/** Password step then TOTP step; returns the full-session cookies. */
async function loginFull(app: Express, email: string, secret: string): Promise<Auth> {
  const step1 = await loginReq(app, email);
  const res = await verifyLogin(app, cookies(step1).cv_mfa!.value, {
    code: await totp(secret),
  });
  expect(res.status).toBe(200);
  return authOf(res);
}

/** Logs in a privileged user without MFA and enrolls; returns secret, recovery codes, auth. */
async function enroll(app: Express, email: string) {
  const login = await loginReq(app, email);
  expect(login.body).toEqual({ mfaEnrollmentRequired: true });
  const scoped = authOf(login);
  const start = await post(app, 'enroll/start', scoped);
  expect(start.status).toBe(200);
  const secret = (start.body as { secretBase32: string }).secretBase32;
  const confirm = await post(app, 'enroll/confirm', scoped, { code: await totp(secret) });
  expect(confirm.status).toBe(200);
  return {
    secret,
    scoped,
    full: authOf(confirm),
    recoveryCodes: (confirm.body as { recoveryCodes: string[] }).recoveryCodes,
    confirm,
  };
}

async function auditRows(action?: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    `SELECT * FROM audit.audit_logs ${action ? 'WHERE action = :action' : ''} ORDER BY id`,
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

async function dbUser(id: string): Promise<Record<string, unknown>> {
  const [rows] = await testSequelize.query('SELECT * FROM users WHERE id = :id', {
    replacements: { id },
  });
  return (rows as Record<string, unknown>[])[0]!;
}

describe('mfa', () => {
  beforeEach(resetDb);

  describe('enrollment', () => {
    it('a privileged login without mfa is scoped: business routes 403, enroll routes allowed', async () => {
      const app = makeApp();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const login = await loginReq(app, 'po@example.test');
      expect(login.body).toEqual({ mfaEnrollmentRequired: true });
      const a = authOf(login);

      const business = await request(app).get('/api/v1/_business').set('Cookie', jar(a));
      expect(business.status).toBe(403);
      expect(business.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');

      const start = await post(app, 'enroll/start', a);
      expect(start.status).toBe(200);
    });

    it('start returns the otpauth url and secret, and stores the secret encrypted, not enabled', async () => {
      const app = makeApp();
      const user = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const a = authOf(await loginReq(app, 'po@example.test'));
      const res = await post(app, 'enroll/start', a);
      expect(res.status).toBe(200);
      const { otpauthUrl, secretBase32 } = res.body as { otpauthUrl: string; secretBase32: string };
      expect(secretBase32).toMatch(/^[A-Z2-7]{16,}$/);
      const url = new URL(otpauthUrl);
      expect(url.protocol).toBe('otpauth:');
      expect(url.host).toBe('totp');
      expect(decodeURIComponent(url.pathname)).toContain('po@example.test');
      expect(url.searchParams.get('issuer')).toBe('Careview HRIS');
      expect(url.searchParams.get('secret')).toBe(secretBase32);
      // 30 s is the default step, so the URI may omit it.
      expect(url.searchParams.get('period') ?? '30').toBe('30');

      const row = await dbUser(user.id);
      expect(row.mfa_enabled).toBe(false);
      const enc = row.mfa_secret_enc as Buffer;
      expect(enc).toBeInstanceOf(Buffer);
      expect(enc.toString('latin1')).not.toContain(secretBase32);
    });

    it('start again before confirm replaces the pending secret', async () => {
      const app = makeApp();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const a = authOf(await loginReq(app, 'po@example.test'));
      const s1 = (await post(app, 'enroll/start', a)).body.secretBase32 as string;
      const s2 = (await post(app, 'enroll/start', a)).body.secretBase32 as string;
      expect(s2).not.toBe(s1);
      const old = await post(app, 'enroll/confirm', a, { code: await totp(s1) });
      expect(old.status).toBe(401);
      const ok = await post(app, 'enroll/confirm', a, { code: await totp(s2) });
      expect(ok.status).toBe(200);
    });

    it('confirm with a wrong code is 401 MFA_INVALID and does not count toward lockout', async () => {
      const app = makeApp();
      const user = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const a = authOf(await loginReq(app, 'po@example.test'));
      const secret = (await post(app, 'enroll/start', a)).body.secretBase32 as string;
      const good = await totp(secret);
      const bad = good === '000000' ? '111111' : '000000';
      for (let i = 0; i < 7; i++) {
        const res = await post(app, 'enroll/confirm', a, { code: bad });
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('MFA_INVALID');
      }
      const row = await dbUser(user.id);
      expect(row.failed_attempts).toBe(0);
      expect(row.locked_until).toBeNull();
      expect(row.mfa_enabled).toBe(false);
      expect((await post(app, 'enroll/confirm', a, { code: good })).status).toBe(200);
    });

    it('confirm without a started enrollment is 409, and a malformed code is 400', async () => {
      const app = makeApp();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const a = authOf(await loginReq(app, 'po@example.test'));
      expect((await post(app, 'enroll/confirm', a, { code: '123456' })).status).toBe(409);
      const bad = await post(app, 'enroll/confirm', a, { code: 'abc' });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('confirm enables mfa, returns 10 recovery codes once, swaps the scoped session for a full one', async () => {
      const app = makeApp();
      const user = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const { secret, scoped, full, recoveryCodes, confirm } = await enroll(app, 'po@example.test');

      expect(recoveryCodes).toHaveLength(10);
      expect(new Set(recoveryCodes).size).toBe(10);
      for (const code of recoveryCodes) expect(code).toMatch(RECOVERY_FORMAT);
      expect(Object.keys(confirm.body as object)).toEqual(['recoveryCodes']);

      const row = await dbUser(user.id);
      expect(row.mfa_enabled).toBe(true);
      const stored = await RecoveryCode.findAll({ where: { userId: user.id } });
      expect(stored).toHaveLength(10);
      for (const r of stored) {
        expect(r.codeHash).toMatch(/^\$argon2id\$/);
        expect(recoveryCodes).not.toContain(r.codeHash);
        expect(r.usedAt).toBeNull();
      }

      // The enrollment-scoped session is revoked; the new session is full.
      const old = await request(app).get('/api/v1/auth/me').set('Cookie', jar(scoped));
      expect(old.status).toBe(401);
      const business = await request(app).get('/api/v1/_business').set('Cookie', jar(full));
      expect(business.status).toBe(200);
      expect(full.at).not.toBe('');
      expect(full.rt).not.toBe(scoped.rt);

      const me = await request(app).get('/api/v1/auth/me').set('Cookie', jar(full));
      expect(me.body.mfaEnabled).toBe(true);
      expect(me.body.mustEnrollMfa).toBe(false);
      expect(secret).toBeTruthy();

      const audit = await auditRows('auth.mfa_enrolled');
      expect(audit).toHaveLength(1);
      expect(audit[0]!.actor_user_id).toBe(user.id);
    });

    it('start when mfa is already enabled is 409 CONFLICT', async () => {
      const app = makeApp();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const { full } = await enroll(app, 'po@example.test');
      const res = await post(app, 'enroll/start', full);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONFLICT');
    });

    it('an employee may enroll from a full session; the session is kept, no new cookies', async () => {
      const app = makeApp();
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const login = await loginReq(app, 'emp@example.test');
      const a = authOf(login);
      const secret = (await post(app, 'enroll/start', a)).body.secretBase32 as string;
      const confirm = await post(app, 'enroll/confirm', a, { code: await totp(secret) });
      expect(confirm.status).toBe(200);
      expect(confirm.body.recoveryCodes).toHaveLength(10);
      expect(cookies(confirm).cv_at).toBeUndefined();
      const me = await request(app).get('/api/v1/auth/me').set('Cookie', jar(a));
      expect(me.status).toBe(200);
      expect((await dbUser(user.id)).mfa_enabled).toBe(true);
    });

    it('re-enrolling replaces any old recovery codes', async () => {
      const app = makeApp();
      const user = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      await RecoveryCode.create({ userId: user.id, codeHash: 'old-hash' });
      const a = authOf(await loginReq(app, 'emp@example.test'));
      const secret = (await post(app, 'enroll/start', a)).body.secretBase32 as string;
      await post(app, 'enroll/confirm', a, { code: await totp(secret) });
      const stored = await RecoveryCode.findAll({ where: { userId: user.id } });
      expect(stored).toHaveLength(10);
      expect(stored.some((r) => r.codeHash === 'old-hash')).toBe(false);
    });

    it('enroll routes need a session and csrf', async () => {
      const app = makeApp();
      const noCsrf = await request(app).post('/api/v1/auth/mfa/enroll/start');
      expect(noCsrf.status).toBe(403);
      expect(noCsrf.body.error.code).toBe('CSRF_INVALID');
      const noAuth = await request(app)
        .post('/api/v1/auth/mfa/enroll/start')
        .set('Cookie', 'cv_csrf=x')
        .set('X-CSRF-Token', 'x');
      expect(noAuth.status).toBe(401);
    });
  });

  describe('verify-login', () => {
    it('privileged login with mfa returns mfaRequired; a valid code completes it with full cookies', async () => {
      const app = makeApp();
      const user = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const { secret } = await enroll(app, 'po@example.test');

      const step1 = await loginReq(app, 'po@example.test');
      expect(step1.body).toEqual({ mfaRequired: true });
      expect(cookies(step1).cv_at).toBeUndefined();

      const res = await verifyLogin(app, cookies(step1).cv_mfa!.value, {
        code: await totp(secret),
      });
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({
        id: user.id,
        email: 'po@example.test',
        roles: ['PAYROLL_OFFICER'],
        mfaEnabled: true,
        mustEnrollMfa: false,
      });
      const c = cookies(res);
      for (const name of ['cv_at', 'cv_rt', 'cv_csrf']) expect(c[name]?.value).toBeTruthy();
      expect(c.cv_at!.raw).toMatch(/HttpOnly/);
      expect(c.cv_mfa?.value).toBe('');
      expect(c.cv_mfa?.raw).toMatch(/Expires=Thu, 01 Jan 1970/);

      const business = await request(app)
        .get('/api/v1/_business')
        .set('Cookie', jar(authOf(res)));
      expect(business.status).toBe(200);

      const logins = await auditRows('auth.login');
      expect(logins.length).toBeGreaterThanOrEqual(2);
      expect(logins.at(-1)!.actor_user_id).toBe(user.id);
    });

    it('missing, garbage, or access-token cv_mfa is 401 UNAUTHENTICATED', async () => {
      const app = makeApp();
      const none = await request(app)
        .post('/api/v1/auth/mfa/verify-login')
        .send({ code: '123456' });
      expect(none.status).toBe(401);
      expect(none.body.error.code).toBe('UNAUTHENTICATED');
      const junk = await verifyLogin(app, 'not-a-jwt', { code: '123456' });
      expect(junk.status).toBe(401);
      expect(junk.body.error.code).toBe('UNAUTHENTICATED');
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const a = authOf(await loginReq(app, 'po@example.test'));
      const wrongKind = await verifyLogin(app, a.at, { code: '123456' });
      expect(wrongKind.status).toBe(401);
    });

    it('a wrong code is 401 MFA_INVALID with no session; a bad body is 400', async () => {
      const app = makeApp();
      const secret = generateSecret();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'], secret });
      const step1 = await loginReq(app, 'po@example.test');
      const mfa = cookies(step1).cv_mfa!.value;
      const good = await totp(secret);
      const res = await verifyLogin(app, mfa, { code: good === '000000' ? '111111' : '000000' });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('MFA_INVALID');
      expect(cookies(res).cv_at).toBeUndefined();
      expect((await verifyLogin(app, mfa, { code: 'abcdef' })).status).toBe(400);
      expect((await verifyLogin(app, mfa, {})).status).toBe(400);
    });

    it('accepts the current step and one step either side, not two', async () => {
      const c = clock();
      const app = makeApp(c);
      const secret = generateSecret();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'], secret });
      const mfa = async () => cookies(await loginReq(app, 'po@example.test')).cv_mfa!.value;
      const at = c.now().getTime();
      expect(
        (await verifyLogin(app, await mfa(), { code: await totp(secret, at - 30_000) })).status,
      ).toBe(200);
      expect(
        (await verifyLogin(app, await mfa(), { code: await totp(secret, at + 30_000) })).status,
      ).toBe(200);
      expect(
        (await verifyLogin(app, await mfa(), { code: await totp(secret, at - 60_000) })).status,
      ).toBe(401);
      expect(
        (await verifyLogin(app, await mfa(), { code: await totp(secret, at + 60_000) })).status,
      ).toBe(401);
    });

    it('five wrong codes lock the account; a correct code then gets 423 and no session', async () => {
      const c = clock();
      const app = makeApp(c);
      const secret = generateSecret();
      const user = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'], secret });
      const mfa = cookies(await loginReq(app, 'po@example.test')).cv_mfa!.value;
      const good = await totp(secret, c.now().getTime());
      const bad = good === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) {
        const res = await verifyLogin(app, mfa, { code: bad });
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('MFA_INVALID');
      }
      const locked = await verifyLogin(app, mfa, { code: good });
      expect(locked.status).toBe(423);
      expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
      expect(cookies(locked).cv_at).toBeUndefined();
      const [sessions] = await testSequelize.query('SELECT 1 FROM sessions WHERE user_id = :id', {
        replacements: { id: user.id },
      });
      expect(sessions).toHaveLength(0);
      expect((await dbUser(user.id)).locked_until).not.toBeNull();
      // The password step is refused too while locked.
      expect((await loginReq(app, 'po@example.test')).status).toBe(423);

      c.advance(16 * MIN);
      const again = cookies(await loginReq(app, 'po@example.test')).cv_mfa!.value;
      expect(
        (await verifyLogin(app, again, { code: await totp(secret, c.now().getTime()) })).status,
      ).toBe(200);
    });

    it('wrong codes accumulate across password re-logins until the lock lands', async () => {
      const app = makeApp();
      const secret = generateSecret();
      const user = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'], secret });
      const bad = (await totp(secret)) === '000000' ? '111111' : '000000';
      const step1 = async () => {
        const res = await loginReq(app, 'po@example.test');
        expect(res.body).toEqual({ mfaRequired: true });
        return cookies(res).cv_mfa!.value;
      };
      const first = await step1();
      for (let i = 0; i < 4; i++) {
        expect((await verifyLogin(app, first, { code: bad })).status).toBe(401);
      }
      expect((await dbUser(user.id)).failed_attempts).toBe(4);
      // Logging in with the password again must not reset the counter.
      const second = await step1();
      expect((await dbUser(user.id)).failed_attempts).toBe(4);
      expect((await verifyLogin(app, second, { code: bad })).status).toBe(401);
      expect((await dbUser(user.id)).locked_until).not.toBeNull();
      const locked = await verifyLogin(app, second, { code: await totp(secret) });
      expect(locked.status).toBe(423);
      expect((await loginReq(app, 'po@example.test')).status).toBe(423);
    });

    it('parallel wrong codes are bounded by the same reservation', async () => {
      const app = makeApp();
      const secret = generateSecret();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'], secret });
      const mfa = cookies(await loginReq(app, 'po@example.test')).cv_mfa!.value;
      const good = await totp(secret);
      const bad = good === '000000' ? '111111' : '000000';
      const results = await Promise.all(
        Array.from({ length: 8 }, () => verifyLogin(app, mfa, { code: bad })),
      );
      expect(results.filter((r) => r.status === 401)).toHaveLength(5);
      expect(results.filter((r) => r.status === 423)).toHaveLength(3);
    });

    it('a recovery code works once, then fails; input is normalised', async () => {
      const app = makeApp();
      const user = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const { recoveryCodes } = await enroll(app, 'po@example.test');
      const code = recoveryCodes[0]!;
      const mfa = async () => cookies(await loginReq(app, 'po@example.test')).cv_mfa!.value;

      const ok = await verifyLogin(app, await mfa(), { recoveryCode: code });
      expect(ok.status).toBe(200);
      expect(cookies(ok).cv_at?.value).toBeTruthy();
      const used = await RecoveryCode.findAll({ where: { userId: user.id } });
      expect(used.filter((r) => r.usedAt !== null)).toHaveLength(1);

      const again = await verifyLogin(app, await mfa(), { recoveryCode: code });
      expect(again.status).toBe(401);
      expect(again.body.error.code).toBe('MFA_INVALID');

      // Lowercase, spaces and a missing dash are all accepted.
      const messy = recoveryCodes[1]!.toLowerCase().replace('-', ' ');
      expect((await verifyLogin(app, await mfa(), { recoveryCode: ` ${messy} ` })).status).toBe(
        200,
      );
      const noDash = recoveryCodes[2]!.replace('-', '');
      expect((await verifyLogin(app, await mfa(), { recoveryCode: noDash })).status).toBe(200);
    });

    it('a recovery code used in parallel logs in at most once', async () => {
      const app = makeApp();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const { recoveryCodes } = await enroll(app, 'po@example.test');
      const mfa = cookies(await loginReq(app, 'po@example.test')).cv_mfa!.value;
      const results = await Promise.all(
        Array.from({ length: 3 }, () => verifyLogin(app, mfa, { recoveryCode: recoveryCodes[0] })),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });

    it('an employee-only user logs in without being asked for mfa', async () => {
      const app = makeApp();
      await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const res = await loginReq(app, 'emp@example.test');
      expect(res.status).toBe(200);
      expect(res.body.user.mfaEnabled).toBe(false);
      expect(res.body.mfaRequired).toBeUndefined();
      expect(res.body.mfaEnrollmentRequired).toBeUndefined();
    });
  });

  describe('disable', () => {
    async function admin(app: Express) {
      const secret = generateSecret();
      const user = await createUser('admin@example.test', { roles: ['SUPER_ADMIN'], secret });
      return { user, secret, auth: await loginFull(app, 'admin@example.test', secret) };
    }

    it('resets another user: clears mfa, deletes recovery codes, revokes sessions, audits with reason', async () => {
      const app = makeApp();
      const a = await admin(app);
      const target = await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const { full } = await enroll(app, 'po@example.test');

      const res = await post(app, 'disable', a.auth, {
        userId: target.id,
        reason: 'lost phone',
      });
      expect(res.status).toBe(204);

      const row = await dbUser(target.id);
      expect(row.mfa_enabled).toBe(false);
      expect(row.mfa_secret_enc).toBeNull();
      expect(await RecoveryCode.count({ where: { userId: target.id } })).toBe(0);
      const old = await request(app).get('/api/v1/auth/me').set('Cookie', jar(full));
      expect(old.status).toBe(401);

      const audit = await auditRows('auth.mfa_disabled');
      expect(audit).toHaveLength(1);
      expect(audit[0]!.reason).toBe('lost phone');
      expect(audit[0]!.actor_user_id).toBe(a.user.id);
      expect(audit[0]!.resource_id).toBe(target.id);

      // The reset user has to enroll again.
      expect((await loginReq(app, 'po@example.test')).body).toEqual({
        mfaEnrollmentRequired: true,
      });
    });

    it('refuses a privileged user disabling their own mfa with 422 MFA_REQUIRED_FOR_ROLE', async () => {
      const app = makeApp();
      const a = await admin(app);
      const res = await post(app, 'disable', a.auth, { userId: a.user.id, reason: 'x' });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('MFA_REQUIRED_FOR_ROLE');
      expect((await dbUser(a.user.id)).mfa_enabled).toBe(true);
    });

    it('requires session:revoke_any', async () => {
      const app = makeApp();
      const secret = generateSecret();
      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'], secret });
      const auth = await loginFull(app, 'po@example.test', secret);
      const other = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const res = await post(app, 'disable', auth, { userId: other.id, reason: 'x' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('rejects a scoped session, an empty reason and an unknown user', async () => {
      const app = makeApp();
      const a = await admin(app);
      const other = await createUser('emp@example.test', { roles: ['EMPLOYEE'] });
      const empty = await post(app, 'disable', a.auth, { userId: other.id, reason: '  ' });
      expect(empty.status).toBe(400);
      const missing = await post(app, 'disable', a.auth, {
        userId: '019e0000-0000-7000-8000-000000000000',
        reason: 'x',
      });
      expect(missing.status).toBe(404);

      await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
      const scoped = authOf(await loginReq(app, 'po@example.test'));
      const res = await post(app, 'disable', scoped, { userId: other.id, reason: 'x' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');
    });
  });

  it('never writes the secret or recovery codes to the audit log', async () => {
    const app = makeApp();
    await createUser('po@example.test', { roles: ['PAYROLL_OFFICER'] });
    const { secret, recoveryCodes } = await enroll(app, 'po@example.test');
    const mfa = cookies(await loginReq(app, 'po@example.test')).cv_mfa!.value;
    await verifyLogin(app, mfa, { recoveryCode: recoveryCodes[0] });
    const dump = JSON.stringify(await auditRows());
    expect(dump).not.toContain(secret);
    for (const code of recoveryCodes) expect(dump).not.toContain(code);
  });
});
