import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { BootstrapAdminError, bootstrapAdmin } from '../src/modules/users/bootstrap-admin.ts';
import { resetDb, testSequelize } from './setup/db.ts';

// The core of `src/cli/create-admin.ts`, run on the migrator connection like the CLI.

afterAll(async () => {
  await testSequelize.close();
});

async function rows(sql: string, replacements: Record<string, unknown> = {}) {
  const [r] = await testSequelize.query(sql, { replacements });
  return r as Record<string, unknown>[];
}

describe('create-admin bootstrap', () => {
  beforeEach(resetDb);

  it('creates an unactivated SUPER_ADMIN whose one-time link activates it', async () => {
    const result = await bootstrapAdmin(testSequelize, {
      email: '  First.Admin@Example.TEST ',
      baseUrl: 'https://hris.example.com/',
    });
    expect(result.email).toBe('first.admin@example.test');
    const link = new URL(result.activationLink);
    expect(link.origin + link.pathname).toBe('https://hris.example.com/activate');
    expect(link.search).toBe('');
    const token = new URLSearchParams(link.hash.slice(1)).get('token')!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const [user] = await rows(
      `SELECT u.status, u.activated_at, u.created_by, array_agg(r.code) AS roles
       FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
       WHERE u.id = :id GROUP BY u.id`,
      { id: result.userId },
    );
    expect(user).toMatchObject({
      status: 'ACTIVE',
      activated_at: null,
      created_by: null,
      roles: ['SUPER_ADMIN'],
    });
    const tokens = await rows('SELECT token_hash FROM user_activation_tokens WHERE user_id = :id', {
      id: result.userId,
    });
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.token_hash).not.toBe(token);

    const audit = await rows("SELECT * FROM audit.audit_logs WHERE action = 'user.created'");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_user_id: null,
      resource_id: result.userId,
      reason: 'bootstrap',
      after: { email: 'first.admin@example.test', roles: ['SUPER_ADMIN'], employeeId: null },
    });
    expect(JSON.stringify(audit)).not.toContain(token);
    expect(await auditService.verifyChain()).toMatchObject({ ok: true });

    const app = createApp();
    const act = await request(app)
      .post('/api/v1/auth/activate')
      .send({ token, password: 'bootstrap-password-1' });
    expect(act.status).toBe(204);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'first.admin@example.test', password: 'bootstrap-password-1' });
    expect(login.status).toBe(200);
    // A Super Admin must enroll MFA first.
    expect(login.body).toEqual({ mfaEnrollmentRequired: true });
  });

  it('refuses an existing email (any case) and creates nothing', async () => {
    await bootstrapAdmin(testSequelize, { email: 'hr@example.test', baseUrl: 'http://x.test' });
    await expect(
      bootstrapAdmin(testSequelize, { email: 'HR@example.test', baseUrl: 'http://x.test' }),
    ).rejects.toThrow(BootstrapAdminError);
    expect(await rows('SELECT id FROM users')).toHaveLength(1);
    expect(await rows('SELECT id FROM user_activation_tokens')).toHaveLength(1);
    expect(await rows('SELECT id FROM audit.audit_logs')).toHaveLength(1);
  });

  it('rejects an invalid email', async () => {
    await expect(
      bootstrapAdmin(testSequelize, { email: 'not-an-email', baseUrl: 'http://x.test' }),
    ).rejects.toThrow(BootstrapAdminError);
  });
});
