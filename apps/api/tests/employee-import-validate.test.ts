import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Express } from 'express';
import { zipSync } from 'fflate';
import type { JobWithMetadata } from 'pg-boss';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import {
  createEmployeeImportHandler,
  type EmployeeImportData,
} from '../src/jobs/handlers/employee-import.ts';
import { getBoss } from '../src/jobs/boss.ts';
import { QUEUES } from '../src/jobs/queues.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { createEmployeesService } from '../src/modules/employees/employees.service.ts';
import { detectFile } from '../src/modules/employee-imports/imports.service.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import {
  FIXTURE_EXPECTED,
  FIXTURE_HEADER_ROW,
  FIXTURE_SHEET,
} from './fixtures/employee-import-contract.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';
import { startDocumentEnv, type DocumentEnv } from './setup/documents.ts';
import { clearEmployees } from './setup/employees.ts';
import {
  clearImportBaseline,
  seedImportBaseline,
  type ImportBaseline,
} from './setup/import-baseline.ts';

const FIXTURE = readFileSync(resolve(import.meta.dirname, 'fixtures/employee-import-50.xlsx'));
const BASE = '/api/v1/employee-imports';
const CSRF = 'test-csrf-token';

let env: DocumentEnv;
let app: Express;
let hr: Actor;
let baseline: ImportBaseline;

interface RowJson {
  rowNo: number;
  employeeNo: string | null;
  status: string;
  action: string;
  issues: { code: string; field?: string; message: string }[];
  diff?: { field: string; from: unknown; to: unknown }[];
}

function upload(actor: Actor, file: Buffer, filename: string) {
  return request(app)
    .post(BASE)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', actor.cookie)
    .attach('file', file, { filename });
}

async function uploadOk(file = FIXTURE, filename = 'masterlist.xlsx') {
  const res = await upload(hr, file, filename);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as {
    batch: { id: string; status: string; version: number; mapping: Record<string, number> };
    detection: { sheetName: string; headerRow: number; headers: string[]; mapping: object };
    sampleRows: string[][];
    profileApplied: boolean;
  };
}

/** Runs the validate job once, in-process, as the worker would. */
async function runJob(jobId: string, batchId: string, retryCount = 0) {
  const job = {
    id: jobId,
    name: QUEUES.employeeImport,
    data: { batchId, step: 'validate' },
    retryCount,
    retryLimit: 2,
  } as unknown as JobWithMetadata<EmployeeImportData>;
  return createEmployeeImportHandler({ storage: env.storage })([job]);
}

async function mapAndValidate(batchId: string, version: number) {
  const mapped = await call(app, hr, 'PUT', `${BASE}/${batchId}/mapping`, {
    sheetName: FIXTURE_SHEET,
    headerRow: FIXTURE_HEADER_ROW,
    mapping: (await call(app, hr, 'GET', `${BASE}/${batchId}`)).body.batch.mapping,
    dateFormat: 'MDY',
    version,
  });
  expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
  const started = await call(app, hr, 'POST', `${BASE}/${batchId}/validate`, {});
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await runJob(started.body.jobId, batchId);
  return started.body.jobId as string;
}

async function allRows(batchId: string): Promise<Map<number, RowJson>> {
  const res = await call(app, hr, 'GET', `${BASE}/${batchId}/rows?pageSize=500`);
  expect(res.status).toBe(200);
  return new Map((res.body.data as RowJson[]).map((r) => [r.rowNo, r]));
}

async function auditActions(): Promise<string[]> {
  const [rows] = await testSequelize.query('SELECT action FROM audit.audit_logs ORDER BY id');
  return (rows as { action: string }[]).map((r) => r.action);
}

/** Drops queued import jobs (the in-test worker never fetches them from pg-boss). */
async function clearImportJobs() {
  await getBoss().deleteAllJobs(QUEUES.employeeImport);
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  env = await startDocumentEnv();
  await clearImportJobs();
  app = createApp({ storage: env.storage });
  hr = await actorWith(['SUPER_ADMIN']);
  baseline = await seedImportBaseline(hr.id);
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  await clearImportJobs();
  await testSequelize.query('DELETE FROM employee_import_batches');
  await testSequelize.query('DELETE FROM import_mapping_profiles');
  await clearEmployees();
  await clearImportBaseline();
  await env.stop();
  await testSequelize.close();
});

