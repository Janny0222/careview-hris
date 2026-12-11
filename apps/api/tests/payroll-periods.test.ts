import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { periodsService } from '../src/modules/payroll-periods/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

let app: Express;
let admin: Actor;

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

const period = (code: string, startDate: string, endDate: string, extra: object = {}) => ({
  code,
  frequency: 'SEMI_MONTHLY',
  startDate,
  endDate,
  ...extra,
});

const createPeriod = (body: object) => call(app, admin, 'POST', '/api/v1/payroll-periods', body);

async function approve(id: string): Promise<void> {
  await testSequelize.query(
    "UPDATE payroll_periods SET attendance_status = 'APPROVED', approved_at = now() WHERE id = :id",
    { replacements: { id } },
  );
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
});

beforeEach(async () => {
  await testSequelize.query('TRUNCATE payroll_periods RESTART IDENTITY CASCADE');
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

afterAll(async () => {
  await testSequelize.close();
});

describe('payroll period routes', () => {
  it('creates a period, audits it, and lists by date filter', async () => {
    const res = await createPeriod(
      period('2026-01-A', '2026-01-01', '2026-01-15', { payDate: '2026-01-20' }),
    );
    expect(res.status).toBe(201);
    expect(res.body.record).toMatchObject({
      code: '2026-01-A',
      frequency: 'SEMI_MONTHLY',
      startDate: '2026-01-01',
      endDate: '2026-01-15',
      payDate: '2026-01-20',
      attendanceStatus: 'OPEN',
      approvedBy: null,
      version: 1,
    });
    await createPeriod(period('2026-01-B', '2026-01-16', '2026-01-31'));

    const audit = await auditRows('payroll_period.created');
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ resource_type: 'payroll_period', actor_user_id: admin.id });

    const all = await call(app, admin, 'GET', '/api/v1/payroll-periods');
    expect(all.body.data.map((p: { code: string }) => p.code)).toEqual(['2026-01-A', '2026-01-B']);
    const second = await call(
      app,
      admin,
      'GET',
      '/api/v1/payroll-periods?from=2026-01-16&to=2026-02-10',
    );
    expect(second.body.data.map((p: { code: string }) => p.code)).toEqual(['2026-01-B']);
    const none = await call(app, admin, 'GET', '/api/v1/payroll-periods?from=2026-03-01');
    expect(none.body.data).toEqual([]);
  });

  it('rejects an overlapping period with 409 PERIOD_OVERLAP, on create and on update', async () => {
    await createPeriod(period('A', '2026-01-01', '2026-01-15'));
    const b = await createPeriod(period('B', '2026-01-16', '2026-01-31'));
    const overlap = await createPeriod(period('C', '2026-01-15', '2026-01-20'));
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe('PERIOD_OVERLAP');
    const stretch = await call(app, admin, 'PATCH', `/api/v1/payroll-periods/${b.body.record.id}`, {
      startDate: '2026-01-10',
      version: 1,
    });
    expect(stretch.status).toBe(409);
    expect(stretch.body.error.code).toBe('PERIOD_OVERLAP');
  });

  it('rejects a duplicate code with 409 CONFLICT and bad ranges with 400', async () => {
    await createPeriod(period('A', '2026-01-01', '2026-01-15'));
    const dup = await createPeriod(period('A', '2026-02-01', '2026-02-15'));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
    const backwards = await createPeriod(period('X', '2026-03-10', '2026-03-01'));
    expect(backwards.status).toBe(400);
    const tooLong = await createPeriod(period('Y', '2026-03-01', '2026-04-01'));
    expect(tooLong.status).toBe(400);
    const maxLen = await createPeriod(period('Z', '2026-03-01', '2026-03-31'));
    expect(maxLen.status).toBe(201);
    const badDate = await createPeriod(period('W', '2026-02-30', '2026-03-01'));
    expect(badDate.status).toBe(400);
  });

  it('updates an OPEN period with a version check and audits before/after', async () => {
    const created = await createPeriod(period('A', '2026-01-01', '2026-01-15'));
    const id = created.body.record.id;
    const ok = await call(app, admin, 'PATCH', `/api/v1/payroll-periods/${id}`, {
      payDate: '2026-01-18',
      version: 1,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.record).toMatchObject({ payDate: '2026-01-18', version: 2 });
    const stale = await call(app, admin, 'PATCH', `/api/v1/payroll-periods/${id}`, {
      payDate: '2026-01-19',
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const bad = await call(app, admin, 'PATCH', `/api/v1/payroll-periods/${id}`, {
      endDate: '2025-12-01',
      version: 2,
    });
    expect(bad.status).toBe(400);
    const missing = await call(
      app,
      admin,
      'PATCH',
      `/api/v1/payroll-periods/${'0'.repeat(8)}-0000-4000-8000-000000000000`,
      {
        payDate: '2026-01-19',
        version: 1,
      },
    );
    expect(missing.status).toBe(404);

    const audit = await auditRows('payroll_period.updated');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ resource_id: id });
    expect(audit[0]!.before_data ?? audit[0]!.before).toBeDefined();
  });

  it('refuses to edit an APPROVED period with 409 PERIOD_LOCKED', async () => {
    const created = await createPeriod(period('A', '2026-01-01', '2026-01-15'));
    await approve(created.body.record.id);
    const res = await call(
      app,
      admin,
      'PATCH',
      `/api/v1/payroll-periods/${created.body.record.id}`,
      {
        payDate: '2026-01-18',
        version: 1,
      },
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PERIOD_LOCKED');
    expect(await auditRows('payroll_period.updated')).toHaveLength(0);
  });

  it('gives BOOKKEEPER read only, and EMPLOYEE nothing', async () => {
    const bk = await actorWith(['BOOKKEEPER']);
    const emp = await actorWith(['EMPLOYEE']);
    const po = await actorWith(['PAYROLL_OFFICER']);
    expect((await call(app, bk, 'GET', '/api/v1/payroll-periods')).status).toBe(200);
    expect(
      (
        await call(
          app,
          bk,
          'POST',
          '/api/v1/payroll-periods',
          period('Q', '2026-05-01', '2026-05-15'),
        )
      ).status,
    ).toBe(403);
    expect((await call(app, emp, 'GET', '/api/v1/payroll-periods')).status).toBe(403);
    expect(
      (
        await call(
          app,
          po,
          'POST',
          '/api/v1/payroll-periods',
          period('Q', '2026-05-01', '2026-05-15'),
        )
      ).status,
    ).toBe(201);
  });
});

describe('periodsService date lock', () => {
  async function seed(): Promise<void> {
    const a = await createPeriod(period('A', '2026-01-01', '2026-01-15'));
    await createPeriod(period('B', '2026-01-16', '2026-01-31'));
    const c = await createPeriod(period('C', '2026-02-01', '2026-02-15'));
    await approve(a.body.record.id);
    await approve(c.body.record.id);
  }

  it('lockedDates returns only dates inside approved periods, within the range', async () => {
    await seed();
    const set = await periodsService.lockedDates('2026-01-14', '2026-02-02');
    expect([...set].sort()).toEqual(['2026-01-14', '2026-01-15', '2026-02-01', '2026-02-02']);
    expect((await periodsService.lockedDates('2026-01-16', '2026-01-31')).size).toBe(0);
    expect((await periodsService.lockedDates('2026-06-01', '2026-06-30')).size).toBe(0);
    expect((await periodsService.lockedDates('2026-02-02', '2026-02-01')).size).toBe(0);
  });

  it('assertUnlocked passes for open or uncovered dates and for an empty list', async () => {
    await seed();
    await expect(periodsService.assertUnlocked([])).resolves.toBeUndefined();
    await expect(
      periodsService.assertUnlocked(['2026-01-16', '2026-01-31', '2026-03-01']),
    ).resolves.toBeUndefined();
  });

  it('assertUnlocked throws 409 PERIOD_LOCKED naming the locked dates', async () => {
    await seed();
    await expect(
      periodsService.assertUnlocked(['2026-01-20', '2026-02-15', '2026-01-01', '2026-01-01']),
    ).rejects.toMatchObject({
      status: 409,
      code: 'PERIOD_LOCKED',
      details: { dates: ['2026-01-01', '2026-02-15'] },
    });
  });

  it('honours the transaction: an approval inside it is seen only there', async () => {
    const a = await createPeriod(period('A', '2026-01-01', '2026-01-15'));
    const { sequelize } = await import('../src/db/sequelize.ts');
    await sequelize.transaction(async (t) => {
      await sequelize.query(
        "UPDATE payroll_periods SET attendance_status = 'APPROVED' WHERE id = :id",
        { replacements: { id: a.body.record.id }, transaction: t },
      );
      await expect(periodsService.assertUnlocked(['2026-01-05'], t)).rejects.toMatchObject({
        code: 'PERIOD_LOCKED',
      });
      await expect(periodsService.assertUnlocked(['2026-01-05'])).resolves.toBeUndefined();
    });
  });
});

describe('migrations 0017 and 0018', () => {
  it('seeds the Phase 4 permissions for the built-in roles', async () => {
    const [rows] = await testSequelize.query(
      `SELECT r.code AS role, p.key FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE p.key IN ('payroll_period:manage', 'payroll_period:read', 'self:attendance',
                       'attendance:correction:approve')`,
    );
    const granted = (rows as { role: string; key: string }[]).map((r) => `${r.role}:${r.key}`);
    expect(granted.sort()).toEqual(
      [
        'SUPER_ADMIN:payroll_period:manage',
        'SUPER_ADMIN:payroll_period:read',
        'SUPER_ADMIN:self:attendance',
        'SUPER_ADMIN:attendance:correction:approve',
        'PAYROLL_OFFICER:payroll_period:manage',
        'PAYROLL_OFFICER:payroll_period:read',
        'PAYROLL_OFFICER:self:attendance',
        'BOOKKEEPER:payroll_period:read',
        'BOOKKEEPER:self:attendance',
        'EMPLOYEE:self:attendance',
      ].sort(),
    );
  });

  it('rejects a bad frequency and a status outside the CHECK lists', async () => {
    await expect(
      testSequelize.query(
        "INSERT INTO payroll_periods (code, frequency, start_date, end_date) VALUES ('F', 'DAILY', '2026-01-01', '2026-01-02')",
      ),
    ).rejects.toMatchObject({ name: 'SequelizeDatabaseError' });
    await expect(
      testSequelize.query(
        "INSERT INTO payroll_periods (code, frequency, start_date, end_date, attendance_status) VALUES ('F', 'MONTHLY', '2026-01-01', '2026-01-02', 'LOCKED')",
      ),
    ).rejects.toMatchObject({ name: 'SequelizeDatabaseError' });
  });
});
