import { GOLDEN_CASES } from '@careview/payroll-engine';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { createBoss, setBoss } from '../src/jobs/boss.ts';
import { ensureQueues, QUEUES } from '../src/jobs/queues.ts';
import {
  createPeriodApprovalService,
  type PeriodApprovalJob,
} from '../src/modules/attendance/index.ts';
import { processService } from '../src/modules/attendance/process.service.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { approveViaApi, createPeriod, drainProcessing, periodOf } from './setup/approval.ts';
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
import { resetAttendanceConfig, resetDb, testSequelize } from './setup/db.ts';
import { clearEmployees, createOrgFixture, type OrgFixture } from './setup/employees.ts';

/** Synthetic data only. D = 2026-12-01 (Tuesday); the branch schedule is Mon-Fri 08:00-17:00. */
const boss = createBoss(process.env.DATABASE_URL_TEST as string);
let app: Express;
let admin: Actor;
let hr: Actor;
let fx: OrgFixture;
let seq = 0;
const no = () => `DQ${String(++seq).padStart(4, '0')}`;
const D2 = '2026-12-02';
const D3 = '2026-12-03';
const D4 = '2026-12-04';
const REASON = 'Checked with the branch supervisor';

const golden = (id: string) => GOLDEN_CASES.find((c) => c.id === id)!;

async function q<T>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
  const [rows] = await testSequelize.query(sql, { replacements });
  return rows as T[];
}

const audits = (action: string) =>
  q<{ resource_id: string; reason: string | null; before: unknown; after: unknown }>(
    'SELECT resource_id, reason, before, after FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { action },
  );

async function unmatchedLog(at: string): Promise<string> {
  const [row] = await q<{ id: string }>(
    `INSERT INTO raw_attendance_logs (source, employee_no_raw, logged_at, log_type, device_id)
     VALUES ('IMPORT', 'NOBODY9', CAST(:at AS timestamptz), 'IN', 'DEV1') RETURNING id`,
    { at: `${at}+08:00` },
  );
  return row!.id;
}

const processDays = (ids: string[], from: string, to: string) =>
  processService.processRange({ employeeIds: ids, from, to });

const resolve = (body: Record<string, unknown>) =>
  call(app, hr, 'POST', '/api/v1/attendance/resolutions', { reason: REASON, ...body });

const discrepancies = (query: string) =>
  call(app, hr, 'GET', `/api/v1/attendance/discrepancies?${query}`);

const kindsOf = async (employeeId: string, workDate: string) => {
  const res = await discrepancies(`from=${workDate}&to=${workDate}`);
  expect(res.status).toBe(200);
  return (
    (res.body.data as { employeeId: string; kinds: string[] }[]).find(
      (r) => r.employeeId === employeeId,
    )?.kinds ?? []
  );
};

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
  await boss.deleteAllJobs(QUEUES.attendancePeriodApprove);
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
  await assignSchedule('BRANCH', fx.branchId, await createSchedule(app, admin));
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  await boss.deleteAllJobs(QUEUES.attendanceProcess);
  await boss.deleteAllJobs(QUEUES.attendancePeriodApprove);
  setBoss(undefined);
  await boss.stop({ graceful: true, timeout: 5000 });
  await sequelize.close();
  await testSequelize.close();
});

