import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { createBoss, setBoss } from '../src/jobs/boss.ts';
import { ensureQueues, QUEUES } from '../src/jobs/queues.ts';
import { createProcessService, processService } from '../src/modules/attendance/process.service.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, createUser, sessionFor, type Actor } from './setup/actors.ts';
import {
  approvePeriod,
  assignSchedule,
  clearAttendance,
  createSchedule,
  D,
  hireEmployee,
  insertLog,
  recordOn,
} from './setup/attendance.ts';
import { resetDb, testSequelize } from './setup/db.ts';
import { clearEmployees, createOrgFixture, type OrgFixture } from './setup/employees.ts';

const boss = createBoss(process.env.DATABASE_URL_TEST as string);
let app: Express;
let admin: Actor;
let hr: Actor;
let fx: OrgFixture;
let seq = 0;
const no = () => `AR${String(++seq).padStart(4, '0')}`;

async function jobsData(): Promise<{ employeeIds: string[]; from: string; to: string }[]> {
  const [rows] = await sequelize.query(
    'SELECT data FROM pgboss.job WHERE name = :name ORDER BY created_on',
    { replacements: { name: QUEUES.attendanceProcess } },
  );
  return (rows as { data: { employeeIds: string[]; from: string; to: string } }[]).map(
    (r) => r.data,
  );
}

const manual = (actor: Actor, body: object) =>
  call(app, actor, 'POST', '/api/v1/attendance/manual-logs', body);

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  await boss.start();
  setBoss(boss);
  await ensureQueues(boss);
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
  hr = await actorWith(['PAYROLL_OFFICER']);
  fx = await createOrgFixture();
});

beforeEach(async () => {
  await clearEmployees();
  await clearAttendance();
  await boss.deleteAllJobs(QUEUES.attendanceProcess);
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
  await assignSchedule('BRANCH', fx.branchId, await createSchedule(app, admin));
});

afterAll(async () => {
  await boss.deleteAllJobs(QUEUES.attendanceProcess);
  setBoss(undefined);
  await boss.stop({ graceful: true, timeout: 5000 });
  await sequelize.close();
  await testSequelize.close();
});

