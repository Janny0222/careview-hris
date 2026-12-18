import type { Express } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { getBoss } from '../src/jobs/boss.ts';
import { QUEUES } from '../src/jobs/queues.ts';
import {
  createCorrectionsService,
  createPeriodApprovalService,
  discrepanciesService,
  periodApprovalService,
  type PeriodApprovalJob,
} from '../src/modules/attendance/index.ts';
import { ATTENDANCE_LOCK_NAMESPACE } from '../src/modules/attendance/attendance.repository.ts';
import { processService } from '../src/modules/attendance/process.service.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { todayInManila } from '../src/utils/dates.ts';
import { actorWith, call, createUser, sessionFor, type Actor } from './setup/actors.ts';
import { createPeriod, periodOf } from './setup/approval.ts';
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
import { PDF, PNG, startDocumentEnv, type DocumentEnv } from './setup/documents.ts';
import { clearEmployees, createOrgFixture, type OrgFixture } from './setup/employees.ts';

/**
 * Task 11: attendance correction requests (synthetic data only). D is Tuesday 2026-12-01 on a
 * Mon-Fri 08:00-17:00 schedule; 2026-12-05 is a Saturday rest day.
 */
const CSRF = 'test-csrf-token';
const REASON = 'Forgot to tap out at the end of my shift';
const ME = '/api/v1/me/attendance/corrections';
const HR = '/api/v1/attendance/corrections';
const SATURDAY = '2026-12-05';

let env: DocumentEnv;
let app: Express;
let admin: Actor;
let hr: Actor;
let fx: OrgFixture;
let userA: Actor;
let userB: Actor;
let userAId: string;
let userBId: string;
let empA: string;
let empB: string;
let seq = 0;
const no = () => `CR${String(++seq).padStart(4, '0')}`;

async function q<T>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
  const [rows] = await testSequelize.query(sql, { replacements });
  return rows as T[];
}

const fileIdOf = async (id: string) =>
  (
    await q<{ file_id: string }>(
      'SELECT file_id FROM attendance_correction_requests WHERE id = :id',
      { id },
    )
  )[0]!.file_id;

const link = (userId: string, employeeId: string) =>
  testSequelize.query('UPDATE users SET employee_id = :employeeId WHERE id = :userId', {
    replacements: { employeeId, userId },
  });

type Fields = Record<string, unknown>;

/** Multipart `POST /me/attendance/corrections` (object fields are sent as JSON text). */
function fileCorrection(actor: Actor, fields: Fields, proof?: { file: Buffer; filename: string }) {
  let req = request(app).post(ME).set('X-CSRF-Token', CSRF).set('Cookie', actor.cookie);
  for (const [k, v] of Object.entries(fields)) {
    req = req.field(k, typeof v === 'string' ? v : JSON.stringify(v));
  }
  return proof ? req.attach('proof', proof.file, { filename: proof.filename }) : req;
}

const outAt17 = (workDate = D) => ({
  workDate,
  logs: [{ at: `${workDate}T17:00`, type: 'OUT' }],
  reason: REASON,
});

async function filed(actor: Actor, fields: Fields = outAt17()): Promise<{ id: string }> {
  const res = await call(app, actor, 'POST', ME, fields);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.request;
}

const expectError = (
  res: { status: number; body: { error?: { code: string } } },
  status: number,
  code: string,
) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error?.code).toBe(code);
};

const correctionLogs = () =>
  q<{ id: string; correction_request_id: string; entered_by: string; log_type: string }>(
    "SELECT * FROM raw_attendance_logs WHERE source = 'CORRECTION' ORDER BY logged_at",
  );

const auditActions = async () =>
  (
    await q<{ action: string }>(
      "SELECT action FROM audit.audit_logs WHERE action LIKE 'attendance.correction%' ORDER BY id",
    )
  ).map((r) => r.action);