describe('GET /attendance/discrepancies', () => {
  it('lists open days with their kinds and counts per kind; filters; locked dates are left out', async () => {
    const e1 = await hireEmployee(fx, no());
    // The other branch has no schedule: a day with logs there is NO_SCHEDULE.
    const e2 = await hireEmployee(fx, no(), { branchId: fx.otherBranchId });
    // D: no logs (NO_LOGS). D2: OT to 19:00. D3: a stray 02:00 log. D4: a clean day.
    await insertLog(e1, `${D2}T08:00`, 'IN');
    await insertLog(e1, `${D2}T19:00`, 'OUT');
    await insertLog(e1, `${D3}T02:00`, 'IN');
    await insertLog(e1, `${D3}T08:00`, 'IN');
    await insertLog(e1, `${D3}T17:00`, 'OUT');
    await insertLog(e1, `${D4}T08:00`, 'IN');
    await insertLog(e1, `${D4}T17:00`, 'OUT');
    await insertLog(e2, `${D}T07:55`, 'IN');
    await unmatchedLog(`${D2}T09:00`);
    await unmatchedLog('2026-12-20T09:00'); // outside the range
    await processDays([e1, e2], D, D4);

    const res = await discrepancies(`from=${D}&to=${D4}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = (
      res.body.data as { employeeId: string; workDate: string; kinds: string[]; status: string }[]
    ).map((r) => [r.employeeId, r.workDate, r.kinds]);
    expect(rows).toEqual(
      expect.arrayContaining([
        [e1, D, ['PENDING_REVIEW']],
        [e2, D, ['PENDING_REVIEW', 'NO_SCHEDULE']],
        [e1, D2, ['OT_UNAPPROVED']],
        [e1, D3, ['PENDING_REVIEW', 'STRAY_LOG']],
      ]),
    );
    expect(rows).toHaveLength(4);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 25, total: 4 });
    expect(res.body.range).toEqual({ from: D, to: D4 });
    expect(res.body.counts).toEqual({
      PENDING_REVIEW: 3,
      OT_UNAPPROVED: 1,
      NO_SCHEDULE: 1,
      STRAY_LOG: 1,
      AMBIGUOUS_ATTRIBUTION: 0,
      UNMATCHED_LOG: 1,
    });
    expect(res.body.data[0]).toMatchObject({
      employeeNo: expect.any(String),
      employeeName: expect.any(String),
      recordId: expect.any(String),
      resolution: null,
    });

    // The kind filter narrows the rows, never the counts.
    const stray = await discrepancies(`from=${D}&to=${D4}&kind=STRAY_LOG`);
    expect(stray.body.data.map((r: { workDate: string }) => r.workDate)).toEqual([D3]);
    expect(stray.body.counts.PENDING_REVIEW).toBe(3);
    const byBranch = await discrepancies(`from=${D}&to=${D4}&branchId=${fx.otherBranchId}`);
    expect(byBranch.body.data.map((r: { employeeId: string }) => r.employeeId)).toEqual([e2]);
    expect(byBranch.body.counts).toEqual({
      PENDING_REVIEW: 1,
      OT_UNAPPROVED: 0,
      NO_SCHEDULE: 1,
      STRAY_LOG: 0,
      AMBIGUOUS_ATTRIBUTION: 0,
      UNMATCHED_LOG: 1,
    });
    const page2 = await discrepancies(`from=${D}&to=${D4}&page=2&pageSize=3`);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.meta.total).toBe(4);

    const period = await createPeriod(app, hr, D, D2);
    const byPeriod = await discrepancies(`periodId=${period.id}`);
    expect(byPeriod.body.range).toEqual({ from: D, to: D2 });
    expect(byPeriod.body.meta.total).toBe(3);

    expect((await discrepancies(`periodId=${period.id}&from=${D}&to=${D2}`)).status).toBe(400);
    expect((await discrepancies(`from=${D}`)).status).toBe(400);
    expect((await discrepancies('from=2026-01-01&to=2026-12-31')).status).toBe(400);
    expect((await discrepancies(`from=${D}&to=${D2}&kind=NOPE`)).status).toBe(400);
    expect((await discrepancies('periodId=00000000-0000-7000-8000-000000000001')).status).toBe(404);

    // A date in an approved period is never a discrepancy.
    await approvePeriod(D3, D3);
    const locked = await discrepancies(`from=${D}&to=${D4}`);
    expect(locked.body.counts).toMatchObject({ PENDING_REVIEW: 2, STRAY_LOG: 0 });
  });

  it('F22: ACCEPT_UNAPPROVED_OT clears only OT, EXCUSED keeps OT, ACCEPT_AS_IS clears every kind', async () => {
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T02:00`, 'IN'); // stray
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T19:00`, 'OUT'); // 120 min unapproved OT
    await processDays([e], D, D);
    expect(await recordOn(e, D)).toMatchObject({
      flags: ['PRESENT', 'STRAY_LOG', 'OT_UNAPPROVED'],
      status: 'PENDING_REVIEW',
    });
    expect(await kindsOf(e, D)).toEqual(['PENDING_REVIEW', 'OT_UNAPPROVED', 'STRAY_LOG']);

    const ot = await resolve({ employeeId: e, workDate: D, kind: 'ACCEPT_UNAPPROVED_OT' });
    expect(ot.status, JSON.stringify(ot.body)).toBe(201);
    expect(ot.body.record).toMatchObject({
      status: 'OK',
      flags: ['PRESENT', 'STRAY_LOG', 'OT_UNAPPROVED', 'OT_ACCEPTED'],
    });
    expect(await kindsOf(e, D)).toEqual(['PENDING_REVIEW', 'STRAY_LOG']);

    const excused = await resolve({ employeeId: e, workDate: D, kind: 'EXCUSED', replace: true });
    expect(excused.status).toBe(201);
    // EXCUSED: status OK, flag EXCUSED, minutes as computed.
    expect(excused.body.record).toMatchObject({
      status: 'OK',
      flags: ['PRESENT', 'STRAY_LOG', 'OT_UNAPPROVED', 'EXCUSED'],
      workedMin: 600,
      regularMin: 480,
      otCandidateMin: 120,
    });
    expect(await kindsOf(e, D)).toEqual(['OT_UNAPPROVED']);

    const accepted = await resolve({
      employeeId: e,
      workDate: D,
      kind: 'ACCEPT_AS_IS',
      replace: true,
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.record).toMatchObject({
      status: 'OK',
      flags: ['PRESENT', 'STRAY_LOG', 'OT_UNAPPROVED', 'ACCEPTED'],
      otCandidateMin: 120,
      otApprovedMin: 0,
    });
    expect(await kindsOf(e, D)).toEqual([]);
    const listed = await discrepancies(`from=${D}&to=${D}`);
    expect(listed.body.meta.total).toBe(0);
  });
});

describe('POST/DELETE /attendance/resolutions', () => {
  it('G19 through the API: MARK_ABSENT on a workday without logs; computed_from names the resolution', async () => {
    const g19 = golden('G19');
    const e = await hireEmployee(fx, no());
    await processDays([e], D, D);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['NO_LOGS'], status: 'PENDING_REVIEW' });

    const res = await resolve({
      employeeId: e,
      workDate: D,
      kind: g19.resolution!.kind,
      reason: g19.resolution!.reason,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const resolutionId = res.body.resolution.id as string;
    expect(res.body.resolution).toMatchObject({
      employeeId: e,
      workDate: D,
      kind: 'MARK_ABSENT',
      reason: g19.resolution!.reason,
      resolvedBy: hr.id,
    });
    expect(res.body.record).toMatchObject({
      flags: g19.expected.flags,
      status: g19.expected.status,
      workedMin: g19.expected.workedMin,
      regularMin: g19.expected.regularMin,
      lateMin: g19.expected.lateMin,
      undertimeMin: g19.expected.undertimeMin,
      otCandidateMin: g19.expected.otCandidateMin,
    });
    // F8: the record names the resolution it was computed with.
    expect(res.body.record.computedFrom.resolutionId).toBe(resolutionId);
    const stored = (await recordOn(e, D))!;
    expect((stored.computed_from as { resolutionId?: string }).resolutionId).toBe(resolutionId);

    const detail = await call(app, hr, 'GET', `/api/v1/attendance/records/${e}/${D}`);
    expect(detail.body.resolution).toMatchObject({ id: resolutionId, kind: 'MARK_ABSENT' });
    expect(detail.body.adjustments).toEqual([
      expect.objectContaining({
        field: 'resolution',
        oldValue: null,
        newValue: { id: resolutionId, kind: 'MARK_ABSENT', reason: g19.resolution!.reason },
        source: 'MANUAL',
        refId: resolutionId,
        actorId: hr.id,
      }),
    ]);
    expect(await audits('attendance.resolved')).toEqual([
      expect.objectContaining({ resource_id: resolutionId, reason: g19.resolution!.reason }),
    ]);
  });

  it('G20 through the API: ACCEPT_AS_IS on a missing OUT', async () => {
    const g20 = golden('G20');
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T07:55`, 'IN');
    await processDays([e], D, D);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['INCOMPLETE'], status: 'PENDING_REVIEW' });

    const res = await resolve({
      employeeId: e,
      workDate: D,
      kind: g20.resolution!.kind,
      reason: g20.resolution!.reason,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.record).toMatchObject({
      flags: g20.expected.flags,
      status: g20.expected.status,
      workedMin: 0,
      regularMin: 0,
    });
    expect(res.body.record.computedFrom.resolutionId).toBe(res.body.resolution.id);
  });

  it('one per day: 409 RESOLUTION_EXISTS; replace audits before and after; delete needs a reason', async () => {
    const e = await hireEmployee(fx, no());
    await processDays([e], D, D);
    const first = await resolve({ employeeId: e, workDate: D, kind: 'MARK_ABSENT' });
    expect(first.status).toBe(201);
    const again = await resolve({ employeeId: e, workDate: D, kind: 'EXCUSED' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('RESOLUTION_EXISTS');

    const replaced = await resolve({
      employeeId: e,
      workDate: D,
      kind: 'EXCUSED',
      reason: 'Approved leave filed late by the employee',
      replace: true,
    });
    expect(replaced.status).toBe(201);
    expect(replaced.body.record.flags).toEqual(['NO_LOGS', 'EXCUSED']);
    expect(replaced.body.record.computedFrom.resolutionId).toBe(replaced.body.resolution.id);
    const resolved = await audits('attendance.resolved');
    expect(resolved).toHaveLength(2);
    expect(resolved[1]).toMatchObject({
      resource_id: replaced.body.resolution.id,
      before: { id: first.body.resolution.id, kind: 'MARK_ABSENT' },
      after: { id: replaced.body.resolution.id, kind: 'EXCUSED' },
    });
    expect(
      await q('SELECT 1 FROM attendance_day_resolutions WHERE employee_id = :e', { e }),
    ).toHaveLength(1);

    const id = replaced.body.resolution.id as string;
    const path = `/api/v1/attendance/resolutions/${id}`;
    expect((await call(app, hr, 'DELETE', path, {})).status).toBe(400);
    expect((await call(app, hr, 'DELETE', path, { reason: 'short' })).status).toBe(400);
    const removed = await call(app, hr, 'DELETE', path, { reason: 'Entered on the wrong day' });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.record).toMatchObject({ flags: ['NO_LOGS'], status: 'PENDING_REVIEW' });
    expect(removed.body.record.computedFrom.resolutionId).toBeNull();
    expect(await audits('attendance.resolution_deleted')).toEqual([
      expect.objectContaining({ resource_id: id, reason: 'Entered on the wrong day' }),
    ]);
    const detail = await call(app, hr, 'GET', `/api/v1/attendance/records/${e}/${D}`);
    expect(detail.body.adjustments.map((a: { field: string }) => a.field)).toEqual([
      'resolution',
      'resolution',
      'resolution',
    ]);
    expect(detail.body.adjustments[2]).toMatchObject({ newValue: null, oldValue: { id } });
    expect(
      (await call(app, hr, 'DELETE', path, { reason: 'Entered on the wrong day' })).status,
    ).toBe(404);

    // No record on a Sunday without logs; bad input.
    const sunday = await resolve({ employeeId: e, workDate: '2026-12-06', kind: 'MARK_ABSENT' });
    expect(sunday.status).toBe(404);
    expect((await resolve({ employeeId: e, workDate: D, kind: 'NOPE' })).status).toBe(400);
    expect(
      (await resolve({ employeeId: e, workDate: D, kind: 'MARK_ABSENT', reason: 'short' })).status,
    ).toBe(400);
    expect(
      await q('SELECT 1 FROM attendance_day_resolutions WHERE employee_id = :e', { e }),
    ).toHaveLength(0);
  });
});

