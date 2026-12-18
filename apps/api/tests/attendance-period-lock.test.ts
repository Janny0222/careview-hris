import ExcelJS from 'exceljs';
import type { Express } from 'express';
import type { JobWithMetadata } from 'pg-boss';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { getBoss } from '../src/jobs/boss.ts';
import { createDtrImportHandler, type DtrImportData } from '../src/jobs/handlers/dtr-import.ts';
import { QUEUES } from '../src/jobs/queues.ts';
import { attendanceRepository } from '../src/modules/attendance/attendance.repository.ts';
import {
  createPeriodApprovalService,
  discrepanciesService,
  type PeriodApprovalJob,
} from '../src/modules/attendance/index.ts';
import { processService } from '../src/modules/attendance/process.service.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { periodsService } from '../src/modules/payroll-periods/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { approveViaApi, createPeriod, drainProcessing, periodOf } from './setup/approval.ts';
import {
  assignSchedule,
  clearAttendance,
  createSchedule,
  D,
  hireEmployee,
  insertLog,
  recordOn,
} from './setup/attendance.ts';
import { resetAttendanceConfig, resetDb, testSequelize } from './setup/db.ts';
import { startDocumentEnv, type DocumentEnv } from './setup/documents.ts';
import { clearEmployees, createOrgFixture, type OrgFixture } from './setup/employees.ts';

/**
 * Review Focus 5 and the period lock protocol (synthetic data only). The period P covers
 * 2026-12-01..04 (Tue-Fri); 12-07..09 are outside it.
 */
const P = { from: D, to: '2026-12-04' };
const CSRF = 'test-csrf-token';
const REASON = 'Checked with the branch supervisor';

let env: DocumentEnv;
let app: Express;
let admin: Actor;
let hr: Actor;
let fx: OrgFixture;
let seq = 0;
const no = () => `PL${String(++seq).padStart(4, '0')}`;

async function q<T>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
  const [rows] = await testSequelize.query(sql, { replacements });
  return rows as T[];
}

/** Every column of every record dated in `[from, to]`, as Postgres renders the row. */
const rowsIn = (from: string, to: string) =>
  q<{ j: string }>(
    `SELECT row_to_json(r)::text AS j FROM daily_attendance_records r
     WHERE work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)
     ORDER BY employee_id, work_date`,
    { from, to },
  );

/** The attendance inputs stored for `[from, to]`: logs (by Manila date), voids, resolutions. */
const inputsIn = (from: string, to: string) =>
  q<{ logs: number; voids: number; resolutions: number }>(
    `SELECT
       (SELECT count(*)::int FROM raw_attendance_logs
        WHERE (logged_at AT TIME ZONE 'Asia/Manila')::date BETWEEN CAST(:from AS date) AND CAST(:to AS date)) AS logs,
       (SELECT count(*)::int FROM attendance_log_voids v JOIN raw_attendance_logs l ON l.id = v.log_id
        WHERE (l.logged_at AT TIME ZONE 'Asia/Manila')::date BETWEEN CAST(:from AS date) AND CAST(:to AS date)) AS voids,
       (SELECT count(*)::int FROM attendance_day_resolutions
        WHERE work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)) AS resolutions`,
    { from, to },
  );

const manual = (employeeId: string, workDate: string, at: string) =>
  call(app, hr, 'POST', '/api/v1/attendance/manual-logs', {
    employeeId,
    workDate,
    logs: [{ at, type: 'IN' }],
    reason: REASON,
  });

const expectLocked = (res: { status: number; body: { error?: { code: string } } }) => {
  expect(res.status, JSON.stringify(res.body)).toBe(409);
  expect(res.body.error?.code).toBe('PERIOD_LOCKED');
};

