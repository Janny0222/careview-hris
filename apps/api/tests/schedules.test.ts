import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { attendanceRecompute } from '../src/modules/attendance/recompute.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { resolveShift, resolveShifts, shiftKey } from '../src/modules/schedules/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';
import {
  clearEmployees,
  createOrgFixture,
  insertEmployee,
  type OrgFixture,
} from './setup/employees.ts';

let app: Express;
let admin: Actor;
let fx: OrgFixture;
let otherDepartmentId: string;
let seq = 0;

const day = (dayKey: number, start: string, end: string, extra: object = {}) => ({
  dayKey,
  isRestDay: false,
  startTime: start,
  endTime: end,
  breakMinutes: 60,
  breakPaid: false,
  expectedMinutes: 480,
  ...extra,
});
const rest = (dayKey: number) => ({ dayKey, isRestDay: true });
/** Lists every key 1..n, filling the ones not given with rest days. */
const fill = (days: { dayKey: number }[], n = 7) =>
  Array.from({ length: n }, (_, i) => days.find((d) => d.dayKey === i + 1) ?? rest(i + 1));
/** Mon-Fri `start`-`end`, weekend off. */
const weekdays = (start: string, end: string) => [
  ...[1, 2, 3, 4, 5].map((k) => day(k, start, end)),
  rest(6),
  rest(7),
];

async function createSchedule(
  over: Record<string, unknown> = {},
): Promise<{ id: string; code: string }> {
  seq += 1;
  const body: Record<string, unknown> = {
    code: `S${seq}`,
    name: `Schedule ${seq}`,
    shiftType: 'FIXED',
    days: weekdays('08:00', '17:00'),
    ...over,
  };
  body.days = fill(
    body.days as { dayKey: number }[],
    (body.rotationLengthDays as number | undefined) ?? 7,
  );
  const res = await call(app, admin, 'POST', '/api/v1/schedules', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.record;
}

const assign = (body: object) => call(app, admin, 'POST', '/api/v1/schedule-assignments', body);

async function employmentFor(
  employeeId: string,
  departmentId = fx.departmentId,
  branchId = fx.branchId,
  validFrom = '2024-01-01',
): Promise<void> {
  await testSequelize.query(
    `INSERT INTO employment_history
       (employee_id, valid_from, branch_id, department_id, position_id, employment_type_id)
     VALUES (:employeeId, :validFrom, :branchId, :departmentId, :positionId, :employmentTypeId)`,
    {
      replacements: {
        employeeId,
        validFrom,
        branchId,
        departmentId,
        positionId: fx.positionId,
        employmentTypeId: fx.employmentTypeId,
      },
    },
  );
}

async function newEmployee(no: string, departmentId?: string): Promise<string> {
  const id = await insertEmployee(fx, no);
  await employmentFor(id, departmentId);
  return id;
}

async function approvePeriod(startDate: string, endDate: string): Promise<void> {
  await testSequelize.query(
    `INSERT INTO payroll_periods (code, frequency, start_date, end_date, attendance_status)
     VALUES (:code, 'SEMI_MONTHLY', :startDate, :endDate, 'APPROVED')`,
    { replacements: { code: `P${++seq}`, startDate, endDate } },
  );
}

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

interface ShiftJson {
  scheduleCode: string | null;
  source: string;
  workDate: string;
  day: { isRestDay: boolean; startTime: string | null };
}

const calendar = async (employeeId: string, from: string, to: string) => {
  const res = await call(
    app,
    admin,
    'GET',
    `/api/v1/employees/${employeeId}/schedule?from=${from}&to=${to}`,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as { date: string; shift: ShiftJson | null }[];
};

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
  fx = await createOrgFixture();
  const [rows] = await testSequelize.query(
    `INSERT INTO departments (company_id, code, name) VALUES (:companyId, 'TOP2', 'Other Ops')
     RETURNING id`,
    { replacements: { companyId: fx.companyId } },
  );
  otherDepartmentId = (rows as { id: string }[])[0]!.id;
});

beforeEach(async () => {
  await testSequelize.query(
    `TRUNCATE schedule_overrides, schedule_assignments, work_schedule_days, work_schedules,
       payroll_periods, daily_attendance_records RESTART IDENTITY`,
  );
  await clearEmployees();
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await testSequelize.close();
});

