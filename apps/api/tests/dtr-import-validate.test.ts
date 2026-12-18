import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Express } from 'express';
import type { JobWithMetadata } from 'pg-boss';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { getBoss } from '../src/jobs/boss.ts';
import { createDtrImportHandler, type DtrImportData } from '../src/jobs/handlers/dtr-import.ts';
import { QUEUES } from '../src/jobs/queues.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import {
  DTR_A_HEADER_ROW,
  DTR_A_ROWS,
  DTR_A_SHEET,
  DTR_A_STATS,
  DTR_B_HEADER_ROW,
  DTR_B_ROWS,
  DTR_B_SHEET,
  DTR_B_STATS,
  DTR_FIXTURE_EMPLOYEES,
  DTR_FIXTURE_RANGE,
  DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO,
} from './fixtures/dtr-contract.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { approvePeriod, assignSchedule, createSchedule, hireEmployee } from './setup/attendance.ts';
import { resetAttendanceConfig, resetDb, testSequelize } from './setup/db.ts';
import { startDocumentEnv, type DocumentEnv } from './setup/documents.ts';
import { clearEmployees, createOrgFixture } from './setup/employees.ts';

const FILE_A = readFileSync(resolve(import.meta.dirname, 'fixtures/dtr-format-a.xlsx'));
const FILE_B = readFileSync(resolve(import.meta.dirname, 'fixtures/dtr-format-b.xlsx'));
const BASE = '/api/v1/attendance-imports';
const CSRF = 'test-csrf-token';
const RANGE: { rangeStart: string; rangeEnd: string } = {
  rangeStart: DTR_FIXTURE_RANGE.start,
  rangeEnd: DTR_FIXTURE_RANGE.end,
};

let env: DocumentEnv;
let app: Express;
let hr: Actor;
/** Employee ids by employee number. */
const employees: Record<string, string> = {};
let fx: Awaited<ReturnType<typeof createOrgFixture>>;
let daySchedule: string;
let nightSchedule: string;

interface RowJson {
  rowNo: number;
  employeeNo: string | null;
  employeeId: string | null;
  status: string;
  issues: { code: string; field?: string; severity: string; message: string }[];
  payload: {
    logs: { at: string; type: string | null; deviceId: string | null }[];
    workDate: string | null;
    breakMinutes: number | null;
    supersedes?: string[];
    restores?: string[];
  };
}

interface UploadBody {
  batch: {
    id: string;
    status: string;
    version: number;
    format: string;
    mapping: Record<string, number>;
    stats: unknown;
    hasErrorReport: boolean;
  };
  detection: { sheetName: string; headerRow: number; headers: string[]; mapping: object };
  sampleRows: string[][];
  profileApplied: boolean;
  duplicateFile: { batchId: string; code: string } | null;
}

function upload(file: Buffer, fields: Record<string, string>, filename = 'dtr.xlsx') {
  let req = request(app).post(BASE).set('X-CSRF-Token', CSRF).set('Cookie', hr.cookie);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req.attach('file', file, { filename });
}

async function uploadOk(file: Buffer, format: 'A' | 'B', range = RANGE): Promise<UploadBody> {
  const res = await upload(file, { format, ...range });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as UploadBody;
}

/** Runs the validate job once, in-process, as the worker would. */
async function runJob(jobId: string, batchId: string, retryCount = 0) {
  const job = {
    id: jobId,
    name: QUEUES.dtrImport,
    data: { batchId, step: 'validate' },
    retryCount,
    retryLimit: 2,
  } as unknown as JobWithMetadata<DtrImportData>;
  return createDtrImportHandler({ storage: env.storage })([job]);
}

async function batchOf(id: string) {
  const res = await call(app, hr, 'GET', `${BASE}/${id}`);
  expect(res.status).toBe(200);
  return res.body.batch as UploadBody['batch'];
}

async function mapAndValidate(
  batchId: string,
  sheetName: string,
  headerRow: number,
  dateFormat: 'ISO' | 'MDY' | 'DMY' = 'ISO',
) {
  const current = await batchOf(batchId);
  const mapped = await call(app, hr, 'PUT', `${BASE}/${batchId}/mapping`, {
    sheetName,
    headerRow,
    mapping: current.mapping,
    dateFormat,
    version: current.version,
  });
  expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
  const started = await call(app, hr, 'POST', `${BASE}/${batchId}/validate`, {});
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const [result] = await runJob(started.body.jobId, batchId);
  expect(result, JSON.stringify(result)).not.toHaveProperty('error');
  return started.body.jobId as string;
}

async function allRows(batchId: string): Promise<Map<number, RowJson>> {
  const res = await call(app, hr, 'GET', `${BASE}/${batchId}/rows?pageSize=500`);
  expect(res.status).toBe(200);
  return new Map((res.body.data as RowJson[]).map((r) => [r.rowNo, r]));
}

const codes = (r: RowJson | undefined) => r?.issues.map((i) => i.code) ?? [];

async function count(sql: string): Promise<number> {
  const [rows] = await testSequelize.query(sql);
  return (rows as { n: number }[])[0]!.n;
}