/** Every column of the records dated `[from, to]`, as Postgres renders the row. */
const rowsIn = (from: string, to: string) =>
  q<{ j: string }>(
    `SELECT row_to_json(r)::text AS j FROM daily_attendance_records r
     WHERE work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)
     ORDER BY employee_id, work_date`,
    { from, to },
  );

async function clearAll(): Promise<void> {
  await clearEmployees();
  await clearAttendance();
  await testSequelize.query('DELETE FROM files');
}

beforeAll(async () => {
  await resetDb();
  await resetAttendanceConfig();
  rbacService.clearCache();
  env = await startDocumentEnv();
  app = createApp({ storage: env.storage });
  admin = await actorWith(['SUPER_ADMIN']);
  hr = await actorWith(['SUPER_ADMIN']);
  fx = await createOrgFixture();
  const a = await createUser(['EMPLOYEE']);
  const b = await createUser(['EMPLOYEE']);
  userAId = a.id;
  userBId = b.id;
  userA = await sessionFor(a);
  userB = await sessionFor(b);
});

beforeEach(async () => {
  for (const queue of [QUEUES.attendanceProcess, QUEUES.attendancePeriodApprove])
    await getBoss().deleteAllJobs(queue);
  await clearAll();
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
  await assignSchedule('BRANCH', fx.branchId, await createSchedule(app, admin));
  empA = await hireEmployee(fx, no());
  empB = await hireEmployee(fx, no());
  await link(userAId, empA);
  await link(userBId, empB);
  // A tapped in on D but not out: INCOMPLETE, PENDING_REVIEW.
  await insertLog(empA, `${D}T08:00`, 'IN');
  await insertLog(empB, `${D}T08:00`, 'IN');
  await processService.processRange({ employeeIds: [empA, empB], from: D, to: D });
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  for (const queue of [QUEUES.attendanceProcess, QUEUES.attendancePeriodApprove])
    await getBoss().deleteAllJobs(queue);
  await clearAll();
  await env.stop();
  await testSequelize.close();
});

