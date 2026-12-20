import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { addDays } from '@careview/payroll-engine';
import ExcelJS from 'exceljs';
import type { Express } from 'express';
import type { JobWithMetadata } from 'pg-boss';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { getBoss } from '../src/jobs/boss.ts';
import { createAttendanceProcessHandler } from '../src/jobs/handlers/attendance-process.ts';
import { createDtrImportHandler, type DtrImportData } from '../src/jobs/handlers/dtr-import.ts';
import { QUEUES } from '../src/jobs/queues.ts';
import { createDtrImportsService } from '../src/modules/attendance-imports/index.ts';
import type { AttendanceProcessJob } from '../src/modules/attendance/index.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import {
  DTR_A_HEADER_ROW,
  DTR_A_RECORDS,
  DTR_A_RECORD_COUNT,
  DTR_A_ROWS,
  DTR_A_SHEET,
  DTR_A_STATS,
  DTR_B_HEADER_ROW,
  DTR_B_RECORDS,
  DTR_B_RECORD_COUNT,
  DTR_B_SHEET,
  DTR_B_STATS,
  DTR_FIXTURE_DEFAULT_RECORD,
  DTR_FIXTURE_EMPLOYEES,
  DTR_FIXTURE_RANGE,
  DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO,
  type DtrExpectedRecord,
} from './fixtures/dtr-contract.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { approvePeriod, assignSchedule, createSchedule, hireEmployee } from './setup/attendance.ts';
import { resetAttendanceConfig, resetDb, testSequelize } from './setup/db.ts';
import { startDocumentEnv, type DocumentEnv } from './setup/documents.ts';
import { clearEmployees, createOrgFixture } from './setup/employees.ts';

/** Synthetic fixtures only (see dtr-contract.ts). */
const FILE_A = readFileSync(resolve(import.meta.dirname, 'fixtures/dtr-format-a.xlsx'));
const FILE_B = readFileSync(resolve(import.meta.dirname, 'fixtures/dtr-format-b.xlsx'));
const BASE = '/api/v1/attendance-imports';
const UNMATCHED = '/api/v1/attendance/unmatched-logs';
const CSRF = 'test-csrf-token';
const RANGE = { rangeStart: DTR_FIXTURE_RANGE.start, rangeEnd: DTR_FIXTURE_RANGE.end };
/** An active employee on the day schedule with no logs in any file. */
const NO_LOGS_EMPLOYEE = '0907';

let env: DocumentEnv;
let app: Express;
let hr: Actor;
let fx: Awaited<ReturnType<typeof createOrgFixture>>;
let daySchedule: string;
const employees: Record<string, string> = {};

interface BatchJson {
  id: string;
  status: string;
  version: number;
  mapping: Record<string, number>;
  overrideReason: string | null;
  commitJobId: string | null;
  stats: Record<string, number> | null;
}

interface RecordJson {
  id: string;
  employeeNo: string;
  workDate: string;
  flags: string[];
  status: string;
  workedMin: number;
  breakMin: number;
  computedAt: string;
  inputHash: string;
  hasLogs: boolean;
}

async function q<T>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
  const [rows] = await testSequelize.query(sql, { replacements });
  return rows as T[];
}

function upload(file: Buffer, fields: Record<string, string>) {
  let req = request(app).post(BASE).set('X-CSRF-Token', CSRF).set('Cookie', hr.cookie);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req.attach('file', file, { filename: 'dtr.xlsx' });
}

async function batchOf(id: string): Promise<BatchJson> {
  const res = await call(app, hr, 'GET', `${BASE}/${id}`);
  expect(res.status).toBe(200);
  return res.body.batch as BatchJson;
}

/** Upload, map (as detected) and run the validate job in-process: a VALIDATED batch. */
async function validated(
  file: Buffer,
  format: 'A' | 'B',
  range: { rangeStart: string; rangeEnd: string },
  sheet: { name: string; headerRow: number } = { name: 'Logs', headerRow: 1 },
): Promise<{ batch: BatchJson; duplicateFile: { batchId: string } | null }> {
  const up = await upload(file, { format, ...range });
  expect(up.status, JSON.stringify(up.body)).toBe(201);
  const id = up.body.batch.id as string;
  const current = await batchOf(id);
  const mapped = await call(app, hr, 'PUT', `${BASE}/${id}/mapping`, {
    sheetName: sheet.name,
    headerRow: sheet.headerRow,
    mapping: current.mapping,
    dateFormat: 'ISO',
    version: current.version,
  });
  expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
  const started = await call(app, hr, 'POST', `${BASE}/${id}/validate`, {});
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const [result] = await createDtrImportHandler({ storage: env.storage })([
    job(started.body.jobId as string, id, 'validate'),
  ]);
  expect(result?.status).toBe('completed');
  const batch = await batchOf(id);
  expect(batch.status).toBe('VALIDATED');
  return { batch, duplicateFile: up.body.duplicateFile };
}

function job(id: string, batchId: string, step: 'validate' | 'commit', retryCount = 0) {
  return {
    id,
    name: QUEUES.dtrImport,
    data: { batchId, step },
    retryCount,
    retryLimit: 2,
  } as unknown as JobWithMetadata<DtrImportData>;
}

function confirm(batch: BatchJson, extra: Record<string, unknown> = {}) {
  return call(app, hr, 'POST', `${BASE}/${batch.id}/confirm`, {
    reviewedWarnings: true,
    version: batch.version,
    ...extra,
  });
}

/** Runs the batch's commit job once, in-process, as the worker would. */
async function runCommit(batchId: string): Promise<BatchJson> {
  const { commitJobId } = await batchOf(batchId);
  expect(commitJobId).toBeTruthy();
  const [result] = await createDtrImportHandler({ storage: env.storage })([
    job(commitJobId!, batchId, 'commit'),
  ]);
  expect(result?.status).toBe('completed');
  return batchOf(batchId);
}