describe('schedule CRUD', () => {
  it('creates, reads, lists, updates (days replaced) and archives, with audit rows', async () => {
    const created = await createSchedule({ code: 'DAY8', otEligible: false });
    const get = await call(app, admin, 'GET', `/api/v1/schedules/${created.id}`);
    expect(get.body.record).toMatchObject({
      code: 'DAY8',
      shiftType: 'FIXED',
      otEligible: false,
      ndEligible: true,
      active: true,
      version: 1,
    });
    expect(get.body.record.days).toHaveLength(7);
    expect(get.body.record.days[0]).toMatchObject({
      dayKey: 1,
      startTime: '08:00',
      endTime: '17:00',
      crossesMidnight: false,
      breakMinutes: 60,
      expectedMinutes: 480,
    });

    const list = await call(app, admin, 'GET', '/api/v1/schedules');
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].days).toBeUndefined();

    const update = await call(app, admin, 'PATCH', `/api/v1/schedules/${created.id}`, {
      name: 'Day shift',
      days: fill([day(1, '22:00', '06:00', { breakStart: '01:00' })]),
      version: 1,
    });
    expect(update.status, JSON.stringify(update.body)).toBe(200);
    expect(update.body.record.version).toBe(2);
    expect(update.body.record.days).toHaveLength(7);
    expect(update.body.record.days[0]).toMatchObject({
      dayKey: 1,
      crossesMidnight: true,
      breakStart: '01:00',
    });

    const stale = await call(app, admin, 'PATCH', `/api/v1/schedules/${created.id}`, {
      name: 'x',
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const archived = await call(app, admin, 'POST', `/api/v1/schedules/${created.id}/archive`, {
      version: 2,
    });
    expect(archived.body.record.active).toBe(false);
    const inactive = await call(app, admin, 'GET', '/api/v1/schedules?active=false');
    expect(inactive.body.data).toHaveLength(1);

    expect(await auditRows('schedule.created')).toHaveLength(1);
    expect(await auditRows('schedule.updated')).toHaveLength(1);
    expect(await auditRows('schedule.archived')).toHaveLength(1);
  });

  it('validates day sets and rotation fields, and rejects a duplicate code', async () => {
    const bad = (over: object) =>
      call(app, admin, 'POST', '/api/v1/schedules', {
        code: 'BAD',
        name: 'Bad',
        shiftType: 'FIXED',
        days: weekdays('08:00', '17:00'),
        ...over,
      });
    expect((await bad({ days: [] })).status).toBe(400);
    expect((await bad({ days: fill([day(1, '08:00', '17:00')]).slice(0, 5) })).status).toBe(400);
    expect(
      (
        await bad({
          shiftType: 'ROTATING',
          rotationLengthDays: 4,
          days: fill([day(1, '08:00', '17:00')], 2),
        })
      ).status,
    ).toBe(400);
    expect((await bad({ days: [day(8, '08:00', '17:00')] })).status).toBe(400);
    expect((await bad({ days: [day(1, '08:00', '17:00'), day(1, '09:00', '18:00')] })).status).toBe(
      400,
    );
    expect((await bad({ days: [{ dayKey: 1, isRestDay: false }] })).status).toBe(400);
    expect((await bad({ days: [{ dayKey: 1, isRestDay: true, startTime: '08:00' }] })).status).toBe(
      400,
    );
    expect((await bad({ shiftType: 'ROTATING' })).status).toBe(400);
    expect((await bad({ rotationLengthDays: 3 })).status).toBe(400);
    expect(
      (
        await bad({
          days: [day(1, '08:00', '17:00', { flexCoreStart: '10:00', flexCoreEnd: '15:00' })],
        })
      ).status,
    ).toBe(400);
    const ok = await bad({ code: 'DUP' });
    expect(ok.status).toBe(201);
    const dup = await bad({ code: 'DUP' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
  });

  it('stores flexible core hours and keeps shiftType immutable', async () => {
    const s = await createSchedule({
      shiftType: 'FLEXIBLE',
      days: [day(1, '06:00', '20:00', { flexCoreStart: '10:00', flexCoreEnd: '15:00' })],
    });
    const get = await call(app, admin, 'GET', `/api/v1/schedules/${s.id}`);
    expect(get.body.record.days[0]).toMatchObject({ flexCoreStart: '10:00', flexCoreEnd: '15:00' });
    const patch = await call(app, admin, 'PATCH', `/api/v1/schedules/${s.id}`, {
      shiftType: 'FIXED',
      version: 1,
    });
    expect(patch.status).toBe(400);
  });
});

describe('assignments and resolution', () => {
  it('resolves employee > department > branch', async () => {
    const emp = await newEmployee('E1');
    const branchSched = await createSchedule({ days: weekdays('10:00', '19:00') });
    const deptSched = await createSchedule({ days: weekdays('09:00', '18:00') });
    const empSched = await createSchedule({ days: weekdays('08:00', '17:00') });

    await assign({
      targetType: 'BRANCH',
      targetId: fx.branchId,
      scheduleId: branchSched.id,
      validFrom: '2026-01-01',
    });
    // 2026-12-07 is a Monday.
    expect((await calendar(emp, '2026-12-07', '2026-12-07'))[0]!.shift).toMatchObject({
      scheduleCode: branchSched.code,
      source: 'ASSIGNMENT',
      workDate: '2026-12-07',
      day: { startTime: '10:00', endTime: '19:00' },
    });

    await assign({
      targetType: 'DEPARTMENT',
      targetId: fx.departmentId,
      scheduleId: deptSched.id,
      validFrom: '2026-01-01',
    });
    expect((await calendar(emp, '2026-12-07', '2026-12-07'))[0]!.shift!.scheduleCode).toBe(
      deptSched.code,
    );

    await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: empSched.id,
      validFrom: '2026-12-01',
      validTo: '2026-12-10',
    });
    const cal = await calendar(emp, '2026-12-07', '2026-12-14');
    expect(cal[0]!.shift!.scheduleCode).toBe(empSched.code);
    expect(cal[7]!.shift!.scheduleCode).toBe(deptSched.code); // employee assignment ended Dec 10
    // Saturday is a rest day, not null.
    expect(cal[5]!.shift!.day.isRestDay).toBe(true);
    expect(await auditRows('schedule_assignment.created')).toHaveLength(3);
  });

  it('uses the department the employee belonged to on each date', async () => {
    const emp = await insertEmployee(fx, 'E2');
    await testSequelize.query(
      `INSERT INTO employment_history
         (employee_id, valid_from, valid_to, branch_id, department_id, position_id, employment_type_id)
       VALUES (:emp, '2024-01-01', '2026-12-09', :branch, :dept1, :pos, :type),
              (:emp, '2026-12-10', NULL, :branch, :dept2, :pos, :type)`,
      {
        replacements: {
          emp,
          branch: fx.branchId,
          dept1: fx.departmentId,
          dept2: otherDepartmentId,
          pos: fx.positionId,
          type: fx.employmentTypeId,
        },
      },
    );
    const a = await createSchedule({ days: weekdays('08:00', '17:00') });
    const b = await createSchedule({ days: weekdays('09:00', '18:00') });
    await assign({
      targetType: 'DEPARTMENT',
      targetId: fx.departmentId,
      scheduleId: a.id,
      validFrom: '2026-01-01',
    });
    await assign({
      targetType: 'DEPARTMENT',
      targetId: otherDepartmentId,
      scheduleId: b.id,
      validFrom: '2026-01-01',
    });
    const cal = await calendar(emp, '2026-12-08', '2026-12-11');
    expect(cal.map((c) => c.shift!.scheduleCode)).toEqual([a.code, a.code, b.code, b.code]);
  });

  it('resolves a rotation from the anchor, including dates before it', async () => {
    const emp = await newEmployee('E3');
    const rot = await createSchedule({
      shiftType: 'ROTATING',
      rotationLengthDays: 3,
      days: [day(1, '06:00', '14:00'), day(2, '14:00', '22:00'), rest(3)],
    });
    const noAnchor = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: rot.id,
      validFrom: '2026-11-01',
    });
    expect(noAnchor.status).toBe(400);
    const ok = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: rot.id,
      validFrom: '2026-11-01',
      rotationAnchorDate: '2026-12-10',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const cal = await calendar(emp, '2026-12-08', '2026-12-12');
    expect(cal.map((c) => c.shift!.day.startTime ?? 'REST')).toEqual([
      '14:00',
      'REST',
      '06:00',
      '14:00',
      'REST',
    ]);

    const fixed = await createSchedule();
    const withAnchor = await assign({
      targetType: 'EMPLOYEE',
      targetId: await newEmployee('E3B'),
      scheduleId: fixed.id,
      validFrom: '2026-11-01',
      rotationAnchorDate: '2026-12-10',
    });
    expect(withAnchor.status).toBe(400);
  });

  it('keeps an overnight shift on its work date with its D+1 end', async () => {
    const emp = await newEmployee('E4');
    const night = await createSchedule({
      days: [day(1, '22:00', '06:00', { breakStart: '01:00' })],
    });
    await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: night.id,
      validFrom: '2026-12-01',
    });
    const [monday, tuesday] = await calendar(emp, '2026-12-07', '2026-12-08');
    expect(monday!.shift).toMatchObject({
      workDate: '2026-12-07',
      day: { startTime: '22:00', endTime: '06:00', crossesMidnight: true, breakStart: '01:00' },
    });
    expect(tuesday!.shift!.day.isRestDay).toBe(true);
  });

  it('rejects overlapping assignments for one target with SCHEDULE_OVERLAP', async () => {
    const emp = await newEmployee('E5');
    const s = await createSchedule();
    await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
    });
    const overlap = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-31',
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe('SCHEDULE_OVERLAP');
    // Another target on the same dates is fine.
    const other = await assign({
      targetType: 'DEPARTMENT',
      targetId: fx.departmentId,
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    expect(other.status).toBe(201);
  });

  it('rejects unknown targets, archived schedules and a reversed range', async () => {
    const emp = await newEmployee('E6');
    const s = await createSchedule();
    const unknown = await assign({
      targetType: 'EMPLOYEE',
      targetId: '0198e5a0-0000-7000-8000-000000000000',
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    expect(unknown.status).toBe(404);
    expect(
      (
        await assign({
          targetType: 'EMPLOYEE',
          targetId: emp,
          scheduleId: s.id,
          validFrom: '2026-12-10',
          validTo: '2026-12-01',
        })
      ).status,
    ).toBe(400);
    await call(app, admin, 'POST', `/api/v1/schedules/${s.id}/archive`, { version: 1 });
    const archived = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    expect(archived.status).toBe(409);
    expect(archived.body.error.code).toBe('INVALID_STATE');
  });

  it('updates an assignment with a version check and deletes one', async () => {
    const emp = await newEmployee('E7');
    const s = await createSchedule();
    const created = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    const id = created.body.record.id as string;
    const patch = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      validTo: '2026-12-20',
      version: 1,
    });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);
    expect(patch.body.record).toMatchObject({ validTo: '2026-12-20', version: 2 });
    const stale = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      validTo: '2026-12-25',
      version: 1,
    });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    expect((await calendar(emp, '2026-12-21', '2026-12-21'))[0]!.shift).toBeNull();

    const list = await call(app, admin, 'GET', `/api/v1/schedule-assignments?targetId=${emp}`);
    expect(list.body.data).toHaveLength(1);
    expect((await call(app, admin, 'DELETE', `/api/v1/schedule-assignments/${id}`)).status).toBe(
      204,
    );
    expect((await call(app, admin, 'DELETE', `/api/v1/schedule-assignments/${id}`)).status).toBe(
      404,
    );
    expect(await auditRows('schedule_assignment.updated')).toHaveLength(1);
    expect(await auditRows('schedule_assignment.deleted')).toHaveLength(1);
  });
});