describe('filing, review and approval', () => {
  it('an approved correction adds CORRECTION logs, adjustments and audit rows; the day becomes OK', async () => {
    expect(await recordOn(empA, D)).toMatchObject({
      status: 'PENDING_REVIEW',
      flags: ['INCOMPLETE'],
    });

    const created = await fileCorrection(
      userA,
      { ...outAt17(), note: 'Left through the side gate' },
      { file: PDF, filename: 'gate-log.pdf' },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const req = created.body.request;
    expect(req).toMatchObject({
      employeeId: empA,
      workDate: D,
      status: 'PENDING',
      reason: REASON,
      version: 1,
      requested: {
        logs: [{ at: `${D}T17:00:00`, type: 'OUT' }],
        note: 'Left through the side gate',
      },
      currentSnapshot: { record: { status: 'PENDING_REVIEW', flags: ['INCOMPLETE'] } },
      proof: { originalName: 'gate-log.pdf', mime: 'application/pdf', scanStatus: 'PENDING' },
      reviewNote: null,
    });
    expect(req.currentSnapshot.logs).toHaveLength(1);
    expect((await env.blobs()).some((k) => k.startsWith('attendance-proofs/'))).toBe(true);

    // The proof is served only once the scan marks it CLEAN.
    expectError(await call(app, userA, 'GET', `${ME}/${req.id}/proof`), 409, 'FILE_NOT_AVAILABLE');
    const fileId = await fileIdOf(req.id);
    await env.scan(fileId);
    const own = await call(app, userA, 'GET', `${ME}/${req.id}/proof`);
    expect(own.status).toBe(200);
    expect(own.headers['cache-control']).toBe('no-store');
    expect(Buffer.from(own.body as Buffer).equals(PDF)).toBe(true);

    const mine = await call(app, userA, 'GET', ME);
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((r: { id: string }) => r.id)).toEqual([req.id]);

    // HR: the inbox, the detail (with the live record) and the audited proof.
    const inbox = await call(app, hr, 'GET', `${HR}?status=PENDING`);
    expect(inbox.status, JSON.stringify(inbox.body)).toBe(200);
    expect(inbox.body.meta).toMatchObject({ page: 1, total: 1 });
    expect(inbox.body.data[0]).toMatchObject({ id: req.id, employeeNo: expect.any(String) });
    const detail = await call(app, hr, 'GET', `${HR}/${req.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      request: { id: req.id, status: 'PENDING' },
      record: { status: 'PENDING_REVIEW' },
    });
    const proof = await call(app, hr, 'GET', `${HR}/${req.id}/proof`);
    expect(proof.status).toBe(200);

    const approved = await call(app, hr, 'POST', `${HR}/${req.id}/approve`, {
      version: 1,
      note: 'Matches the guard logbook',
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.request).toMatchObject({
      status: 'APPROVED',
      reviewNote: 'Matches the guard logbook',
      version: 2,
    });
    expect(approved.body.record).toMatchObject({ status: 'OK', flags: ['PRESENT'] });
    expect(await recordOn(empA, D)).toMatchObject({ status: 'OK', flags: ['PRESENT'] });

    const logs = await correctionLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      correction_request_id: req.id,
      entered_by: hr.id,
      log_type: 'OUT',
    });
    const adjustments = await q<{ source: string; ref_id: string; field: string }>(
      'SELECT source, ref_id, field FROM attendance_adjustments WHERE employee_id = :empA',
      { empA },
    );
    expect(adjustments).toEqual([{ source: 'CORRECTION_REQUEST', ref_id: req.id, field: 'log' }]);
    expect(await auditActions()).toEqual([
      'attendance.correction_requested',
      'attendance.correction_proof_downloaded',
      'attendance.correction_proof_downloaded',
      'attendance.correction_approved',
    ]);

    // The employee sees the decision and its note.
    const after = await call(app, userA, 'GET', ME);
    expect(after.body.data[0]).toMatchObject({
      status: 'APPROVED',
      reviewNote: 'Matches the guard logbook',
    });

    // Double approve: 409, nothing more written.
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 2 }),
      409,
      'INVALID_STATE',
    );
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 1 }),
      409,
      'INVALID_STATE',
    );
    expect(await correctionLogs()).toHaveLength(1);
  });

  it('a JSON body without a proof is accepted; the proof route is 404 then', async () => {
    const req = await filed(userA);
    expect(req).toMatchObject({ proof: null });
    expectError(await call(app, userA, 'GET', `${ME}/${req.id}/proof`), 404, 'NOT_FOUND');
    expectError(await call(app, hr, 'GET', `${HR}/${req.id}/proof`), 404, 'NOT_FOUND');
  });

  it('reject needs a note; the employee sees it; decided requests cannot be cancelled', async () => {
    const req = await filed(userA);
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/reject`, { version: 1 }),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/reject`, { version: 7, note: 'No proof' }),
      409,
      'VERSION_CONFLICT',
    );
    const rejected = await call(app, hr, 'POST', `${HR}/${req.id}/reject`, {
      version: 1,
      note: 'The guard logbook shows no exit at 17:00',
    });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.request).toMatchObject({ status: 'REJECTED', version: 2 });
    const mine = await call(app, userA, 'GET', ME);
    expect(mine.body.data[0]).toMatchObject({
      status: 'REJECTED',
      reviewNote: 'The guard logbook shows no exit at 17:00',
    });
    expectError(await call(app, userA, 'POST', `${ME}/${req.id}/cancel`), 409, 'INVALID_STATE');
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 2 }),
      409,
      'INVALID_STATE',
    );
    expect(await correctionLogs()).toHaveLength(0);
    expect(await recordOn(empA, D)).toMatchObject({ status: 'PENDING_REVIEW' });
    expect(await auditActions()).toEqual([
      'attendance.correction_requested',
      'attendance.correction_rejected',
    ]);
  });

  it('the employee cancels a pending request; the date can then be filed again', async () => {
    const req = await filed(userA);
    expectError(await call(app, userA, 'POST', ME, outAt17()), 409, 'CORRECTION_EXISTS');
    const cancelled = await call(app, userA, 'POST', `${ME}/${req.id}/cancel`);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body.request).toMatchObject({ status: 'CANCELLED' });
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 2 }),
      409,
      'INVALID_STATE',
    );
    await filed(userA);
    const inbox = await call(app, hr, 'GET', `${HR}?status=CANCELLED`);
    expect(inbox.body.data.map((r: { id: string }) => r.id)).toEqual([req.id]);
    expect(await auditActions()).toEqual([
      'attendance.correction_requested',
      'attendance.correction_cancelled',
      'attendance.correction_requested',
    ]);
  });
});

describe('filing rules', () => {
  it('the date must be past or today, a record or a scheduled workday, and unlocked', async () => {
    const tomorrow = new Date(Date.parse(`${todayInManila()}T00:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    expectError(await call(app, userA, 'POST', ME, outAt17(tomorrow)), 400, 'VALIDATION_FAILED');
    // A rest day with no record is neither a record nor a scheduled day.
    expectError(await call(app, userA, 'POST', ME, outAt17(SATURDAY)), 400, 'VALIDATION_FAILED');
    // A scheduled workday that has no record yet is fine.
    await filed(userA, outAt17('2026-12-02'));
    // Logs must fall on the work date or the day after.
    expectError(
      await call(app, userA, 'POST', ME, {
        ...outAt17('2026-12-03'),
        logs: [{ at: '2026-12-08T17:00', type: 'OUT' }],
      }),
      400,
      'VALIDATION_FAILED',
    );
    // Reason is 10-500 characters.
    expectError(
      await call(app, userA, 'POST', ME, { ...outAt17('2026-12-03'), reason: 'short' }),
      400,
      'VALIDATION_FAILED',
    );
    await approvePeriod('2026-12-07', '2026-12-11');
    expectError(await call(app, userA, 'POST', ME, outAt17('2026-12-08')), 409, 'PERIOD_LOCKED');
  });

  it('only PDF, PNG or JPEG proofs up to 5 MB are accepted', async () => {
    const blobs = await env.blobs();
    expectError(
      await fileCorrection(userA, outAt17(), {
        file: Buffer.from('plain text pretending to be a pdf'),
        filename: 'proof.pdf',
      }),
      422,
      'FILE_REJECTED',
    );
    const big = Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]);
    expectError(
      await fileCorrection(userA, outAt17(), { file: big, filename: 'proof.pdf' }),
      413,
      'PAYLOAD_TOO_LARGE',
    );
    expect(await q('SELECT id FROM attendance_correction_requests')).toHaveLength(0);
    expect(await env.blobs()).toEqual(blobs);
    // A PNG just under the cap is fine.
    const png = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 - PNG.length)]);
    const ok = await fileCorrection(userA, outAt17(), { file: png, filename: 'proof.png' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.request.proof).toMatchObject({ mime: 'image/png', sizeBytes: 5 * 1024 * 1024 });
  });
});