async function confirmAndCommit(batch: BatchJson, extra: Record<string, unknown> = {}) {
  const res = await confirm(batch, extra);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return runCommit(batch.id);
}

/** Runs every queued attendance-process job to completion; returns their payloads. */
async function drainProcessing(): Promise<AttendanceProcessJob[]> {
  // The app role owns the pg-boss schema.
  const [found] = await sequelize.query(
    `SELECT id, data FROM pgboss.job WHERE name = :name AND state = 'created' ORDER BY created_on`,
    { replacements: { name: QUEUES.attendanceProcess } },
  );
  const rows = found as { id: string; data: AttendanceProcessJob }[];
  const jobs = rows.map(
    (r) =>
      ({
        id: r.id,
        name: QUEUES.attendanceProcess,
        data: r.data,
        retryCount: 0,
        retryLimit: 3,
      }) as unknown as JobWithMetadata<AttendanceProcessJob>,
  );
  const results = await createAttendanceProcessHandler()(jobs);
  expect(results.every((r) => r.status === 'completed')).toBe(true);
  await getBoss().deleteAllJobs(QUEUES.attendanceProcess);
  return rows.map((r) => r.data);
}

async function allRecords(): Promise<RecordJson[]> {
  return q<RecordJson>(
    `SELECT r.id, e.employee_no AS "employeeNo", to_char(r.work_date, 'YYYY-MM-DD') AS "workDate",
       r.flags, r.status, r.worked_min AS "workedMin", r.break_min AS "breakMin",
       r.computed_at::text AS "computedAt", r.computed_from->>'inputHash' AS "inputHash",
       (jsonb_array_length(r.computed_from->'logIds') > 0
         OR jsonb_array_length(r.computed_from->'ignored') > 0) AS "hasLogs"
     FROM daily_attendance_records r JOIN employees e ON e.id = r.employee_id
     ORDER BY e.employee_no, r.work_date`,
  );
}

/** Every record built from logs matches the contract (listed, else the default record). */
function expectContract(
  recs: RecordJson[],
  contract: readonly DtrExpectedRecord[],
  expectedCount: number,
) {
  const fixtureNos = new Set<string>(DTR_FIXTURE_EMPLOYEES.map((e) => e.employeeNo));
  const withLogs = recs.filter((r) => r.hasLogs && fixtureNos.has(r.employeeNo));
  expect(withLogs).toHaveLength(expectedCount);
  const byKey = new Map(withLogs.map((r) => [`${r.employeeNo}|${r.workDate}`, r]));
  for (const c of contract)
    expect(byKey.has(`${c.employeeNo}|${c.workDate}`), c.workDate).toBe(true);
  const listed = new Map(contract.map((c) => [`${c.employeeNo}|${c.workDate}`, c]));
  for (const [key, r] of byKey) {
    const want = listed.get(key) ?? DTR_FIXTURE_DEFAULT_RECORD;
    expect({ key, flags: [...r.flags].sort(), status: r.status }).toEqual({
      key,
      flags: [...want.flags].sort(),
      status: want.status,
    });
    if ('workedMin' in want && want.workedMin !== undefined) {
      expect({ key, workedMin: r.workedMin }).toEqual({ key, workedMin: want.workedMin });
    }
  }
}