describe('overrides', () => {
  it('beats the assignment for its date only, and can be removed', async () => {
    const emp = await newEmployee('E8');
    const s = await createSchedule();
    await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    const res = await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
      employeeId: emp,
      workDate: '2026-12-07',
      isRestDay: false,
      startTime: '13:00',
      endTime: '22:00',
      breakMinutes: 60,
      expectedMinutes: 480,
      reason: 'Swap with a colleague',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const [monday, tuesday] = await calendar(emp, '2026-12-07', '2026-12-08');
    expect(monday!.shift).toMatchObject({
      source: 'OVERRIDE',
      scheduleId: null,
      day: { startTime: '13:00' },
    });
    expect(tuesday!.shift!.source).toBe('ASSIGNMENT');

    const dup = await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
      employeeId: emp,
      workDate: '2026-12-07',
      isRestDay: true,
      reason: 'again',
    });
    expect(dup.status).toBe(409);

    const list = await call(app, admin, 'GET', `/api/v1/schedule-overrides?employeeId=${emp}`);
    expect(list.body.data).toHaveLength(1);
    expect(
      (await call(app, admin, 'DELETE', `/api/v1/schedule-overrides/${res.body.record.id}`)).status,
    ).toBe(204);
    expect((await calendar(emp, '2026-12-07', '2026-12-07'))[0]!.shift!.source).toBe('ASSIGNMENT');
    expect(await auditRows('schedule_override.created')).toHaveLength(1);
    expect(await auditRows('schedule_override.deleted')).toHaveLength(1);
  });

  it('can turn a workday into a rest day, and needs times for a workday', async () => {
    const emp = await newEmployee('E9');
    const s = await createSchedule();
    await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    const restDay = await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
      employeeId: emp,
      workDate: '2026-12-07',
      isRestDay: true,
      reason: 'Day off',
    });
    expect(restDay.status).toBe(201);
    expect((await calendar(emp, '2026-12-07', '2026-12-07'))[0]!.shift!.day.isRestDay).toBe(true);
    const bad = await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
      employeeId: emp,
      workDate: '2026-12-08',
      isRestDay: false,
      reason: 'No times',
    });
    expect(bad.status).toBe(400);
  });
});

