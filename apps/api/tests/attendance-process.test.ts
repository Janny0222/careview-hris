import type { Express } from 'express';
import type { JobWithMetadata } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { createBoss, setBoss } from '../src/jobs/boss.ts';
import { createAttendanceProcessHandler } from '../src/jobs/handlers/attendance-process.ts';
import { ensureQueues, QUEUES } from '../src/jobs/queues.ts';
import { createProcessService, processService } from '../src/modules/attendance/process.service.ts';
import {
  attendanceRecompute,
  coalesceWindows,
  enqueueProcessJobs,
  type AttendanceProcessJob,
} from '../src/modules/attendance/recompute.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import {
  approvePeriod,
  assignSchedule,
  clearAttendance,
  createSchedule,
  D,
  hireEmployee,
  insertLog,
  recordOn,
  records,
} from './setup/attendance.ts';
import { resetAttendanceConfig, resetDb, testSequelize } from './setup/db.ts';
import { clearEmployees, createOrgFixture, type OrgFixture } from './setup/employees.ts';

const boss = createBoss(process.env.DATABASE_URL_TEST as string);
let app: Express;
let admin: Actor;
let fx: OrgFixture;
let otherDepartmentId: string;
let dayShift: string;
let nightShift: string;
let seq = 0;
const no = () => `AP${String(++seq).padStart(4, '0')}`;

const run = (employeeIds: string[] | undefined, from = D, to = D) =>
  processService.processRange({ ...(employeeIds && { employeeIds }), from, to });

async function queuedJobs(): Promise<{ id: string; state: string; data: AttendanceProcessJob }[]> {
  const [rows] = await sequelize.query(
    `SELECT id, state, data FROM pgboss.job WHERE name = :name ORDER BY created_on`,
    { replacements: { name: QUEUES.attendanceProcess } },
  );
  return rows as { id: string; state: string; data: AttendanceProcessJob }[];
}

async function waitFor<T>(probe: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  await boss.start();
  setBoss(boss);
  await ensureQueues(boss);
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
  fx = await createOrgFixture();
  const [rows] = await testSequelize.query(
    `INSERT INTO departments (company_id, code, name) VALUES (:companyId, 'TOP3', 'Night Ops')
     RETURNING id`,
    { replacements: { companyId: fx.companyId } },
  );
  otherDepartmentId = (rows as { id: string }[])[0]!.id;
});

beforeEach(async () => {
  await clearEmployees();
  await clearAttendance();
  await boss.deleteAllJobs(QUEUES.attendanceProcess);
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
  dayShift = await createSchedule(app, admin);
  nightShift = await createSchedule(app, admin, '22:00', '07:00', '02:00');
  // Fixed-department schedules: TOPS days, TOP3 nights.
  await assignSchedule('DEPARTMENT', fx.departmentId, dayShift);
  await assignSchedule('DEPARTMENT', otherDepartmentId, nightShift);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await boss.deleteAllJobs(QUEUES.attendanceProcess);
  setBoss(undefined);
  await boss.stop({ graceful: true, timeout: 5000 });
  await sequelize.close();
  await testSequelize.close();
});