/** Polls until a session waits for a payroll period lock (the approval or a writer). */
async function waitForLockWait(): Promise<void> {
  for (let i = 0; ; i += 1) {
    // Only a row or table lock wait (never an advisory one) held up by a session holding a
    // payroll_periods lock counts: the approval's FOR UPDATE or a writer's FOR SHARE.
    const [row] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks w
       WHERE NOT w.granted AND w.locktype <> 'advisory'
         AND EXISTS (SELECT 1 FROM pg_locks h
           WHERE h.pid = ANY(pg_blocking_pids(w.pid)) AND h.granted
             AND h.relation = 'payroll_periods'::regclass)`,
    );
    if (row!.n > 0) return;
    if (i > 60) throw new Error('nothing ever waited for a lock');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const approvalJob = (period: { id: string; version: number }): PeriodApprovalJob => ({
  periodId: period.id,
  version: period.version,
  acceptUnmatched: false,
  reason: null,
  actorId: hr.id,
  actorIp: null,
  correlationId: 'period-lock-test',
});

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
};

// ---- DTR import (upload, map, validate, confirm, commit), as the Task 9 tests run it ---------

const DTR = '/api/v1/attendance-imports';

function dtrJob(id: string, batchId: string, step: 'validate' | 'commit') {
  return {
    id,
    name: QUEUES.dtrImport,
    data: { batchId, step },
    retryCount: 0,
    retryLimit: 2,
  } as unknown as JobWithMetadata<DtrImportData>;
}

async function validatedBatch(
  rows: (string | null)[][],
  range: { rangeStart: string; rangeEnd: string },
): Promise<{ id: string; version: number }> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Logs');
  ws.addRow(['Employee Number', 'Timestamp', 'Log Type', 'Device ID']);
  for (const r of rows) ws.addRow(r);
  const file = Buffer.from(await wb.xlsx.writeBuffer());
  let req = request(app).post(DTR).set('X-CSRF-Token', CSRF).set('Cookie', hr.cookie);
  for (const [k, v] of Object.entries({ format: 'A', ...range })) req = req.field(k, v);
  const up = await req.attach('file', file, { filename: 'dtr.xlsx' });
  expect(up.status, JSON.stringify(up.body)).toBe(201);
  const id = up.body.batch.id as string;
  const current = (await call(app, hr, 'GET', `${DTR}/${id}`)).body.batch;
  const mapped = await call(app, hr, 'PUT', `${DTR}/${id}/mapping`, {
    sheetName: 'Logs',
    headerRow: 1,
    mapping: current.mapping,
    dateFormat: 'ISO',
    version: current.version,
  });
  expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
  const started = await call(app, hr, 'POST', `${DTR}/${id}/validate`, {});
  expect(started.status).toBe(202);
  await createDtrImportHandler({ storage: env.storage })([
    dtrJob(started.body.jobId, id, 'validate'),
  ]);
  const batch = (await call(app, hr, 'GET', `${DTR}/${id}`)).body.batch;
  expect(batch.status).toBe('VALIDATED');
  return { id, version: batch.version };
}

async function confirmAndCommit(batch: { id: string; version: number }) {
  const res = await call(app, hr, 'POST', `${DTR}/${batch.id}/confirm`, {
    reviewedWarnings: true,
    version: batch.version,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const [result] = await createDtrImportHandler({ storage: env.storage })([
    dtrJob(res.body.jobId, batch.id, 'commit'),
  ]);
  expect(result?.status).toBe('completed');
  return (await call(app, hr, 'GET', `${DTR}/${batch.id}`)).body.batch;
}

/** Attendance rows first (raw logs reference their batch), then batches, employees, config. */
async function clearAll(): Promise<void> {
  await testSequelize.query(
    `TRUNCATE attendance_log_voids, attendance_adjustments, daily_attendance_records,
       attendance_day_resolutions, raw_attendance_logs, attendance_declared_breaks`,
  );
  await testSequelize.query('DELETE FROM attendance_import_batches');
  await clearEmployees();
  await clearAttendance();
}

beforeAll(async () => {
  await resetDb();
  await resetAttendanceConfig();
  rbacService.clearCache();
  env = await startDocumentEnv();
  app = createApp({ storage: env.storage });
  admin = await actorWith(['SUPER_ADMIN']);
  hr = await actorWith(['PAYROLL_OFFICER']);
  fx = await createOrgFixture();
});

beforeEach(async () => {
  for (const queue of [QUEUES.attendanceProcess, QUEUES.attendancePeriodApprove, QUEUES.dtrImport])
    await getBoss().deleteAllJobs(queue);
  await clearAll();
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  for (const queue of [QUEUES.attendanceProcess, QUEUES.attendancePeriodApprove, QUEUES.dtrImport])
    await getBoss().deleteAllJobs(queue);
  await clearAll();
  await env.stop();
  await testSequelize.close();
});

describe('Review Focus 5: changes after approval', () => {
  it('approved period is locked against every write path', async () => {
    const employeeNo = no();
    const e = await hireEmployee(fx, employeeNo);
    const schedule = await createSchedule(app, admin);
    await assignSchedule('EMPLOYEE', e, schedule);
    const unlockedLog = await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    for (const day of ['2026-12-02', '2026-12-03', '2026-12-07', '2026-12-08']) {
      await insertLog(e, `${day}T08:00`, 'IN');
      await insertLog(e, `${day}T17:00`, 'OUT');
    }
    const stray = await insertLog(e, '2026-12-03T02:00', 'IN');
    await insertLog(e, '2026-12-04T08:00', 'IN');
    await insertLog(e, '2026-12-04T19:00', 'OUT'); // unapproved OT
    await processService.processRange({ employeeIds: [e], from: P.from, to: '2026-12-09' });

    // Settled before approval: a void (the stray log) and a resolution (the OT day).
    const voided = await call(app, hr, 'POST', '/api/v1/attendance/log-voids', {
      logId: stray,
      reason: 'Badge tapped by the night guard',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(201);
    const ot = await call(app, hr, 'POST', '/api/v1/attendance/resolutions', {
      employeeId: e,
      workDate: '2026-12-04',
      kind: 'ACCEPT_UNAPPROVED_OT',
      reason: REASON,
    });
    expect(ot.status, JSON.stringify(ot.body)).toBe(201);

    // A DTR batch validated before the approval: one row inside P, two outside it.
    const batch = await validatedBatch(
      [
        [employeeNo, '2026-12-02 07:30:00', 'IN', 'DEV-9'],
        [employeeNo, '2026-12-09 08:00:00', 'IN', 'DEV-9'],
        [employeeNo, '2026-12-09 17:00:00', 'OUT', 'DEV-9'],
      ],
      { rangeStart: '2026-12-02', rangeEnd: '2026-12-09' },
    );

    const period = await createPeriod(app, hr, P.from, P.to);
    const approval = await approveViaApi(app, hr, period.id, { version: period.version });
    expect(approval.result, JSON.stringify(approval.result)).toMatchObject({
      approved: true,
      recordsApproved: 4,
    });
    const locked = await rowsIn(P.from, P.to);
    expect(locked).toHaveLength(4);
    const lockedInputs = await inputsIn(P.from, P.to);
    const outsideBefore = await rowsIn('2026-12-07', '2026-12-09');

    // Manual log, resolution create and delete, void create and delete.
    expectLocked(await manual(e, '2026-12-02', '2026-12-02T12:30'));
    expectLocked(
      await call(app, hr, 'POST', '/api/v1/attendance/resolutions', {
        employeeId: e,
        workDate: D,
        kind: 'ACCEPT_AS_IS',
        reason: REASON,
      }),
    );
    expectLocked(
      await call(app, hr, 'DELETE', `/api/v1/attendance/resolutions/${ot.body.resolution.id}`, {
        reason: REASON,
      }),
    );
    expectLocked(
      await call(app, hr, 'POST', '/api/v1/attendance/log-voids', {
        logId: unlockedLog,
        reason: REASON,
      }),
    );
    expectLocked(
      await call(app, hr, 'DELETE', `/api/v1/attendance/log-voids/${stray}`, { reason: REASON }),
    );

    // Schedule override and employee assignment.
    expectLocked(
      await call(app, admin, 'POST', '/api/v1/schedule-overrides', {
        employeeId: e,
        workDate: '2026-12-02',
        isRestDay: true,
        reason: 'Swapped with a colleague',
      }),
    );
    expectLocked(
      await call(app, admin, 'POST', '/api/v1/schedule-assignments', {
        targetType: 'EMPLOYEE',
        targetId: e,
        scheduleId: schedule,
        validFrom: '2026-12-03',
      }),
    );

    // Import row: the row inside P becomes INVALID PERIOD_LOCKED at commit; the rest commit.
    const committed = await confirmAndCommit(batch);
    expect(committed.status).toBe('COMPLETED');
    expect(committed.stats).toMatchObject({ valid: 2, invalid: 1, logsInserted: 2 });
    const invalid = await call(app, hr, 'GET', `${DTR}/${batch.id}/rows?status=INVALID`);
    expect(
      invalid.body.data.map((r: { rowNo: number; issues: { code: string }[] }) => [
        r.rowNo,
        r.issues.map((i) => i.code),
      ]),
    ).toEqual([[1, ['PERIOD_LOCKED']]]);

    // Recompute of a schedule change (and a direct processing run) skips the locked dates.
    const current = (await call(app, admin, 'GET', `/api/v1/schedules/${schedule}`)).body.record;
    const edited = await call(app, admin, 'PATCH', `/api/v1/schedules/${schedule}`, {
      version: current.version,
      days: [1, 2, 3, 4, 5]
        .map((dayKey) => ({
          dayKey,
          isRestDay: false,
          startTime: '09:00',
          endTime: '18:00',
          breakMinutes: 60,
          breakPaid: false,
          breakStart: '13:00',
          expectedMinutes: 480,
        }))
        .concat([6, 7].map((dayKey) => ({ dayKey, isRestDay: true }) as never)),
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    await drainProcessing();
    expectLocked(await call(app, hr, 'POST', '/api/v1/attendance/process', P));
    const direct = await processService.processRange({ employeeIds: [e], ...P });
    expect(direct).toMatchObject({ written: 0, removed: 0 });
    expect(direct.lockedDates).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);

    // Nothing in P changed, byte for byte; outside P the records still recompute.
    expect(await rowsIn(P.from, P.to)).toEqual(locked);
    expect(await inputsIn(P.from, P.to)).toEqual(lockedInputs);
    const outsideAfter = await rowsIn('2026-12-07', '2026-12-09');
    expect(outsideAfter).not.toEqual(outsideBefore);
    expect(await recordOn(e, '2026-12-07')).toMatchObject({
      flags: ['PRESENT', 'UNDERTIME'],
      undertime_min: 60,
      approved: false,
    });
    // The imported 12-09 logs were processed (on the edited schedule).
    const imported = (await recordOn(e, '2026-12-09'))!;
    expect(imported).toMatchObject({ flags: ['PRESENT', 'UNDERTIME'], approved: false });
    expect(imported.computed_from.logIds).toHaveLength(2);
  });
});

describe('period lock protocol (writers FOR SHARE, approval FOR UPDATE)', () => {
  it('a writer holding FOR SHARE makes the approval wait; afterwards the same write is 409', async () => {
    const employeeNo = no();
    const e = await hireEmployee(fx, employeeNo);
    await assignSchedule('EMPLOYEE', e, await createSchedule(app, admin));
    const period = await createPeriod(app, hr, D, D);

    // The approval pauses after its processing pass (D is NO_LOGS then).
    const passed = gate();
    const resume = gate();
    const service = createPeriodApprovalService({
      process: {
        pendingChanges: processService.pendingChanges,
        async processRange(input, t) {
          const result = await processService.processRange(input, t);
          passed.open();
          await resume.opened;
          return result;
        },
      },
    });
    let settled = false;
    const approval = service.runApproval(approvalJob(period));
    void approval.then(
      () => (settled = true),
      () => (settled = true),
    );
    await passed.opened;

    // The writer: the manual-entry sequence (employee lock, period FOR SHARE, insert, recompute).
    const t = await sequelize.transaction();
    try {
      await attendanceRepository.lockEmployees([e], t);
      await periodsService.assertUnlocked([D], t);
      resume.open();
      await waitForLockWait(); // the approval's FOR UPDATE waits for this FOR SHARE
      await new Promise((r) => setTimeout(r, 200));
      expect(settled).toBe(false);
      expect((await periodOf(app, hr, period.id)).attendanceStatus).toBe('OPEN');
      for (const [at, type] of [
        [`${D}T08:00:00+08:00`, 'IN'],
        [`${D}T17:00:00+08:00`, 'OUT'],
      ] as const) {
        await attendanceRepository.insertManualLog(
          {
            employeeId: e,
            employeeNo,
            loggedAt: at,
            logType: type,
            enteredBy: hr.id,
            reason: REASON,
          },
          t,
        );
      }
      await processService.processRange({ employeeIds: [e], from: D, to: D }, t);
      await t.commit();
    } catch (err) {
      await t.rollback();
      throw err;
    }

    // The approval saw the writer's committed, recomputed day.
    expect(await approval).toMatchObject({ approved: true, recordsApproved: 1 });
    expect(await recordOn(e, D)).toMatchObject({ flags: ['PRESENT'], approved: true });
    const before = await rowsIn(D, D);
    expectLocked(await manual(e, D, `${D}T12:00`));
    expect(await rowsIn(D, D)).toEqual(before);
  });

  it('a write arriving while the approval holds the period waits for it, then answers 409', async () => {
    const e = await hireEmployee(fx, no());
    await assignSchedule('EMPLOYEE', e, await createSchedule(app, admin));
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    const period = await createPeriod(app, hr, D, D);

    // The approval pauses inside its locked transaction (period FOR UPDATE held).
    const inside = gate();
    const resume = gate();
    const service = createPeriodApprovalService({
      discrepancies: {
        hasOpenRecords: discrepanciesService.hasOpenRecords,
        async counts(range, t) {
          inside.open();
          await resume.opened;
          return discrepanciesService.counts(range, t);
        },
      },
    });
    const approval = service.runApproval(approvalJob(period));
    await inside.opened;

    let settled = false;
    const write = manual(e, D, `${D}T12:00`).then((res) => {
      settled = true;
      return res;
    });
    await waitForLockWait(); // the writer's FOR SHARE waits for the approval
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBe(false);
    resume.open();

    expect(await approval).toMatchObject({ approved: true, recordsApproved: 1 });
    expectLocked(await write);
    expect(await inputsIn(D, D)).toEqual([{ logs: 2, voids: 0, resolutions: 0 }]);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['PRESENT'], approved: true });
  });
});

describe('period lock protocol: relink (final review M6)', () => {
  it('a relink arriving while the approval holds the period waits for it, then leaves the log unmatched', async () => {
    const employeeNo = no();
    const e = await hireEmployee(fx, employeeNo);
    await assignSchedule('EMPLOYEE', e, await createSchedule(app, admin));
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    // Stored while the number did not match (an import typo fixed later): employee_id NULL.
    await testSequelize.query(
      `INSERT INTO raw_attendance_logs (source, employee_no_raw, logged_at, log_type, device_id)
       VALUES ('IMPORT', :no, CAST(:at AS timestamptz), 'IN', 'DEV-RL')`,
      { replacements: { no: employeeNo, at: `${D}T12:30:00+08:00` } },
    );
    const period = await createPeriod(app, hr, D, D);

    // The approval pauses inside its locked transaction (period FOR UPDATE held).
    const inside = gate();
    const resume = gate();
    const service = createPeriodApprovalService({
      discrepancies: {
        hasOpenRecords: discrepanciesService.hasOpenRecords,
        async counts(range, t) {
          inside.open();
          await resume.opened;
          return discrepanciesService.counts(range, t);
        },
      },
    });
    const approval = service.runApproval({ ...approvalJob(period), acceptUnmatched: true });
    await inside.opened;

    let settled = false;
    const relink = call(app, hr, 'POST', '/api/v1/attendance/unmatched-logs/relink', {
      employeeNoRaw: employeeNo,
    }).then((res) => {
      settled = true;
      return res;
    });
    await waitForLockWait(); // the relink's FOR SHARE waits for the approval
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBe(false);
    resume.open();

    expect(await approval).toMatchObject({ approved: true, recordsApproved: 1 });
    const res = await relink;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ linked: 0, skippedLocked: 1 });
    expect(
      await q('SELECT 1 FROM raw_attendance_logs WHERE employee_id IS NULL AND device_id = :d', {
        d: 'DEV-RL',
      }),
    ).toHaveLength(1);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['PRESENT'], approved: true });
  });
});