describe('period lock', () => {
  it('blocks overrides and employee assignments on locked dates, but not department assignments', async () => {
    const emp = await newEmployee('E10');
    const s = await createSchedule();
    await approvePeriod('2026-12-01', '2026-12-15');

    const override = await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
      employeeId: emp,
      workDate: '2026-12-10',
      isRestDay: true,
      reason: 'x',
    });
    expect(override.status).toBe(409);
    expect(override.body.error.code).toBe('PERIOD_LOCKED');
    // An open date is fine.
    expect(
      (
        await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
          employeeId: emp,
          workDate: '2026-12-16',
          isRestDay: true,
          reason: 'x',
        })
      ).status,
    ).toBe(201);

    const empAssign = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-10',
      validTo: '2026-12-20',
    });
    expect(empAssign.status).toBe(409);
    expect(empAssign.body.error.code).toBe('PERIOD_LOCKED');
    expect(empAssign.body.error.details?.dates ?? empAssign.body.error.details).toBeDefined();
    expect(
      (
        await assign({
          targetType: 'EMPLOYEE',
          targetId: emp,
          scheduleId: s.id,
          validFrom: '2026-12-16',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await assign({
          targetType: 'DEPARTMENT',
          targetId: fx.departmentId,
          scheduleId: s.id,
          validFrom: '2026-12-01',
        })
      ).status,
    ).toBe(201);
  });

  it('checks only the dates that change, and refuses to delete a locked assignment', async () => {
    const emp = await newEmployee('E11');
    const s = await createSchedule();
    const created = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-11-01',
    });
    const id = created.body.record.id as string;
    await approvePeriod('2026-12-01', '2026-12-15');

    // End-dating after the locked period only touches open dates.
    const endDate = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      validTo: '2026-12-31',
      version: 1,
    });
    expect(endDate.status, JSON.stringify(endDate.body)).toBe(200);
    // Ending it inside the locked period would drop locked dates.
    const cut = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      validTo: '2026-12-05',
      version: 2,
    });
    expect(cut.status).toBe(409);
    expect(cut.body.error.code).toBe('PERIOD_LOCKED');
    // Switching the schedule rewrites every covered date, locked ones included.
    const other = await createSchedule();
    const swap = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      scheduleId: other.id,
      version: 2,
    });
    expect(swap.body.error.code).toBe('PERIOD_LOCKED');

    const del = await call(app, admin, 'DELETE', `/api/v1/schedule-assignments/${id}`);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe('PERIOD_LOCKED');
    // Deleting a removable override on a locked date is blocked too.
    await testSequelize.query(
      `INSERT INTO schedule_overrides (employee_id, work_date, is_rest_day, reason)
       VALUES (:emp, '2026-12-05', true, 'seed')`,
      { replacements: { emp } },
    );
    const [rows] = await testSequelize.query('SELECT id FROM schedule_overrides');
    const delOverride = await call(
      app,
      admin,
      'DELETE',
      `/api/v1/schedule-overrides/${(rows as { id: string }[])[0]!.id}`,
    );
    expect(delOverride.body.error.code).toBe('PERIOD_LOCKED');
  });
});

