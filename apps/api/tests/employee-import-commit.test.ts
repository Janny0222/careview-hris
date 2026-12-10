import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Express } from 'express';
import type { JobWithMetadata } from 'pg-boss';
import { QueryTypes } from 'sequelize';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import {
  createEmployeeImportHandler,
  type EmployeeImportData,
} from '../src/jobs/handlers/employee-import.ts';
import { getBoss, PGBOSS_SCHEMA } from '../src/jobs/boss.ts';
import { QUEUES } from '../src/jobs/queues.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { createImportsService } from '../src/modules/employee-imports/imports.service.ts';
import { createEmployeesService } from '../src/modules/employees/employees.service.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { FIXTURE_EXPECTED } from './fixtures/employee-import-contract.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, resetSettings, testSequelize } from './setup/db.ts';
import { startDocumentEnv, type DocumentEnv } from './setup/documents.ts';
import { clearEmployees } from './setup/employees.ts';
import {
  clearImportBaseline,
  seedBaselineEmployees,
  seedImportBaseline,
  type ImportBaseline,
} from './setup/import-baseline.ts';

const FIXTURE = readFileSync(resolve(import.meta.dirname, 'fixtures/employee-import-50.xlsx'));
const BASE = '/api/v1/employee-imports';
const CSRF = 'test-csrf-token';
const REASON = 'Annual salary adjustment 2027';
/** { created: 38, updated: 4, unchanged: 0, skipped: 0, failed: 0, salaryChangesApplied: 2 } */
const ACCEPTANCE = {
  created: FIXTURE_EXPECTED.counts.new,
  updated: FIXTURE_EXPECTED.counts.update,
  unchanged: 0,
  skipped: 0,
  failed: 0,
  salaryChangesApplied: FIXTURE_EXPECTED.salaryChangeRows.length,
};
const ERROR_ROWS = FIXTURE_EXPECTED.invalidRows.length + FIXTURE_EXPECTED.duplicateRows.length;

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

async function q<T>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
  const [rows] = await testSequelize.query(sql, { replacements });
  return rows as T[];
}

function job(batchId: string, step: 'validate' | 'commit', id: string, retryCount = 0) {
  return {
    id,
    name: QUEUES.employeeImport,
    data: { batchId, step },
    retryCount,
    retryLimit: 2,
  } as unknown as JobWithMetadata<EmployeeImportData>;
}