async function workbook(headers: string[], rows: (string | number | null)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Logs');
  ws.addRow(headers);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const A_HEADERS = ['Employee Number', 'Timestamp', 'Log Type', 'Device ID'];
const B_HEADERS = ['Employee Number', 'Date', 'Time In', 'Time Out', 'Break Minutes'];

/** Stored logs of one employee number as Format A rows (Manila wall time, type, device). */
async function storedRowsOf(no: string): Promise<(string | null)[][]> {
  const rows = await q<{ at: string; type: string | null; device: string | null }>(
    `SELECT to_char(logged_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD HH24:MI:SS') AS at,
       log_type AS type, device_id AS device
     FROM raw_attendance_logs WHERE employee_no_raw = :no ORDER BY logged_at, id`,
    { no },
  );
  return rows.map((r) => [no, r.at, r.type, r.device]);
}

async function logCount(where = 'true', replacements: Record<string, unknown> = {}) {
  const [row] = await q<{ n: number }>(
    `SELECT count(*)::int AS n FROM raw_attendance_logs WHERE ${where}`,
    replacements,
  );
  return row!.n;
}

async function audits(action: string, resourceId?: string) {
  return q<{ after: Record<string, unknown>; reason: string | null; resource_id: string }>(
    `SELECT after, reason, resource_id FROM audit.audit_logs
     WHERE action = :action ${resourceId ? 'AND resource_id = :resourceId' : ''} ORDER BY id`,
    { action, resourceId },
  );
}

async function clearAttendanceData() {
  await getBoss().deleteAllJobs(QUEUES.attendanceProcess);
  await getBoss().deleteAllJobs(QUEUES.dtrImport);
  await testSequelize.query(
    `TRUNCATE attendance_log_voids, attendance_adjustments, daily_attendance_records,
       raw_attendance_logs, attendance_declared_breaks`,
  );
  await testSequelize.query('DELETE FROM attendance_import_batches');
}

beforeAll(async () => {
  await resetDb();
  await resetAttendanceConfig();
  rbacService.clearCache();
  env = await startDocumentEnv();
  await getBoss().deleteAllJobs(QUEUES.dtrImport);
  await getBoss().deleteAllJobs(QUEUES.attendanceProcess);
  app = createApp({ storage: env.storage });
  hr = await actorWith(['SUPER_ADMIN']);
  fx = await createOrgFixture();
  // The contract's schedules: Mon-Fri 08:00-17:00 (break 12:00) and 22:00-07:00 (break 02:00).
  daySchedule = await createSchedule(app, hr);
  const night = await createSchedule(app, hr, '22:00', '07:00', '02:00');
  for (const e of DTR_FIXTURE_EMPLOYEES) {
    const id = await hireEmployee(fx, e.employeeNo, { from: '2026-01-01' });
    employees[e.employeeNo] = id;
    await assignSchedule('EMPLOYEE', id, e.schedule === 'DTR-NIGHT' ? night : daySchedule);
    if ('statusEffectiveDate' in e) {
      await testSequelize.query(
        `UPDATE employee_status_history SET valid_to = CAST(:to AS date) - 1 WHERE employee_id = :id`,
        { replacements: { id, to: e.statusEffectiveDate } },
      );
      await testSequelize.query(
        `INSERT INTO employee_status_history (employee_id, valid_from, status)
         VALUES (:id, :from, :status)`,
        { replacements: { id, from: e.statusEffectiveDate, status: e.status } },
      );
    }
  }
  employees[NO_LOGS_EMPLOYEE] = await hireEmployee(fx, NO_LOGS_EMPLOYEE, { from: '2026-01-01' });
  await assignSchedule('EMPLOYEE', employees[NO_LOGS_EMPLOYEE], daySchedule);
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  await clearAttendanceData();
  await testSequelize.query('TRUNCATE payroll_periods CASCADE');
  await clearEmployees();
  await env.stop();
  await testSequelize.close();
});

describe('DTR commit: Format B daily summary', () => {
  afterAll(clearAttendanceData);

  it('import -> records match the fixture contract; SUMMARY logs carry the work date; breaks are declared', async () => {
    const { batch } = await validated(FILE_B, 'B', RANGE, {
      name: DTR_B_SHEET,
      headerRow: DTR_B_HEADER_ROW,
    });
    expect(batch.stats).toEqual(DTR_B_STATS);
    const done = await confirmAndCommit(batch);
    expect(done.status).toBe('COMPLETED');
    const stored = await logCount('batch_id = :id', { id: batch.id });
    expect(done.stats).toMatchObject({ logsInserted: stored, logsAlreadyStored: 0 });
    // Two logs (IN and OUT) per valid row, plus the unknown employee's row.
    expect(stored).toBeGreaterThanOrEqual(DTR_B_STATS.valid * 2);
    expect(await logCount("device_id <> 'SUMMARY'")).toBe(0);
    expect(await logCount("raw->>'workDate' IS NULL")).toBe(0);
    expect(await logCount('employee_id IS NULL')).toBe(stored - DTR_B_STATS.valid * 2);
    const [breaks] = await q<{ n: number }>(
      'SELECT count(*)::int AS n FROM attendance_declared_breaks WHERE batch_id = :id',
      { id: batch.id },
    );
    expect(breaks!.n).toBeGreaterThan(0);

    await drainProcessing();
    expectContract(await allRecords(), DTR_B_RECORDS, DTR_B_RECORD_COUNT);
  });
});

describe('DTR commit: Format A acceptance', () => {
  let first: BatchJson;
  let unknownLogs: number;

  it('confirm: 400 without reviewedWarnings, 409 on a stale version, 202 once, then 409 INVALID_STATE', async () => {
    const { batch } = await validated(FILE_A, 'A', RANGE, {
      name: DTR_A_SHEET,
      headerRow: DTR_A_HEADER_ROW,
    });
    expect(batch.stats).toEqual(DTR_A_STATS);
    first = batch;
    const noAck = await call(app, hr, 'POST', `${BASE}/${batch.id}/confirm`, {
      version: batch.version,
    });
    expect(noAck.status).toBe(400);
    const stale = await confirm(batch, { version: batch.version + 5 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const ok = await confirm(batch);
    expect(ok.status, JSON.stringify(ok.body)).toBe(202);
    expect(ok.body.jobId).toEqual(expect.any(String));
    const again = await confirm({ ...batch, version: (await batchOf(batch.id)).version });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE');
    const after = await batchOf(batch.id);
    expect(after).toMatchObject({ status: 'CONFIRMED', commitJobId: ok.body.jobId });
    expect(await audits('dtr.confirmed', batch.id)).toHaveLength(1);
  });

  it('import -> records match the fixture contract, for every active employee over the range', async () => {
    const done = await runCommit(first.id);
    expect(done.status).toBe('COMPLETED');
    // One log per usable row (valid + warning) and per unknown-employee row; the repeat is not.
    unknownLogs = DTR_A_ROWS.unknownEmployee.length;
    const expectedLogs = DTR_A_STATS.valid + DTR_A_STATS.warning + unknownLogs;
    expect(done.stats).toEqual({
      ...DTR_A_STATS,
      logsInserted: expectedLogs,
      logsAlreadyStored: 0,
      logsLinked: 0,
      logsSuperseded: 0,
      logsRestored: 0,
    });
    expect(await logCount('batch_id = :id', { id: first.id })).toBe(expectedLogs);
    expect(
      await logCount('employee_id IS NULL AND employee_no_raw = :no', {
        no: DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO,
      }),
    ).toBe(unknownLogs);
    const [imported] = await audits('dtr.imported', first.id);
    expect(imported!.after).toMatchObject({ logsInserted: expectedLogs, logsAlreadyStored: 0 });

    // F15: every employee active in the range is processed, also one with no logs at all.
    const jobs = await drainProcessing();
    const processed = new Set(jobs.flatMap((j) => j.employeeIds));
    for (const no of [...DTR_FIXTURE_EMPLOYEES.map((e) => e.employeeNo), NO_LOGS_EMPLOYEE]) {
      expect(processed.has(employees[no]!), no).toBe(true);
    }
    // I2: a day each side, where only existing records are recomputed (never a new NO_LOGS day).
    const before = addDays(RANGE.rangeStart, -1);
    const after = addDays(RANGE.rangeEnd, 1);
    expect(
      jobs.every(
        (j) =>
          j.from === before &&
          j.to === after &&
          JSON.stringify(j.existingOnlyDates) === JSON.stringify([before, after]),
      ),
    ).toBe(true);
    const recs = await allRecords();
    expectContract(recs, DTR_A_RECORDS, DTR_A_RECORD_COUNT);
    // Mon-Fri of 2026-12-01..15 are 11 workdays: each a NO_LOGS day awaiting review.
    const idle = recs.filter(
      (r) => r.employeeNo === NO_LOGS_EMPLOYEE && !r.flags.includes('REST_DAY'),
    );
    expect(idle.map((r) => [r.flags, r.status])).toEqual(
      Array.from({ length: 11 }, () => [['NO_LOGS'], 'PENDING_REVIEW']),
    );
  });

  it('re-import creates zero new rows', async () => {
    const logsBefore = await logCount();
    const recordsBefore = await allRecords();
    const { batch, duplicateFile } = await validated(FILE_A, 'A', RANGE, {
      name: DTR_A_SHEET,
      headerRow: DTR_A_HEADER_ROW,
    });
    expect(duplicateFile?.batchId).toBe(first.id);
    const blocked = await confirm(batch);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('DUPLICATE_FILE');
    expect((await batchOf(batch.id)).status).toBe('VALIDATED');

    const done = await confirmAndCommit(batch, { overrideReason: 'Re-sent by the branch' });
    expect(done.overrideReason).toBe('Re-sent by the branch');
    const attempted = DTR_A_STATS.valid + DTR_A_STATS.warning + unknownLogs;
    // Row counts keep their validation meaning; log counts are separate.
    expect(done.stats).toMatchObject({
      alreadyImported: DTR_A_STATS.valid + DTR_A_STATS.warning,
      logsInserted: 0,
      logsAlreadyStored: attempted,
    });
    expect(await logCount()).toBe(logsBefore);
    await drainProcessing();
    expect(await allRecords()).toEqual(recordsBefore);
    const [confirmed] = (await audits('dtr.confirmed', batch.id)).slice(-1);
    expect(confirmed!.reason).toBe('Re-sent by the branch');
  });

  it('an overlapping file with 2 extra days inserts only those', async () => {
    const no = '0902';
    const stored = await storedRowsOf(no);
    const extra = [
      [no, '2026-12-16 07:58:00', 'IN', 'DEV-09'],
      [no, '2026-12-16 17:03:00', 'OUT', 'DEV-09'],
      [no, '2026-12-17 07:55:00', 'IN', 'DEV-09'],
      [no, '2026-12-17 17:01:00', 'OUT', 'DEV-09'],
    ];
    const file = await workbook(A_HEADERS, [...stored, ...extra]);
    const recordsBefore = await allRecords();
    const { batch } = await validated(file, 'A', {
      rangeStart: '2026-12-01',
      rangeEnd: '2026-12-17',
    });
    const done = await confirmAndCommit(batch);
    expect(done.stats).toMatchObject({
      alreadyImported: stored.length,
      logsInserted: 4,
      logsAlreadyStored: stored.length,
    });
    expect(await logCount('batch_id = :id', { id: batch.id })).toBe(4);

    await drainProcessing();
    const recs = await allRecords();
    // Nothing up to the old range end was rewritten; the two new days have records.
    expect(recs.filter((r) => r.workDate <= RANGE.rangeEnd)).toEqual(recordsBefore);
    const fresh = recs.filter((r) => r.employeeNo === no && r.workDate > RANGE.rangeEnd);
    expect(fresh.map((r) => [r.workDate, r.flags, r.status])).toEqual([
      ['2026-12-16', ['PRESENT'], 'OK'],
      ['2026-12-17', ['PRESENT'], 'OK'],
    ]);
    // A range never processed before gets records for every active employee.
    expect(
      recs.filter((r) => r.employeeNo === NO_LOGS_EMPLOYEE && r.workDate > RANGE.rangeEnd),
    ).toHaveLength(2);
  });

  it('crash after chunk 1 then retry: no duplicates and the same final stats', async () => {
    const no = '0903';
    const already = (await storedRowsOf(no)).slice(0, 2);
    const fresh: (string | null)[][] = [];
    for (const d of ['18', '19', '21', '22', '23']) {
      fresh.push([no, `2026-12-${d} 08:00:00`, 'IN', 'DEV-03']);
      fresh.push([no, `2026-12-${d} 17:00:00`, 'OUT', 'DEV-03']);
    }
    const file = await workbook(A_HEADERS, [...already, ...fresh]);
    const { batch } = await validated(file, 'A', {
      rangeStart: '2026-12-01',
      rangeEnd: '2026-12-23',
    });
    expect(batch.stats).toMatchObject({ total: 12, valid: 10, warning: 2, alreadyImported: 2 });
    expect((await confirm(batch)).status).toBe(202);

    const service = createDtrImportsService({ storage: env.storage, commitChunkSize: 5 });
    let chunks = 0;
    await expect(
      service.commitBatch(batch.id, async () => {
        chunks += 1;
        if (chunks === 1) throw new Error('worker crashed');
      }),
    ).rejects.toThrow('worker crashed');
    const [mid] = await q<{ status: string; done: number }>(
      `SELECT b.status, (SELECT count(*)::int FROM attendance_import_rows r
         WHERE r.batch_id = b.id AND r.committed_at IS NOT NULL) AS done
       FROM attendance_import_batches b WHERE b.id = :id`,
      { id: batch.id },
    );
    expect(mid).toEqual({ status: 'PROCESSING', done: 5 });
    // The first chunk held the 2 stored rows and 3 new ones.
    expect(await logCount('batch_id = :id', { id: batch.id })).toBe(3);

    await service.commitBatch(batch.id);
    const done = await batchOf(batch.id);
    expect(done.status).toBe('COMPLETED');
    expect(done.stats).toEqual({
      total: 12,
      valid: 10,
      warning: 2,
      invalid: 0,
      duplicate: 0,
      unknownEmployee: 0,
      alreadyImported: 2,
      logsInserted: 10,
      logsAlreadyStored: 2,
      logsLinked: 0,
      logsSuperseded: 0,
      logsRestored: 0,
    });
    expect(await logCount('batch_id = :id', { id: batch.id })).toBe(10);
    const [dups] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT 1 FROM raw_attendance_logs
         GROUP BY employee_no_raw, logged_at, log_type, device_id HAVING count(*) > 1) d`,
    );
    expect(dups!.n).toBe(0);
    // Running again does nothing more.
    expect(await service.commitBatch(batch.id)).toBeNull();
    expect(await audits('dtr.imported', batch.id)).toHaveLength(1);
    await drainProcessing();
  });

  it('unknown employee logs stored then re-linked after creating employee 0999 -> records appear', async () => {
    const no = DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO;
    const before = await call(app, hr, 'GET', UNMATCHED);
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual([
      expect.objectContaining({ employeeNoRaw: no, logCount: unknownLogs, employee: null }),
    ]);
    expect((await call(app, hr, 'POST', `${UNMATCHED}/relink`, {})).body.linked).toBe(0);

    const id = await hireEmployee(fx, no, { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', id, daySchedule);
    const listed = await call(app, hr, 'GET', UNMATCHED);
    expect(listed.body.data[0].employee).toMatchObject({ id, employeeNo: no });

    const snapshot = await q<Record<string, unknown>>(
      `SELECT id, batch_id, employee_no_raw, logged_at::text, log_type, device_id, raw, source_row
       FROM raw_attendance_logs WHERE employee_no_raw = :no ORDER BY id`,
      { no },
    );
    const res = await call(app, hr, 'POST', `${UNMATCHED}/relink`, { employeeNoRaw: no });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ linked: unknownLogs, skippedLocked: 0 });
    expect(res.body.jobIds.length).toBeGreaterThan(0);
    // Only employee_id changed.
    expect(
      await q(
        `SELECT id, batch_id, employee_no_raw, logged_at::text, log_type, device_id, raw, source_row
         FROM raw_attendance_logs WHERE employee_no_raw = :no ORDER BY id`,
        { no },
      ),
    ).toEqual(snapshot);
    expect(await logCount('employee_no_raw = :no AND employee_id = :id', { no, id })).toBe(
      unknownLogs,
    );
    const [audit] = await audits('dtr.relinked', id);
    expect(audit!.after).toMatchObject({ employeeNo: no, logCount: unknownLogs });

    const jobs = await drainProcessing();
    expect(jobs.flatMap((j) => j.employeeIds)).toEqual([id]);
    const dates = await q<{ d: string }>(
      `SELECT DISTINCT to_char(logged_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS d
       FROM raw_attendance_logs WHERE employee_id = :id ORDER BY d`,
      { id },
    );
    const recs = (await allRecords()).filter((r) => r.employeeNo === no && r.hasLogs);
    expect(recs.map((r) => r.workDate)).toEqual(dates.map((r) => r.d));

    expect((await call(app, hr, 'GET', UNMATCHED)).body.data).toEqual([]);
    const again = await call(app, hr, 'POST', `${UNMATCHED}/relink`, {});
    expect(again.body).toMatchObject({ linked: 0, jobIds: [] });
  });

  it('format B v1 -> v2 -> v1 at commit: supersede voids, a blank break removes it, v1 is restored', async () => {
    const no = '0901';
    const day = '2026-12-30';
    const range = { rangeStart: day, rangeEnd: day };
    const v1 = await workbook(B_HEADERS, [[no, day, '08:00', '17:00', 60]]);
    const v2 = await workbook(B_HEADERS, [[no, day, '08:30', '17:30', null]]);
    const liveOf = () =>
      q<{ at: string }>(
        `SELECT to_char(l.logged_at AT TIME ZONE 'Asia/Manila', 'HH24:MI') AS at
         FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
         WHERE l.employee_no_raw = :no AND v.log_id IS NULL
           AND (l.raw->>'workDate') = :day ORDER BY l.logged_at`,
        { no, day },
      );
    const breakOf = async () =>
      (
        await q<{ minutes: number }>(
          `SELECT minutes FROM attendance_declared_breaks
           WHERE employee_id = :id AND work_date = :day`,
          { id: employees[no], day },
        )
      )[0]?.minutes ?? null;

    const one = await confirmAndCommit((await validated(v1, 'B', range)).batch);
    expect(one.stats).toMatchObject({ logsInserted: 2, logsSuperseded: 0 });
    expect(await liveOf()).toEqual([{ at: '08:00' }, { at: '17:00' }]);
    expect(await breakOf()).toBe(60);

    const two = await confirmAndCommit((await validated(v2, 'B', range)).batch);
    expect(two.stats).toMatchObject({ logsInserted: 2, logsSuperseded: 2 });
    const superseded = await audits('dtr.log_superseded', two.id);
    expect(superseded.map((a) => a.reason)).toEqual([
      `superseded by batch ${two.id}`,
      `superseded by batch ${two.id}`,
    ]);
    expect(await liveOf()).toEqual([{ at: '08:30' }, { at: '17:30' }]);
    expect(await breakOf()).toBeNull();
    const voids = await q<{ reason: string }>('SELECT reason FROM attendance_log_voids');
    expect(voids.map((v) => v.reason)).toEqual([
      `superseded by batch ${two.id}`,
      `superseded by batch ${two.id}`,
    ]);

    const { batch: three, duplicateFile } = await validated(v1, 'B', range);
    expect(duplicateFile?.batchId).toBe(one.id);
    const done = await confirmAndCommit(three, { overrideReason: 'The first summary was right' });
    expect(done.stats).toMatchObject({
      alreadyImported: 0,
      logsInserted: 0,
      logsAlreadyStored: 2,
      logsRestored: 2,
      logsSuperseded: 2,
    });
    expect(await audits('dtr.log_superseded', three.id)).toHaveLength(2);
    expect(await liveOf()).toEqual([{ at: '08:00' }, { at: '17:00' }]);
    expect(await breakOf()).toBe(60);
    const restored = await audits('dtr.log_restored', three.id);
    expect(restored).toHaveLength(2);
    expect(restored[0]!.after).toMatchObject({ voidReason: `superseded by batch ${two.id}` });
    const adjustments = await q<{ field: string; reason: string }>(
      `SELECT field, reason FROM attendance_adjustments WHERE employee_id = :id AND work_date = :day
       ORDER BY created_at, id`,
      { id: employees[no], day },
    );
    expect(adjustments.map((a) => a.field)).toEqual([
      'log_void',
      'log_void',
      'log_void',
      'log_void',
      'log_void',
      'log_void',
    ]);
    await drainProcessing();
    const rec = (await allRecords()).find((r) => r.employeeNo === no && r.workDate === day);
    expect(rec).toMatchObject({ flags: ['PRESENT'], status: 'OK', breakMin: 60, workedMin: 480 });
  });

  it('locked-period rows rejected: a period approved after validation turns them PERIOD_LOCKED, the rest commit', async () => {
    const no = '0904';
    const file = await workbook(A_HEADERS, [
      [no, '2026-12-28 08:00:00', 'IN', 'DEV-04'],
      [no, '2026-12-28 17:00:00', 'OUT', 'DEV-04'],
      [no, '2026-12-29 08:00:00', 'IN', 'DEV-04'],
      [no, '2026-12-29 17:00:00', 'OUT', 'DEV-04'],
    ]);
    const { batch } = await validated(file, 'A', {
      rangeStart: '2026-12-28',
      rangeEnd: '2026-12-29',
    });
    expect(batch.stats).toMatchObject({ valid: 4, invalid: 0 });
    await approvePeriod('2026-12-29', '2026-12-29');

    const done = await confirmAndCommit(batch);
    expect(done.status).toBe('COMPLETED');
    expect(done.stats).toMatchObject({
      valid: 2,
      invalid: 2,
      logsInserted: 2,
      logsAlreadyStored: 0,
    });
    const rows = await call(app, hr, 'GET', `${BASE}/${batch.id}/rows?status=INVALID`);
    expect(rows.body.data.map((r: { rowNo: number }) => r.rowNo)).toEqual([3, 4]);
    expect(
      rows.body.data.every((r: { issues: { code: string }[] }) =>
        r.issues.some((i) => i.code === 'PERIOD_LOCKED'),
      ),
    ).toBe(true);
    expect(await logCount('batch_id = :id', { id: batch.id })).toBe(2);
    await drainProcessing();
    const recs = (await allRecords()).filter(
      (r) => r.employeeNo === no && r.workDate >= '2026-12-28' && r.workDate <= '2026-12-29',
    );
    expect(recs.map((r) => [r.workDate, r.flags])).toEqual([['2026-12-28', ['PRESENT']]]);
  });

  it('confirm re-checks the duplicate-file rule: a batch of the same file confirmed after validation needs an override', async () => {
    const no = '0902';
    const file = await workbook(A_HEADERS, [
      [no, '2026-12-24 08:00:00', 'IN', 'DEV-02'],
      [no, '2026-12-24 17:00:00', 'OUT', 'DEV-02'],
    ]);
    const range = { rangeStart: '2026-12-24', rangeEnd: '2026-12-24' };
    const a = await validated(file, 'A', range);
    const b = await validated(file, 'A', range);
    // Neither was confirmed at upload, so neither was told about the other.
    expect([a.duplicateFile, b.duplicateFile]).toEqual([null, null]);
    expect((await confirm(a.batch)).status).toBe(202);
    const blocked = await confirm(b.batch);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatchObject({
      code: 'DUPLICATE_FILE',
      details: { batchId: a.batch.id, field: 'overrideReason' },
    });
    expect((await runCommit(a.batch.id)).stats).toMatchObject({ logsInserted: 2 });
    const second = await confirmAndCommit(b.batch, {
      overrideReason: 'Checked: same export twice',
    });
    // Validated before the first committed: its rows were VALID (row counts keep that meaning).
    expect(second.stats).toMatchObject({
      alreadyImported: 0,
      logsInserted: 0,
      logsAlreadyStored: 2,
    });
    await drainProcessing();
  });

  it('a commit job failing on its last attempt marks the batch FAILED, audited, and still processes the range', async () => {
    const no = '0903';
    const file = await workbook(A_HEADERS, [
      [no, '2026-12-24 08:00:00', 'IN', 'DEV-03'],
      [no, '2026-12-24 17:00:00', 'OUT', 'DEV-03'],
    ]);
    const { batch } = await validated(file, 'A', {
      rangeStart: '2026-12-24',
      rangeEnd: '2026-12-24',
    });
    expect((await confirm(batch)).status).toBe(202);
    const real = createDtrImportsService({ storage: env.storage });
    const failing = {
      ...real,
      commitBatch: async () => {
        throw new Error('storage unavailable');
      },
    };
    const { commitJobId } = await batchOf(batch.id);
    const [result] = await createDtrImportHandler({ service: failing })([
      job(commitJobId!, batch.id, 'commit', 2),
    ]);
    expect(result?.status).toBe('failed');
    const after = await batchOf(batch.id);
    expect(after.status).toBe('FAILED');
    expect(after.stats).toMatchObject({ logsInserted: 0 });
    const [failed] = await audits('dtr.failed', batch.id);
    expect(failed!.after).toMatchObject({ status: 'FAILED', step: 'commit' });
    expect(JSON.stringify(failed!.after)).not.toContain('storage unavailable');
    const jobs = await drainProcessing();
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.every((j) => j.from === '2026-12-23' && j.to === '2026-12-25')).toBe(true);
  });

  it("relink links an archived employee's logs up to the separation, not after (I5)", async () => {
    const no = '0989';
    await testSequelize.query(
      `INSERT INTO raw_attendance_logs (source, employee_no_raw, logged_at, log_type, device_id)
       VALUES ('IMPORT', :no, '2026-12-18T08:00:00+08:00', 'IN', 'DEV-96'),
              ('IMPORT', :no, '2026-12-22T08:00:00+08:00', 'IN', 'DEV-96')`,
      { replacements: { no } },
    );
    const id = await hireEmployee(fx, no, { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', id, daySchedule);
    // RESIGNED effective Sat 12-19 (last active Fri 12-18), then archived.
    await testSequelize.query(
      `UPDATE employee_status_history SET valid_to = '2026-12-18' WHERE employee_id = :id;
       INSERT INTO employee_status_history (employee_id, valid_from, status)
       VALUES (:id, '2026-12-19', 'RESIGNED');
       UPDATE employees SET archived_at = now() WHERE id = :id`,
      { replacements: { id } },
    );
    const listed = (await call(app, hr, 'GET', UNMATCHED)).body.data as {
      employeeNoRaw: string;
      employee: { id: string } | null;
    }[];
    expect(listed.find((g) => g.employeeNoRaw === no)?.employee?.id).toBe(id);
    const res = await call(app, hr, 'POST', `${UNMATCHED}/relink`, { employeeNoRaw: no });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ linked: 1, skippedNotEmployed: 1 });
    const [linked] = await q<{ d: string }>(
      `SELECT to_char(logged_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS d
       FROM raw_attendance_logs WHERE employee_id = :id`,
      { id },
    );
    expect(linked?.d).toBe('2026-12-18');
    await drainProcessing();
  });

  it('relink leaves logs on a locked date or before the hire unmatched and gives a relinked summary day its declared break', async () => {
    const no = '0997';
    // Stored while the number was unknown: one on a date approved afterwards, one before the hire.
    await testSequelize.query(
      `INSERT INTO raw_attendance_logs (source, employee_no_raw, logged_at, log_type, device_id)
       VALUES ('IMPORT', :no, '2026-12-26T08:00:00+08:00', 'IN', 'DEV-97'),
              ('IMPORT', :no, '2025-12-15T08:00:00+08:00', 'IN', 'DEV-97')`,
      { replacements: { no } },
    );
    await approvePeriod('2026-12-26', '2026-12-26');
    const day = '2026-12-31';
    const file = await workbook(B_HEADERS, [[no, day, '08:00', '17:00', 30]]);
    const { batch } = await validated(file, 'B', { rangeStart: day, rangeEnd: day });
    expect(batch.stats).toMatchObject({ invalid: 1, unknownEmployee: 1 });
    const done = await confirmAndCommit(batch);
    expect(done.stats).toMatchObject({ logsInserted: 2 });
    await drainProcessing();

    const id = await hireEmployee(fx, no, { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', id, daySchedule);
    const res = await call(app, hr, 'POST', `${UNMATCHED}/relink`, { employeeNoRaw: no });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ linked: 2, skippedLocked: 1, skippedNotEmployed: 1 });
    expect(await logCount('employee_no_raw = :no AND employee_id IS NULL', { no })).toBe(2);
    // Both stay listed as unmatched.
    const listed = (await call(app, hr, 'GET', UNMATCHED)).body.data as {
      employeeNoRaw: string;
      logCount: number;
    }[];
    expect(listed.find((g) => g.employeeNoRaw === no)?.logCount).toBe(2);
    const [relinked] = await audits('dtr.relinked', id);
    expect(relinked!.after).toMatchObject({ breaksDeclared: [{ workDate: day, minutes: 30 }] });
    const [declared] = await q<{ minutes: number }>(
      `SELECT minutes FROM attendance_declared_breaks WHERE employee_id = :id AND work_date = :day`,
      { id, day },
    );
    expect(declared?.minutes).toBe(30);
    await drainProcessing();
    const rec = (await allRecords()).find((r) => r.employeeNo === no && r.workDate === day);
    expect(rec).toMatchObject({ flags: ['PRESENT'], status: 'OK', breakMin: 30 });
  });

  it('re-importing after the unknown employee is created links the stored logs (Format B: break declared)', async () => {
    const no = '0996';
    const day = '2026-12-22';
    const range = { rangeStart: day, rangeEnd: day };
    const file = await workbook(B_HEADERS, [[no, day, '08:00', '17:00', 45]]);
    const first = await confirmAndCommit((await validated(file, 'B', range)).batch);
    expect(first.stats).toMatchObject({ unknownEmployee: 1, logsInserted: 2, logsLinked: 0 });
    await drainProcessing();

    const id = await hireEmployee(fx, no, { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', id, daySchedule);
    const again = await validated(file, 'B', range);
    expect(again.duplicateFile?.batchId).toBe(first.id);
    const done = await confirmAndCommit(again.batch, {
      overrideReason: 'Employee 0996 now exists',
    });
    expect(done.stats).toMatchObject({ logsInserted: 0, logsAlreadyStored: 2, logsLinked: 2 });
    expect(await logCount('employee_no_raw = :no AND employee_id = :id', { no, id })).toBe(2);
    const [declared] = await q<{ minutes: number }>(
      `SELECT minutes FROM attendance_declared_breaks WHERE employee_id = :id AND work_date = :day`,
      { id, day },
    );
    expect(declared?.minutes).toBe(45);
    const [relinked] = await audits('dtr.relinked', id);
    expect(relinked!.after).toMatchObject({
      batchId: again.batch.id,
      logCount: 2,
      breaksDeclared: [{ workDate: day, minutes: 45 }],
    });
    const links = await q<{ field: string }>(
      `SELECT field FROM attendance_adjustments WHERE ref_id = :batchId AND field = 'log_link'`,
      { batchId: again.batch.id },
    );
    expect(links).toHaveLength(2);

    const jobs = await drainProcessing();
    expect(jobs.flatMap((j) => j.employeeIds)).toContain(id);
    const rec = (await allRecords()).find((r) => r.employeeNo === no && r.workDate === day);
    expect(rec).toMatchObject({ flags: ['PRESENT'], status: 'OK', breakMin: 45, hasLogs: true });
    const listed = (await call(app, hr, 'GET', UNMATCHED)).body.data as { employeeNoRaw: string }[];
    expect(listed.map((g) => g.employeeNoRaw)).not.toContain(no);
  });

  it('re-importing after the unknown employee is created links ALREADY_IMPORTED Format A rows too', async () => {
    const no = '0995';
    const range = { rangeStart: '2026-12-22', rangeEnd: '2026-12-22' };
    const file = await workbook(A_HEADERS, [
      [no, '2026-12-22 08:00:00', 'IN', 'DEV-95'],
      [no, '2026-12-22 17:00:00', 'OUT', 'DEV-95'],
    ]);
    const first = await confirmAndCommit((await validated(file, 'A', range)).batch);
    expect(first.stats).toMatchObject({ unknownEmployee: 2, logsInserted: 2 });
    await drainProcessing();

    const id = await hireEmployee(fx, no, { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', id, daySchedule);
    const again = await validated(file, 'A', range);
    expect(again.batch.stats).toMatchObject({ warning: 2, alreadyImported: 2 });
    const done = await confirmAndCommit(again.batch, {
      overrideReason: 'Employee 0995 now exists',
    });
    expect(done.stats).toMatchObject({ alreadyImported: 2, logsInserted: 0, logsLinked: 2 });
    await drainProcessing();
    const rec = (await allRecords()).find(
      (r) => r.employeeNo === no && r.workDate === '2026-12-22',
    );
    expect(rec).toMatchObject({ flags: ['PRESENT'], status: 'OK', hasLogs: true });
  });

  it('format B crash after chunk 1 then retry: restores, supersedes, audits and breaks are each written once', async () => {
    const no = '0904';
    const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'];
    const range = { rangeStart: days[0]!, rangeEnd: days.at(-1)! };
    const v1 = await workbook(
      B_HEADERS,
      days.map((d) => [no, d, '08:00', '17:00', 60]),
    );
    const v2 = await workbook(
      B_HEADERS,
      days.map((d) => [no, d, '08:30', '17:30', 30]),
    );
    await confirmAndCommit((await validated(v1, 'B', range)).batch);
    const two = await confirmAndCommit((await validated(v2, 'B', range)).batch);
    expect(two.stats).toMatchObject({ logsSuperseded: 10 });
    await drainProcessing();

    const { batch: three } = await validated(v1, 'B', range);
    expect((await confirm(three, { overrideReason: 'Back to the first summary' })).status).toBe(
      202,
    );
    const service = createDtrImportsService({ storage: env.storage, commitChunkSize: 2 });
    let chunks = 0;
    await expect(
      service.commitBatch(three.id, async () => {
        chunks += 1;
        if (chunks === 1) throw new Error('worker crashed');
      }),
    ).rejects.toThrow('worker crashed');
    expect(await audits('dtr.log_restored', three.id)).toHaveLength(4);
    expect(await audits('dtr.log_superseded', three.id)).toHaveLength(4);

    await service.commitBatch(three.id);
    const done = await batchOf(three.id);
    expect(done.status).toBe('COMPLETED');
    expect(done.stats).toMatchObject({
      total: 5,
      warning: 5,
      logsInserted: 0,
      logsAlreadyStored: 10,
      logsRestored: 10,
      logsSuperseded: 10,
      logsLinked: 0,
    });
    expect(await audits('dtr.log_restored', three.id)).toHaveLength(10);
    expect(await audits('dtr.log_superseded', three.id)).toHaveLength(10);
    const [adj] = await q<{ n: number }>(
      'SELECT count(*)::int AS n FROM attendance_adjustments WHERE ref_id = :id',
      { id: three.id },
    );
    expect(adj!.n).toBe(20);
    const [live] = await q<{ n: number; v1: number }>(
      `SELECT count(*)::int AS n,
         count(*) FILTER (WHERE to_char(l.logged_at AT TIME ZONE 'Asia/Manila', 'HH24:MI')
           IN ('08:00', '17:00'))::int AS v1
       FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
       WHERE l.employee_no_raw = :no AND v.log_id IS NULL AND (l.raw->>'workDate') IN (:days)`,
      { no, days },
    );
    expect(live).toEqual({ n: 10, v1: 10 });
    const breaks = await q<{ minutes: number }>(
      `SELECT minutes FROM attendance_declared_breaks WHERE employee_id = :id AND work_date IN (:days)`,
      { id: employees[no], days },
    );
    expect(breaks.map((b) => b.minutes)).toEqual([60, 60, 60, 60, 60]);
    await drainProcessing();
  });
});