describe('employee import: upload, mapping and validation', () => {
  let batchId: string;

  it('upload detects the Masterlist sheet with the header on row 4 (PARSED)', async () => {
    const body = await uploadOk();
    batchId = body.batch.id;
    expect(body.detection).toMatchObject({
      sheetName: FIXTURE_SHEET,
      headerRow: FIXTURE_HEADER_ROW,
    });
    expect(body.batch.status).toBe('PARSED');
    expect(body.profileApplied).toBe(false);
    expect(body.sampleRows).toHaveLength(3);
    expect(body.sampleRows[0]![1]).toBeTruthy();
    const [rows] = await testSequelize.query(
      "SELECT after FROM audit.audit_logs WHERE action = 'import.uploaded'",
    );
    const after = (rows as { after: Record<string, unknown> }[])[0]!.after;
    expect(after.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(after)).not.toMatch(/Reyes|Cruz|Santos|0917|@fixture/);
  });

  it('validate on a PARSED batch is 409 INVALID_STATE', async () => {
    const res = await call(app, hr, 'POST', `${BASE}/${batchId}/validate`, {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATE');
  });

  it('PUT mapping: stale version 409, unmapped Employee Number 400', async () => {
    const { mapping } = (await call(app, hr, 'GET', `${BASE}/${batchId}`)).body.batch;
    const input = { sheetName: FIXTURE_SHEET, headerRow: 4, mapping, dateFormat: 'MDY' };
    const stale = await call(app, hr, 'PUT', `${BASE}/${batchId}/mapping`, {
      ...input,
      version: 99,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const { employeeNo: _drop, ...noEmployeeNo } = mapping as Record<string, number>;
    void _drop;
    const missing = await call(app, hr, 'PUT', `${BASE}/${batchId}/mapping`, {
      ...input,
      mapping: noEmployeeNo,
      version: 1,
    });
    expect(missing.status).toBe(400);
    const noSheet = await call(app, hr, 'PUT', `${BASE}/${batchId}/mapping`, {
      ...input,
      sheetName: 'Nope',
      version: 1,
    });
    expect(noSheet.status).toBe(400);
  });

  it('validates the 50-row fixture to the contract stats and row codes', async () => {
    await mapAndValidate(batchId, 1);
    const batch = (await call(app, hr, 'GET', `${BASE}/${batchId}`)).body.batch;
    expect(batch.status).toBe('VALIDATED');
    expect(batch.stats).toEqual(FIXTURE_EXPECTED.counts);
    expect(batch.hasErrorReport).toBe(true);

    const rows = await allRows(batchId);
    expect(rows.size).toBe(50);
    for (const [rowNo, code] of Object.entries(FIXTURE_EXPECTED.firstCode)) {
      expect(rows.get(Number(rowNo))!.issues[0]!.code, `row ${rowNo}`).toBe(code);
    }
    for (const r of FIXTURE_EXPECTED.invalidRows) expect(rows.get(r)!.status).toBe('INVALID');
    for (const r of FIXTURE_EXPECTED.duplicateRows) expect(rows.get(r)!.status).toBe('DUPLICATE');
    for (const r of FIXTURE_EXPECTED.numericEmployeeNoRows) {
      expect(rows.get(r)).toMatchObject({ status: 'WARNING', issues: [{ code: 'PADDED' }] });
    }
    expect(rows.get(37)!.employeeNo).toBe('0037');
    expect(rows.get(1)!.employeeNo).toBe('0001');
    for (const r of FIXTURE_EXPECTED.updateRows) expect(rows.get(r)!.action).toBe('UPDATE');
    expect(rows.get(39)!.diff).toEqual([{ field: 'salaryRate', from: '25000.00', to: '26000.00' }]);
    expect(rows.get(40)!.diff).toEqual([{ field: 'salaryRate', from: '30000.00', to: '31500.50' }]);
    expect(rows.get(41)!.diff).toEqual([{ field: 'mobile', from: null, to: '+639181234567' }]);
    expect(rows.get(42)!.diff).toEqual([{ field: 'position', from: 'HRO', to: 'ACC' }]);
    expect(rows.get(1)!.diff).toBeUndefined();

    const invalidOnly = await call(app, hr, 'GET', `${BASE}/${batchId}/rows?status=INVALID`);
    expect(invalidOnly.body.data.map((r: RowJson) => r.rowNo)).toEqual(
      FIXTURE_EXPECTED.invalidRows,
    );
  });

  it('stages payloads encrypted; no message echoes a gov ID', async () => {
    const [rows] = await testSequelize.query(
      'SELECT payload_enc, issues FROM employee_import_rows WHERE batch_id = :batchId',
      { replacements: { batchId } },
    );
    const staged = rows as { payload_enc: Buffer; issues: { message: string }[] }[];
    expect(staged).toHaveLength(50);
    for (const r of staged) {
      expect(r.payload_enc.includes('3412345678')).toBe(false);
      expect(r.payload_enc.includes('34-1234567-8')).toBe(false);
      for (const i of r.issues) expect(i.message).not.toMatch(/3412345678|34-1234567-8/);
    }
    const row48 = staged.find((r) => r.issues.some((i) => i.message.includes('SSS')));
    expect(row48).toBeDefined();
  });

  it('downloads the error report with the 8 INVALID and DUPLICATE rows', async () => {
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
    expect(ws.rowCount - 1).toBe(8);
  });

  it('a retried validate job replaces the staged rows (idempotent)', async () => {
    // Back to MAPPED via the mapping, then two runs of the same job.
    const batch = (await call(app, hr, 'GET', `${BASE}/${batchId}`)).body.batch;
    const jobId = await mapAndValidate(batchId, batch.version);
    await testSequelize.query(
      "UPDATE employee_import_batches SET status = 'VALIDATING' WHERE id = :batchId",
      { replacements: { batchId } },
    );
    await runJob(jobId, batchId, 1);
    const [count] = await testSequelize.query(
      'SELECT count(*)::int AS n FROM employee_import_rows WHERE batch_id = :batchId',
      { replacements: { batchId } },
    );
    expect((count as { n: number }[])[0]!.n).toBe(50);
    expect((await call(app, hr, 'GET', `${BASE}/${batchId}`)).body.batch.stats).toEqual(
      FIXTURE_EXPECTED.counts,
    );
  });

  it('saves a mapping profile and applies it to the same file on the next upload', async () => {
    const created = await call(app, hr, 'POST', '/api/v1/import-mapping-profiles', {
      name: 'Fixture masterlist',
      batchId,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.profile.dateFormat).toBe('MDY');
    const again = await uploadOk();
    expect(again.profileApplied).toBe(true);
    expect(again.batch.status).toBe('MAPPED');
    expect(again.batch.mapping).toEqual(created.body.profile.mapping);
    const dup = await call(app, hr, 'POST', '/api/v1/import-mapping-profiles', {
      name: 'Fixture masterlist',
      batchId,
    });
    expect(dup.status).toBe(409);

    const id = created.body.profile.id as string;
    const renamed = await call(app, hr, 'PATCH', `/api/v1/import-mapping-profiles/${id}`, {
      name: 'Renamed',
      version: 1,
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.profile).toMatchObject({ name: 'Renamed', version: 2 });
    const stale = await call(app, hr, 'PATCH', `/api/v1/import-mapping-profiles/${id}`, {
      name: 'Again',
      version: 1,
    });
    expect(stale.status).toBe(409);
    const list = await call(app, hr, 'GET', '/api/v1/import-mapping-profiles');
    expect(list.body.data.map((p: { name: string }) => p.name)).toEqual(['Renamed']);
    expect((await call(app, hr, 'DELETE', `/api/v1/import-mapping-profiles/${id}`)).status).toBe(
      204,
    );
    expect((await call(app, hr, 'DELETE', `/api/v1/import-mapping-profiles/${id}`)).status).toBe(
      404,
    );
  });

  it('cancels a batch before confirmation, once', async () => {
    const { batch } = await uploadOk();
    const res = await call(app, hr, 'POST', `${BASE}/${batch.id}/cancel`, { reason: 'Wrong file' });
    expect(res.status).toBe(200);
    expect(res.body.batch.status).toBe('CANCELLED');
    const again = await call(app, hr, 'POST', `${BASE}/${batch.id}/cancel`, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE');
    const remap = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
      sheetName: FIXTURE_SHEET,
      headerRow: 4,
      mapping: { employeeNo: 0 },
      dateFormat: 'ISO',
      version: 2,
    });
    expect(remap.status).toBe(409);
    expect(remap.body.error.code).toBe('INVALID_STATE');
  });

  it('a validate job whose last attempt fails returns the batch to MAPPED', async () => {
    const { batch } = await uploadOk();
    await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
      sheetName: FIXTURE_SHEET,
      headerRow: FIXTURE_HEADER_ROW,
      mapping: batch.mapping,
      dateFormat: 'MDY',
      version: batch.version,
    });
    const started = await call(app, hr, 'POST', `${BASE}/${batch.id}/validate`, {});
    expect(started.status).toBe(202);
    const [files] = await testSequelize.query(
      'SELECT f.storage_key FROM files f JOIN employee_import_batches b ON b.file_id = f.id WHERE b.id = :id',
      { replacements: { id: batch.id } },
    );
    await env.storage.delete((files as { storage_key: string }[])[0]!.storage_key);
    await runJob(started.body.jobId, batch.id, 2);
    const after = (await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch;
    expect(after.status).toBe('MAPPED');
    expect(await auditActions()).toContain('import.failed');
  });

  it('lists batches and 404s an unknown batch and a missing error report', async () => {
    const list = await call(app, hr, 'GET', `${BASE}?pageSize=2`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.meta.total).toBeGreaterThanOrEqual(4);
    const unknown = await call(app, hr, 'GET', `${BASE}/0197a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b`);
    expect(unknown.status).toBe(404);
    const { batch } = await uploadOk();
    const report = await call(app, hr, 'GET', `${BASE}/${batch.id}/error-report`);
    expect(report.status).toBe(404);
  });

  it('audits upload, mapping and validation', async () => {
    const actions = await auditActions();
    for (const a of ['import.uploaded', 'import.mapped', 'import.validated', 'import.cancelled']) {
      expect(actions).toContain(a);
    }
    for (const a of [
      'mapping_profile.created',
      'mapping_profile.updated',
      'mapping_profile.deleted',
    ]) {
      expect(actions).toContain(a);
    }
  });
});

describe('employee import: CSV, gov-ID diffs and rejected files', () => {
  const header =
    'Employee Number,Last Name,First Name,SSS Number,Salary Rate,Salary Effective Date\n';

  it('an update CSV shows gov ID changes as last 4 digits only', async () => {
    const csv = Buffer.from(
      `${String.fromCharCode(0xfeff)}${header}0905,,,"11-2222333-4",,\n0903,,,,,\n`,
      'utf8',
    );
    const { batch, detection } = await uploadOk(csv, 'update.csv');
    expect(detection).toMatchObject({ sheetName: 'CSV', headerRow: 1 });
    const mapped = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
      sheetName: 'CSV',
      headerRow: 1,
      mapping: batch.mapping,
      dateFormat: 'ISO',
      version: batch.version,
    });
    expect(mapped.status).toBe(200);
    const started = await call(app, hr, 'POST', `${BASE}/${batch.id}/validate`, {});
    await runJob(started.body.jobId, batch.id);
    const rows = await allRows(batch.id);
    expect(rows.get(1)).toMatchObject({
      employeeNo: '0905',
      status: 'VALID',
      action: 'UPDATE',
      diff: [{ field: 'sss', from: '****5678', to: '****3334' }],
    });
    expect(JSON.stringify(rows.get(1))).not.toContain('1122223334');
    expect(rows.get(2)).toMatchObject({ employeeNo: '0903', status: 'VALID', action: 'NONE' });
    expect(baseline.employees['0905']).toBeDefined();
  });

  it('a CSV that is not UTF-8 is 422 "Save the file as CSV UTF-8"', async () => {
    const cp1252 = Buffer.concat([
      Buffer.from(header),
      Buffer.from([0x30, 0x2c, 0x50, 0x65, 0xf1, 0x61]),
    ]);
    const res = await upload(hr, cp1252, 'masterlist.csv');
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: 'FILE_REJECTED',
      message: 'Save the file as CSV UTF-8',
    });
  });

  it('rejects a workbook without a header row, and an empty archive, with 422', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Data').addRow(['just', 'some', 'cells']);
    const res = await upload(hr, Buffer.from(await wb.xlsx.writeBuffer()), 'data.xlsx');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('FILE_REJECTED');
    expect(res.body.error.message).toMatch(/No header row/);
    // An archive with an empty central directory reads as zero rows: no header, not a 500.
    await expect(detectFile(Buffer.from(zipSync({})), 'xlsx', 100)).rejects.toMatchObject({
      status: 422,
      code: 'FILE_REJECTED',
    });
    const pdf = await upload(hr, Buffer.from('%PDF-1.4\n'), 'masterlist.pdf');
    expect(pdf.status).toBe(422);
  });

  it('serves the template as an attachment', async () => {
    const res = await request(app).get(`${BASE}/template`).set('Cookie', hr.cookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="careview-employee-template.xlsx"',
    );
    expect(res.headers['content-type']).toContain('spreadsheetml');
  });

  it('PAYROLL_OFFICER cannot upload (403)', async () => {
    const payroll = await actorWith(['PAYROLL_OFFICER']);
    const res = await upload(payroll, FIXTURE, 'masterlist.xlsx');
    expect(res.status).toBe(403);
  });
});

