import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { createAuthService } from '../src/modules/auth/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { createUsersService, escapeLike } from '../src/modules/users/index.ts';
import { logger } from '../src/utils/logger.ts';
import { User } from '../src/modules/users/users.models.ts';
import { actorWith, call, createUser, PASSWORD, sessionFor, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

afterAll(async () => {
  await testSequelize.close();
});

beforeEach(async () => {
  await resetDb();
  rbacService.clearCache();
});

const HOUR = 60 * 60 * 1000;

function clock() {
  let t = Date.now();
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

async function activeSuperAdmins(): Promise<number> {
  const [rows] = await testSequelize.query(
    `SELECT count(DISTINCT u.id)::int AS n FROM users u JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id WHERE u.status = 'ACTIVE' AND u.activated_at IS NOT NULL AND r.code = 'SUPER_ADMIN'`,
  );
  return (rows as { n: number }[])[0]!.n;
}

async function auditRows(action: string) {
  const [rows] = await testSequelize.query(
    'SELECT actor_user_id, resource_id, reason, before, after FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as {
    actor_user_id: string | null;
    resource_id: string;
    reason: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }[];
}

const me = (app: Express, a: Actor) => call(app, a, 'GET', '/api/v1/auth/me');

describe('safeguards', () => {
  it('cannot drop below two super admins', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    const b = await createUser(['SUPER_ADMIN']);

    // Exactly 2: disabling or demoting the other one is refused.
    let res = await call(app, a, 'POST', `/api/v1/users/${b.id}/disable`, { reason: 'leaving' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('MIN_SUPER_ADMINS');
    res = await call(app, a, 'PUT', `/api/v1/users/${b.id}/roles`, {
      roles: ['EMPLOYEE'],
      reason: 'demote',
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('MIN_SUPER_ADMINS');
    expect(await activeSuperAdmins()).toBe(2);

    // With 3 it succeeds, and then the remaining 2 are protected again.
    const c = await createUser(['SUPER_ADMIN']);
    res = await call(app, a, 'POST', `/api/v1/users/${b.id}/disable`, { reason: 'leaving' });
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe('DISABLED');
    res = await call(app, a, 'PUT', `/api/v1/users/${c.id}/roles`, {
      roles: ['EMPLOYEE'],
      reason: 'demote',
    });
    expect(res.status).toBe(422);
    expect(await activeSuperAdmins()).toBe(2);
  });

  it('bootstrap: with a single super admin, adding a second is allowed', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    const b = await createUser(['EMPLOYEE']);
    const res = await call(app, a, 'PUT', `/api/v1/users/${b.id}/roles`, {
      roles: ['SUPER_ADMIN'],
      reason: 'second admin',
    });
    expect(res.status).toBe(200);
    expect(await activeSuperAdmins()).toBe(2);
  });

  it('a role change that keeps SUPER_ADMIN is not blocked by the minimum', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    const b = await createUser(['SUPER_ADMIN']);
    const res = await call(app, a, 'PUT', `/api/v1/users/${b.id}/roles`, {
      roles: ['SUPER_ADMIN', 'EMPLOYEE'],
      reason: 'also an employee',
    });
    expect(res.status).toBe(200);
    expect(res.body.roles).toEqual(['EMPLOYEE', 'SUPER_ADMIN']);
  });

  it('concurrent disables of two super admins out of three: at most one succeeds', async () => {
    for (let run = 0; run < 3; run++) {
      await resetDb();
      const app = createApp();
      const a = await actorWith(['SUPER_ADMIN']);
      const b = await createUser(['SUPER_ADMIN']);
      const c = await createUser(['SUPER_ADMIN']);
      const results = await Promise.all(
        [b, c].map((u) =>
          call(app, a, 'POST', `/api/v1/users/${u.id}/disable`, { reason: 'race' }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
      expect(await activeSuperAdmins()).toBe(2);
    }
  });

  it('concurrent disable and demotion of two super admins out of three: at most one succeeds', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    const b = await createUser(['SUPER_ADMIN']);
    const c = await createUser(['SUPER_ADMIN']);
    const results = await Promise.all([
      call(app, a, 'POST', `/api/v1/users/${b.id}/disable`, { reason: 'race' }),
      call(app, a, 'PUT', `/api/v1/users/${c.id}/roles`, { roles: ['EMPLOYEE'], reason: 'race' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(await activeSuperAdmins()).toBe(2);
  });

  it('self role change and self disable are refused with 422 PRIVILEGE_ESCALATION', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    await createUser(['SUPER_ADMIN']);
    await createUser(['SUPER_ADMIN']);
    let res = await call(app, a, 'PUT', `/api/v1/users/${a.id}/roles`, {
      roles: ['EMPLOYEE'],
      reason: 'me',
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRIVILEGE_ESCALATION');
    res = await call(app, a, 'POST', `/api/v1/users/${a.id}/disable`, { reason: 'me' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRIVILEGE_ESCALATION');
  });

  it('an uppercased own id does not dodge the self checks', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    await createUser(['SUPER_ADMIN']);
    await createUser(['SUPER_ADMIN']);
    const upper = a.id.toUpperCase();
    expect(upper).not.toBe(a.id);
    let res = await call(app, a, 'PUT', `/api/v1/users/${upper}/roles`, {
      roles: ['EMPLOYEE'],
      reason: 'me',
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRIVILEGE_ESCALATION');
    res = await call(app, a, 'POST', `/api/v1/users/${upper}/disable`, { reason: 'me' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRIVILEGE_ESCALATION');
    // The service normalises too (defence in depth).
    await expect(rbacService.assignRoles(a.id, upper, ['EMPLOYEE'], 'me')).rejects.toMatchObject({
      code: 'PRIVILEGE_ESCALATION',
    });
  });

  it('an uppercased target id is canonicalised for the audit log and the cache', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    const target = await createUser(['EMPLOYEE']);
    expect((await rbacService.getEffectivePermissions(target.id)).size).toBe(2);
    const res = await call(app, a, 'PUT', `/api/v1/users/${target.id.toUpperCase()}/roles`, {
      roles: ['BOOKKEEPER'],
      reason: 'r',
    });
    expect(res.status).toBe(200);
    expect((await auditRows('user.roles_changed'))[0]!.resource_id).toBe(target.id);
    expect((await rbacService.getEffectivePermissions(target.id)).size).toBe(8);
  });

  it('refused safeguards are logged as warnings (no audit row)', async () => {
    const spy = vi.spyOn(logger, 'warn');
    try {
      const app = createApp();
      const a = await actorWith(['SUPER_ADMIN']);
      const b = await createUser(['SUPER_ADMIN']);
      const res = await call(app, a, 'POST', `/api/v1/users/${b.id}/disable`, { reason: 'x' });
      expect(res.status).toBe(422);
      await call(app, a, 'PUT', `/api/v1/users/${a.id}/roles`, {
        roles: ['EMPLOYEE'],
        reason: 'x',
      });
      const logged = spy.mock.calls.map((c) => c[0]);
      expect(logged).toEqual([
        {
          actorUserId: a.id,
          targetUserId: b.id,
          code: 'MIN_SUPER_ADMINS',
          correlationId: res.body.error.correlationId,
        },
        expect.objectContaining({
          actorUserId: a.id,
          targetUserId: a.id,
          code: 'PRIVILEGE_ESCALATION',
        }),
      ]);
      expect(await auditRows('user.disabled')).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('a created but unactivated super admin does not count toward the minimum', async () => {
    const app = createApp();
    const sa1 = await actorWith(['SUPER_ADMIN']);
    const sa2 = await createUser(['SUPER_ADMIN']);
    const created = await call(app, sa1, 'POST', '/api/v1/users', {
      email: 'sa3@example.test',
      roles: ['SUPER_ADMIN'],
    });
    expect(created.status).toBe(201);
    let res = await call(app, sa1, 'POST', `/api/v1/users/${sa2.id}/disable`, { reason: 'x' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('MIN_SUPER_ADMINS');

    // Once SA3 activates, it counts.
    const act = await request(app)
      .post('/api/v1/auth/activate')
      .send({ token: created.body.activationToken, password: 'a-long-password-1' });
    expect(act.status).toBe(204);
    res = await call(app, sa1, 'POST', `/api/v1/users/${sa2.id}/disable`, { reason: 'x' });
    expect(res.status).toBe(200);
    expect(await activeSuperAdmins()).toBe(2);
  });

  describe('cannot grant what you do not hold', () => {
    // A custom role holding only role:assign, user:create, user:read and the self permissions. Roles survive resetDb,
    // so it is removed again after each test.
    async function withClerk(fn: (clerk: Actor) => Promise<void>): Promise<void> {
      await testSequelize.query(
        `INSERT INTO roles (code, name) VALUES ('TEST_CLERK', 'Test clerk');
         INSERT INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r, permissions p
           WHERE r.code = 'TEST_CLERK' AND p.key IN ('role:assign', 'user:create', 'user:read', 'self:read', 'self:attendance')`,
      );
      try {
        const user = await createUser([]);
        await testSequelize.query(
          `INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'TEST_CLERK'`,
          { replacements: { id: user.id } },
        );
        await fn(await sessionFor(user));
      } finally {
        await testSequelize.query(
          `DELETE FROM user_roles WHERE role_id IN (SELECT id FROM roles WHERE code = 'TEST_CLERK');
           DELETE FROM roles WHERE code = 'TEST_CLERK'`,
        );
      }
    }

    it('role assignment: a role with permissions the actor lacks is refused', async () => {
      await withClerk(async (clerk) => {
        const app = createApp();
        const target = await createUser(['EMPLOYEE']);
        let res = await call(app, clerk, 'PUT', `/api/v1/users/${target.id}/roles`, {
          roles: ['PAYROLL_OFFICER'],
          reason: 'promote',
        });
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('PRIVILEGE_ESCALATION');
        res = await call(app, clerk, 'PUT', `/api/v1/users/${target.id}/roles`, {
          roles: ['SUPER_ADMIN'],
          reason: 'promote',
        });
        expect(res.status).toBe(422);
        // EMPLOYEE carries only self:read and self:attendance, which the clerk holds, so it is a subset.
        res = await call(app, clerk, 'PUT', `/api/v1/users/${target.id}/roles`, {
          roles: ['EMPLOYEE'],
          reason: 'fine',
        });
        expect(res.status).toBe(200);
      });
    });

    it('POST /users: roles with permissions the actor lacks are refused, nothing is created', async () => {
      await withClerk(async (clerk) => {
        const app = createApp();
        const res = await call(app, clerk, 'POST', '/api/v1/users', {
          email: 'new@example.test',
          roles: ['BOOKKEEPER'],
        });
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('PRIVILEGE_ESCALATION');
        expect(await User.count({ where: { email: 'new@example.test' } })).toBe(0);
      });
    });
  });

  it("after a role change the target's old access token gets 401", async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    const target = await actorWith(['PAYROLL_OFFICER']);
    expect((await me(app, target)).status).toBe(200);
    const res = await call(app, a, 'PUT', `/api/v1/users/${target.id}/roles`, {
      roles: ['BOOKKEEPER'],
      reason: 'moved to accounting',
    });
    expect(res.status).toBe(200);
    expect((await me(app, target)).status).toBe(401);

    const [row] = await auditRows('user.roles_changed');
    expect(row!.actor_user_id).toBe(a.id);
    expect(row!.resource_id).toBe(target.id);
    expect(row!.reason).toBe('moved to accounting');
    expect(row!.before).toEqual({ roles: ['PAYROLL_OFFICER'] });
    expect(row!.after!.roles).toEqual(['BOOKKEEPER']);
    expect((row!.after!.revokedSessionIds as string[]).length).toBe(1);
    expect((await User.findByPk(target.id))!.version).toBe(2);
  });

  it('a role change invalidates the cached permissions of the target', async () => {
    const app = createApp();
    const a = await actorWith(['SUPER_ADMIN']);
    const target = await createUser(['EMPLOYEE']);
    expect([...(await rbacService.getEffectivePermissions(target.id))]).toEqual([
      'self:attendance',
      'self:read',
    ]);
    await call(app, a, 'PUT', `/api/v1/users/${target.id}/roles`, {
      roles: ['BOOKKEEPER'],
      reason: 'r',
    });
    expect([...(await rbacService.getEffectivePermissions(target.id))].sort()).toEqual([
      'company:read',
      'employee:read:directory',
      'job:read',
      'org:read',
      'payroll_period:read',
      'self:attendance',
      'self:read',
      'settings:read',
    ]);
  });

  it('permissions are cached: a direct database change is not seen until invalidated', async () => {
    const target = await createUser(['EMPLOYEE']);
    expect((await rbacService.getEffectivePermissions(target.id)).size).toBe(2);
    await testSequelize.query(
      `INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'BOOKKEEPER'`,
      { replacements: { id: target.id } },
    );
    expect((await rbacService.getEffectivePermissions(target.id)).size).toBe(2);
    rbacService.invalidate(target.id);
    expect((await rbacService.getEffectivePermissions(target.id)).size).toBe(8);
  });
});

describe('requirePermission', () => {
  it('403 FORBIDDEN in the error envelope, naming only the required keys', async () => {
    const app = createApp();
    const e = await actorWith(['EMPLOYEE']);
    const res = await call(app, e, 'GET', '/api/v1/users');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({
      code: 'FORBIDDEN',
      details: { required: ['user:read'] },
    });
    expect(typeof res.body.error.correlationId).toBe('string');
  });

  it('401 before 403: no session means UNAUTHENTICATED', async () => {
    const res = await call(createApp(), null, 'GET', '/api/v1/users');
    expect(res.status).toBe(401);
  });

  it('POST /auth/mfa/disable is guarded by session:revoke_any', async () => {
    const app = createApp();
    const po = await actorWith(['PAYROLL_OFFICER']);
    const target = await createUser(['EMPLOYEE']);
    const res = await call(app, po, 'POST', '/api/v1/auth/mfa/disable', {
      userId: target.id,
      reason: 'lost phone',
    });
    expect(res.status).toBe(403);
    expect(res.body.error.details).toEqual({ required: ['session:revoke_any'] });
  });

  it('GET /audit-logs is mounted and needs audit:read', async () => {
    const app = createApp();
    const sa = await actorWith(['SUPER_ADMIN']);
    const res = await call(app, sa, 'GET', '/api/v1/audit-logs?pageSize=5');
    expect(res.status).toBe(200);
    expect(res.body.meta.pageSize).toBe(5);
    const bk = await actorWith(['BOOKKEEPER']);
    expect((await call(app, bk, 'GET', '/api/v1/audit-logs')).status).toBe(403);
  });
});

describe('user administration', () => {
  it('POST /users creates an ACTIVE user who cannot log in until activation', async () => {
    const c = clock();
    const authService = createAuthService({ now: c.now });
    const app = createApp({ authService });
    const sa = await actorWith(['SUPER_ADMIN'], authService);
    const res = await call(app, sa, 'POST', '/api/v1/users', {
      email: '  New.Person@Example.TEST ',
      roles: ['EMPLOYEE'],
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      email: 'new.person@example.test',
      status: 'ACTIVE',
      roles: ['EMPLOYEE'],
      mfaEnabled: false,
      version: 1,
    });
    const token: string = res.body.activationToken;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(res.body)).not.toMatch(/argon2|password/i);

    const row = await User.findByPk(res.body.user.id as string);
    expect(row!.passwordHash).toMatch(/^\$argon2id\$/);
    const activatedAt = async () => {
      const [r] = await testSequelize.query('SELECT activated_at FROM users WHERE id = :id', {
        replacements: { id: row!.id },
      });
      return (r as { activated_at: Date | null }[])[0]!.activated_at;
    };
    expect(await activatedAt()).toBeNull();
    // Only the token hash is stored, with a 72 h expiry.
    const [tokens] = await testSequelize.query(
      'SELECT token_hash, expires_at FROM user_activation_tokens WHERE user_id = :id',
      { replacements: { id: row!.id } },
    );
    const t = (tokens as { token_hash: string; expires_at: Date }[])[0]!;
    expect(t.token_hash).not.toBe(token);
    expect(t.expires_at.getTime() - c.now().getTime()).toBe(72 * HOUR);

    const [created] = await auditRows('user.created');
    expect(created!.after).toEqual({
      email: 'new.person@example.test',
      roles: ['EMPLOYEE'],
      employeeId: null,
    });

    const login = (password: string) =>
      request(app).post('/api/v1/auth/login').send({ email: 'new.person@example.test', password });
    expect((await login('a-new-password-123')).status).toBe(401);

    // Public and CSRF-exempt: no cookies, no header.
    const short = await request(app)
      .post('/api/v1/auth/activate')
      .send({ token, password: 'short' });
    expect(short.status).toBe(400);
    expect(JSON.stringify(short.body)).not.toContain(token);
    const act = await request(app)
      .post('/api/v1/auth/activate')
      .send({ token, password: 'a-new-password-123' });
    expect(act.status).toBe(204);
    expect(act.headers['set-cookie']).toBeUndefined();
    expect((await activatedAt())!.getTime()).toBe(c.now().getTime());
    const [activated] = await auditRows('user.updated');
    expect(activated!.after).toEqual({ activated: true });
    expect((await login('a-new-password-123')).status).toBe(200);

    // Single use.
    const again = await request(app)
      .post('/api/v1/auth/activate')
      .send({ token, password: 'another-password-456' });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_TOKEN');
  });

  it('activation tokens expire after 72 h; an unknown token is INVALID_TOKEN', async () => {
    const c = clock();
    const authService = createAuthService({ now: c.now });
    const app = createApp({ authService });
    const sa = await actorWith(['SUPER_ADMIN'], authService);
    const res = await call(app, sa, 'POST', '/api/v1/users', {
      email: 'late@example.test',
      roles: ['EMPLOYEE'],
    });
    c.advance(72 * HOUR + 1000);
    const act = (token: string) =>
      request(app).post('/api/v1/auth/activate').send({ token, password: 'long-enough-pass' });
    const expired = await act(res.body.activationToken as string);
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe('INVALID_TOKEN');
    expect((await act('not-a-real-token')).body.error.code).toBe('INVALID_TOKEN');
  });

  it('returns the one-time activation link in every environment, token in the fragment', async () => {
    const app = createApp({
      usersService: createUsersService({ publicBaseUrl: 'https://hris.example.com/' }),
    });
    const sa = await actorWith(['SUPER_ADMIN']);
    const res = await call(app, sa, 'POST', '/api/v1/users', {
      email: 'prod@example.test',
      roles: ['EMPLOYEE'],
    });
    expect(res.status).toBe(201);
    const token = res.body.activationToken as string;
    expect(res.body.activationLink).toBe(`https://hris.example.com/activate#token=${token}`);
    // The link works: activating with its fragment token succeeds.
    const fromLink = new URLSearchParams(new URL(res.body.activationLink as string).hash.slice(1));
    const act = await request(app)
      .post('/api/v1/auth/activate')
      .send({ token: fromLink.get('token'), password: 'a-long-password-1' });
    expect(act.status).toBe(204);
  });

  it('POST /users: duplicate email (any case) is 409 CONFLICT; bad bodies are 400', async () => {
    const app = createApp();
    const sa = await actorWith(['SUPER_ADMIN']);
    await createUser(['EMPLOYEE'], 'taken@example.test');
    let res = await call(app, sa, 'POST', '/api/v1/users', {
      email: 'TAKEN@example.test',
      roles: ['EMPLOYEE'],
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    for (const body of [
      { email: 'x@example.test', roles: [] },
      { email: 'x@example.test', roles: ['GOD'] },
      { email: 'not-an-email', roles: ['EMPLOYEE'] },
      { email: 'x@example.test', roles: ['EMPLOYEE'], status: 'DISABLED' },
    ]) {
      res = await call(app, sa, 'POST', '/api/v1/users', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('PATCH /users/:id: optimistic version, editable fields only', async () => {
    const app = createApp();
    const sa = await actorWith(['SUPER_ADMIN']);
    const u = await createUser(['EMPLOYEE'], 'old@example.test');
    // users.employee_id is a foreign key now: an unknown id is a 400, a real employee links.
    let res = await call(app, sa, 'PATCH', `/api/v1/users/${u.id}`, {
      employeeId: '0190a000-0000-7000-8000-000000000001',
      version: 1,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    const [emp] = (
      await testSequelize.query(
        `INSERT INTO employees (employee_no, last_name, first_name, company_id, date_hired)
         VALUES ('RB1', 'Doe', 'Sam', (SELECT id FROM companies LIMIT 1), '2024-01-01') RETURNING id`,
      )
    )[0] as { id: string }[];
    const employeeId = emp!.id;
    res = await call(app, sa, 'PATCH', `/api/v1/users/${u.id}`, {
      email: 'New@Example.test',
      employeeId,
      version: 1,
    });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: 'new@example.test', employeeId, version: 2 });

    // A second editor with the stale form.
    res = await call(app, sa, 'PATCH', `/api/v1/users/${u.id}`, {
      email: 'other@example.test',
      version: 1,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('VERSION_CONFLICT');
    expect((await User.findByPk(u.id))!.email).toBe('new@example.test');

    res = await call(app, sa, 'PATCH', `/api/v1/users/${u.id}`, { status: 'DISABLED', version: 2 });
    expect(res.status).toBe(400);
    res = await call(app, sa, 'PATCH', `/api/v1/users/${u.id}`, { email: 'x@example.test' });
    expect(res.status).toBe(400);
    res = await call(app, sa, 'PATCH', '/api/v1/users/0190a000-0000-7000-8000-00000000dead', {
      email: 'x@example.test',
      version: 1,
    });
    expect(res.status).toBe(404);

    const [audit] = await auditRows('user.updated');
    expect(audit!.before).toEqual({ email: 'old@example.test', employeeId: null });
    expect(audit!.after).toEqual({ email: 'new@example.test', employeeId });
  });

  it('disable revokes all target sessions; enable restores access; both are audited', async () => {
    const app = createApp();
    const sa = await actorWith(['SUPER_ADMIN']);
    const target = await actorWith(['EMPLOYEE']);
    let res = await call(app, sa, 'POST', `/api/v1/users/${target.id}/disable`, { reason: '' });
    expect(res.status).toBe(400);
    res = await call(app, sa, 'POST', `/api/v1/users/${target.id}/disable`, {
      reason: 'left the company',
    });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ status: 'DISABLED', version: 2 });
    expect((await me(app, target)).status).toBe(401);
    const login = () =>
      request(app).post('/api/v1/auth/login').send({ email: target.email, password: PASSWORD });
    expect((await login()).status).toBe(401);
    expect(
      (await call(app, sa, 'POST', `/api/v1/users/${target.id}/disable`, { reason: 'again' }))
        .status,
    ).toBe(409);

    res = await call(app, sa, 'POST', `/api/v1/users/${target.id}/enable`, { reason: 'rehired' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ status: 'ACTIVE', version: 3 });
    expect((await login()).status).toBe(200);

    const [disabled] = await auditRows('user.disabled');
    expect(disabled!.reason).toBe('left the company');
    expect(disabled!.after!.status).toBe('DISABLED');
    const enabled = (await auditRows('user.updated')).at(-1)!;
    expect(enabled.reason).toBe('rehired');
    expect(enabled.after).toEqual({ status: 'ACTIVE' });
  });

  it('POST /users/:id/sessions/revoke ends every session of the target', async () => {
    const app = createApp();
    const sa = await actorWith(['SUPER_ADMIN']);
    const user = await createUser(['EMPLOYEE']);
    const s1 = await sessionFor(user);
    const s2 = await sessionFor(user);
    const res = await call(app, sa, 'POST', `/api/v1/users/${user.id}/sessions/revoke`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revoked: 2 });
    expect((await me(app, s1)).status).toBe(401);
    expect((await me(app, s2)).status).toBe(401);
    expect((await auditRows('session.revoked'))[0]!.after).toMatchObject({
      revokedSessionIds: expect.any(Array),
    });
  });

  it('GET /users: pagination, q with literal wildcards, status filter, no secrets', async () => {
    const app = createApp();
    const sa = await actorWith(['SUPER_ADMIN']);
    await createUser(['EMPLOYEE'], 'a_b@example.test');
    await createUser(['EMPLOYEE'], 'axb@example.test');
    await createUser(['EMPLOYEE'], '100%@example.test');
    const d = await createUser(['EMPLOYEE'], 'gone@example.test');
    await User.update({ status: 'DISABLED' }, { where: { id: d.id } });

    let res = await call(app, sa, 'GET', '/api/v1/users?q=a_b');
    expect(res.body.data.map((u: { email: string }) => u.email)).toEqual(['a_b@example.test']);
    res = await call(app, sa, 'GET', '/api/v1/users?q=0%25');
    expect(res.body.data.map((u: { email: string }) => u.email)).toEqual(['100%@example.test']);
    res = await call(app, sa, 'GET', '/api/v1/users?status=DISABLED');
    expect(res.body.data.map((u: { email: string }) => u.email)).toEqual(['gone@example.test']);
    res = await call(app, sa, 'GET', '/api/v1/users?page=2&pageSize=2');
    expect(res.status).toBe(200);
    expect(res.body.meta).toEqual({ page: 2, pageSize: 2, total: 5 });
    expect(res.body.data).toHaveLength(2);
    expect(Object.keys(res.body.data[0]).sort()).toEqual([
      'email',
      'employeeId',
      'id',
      'lastLoginAt',
      'mfaEnabled',
      'roles',
      'status',
      'version',
    ]);
    expect((await call(app, sa, 'GET', '/api/v1/users?status=GONE')).status).toBe(400);
  });

  it('GET /roles lists the four roles with their permissions', async () => {
    const app = createApp();
    const sa = await actorWith(['SUPER_ADMIN']);
    const res = await call(app, sa, 'GET', '/api/v1/roles');
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { code: string }) => r.code)).toEqual([
      'BOOKKEEPER',
      'EMPLOYEE',
      'PAYROLL_OFFICER',
      'SUPER_ADMIN',
    ]);
    expect(res.body.data[1].permissions).toEqual(['self:attendance', 'self:read']);
    expect(res.body.data[3].permissions).toHaveLength(42);
  });

  it('/auth/me reports permissions from rbacService', async () => {
    const app = createApp();
    const bk = await actorWith(['BOOKKEEPER']);
    const res = await me(app, bk);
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
  });

  it('escapeLike escapes the escape character and both wildcards', () => {
    expect(escapeLike('a!b%c_d')).toBe('a!!b!%c!_d');
  });
});