describe('IDOR and self-approval', () => {
  it("employee B cannot read, cancel or fetch the proof of A's request; body ids are ignored", async () => {
    const res = await fileCorrection(userA, outAt17(), { file: PDF, filename: 'a.pdf' });
    expect(res.status).toBe(201);
    const reqA = res.body.request as { id: string };
    const fileId = await fileIdOf(reqA.id);
    await env.scan(fileId);

    const listB = await call(app, userB, 'GET', `${ME}?employeeId=${empA}`);
    expect(listB.status).toBe(200);
    expect(listB.body.data).toEqual([]);
    expectError(await call(app, userB, 'GET', `${ME}/${reqA.id}/proof`), 404, 'NOT_FOUND');
    expectError(
      await call(app, userB, 'POST', `${ME}/${reqA.id}/cancel`, { employeeId: empA }),
      404,
      'NOT_FOUND',
    );
    // The back-office routes stay closed to an employee.
    for (const [method, path] of [
      ['GET', HR],
      ['GET', `${HR}/${reqA.id}`],
      ['GET', `${HR}/${reqA.id}/proof`],
      ['POST', `${HR}/${reqA.id}/approve`],
      ['POST', `${HR}/${reqA.id}/reject`],
    ] as const) {
      expect((await call(app, userB, method, path, { version: 1, note: 'x' })).status).toBe(403);
    }

    // B naming A in the body files for B, never for A.
    const forB = await call(app, userB, 'POST', ME, {
      ...outAt17(),
      employeeId: empA,
      employee_id: empA,
    });
    expect(forB.status, JSON.stringify(forB.body)).toBe(201);
    expect(forB.body.request.employeeId).toBe(empB);

    const a = await call(app, hr, 'GET', `${HR}/${reqA.id}`);
    expect(a.body.request).toMatchObject({ status: 'PENDING', employeeId: empA });
    expect(await auditActions()).toEqual([
      'attendance.correction_requested',
      'attendance.correction_requested',
    ]);

    const unlinked = await actorWith(['EMPLOYEE']);
    expectError(await call(app, unlinked, 'GET', ME), 404, 'NOT_FOUND');
    expectError(await call(app, unlinked, 'POST', ME, outAt17()), 404, 'NOT_FOUND');
  });

  it('an approver cannot decide a request for the employee linked to their own user', async () => {
    const reviewerUser = await createUser(['SUPER_ADMIN']);
    const own = await hireEmployee(fx, no());
    await link(reviewerUser.id, own);
    await insertLog(own, `${D}T08:00`, 'IN');
    await processService.processRange({ employeeIds: [own], from: D, to: D });
    const reviewer = await sessionFor(reviewerUser);
    const req = await filed(reviewer);

    expectError(
      await call(app, reviewer, 'POST', `${HR}/${req.id}/approve`, { version: 1 }),
      409,
      'SAME_AUTHOR',
    );
    expectError(
      await call(app, reviewer, 'POST', `${HR}/${req.id}/reject`, {
        version: 1,
        note: 'Rejecting my own request',
      }),
      409,
      'SAME_AUTHOR',
    );
    expect(await correctionLogs()).toHaveLength(0);
    const approved = await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 1 });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  });
});