/** Uploads a CSV, maps it as detected (ISO dates), validates it and returns its rows. */
async function validateCsv(csv: string): Promise<Map<number, RowJson>> {
  const { batch } = await uploadOk(Buffer.from(csv, 'utf8'), 'update.csv');
  const mapped = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
    sheetName: 'CSV',
    headerRow: 1,
    mapping: batch.mapping,
    dateFormat: 'ISO',
    version: batch.version,
  });
  expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
  const started = await call(app, hr, 'POST', `${BASE}/${batch.id}/validate`, {});
  await runJob(started.body.jobId, batch.id);
  return allRows(batch.id);
}

describe('employee import: updates follow the latest (future-dated) history row', () => {
  const FUTURE = '2027-03-01';

  beforeAll(async () => {
    // 0950-0952: SUP at 25000.00 today, with ACC at 30000.00 recorded from 2027-03-01.
    const service = createEmployeesService();
    const meta = { correlationId: 'future-rows' };
    const org = baseline.org;
    const assignment = {
      branchId: org['BR-A']!,
      departmentId: org['DEP-ADM']!,
      employmentTypeId: org.REG!,
    };
    for (const no of ['0950', '0951', '0952']) {
      const rec = await service.create(
        hr.id,
        {
          employeeNo: no,
          lastName: `Future${no}`,
          firstName: 'Sample',
          dateHired: '2026-01-01',
          employment: { ...assignment, positionId: org.SUP! },
          status: 'ACTIVE',
          salary: { salaryType: 'MONTHLY', baseRate: '25000.00', isMinimumWageEarner: false },
        },
        meta,
      );
      const reason = 'Scheduled promotion';
      await service.changeEmployment(
        hr.id,
        rec.id,
        { ...assignment, positionId: org.ACC!, validFrom: FUTURE, reason },
        meta,
      );
      await service.changeSalary(
        hr.id,
        rec.id,
        { salaryType: 'MONTHLY', baseRate: '30000.00', validFrom: FUTURE, reason },
        meta,
      );
    }
  });

  it('a revert dated before the future row is EFFECTIVE_DATE_CONFLICT; a repeat is NONE (no date check)', async () => {
    const rows = await validateCsv(
      'Employee Number,Position,Effective Date,Salary Rate,Salary Effective Date\n' +
        '0950,SUP,2027-02-01,25000,2027-02-01\n' + // revert to today's values, before the future row
        '0951,ACC,2027-02-01,30000,2027-02-01\n' + // repeat the future values, earlier
        '0952,SUP,2027-04-01,25000,2027-04-01\n', // revert after the future row: a real change
    );
    const conflicts = (r: RowJson) =>
      r.issues.filter((i) => i.code === 'EFFECTIVE_DATE_CONFLICT').map((i) => i.field);

    const revert = rows.get(1)!;
    expect(revert).toMatchObject({ employeeNo: '0950', status: 'INVALID', action: 'UPDATE' });
    expect(revert.diff).toEqual([
      { field: 'position', from: 'ACC', to: 'SUP' },
      { field: 'salaryRate', from: '30000.00', to: '25000.00' },
    ]);
    expect(conflicts(revert)).toEqual(['effectiveDate', 'salaryEffectiveDate']);

    // Unchanged compared with the latest (future) row: nothing would be written, so the
    // earlier date is not checked.
    const repeat = rows.get(2)!;
    expect(repeat).toMatchObject({
      employeeNo: '0951',
      status: 'VALID',
      action: 'NONE',
      issues: [],
    });

    const later = rows.get(3)!;
    expect(later).toMatchObject({ employeeNo: '0952', status: 'VALID', action: 'UPDATE' });
    expect(later.diff).toEqual([
      { field: 'position', from: 'ACC', to: 'SUP' },
      { field: 'salaryRate', from: '30000.00', to: '25000.00' },
    ]);
  });

  it('repeating the future values on or after its date is NONE; a revert without a date is REQUIRED', async () => {
    const rows = await validateCsv(
      'Employee Number,Position,Effective Date,Salary Rate,Salary Effective Date\n' +
        '0951,ACC,2027-03-01,30000,2027-03-01\n' +
        '0952,SUP,,25000,\n',
    );
    expect(rows.get(1)).toMatchObject({ status: 'VALID', action: 'NONE', issues: [] });
    expect(rows.get(2)!.issues.map((i) => i.code)).toEqual([
      'REQUIRED',
      'SALARY_EFFECTIVE_DATE_REQUIRED',
    ]);
  });
});