beforeAll(async () => {
  await resetDb();
  await resetAttendanceConfig();
  rbacService.clearCache();
  env = await startDocumentEnv();
  await getBoss().deleteAllJobs(QUEUES.dtrImport);
  app = createApp({ storage: env.storage });
  hr = await actorWith(['SUPER_ADMIN']);
  fx = await createOrgFixture();
  // The contract's schedules: Mon-Fri 08:00-17:00 (break 12:00) and 22:00-07:00 (break 02:00).
  const day = await createSchedule(app, hr);
  const night = await createSchedule(app, hr, '22:00', '07:00', '02:00');
  daySchedule = day;
  nightSchedule = night;
  for (const e of DTR_FIXTURE_EMPLOYEES) {
    const id = await hireEmployee(fx, e.employeeNo, { from: '2026-01-01' });
    employees[e.employeeNo] = id;
    await assignSchedule('EMPLOYEE', id, e.schedule === 'DTR-NIGHT' ? night : day);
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
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  await getBoss().deleteAllJobs(QUEUES.dtrImport);
  await testSequelize.query(
    'TRUNCATE attendance_log_voids, raw_attendance_logs, attendance_declared_breaks',
  );
  await testSequelize.query('DELETE FROM attendance_import_batches');
  await testSequelize.query('DELETE FROM import_mapping_profiles');
  await testSequelize.query('TRUNCATE payroll_periods CASCADE');
  await clearEmployees();
  await env.stop();
  await testSequelize.close();
});

describe('DTR import: upload and mapping', () => {
  it('rejects a bad range, a missing format, a missing file and a file of the other format', async () => {
    const long = await upload(FILE_A, {
      format: 'A',
      rangeStart: '2026-12-01',
      rangeEnd: '2027-01-01',
    });
    expect(long.status).toBe(400);
    const noFormat = await upload(FILE_A, RANGE);
    expect(noFormat.status).toBe(400);
    const reversed = await upload(FILE_A, {
      format: 'A',
      rangeStart: '2026-12-15',
      rangeEnd: '2026-12-01',
    });
    expect(reversed.status).toBe(400);
    const noFile = await request(app)
      .post(BASE)
      .set('X-CSRF-Token', CSRF)
      .set('Cookie', hr.cookie)
      .field('format', 'A')
      .field('rangeStart', RANGE.rangeStart)
      .field('rangeEnd', RANGE.rangeEnd);
    expect(noFile.status).toBe(400);
    // A daily summary has no Format A header (only Employee Number matches).
    const wrong = await upload(FILE_B, { format: 'A', ...RANGE });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('FILE_REJECTED');
    expect(await count('SELECT count(*)::int AS n FROM attendance_import_batches')).toBe(0);
  });

  it('serves both templates; an unknown format is 400', async () => {
    const res = await request(app)
      .get(`${BASE}/template?format=B`)
      .set('Cookie', hr.cookie)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('careview-dtr-daily-template.xlsx');
    expect((await call(app, hr, 'GET', `${BASE}/template?format=C`)).status).toBe(400);
  });

  it('upload detects the Format A header past the title rows (PARSED), audited by sha256', async () => {
    const body = await uploadOk(FILE_A, 'A');
    expect(body.batch).toMatchObject({ status: 'PARSED', format: 'A', stats: null });
    expect(body.detection).toMatchObject({
      sheetName: DTR_A_SHEET,
      headerRow: DTR_A_HEADER_ROW,
      mapping: { employeeNo: 0, timestamp: 1, logType: 2, deviceId: 3 },
    });
    expect(body.profileApplied).toBe(false);
    expect(body.duplicateFile).toBeNull();
    expect(body.sampleRows).toHaveLength(3);
    const [rows] = await testSequelize.query(
      "SELECT after FROM audit.audit_logs WHERE action = 'dtr.uploaded'",
    );
    const after = (rows as { after: Record<string, unknown> }[])[0]!.after;
    expect(after).toMatchObject({ format: 'A', rangeStart: '2026-12-01', rangeEnd: '2026-12-15' });
    expect(after.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(after)).not.toMatch(/0901|DEV-01/);

    expect((await call(app, hr, 'POST', `${BASE}/${body.batch.id}/validate`, {})).status).toBe(409);
  });

  it('PUT mapping: stale version 409; a field of the other format or a missing required one 400', async () => {
    const { batch } = await uploadOk(FILE_A, 'A');
    const input = { sheetName: DTR_A_SHEET, headerRow: DTR_A_HEADER_ROW, dateFormat: 'ISO' };
    const stale = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
      ...input,
      mapping: batch.mapping,
      version: 9,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const foreign = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
      ...input,
      mapping: { ...batch.mapping, timeIn: 5 },
      version: 1,
    });
    expect(foreign.status).toBe(400);
    const missing = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
      ...input,
      mapping: { employeeNo: 0, logType: 2 },
      version: 1,
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error.details).toMatchObject({ field: 'timestamp' });
    const cancelled = await call(app, hr, 'POST', `${BASE}/${batch.id}/cancel`, { reason: 'Test' });
    expect(cancelled.body.batch.status).toBe('CANCELLED');
    const again = await call(app, hr, 'POST', `${BASE}/${batch.id}/cancel`, {});
    expect(again.status).toBe(409);
  });
});