describe('restated and duplicate times (fix round 1)', () => {
  const fullDay = (extra: { at: string; type: string }[] = []) => ({
    workDate: D,
    logs: [{ at: `${D}T08:00`, type: 'IN' }, ...extra, { at: `${D}T17:00`, type: 'OUT' }],
    reason: 'Restating my whole day with the lunch break',
  });

  it('a request restating stored live logs is approved and inserts only the new times', async () => {
    const first = await filed(userA);
    expect((await call(app, hr, 'POST', `${HR}/${first.id}/approve`, { version: 1 })).status).toBe(
      200,
    );

    // 08:00 IN is the imported log, 17:00 OUT the first correction's log: both live.
    const second = await filed(
      userA,
      fullDay([
        { at: `${D}T12:00`, type: 'OUT' },
        { at: `${D}T13:00`, type: 'IN' },
      ]),
    );
    const approved = await call(app, hr, 'POST', `${HR}/${second.id}/approve`, { version: 1 });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.request).toMatchObject({ status: 'APPROVED' });

    const logs = await correctionLogs();
    expect(logs.map((l) => [l.correction_request_id, l.log_type])).toEqual([
      [second.id, 'OUT'],
      [second.id, 'IN'],
      [first.id, 'OUT'],
    ]);
    const adjustments = await q<{ field: string; new_value: { at: string; type: string } }>(
      `SELECT field, new_value FROM attendance_adjustments
       WHERE ref_id = :id ORDER BY new_value->>'at'`,
      { id: second.id },
    );
    expect(adjustments.map((a) => [a.field, a.new_value.at, a.new_value.type])).toEqual([
      ['log_already_stored', `${D}T08:00:00`, 'IN'],
      ['log', `${D}T12:00:00`, 'OUT'],
      ['log', `${D}T13:00:00`, 'IN'],
      ['log_already_stored', `${D}T17:00:00`, 'OUT'],
    ]);
    const [audit] = await q<{
      after: {
        logs: unknown[];
        skipped: { at: string; type: string; logId: string; source: string }[];
      };
    }>(
      `SELECT after FROM audit.audit_logs
       WHERE action = 'attendance.correction_approved' AND resource_id = :id`,
      { id: second.id },
    );
    expect(audit!.after.logs).toHaveLength(2);
    expect(audit!.after.skipped.map((x) => [x.at, x.type, x.source])).toEqual([
      [`${D}T08:00:00`, 'IN', 'IMPORT'],
      [`${D}T17:00:00`, 'OUT', 'CORRECTION'],
    ]);
    expect(await recordOn(empA, D)).toMatchObject({ status: 'OK' });
  });

  it('a requested time matching a voided stored log is 409 LOG_EXISTS (the void is never undone)', async () => {
    const first = await filed(userA);
    expect((await call(app, hr, 'POST', `${HR}/${first.id}/approve`, { version: 1 })).status).toBe(
      200,
    );
    const [log] = await correctionLogs();
    const voided = await call(app, hr, 'POST', '/api/v1/attendance/log-voids', {
      logId: log!.id,
      reason: 'The guard logbook shows no exit at that time',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(201);

    const second = await filed(userA);
    const res = await call(app, hr, 'POST', `${HR}/${second.id}/approve`, { version: 1 });
    expectError(res, 409, 'LOG_EXISTS');
    expect(res.body.error.message).toMatch(/voided/);
    expect((await call(app, hr, 'GET', `${HR}/${second.id}`)).body.request.status).toBe('PENDING');
    expect(await correctionLogs()).toHaveLength(1);
    expect(
      await q('SELECT 1 FROM attendance_log_voids WHERE log_id = :id', { id: log!.id }),
    ).toHaveLength(1);
  });

  it('a requested time matching a voided imported log with a device id is 409 LOG_EXISTS', async () => {
    // A Format B SUMMARY OUT at 17:00, voided by HR: it holds no key a CORRECTION insert takes.
    const summary = await insertLog(empA, `${D}T17:00`, 'OUT', 'SUMMARY');
    await processService.processRange({ employeeIds: [empA], from: D, to: D });
    const voided = await call(app, hr, 'POST', '/api/v1/attendance/log-voids', {
      logId: summary,
      reason: 'The summary row was keyed for the wrong day',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(201);

    const req = await filed(userA);
    const res = await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 1 });
    expectError(res, 409, 'LOG_EXISTS');
    expect(res.body.error.message).toMatch(/voided/);
    expect((await call(app, hr, 'GET', `${HR}/${req.id}`)).body.request.status).toBe('PENDING');
    expect(await correctionLogs()).toHaveLength(0);
    expect(await recordOn(empA, D)).toMatchObject({ status: 'PENDING_REVIEW' });
  });

  it('duplicate times inside one request are 400 at filing', async () => {
    expectError(
      await call(app, userA, 'POST', ME, {
        workDate: D,
        logs: [
          { at: `${D}T17:00`, type: 'OUT' },
          { at: `${D}T17:00:00`, type: 'OUT' },
        ],
        reason: REASON,
      }),
      400,
      'VALIDATION_FAILED',
    );
    expect(await q('SELECT id FROM attendance_correction_requests')).toHaveLength(0);
  });
});

describe('period lock', () => {
  it('approving a request whose date was locked after filing is 409 PERIOD_LOCKED', async () => {
    const req = await filed(userA);
    await approvePeriod(D, '2026-12-04');
    const before = await rowsIn(D, D);
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 1 }),
      409,
      'PERIOD_LOCKED',
    );
    expect((await call(app, hr, 'GET', `${HR}/${req.id}`)).body.request.status).toBe('PENDING');
    expect(await correctionLogs()).toHaveLength(0);
    expect(await rowsIn(D, D)).toEqual(before);
  });
});

