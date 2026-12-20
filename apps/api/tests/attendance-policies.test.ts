import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { attendanceRecompute } from '../src/modules/attendance/recompute.ts';
import { policiesService, policyOn } from '../src/modules/holidays/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetAttendanceConfig, resetDb, testSequelize } from './setup/db.ts';

let app: Express;
let admin: Actor;

const body = (over: Record<string, unknown> = {}) => ({
  label: 'DEMO policy',
  validFrom: '2027-01-01',
  graceMinutes: 5,
  lateMode: 'BEYOND_GRACE',
  lateRounding: { mode: 'BLOCK', minutes: 15, direction: 'UP' },
  undertimeRounding: { mode: 'EXACT' },
  duplicateScanSeconds: 90,
  minOtMinutes: 60,
  attributionToleranceMinutes: 300,
  otTailMinutes: 360,
  ndStart: '21:00',
  ndEnd: '05:00',
  normalDayMinutes: 540,
  ...over,
});
const create = (over: Record<string, unknown> = {}, actor = admin) =>
  call(app, actor, 'POST', '/api/v1/attendance-policies', body(over));
const activate = (id: string, actor = admin) =>
  call(app, actor, 'POST', `/api/v1/attendance-policies/${id}/activate`, {});

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
});

beforeEach(async () => {
  await resetAttendanceConfig();
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await resetAttendanceConfig();
  await testSequelize.close();
});

describe('seeded policy v1', () => {
  it('is active with the neutral defaults of Decision 6', async () => {
    const list = await call(app, admin, 'GET', '/api/v1/attendance-policies');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      version: 1,
      active: true,
      validFrom: '2000-01-01',
      validTo: null,
      activatedBy: null,
      graceMinutes: 0,
      lateMode: 'FROM_START',
      lateRounding: { mode: 'EXACT' },
      undertimeRounding: { mode: 'EXACT' },
      duplicateScanSeconds: 60,
      minOtMinutes: 30,
      attributionToleranceMinutes: 240,
      otTailMinutes: 480,
      ndStart: '22:00',
      ndEnd: '06:00',
      normalDayMinutes: 480,
      label: 'Default — pending HR confirmation (questionnaire §3)',
    });
    expect(list.body.data[0].activatedAt).toEqual(expect.any(String));
  });

  it('forDate returns the engine AttendancePolicy shape', async () => {
    expect(await policiesService.forDate('2026-12-11')).toEqual({
      version: 1,
      graceMinutes: 0,
      lateMode: 'FROM_START',
      lateRounding: { mode: 'EXACT' },
      undertimeRounding: { mode: 'EXACT' },
      duplicateScanSeconds: 60,
      minOtMinutes: 30,
      attributionToleranceMinutes: 240,
      otTailMinutes: 480,
      ndStart: '22:00',
      ndEnd: '06:00',
      normalDayMinutes: 480,
    });
    await expect(policiesService.forDate('1999-12-31')).rejects.toMatchObject({
      status: 422,
      code: 'NO_ACTIVE_POLICY',
    });
  });

  it('seeding is idempotent', async () => {
    await resetAttendanceConfig();
    await resetAttendanceConfig();
    const [rows] = await testSequelize.query('SELECT count(*)::int AS n FROM attendance_policies');
    expect((rows as { n: number }[])[0]!.n).toBe(1);
  });
});