describe('employee import: one field per column', () => {
  it('rejects a mapping that sends two fields to one column (batch, profile create and patch)', async () => {
    const { batch } = await uploadOk();
    const dup = { ...batch.mapping, tin: batch.mapping.sss! };
    const put = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
      sheetName: FIXTURE_SHEET,
      headerRow: FIXTURE_HEADER_ROW,
      mapping: dup,
      dateFormat: 'ISO',
      version: batch.version,
    });
    expect(put.status).toBe(400);
    expect(JSON.stringify(put.body.error.details)).toContain('one field only');
    // The issue names one of the two fields, so a client can show it at that field.
    const [issue] = put.body.error.details as { path: string[]; message: string }[];
    expect(issue!.path[0]).toBe('mapping');
    expect(['sss', 'tin']).toContain(issue!.path[1]);

    const created = await call(app, hr, 'POST', '/api/v1/import-mapping-profiles', {
      name: 'One per column',
      batchId: batch.id,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const patch = await call(
      app,
      hr,
      'PATCH',
      `/api/v1/import-mapping-profiles/${created.body.profile.id}`,
      { mapping: dup, version: 1 },
    );
    expect(patch.status).toBe(400);

    // A batch whose stored mapping repeats a column cannot become a profile.
    await testSequelize.query(
      'UPDATE employee_import_batches SET column_mapping = CAST(:m AS jsonb) WHERE id = :id',
      { replacements: { m: JSON.stringify(dup), id: batch.id } },
    );
    const fromBad = await call(app, hr, 'POST', '/api/v1/import-mapping-profiles', {
      name: 'From a bad batch',
      batchId: batch.id,
    });
    expect(fromBad.status).toBe(409);
    expect(fromBad.body.error.code).toBe('INVALID_STATE');
    await call(app, hr, 'DELETE', `/api/v1/import-mapping-profiles/${created.body.profile.id}`);
  });
});