// ---- F21: a correction approval racing a period approval serialises ---------------------------

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
};

/** Polls until the period approval or a writer waits for an attendance lock. */
async function waitForLockWait(): Promise<void> {
  for (let i = 0; ; i += 1) {
    // Only the intended waits count: the period approval on an employee's attendance advisory
    // lock (its processing pass), or a row or table lock wait held up by a session holding a
    // payroll_periods lock (FOR UPDATE / FOR SHARE); never pg-boss or other advisory locks.
    const [row] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks w
       WHERE NOT w.granted AND (
         (w.locktype = 'advisory' AND w.classid = :ns)
         OR (w.locktype <> 'advisory' AND EXISTS (SELECT 1 FROM pg_locks h
           WHERE h.pid = ANY(pg_blocking_pids(w.pid)) AND h.granted
             AND h.relation = 'payroll_periods'::regclass)))`,
      { ns: ATTENDANCE_LOCK_NAMESPACE },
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
  correlationId: 'correction-lock-test',
});

describe('F21: correction approval vs period approval', () => {
  it('a correction approval in flight makes the period approval wait; the period then locks the corrected day', async () => {
    // B's day is complete, so only A's open day decides whether the period can be approved.
    await insertLog(empB, `${D}T17:00`, 'OUT');
    await processService.processRange({ employeeIds: [empB], from: D, to: D });
    const req = await filed(userA);
    const period = await createPeriod(app, hr, D, D);

    // The correction approval pauses after its inserts, holding A's lock and the period FOR SHARE.
    const inside = gate();
    const resume = gate();
    const corrections = createCorrectionsService({
      process: {
        async processRange(input, t) {
          inside.open();
          await resume.opened;
          return processService.processRange(input, t);
        },
      },
    });
    const approving = corrections.approve(req.id, { version: 1 }, hr.id, {
      correlationId: 'correction-lock-test',
    });
    await inside.opened;

    let settled = false;
    const approval = periodApprovalService.runApproval(approvalJob(period));
    void approval.then(
      () => (settled = true),
      () => (settled = true),
    );
    await waitForLockWait();
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBe(false);
    expect((await periodOf(app, hr, period.id)).attendanceStatus).toBe('OPEN');
    resume.open();

    expect((await approving).request).toMatchObject({ status: 'APPROVED' });
    expect(await approval).toMatchObject({ approved: true, recordsApproved: 2 });
    expect(await recordOn(empA, D)).toMatchObject({
      status: 'OK',
      flags: ['PRESENT'],
      approved: true,
    });

    // Locked now: filing again for that day is refused and the record stays byte-identical.
    const locked = await rowsIn(D, D);
    expectError(
      await call(app, userA, 'POST', ME, {
        ...outAt17(),
        logs: [{ at: `${D}T18:00`, type: 'OUT' }],
      }),
      409,
      'PERIOD_LOCKED',
    );
    expect(await rowsIn(D, D)).toEqual(locked);
  });

  it('a correction approval arriving while the period approval holds the period waits, then answers 409', async () => {
    // B's day is complete (OK), so the period can be approved; B asks to add a lunch break.
    await insertLog(empB, `${D}T17:00`, 'OUT');
    await processService.processRange({ employeeIds: [empA, empB], from: D, to: D });
    await testSequelize.query(
      `INSERT INTO attendance_day_resolutions (employee_id, work_date, kind, reason, resolved_by)
       VALUES (:empA, :D, 'ACCEPT_AS_IS', 'Settled for the lock test', :hr)`,
      { replacements: { empA, D, hr: hr.id } },
    );
    await processService.processRange({ employeeIds: [empA], from: D, to: D });
    const req = await filed(userB, {
      workDate: D,
      logs: [
        { at: `${D}T12:00`, type: 'OUT' },
        { at: `${D}T13:00`, type: 'IN' },
      ],
      reason: 'I took my lunch break outside',
    });
    const period = await createPeriod(app, hr, D, D);

    // The period approval pauses inside its locked transaction (period FOR UPDATE held).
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
    const write = call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 1 }).then((res) => {
      settled = true;
      return res;
    });
    await waitForLockWait();
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBe(false);
    resume.open();

    expect(await approval).toMatchObject({ approved: true, recordsApproved: 2 });
    const locked = await rowsIn(D, D);
    expectError(await write, 409, 'PERIOD_LOCKED');
    expectError(
      await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 1 }),
      409,
      'PERIOD_LOCKED',
    );
    expect((await call(app, hr, 'GET', `${HR}/${req.id}`)).body.request.status).toBe('PENDING');
    expect(await correctionLogs()).toHaveLength(0);
    expect(await rowsIn(D, D)).toEqual(locked);
    expect(await recordOn(empB, D)).toMatchObject({ status: 'OK', approved: true });
  });
});

describe('final review I2: correction approval recomputes D-1', () => {
  it('an approved OUT on D that belongs to D-1 night shift completes D-1 in the same request', async () => {
    const D2 = '2026-12-02';
    const night = await hireEmployee(fx, no());
    await assignSchedule(
      'EMPLOYEE',
      night,
      await createSchedule(app, admin, '22:00', '07:00', '02:00'),
    );
    await link(userAId, night);
    await insertLog(night, `${D}T22:00`, 'IN');
    await processService.processRange({ employeeIds: [night], from: D, to: D2 });
    expect(await recordOn(night, D)).toMatchObject({ flags: ['INCOMPLETE'] });

    const req = await filed(userA, {
      workDate: D2,
      logs: [{ at: `${D2}T07:00`, type: 'OUT' }],
      reason: REASON,
    });
    const approved = await call(app, hr, 'POST', `${HR}/${req.id}/approve`, { version: 1 });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await recordOn(night, D)).toMatchObject({
      flags: ['PRESENT'],
      status: 'OK',
      worked_min: 480,
    });
  });
});

describe('final review I5: correction approval for an archived, separated employee', () => {
  it('approves a correction on the last active day; one after the separation is refused', async () => {
    const D2 = '2026-12-02';
    const D3 = '2026-12-03';
    const last = await filed(userA); // empA, D: OUT at 17:00
    const late = await filed(userA, outAt17(D3));
    // RESIGNED effective D2 (last active day D), then archived.
    await testSequelize.query(
      `UPDATE employee_status_history SET valid_to = :last WHERE employee_id = :e;
       INSERT INTO employee_status_history (employee_id, valid_from, status)
       VALUES (:e, :from, 'RESIGNED');
       UPDATE employees SET archived_at = now() WHERE id = :e`,
      { replacements: { e: empA, last: D, from: D2 } },
    );
    const ok = await call(app, hr, 'POST', `${HR}/${last.id}/approve`, { version: 1 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await recordOn(empA, D)).toMatchObject({ flags: ['PRESENT'], status: 'OK' });

    expectError(
      await call(app, hr, 'POST', `${HR}/${late.id}/approve`, { version: 1 }),
      409,
      'EMPLOYEE_SEPARATED',
    );
    expect((await call(app, hr, 'GET', `${HR}/${late.id}`)).body.request.status).toBe('PENDING');
  });
});