/** Uploads, maps (as detected, with `dateFormat`) and validates; returns the VALIDATED batch. */
async function validated(
  file: Buffer = FIXTURE,
  filename = 'masterlist.xlsx',
  dateFormat: 'MDY' | 'ISO' = 'MDY',
) {
  const up = await request(app)
    .post(BASE)
    .set('X-CSRF-Token', CSRF)
    .set('Cookie', hr.cookie)
    .attach('file', file, { filename });
  expect(up.status, JSON.stringify(up.body)).toBe(201);
  const { batch, detection } = up.body;
  const mapped = await call(app, hr, 'PUT', `${BASE}/${batch.id}/mapping`, {
    sheetName: detection.sheetName,
    headerRow: detection.headerRow,
    mapping: batch.mapping,
    dateFormat,
    version: batch.version,
  });
  expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
  const started = await call(app, hr, 'POST', `${BASE}/${batch.id}/validate`, {});
  expect(started.status).toBe(202);
  await createEmployeeImportHandler({ storage: env.storage })([
    job(batch.id, 'validate', started.body.jobId),
  ]);
  const after = (await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch;
  expect(after.status).toBe('VALIDATED');
  return after as { id: string; version: number; stats: Record<string, unknown> };
}

async function confirm(
  batch: { id: string; version: number },
  body: { mode: string; sensitiveGroups?: string[]; reason?: string },
) {
  return call(app, hr, 'POST', `${BASE}/${batch.id}/confirm`, {
    acknowledgeWarnings: true,
    version: batch.version,
    ...body,
  });
}

/** Validates the fixture, confirms it and runs the commit job in-process; returns the totals. */
async function commitFixture(body: { mode: string; sensitiveGroups?: string[]; reason?: string }) {
  const batch = await validated();
  const res = await confirm(batch, body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  await createEmployeeImportHandler({ storage: env.storage })([
    job(batch.id, 'commit', res.body.jobId),
  ]);
  const done = (await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch;
  expect(done.status).toBe('COMPLETED');
  return { batchId: batch.id as string, totals: done.stats.committed };
}

async function allRows(batchId: string): Promise<Map<number, RowJson>> {
  const res = await call(app, hr, 'GET', `${BASE}/${batchId}/rows?pageSize=500`);
  return new Map((res.body.data as RowJson[]).map((r) => [r.rowNo, r]));
}

const salaryRows = (no: string) =>
  q<{ valid_from: string; valid_to: string | null; base_rate: string; source: string }>(
    `SELECT s.valid_from::text, s.valid_to::text, s.base_rate::text, s.source
     FROM salary_history s JOIN employees e ON e.id = s.employee_id
     WHERE e.employee_no = :no ORDER BY s.valid_from`,
    { no },
  );

async function counts() {
  const [row] = await q<Record<string, number>>(
    `SELECT (SELECT count(*)::int FROM employees) AS employees,
       (SELECT count(*)::int FROM employment_history) AS employment,
       (SELECT count(*)::int FROM employee_status_history) AS status,
       (SELECT count(*)::int FROM salary_history) AS salary,
       (SELECT count(*)::int FROM employee_gov_ids) AS gov`,
  );
  return row!;
}

async function clearImportJobs() {
  await getBoss().deleteAllJobs(QUEUES.employeeImport);
}

beforeAll(async () => {
  await resetDb();
  await resetSettings();
  rbacService.clearCache();
  env = await startDocumentEnv();
  await clearImportJobs();
  app = createApp({ storage: env.storage });
  hr = await actorWith(['SUPER_ADMIN']);
  baseline = await seedImportBaseline(hr.id);
});

// Every scenario starts from the five baseline employees only.
beforeEach(async () => {
  await testSequelize.query('DELETE FROM employee_import_batches');
  await clearEmployees();
  baseline.employees = await seedBaselineEmployees(hr.id, baseline.org);
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  await clearImportJobs();
  await testSequelize.query('DELETE FROM employee_import_batches');
  await clearEmployees();
  await clearImportBaseline();
  for (const table of ['branches', 'departments', 'positions', 'cost_centers']) {
    await testSequelize.query(`DELETE FROM ${table}`);
  }
  await resetSettings();
  await env.stop();
  await testSequelize.close();
});

describe('employee import commit', () => {
  it('acceptance: upsert with the salary group commits the fixture as previewed', async () => {
    const { batchId, totals } = await commitFixture({
      mode: 'UPSERT',
      sensitiveGroups: ['salary'],
      reason: REASON,
    });
    expect(totals).toEqual(ACCEPTANCE);

    expect(await salaryRows('0901')).toEqual([
      { valid_from: '2026-01-01', valid_to: '2026-12-31', base_rate: '25000.00', source: 'MANUAL' },
      { valid_from: '2027-01-01', valid_to: null, base_rate: '26000.00', source: 'IMPORT' },
    ]);
    expect((await salaryRows('0902'))[1]).toMatchObject({
      valid_from: '2027-01-16',
      base_rate: '31500.50',
      source: 'IMPORT',
    });

    // Row 42 sets only the position: the other assignment fields come from the latest row.
    const employment = await q<Record<string, string>>(
      `SELECT h.valid_from::text, b.code AS branch, d.code AS department, p.code AS position,
         t.code AS type
       FROM employment_history h JOIN employees e ON e.id = h.employee_id
       JOIN branches b ON b.id = h.branch_id JOIN departments d ON d.id = h.department_id
       JOIN positions p ON p.id = h.position_id JOIN employment_types t ON t.id = h.employment_type_id
       WHERE e.employee_no = '0904' ORDER BY h.valid_from`,
    );
    expect(employment).toEqual([
      {
        valid_from: '2026-01-01',
        branch: 'BR-A',
        department: 'DEP-ADM',
        position: 'HRO',
        type: 'REG',
      },
      {
        valid_from: '2027-01-01',
        branch: 'BR-A',
        department: 'DEP-ADM',
        position: 'ACC',
        type: 'REG',
      },
    ]);

    const one = await call(app, hr, 'GET', '/api/v1/employees?employeeNo=0001');
    expect(one.body.data).toHaveLength(1);
    expect(one.body.data[0].employeeNo).toBe('0001');
    for (const no of ['0002', '0003', '0037', '0038']) {
      const res = await call(app, hr, 'GET', `/api/v1/employees?employeeNo=${no}`);
      expect(res.body.data.map((e: { employeeNo: string }) => e.employeeNo)).toEqual([no]);
    }

    const report = await request(app)
      .get(`${BASE}/${batchId}/error-report`)
      .set('Cookie', hr.cookie)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(report.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(report.body as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Errors')!;
    expect(ws.rowCount - 1).toBe(ERROR_ROWS);
    const header = (ws.getRow(1).values as unknown[]).map(String);
    const rowCol = header.indexOf('Row');
    const lastNameCol = header.indexOf('Last Name');
    let row47: ExcelJS.Row | undefined;
    ws.eachRow((r) => {
      if (String(r.getCell(rowCol).value) === '47') row47 = r;
    });
    expect(row47!.getCell(lastNameCol).value).toBe("'=1+2");

    // Every commit-phase audit row of the batch shares correlation_id = batchId.
    const audits = await q<{ action: string; correlation_id: string; reason: string | null }>(
      `SELECT action, correlation_id, reason FROM audit.audit_logs
       WHERE action LIKE 'employee.%' OR action LIKE 'salary.%' OR action LIKE 'employment.%'
          OR action IN ('import.confirmed', 'import.completed')
       ORDER BY id`,
    );
    const ofBatch = audits.filter((a) => a.correlation_id === batchId);
    const tally = (action: string) => ofBatch.filter((a) => a.action === action).length;
    expect(tally('import.confirmed')).toBe(1);
    expect(tally('import.completed')).toBe(1);
    // The report download is audited (doc 10 §5, under its request's correlation id): ids
    // only, never the cells.
    const downloads = await q<{ actor_user_id: string; after: string }>(
      `SELECT actor_user_id, after::text FROM audit.audit_logs
       WHERE action = 'import.error_report_downloaded' AND resource_id = :id`,
      { id: batchId },
    );
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.actor_user_id).toBe(hr.id);
    expect(Object.keys(JSON.parse(downloads[0]!.after))).toEqual(['fileId']);
    expect(tally('employee.created')).toBe(38);
    expect(tally('salary.created')).toBe(2);
    expect(tally('employment.changed')).toBe(1);
    expect(tally('employee.updated')).toBe(1);
    expect(ofBatch.find((a) => a.action === 'salary.created')!.reason).toBe(REASON);
    // The only other rows are the baseline seeding's own.
    expect(
      new Set(audits.filter((a) => a.correlation_id !== batchId).map((a) => a.correlation_id)),
    ).toEqual(new Set(['import-baseline']));
  });

  it('upsert without the salary group skips salary changes with SENSITIVE_SKIPPED', async () => {
    const { batchId, totals } = await commitFixture({ mode: 'UPSERT' });
    expect(totals).toMatchObject({
      created: 38,
      updated: 2,
      unchanged: 2,
      salaryChangesApplied: 0,
    });
    expect(await salaryRows('0901')).toHaveLength(1);
    expect(await salaryRows('0902')).toHaveLength(1);
    const rows = await allRows(batchId);
    for (const r of [39, 40]) {
      expect(rows.get(r)).toMatchObject({ status: 'WARNING', action: 'NONE' });
      expect(rows.get(r)!.issues.map((i) => i.code)).toContain('SENSITIVE_SKIPPED');
    }
  });

  it('create-only skips the four existing employees', async () => {
    const { totals } = await commitFixture({ mode: 'CREATE_ONLY' });
    expect(totals).toMatchObject({ created: 38, updated: 0, skipped: 4 });
    expect(await salaryRows('0901')).toHaveLength(1);
  });

  it('update-only skips the 38 new employees', async () => {
    const { totals } = await commitFixture({
      mode: 'UPDATE_ONLY',
      sensitiveGroups: ['salary'],
      reason: REASON,
    });
    expect(totals).toMatchObject({ created: 0, updated: 4, skipped: 38 });
    expect((await counts()).employees).toBe(5);
  });

  it('commit retry is idempotent', async () => {
    const batch = await validated();
    const res = await confirm(batch, {
      mode: 'UPSERT',
      sensitiveGroups: ['salary'],
      reason: REASON,
    });
    expect(res.status).toBe(202);
    const service = createImportsService({ storage: env.storage, commitChunkSize: 10 });

    // Crash after the first chunk of 10 has committed.
    let chunks = 0;
    await expect(
      service.commitBatch(batch.id, async () => {
        chunks += 1;
        if (chunks === 1) throw new Error('worker crashed');
      }),
    ).rejects.toThrow('worker crashed');
    const [mid] = await q<{ status: string; done: number }>(
      `SELECT b.status, (SELECT count(*)::int FROM employee_import_rows r
         WHERE r.batch_id = b.id AND r.committed_at IS NOT NULL) AS done
       FROM employee_import_batches b WHERE b.id = :id`,
      { id: batch.id },
    );
    expect(mid).toEqual({ status: 'PROCESSING', done: 10 });

    // The retry resumes after the committed chunk and ends with the same totals as one clean run.
    await service.commitBatch(batch.id);
    const done = (await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch;
    expect(done.status).toBe('COMPLETED');
    expect(done.stats.committed).toEqual(ACCEPTANCE);
    const expected = { employees: 43, employment: 44, status: 43, salary: 45, gov: 39 };
    expect(await counts()).toEqual(expected);
    const [dups] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT employee_id, valid_from FROM salary_history
         GROUP BY 1, 2 HAVING count(*) > 1) d`,
    );
    expect(dups!.n).toBe(0);

    // Running again commits nothing: completed, and rows already carry committed_at.
    const zero = {
      created: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
      salaryChangesApplied: 0,
    };
    expect(await service.commitBatch(batch.id)).toEqual(zero);
    await testSequelize.query(
      "UPDATE employee_import_batches SET status = 'PROCESSING' WHERE id = :id",
      { replacements: { id: batch.id } },
    );
    expect(await service.commitBatch(batch.id)).toEqual(zero);
    expect(await counts()).toEqual(expected);
  });

  it('double confirm: the second is 409 INVALID_STATE and only one commit job exists', async () => {
    const batch = await validated();
    const first = await confirm(batch, { mode: 'UPSERT' });
    expect(first.status).toBe(202);
    const second = await confirm({ id: batch.id, version: batch.version + 1 }, { mode: 'UPSERT' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('INVALID_STATE');
    // Read as the app role: pg-boss tables are not granted to the migrator.
    const [jobs] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${PGBOSS_SCHEMA}.job
       WHERE name = :name AND data->>'batchId' = :id AND data->>'step' = 'commit'`,
      { replacements: { name: QUEUES.employeeImport, id: batch.id }, type: QueryTypes.SELECT },
    );
    expect(jobs!.n).toBe(1);
    const [audit] = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit.audit_logs WHERE action = 'import.confirmed' AND correlation_id = :id",
      { id: batch.id },
    );
    expect(audit!.n).toBe(1);
  });

  it('sensitive groups require a reason of at least 10 characters (400)', async () => {
    const batch = await validated();
    const none = await confirm(batch, { mode: 'UPSERT', sensitiveGroups: ['salary'] });
    expect(none.status).toBe(400);
    const short = await confirm(batch, {
      mode: 'UPSERT',
      sensitiveGroups: ['govIds'],
      reason: 'short',
    });
    expect(short.status).toBe(400);
    const noAck = await call(app, hr, 'POST', `${BASE}/${batch.id}/confirm`, {
      mode: 'UPSERT',
      version: batch.version,
    });
    expect(noAck.status).toBe(400);
    expect((await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch.status).toBe('VALIDATED');
  });
});

/** Uploads a CSV (ISO dates), validates, confirms and commits it; returns rows and totals. */
async function commitCsv(
  csv: string,
  body: { mode: string; sensitiveGroups?: string[]; reason?: string },
) {
  const batch = await validated(Buffer.from(csv, 'utf8'), 'update.csv', 'ISO');
  const before = await allRows(batch.id);
  const res = await confirm(batch, body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  await createImportsService({ storage: env.storage }).commitBatch(batch.id);
  const done = (await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch;
  return {
    batchId: batch.id,
    before,
    after: await allRows(batch.id),
    totals: done.stats.committed,
  };
}

describe('employee import commit: dated groups and sensitive groups', () => {
  it('re-importing the baseline with its old effective dates and no changes is not INVALID', async () => {
    const header =
      'Employee Number,Branch,Department,Position,Employment Type,Employment Status,Effective Date,Salary Type,Salary Rate,Salary Effective Date\n';
    const lines = [
      ['0901', 'SUP', '25000'],
      ['0902', 'SUP', '30000'],
      ['0903', 'SUP', '20000'],
      ['0904', 'HRO', '22000'],
      ['0905', 'SUP', '21000'],
    ].map(
      ([no, pos, rate]) =>
        `${no},BR-A,DEP-ADM,${pos},REG,ACTIVE,2025-06-01,MONTHLY,${rate},2025-06-01`,
    );
    const before = await counts();
    const { before: rows, totals } = await commitCsv(header + lines.join('\n') + '\n', {
      mode: 'UPSERT',
      sensitiveGroups: ['salary', 'status'],
      reason: REASON,
    });
    for (const r of rows.values()) {
      expect(r, JSON.stringify(r)).toMatchObject({ status: 'VALID', action: 'NONE', issues: [] });
    }
    expect(totals).toMatchObject({ unchanged: 5, updated: 0, failed: 0 });
    expect(await counts()).toEqual(before);
  });

  it('a partial assignment change commits the latest (future) row plus the given field', async () => {
    // 0960: SUP today, ACC recorded from 2027-03-01; the row changes only the department.
    const service = createEmployeesService();
    const meta = { correlationId: 'future-row' };
    const org = baseline.org;
    const assignment = {
      branchId: org['BR-A']!,
      departmentId: org['DEP-ADM']!,
      employmentTypeId: org.REG!,
    };
    const rec = await service.create(
      hr.id,
      {
        employeeNo: '0960',
        lastName: 'Future',
        firstName: 'Sample',
        dateHired: '2026-01-01',
        employment: { ...assignment, positionId: org.SUP! },
        status: 'ACTIVE',
        salary: { salaryType: 'MONTHLY', baseRate: '25000.00', isMinimumWageEarner: false },
      },
      meta,
    );
    await service.changeEmployment(
      hr.id,
      rec.id,
      {
        ...assignment,
        positionId: org.ACC!,
        validFrom: '2027-03-01',
        reason: 'Scheduled promotion',
      },
      meta,
    );
    const { before, totals } = await commitCsv(
      'Employee Number,Department,Effective Date\n0960,DEP-OPS,2027-04-01\n',
      { mode: 'UPDATE_ONLY' },
    );
    expect(before.get(1)!.diff).toEqual([{ field: 'department', from: 'DEP-ADM', to: 'DEP-OPS' }]);
    expect(totals).toMatchObject({ updated: 1, failed: 0 });
    const rows = await q<Record<string, string>>(
      `SELECT h.valid_from::text, d.code AS department, p.code AS position
       FROM employment_history h JOIN departments d ON d.id = h.department_id
       JOIN positions p ON p.id = h.position_id WHERE h.employee_id = :id ORDER BY h.valid_from`,
      { id: rec.id },
    );
    expect(rows.at(-1)).toEqual({
      valid_from: '2027-04-01',
      department: 'DEP-OPS',
      position: 'ACC',
    });
  });

  it('status and gov ID groups apply only when ticked, audited with the reason (F18)', async () => {
    const csv =
      'Employee Number,Employment Status,Effective Date,SSS Number\n' +
      '0903,ON_LEAVE,2027-02-01,\n' +
      '0905,,,11-2222333-4\n';
    const skipped = await commitCsv(csv, { mode: 'UPSERT' });
    expect(skipped.totals).toMatchObject({ updated: 0, unchanged: 2 });
    for (const r of skipped.after.values()) {
      expect(r.issues.map((i) => i.code)).toEqual(['SENSITIVE_SKIPPED']);
    }

    const applied = await commitCsv(csv, {
      mode: 'UPSERT',
      sensitiveGroups: ['status', 'govIds'],
      reason: 'Leave and SSS correction',
    });
    expect(applied.totals).toMatchObject({ updated: 2, failed: 0 });
    const audits = await q<{ action: string; reason: string; after: string }>(
      `SELECT action, reason, after::text FROM audit.audit_logs
       WHERE correlation_id = :id AND action IN ('status.changed', 'gov_ids.changed') ORDER BY id`,
      { id: applied.batchId },
    );
    expect(audits.map((a) => [a.action, a.reason])).toEqual([
      ['status.changed', 'Leave and SSS correction'],
      ['gov_ids.changed', 'Leave and SSS correction'],
    ]);
    expect(audits[1]!.after).not.toContain('1122223334');
    const [gov] = await q<{ sss_last4: string }>(
      'SELECT sss_last4 FROM employee_gov_ids WHERE employee_id = :id',
      { id: baseline.employees['0905'] },
    );
    expect(gov!.sss_last4).toBe('3334');
  });

  it('a new hire salary starts at Date Hired when blank; before the hire is INVALID', async () => {
    const header =
      'Employee Number,Last Name,First Name,Branch,Department,Position,Employment Type,' +
      'Employment Status,Date Hired,Salary Type,Salary Rate,Salary Effective Date\n';
    const row = (no: string, sed: string) =>
      `${no},Sample,Hire${no},BR-A,DEP-ADM,SUP,REG,ACTIVE,2026-03-01,MONTHLY,20000,${sed}\n`;
    const { before, totals } = await commitCsv(
      header + row('0981', '') + row('0982', '2026-02-28') + row('0983', '2026-06-01'),
      { mode: 'CREATE_ONLY' },
    );
    expect(before.get(1)).toMatchObject({ status: 'VALID', issues: [] });
    expect(before.get(2)).toMatchObject({
      status: 'INVALID',
      issues: [
        {
          code: 'SALARY_BEFORE_HIRE',
          field: 'salaryEffectiveDate',
          message: 'Salary Effective Date is earlier than Date Hired',
        },
      ],
    });
    expect(before.get(3)).toMatchObject({ status: 'VALID', issues: [] });
    expect(totals).toMatchObject({ created: 2, failed: 0 });
    expect((await salaryRows('0981')).map((r) => r.valid_from)).toEqual(['2026-03-01']);
    // Later than the hire is allowed (only current pay is known); no history before it.
    expect((await salaryRows('0983')).map((r) => r.valid_from)).toEqual(['2026-06-01']);
    expect(await salaryRows('0982')).toEqual([]);
  });

  it('an org record archived between validation and commit fails only the rows that use it', async () => {
    const batch = await validated(
      Buffer.from(
        'Employee Number,Last Name,First Name,Branch,Department,Position,Employment Type,' +
          'Employment Status,Date Hired,Effective Date,Salary Type,Salary Rate,Mobile\n' +
          '0971,Sample,Archived,BR-B,DEP-ADM,SUP,REG,ACTIVE,2026-02-01,,MONTHLY,20000,\n' +
          '0902,,,BR-B,,,,,,2027-01-01,,,\n' +
          '0903,,,,,,,,,,,,09181112244\n',
        'utf8',
      ),
      'archived.csv',
      'ISO',
    );
    const res = await confirm(batch, { mode: 'UPSERT' });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await testSequelize.query("UPDATE branches SET archived_at = now() WHERE code = 'BR-B'");
    try {
      await createImportsService({ storage: env.storage }).commitBatch(batch.id);
    } finally {
      await testSequelize.query("UPDATE branches SET archived_at = NULL WHERE code = 'BR-B'");
    }
    const done = (await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch;
    expect(done.stats.committed).toMatchObject({ created: 0, updated: 1, failed: 2 });
    const rows = await allRows(batch.id);
    for (const r of [1, 2]) {
      expect(rows.get(r)).toMatchObject({ status: 'INVALID' });
      expect(rows.get(r)!.issues.at(-1)).toEqual({
        code: 'UNKNOWN_REFERENCE',
        field: 'branch',
        message: 'Branch was archived after validation; choose a live record and re-import',
      });
    }
    expect(rows.get(3)).toMatchObject({ status: 'VALID', action: 'UPDATE' });
    const [n] = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM employees WHERE employee_no = '0971'",
    );
    expect(n!.n).toBe(0);
  });

  it('a manual edit concurrent with a commit chunk on the same employee does not deadlock', async () => {
    // Row 1 creates (its audit takes the audit-chain lock), row 2 updates 0901.
    const batch = await validated(
      Buffer.from(
        'Employee Number,Last Name,First Name,Branch,Department,Position,Employment Type,' +
          'Employment Status,Date Hired,Salary Type,Salary Rate,Mobile\n' +
          '0970,Sample,Concurrent,BR-A,DEP-ADM,SUP,REG,ACTIVE,2026-02-01,MONTHLY,20000,\n' +
          '0901,,,,,,,,,,,09181112233\n',
        'utf8',
      ),
      'race.csv',
      'ISO',
    );
    const res = await confirm(batch, { mode: 'UPSERT' });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const id0901 = baseline.employees['0901']!;
    const [mark] = await q<{ id: string }>(
      'SELECT coalesce(max(id), 0)::text AS id FROM audit.audit_logs',
    );

    /** Waits until `n` backends are blocked on a lock (pg_locks: visible without superuser). */
    async function lockWaiters(n: number) {
      for (let i = 0; i < 200; i += 1) {
        const [row] = await q<{ n: number }>(
          'SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted',
        );
        if (row!.n >= n) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`expected ${n} lock waiters`);
    }

    // Hold 0901 so both sides queue on it: the manual edit first, then the commit chunk. When
    // the hold ends, the manual edit gets 0901 and then wants the audit lock. Before the fix the
    // chunk already held the audit lock (row 1) while waiting for 0901: a deadlock (40P01).
    const hold = await testSequelize.transaction();
    try {
      await testSequelize.query('SELECT id FROM employees WHERE id = :id FOR UPDATE', {
        replacements: { id: id0901 },
        transaction: hold,
      });
      const manual = call(app, hr, 'POST', `/api/v1/employees/${id0901}/salary`, {
        salaryType: 'MONTHLY',
        baseRate: '26500.00',
        validFrom: '2027-05-01',
        reason: 'Manual raise during import',
      }).then((r) => r);
      await lockWaiters(1);
      const commit = createImportsService({ storage: env.storage }).commitBatch(batch.id);
      await lockWaiters(2);
      await hold.rollback();

      const [manualRes, committed] = await Promise.all([manual, commit]);
      expect(manualRes.status, JSON.stringify(manualRes.body)).toBe(200);
      expect(committed).toMatchObject({ created: 1, updated: 1, failed: 0 });
    } catch (err) {
      if (!(hold as unknown as { finished?: string }).finished) await hold.rollback();
      throw err;
    }

    const audits = await q<{ action: string; correlation_id: string }>(
      `SELECT action, correlation_id FROM audit.audit_logs
       WHERE id > :mark AND action NOT LIKE 'import.%' ORDER BY id`,
      { mark: mark!.id },
    );
    const ofBatch = audits.filter((a) => a.correlation_id === batch.id).map((a) => a.action);
    expect(ofBatch.sort()).toEqual(['employee.created', 'employee.updated']);
    const manualAudits = audits.filter((a) => a.correlation_id !== batch.id).map((a) => a.action);
    expect(manualAudits).toEqual(['salary.created']);
    expect((await salaryRows('0901')).map((r) => r.base_rate)).toEqual(['25000.00', '26500.00']);
  }, 30_000);

  it('a change dated before a newer history row fails that row only (EFFECTIVE_DATE_CONFLICT)', async () => {
    const batch = await validated(
      Buffer.from(
        'Employee Number,Salary Rate,Salary Effective Date,Mobile\n' +
          '0901,27000,2027-02-01,\n' +
          '0903,,,09181112222\n',
        'utf8',
      ),
      'update.csv',
      'ISO',
    );
    // A newer salary row lands after validation.
    await createEmployeesService().changeSalary(
      hr.id,
      baseline.employees['0901']!,
      {
        salaryType: 'MONTHLY',
        baseRate: '28000.00',
        validFrom: '2027-03-01',
        reason: 'Raise ahead of import',
      },
      { correlationId: 'race' },
    );
    const res = await confirm(batch, {
      mode: 'UPSERT',
      sensitiveGroups: ['salary'],
      reason: REASON,
    });
    expect(res.status).toBe(202);
    await createImportsService({ storage: env.storage }).commitBatch(batch.id);
    const done = (await call(app, hr, 'GET', `${BASE}/${batch.id}`)).body.batch;
    expect(done.stats.committed).toMatchObject({ updated: 1, failed: 1 });
    const rows = await allRows(batch.id);
    expect(rows.get(1)).toMatchObject({ status: 'INVALID' });
    expect(rows.get(1)!.issues.at(-1)).toMatchObject({
      code: 'EFFECTIVE_DATE_CONFLICT',
      field: 'salaryEffectiveDate',
    });
    expect(rows.get(2)).toMatchObject({ status: 'VALID', action: 'UPDATE' });
    expect((await salaryRows('0901')).map((r) => r.base_rate)).toEqual(['25000.00', '28000.00']);
    expect(done.hasErrorReport).toBe(true);
  });
});