describe('golden cases end to end through the database', () => {
  it('G1 normal day: worked 487, regular 480, PRESENT, OK', async () => {
    const e = await hireEmployee(fx, no());
    const inId = await insertLog(e, `${D}T07:58`, 'IN');
    const outId = await insertLog(e, `${D}T17:05`, 'OUT');
    const result = await run([e]);
    expect(result).toMatchObject({ written: 1, unchanged: 0, errors: [], lockedDates: [] });
    const r = (await recordOn(e, D))!;
    expect(r).toMatchObject({
      worked_min: 487,
      regular_min: 480,
      late_min: 0,
      undertime_min: 0,
      ot_candidate_min: 0,
      nd_min: 0,
      flags: ['PRESENT'],
      status: 'OK',
      rest_day: false,
      first_in: `${D}T07:58:00`,
      approved: false,
    });
    expect(r.computed_from.logIds.sort()).toEqual([inId, outId].sort());
    expect(r.computed_from.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('G7 overnight: the 07:02 OUT next morning attributes to D (nd 420)', async () => {
    const e = await hireEmployee(fx, no(), { departmentId: otherDepartmentId });
    await insertLog(e, `${D}T21:55`, 'IN');
    await insertLog(e, '2026-12-02T07:02', 'OUT');
    await run([e], D, '2026-12-02');
    expect(await recordOn(e, D)).toMatchObject({
      worked_min: 487,
      regular_min: 480,
      nd_min: 420,
      nd_ot_min: 0,
      flags: ['PRESENT'],
      status: 'OK',
    });
    // D+1 is a workday with no logs of its own: the 07:02 OUT is not counted twice.
    expect(await recordOn(e, '2026-12-02')).toMatchObject({
      flags: ['NO_LOGS'],
      status: 'PENDING_REVIEW',
      worked_min: 0,
    });
  });

  it('G14 workday without logs: NO_LOGS, PENDING_REVIEW, never ABSENT', async () => {
    const e = await hireEmployee(fx, no());
    await run([e]);
    expect(await recordOn(e, D)).toMatchObject({
      flags: ['NO_LOGS'],
      status: 'PENDING_REVIEW',
      worked_min: 0,
    });
  });

  it('rest days get a record, unscheduled days only with logs (NO_SCHEDULE)', async () => {
    const e = await hireEmployee(fx, no());
    await run([e], '2026-12-05', '2026-12-06'); // Sat, Sun
    expect((await records(e)).map((r) => [r.work_date, r.flags, r.status])).toEqual([
      ['2026-12-05', ['REST_DAY'], 'OK'],
      ['2026-12-06', ['REST_DAY'], 'OK'],
    ]);

    const loose = await hireEmployee(fx, no(), { departmentId: otherDepartmentId });
    await testSequelize.query(
      "DELETE FROM schedule_assignments WHERE target_type = 'DEPARTMENT' AND target_id = :id",
      {
        replacements: { id: otherDepartmentId },
      },
    );
    await insertLog(loose, `${D}T09:00`, 'IN');
    await insertLog(loose, `${D}T15:00`, 'OUT');
    await run([loose], D, '2026-12-02');
    const rows = await records(loose);
    expect(rows.map((r) => r.work_date)).toEqual([D]);
    expect(rows[0]).toMatchObject({
      flags: ['PRESENT', 'NO_SCHEDULE'],
      status: 'PENDING_REVIEW',
      worked_min: 360,
    });
    expect(rows[0]!.computed_from).toMatchObject({ logIds: expect.any(Array) });
  });

  it('stray logs give STRAY_LOG; holidays are attached by branch on the date', async () => {
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    const strayId = await insertLog(e, `${D}T02:00`, null);
    const [h] = await testSequelize.query(
      `INSERT INTO holidays ("date", name, holiday_type, source_reference)
       VALUES ('2026-12-02', 'DEMO Regular', 'REGULAR', 'DEMO proclamation') RETURNING id`,
    );
    const holidayId = (h as { id: string }[])[0]!.id;
    await testSequelize.query(
      `INSERT INTO holidays ("date", name, holiday_type, branch_id)
       VALUES ('2026-12-03', 'DEMO Local elsewhere', 'LOCAL', :branchId)`,
      { replacements: { branchId: fx.otherBranchId } },
    );
    await run([e], D, '2026-12-03');
    const stray = (await recordOn(e, D))!;
    expect(stray).toMatchObject({
      worked_min: 480,
      flags: ['PRESENT', 'STRAY_LOG'],
      status: 'PENDING_REVIEW',
    });
    expect(stray.computed_from.ignored).toEqual([{ logId: strayId, reason: 'OUTSIDE_WINDOW' }]);
    expect(await recordOn(e, '2026-12-02')).toMatchObject({
      flags: ['HOLIDAY'],
      status: 'OK',
      holiday_ids: [holidayId],
    });
    // Another branch's local holiday does not apply.
    expect(await recordOn(e, '2026-12-03')).toMatchObject({ flags: ['NO_LOGS'], holiday_ids: [] });
  });

  it('voided logs are ignored as VOIDED and declared breaks replace gaps', async () => {
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    const wrong = await insertLog(e, `${D}T10:00`, 'OUT', 'DEV2');
    await testSequelize.query(
      `INSERT INTO attendance_log_voids (log_id, reason, voided_by) VALUES (:id, 'Wrong scan', :by)`,
      { replacements: { id: wrong, by: admin.id } },
    );
    await testSequelize.query(
      `INSERT INTO attendance_declared_breaks (employee_id, work_date, minutes) VALUES (:e, :d, 90)`,
      { replacements: { e, d: D } },
    );
    await run([e]);
    const r = (await recordOn(e, D))!;
    expect(r).toMatchObject({ break_min: 90, worked_min: 450, undertime_min: 30, status: 'OK' });
    expect(r.computed_from.ignored).toEqual([{ logId: wrong, reason: 'VOIDED' }]);
  });
});

describe('processRange rules', () => {
  it('processing twice is a no-op: no rewritten rows, no audit rows', async () => {
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T07:58`, 'IN');
    await insertLog(e, `${D}T17:05`, 'OUT');
    const first = await run([e], D, '2026-12-04');
    expect(first.written).toBe(4);
    const before = await records(e);
    const auditCount = async () => {
      const [rows] = await testSequelize.query('SELECT count(*)::int AS n FROM audit.audit_logs');
      return (rows as { n: number }[])[0]!.n;
    };
    const audited = await auditCount();
    const again = await run([e], D, '2026-12-04');
    expect(again).toMatchObject({ written: 0, unchanged: 4, removed: 0 });
    expect(await records(e)).toEqual(before);
    expect(await auditCount()).toBe(audited);

    // A new log changes the input hash: only that day is rewritten.
    await insertLog(e, '2026-12-02T08:00', 'IN');
    await insertLog(e, '2026-12-02T17:00', 'OUT');
    expect(await run([e], D, '2026-12-04')).toMatchObject({ written: 1, unchanged: 3 });
  });

  it('never touches a locked date and sets the covering payroll period', async () => {
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T08:15`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    await run([e], D, D);
    const lockedBefore = (await recordOn(e, D))!;
    expect(lockedBefore.late_min).toBe(15);
    const periodId = await approvePeriod('2026-11-26', D);
    const [open] = await testSequelize.query(
      `INSERT INTO payroll_periods (code, frequency, start_date, end_date)
       VALUES ('OPEN1', 'SEMI_MONTHLY', '2026-12-02', '2026-12-15') RETURNING id`,
    );
    const openId = (open as { id: string }[])[0]!.id;
    await insertLog(e, `${D}T19:00`, 'OUT', 'DEV2');
    const result = await run([e], D, '2026-12-02');
    expect(result.lockedDates).toEqual([D]);
    expect(await recordOn(e, D)).toEqual(lockedBefore);
    expect(lockedBefore.payroll_period_id).toBeNull();
    expect((await recordOn(e, '2026-12-02'))!.payroll_period_id).toBe(openId);
    expect(periodId).toBeTruthy();
    // An entirely locked range does nothing at all.
    expect(await run([e], D, D)).toMatchObject({ employees: 0, written: 0, lockedDates: [D] });
  });

  it('never rewrites an approved record', async () => {
    const e = await hireEmployee(fx, no());
    await run([e]);
    await testSequelize.query('UPDATE daily_attendance_records SET approved = true');
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    expect(await run([e])).toMatchObject({ written: 0 });
    expect(await recordOn(e, D)).toMatchObject({ flags: ['NO_LOGS'], approved: true });
  });

  it('F24: only ACTIVE, ON_LEAVE and SUSPENDED days get records; stale ones are removed', async () => {
    const onLeave = await hireEmployee(fx, no(), { status: 'ON_LEAVE' });
    const suspended = await hireEmployee(fx, no(), { status: 'SUSPENDED' });
    const leaver = await hireEmployee(fx, no());
    await run([onLeave, suspended, leaver], D, '2026-12-02');
    expect((await records()).length).toBe(6);

    await testSequelize.query(
      `UPDATE employee_status_history SET valid_to = '2026-12-01' WHERE employee_id = :id;
       INSERT INTO employee_status_history (employee_id, valid_from, status)
       VALUES (:id, '2026-12-02', 'RESIGNED')`,
      { replacements: { id: leaver } },
    );
    const result = await run([onLeave, suspended, leaver], D, '2026-12-02');
    expect(result.removed).toBe(1);
    expect((await records(leaver)).map((r) => r.work_date)).toEqual([D]);
    // Whole-company processing picks active employees only.
    const all = await run(undefined, '2026-12-03', '2026-12-03');
    expect(all.employees).toBe(2);
    expect((await records(leaver)).map((r) => r.work_date)).toEqual([D]);
  });

  it('a malformed schedule is reported per employee and never fails the batch', async () => {
    const good = await hireEmployee(fx, no());
    const bad = await hireEmployee(fx, no());
    const [s] = await testSequelize.query(
      `INSERT INTO work_schedules (code, name, shift_type) VALUES ('BROKEN', 'Broken', 'FIXED')
       RETURNING id`,
    );
    const broken = (s as { id: string }[])[0]!.id;
    // Legacy data: day keys 1-6 only (Sunday missing), which the API would never accept.
    for (let k = 1; k <= 6; k += 1) {
      await testSequelize.query(
        `INSERT INTO work_schedule_days (schedule_id, day_key, is_rest_day, start_time, end_time,
           break_minutes, expected_minutes)
         VALUES (:id, :k, false, '08:00', '17:00', 60, 480)`,
        { replacements: { id: broken, k } },
      );
    }
    await assignSchedule('EMPLOYEE', bad, broken);
    // Monday 2026-12-07 resolves; the range edge (Sunday) needs the missing key.
    await insertLog(good, '2026-12-07T08:00', 'IN');
    await insertLog(good, '2026-12-07T17:00', 'OUT');
    const result = await run([good, bad], '2026-12-07', '2026-12-07');
    expect(result.errors).toEqual([
      { employeeId: bad, code: 'SCHEDULE_INVALID', message: expect.stringContaining('BROKEN') },
    ]);
    expect(await recordOn(good, '2026-12-07')).toMatchObject({ flags: ['PRESENT'], status: 'OK' });
    const flagged = (await recordOn(bad, '2026-12-07'))!;
    expect(flagged).toMatchObject({ flags: ['NO_SCHEDULE'], status: 'PENDING_REVIEW' });
    expect(flagged.computed_from.error).toBe('SCHEDULE_INVALID');
  });

  it('attributes each log once at a policy-version boundary (no double count)', async () => {
    // v1 (tolerance 240, OT tail 480) up to D; v2 (60 / 60) from D+1.
    await testSequelize.query(
      `UPDATE attendance_policies SET valid_to = :d WHERE version = 1;
       INSERT INTO attendance_policies (version, label, valid_from, grace_minutes, late_mode,
         late_rounding, undertime_rounding, duplicate_scan_seconds, min_ot_minutes,
         attribution_tolerance_minutes, ot_tail_minutes, nd_start, nd_end, normal_day_minutes,
         activated_at)
       SELECT 2, 'Test v2', '2026-12-02', grace_minutes, late_mode, late_rounding,
         undertime_rounding, duplicate_scan_seconds, min_ot_minutes, 60, 60, nd_start, nd_end,
         normal_day_minutes, now()
       FROM attendance_policies WHERE version = 1`,
      { replacements: { d: D } },
    );
    try {
      const e = await hireEmployee(fx, no());
      await insertLog(e, `${D}T08:00`, 'IN');
      await insertLog(e, `${D}T17:00`, 'OUT');
      // Inside D's v1 OT tail, but stray under v2 (its calendar date's version).
      const late = await insertLog(e, '2026-12-02T00:30', null);
      await run([e], D, '2026-12-02');
      const day = (await recordOn(e, D))!;
      expect(day).toMatchObject({ worked_min: 480, flags: ['PRESENT'], status: 'OK' });
      expect(day.computed_from.logIds).not.toContain(late);
      const next = (await recordOn(e, '2026-12-02'))!;
      expect(next.flags).toEqual(['NO_LOGS', 'STRAY_LOG']);
      expect(next.computed_from.ignored).toEqual([{ logId: late, reason: 'OUTSIDE_WINDOW' }]);
    } finally {
      await resetAttendanceConfig();
    }
  });

  it('serialises two runs for one employee with an advisory lock (no stale overwrite)', async () => {
    const e = await hireEmployee(fx, no());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    const slow = createProcessService({
      afterRead: async () => {
        reached();
        await gate;
      },
    });
    const stale = slow.processRange({ employeeIds: [e], from: D, to: D });
    await atGate; // read: no logs yet; now holding the lock
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    const fresh = processService.processRange({ employeeIds: [e], from: D, to: D });
    await waitFor(async () => {
      const [rows] = await testSequelize.query(
        "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
      );
      return (rows as { n: number }[])[0]!.n > 0;
    });
    release();
    await stale;
    expect((await fresh).written).toBe(1);
    expect(await recordOn(e, D)).toMatchObject({ worked_min: 480, flags: ['PRESENT'] });
  });

  it('runs a constant number of queries for 10 and for 40 employees', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const e = await hireEmployee(fx, no(), {
        departmentId: i % 2 === 0 ? fx.departmentId : otherDepartmentId,
      });
      ids.push(e);
      await insertLog(e, `${D}T07:5${i % 10}`, 'IN');
      await insertLog(e, `${D}T17:0${i % 10}`, 'OUT');
    }
    const spy = vi.spyOn(sequelize, 'query');
    await run(ids.slice(0, 10), D, '2026-12-03');
    const small = spy.mock.calls.length;
    spy.mockClear();
    await run(ids, D, '2026-12-03');
    const large = spy.mock.calls.length;
    // START, advisory lock, periods FOR SHARE, 15 reads (locked dates twice), one upsert, COMMIT.
    expect(small).toBeLessThanOrEqual(19);
    expect(large).toBe(small);
    expect((await records()).length).toBe(120);
  });
});

describe('recompute.enqueueForWindow', () => {
  async function seedRecords(): Promise<{ dayA: string; dayB: string; night: string }> {
    const dayA = await hireEmployee(fx, no());
    const dayB = await hireEmployee(fx, no(), { branchId: fx.otherBranchId });
    const night = await hireEmployee(fx, no(), { departmentId: otherDepartmentId });
    await run([dayA, dayB, night], D, '2026-12-03');
    return { dayA, dayB, night };
  }
  const enqueued = async () =>
    (await queuedJobs()).map((j) => ({
      ids: [...j.data.employeeIds].sort(),
      from: j.data.from,
      to: j.data.to,
    }));

  it('expands department, branch, schedule and all-employee scopes to employees with records', async () => {
    const { dayA, dayB, night } = await seedRecords();
    await attendanceRecompute.enqueueForWindow({
      from: '2026-12-02',
      to: '2026-12-02',
      target: { type: 'DEPARTMENT', id: otherDepartmentId },
      reason: 'test',
    });
    // I2: widened a day each side (the window's existing records on 12-01..12-03).
    expect(await enqueued()).toEqual([{ ids: [night], from: D, to: '2026-12-03' }]);

    await boss.deleteAllJobs(QUEUES.attendanceProcess);
    await attendanceRecompute.enqueueForWindow({
      from: D,
      to: '2026-12-31',
      target: { type: 'BRANCH', id: fx.otherBranchId },
      reason: 'test',
    });
    // Capped to the existing records' span.
    expect(await enqueued()).toEqual([{ ids: [dayB], from: D, to: '2026-12-03' }]);

    await boss.deleteAllJobs(QUEUES.attendanceProcess);
    await attendanceRecompute.enqueueForWindow({
      from: D,
      to: null,
      scheduleId: dayShift,
      reason: 'schedule.updated',
    });
    expect(await enqueued()).toEqual([{ ids: [dayA, dayB].sort(), from: D, to: '2026-12-03' }]);

    await boss.deleteAllJobs(QUEUES.attendanceProcess);
    await attendanceRecompute.enqueueForWindow({ from: D, to: D, allEmployees: true, reason: 'x' });
    // Widened to 11-30..12-02; records start on D.
    expect(await enqueued()).toEqual([
      { ids: [dayA, dayB, night].sort(), from: D, to: '2026-12-02' },
    ]);
  });

  it('a department move found through employment history on each date', async () => {
    const { dayA } = await seedRecords();
    // dayA moves to the night department from 2026-12-03.
    await testSequelize.query(
      `UPDATE employment_history SET valid_to = '2026-12-02' WHERE employee_id = :id;
       INSERT INTO employment_history
         (employee_id, valid_from, branch_id, department_id, position_id, employment_type_id)
       VALUES (:id, '2026-12-03', :branchId, :dept, :positionId, :typeId)`,
      {
        replacements: {
          id: dayA,
          branchId: fx.branchId,
          dept: otherDepartmentId,
          positionId: fx.positionId,
          typeId: fx.employmentTypeId,
        },
      },
    );
    // The window widens a day each side (to 12-02), still before the move.
    await attendanceRecompute.enqueueForWindow({
      from: '2026-12-01',
      to: '2026-12-01',
      target: { type: 'DEPARTMENT', id: otherDepartmentId },
      reason: 'test',
    });
    expect((await enqueued()).flatMap((j) => j.ids)).not.toContain(dayA);
  });

  it('with a transaction: enqueues after commit, nothing on rollback, never on locked dates', async () => {
    const { dayA } = await seedRecords();
    await sequelize
      .transaction(async (t) => {
        await attendanceRecompute.enqueueForWindow(
          { from: D, to: D, employeeIds: [dayA], reason: 'x' },
          t,
        );
        throw new Error('rollback');
      })
      .catch(() => undefined);
    expect(await queuedJobs()).toEqual([]);

    await sequelize.transaction(async (t) => {
      await attendanceRecompute.enqueueForWindow(
        { from: D, to: null, employeeIds: [dayA], reason: 'x' },
        t,
      );
      expect(await queuedJobs()).toEqual([]);
    });
    expect(await enqueued()).toEqual([{ ids: [dayA], from: D, to: '2026-12-03' }]);

    await boss.deleteAllJobs(QUEUES.attendanceProcess);
    await approvePeriod('2026-11-26', '2026-12-10');
    await attendanceRecompute.enqueueForWindow({
      from: D,
      to: null,
      allEmployees: true,
      reason: 'x',
    });
    expect(await queuedJobs()).toEqual([]);
  });

  it('employment and status changes through the API recompute that employee from the date', async () => {
    const { dayA, night } = await seedRecords();
    const move = await call(app, admin, 'POST', `/api/v1/employees/${dayA}/employment`, {
      branchId: fx.branchId,
      departmentId: otherDepartmentId,
      positionId: fx.positionId,
      employmentTypeId: fx.employmentTypeId,
      validFrom: '2026-12-02',
      reason: 'Moved to the night team',
    });
    expect(move.status, JSON.stringify(move.body)).toBe(200);
    expect(await enqueued()).toEqual([{ ids: [dayA], from: D, to: '2026-12-03' }]);

    await boss.deleteAllJobs(QUEUES.attendanceProcess);
    const status = await call(app, admin, 'POST', `/api/v1/employees/${night}/status`, {
      status: 'RESIGNED',
      validFrom: '2026-12-03',
      reason: 'Resigned from the company',
    });
    expect(status.status, JSON.stringify(status.body)).toBe(200);
    expect(await enqueued()).toEqual([{ ids: [night], from: '2026-12-02', to: '2026-12-03' }]);
  });

  it('coalesces every window of one transaction into one pass after commit', async () => {
    const { dayA, dayB } = await seedRecords();
    await sequelize.transaction(async (t) => {
      const hook = vi.spyOn(t, 'afterCommit');
      for (let i = 0; i < 5; i += 1) {
        await attendanceRecompute.enqueueForWindow(
          { from: D, to: D, employeeIds: [dayA], reason: 'employment.changed' },
          t,
        );
      }
      await sequelize.transaction({ transaction: t }, (sp) =>
        attendanceRecompute.enqueueForWindow(
          { from: '2026-12-02', to: '2026-12-03', employeeIds: [dayB], reason: 'status.changed' },
          sp,
        ),
      );
      expect(hook).toHaveBeenCalledTimes(1);
    });
    expect(await enqueued()).toEqual([{ ids: [dayA, dayB].sort(), from: D, to: '2026-12-03' }]);
    expect(
      coalesceWindows([
        { from: D, to: D, allEmployees: true, reason: 'a' },
        { from: '2026-11-01', to: null, allEmployees: true, reason: 'b' },
        { from: D, to: D, scheduleId: 'x', reason: 'c' },
        { from: D, to: D, scheduleId: 'x', reason: 'c' },
      ]),
    ).toEqual([
      { from: '2026-11-01', to: null, reason: 'a,b', allEmployees: true },
      { from: D, to: D, scheduleId: 'x', reason: 'c' },
    ]);
  });

  it('splits recompute spans into jobs of at most 62 days', async () => {
    const e = await hireEmployee(fx, no());
    await run([e], '2026-09-01', '2026-09-01');
    await run([e], D, D);
    await attendanceRecompute.enqueueForWindow({
      from: '2026-01-01',
      to: '2026-12-31',
      allEmployees: true,
      reason: 'attendance_policy.activated',
    });
    expect(await enqueued()).toEqual([
      { ids: [e], from: '2026-09-01', to: '2026-11-01' },
      { ids: [e], from: '2026-11-02', to: D },
    ]);
  });

  it('chunks 50 employees per job with a stable singleton key', async () => {
    const ids = Array.from(
      { length: 120 },
      (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    const jobIds = await enqueueProcessJobs(ids, D, D, 'x', null);
    expect(jobIds).toHaveLength(3);
    const jobs = await queuedJobs();
    expect(jobs.map((j) => j.data.employeeIds.length)).toEqual([50, 50, 20]);
    // Same request again while queued: the queued jobs absorb it.
    expect(await enqueueProcessJobs([...ids].reverse(), D, D, 'x', null)).toEqual(jobIds);
    expect(await queuedJobs()).toHaveLength(3);
  });
});

describe('attendance-process queue', () => {
  it('has the stately policy, 3 retries, 15 s delay and 30 min expiry', async () => {
    expect(await boss.getQueue(QUEUES.attendanceProcess)).toMatchObject({
      policy: 'stately',
      retryLimit: 3,
      retryDelay: 15,
      expireInSeconds: 1800,
    });
  });

  it('F3: a recompute sent while the same key runs is queued and sees the new data', async () => {
    const e = await hireEmployee(fx, no());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const handler = createAttendanceProcessHandler({
      service: {
        async processRange(input) {
          calls += 1;
          // The first job computes before the new logs exist, then stays active until released.
          const r = await processService.processRange(input);
          if (calls === 1) await gate;
          return r;
        },
      },
    });
    await boss.work<AttendanceProcessJob>(
      QUEUES.attendanceProcess,
      { includeMetadata: true, perJobResults: true, pollingIntervalSeconds: 0.5 },
      (jobs) => handler(jobs as JobWithMetadata<AttendanceProcessJob>[]),
    );
    try {
      const [first] = await enqueueProcessJobs([e], D, D, 'first', null);
      await waitFor(async () => calls === 1 && (await recordOn(e, D)) !== undefined);
      expect(await recordOn(e, D)).toMatchObject({ flags: ['NO_LOGS'] });
      await insertLog(e, `${D}T08:00`, 'IN');
      await insertLog(e, `${D}T17:00`, 'OUT');
      const [second] = await enqueueProcessJobs([e], D, D, 'second', null);
      expect(second).not.toBe(first);
      release();
      await waitFor(async () => {
        const jobs = await queuedJobs();
        return jobs.length === 2 && jobs.every((j) => j.state === 'completed');
      });
      expect(calls).toBe(2);
      expect(await recordOn(e, D)).toMatchObject({ worked_min: 480, flags: ['PRESENT'] });
    } finally {
      release();
      await boss.offWork(QUEUES.attendanceProcess);
    }
  }, 30_000);
});

describe('final review I2: recompute windows widen by a day each side', () => {
  const D2 = '2026-12-02';
  const D3 = '2026-12-03';
  const runQueued = async () => {
    for (const j of await queuedJobs()) await processService.processRange(j.data);
  };

  it('an employee window over D also recomputes existing records on D-1 and D+1', async () => {
    const e = await hireEmployee(fx, no());
    await run([e], '2026-11-30', D3);
    await attendanceRecompute.enqueueForWindow({
      from: D2,
      to: D2,
      employeeIds: [e],
      reason: 'test',
    });
    expect((await queuedJobs()).map((j) => [j.data.from, j.data.to])).toEqual([[D, D3]]);
  });

  it('an override turning D into a night shift: D+1 no longer lists the moved morning log', async () => {
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T22:00`, null);
    const morning = await insertLog(e, `${D2}T06:55`, null);
    await insertLog(e, `${D2}T17:00`, null);
    await run([e], D, D2);
    expect((await recordOn(e, D2))!.computed_from.logIds).toContain(morning);

    const res = await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
      employeeId: e,
      workDate: D,
      isRestDay: false,
      startTime: '22:00',
      endTime: '07:00',
      breakMinutes: 60,
      breakPaid: false,
      breakStart: '02:00',
      expectedMinutes: 480,
      reason: 'Covering the night desk',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await waitFor(async () => (await queuedJobs()).length > 0);
    await runQueued();
    expect((await recordOn(e, D))!.computed_from.logIds).toContain(morning);
    expect((await recordOn(e, D2))!.computed_from.logIds).not.toContain(morning);
  });
});