describe('versions', () => {
  it('creates the next version inactive, edits it, then activates it and closes v1', async () => {
    const spy = vi.spyOn(attendanceRecompute, 'enqueueForWindow');
    const created = await create();
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.record).toMatchObject({ version: 2, active: false, rowVersion: 1 });
    expect(spy).not.toHaveBeenCalled();
    // Inactive: it governs nothing yet.
    expect((await policiesService.forDate('2027-06-01')).version).toBe(1);

    const edited = await call(
      app,
      admin,
      'PATCH',
      `/api/v1/attendance-policies/${created.body.record.id}`,
      { graceMinutes: 10, rowVersion: 1 },
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.record).toMatchObject({ graceMinutes: 10, rowVersion: 2, active: false });

    const stale = await call(
      app,
      admin,
      'PATCH',
      `/api/v1/attendance-policies/${created.body.record.id}`,
      { graceMinutes: 15, rowVersion: 1 },
    );
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const done = await activate(created.body.record.id);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.record).toMatchObject({
      version: 2,
      active: true,
      activatedBy: admin.id,
      validTo: null,
    });
    expect(spy).toHaveBeenCalledWith(
      { from: '2027-01-01', to: null, allEmployees: true, reason: 'attendance_policy.activated' },
      expect.anything(),
    );

    const list = (await call(app, admin, 'GET', '/api/v1/attendance-policies')).body.data;
    expect(
      list.map((p: { version: number; validTo: string | null }) => [p.version, p.validTo]),
    ).toEqual([
      [2, null],
      [1, '2026-12-31'],
    ]);

    expect((await policiesService.forDate('2026-12-31')).version).toBe(1);
    const v2 = await policiesService.forDate('2027-01-01');
    expect(v2).toMatchObject({
      version: 2,
      graceMinutes: 10,
      lateMode: 'BEYOND_GRACE',
      lateRounding: { mode: 'BLOCK', minutes: 15, direction: 'UP' },
      otTailMinutes: 360,
      ndStart: '21:00',
      ndEnd: '05:00',
      normalDayMinutes: 540,
    });

    const range = await policiesService.forRange('2026-12-30', '2027-01-02');
    expect(range.map((r) => [r.policy.version, r.validFrom, r.validTo])).toEqual([
      [1, '2000-01-01', '2026-12-31'],
      [2, '2027-01-01', null],
    ]);
    expect(policyOn(range, '2026-12-31')?.version).toBe(1);
    expect(policyOn(range, '2027-01-01')?.version).toBe(2);
    expect(policyOn(range, '1999-01-01')).toBeUndefined();

    expect(await auditRows('attendance_policy.created')).toHaveLength(1);
    expect(await auditRows('attendance_policy.updated')).toHaveLength(1);
    const activated = await auditRows('attendance_policy.activated');
    expect(activated).toHaveLength(1);
    expect(JSON.stringify(activated[0]!.after)).toContain('"closedVersion":1');
    const closed = await auditRows('attendance_policy.closed');
    expect(closed).toHaveLength(1);
    expect(JSON.stringify(closed[0]!.after)).toContain('2026-12-31');
  });

  it('refuses to edit or re-activate an active version', async () => {
    const created = (await create()).body.record;
    await activate(created.id);
    const edit = await call(app, admin, 'PATCH', `/api/v1/attendance-policies/${created.id}`, {
      graceMinutes: 1,
      rowVersion: 3,
    });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('INVALID_STATE');
    const again = await activate(created.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE');
  });

  it('answers 409 POLICY_OVERLAP when activated dates overlap another active version', async () => {
    // A bounded version inside v1's open-ended range cannot take over: v1 is not closed.
    const bounded = (await create({ validFrom: '2026-06-01', validTo: '2026-06-30' })).body.record;
    const res = await activate(bounded.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('POLICY_OVERLAP');
    // The failed activation changed nothing.
    const list = (await call(app, admin, 'GET', '/api/v1/attendance-policies')).body.data;
    expect(list.find((p: { version: number }) => p.version === 1)).toMatchObject({
      validTo: null,
      active: true,
    });
    expect(await auditRows('attendance_policy.activated')).toHaveLength(0);

    // A version starting before v1 overlaps it too, open-ended or not.
    const early = (await create({ validFrom: '1999-01-01' })).body.record;
    expect((await activate(early.id)).body.error.code).toBe('POLICY_OVERLAP');
  });

  it('versions never overlap: activating a later version closes the open one', async () => {
    const a = (await create({ validFrom: '2027-01-01' })).body.record;
    const b = (await create({ validFrom: '2028-01-01' })).body.record;
    expect((await activate(a.id)).status).toBe(200);
    expect((await activate(b.id)).status).toBe(200);
    const range = await policiesService.forRange('2026-12-31', '2028-06-01');
    expect(range.map((r) => [r.policy.version, r.validFrom, r.validTo])).toEqual([
      [1, '2000-01-01', '2026-12-31'],
      [2, '2027-01-01', '2027-12-31'],
      [3, '2028-01-01', null],
    ]);
    // Activating an earlier open-ended draft now collides with v3 instead of closing it.
    const c = (await create({ validFrom: '2027-06-01' })).body.record;
    expect((await activate(c.id)).body.error.code).toBe('POLICY_OVERLAP');
  });
});

describe('validation and access', () => {
  it.each([
    ['grace above 120', { graceMinutes: 121 }],
    ['negative grace', { graceMinutes: -1 }],
    ['duplicate scan above 600', { duplicateScanSeconds: 601 }],
    ['min OT above 240', { minOtMinutes: 241 }],
    ['tolerance below 30', { attributionToleranceMinutes: 29 }],
    ['tolerance above 480', { attributionToleranceMinutes: 481 }],
    ['OT tail above 960', { otTailMinutes: 961 }],
    ['normal day below 60', { normalDayMinutes: 59 }],
    ['normal day above 720', { normalDayMinutes: 721 }],
    ['bad late mode', { lateMode: 'ALWAYS' }],
    ['rounding block of 7', { lateRounding: { mode: 'BLOCK', minutes: 7, direction: 'UP' } }],
    ['rounding block without direction', { undertimeRounding: { mode: 'BLOCK', minutes: 5 } }],
    ['exact rounding with extras', { lateRounding: { mode: 'EXACT', minutes: 5 } }],
    ['bad ND time', { ndStart: '25:00' }],
    ['equal ND start and end', { ndStart: '22:00', ndEnd: '22:00' }],
    ['validTo before validFrom', { validTo: '2026-12-31' }],
    ['unknown field', { surprise: 1 }],
  ])('rejects %s', async (_name, over) => {
    const res = await create(over);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('accepts the boundary values', async () => {
    const res = await create({
      graceMinutes: 120,
      duplicateScanSeconds: 0,
      minOtMinutes: 0,
      attributionToleranceMinutes: 30,
      otTailMinutes: 0,
      normalDayMinutes: 60,
      lateRounding: { mode: 'BLOCK', minutes: 30, direction: 'DOWN' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('read is open to payroll officers; create and activate need attendance_policy:manage', async () => {
    const officer = await actorWith(['PAYROLL_OFFICER']);
    const employee = await actorWith(['EMPLOYEE']);
    expect((await call(app, officer, 'GET', '/api/v1/attendance-policies')).status).toBe(200);
    expect((await create({}, officer)).status).toBe(403);
    const created = (await create()).body.record;
    expect((await activate(created.id, officer)).status).toBe(403);
    expect((await call(app, employee, 'GET', '/api/v1/attendance-policies')).status).toBe(403);
    expect(
      (await call(app, admin, 'GET', `/api/v1/attendance-policies/${created.id}`)).status,
    ).toBe(200);
    expect(
      (
        await call(
          app,
          admin,
          'GET',
          '/api/v1/attendance-policies/00000000-0000-7000-8000-000000000000',
        )
      ).status,
    ).toBe(404);
  });
});