describe('DTR import: Format A validation and preview', () => {
  let batchId: string;
  let rows: Map<number, RowJson>;

  it('validates the Format A fixture to the contract stats exactly', async () => {
    batchId = (await uploadOk(FILE_A, 'A')).batch.id;
    await mapAndValidate(batchId, DTR_A_SHEET, DTR_A_HEADER_ROW);
    const batch = await batchOf(batchId);
    expect(batch.status).toBe('VALIDATED');
    expect(batch.stats).toEqual(DTR_A_STATS);
    expect(batch.hasErrorReport).toBe(true);
    rows = await allRows(batchId);
    expect(rows.size).toBe(DTR_A_STATS.total);
  });

  it('marks each contract row with its status and code (row numbers 1-based after the header)', () => {
    const expectRow = (rowNo: number, status: string, code: string) => {
      expect(rows.get(rowNo)?.status, `row ${rowNo}`).toBe(status);
      expect(codes(rows.get(rowNo)), `row ${rowNo}`).toContain(code);
    };
    for (const n of DTR_A_ROWS.unknownEmployee) {
      expectRow(n, 'INVALID', 'UNKNOWN_EMPLOYEE');
      expect(rows.get(n)).toMatchObject({
        employeeNo: DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO,
        employeeId: null,
      });
    }
    for (const n of DTR_A_ROWS.separated) {
      expectRow(n, 'INVALID', 'EMPLOYEE_SEPARATED');
      expect(rows.get(n)!.employeeNo).toBe('0906');
    }
    for (const n of DTR_A_ROWS.outOfRange) expectRow(n, 'INVALID', 'OUT_OF_RANGE');
    for (const n of DTR_A_ROWS.ambiguousDate) expectRow(n, 'INVALID', 'AMBIGUOUS_DATE');
    for (const n of DTR_A_ROWS.duplicate) expectRow(n, 'DUPLICATE', 'DUPLICATE_IN_FILE');
    for (const n of DTR_A_ROWS.duplicateOf) expect(rows.get(n)!.status).toBe('VALID');
    for (const n of DTR_A_ROWS.missingType) {
      expect(rows.get(n)).toMatchObject({ status: 'WARNING', issues: [{ code: 'MISSING_TYPE' }] });
      expect(rows.get(n)!.payload.logs[0]!.type).toBeNull();
    }
    // 0906 before the separation is an ordinary valid row.
    const before0906 = [...rows.values()].filter(
      (r) => r.employeeNo === '0906' && r.payload.logs[0]!.at < '2026-12-10',
    );
    expect(before0906.length).toBeGreaterThan(0);
    for (const r of before0906) expect(r.status).toBe('VALID');
    // Excel date-time cells are Manila wall time, matched to the employee.
    const first0901 = [...rows.values()].find((r) => r.employeeNo === '0901')!;
    expect(first0901.employeeId).toBe(employees['0901']);
    expect(first0901.payload.logs[0]!.at).toMatch(/^2026-12-01T07:5\d:\d\d$/);
  });

  it('downloads the error report (INVALID and DUPLICATE rows), audited', async () => {
    const res = await request(app)
      .get(`${BASE}/${batchId}/error-report`)
      .set('Cookie', hr.cookie)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Errors')!;
    expect(ws.rowCount - 1).toBe(DTR_A_STATS.invalid + DTR_A_STATS.duplicate);
    const [audit] = await testSequelize.query(
      "SELECT resource_id FROM audit.audit_logs WHERE action = 'dtr.error_report.downloaded'",
    );
    expect(audit).toEqual([{ resource_id: batchId }]);
  });

  it('preview strip for one employee matches expected flags, and writes nothing', async () => {
    const res = await call(app, hr, 'GET', `${BASE}/${batchId}/preview`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    type Day = { date: string; status: string; flags: string[] };
    type Emp = { employeeNo: string; days: Day[] };
    const strip = (no: string) =>
      (res.body.employees as Emp[]).find((e) => e.employeeNo === no)!.days;
    const byDate = (no: string) => new Map(strip(no).map((d) => [d.date, d]));

    // 0901: the golden days, then plain two-punch weekdays; weekends are rest days.
    const e0901 = byDate('0901');
    expect(strip('0901')).toHaveLength(15);
    const expected: Record<string, string> = {
      '2026-12-01': 'complete',
      '2026-12-02': 'complete',
      '2026-12-03': 'complete',
      '2026-12-04': 'incomplete',
      '2026-12-05': 'rest',
      '2026-12-06': 'rest',
      '2026-12-07': 'complete',
      '2026-12-12': 'rest',
      '2026-12-13': 'rest',
      '2026-12-15': 'complete',
    };
    for (const [date, status] of Object.entries(expected)) {
      expect(e0901.get(date)?.status, date).toBe(status);
    }
    expect(e0901.get('2026-12-03')!.flags).toEqual(
      expect.arrayContaining(['PRESENT', 'LATE', 'UNDERTIME']),
    );
    expect(e0901.get('2026-12-04')!.flags).toContain('INCOMPLETE');
    // 0905 nights: the 12-15 OUT is on 12-16, inside the window, and lands on 12-15.
    expect(byDate('0905').get('2026-12-15')!.status).toBe('complete');
    // 0906 is listed only while active (separated 2026-12-10).
    expect(
      strip('0906')
        .map((d) => d.date)
        .at(-1),
    ).toBe('2026-12-09');
    // The unknown employee is not in the preview.
    expect((res.body.employees as Emp[]).map((e) => e.employeeNo)).toEqual([
      '0901',
      '0902',
      '0903',
      '0904',
      '0905',
      '0906',
    ]);
    const ambiguous = (res.body.ambiguousDays as { employeeNo: string; workDate: string }[]).map(
      (d) => `${d.employeeNo} ${d.workDate}`,
    );
    expect(ambiguous).toContain('0901 2026-12-04');
    expect(ambiguous).toContain('0902 2026-12-01');

    expect(await count('SELECT count(*)::int AS n FROM daily_attendance_records')).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM raw_attendance_logs')).toBe(0);
  });

  it('a slash date needs a chosen format: DMY reads row 43 as 3 December', async () => {
    await mapAndValidate(batchId, DTR_A_SHEET, DTR_A_HEADER_ROW, 'DMY');
    const batch = await batchOf(batchId);
    expect(batch.stats).toEqual({
      ...DTR_A_STATS,
      valid: DTR_A_STATS.valid + 1,
      invalid: DTR_A_STATS.invalid - 1,
    });
    const row = (await allRows(batchId)).get(DTR_A_ROWS.ambiguousDate[0]!)!;
    expect(row).toMatchObject({ status: 'VALID', employeeNo: '0904' });
    expect(row.payload.logs[0]!.at).toBe('2026-12-03T08:00:00');
  });

  it('a retried validate job replaces the staged rows (idempotent)', async () => {
    const jobId = await mapAndValidate(batchId, DTR_A_SHEET, DTR_A_HEADER_ROW);
    await testSequelize.query(
      "UPDATE attendance_import_batches SET status = 'VALIDATING' WHERE id = :batchId",
      { replacements: { batchId } },
    );
    await runJob(jobId, batchId, 1);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM attendance_import_rows WHERE batch_id = '${batchId}'`,
      ),
    ).toBe(DTR_A_STATS.total);
    expect((await batchOf(batchId)).stats).toEqual(DTR_A_STATS);
  });

  it('rows on a locked date are INVALID PERIOD_LOCKED; the next-morning OUT outside it is not', async () => {
    const periodId = await approvePeriod('2026-12-14', '2026-12-15');
    try {
      const { batch } = await uploadOk(FILE_A, 'A');
      await mapAndValidate(batch.id, DTR_A_SHEET, DTR_A_HEADER_ROW);
      const staged = [...(await allRows(batch.id)).values()];
      const lockedRows = staged.filter((r) =>
        ['2026-12-14', '2026-12-15'].includes(r.payload.logs[0]?.at.slice(0, 10) ?? ''),
      );
      expect(lockedRows.length).toBeGreaterThan(0);
      for (const r of lockedRows) {
        expect(r.status, `row ${r.rowNo}`).toBe('INVALID');
        expect(codes(r)).toContain('PERIOD_LOCKED');
      }
      const nextMorning = staged.filter((r) => r.payload.logs[0]?.at.startsWith('2026-12-16'));
      expect(nextMorning.map((r) => [r.employeeNo, r.status])).toEqual([['0905', 'VALID']]);
      const stats = (await batchOf(batch.id)).stats as typeof DTR_A_STATS;
      expect(stats.invalid).toBe(DTR_A_STATS.invalid + lockedRows.length);
    } finally {
      await testSequelize.query('DELETE FROM payroll_periods WHERE id = :periodId', {
        replacements: { periodId },
      });
    }
  });

  it('the same file again over an overlapping range names the earlier confirmed batch', async () => {
    // Task 9 confirms and commits; here the earlier batch is marked COMPLETED directly.
    await testSequelize.query(
      "UPDATE attendance_import_batches SET status = 'COMPLETED' WHERE id = :batchId",
      { replacements: { batchId } },
    );
    const again = await uploadOk(FILE_A, 'A', { rangeStart: '2026-12-10', rangeEnd: '2026-12-20' });
    expect(again.duplicateFile).toEqual({ batchId, code: 'DUPLICATE_FILE' });
    const got = await call(app, hr, 'GET', `${BASE}/${again.batch.id}`);
    expect(got.body.duplicateFile).toEqual({ batchId, code: 'DUPLICATE_FILE' });
    const later = await uploadOk(FILE_A, 'A', { rangeStart: '2026-12-16', rangeEnd: '2026-12-31' });
    expect(later.duplicateFile).toBeNull();
    // Another file (Format B) for the same days is not a duplicate file.
    expect((await uploadOk(FILE_B, 'B')).duplicateFile).toBeNull();
  });
});

describe('DTR import: Format B validation', () => {
  let batchId: string;
  let rows: Map<number, RowJson>;

  it('validates the Format B fixture to the contract stats exactly', async () => {
    const body = await uploadOk(FILE_B, 'B');
    batchId = body.batch.id;
    expect(body.detection).toMatchObject({ sheetName: DTR_B_SHEET, headerRow: DTR_B_HEADER_ROW });
    await mapAndValidate(batchId, DTR_B_SHEET, DTR_B_HEADER_ROW);
    const batch = await batchOf(batchId);
    expect(batch.stats).toEqual(DTR_B_STATS);
    rows = await allRows(batchId);
    for (const n of DTR_B_ROWS.unknownEmployee) {
      expect(rows.get(n)).toMatchObject({ status: 'INVALID', employeeNo: '0999' });
      expect(codes(rows.get(n))).toContain('UNKNOWN_EMPLOYEE');
    }
    for (const n of DTR_B_ROWS.outOfRange) expect(codes(rows.get(n))).toContain('OUT_OF_RANGE');
    for (const n of DTR_B_ROWS.invalidTime) {
      expect(rows.get(n)!.status).toBe('INVALID');
      expect(codes(rows.get(n))).toEqual(['INVALID_TIME']);
    }
    for (const n of DTR_B_ROWS.duplicate) {
      expect(rows.get(n)!.status).toBe('DUPLICATE');
      expect(codes(rows.get(n))).toEqual(['DUPLICATE_IN_FILE']);
    }
    for (const n of DTR_B_ROWS.duplicateOf) expect(rows.get(n)!.status).toBe('VALID');
    for (const n of DTR_B_ROWS.amPm) {
      expect(rows.get(n)!.status).toBe('VALID');
      expect(rows.get(n)!.payload.logs.map((l) => l.at.slice(11))).toEqual([
        '07:58:00',
        '17:05:00',
      ]);
    }
  });

  it('format B time out before in only valid on overnight shift', () => {
    for (const n of DTR_B_ROWS.timeOutBeforeIn) {
      expect(rows.get(n)).toMatchObject({ status: 'INVALID', employeeNo: '0903' });
      expect(codes(rows.get(n))).toEqual(['TIME_OUT_BEFORE_IN']);
      expect(rows.get(n)!.payload.logs).toEqual([]);
    }
    for (const n of DTR_B_ROWS.overnightValid) {
      const r = rows.get(n)!;
      expect(r).toMatchObject({ status: 'VALID', employeeNo: '0905' });
      const [inLog, outLog] = r.payload.logs;
      expect(inLog).toMatchObject({ type: 'IN', deviceId: 'SUMMARY' });
      expect(inLog!.at.slice(0, 10)).toBe(r.payload.workDate);
      expect(outLog!.type).toBe('OUT');
      // The OUT is the next calendar day.
      expect(outLog!.at.slice(0, 10) > r.payload.workDate!).toBe(true);
      expect(r.payload.breakMinutes).toBe(60);
    }
  });

  it('previews summary days: a worked rest day and the overnight rows are complete', async () => {
    const res = await call(app, hr, 'GET', `${BASE}/${batchId}/preview`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    type Emp = { employeeNo: string; days: { date: string; status: string; flags: string[] }[] };
    const day = (no: string, date: string) =>
      (res.body.employees as Emp[])
        .find((e) => e.employeeNo === no)!
        .days.find((d) => d.date === date)!;
    expect(day('0901', '2026-12-05')).toMatchObject({ status: 'complete' });
    expect(day('0901', '2026-12-05').flags).toEqual(
      expect.arrayContaining(['REST_DAY', 'REST_DAY_WORKED']),
    );
    expect(day('0901', '2026-12-06').status).toBe('rest');
    expect(day('0905', '2026-12-01').status).toBe('complete');
    expect(day('0905', '2026-12-15').status).toBe('complete');
    // 0903's 12-03 row was rejected: no logs on a workday.
    expect(day('0903', '2026-12-03').status).toBe('missing');
  });

  it('a day stored before is ALREADY_IMPORTED when equal and SUMMARY_CHANGED when not', async () => {
    const [first] = await testSequelize.query(
      `SELECT payload FROM attendance_import_rows
       WHERE batch_id = :batchId AND employee_no = '0901' AND payload->>'workDate' = '2026-12-01'`,
      { replacements: { batchId } },
    );
    const same = (first as { payload: RowJson['payload'] }[])[0]!.payload;
    const store = async (no: string, workDate: string, at: string, type: 'IN' | 'OUT') => {
      const [r] = await testSequelize.query(
        `INSERT INTO raw_attendance_logs (source, employee_id, employee_no_raw, logged_at,
           log_type, device_id, raw)
         VALUES ('IMPORT', :id, :no, CAST(:at AS timestamptz), :type, 'SUMMARY',
           CAST(:raw AS jsonb)) RETURNING id`,
        {
          replacements: {
            id: employees[no],
            no,
            at: `${at}+08:00`,
            type,
            raw: JSON.stringify({ workDate }),
          },
        },
      );
      return (r as { id: string }[])[0]!.id;
    };
    try {
      for (const l of same.logs) await store('0901', '2026-12-01', l.at, l.type as 'IN' | 'OUT');
      await testSequelize.query(
        `INSERT INTO attendance_declared_breaks (employee_id, work_date, minutes)
         VALUES (:id, '2026-12-01', 60)`,
        { replacements: { id: employees['0901'] } },
      );
      const oldOut = await store('0902', '2026-12-02', '2026-12-02T16:00:00', 'OUT');

      const { batch } = await uploadOk(FILE_B, 'B');
      await mapAndValidate(batch.id, DTR_B_SHEET, DTR_B_HEADER_ROW);
      expect((await batchOf(batch.id)).stats).toEqual({
        ...DTR_B_STATS,
        valid: DTR_B_STATS.valid - 2,
        warning: 2,
        alreadyImported: 1,
      });
      const staged = [...(await allRows(batch.id)).values()];
      const day = (no: string, d: string) =>
        staged.find(
          (r) => r.employeeNo === no && r.payload.workDate === d && r.status !== 'DUPLICATE',
        )!;
      expect(day('0901', '2026-12-01')).toMatchObject({
        status: 'WARNING',
        issues: [{ code: 'ALREADY_IMPORTED', severity: 'WARNING' }],
      });
      expect(day('0902', '2026-12-02')).toMatchObject({
        status: 'WARNING',
        issues: [{ code: 'SUMMARY_CHANGED' }],
        payload: { supersedes: [oldOut] },
      });
    } finally {
      await testSequelize.query(
        'TRUNCATE attendance_log_voids, raw_attendance_logs, attendance_declared_breaks',
      );
    }
  });
});

describe('DTR import: mapping profiles', () => {
  it('saves a DTR profile, applies it to the same headers, and keeps it out of the employee wizard', async () => {
    const { batch } = await uploadOk(FILE_A, 'A');
    await mapAndValidate(batch.id, DTR_A_SHEET, DTR_A_HEADER_ROW, 'MDY');
    const created = await call(app, hr, 'POST', `${BASE}/mapping-profiles`, {
      name: 'Fixture biometric export',
      batchId: batch.id,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.profile).toMatchObject({ format: 'A', dateFormat: 'MDY' });
    const id = created.body.profile.id as string;

    const again = await uploadOk(FILE_A, 'A');
    expect(again.profileApplied).toBe(true);
    expect(again.batch).toMatchObject({ status: 'MAPPED', mapping: created.body.profile.mapping });
    // The same headers uploaded as the other format never pick up a Format A profile.
    const listA = await call(app, hr, 'GET', `${BASE}/mapping-profiles?format=A`);
    expect(listA.body.data.map((p: { id: string }) => p.id)).toEqual([id]);
    const listB = await call(app, hr, 'GET', `${BASE}/mapping-profiles?format=B`);
    expect(listB.body.data).toEqual([]);

    const employeeList = await call(app, hr, 'GET', '/api/v1/import-mapping-profiles');
    expect(employeeList.body.data).toEqual([]);
    const viaEmployee = await call(app, hr, 'PATCH', `/api/v1/import-mapping-profiles/${id}`, {
      name: 'Hijack',
      version: 1,
    });
    expect(viaEmployee.status).toBe(404);
    expect((await call(app, hr, 'DELETE', `/api/v1/import-mapping-profiles/${id}`)).status).toBe(
      404,
    );

    const dup = await call(app, hr, 'POST', `${BASE}/mapping-profiles`, {
      name: 'Fixture biometric export',
      batchId: batch.id,
    });
    expect(dup.status).toBe(409);
    expect((await call(app, hr, 'DELETE', `${BASE}/mapping-profiles/${id}`)).status).toBe(204);
    expect((await call(app, hr, 'DELETE', `${BASE}/mapping-profiles/${id}`)).status).toBe(404);
    const [audit] = await testSequelize.query(
      `SELECT action FROM audit.audit_logs WHERE resource_id = :id ORDER BY id`,
      { replacements: { id } },
    );
    expect(audit).toEqual([
      { action: 'mapping_profile.created' },
      { action: 'mapping_profile.deleted' },
    ]);
  });

  it('a preview needs a VALIDATED batch', async () => {
    const { batch } = await uploadOk(FILE_B, 'B');
    const res = await call(app, hr, 'GET', `${BASE}/${batch.id}/preview`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATE');
  });
});

/** A one-sheet workbook ("Logs", header on row 1) of synthetic rows. */
async function workbook(headers: string[], rows: (string | number)[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Logs');
  ws.addRow(headers);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const A_HEADERS = ['Employee Number', 'Timestamp', 'Log Type'];
const B_HEADERS = ['Employee Number', 'Date', 'Time In', 'Time Out', 'Break Minutes'];

async function validateSmall(format: 'A' | 'B', rows: (string | number)[][]) {
  const file = await workbook(format === 'A' ? A_HEADERS : B_HEADERS, rows);
  const { batch } = await uploadOk(file, format);
  await mapAndValidate(batch.id, 'Logs', 1);
  const staged = [...(await allRows(batch.id)).values()].sort((a, b) => a.rowNo - b.rowNo);
  return {
    batchId: batch.id,
    staged,
    stats: (await batchOf(batch.id)).stats as typeof DTR_A_STATS,
  };
}

/** Ends ACTIVE the day before `from` and starts `status` on it. */
async function separate(id: string, from: string, status = 'RESIGNED') {
  await testSequelize.query(
    `UPDATE employee_status_history SET valid_to = CAST(:from AS date) - 1 WHERE employee_id = :id`,
    { replacements: { id, from } },
  );
  await testSequelize.query(
    `INSERT INTO employee_status_history (employee_id, valid_from, status) VALUES (:id, :from, :status)`,
    { replacements: { id, from, status } },
  );
}

/** A stored SUMMARY log of a Format B day (Manila wall time); returns its id. */
async function storeSummary(no: string, workDate: string, at: string, type: 'IN' | 'OUT') {
  const [r] = await testSequelize.query(
    `INSERT INTO raw_attendance_logs (source, employee_id, employee_no_raw, logged_at, log_type,
       device_id, raw)
     VALUES ('IMPORT', :id, :no, CAST(:at AS timestamptz), :type, 'SUMMARY', CAST(:raw AS jsonb))
     RETURNING id`,
    {
      replacements: {
        id: employees[no],
        no,
        at: `${at}+08:00`,
        type,
        raw: JSON.stringify({ workDate }),
      },
    },
  );
  return (r as { id: string }[])[0]!.id;
}

async function voidLog(logId: string, reason: string) {
  await testSequelize.query(
    `INSERT INTO attendance_log_voids (log_id, reason, voided_by) VALUES (:logId, :reason, :by)`,
    { replacements: { logId, reason, by: hr.id } },
  );
}

describe('DTR import: separation, archived employees, re-imports (fix round 1)', () => {
  beforeAll(async () => {
    // 0911: night shift, last active Mon 2026-12-07. 0913: night shift, last active Sun 12-06 (a
    // rest day). 0912: day shift, RESIGNED effective Sat 12-05 and archived. All synthetic.
    const n911 = await hireEmployee(fx, '0911', { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', n911, nightSchedule);
    await separate(n911, '2026-12-08');
    const n913 = await hireEmployee(fx, '0913', { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', n913, nightSchedule);
    await separate(n913, '2026-12-07');
    const n912 = await hireEmployee(fx, '0912', { from: '2026-01-01' });
    await assignSchedule('EMPLOYEE', n912, daySchedule);
    await separate(n912, '2026-12-05');
    await testSequelize.query('UPDATE employees SET archived_at = now() WHERE id = :id', {
      replacements: { id: n912 },
    });
    Object.assign(employees, { '0911': n911, '0912': n912, '0913': n913 });
  });

  afterEach(async () => {
    await testSequelize.query(
      'TRUNCATE attendance_log_voids, raw_attendance_logs, attendance_declared_breaks',
    );
  });

  it('Format A: the morning after the last day is kept only after an overnight workday', async () => {
    const { staged } = await validateSmall('A', [
      ['0911', '2026-12-07 21:58:00', 'IN'],
      // Last active day 12-07 is a night workday crossing midnight: its OUT is kept.
      ['0911', '2026-12-08 07:02:00', 'OUT'],
      // Day shift, last active Wed 12-09: nothing on 12-10 is kept.
      ['0906', '2026-12-10 07:55:00', 'IN'],
      // Night shift, but the last active day (Sun 12-06) is a rest day.
      ['0913', '2026-12-07 07:00:00', 'OUT'],
      // Two days after the last active day: never.
      ['0911', '2026-12-09 07:00:00', 'OUT'],
    ]);
    expect(staged.map((r) => [r.employeeNo, r.status, codes(r)])).toEqual([
      ['0911', 'VALID', []],
      ['0911', 'VALID', []],
      ['0906', 'INVALID', ['EMPLOYEE_SEPARATED']],
      ['0913', 'INVALID', ['EMPLOYEE_SEPARATED']],
      ['0911', 'INVALID', ['EMPLOYEE_SEPARATED']],
    ]);
  });

  it('Format B: a separated work date is EMPLOYEE_SEPARATED; an archived employee is judged per date (I5)', async () => {
    const { staged, stats } = await validateSmall('B', [
      ['0906', '2026-12-09', '08:00', '17:00', 60],
      ['0906', '2026-12-10', '08:00', '17:00', 60],
      ['0912', '2026-12-04', '08:00', '17:00', 60],
      ['0912', '2026-12-07', '08:00', '17:00', 60],
    ]);
    expect(staged.map((r) => [r.employeeNo, r.status, codes(r)])).toEqual([
      ['0906', 'VALID', []],
      ['0906', 'INVALID', ['EMPLOYEE_SEPARATED']],
      // Archived, last active Fri 12-04: the final days import, anything after is refused.
      ['0912', 'VALID', []],
      ['0912', 'INVALID', ['EMPLOYEE_SEPARATED']],
    ]);
    expect(staged[2]!.employeeId).toBe(employees['0912']);
    // Archived is not unknown: it exists, so it is not counted as an unknown employee.
    expect(stats.unknownEmployee).toBe(0);
  });

  it('Format A: an archived employee keeps logs up to the last active day, not after (I5)', async () => {
    const { staged } = await validateSmall('A', [
      ['0912', '2026-12-04 08:00:00', 'IN'],
      ['0912', '2026-12-04 17:00:00', 'OUT'],
      ['0912', '2026-12-07 08:00:00', 'IN'],
    ]);
    expect(staged.map((r) => [r.employeeNo, r.status, codes(r)])).toEqual([
      ['0912', 'VALID', []],
      ['0912', 'VALID', []],
      ['0912', 'INVALID', ['EMPLOYEE_SEPARATED']],
    ]);
  });

  it('Format B: a changed break alone is SUMMARY_CHANGED with nothing superseded', async () => {
    await storeSummary('0901', '2026-12-02', '2026-12-02T08:00:00', 'IN');
    await storeSummary('0901', '2026-12-02', '2026-12-02T17:00:00', 'OUT');
    await testSequelize.query(
      `INSERT INTO attendance_declared_breaks (employee_id, work_date, minutes)
       VALUES (:id, '2026-12-02', 60)`,
      { replacements: { id: employees['0901'] } },
    );
    const { staged } = await validateSmall('B', [
      ['0901', '2026-12-02', '08:00', '17:00', 30],
      ['0901', '2026-12-03', '08:00', '17:00', 60],
    ]);
    expect(staged[0]).toMatchObject({
      status: 'WARNING',
      issues: [{ code: 'SUMMARY_CHANGED' }],
      payload: { supersedes: [], breakMinutes: 30 },
    });
    expect(staged[0]!.payload.restores).toBeUndefined();
    expect(staged[1]).toMatchObject({ status: 'VALID', issues: [] });
  });

  let restoreBatch: string;

  it('v1 -> v2 -> v1: the superseded v1 logs are restored and the day previews complete; a person-voided log is not', async () => {
    // 0902 12-03: v1 08:00-17:00 imported, then v2 09:30-18:00 superseded it.
    const v1In = await storeSummary('0902', '2026-12-03', '2026-12-03T08:00:00', 'IN');
    const v1Out = await storeSummary('0902', '2026-12-03', '2026-12-03T17:00:00', 'OUT');
    const earlier = '00000000-0000-7000-8000-000000000001';
    await voidLog(v1In, `superseded by batch ${earlier}`);
    await voidLog(v1Out, `superseded by batch ${earlier}`);
    const v2In = await storeSummary('0902', '2026-12-03', '2026-12-03T09:30:00', 'IN');
    const v2Out = await storeSummary('0902', '2026-12-03', '2026-12-03T18:00:00', 'OUT');
    // 0903 12-04: imported once, then voided by a person.
    const hIn = await storeSummary('0903', '2026-12-04', '2026-12-04T08:00:00', 'IN');
    const hOut = await storeSummary('0903', '2026-12-04', '2026-12-04T17:00:00', 'OUT');
    await voidLog(hIn, 'Entered in error');
    await voidLog(hOut, 'Entered in error');

    const { batchId, staged, stats } = await validateSmall('B', [
      ['0902', '2026-12-03', '08:00', '17:00', 60],
      ['0903', '2026-12-04', '08:00', '17:00', 60],
    ]);
    restoreBatch = batchId;
    expect(staged[0]).toMatchObject({
      status: 'WARNING',
      issues: [{ code: 'SUMMARY_CHANGED' }],
      payload: { supersedes: [v2In, v2Out].sort(), restores: [v1In, v1Out].sort() },
    });
    expect(staged[1]).toMatchObject({
      status: 'WARNING',
      issues: [{ code: 'ALREADY_IMPORTED' }],
    });
    expect(staged[1]!.payload.restores).toBeUndefined();
    expect(stats).toMatchObject({ warning: 2, alreadyImported: 1 });

    const res = await call(app, hr, 'GET', `${BASE}/${batchId}/preview`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    type Emp = { employeeNo: string; days: { date: string; status: string; flags: string[] }[] };
    const day = (no: string, date: string) =>
      (res.body.employees as Emp[])
        .find((e) => e.employeeNo === no)
        ?.days.find((d) => d.date === date);
    // v1 live again, v2 voided: on time, a full day.
    expect(day('0902', '2026-12-03')).toMatchObject({ status: 'complete' });
    expect(day('0902', '2026-12-03')!.flags).not.toContain('LATE');
    // 0903's only row is ALREADY_IMPORTED: still listed, on its stored logs, still voided.
    expect(day('0903', '2026-12-04')).toMatchObject({ status: 'missing' });
    expect(await count('SELECT count(*)::int AS n FROM attendance_log_voids')).toBe(4);
  });

  it('preview: days with no policy in force are ambiguous with a reason, not dropped', async () => {
    await testSequelize.query(
      `UPDATE attendance_policies SET valid_to = '2026-12-13' WHERE valid_to IS NULL`,
    );
    try {
      const res = await call(app, hr, 'GET', `${BASE}/${restoreBatch}/preview`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      type Emp = { employeeNo: string; days: { date: string; status: string }[] };
      const days = (res.body.employees as Emp[]).find((e) => e.employeeNo === '0902')!.days;
      expect(days.map((d) => d.date)).toContain('2026-12-15');
      expect(days.find((d) => d.date === '2026-12-14')!.status).toBe('incomplete');
      const noPolicy = (
        res.body.ambiguousDays as { employeeNo: string; workDate: string; reason?: string }[]
      ).filter((d) => d.reason === 'NO_ACTIVE_POLICY');
      expect(noPolicy.map((d) => `${d.employeeNo} ${d.workDate}`)).toEqual([
        '0902 2026-12-14',
        '0902 2026-12-15',
        '0903 2026-12-14',
        '0903 2026-12-15',
      ]);
    } finally {
      await resetAttendanceConfig();
    }
  });
});