describe('POST/DELETE /attendance/log-voids', () => {
  const voidLog = (logId: string, reason = 'Scanned twice by mistake at the gate') =>
    call(app, hr, 'POST', '/api/v1/attendance/log-voids', { logId, reason });
  const unvoid = (logId: string, reason = 'The scan was genuine after all') =>
    call(app, hr, 'DELETE', `/api/v1/attendance/log-voids/${logId}`, { reason });

  it('voiding a stray log clears STRAY_LOG and unvoiding brings it back, with adjustments and audit', async () => {
    const e = await hireEmployee(fx, no());
    const stray = await insertLog(e, `${D}T02:00`, 'IN');
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    await processDays([e], D, D);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['PRESENT', 'STRAY_LOG'] });

    const res = await voidLog(stray);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      workDate: D,
      void: { logId: stray, reason: 'Scanned twice by mistake at the gate', voidedBy: hr.id },
      record: { flags: ['PRESENT'], status: 'OK' },
    });
    const again = await voidLog(stray);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('LOG_ALREADY_VOIDED');
    expect(await audits('attendance.log_voided')).toEqual([
      expect.objectContaining({
        resource_id: stray,
        reason: 'Scanned twice by mistake at the gate',
      }),
    ]);

    const back = await unvoid(stray);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.record).toMatchObject({ flags: ['PRESENT', 'STRAY_LOG'] });
    expect(await audits('attendance.log_unvoided')).toEqual([
      expect.objectContaining({ resource_id: stray, reason: 'The scan was genuine after all' }),
    ]);
    expect((await unvoid(stray)).status).toBe(404);
    const detail = await call(app, hr, 'GET', `/api/v1/attendance/records/${e}/${D}`);
    expect(detail.body.adjustments).toEqual([
      expect.objectContaining({
        field: 'log_void',
        oldValue: { logId: stray, voided: false },
        newValue: { logId: stray, voided: true, reason: 'Scanned twice by mistake at the gate' },
      }),
      expect.objectContaining({
        field: 'log_void',
        oldValue: { logId: stray, voided: true, reason: 'Scanned twice by mistake at the gate' },
        newValue: { logId: stray, voided: false },
      }),
    ]);
  });

  it('refuses the reserved reason, unmatched and unknown logs, and an import supersede void', async () => {
    const e = await hireEmployee(fx, no());
    const log = await insertLog(e, `${D}T08:00`, 'IN');
    for (const reason of ['superseded by batch 1234 typo', 'Superseded By Batch of last week']) {
      const res = await voidLog(log, reason);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
    expect((await voidLog(log, 'short')).status).toBe(400);
    const orphan = await unmatchedLog(`${D}T08:00`);
    const unmatched = await voidLog(orphan);
    expect(unmatched.status).toBe(409);
    expect(unmatched.body.error.code).toBe('INVALID_STATE');
    expect((await voidLog('00000000-0000-7000-8000-000000000001')).status).toBe(404);

    await testSequelize.query(
      `INSERT INTO attendance_log_voids (log_id, reason, voided_by)
       VALUES (:log, 'superseded by batch 00000000-0000-7000-8000-000000000009', :by)`,
      { replacements: { log, by: hr.id } },
    );
    const superseded = await unvoid(log);
    expect(superseded.status).toBe(409);
    expect(superseded.body.error.code).toBe('INVALID_STATE');
    expect(await q('SELECT 1 FROM attendance_log_voids')).toHaveLength(1);
    expect(await audits('attendance.log_voided')).toEqual([]);
  });

  it('an overnight OUT counts on the previous work date, which must be unlocked', async () => {
    const e = await hireEmployee(fx, no());
    await assignSchedule(
      'EMPLOYEE',
      e,
      await createSchedule(app, admin, '22:00', '07:00', '02:00'),
    );
    await insertLog(e, `${D}T21:55`, 'IN');
    const out = await insertLog(e, `${D2}T07:02`, 'OUT');
    await processDays([e], D, D2);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['PRESENT'], worked_min: 487 });

    const res = await voidLog(out);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.workDate).toBe(D);
    expect(res.body.record).toMatchObject({ workDate: D, flags: ['INCOMPLETE'] });

    // D2 (the log's own date) is open, D (its work date) is locked.
    await approvePeriod(D, D);
    const locked = await unvoid(out);
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('PERIOD_LOCKED');
  });
});