describe('archived schedules and targets', () => {
  it('can still end-date an assignment whose schedule was archived, but not move it to one', async () => {
    const emp = await newEmployee('A1');
    const s = await createSchedule();
    const other = await createSchedule();
    const created = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    const id = created.body.record.id as string;
    await call(app, admin, 'POST', `/api/v1/schedules/${s.id}/archive`, { version: 1 });
    await call(app, admin, 'POST', `/api/v1/schedules/${other.id}/archive`, { version: 1 });

    const endDate = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      validTo: '2026-12-20',
      version: 1,
    });
    expect(endDate.status, JSON.stringify(endDate.body)).toBe(200);
    const move = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      scheduleId: other.id,
      version: 2,
    });
    expect(move.status).toBe(409);
    expect(move.body.error.code).toBe('INVALID_STATE');
  });

  it('rejects new assignments to an archived employee, department or branch', async () => {
    const emp = await newEmployee('A2');
    const s = await createSchedule();
    await testSequelize.query('UPDATE employees SET archived_at = now() WHERE id = :emp', {
      replacements: { emp },
    });
    await testSequelize.query('UPDATE departments SET archived_at = now() WHERE id = :id', {
      replacements: { id: otherDepartmentId },
    });
    await testSequelize.query('UPDATE branches SET archived_at = now() WHERE id = :id', {
      replacements: { id: fx.otherBranchId },
    });
    for (const [targetType, targetId] of [
      ['EMPLOYEE', emp],
      ['DEPARTMENT', otherDepartmentId],
      ['BRANCH', fx.otherBranchId],
    ]) {
      const res = await assign({ targetType, targetId, scheduleId: s.id, validFrom: '2026-12-01' });
      expect(res.status, targetType).toBe(409);
      expect(res.body.error.code).toBe('INVALID_STATE');
    }
    await testSequelize.query('UPDATE departments SET archived_at = NULL WHERE id = :id', {
      replacements: { id: otherDepartmentId },
    });
    await testSequelize.query('UPDATE branches SET archived_at = NULL WHERE id = :id', {
      replacements: { id: fx.otherBranchId },
    });
  });
});

