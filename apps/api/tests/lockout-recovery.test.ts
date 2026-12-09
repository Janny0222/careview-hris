import type { Express } from 'express';
import { generate, generateSecret } from 'otplib';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { authRepository } from '../src/modules/auth/auth.repository.ts';
import { createAuthService, hashPassword } from '../src/modules/auth/index.ts';
import { createUsersService } from '../src/modules/users/index.ts';
import { User } from '../src/modules/users/users.models.ts';
import { encrypt } from '../src/utils/crypto.ts';
import { createUser as createActor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

// Leaked attempt reservations must never lock an account permanently (failed_attempts = 5 with
// locked_until NULL refuses every login and has no expiry).

const PASSWORD = 'Correct-Horse-9';
const MIN = 60 * 1000;
const meta = { correlationId: 'test' };

afterAll(async () => {
  await testSequelize.close();
});

function clock() {
  let t = Date.now();
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

async function createUser(
  email: string,
  opts: { status?: 'ACTIVE' | 'DISABLED'; secretEnc?: Buffer } = {},
): Promise<User> {
  return User.create({
    email,
    passwordHash: await hashPassword(PASSWORD),
    status: opts.status ?? 'ACTIVE',
    mfaEnabled: opts.secretEnc !== undefined,
    mfaSecretEnc: opts.secretEnc ?? null,
  });
}

const login = (app: Express, email: string) =>
  request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });

describe('lockout recovery', () => {
  beforeEach(resetDb);

  it('a disabled user typing the correct password 5 times is unlocked by enable', async () => {
    const user = await createUser('off@example.test', { status: 'DISABLED' });
    const c = clock();
    const app = createApp({ authService: createAuthService({ now: c.now }) });
    for (let i = 0; i < 5; i += 1) {
      expect((await login(app, 'off@example.test')).status).toBe(401);
    }
    await user.reload();
    expect(user.failedAttempts).toBe(5);
    // The disabled branch settles its reservation: the lock is a normal, expiring one.
    expect(user.lockedUntil).not.toBeNull();
    expect((await login(app, 'off@example.test')).status).toBe(423);

    const admin = await createActor(['SUPER_ADMIN']);
    await createUsersService({ now: c.now }).enable(admin.id, user.id, 'rehired', meta);
    await user.reload();
    expect(user.failedAttempts).toBe(0);
    expect(user.lockedUntil).toBeNull();
    expect((await login(app, 'off@example.test')).status).toBe(200);
  });

  it('enable clears a stuck counter left without a lock (admin unlock)', async () => {
    const user = await createUser('stuck@example.test', { status: 'DISABLED' });
    await testSequelize.query(
      'UPDATE users SET failed_attempts = 5, locked_until = NULL WHERE id = :id',
      { replacements: { id: user.id } },
    );
    const admin = await createActor(['SUPER_ADMIN']);
    await createUsersService().enable(admin.id, user.id, 'unlock', meta);
    expect((await login(createApp(), 'stuck@example.test')).status).toBe(200);
  });

  it('unexpected errors after the reservation still lock, and the lock expires', async () => {
    const user = await createUser('emp@example.test');
    const c = clock();
    const broken = createApp({
      authService: createAuthService({
        now: c.now,
        repo: {
          ...authRepository,
          roleCodes: () => Promise.reject(new Error('boom')),
        },
      }),
    });
    for (let i = 0; i < 5; i += 1) {
      expect((await login(broken, 'emp@example.test')).status).toBe(500);
    }
    await user.reload();
    expect(user.failedAttempts).toBe(5);
    expect(user.lockedUntil).not.toBeNull();

    const app = createApp({ authService: createAuthService({ now: c.now }) });
    expect((await login(app, 'emp@example.test')).status).toBe(423);
    c.advance(16 * MIN);
    expect((await login(app, 'emp@example.test')).status).toBe(200);
  });

  it('a decrypt failure in MFA verify settles the reservation', async () => {
    // Not a valid ciphertext: decrypt throws inside checkTotp.
    const user = await createUser('po@example.test', { secretEnc: Buffer.from('garbage') });
    const c = clock();
    const app = createApp({ authService: createAuthService({ now: c.now }) });
    for (let i = 0; i < 5; i += 1) {
      const step1 = await login(app, 'po@example.test');
      expect(step1.status).toBe(200);
      const mfa = (step1.headers['set-cookie'] as unknown as string[])
        .find((h) => h.startsWith('cv_mfa='))!
        .split(';')[0]!;
      const res = await request(app)
        .post('/api/v1/auth/mfa/verify-login')
        .set('Cookie', mfa)
        .send({ code: '123456' });
      expect(res.status).toBe(500);
    }
    await user.reload();
    expect(user.lockedUntil).not.toBeNull();

    // After the lock expires, a repaired secret logs in normally.
    const secret = generateSecret();
    await User.update({ mfaSecretEnc: encrypt(secret) }, { where: { id: user.id } });
    c.advance(16 * MIN);
    const step1 = await login(app, 'po@example.test');
    expect(step1.status).toBe(200);
    const mfa = (step1.headers['set-cookie'] as unknown as string[])
      .find((h) => h.startsWith('cv_mfa='))!
      .split(';')[0]!;
    const res = await request(app)
      .post('/api/v1/auth/mfa/verify-login')
      .set('Cookie', mfa)
      .send({ code: await generate({ secret, epoch: Math.floor(c.now().getTime() / 1000) }) });
    expect(res.status).toBe(200);
  });

  it('activation clears earlier failed attempts', async () => {
    const admin = await createActor(['SUPER_ADMIN']);
    const users = createUsersService();
    const { user, activationToken } = await users.create(
      admin.id,
      { email: 'new@example.test', roles: ['EMPLOYEE'] },
      meta,
    );
    await testSequelize.query(
      'UPDATE users SET failed_attempts = 5, locked_until = NULL WHERE id = :id',
      { replacements: { id: user.id } },
    );
    await users.activate({ token: activationToken, password: PASSWORD }, meta);
    const row = await User.findByPk(user.id);
    expect(row!.failedAttempts).toBe(0);
    expect(row!.lockedUntil).toBeNull();
    expect((await login(createApp(), 'new@example.test')).status).toBe(200);
  });
});