describe('period attendance approval', () => {
  it('is blocked by open discrepancies and unmatched logs, approved after resolutions; reopen needs a reason', async () => {
    const e = await hireEmployee(fx, no());
    // D has no logs (NO_LOGS); D2 is clean. Nothing is processed beforehand: the job does it.
    await insertLog(e, `${D2}T08:00`, 'IN');
    await insertLog(e, `${D2}T17:00`, 'OUT');
    await unmatchedLog(`${D2}T09:00`);
    const period = await createPeriod(app, hr, D, D2);

    const blocked = await approveViaApi(app, hr, period.id, { version: period.version });
    expect(blocked.status).toBe('COMPLETED');
    expect(blocked.result).toEqual({
      approved: false,
      code: 'OPEN_DISCREPANCIES',
      counts: {
        PENDING_REVIEW: 1,
        OT_UNAPPROVED: 0,
        NO_SCHEDULE: 0,
        STRAY_LOG: 0,
        AMBIGUOUS_ATTRIBUTION: 0,
        UNMATCHED_LOG: 1,
      },
    });
    expect(await periodOf(app, hr, period.id)).toMatchObject({
      attendanceStatus: 'OPEN',
      version: period.version,
    });
    expect((await recordOn(e, D))!.approved).toBe(false);

    expect((await resolve({ employeeId: e, workDate: D, kind: 'MARK_ABSENT' })).status).toBe(201);
    const unmatched = await approveViaApi(app, hr, period.id, { version: period.version });
    expect(unmatched.result).toMatchObject({
      approved: false,
      code: 'OPEN_DISCREPANCIES',
      counts: { PENDING_REVIEW: 0, UNMATCHED_LOG: 1 },
    });
    const noReason = await call(
      app,
      hr,
      'POST',
      `/api/v1/payroll-periods/${period.id}/approve-attendance`,
      { version: period.version, acceptUnmatched: true },
    );
    expect(noReason.status).toBe(400);

    const reason = 'Unknown badge belongs to a visiting auditor';
    const done = await approveViaApi(app, hr, period.id, {
      version: period.version,
      acceptUnmatched: true,
      reason,
    });
    expect(done.result).toMatchObject({
      approved: true,
      recordsApproved: 2,
      period: { id: period.id, attendanceStatus: 'APPROVED', approvedBy: hr.id },
    });
    const approved = await periodOf(app, hr, period.id);
    expect(approved).toMatchObject({ attendanceStatus: 'APPROVED', version: period.version + 1 });
    expect((await recordOn(e, D))!.approved).toBe(true);
    expect((await recordOn(e, D2))!.approved).toBe(true);
    expect(await audits('payroll_period.attendance_approved')).toEqual([
      expect.objectContaining({
        resource_id: period.id,
        reason,
        before: expect.objectContaining({ attendanceStatus: 'OPEN' }),
        after: expect.objectContaining({
          attendanceStatus: 'APPROVED',
          recordsApproved: 2,
          acceptedUnmatchedLogs: 1,
        }),
      }),
    ]);
    // The queue no longer lists the period's dates.
    expect((await discrepancies(`periodId=${period.id}`)).body.meta.total).toBe(0);

    const twice = await call(
      app,
      hr,
      'POST',
      `/api/v1/payroll-periods/${period.id}/approve-attendance`,
      { version: approved.version },
    );
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('INVALID_STATE');

    const reopenPath = `/api/v1/payroll-periods/${period.id}/reopen-attendance`;
    expect((await call(app, hr, 'POST', reopenPath, {})).status).toBe(400);
    expect((await call(app, hr, 'POST', reopenPath, { reason: 'short' })).status).toBe(400);
    const reopened = await call(app, hr, 'POST', reopenPath, {
      reason: 'A late correction must be entered',
    });
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect(reopened.body.record).toMatchObject({
      attendanceStatus: 'OPEN',
      approvedBy: null,
      approvedAt: null,
      version: period.version + 2,
    });
    expect((await recordOn(e, D))!.approved).toBe(false);
    expect(await audits('payroll_period.attendance_reopened')).toEqual([
      expect.objectContaining({
        resource_id: period.id,
        reason: 'A late correction must be entered',
        after: expect.objectContaining({ attendanceStatus: 'OPEN', recordsReopened: 2 }),
      }),
    ]);
    await drainProcessing(); // the reopen re-processes the period
    const again = await call(app, hr, 'POST', reopenPath, { reason: 'A late correction again' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE');
    // Writes are open again.
    expect(
      (await resolve({ employeeId: e, workDate: D, kind: 'EXCUSED', replace: true })).status,
    ).toBe(201);
  });

  it('a date with no active attendance policy blocks the approval with PROCESSING_ERRORS; the period stays OPEN', async () => {
    const e = await hireEmployee(fx, no());
    for (const day of [D, D2]) {
      await insertLog(e, `${day}T08:00`, 'IN');
      await insertLog(e, `${day}T17:00`, 'OUT');
    }
    const period = await createPeriod(app, hr, D, D2);
    // A policy gap: the version in force ends on D and nothing covers D2.
    await testSequelize.query(
      `UPDATE attendance_policies SET valid_to = :d
       WHERE activated_at IS NOT NULL AND valid_to IS NULL`,
      { replacements: { d: D } },
    );
    try {
      const res = await approveViaApi(app, hr, period.id, { version: period.version });
      expect(res.status).toBe('COMPLETED');
      expect(res.result).toEqual({
        approved: false,
        code: 'PROCESSING_ERRORS',
        errors: [
          {
            employeeId: e,
            code: 'NO_ACTIVE_POLICY',
            message: expect.stringContaining(D2),
          },
        ],
      });
      expect(await periodOf(app, hr, period.id)).toMatchObject({
        attendanceStatus: 'OPEN',
        version: period.version,
      });
      // D2 never got a record; D's record is not approved.
      expect(await recordOn(e, D2)).toBeUndefined();
      expect((await recordOn(e, D))!.approved).toBe(false);
      expect(await audits('payroll_period.attendance_approved')).toEqual([]);
    } finally {
      await resetAttendanceConfig();
    }
  });

  it('a stale version is 409 at the request and VERSION_CONFLICT in the job', async () => {
    const period = await createPeriod(app, hr, D, D2);
    const path = `/api/v1/payroll-periods/${period.id}/approve-attendance`;
    const stale = await call(app, hr, 'POST', path, { version: period.version + 5 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    expect(
      (
        await call(
          app,
          hr,
          'POST',
          '/api/v1/payroll-periods/00000000-0000-7000-8000-000000000001/approve-attendance',
          {
            version: 1,
          },
        )
      ).status,
    ).toBe(404);

    // The period changes after the request: the job re-checks the version.
    const job: PeriodApprovalJob = {
      periodId: period.id,
      version: period.version,
      acceptUnmatched: false,
      reason: null,
      actorId: hr.id,
      actorIp: null,
      correlationId: 'test',
    };
    const patched = await call(app, hr, 'PATCH', `/api/v1/payroll-periods/${period.id}`, {
      payDate: '2026-12-10',
      version: period.version,
    });
    expect(patched.status).toBe(200);
    const result = await createPeriodApprovalService().runApproval(job);
    expect(result).toEqual({ approved: false, code: 'VERSION_CONFLICT' });
    expect((await periodOf(app, hr, period.id)).attendanceStatus).toBe('OPEN');
  });

  it('processes again when a record changed after its processing pass (no stale approval)', async () => {
    const e = await hireEmployee(fx, no());
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    await insertLog(e, `${D2}T08:00`, 'IN'); // D2 lacks its OUT until "an import" commits it
    const period = await createPeriod(app, hr, D, D2);
    let passes = 0;
    const service = createPeriodApprovalService({
      process: {
        pendingChanges: processService.pendingChanges,
        async processRange(input, t) {
          const result = await processService.processRange(input, t);
          passes += 1;
          // Committed after the pass, before the locked check; its recompute has not run.
          if (passes === 1) await insertLog(e, `${D2}T17:00`, 'OUT');
          return result;
        },
      },
    });
    const result = await service.runApproval({
      periodId: period.id,
      version: period.version,
      acceptUnmatched: false,
      reason: null,
      actorId: hr.id,
      actorIp: null,
      correlationId: 'test',
    });
    expect(passes).toBe(2);
    expect(result).toMatchObject({ approved: true, recordsApproved: 2 });
    expect(await recordOn(e, D2)).toMatchObject({ flags: ['PRESENT'], approved: true });

    // Records that never settle: the job fails (and is retried) instead of approving.
    const other = await createPeriod(app, hr, D3, D4);
    let minute = 10;
    const restless = createPeriodApprovalService({
      process: {
        pendingChanges: processService.pendingChanges,
        async processRange(input, t) {
          const r = await processService.processRange(input, t);
          minute += 1;
          await insertLog(e, `${D3}T03:${minute}`, 'IN');
          return r;
        },
      },
    });
    await expect(
      restless.runApproval({
        periodId: other.id,
        version: other.version,
        acceptUnmatched: false,
        reason: null,
        actorId: hr.id,
        actorIp: null,
        correlationId: 'test',
      }),
    ).rejects.toMatchObject({ code: 'RECORDS_CHANGING' });
    expect((await periodOf(app, hr, other.id)).attendanceStatus).toBe('OPEN');
  });
});

describe('final review fixes: ambiguous attribution (I3) and contradicted resolutions (M2)', () => {
  it('untyped rest-day punches after a night shift put the night day in review as AMBIGUOUS_ATTRIBUTION', async () => {
    const e = await hireEmployee(fx, no());
    await assignSchedule(
      'EMPLOYEE',
      e,
      await createSchedule(app, admin, '22:00', '07:00', '02:00'),
    );
    const D5 = '2026-12-05'; // Saturday: a rest day
    // Review probe: Friday night shift, then untyped punches that may be Saturday rest-day work.
    await insertLog(e, `${D4}T21:58`, null);
    await insertLog(e, `${D5}T07:01`, null);
    await insertLog(e, `${D5}T09:00`, null);
    await insertLog(e, `${D5}T15:00`, null);
    await processDays([e], D4, D5);

    const night = await recordOn(e, D4);
    expect(night).toMatchObject({ status: 'PENDING_REVIEW' });
    expect(night!.flags).toContain('AMBIGUOUS_ATTRIBUTION');
    expect(await kindsOf(e, D4)).toContain('AMBIGUOUS_ATTRIBUTION');
    const res = await discrepancies(`from=${D4}&to=${D4}&kind=AMBIGUOUS_ATTRIBUTION`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.counts.AMBIGUOUS_ATTRIBUTION).toBe(1);
    expect(res.body.data).toHaveLength(1);

    const accepted = await resolve({ employeeId: e, workDate: D4, kind: 'ACCEPT_AS_IS' });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
    expect(await kindsOf(e, D4)).not.toContain('AMBIGUOUS_ATTRIBUTION');
    expect(await recordOn(e, D4)).toMatchObject({ status: 'OK' });
  });

  it('MARK_ABSENT contradicted by logs that arrive later keeps the day PENDING_REVIEW and in the queue', async () => {
    const e = await hireEmployee(fx, no());
    await processDays([e], D, D);
    const marked = await resolve({ employeeId: e, workDate: D, kind: 'MARK_ABSENT' });
    expect(marked.status, JSON.stringify(marked.body)).toBe(201);
    expect(await recordOn(e, D)).toMatchObject({ status: 'OK', flags: ['NO_LOGS', 'ABSENT'] });
    expect(await kindsOf(e, D)).toEqual([]);

    // A late import brings a complete day.
    await insertLog(e, `${D}T08:00`, 'IN');
    await insertLog(e, `${D}T17:00`, 'OUT');
    await processDays([e], D, D);
    const after = await recordOn(e, D);
    expect(after).toMatchObject({ status: 'PENDING_REVIEW' });
    expect(after!.flags).toEqual(expect.arrayContaining(['PRESENT', 'ABSENT']));
    expect(await kindsOf(e, D)).toContain('PENDING_REVIEW');

    // Replacing it with ACCEPT_AS_IS settles the day.
    const accepted = await resolve({
      employeeId: e,
      workDate: D,
      kind: 'ACCEPT_AS_IS',
      replace: true,
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
    expect(await recordOn(e, D)).toMatchObject({ status: 'OK' });
    expect(await kindsOf(e, D)).toEqual([]);
  });
});

describe('final review I2: voids recompute the neighbouring days', () => {
  it('unvoiding a log no record references recomputes D-1, whose night shift it belongs to', async () => {
    const e = await hireEmployee(fx, no());
    await assignSchedule(
      'EMPLOYEE',
      e,
      await createSchedule(app, admin, '22:00', '07:00', '02:00'),
    );
    await insertLog(e, `${D}T22:00`, 'IN');
    const out = await insertLog(e, `${D2}T07:00`, 'OUT');
    const voided = await call(app, hr, 'POST', '/api/v1/attendance/log-voids', {
      logId: out,
      reason: 'Scanned twice by mistake at the gate',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(201);
    await processDays([e], D, D2);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['INCOMPLETE'] });
    // Make the log unreferenced: no record lists it (the fallback path of the work-date lookup).
    await testSequelize.query(
      `UPDATE daily_attendance_records SET computed_from = jsonb_set(jsonb_set(computed_from,
         '{ignored}', '[]'::jsonb), '{logIds}', '[]'::jsonb) WHERE employee_id = :e`,
      { replacements: { e } },
    );

    const res = await call(app, hr, 'DELETE', `/api/v1/attendance/log-voids/${out}`, {
      reason: 'The scan was genuine after all',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await recordOn(e, D)).toMatchObject({ flags: ['PRESENT'], status: 'OK' });
  });
});