describe('assignment boundary moves and recompute', () => {
  it('blocks moving validFrom across a locked date but allows moving it within open dates', async () => {
    const emp = await newEmployee('L1');
    const s = await createSchedule();
    const created = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-10',
    });
    const id = created.body.record.id as string;
    await approvePeriod('2026-12-01', '2026-12-15');
    // Starting earlier gains Dec 5-9, which are locked.
    const earlier = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      validFrom: '2026-12-05',
      version: 1,
    });
    expect(earlier.status).toBe(409);
    expect(earlier.body.error.code).toBe('PERIOD_LOCKED');
    // Starting later loses Dec 10-12, also locked.
    const later = await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
      validFrom: '2026-12-12',
      version: 1,
    });
    expect(later.body.error.code).toBe('PERIOD_LOCKED');
    // Moving to the first open date: Dec 10-15 are lost and locked, so it is blocked too.
    expect(
      (
        await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${id}`, {
          validFrom: '2026-12-16',
          version: 1,
        })
      ).status,
    ).toBe(409);
    // A start already after the locked period can move freely.
    const open = await assign({
      targetType: 'EMPLOYEE',
      targetId: await newEmployee('L2'),
      scheduleId: s.id,
      validFrom: '2026-12-20',
    });
    const moved = await call(
      app,
      admin,
      'PATCH',
      `/api/v1/schedule-assignments/${open.body.record.id}`,
      { validFrom: '2026-12-17', version: 1 },
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  });

  it('enqueues a recompute covering old and new ranges on an assignment PATCH', async () => {
    const emp = await newEmployee('R1');
    const s = await createSchedule();
    const created = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-10',
      validTo: '2026-12-20',
    });
    const spy = vi.spyOn(attendanceRecompute, 'enqueueForWindow');
    await call(app, admin, 'PATCH', `/api/v1/schedule-assignments/${created.body.record.id}`, {
      validFrom: '2026-12-05',
      validTo: '2026-12-18',
      version: 1,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const [window, t] = spy.mock.calls[0]!;
    expect(window).toMatchObject({
      from: '2026-12-05',
      to: '2026-12-20',
      employeeIds: [emp],
      reason: 'schedule_assignment.updated',
    });
    expect(t).toBeDefined();
    // The transaction is the write's own: it is already finished here.
    expect((t as unknown as { finished?: string }).finished).toBe('commit');
  });
});

describe('recompute hook', () => {
  it('is called with the affected window on every write that changes resolution', async () => {
    const spy = vi.spyOn(attendanceRecompute, 'enqueueForWindow');
    const emp = await newEmployee('E12');
    const s = await createSchedule();
    expect(spy).not.toHaveBeenCalled();
    const a = await assign({
      targetType: 'EMPLOYEE',
      targetId: emp,
      scheduleId: s.id,
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
    });
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-12-01', to: '2026-12-31', employeeIds: [emp] }),
      expect.anything(),
    );
    await assign({
      targetType: 'DEPARTMENT',
      targetId: fx.departmentId,
      scheduleId: s.id,
      validFrom: '2026-01-01',
    });
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { type: 'DEPARTMENT', id: fx.departmentId }, to: null }),
      expect.anything(),
    );
    await call(app, admin, 'PATCH', `/api/v1/schedules/${s.id}`, { name: 'Renamed', version: 1 });
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        from: '2026-01-01',
        to: null,
        scheduleId: s.id,
        reason: 'schedule.updated',
      }),
      expect.anything(),
    );
    const o = await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
      employeeId: emp,
      workDate: '2026-12-07',
      isRestDay: true,
      reason: 'x',
    });
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-12-07', to: '2026-12-07', employeeIds: [emp] }),
      expect.anything(),
    );
    await call(app, admin, 'DELETE', `/api/v1/schedule-overrides/${o.body.record.id}`);
    await call(app, admin, 'DELETE', `/api/v1/schedule-assignments/${a.body.record.id}`);
    expect(spy).toHaveBeenCalledTimes(6);
  });
});

describe('batched resolver', () => {
  it('equals the per-day resolver for 20 employees over 31 days, in a constant number of queries', async () => {
    const rot = await createSchedule({
      shiftType: 'ROTATING',
      rotationLengthDays: 4,
      days: [day(1, '06:00', '14:00'), day(2, '14:00', '22:00'), day(3, '22:00', '06:00'), rest(4)],
    });
    const fixed = await createSchedule();
    const flex = await createSchedule({
      shiftType: 'FLEXIBLE',
      days: [day(1, '06:00', '20:00', { flexCoreStart: '10:00', flexCoreEnd: '15:00' })],
    });
    await assign({
      targetType: 'BRANCH',
      targetId: fx.branchId,
      scheduleId: fixed.id,
      validFrom: '2026-01-01',
    });
    await assign({
      targetType: 'DEPARTMENT',
      targetId: otherDepartmentId,
      scheduleId: flex.id,
      validFrom: '2026-12-10',
      validTo: '2026-12-20',
    });

    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const dept = i % 2 === 0 ? fx.departmentId : otherDepartmentId;
      const id = await newEmployee(`B${String(i).padStart(2, '0')}`, dept);
      ids.push(id);
      if (i % 3 === 0) {
        await assign({
          targetType: 'EMPLOYEE',
          targetId: id,
          scheduleId: rot.id,
          validFrom: '2026-11-15',
          rotationAnchorDate: `2026-12-0${(i % 4) + 1}`,
        });
      }
      if (i % 5 === 0) {
        await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
          employeeId: id,
          workDate: '2026-12-12',
          isRestDay: true,
          reason: 'x',
        });
      }
    }
    const from = '2026-12-01';
    const to = '2026-12-31';
    const batched = await resolveShifts(ids, from, to);

    const perDay = new Map<string, unknown>();
    for (const id of ids) {
      for (let d = 1; d <= 31; d += 1) {
        const date = `2026-12-${String(d).padStart(2, '0')}`;
        const shift = await resolveShift(id, date);
        if (shift) perDay.set(shiftKey(id, date), shift);
      }
    }
    expect(batched.size).toBeGreaterThan(300);
    expect(new Map(batched)).toEqual(perDay);

    const spy = vi.spyOn(sequelize, 'query');
    await resolveShifts(ids.slice(0, 1), '2026-12-07', '2026-12-07');
    const small = spy.mock.calls.length;
    spy.mockClear();
    await resolveShifts(ids, from, to);
    const large = spy.mock.calls.length;
    expect(small).toBe(4);
    expect(large).toBe(small);
    spy.mockClear();
    expect(await resolveShifts([], from, to)).toEqual(new Map());
    expect(spy).not.toHaveBeenCalled();
    // 620 sequential per-day resolutions (~2.5k queries): allow more than the 5s default.
  }, 60_000);
});

describe('access', () => {
  it('serves /me/schedule for the own employee only', async () => {
    const mine = await newEmployee('M1');
    const theirs = await newEmployee('M2');
    const s = await createSchedule();
    const other = await createSchedule({ days: weekdays('13:00', '22:00') });
    await assign({
      targetType: 'EMPLOYEE',
      targetId: mine,
      scheduleId: s.id,
      validFrom: '2026-12-01',
    });
    await assign({
      targetType: 'EMPLOYEE',
      targetId: theirs,
      scheduleId: other.id,
      validFrom: '2026-12-01',
    });

    const employee = await actorWith(['EMPLOYEE']);
    await testSequelize.query('UPDATE users SET employee_id = :mine WHERE id = :id', {
      replacements: { mine, id: employee.id },
    });
    const res = await call(
      app,
      employee,
      'GET',
      '/api/v1/me/schedule?from=2026-12-07&to=2026-12-08',
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].shift.scheduleCode).toBe(s.code);
    expect(
      res.body.data.every(
        (d: { shift: { scheduleCode: string } }) => d.shift.scheduleCode === s.code,
      ),
    ).toBe(true);

    // The employee-scoped and manage routes are not open to an employee.
    expect(
      (
        await call(
          app,
          employee,
          'GET',
          `/api/v1/employees/${theirs}/schedule?from=2026-12-07&to=2026-12-07`,
        )
      ).status,
    ).toBe(403);
    expect((await call(app, employee, 'GET', '/api/v1/schedules')).status).toBe(403);
    expect(
      (
        await call(app, employee, 'POST', '/api/v1/schedule-overrides', {
          employeeId: mine,
          workDate: '2026-12-07',
          isRestDay: true,
          reason: 'x',
        })
      ).status,
    ).toBe(403);

    const unlinked = await actorWith(['EMPLOYEE']);
    expect(
      (await call(app, unlinked, 'GET', '/api/v1/me/schedule?from=2026-12-07&to=2026-12-07'))
        .status,
    ).toBe(404);
  });

  it('validates the calendar range', async () => {
    const emp = await newEmployee('V1');
    const get = (q: string) => call(app, admin, 'GET', `/api/v1/employees/${emp}/schedule${q}`);
    expect((await get('')).status).toBe(400);
    expect((await get('?from=2026-12-10&to=2026-12-01')).status).toBe(400);
    expect((await get('?from=2026-01-01&to=2026-12-31')).status).toBe(400);
    expect((await get('?from=2026-12-01&to=2026-12-01')).status).toBe(200);
    expect(
      (
        await call(
          app,
          admin,
          'GET',
          '/api/v1/employees/0198e5a0-0000-7000-8000-000000000000/schedule?from=2026-12-01&to=2026-12-01',
        )
      ).status,
    ).toBe(404);
  });
});