describe('GET /attendance/records', () => {
  it('lists records with filters and pagination', async () => {
    const a = await hireEmployee(fx, no());
    const b = await hireEmployee(fx, no(), { branchId: fx.otherBranchId });
    await assignSchedule('BRANCH', fx.otherBranchId, await createSchedule(app, admin));
    await insertLog(a, `${D}T08:00`, 'IN');
    await insertLog(a, `${D}T17:00`, 'OUT');
    await processService.processRange({ employeeIds: [a, b], from: D, to: '2026-12-02' });

    const all = await call(app, hr, 'GET', `/api/v1/attendance/records?from=${D}&to=2026-12-02`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.meta).toEqual({ page: 1, pageSize: 25, total: 4 });
    expect(all.body.data[0]).toMatchObject({
      employeeId: a,
      workDate: D,
      flags: ['PRESENT'],
      status: 'OK',
      workedMin: 480,
      firstIn: `${D}T08:00:00+08:00`,
      lastOut: `${D}T17:00:00+08:00`,
    });

    const q = (s: string) =>
      call(app, hr, 'GET', `/api/v1/attendance/records?from=${D}&to=2026-12-02&${s}`);
    expect((await q('status=PENDING_REVIEW')).body.meta.total).toBe(3);
    expect(
      (await q('flag=PRESENT')).body.data.map((r: { employeeId: string }) => r.employeeId),
    ).toEqual([a]);
    expect((await q(`branchId=${fx.otherBranchId}`)).body.meta.total).toBe(2);
    expect((await q(`employeeId=${b}&departmentId=${fx.departmentId}`)).body.meta.total).toBe(2);
    const page = await q('pageSize=3&page=2');
    expect(page.body.data).toHaveLength(1);

    expect((await q('flag=NOPE')).status).toBe(400);
    const tooLong = await call(
      app,
      hr,
      'GET',
      '/api/v1/attendance/records?from=2026-01-01&to=2026-12-31',
    );
    expect(tooLong.status).toBe(400);
  });

  it('shows one record with used and ignored logs, adjustments and resolution', async () => {
    const e = await hireEmployee(fx, no());
    const inId = await insertLog(e, `${D}T08:00`, 'IN');
    const dup = await insertLog(e, `${D}T08:00:30`, 'IN', 'DEV2');
    const outId = await insertLog(e, `${D}T17:00`, 'OUT');
    await processService.processRange({ employeeIds: [e], from: D, to: D });
    const res = await call(app, hr, 'GET', `/api/v1/attendance/records/${e}/${D}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.usedLogs.map((l: { id: string }) => l.id)).toEqual([inId, outId]);
    expect(res.body.usedLogs[0]).toMatchObject({
      at: `${D}T08:00:00`,
      type: 'IN',
      source: 'IMPORT',
    });
    expect(res.body.ignoredLogs).toEqual([
      expect.objectContaining({ id: dup, ignoredReason: 'DUPLICATE_SCAN' }),
    ]);
    expect(res.body.adjustments).toEqual([]);
    expect(res.body.resolution).toBeNull();

    expect((await call(app, hr, 'GET', `/api/v1/attendance/records/${e}/2026-12-02`)).status).toBe(
      404,
    );
    expect((await call(app, hr, 'GET', `/api/v1/attendance/records/${e}/not-a-date`)).status).toBe(
      400,
    );
  });
});

describe('POST /attendance/process', () => {
  it('202 with job ids (50 employees per job); locked dates skipped and reported (F29)', async () => {
    const a = await hireEmployee(fx, no());
    const b = await hireEmployee(fx, no());
    await hireEmployee(fx, no(), { status: 'RESIGNED' });
    await approvePeriod('2026-11-26', D);

    const res = await call(app, hr, 'POST', '/api/v1/attendance/process', {
      from: D,
      to: '2026-12-03',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.jobIds).toHaveLength(1);
    expect(res.body.lockedDates).toEqual([D]);
    expect(await jobsData()).toEqual([
      expect.objectContaining({ employeeIds: [a, b].sort(), from: D, to: '2026-12-03' }),
    ]);

    const locked = await call(app, hr, 'POST', '/api/v1/attendance/process', { from: D, to: D });
    expect(locked.status).toBe(409);
    expect(locked.body.error).toMatchObject({ code: 'PERIOD_LOCKED' });

    const one = await call(app, hr, 'POST', '/api/v1/attendance/process', {
      from: '2026-12-02',
      to: '2026-12-02',
      employeeIds: [b],
    });
    expect(one.status).toBe(202);
    expect((await jobsData()).at(-1)).toMatchObject({ employeeIds: [b] });

    const bad = await call(app, hr, 'POST', '/api/v1/attendance/process', {
      from: D,
      to: '2026-11-01',
    });
    expect(bad.status).toBe(400);
  });
});

describe('POST /attendance/manual-logs', () => {
  it('a job running concurrently with a manual entry never drops the manual log', async () => {
    const e = await hireEmployee(fx, no());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    // The "job": reads (no logs yet) while holding E's lock, then waits before writing.
    const job = createProcessService({
      afterRead: async () => {
        reached();
        await gate;
      },
    }).processRange({ employeeIds: [e], from: D, to: D });
    await atGate;
    const entry = manual(hr, {
      employeeId: e,
      workDate: D,
      logs: [
        { at: `${D}T08:00`, type: 'IN' },
        { at: `${D}T17:00`, type: 'OUT' },
      ],
      reason: 'Biometric device was offline',
    }).then((r) => r);
    // The entry has committed its logs and its recompute now waits for E's lock.
    for (let i = 0; ; i += 1) {
      const [rows] = await testSequelize.query(
        "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
      );
      if ((rows as { n: number }[])[0]!.n > 0) break;
      if (i > 200) throw new Error('the manual entry never waited for the lock');
      await new Promise((r) => setTimeout(r, 50));
    }
    release();
    expect((await job).written).toBe(1); // the stale NO_LOGS result, written first
    const res = await entry;
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const record = (await recordOn(e, D))!;
    expect(record).toMatchObject({ worked_min: 480, flags: ['PRESENT'], status: 'OK' });
    expect([...record.computed_from.logIds].sort()).toEqual([...res.body.logIds].sort());
  });

  it('stores MANUAL logs with adjustments and an audit row, then computes the day', async () => {
    const e = await hireEmployee(fx, no());
    const res = await manual(hr, {
      employeeId: e,
      workDate: D,
      logs: [
        { at: `${D}T08:00`, type: 'IN' },
        { at: `${D}T09:00:00Z`, type: 'OUT' }, // 17:00 Manila
      ],
      reason: 'Biometric device was offline',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.logIds).toHaveLength(2);
    expect(res.body.record).toMatchObject({ workDate: D, workedMin: 480, flags: ['PRESENT'] });

    const [logs] = await testSequelize.query(
      `SELECT source, log_type, entered_by, reason, device_id,
         to_char(logged_at AT TIME ZONE 'Asia/Manila', 'HH24:MI') AS t
       FROM raw_attendance_logs ORDER BY logged_at`,
    );
    expect(logs).toEqual([
      {
        source: 'MANUAL',
        log_type: 'IN',
        entered_by: hr.id,
        reason: 'Biometric device was offline',
        device_id: null,
        t: '08:00',
      },
      {
        source: 'MANUAL',
        log_type: 'OUT',
        entered_by: hr.id,
        reason: 'Biometric device was offline',
        device_id: null,
        t: '17:00',
      },
    ]);
    const detail = await call(app, hr, 'GET', `/api/v1/attendance/records/${e}/${D}`);
    expect(detail.body.adjustments).toHaveLength(2);
    expect(detail.body.adjustments[0]).toMatchObject({
      field: 'log',
      oldValue: null,
      newValue: { at: `${D}T08:00:00`, type: 'IN', source: 'MANUAL' },
      source: 'MANUAL',
      actorId: hr.id,
    });
    const [audit] = await testSequelize.query(
      "SELECT resource_id, reason FROM audit.audit_logs WHERE action = 'attendance.manual_entry'",
    );
    expect(audit).toEqual([{ resource_id: e, reason: 'Biometric device was offline' }]);

    // F27: the same time and type again.
    const again = await manual(hr, {
      employeeId: e,
      workDate: D,
      logs: [{ at: `${D}T08:00:00+08:00`, type: 'IN' }],
      reason: 'Biometric device was offline',
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('LOG_EXISTS');
    const [count] = await testSequelize.query('SELECT count(*)::int AS n FROM raw_attendance_logs');
    expect((count as { n: number }[])[0]!.n).toBe(2);
  });

  it('409 PERIOD_LOCKED on a locked date; 400 for short reasons and far-off times; 404 unknown', async () => {
    const e = await hireEmployee(fx, no());
    await approvePeriod('2026-11-26', D);
    const body = {
      employeeId: e,
      workDate: D,
      logs: [{ at: `${D}T08:00`, type: 'IN' }],
      reason: 'Forgot to clock in today',
    };
    const locked = await manual(hr, body);
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('PERIOD_LOCKED');
    expect(await recordOn(e, D)).toBeUndefined();

    const open = {
      ...body,
      workDate: '2026-12-02',
      logs: [{ at: '2026-12-02T08:00', type: 'IN' }],
    };
    expect((await manual(hr, { ...open, reason: 'short' })).status).toBe(400);
    expect(
      (await manual(hr, { ...open, logs: [{ at: '2026-12-05T08:00', type: 'IN' }] })).status,
    ).toBe(400);
    expect(
      (await manual(hr, { ...open, logs: [{ at: '2026-12-02T08:00', type: null }] })).status,
    ).toBe(400);
    expect(
      (await manual(hr, { ...open, employeeId: '00000000-0000-7000-8000-000000000001' })).status,
    ).toBe(404);
    const [count] = await testSequelize.query('SELECT count(*)::int AS n FROM raw_attendance_logs');
    expect((count as { n: number }[])[0]!.n).toBe(0);
  });

  it('raw logs are insert-only in the database', async () => {
    const e = await hireEmployee(fx, no());
    const id = await insertLog(e, `${D}T08:00`, 'IN');
    await expect(
      sequelize.query("UPDATE raw_attendance_logs SET device_id = 'X' WHERE id = :id", {
        replacements: { id },
      }),
    ).rejects.toThrow(/insert-only/);
    await expect(
      sequelize.query('DELETE FROM raw_attendance_logs WHERE id = :id', { replacements: { id } }),
    ).rejects.toThrow(/insert-only/);
    // The one allowed update: linking an unknown employee (NULL -> id).
    const [rows] = await sequelize.query(
      `INSERT INTO raw_attendance_logs (source, employee_no_raw, logged_at, log_type)
       VALUES ('IMPORT', 'UNKNOWN1', now(), 'IN') RETURNING id`,
    );
    const orphan = (rows as { id: string }[])[0]!.id;
    await sequelize.query('UPDATE raw_attendance_logs SET employee_id = :e WHERE id = :id', {
      replacements: { e, id: orphan },
    });
    await expect(
      sequelize.query('UPDATE raw_attendance_logs SET employee_id = NULL WHERE id = :id', {
        replacements: { id: orphan },
      }),
    ).rejects.toThrow(/insert-only/);
  });
});

describe('GET /me/attendance', () => {
  it('returns only the signed-in employee records; another employee id in the query is ignored', async () => {
    const mine = await hireEmployee(fx, no());
    const other = await hireEmployee(fx, no());
    await processService.processRange({ employeeIds: [mine, other], from: D, to: '2026-12-02' });
    const user = await createUser(['EMPLOYEE']);
    await testSequelize.query('UPDATE users SET employee_id = :mine WHERE id = :id', {
      replacements: { mine, id: user.id },
    });
    const me = await sessionFor(user);

    const res = await call(app, me, 'GET', `/api/v1/me/attendance?from=${D}&to=2026-12-02`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.map((r: { employeeId: string }) => r.employeeId)).toEqual([mine, mine]);

    // IDOR: parameters naming employee B are ignored; only the session's employee is served.
    for (const extra of [`employeeId=${other}`, `id=${other}`]) {
      const idor = await call(
        app,
        me,
        'GET',
        `/api/v1/me/attendance?from=${D}&to=2026-12-02&${extra}`,
      );
      expect(idor.status).toBe(200);
      expect(idor.body.data.map((r: { employeeId: string }) => r.employeeId)).toEqual([mine, mine]);
      expect(JSON.stringify(idor.body)).not.toContain(other);
    }
    // The back-office routes stay closed to an employee.
    expect((await call(app, me, 'GET', `/api/v1/attendance/records/${other}/${D}`)).status).toBe(
      403,
    );
    expect(
      (
        await call(
          app,
          me,
          'GET',
          `/api/v1/attendance/records?from=${D}&to=${D}&employeeId=${other}`,
        )
      ).status,
    ).toBe(403);

    const unlinked = await actorWith(['EMPLOYEE']);
    expect(
      (await call(app, unlinked, 'GET', `/api/v1/me/attendance?from=${D}&to=${D}`)).status,
    ).toBe(404);
  });
});

describe('final review I2: single-day writes recompute the neighbouring days', () => {
  const D0 = '2026-11-30'; // Monday
  const D2 = '2026-12-02';

  async function nightWorker(): Promise<string> {
    const e = await hireEmployee(fx, no());
    await assignSchedule(
      'EMPLOYEE',
      e,
      await createSchedule(app, admin, '22:00', '07:00', '02:00'),
    );
    return e;
  }

  it('a manual OUT on D that belongs to D-1 night shift completes D-1 in the same request', async () => {
    const e = await nightWorker();
    await insertLog(e, `${D0}T22:00`, 'IN');
    await processService.processRange({ employeeIds: [e], from: D0, to: D });
    expect(await recordOn(e, D0)).toMatchObject({ flags: ['INCOMPLETE'] });

    const res = await manual(hr, {
      employeeId: e,
      workDate: D,
      logs: [{ at: `${D}T07:00`, type: 'OUT' }],
      reason: 'Device missed the morning tap out',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await recordOn(e, D0)).toMatchObject({
      flags: ['PRESENT'],
      status: 'OK',
      worked_min: 480,
    });
  });

  it('neighbours are recomputed only when they already have a record, and never on a locked date', async () => {
    const e = await hireEmployee(fx, no());
    // Nothing processed on D-1 or D+1: a manual entry on D does not create records there.
    const res = await manual(hr, {
      employeeId: e,
      workDate: D,
      logs: [
        { at: `${D}T08:00`, type: 'IN' },
        { at: `${D}T17:00`, type: 'OUT' },
      ],
      reason: 'Biometric device was offline',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await recordOn(e, D0)).toBeUndefined();
    expect(await recordOn(e, D2)).toBeUndefined();

    // A locked D-1 does not block a write on D and is not rewritten.
    const f = await nightWorker();
    await insertLog(f, `${D0}T22:00`, 'IN');
    await processService.processRange({ employeeIds: [f], from: D0, to: D });
    const before = await recordOn(f, D0);
    await approvePeriod('2026-11-16', D0);
    const ok = await manual(hr, {
      employeeId: f,
      workDate: D,
      logs: [{ at: `${D}T07:00`, type: 'OUT' }],
      reason: 'Device missed the morning tap out',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(await recordOn(f, D0)).toEqual(before);
  });
});

describe('final review I5: manual entry for an archived, separated employee', () => {
  it('accepts work dates up to the last active day and refuses dates after the separation', async () => {
    const e = await hireEmployee(fx, no());
    const D2 = '2026-12-02';
    const D3 = '2026-12-03';
    // RESIGNED effective D2 (last active day D), then archived.
    await testSequelize.query(
      `UPDATE employee_status_history SET valid_to = :last WHERE employee_id = :e;
       INSERT INTO employee_status_history (employee_id, valid_from, status)
       VALUES (:e, :from, 'RESIGNED');
       UPDATE employees SET archived_at = now() WHERE id = :e`,
      { replacements: { e, last: D, from: D2 } },
    );
    const body = (workDate: string) => ({
      employeeId: e,
      workDate,
      logs: [
        { at: `${workDate}T08:00`, type: 'IN' },
        { at: `${workDate}T17:00`, type: 'OUT' },
      ],
      reason: 'Final cutoff entered from the paper log',
    });
    const ok = await manual(hr, body(D));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.record).toMatchObject({ workDate: D, flags: ['PRESENT'] });

    const after = await manual(hr, body(D3));
    expect(after.status, JSON.stringify(after.body)).toBe(409);
    expect(after.body.error.code).toBe('EMPLOYEE_SEPARATED');
  });
});
