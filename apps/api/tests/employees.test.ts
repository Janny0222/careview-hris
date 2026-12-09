import type { PermissionKey } from '@careview/shared';
import type { Express } from 'express';
import { ForeignKeyConstraintError } from 'sequelize';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { employeesService, toEmployeeDto } from '../src/modules/employees/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { conflictOnUnique } from '../src/modules/users/users.service.ts';
import { actorWith, call, createUser, sessionFor, type Actor } from './setup/actors.ts';
import { resetDb, resetSettings, testSequelize } from './setup/db.ts';
import { clearEmployees, createOrgFixture, type OrgFixture } from './setup/employees.ts';

let app: Express;
let admin: Actor;
let payroll: Actor;
let bookkeeper: Actor;
let fx: OrgFixture;

const SSS = '3412345678';
const PHILHEALTH = '123456789012';
const PAGIBIG = '987654321098';
const TIN = '123456789000';

/** The employee DTO as JSON; fields the tests read are typed, the rest stay unknown. */
interface EmployeeJson extends Record<string, unknown> {
  id: string;
  employeeNo: string;
  version: number;
  govIds: Record<string, unknown>;
}

const payload = (over: Record<string, unknown> = {}) => ({
  employeeNo: ' 0007 ',
  lastName: 'Villanueva',
  firstName: 'Ana',
  middleName: 'Reyes',
  birthDate: '1990-05-01',
  address: '1 Sample Street, Test City',
  companyEmail: 'ana.sample@example.test',
  dateHired: '2024-01-15',
  employment: {
    branchId: fx.branchId,
    departmentId: fx.departmentId,
    positionId: fx.positionId,
    employmentTypeId: fx.employmentTypeId,
  },
  status: 'ACTIVE',
  salary: { salaryType: 'MONTHLY', baseRate: '25000.00', isMinimumWageEarner: false },
  govIds: { sss: '34-1234567-8', philhealth: PHILHEALTH, pagibig: PAGIBIG, tin: '123-456-789-000' },
  ...over,
});

/** Creates the fixture employee through the API; returns the response DTO (untyped JSON). */
async function createEmployee(over: Record<string, unknown> = {}) {
  const res = await call(app, admin, 'POST', '/api/v1/employees', payload(over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.employee as EmployeeJson;
}

interface AuditRow extends Record<string, unknown> {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

async function auditRows(action: string): Promise<AuditRow[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as AuditRow[];
}

async function count(table: string, employeeId: string): Promise<number> {
  const [rows] = await testSequelize.query(
    `SELECT count(*)::int AS n FROM ${table} WHERE employee_id = :employeeId`,
    { replacements: { employeeId } },
  );
  return (rows as { n: number }[])[0]!.n;
}

/** Every plaintext ID the fixture uses; none may appear in a response or an audit row. */
function expectNoPlaintext(text: string): void {
  for (const v of [SSS, PHILHEALTH, PAGIBIG, TIN, '0012345678']) expect(text).not.toContain(v);
}

beforeAll(async () => {
  await resetDb();
  await resetSettings();
  rbacService.clearCache();
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
  payroll = await actorWith(['PAYROLL_OFFICER']);
  bookkeeper = await actorWith(['BOOKKEEPER']);
  fx = await createOrgFixture();
});

beforeEach(async () => {
  await clearEmployees();
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

// Every test's mutations leave an intact hash chain.
afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

/** Puts employee.numberPattern back to its seeded value (resetSettings needs no org rows). */
async function resetNumberPattern(): Promise<void> {
  await testSequelize.query(
    `UPDATE system_settings SET value = to_jsonb(''::text), version = 1
     WHERE key = 'employee.numberPattern'`,
  );
}

afterAll(async () => {
  await testSequelize.query(
    'TRUNCATE employees, branches, departments, positions RESTART IDENTITY CASCADE',
  );
  await resetSettings();
  await testSequelize.close();
});

describe('create', () => {
  it('create stores leading zeros and the starting history', async () => {
    const emp = await createEmployee();
    expect(emp.employeeNo).toBe('0007');
    expect(await count('employment_history', emp.id)).toBe(1);
    expect(await count('employee_status_history', emp.id)).toBe(1);
    expect(await count('salary_history', emp.id)).toBe(1);
    expect(emp).toMatchObject({
      status: 'ACTIVE',
      employment: { branch: { id: fx.branchId }, validFrom: '2024-01-15' },
      currentSalary: { salaryType: 'MONTHLY', baseRate: '25000.00', isMinimumWageEarner: false },
    });
    const [created] = await auditRows('employee.created');
    expect(created).toMatchObject({ resource_type: 'employee', resource_id: emp.id });
  });

  it('gov ids encrypted, masked in the DTO, redacted in the audit row', async () => {
    const res = await call(app, admin, 'POST', '/api/v1/employees', payload());
    expect(res.status).toBe(201);
    const emp = res.body.employee;
    const [rows] = await testSequelize.query(
      'SELECT sss_enc, sss_hash, sss_last4 FROM employee_gov_ids WHERE employee_id = :id',
      { replacements: { id: emp.id } },
    );
    const row = (rows as { sss_enc: Buffer; sss_hash: string; sss_last4: string }[])[0]!;
    expect(row.sss_enc.includes(Buffer.from(SSS))).toBe(false);
    expect(row.sss_last4).toBe('5678');
    expect(emp.govIds).toEqual({
      sss: { last4: '5678' },
      philhealth: { last4: '9012' },
      pagibig: { last4: '1098' },
      tin: { last4: '9000' },
    });
    expectNoPlaintext(JSON.stringify(res.body));

    const [audit] = await auditRows('employee.created');
    expect(audit!.after.govIds).toMatchObject({
      sss_enc: '[REDACTED]',
      sss_hash: '[REDACTED]',
      sss_last4: '5678',
      tin_enc: '[REDACTED]',
      tin_hash: '[REDACTED]',
    });
    const stored = JSON.stringify(audit);
    expectNoPlaintext(stored);
    expect(stored).not.toContain(row.sss_hash);
  });

  it('duplicate employee number, company email or gov ID is 409 CONFLICT with the field', async () => {
    await createEmployee();
    const dupNo = await call(
      app,
      admin,
      'POST',
      '/api/v1/employees',
      payload({
        employeeNo: '0007',
        companyEmail: 'other@example.test',
        govIds: undefined,
      }),
    );
    expect(dupNo.status).toBe(409);
    expect(dupNo.body.error).toMatchObject({ code: 'CONFLICT', details: { field: 'employeeNo' } });

    const dupEmail = await call(
      app,
      admin,
      'POST',
      '/api/v1/employees',
      payload({
        employeeNo: '0008',
        companyEmail: 'ANA.SAMPLE@example.test',
        govIds: undefined,
      }),
    );
    expect(dupEmail.status).toBe(409);
    expect(dupEmail.body.error.details).toEqual({ field: 'companyEmail' });

    const dupSss = await call(
      app,
      admin,
      'POST',
      '/api/v1/employees',
      payload({
        employeeNo: '0009',
        companyEmail: 'third@example.test',
        govIds: { sss: SSS },
      }),
    );
    expect(dupSss.status).toBe(409);
    expect(dupSss.body.error.details).toEqual({ field: 'sss' });
  });

  it('rejects an archived or unknown organization reference', async () => {
    const res = await call(
      app,
      admin,
      'POST',
      '/api/v1/employees',
      payload({
        employment: { ...payload().employment, branchId: '0190a000-0000-7000-8000-000000000001' },
      }),
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { field: 'employment.branchId' },
    });
  });

  it('money travels as a string and must be a positive amount with 2 decimals', async () => {
    for (const baseRate of [25000, '25000.123', '0', 'abc']) {
      const res = await call(
        app,
        admin,
        'POST',
        '/api/v1/employees',
        payload({
          salary: { salaryType: 'MONTHLY', baseRate, isMinimumWageEarner: false },
        }),
      );
      expect(res.status, String(baseRate)).toBe(400);
    }
  });
});

describe('employee.numberPattern', () => {
  async function setPattern(value: string) {
    const [rows] = await testSequelize.query(
      "SELECT version FROM system_settings WHERE key = 'employee.numberPattern'",
    );
    const version = (rows as { version: number }[])[0]!.version;
    return call(app, admin, 'PUT', '/api/v1/settings/employee.numberPattern', { value, version });
  }

  afterEach(resetNumberPattern);

  it('a number that fails the pattern is 400 with field employeeNo', async () => {
    expect((await setPattern('^\\d{4}$')).status).toBe(200);
    const bad = await call(app, admin, 'POST', '/api/v1/employees', payload({ employeeNo: 'A1' }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { field: 'employeeNo' },
    });
    await createEmployee(); // '0007' matches
  });

  it('a pattern that only compiles inside the anchors is rejected by settings', async () => {
    const res = await setPattern('a)|(b');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('a stored pattern that escapes the anchors is never applied', async () => {
    // Written behind the API's back, as an older release could have done.
    await testSequelize.query(
      `UPDATE system_settings SET value = to_jsonb('a)|(b'::text) WHERE key = 'employee.numberPattern'`,
    );
    // Wrapped, the pattern would accept anything ending in "b".
    const res = await call(
      app,
      admin,
      'POST',
      '/api/v1/employees',
      payload({ employeeNo: 'XYZB' }),
    );
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INVALID_STATE');
  });
});

describe('read access and masking', () => {
  it('payroll officer reveals with reason; the audit row has no value', async () => {
    const emp = await createEmployee();
    const noReason = await call(app, payroll, 'POST', `/api/v1/employees/${emp.id}/reveal`, {
      field: 'sss',
    });
    expect(noReason.status).toBe(400);

    const res = await call(app, payroll, 'POST', `/api/v1/employees/${emp.id}/reveal`, {
      field: 'sss',
      reason: 'Verifying SSS contribution posting',
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ value: SSS });

    const [audit] = await auditRows('employee.sensitive_revealed');
    expect(audit).toMatchObject({
      actor_user_id: payroll.id,
      resource_id: emp.id,
      reason: 'Verifying SSS contribution posting',
      after: { field: 'sss' },
    });
    expect(JSON.stringify(audit)).not.toContain(SSS);
  });

  it('bookkeeper gets 403 on the record; the directory rows carry only directory fields', async () => {
    const emp = await createEmployee();
    const one = await call(app, bookkeeper, 'GET', `/api/v1/employees/${emp.id}`);
    expect(one.status).toBe(403);

    const list = await call(app, bookkeeper, 'GET', '/api/v1/employees');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    // The exact key set: nothing sensitive can slip into a directory row.
    expect(Object.keys(list.body.data[0]).sort()).toEqual([
      'branch',
      'companyEmail',
      'dateHired',
      'department',
      'employeeNo',
      'employmentType',
      'id',
      'name',
      'position',
      'status',
    ]);
    expect(list.body.data[0]).toMatchObject({
      employeeNo: '0007',
      name: 'Villanueva, Ana Reyes',
      status: 'ACTIVE',
      branch: { id: fx.branchId, name: 'Branch TB1' },
    });
  });

  it('the DTO withholds birthDate, address and currentSalary without employee:read:sensitive', async () => {
    const emp = await createEmployee();
    // The full record does carry them (so the absence below is not vacuous).
    expect(emp).toMatchObject({
      birthDate: '1990-05-01',
      address: '1 Sample Street, Test City',
      currentSalary: { baseRate: '25000.00' },
    });
    const record = await employeesService.get(emp.id);
    const withoutSensitive = toEmployeeDto(record, new Set<PermissionKey>(['employee:read:all']));
    expect(withoutSensitive).not.toHaveProperty('birthDate');
    expect(withoutSensitive).not.toHaveProperty('address');
    expect(withoutSensitive).not.toHaveProperty('currentSalary');
    expect(withoutSensitive.govIds.sss).toEqual({ last4: '5678' });
  });

  it('search by number and name, filter by branch, and bound pageSize', async () => {
    const ana = await createEmployee();
    await createEmployee({
      employeeNo: 'X-100',
      lastName: 'Santos',
      firstName: 'Ben',
      companyEmail: 'ben.sample@example.test',
      govIds: undefined,
      employment: { ...payload().employment, branchId: fx.otherBranchId },
    });
    for (const q of ['0007', 'villa']) {
      const res = await call(app, payroll, 'GET', `/api/v1/employees?q=${q}`);
      expect(res.status).toBe(200);
      expect(
        res.body.data.map((r: { id: string }) => r.id),
        q,
      ).toEqual([ana.id]);
    }
    const byBranch = await call(app, payroll, 'GET', `/api/v1/employees?branchId=${fx.branchId}`);
    expect(byBranch.body.data.map((r: { id: string }) => r.id)).toEqual([ana.id]);
    expect(byBranch.body.meta).toEqual({ page: 1, pageSize: 25, total: 1 });

    const sorted = await call(app, payroll, 'GET', '/api/v1/employees?sort=lastName');
    expect(sorted.body.data.map((r: { employeeNo: string }) => r.employeeNo)).toEqual([
      'X-100',
      '0007',
    ]);
    const tooBig = await call(app, payroll, 'GET', '/api/v1/employees?pageSize=101');
    expect(tooBig.status).toBe(400);
  });

  it('archived employees leave the directory unless asked for', async () => {
    const emp = await createEmployee();
    const res = await call(app, admin, 'POST', `/api/v1/employees/${emp.id}/archive`, {
      reason: 'Duplicate record created in error',
      version: emp.version,
    });
    expect(res.status).toBe(200);
    expect(res.body.employee.archivedAt).not.toBeNull();
    expect((await call(app, payroll, 'GET', '/api/v1/employees')).body.data).toHaveLength(0);
    const all = await call(app, payroll, 'GET', '/api/v1/employees?includeArchived=true');
    expect(all.body.data).toHaveLength(1);
    expect(await auditRows('employee.archived')).toHaveLength(1);
    // An archived record is read-only.
    const edit = await call(app, admin, 'PATCH', `/api/v1/employees/${emp.id}`, {
      mobile: '09170000003',
      version: res.body.employee.version,
    });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('INVALID_STATE');
  });
});

describe('changes', () => {
  it('stale version is 409 VERSION_CONFLICT', async () => {
    const emp = await createEmployee();
    const first = await call(app, admin, 'PATCH', `/api/v1/employees/${emp.id}`, {
      mobile: '09170000001',
      version: emp.version,
    });
    expect(first.status).toBe(200);
    expect(first.body.employee).toMatchObject({ mobile: '09170000001', version: emp.version + 1 });
    const stale = await call(app, admin, 'PATCH', `/api/v1/employees/${emp.id}`, {
      mobile: '09170000002',
      version: emp.version,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const [audit] = await auditRows('employee.updated');
    expect(audit).toMatchObject({ before: { mobile: null }, after: { mobile: '09170000001' } });
  });

  it('salary change requires a reason; same date corrects; earlier date is 409', async () => {
    const emp = await createEmployee();
    const url = `/api/v1/employees/${emp.id}/salary`;
    const body = { salaryType: 'MONTHLY', baseRate: '27000.00', validFrom: '2025-01-01' };
    expect((await call(app, admin, 'POST', url, body)).status).toBe(400);

    const reason = 'Annual merit increase 2025';
    const created = await call(app, admin, 'POST', url, { ...body, reason });
    expect(created.status).toBe(200);
    expect(created.body.kind).toBe('inserted');
    expect(created.body.employee.currentSalary.baseRate).toBe('27000.00');

    const corrected = await call(app, admin, 'POST', url, { ...body, baseRate: '27500', reason });
    expect(corrected.body.kind).toBe('corrected');

    const backdated = await call(app, admin, 'POST', url, {
      ...body,
      validFrom: '2023-01-01',
      reason,
    });
    expect(backdated.status).toBe(409);
    expect(backdated.body.error.code).toBe('EFFECTIVE_DATE_CONFLICT');

    expect(await auditRows('salary.created')).toHaveLength(1);
    const [corr] = await auditRows('salary.corrected');
    expect(corr).toMatchObject({
      reason,
      before: { base_rate: '27000.00' },
      after: { base_rate: '27500.00' },
    });

    const history = await call(app, payroll, 'GET', `/api/v1/employees/${emp.id}/salary-history`);
    expect(history.status).toBe(200);
    expect(history.body.data.map((r: { baseRate: string }) => r.baseRate)).toEqual([
      '27500.00',
      '25000.00',
    ]);
    const bk = await call(app, bookkeeper, 'GET', `/api/v1/employees/${emp.id}/salary-history`);
    expect(bk.status).toBe(403);
  });

  it('a salary change that omits isMinimumWageEarner keeps the current flag', async () => {
    const emp = await createEmployee({
      salary: { salaryType: 'DAILY', baseRate: '645.00', isMinimumWageEarner: true },
    });
    const res = await call(app, admin, 'POST', `/api/v1/employees/${emp.id}/salary`, {
      salaryType: 'DAILY',
      baseRate: '695.00',
      validFrom: '2025-07-01',
      reason: 'Regional wage order adjustment',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.kind).toBe('inserted');
    expect(res.body.employee.currentSalary).toMatchObject({
      baseRate: '695.00',
      isMinimumWageEarner: true,
    });
    // Sending the flag explicitly still changes it.
    const off = await call(app, admin, 'POST', `/api/v1/employees/${emp.id}/salary`, {
      salaryType: 'DAILY',
      baseRate: '695.00',
      isMinimumWageEarner: false,
      validFrom: '2025-07-01',
      reason: 'Regional wage order adjustment',
    });
    expect(off.body.kind).toBe('corrected');
    expect(off.body.employee.currentSalary.isMinimumWageEarner).toBe(false);
  });

  it('employment and status changes are dated and audited; history lists typed events', async () => {
    const emp = await createEmployee();
    const transfer = await call(app, admin, 'POST', `/api/v1/employees/${emp.id}/employment`, {
      ...payload().employment,
      branchId: fx.otherBranchId,
      validFrom: '2024-06-01',
      reason: 'Transfer to the second branch',
    });
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);
    expect(transfer.body.employee.employment.branch.id).toBe(fx.otherBranchId);

    const status = await call(app, admin, 'POST', `/api/v1/employees/${emp.id}/status`, {
      status: 'ON_LEAVE',
      validFrom: '2024-09-01',
      reason: 'Approved extended leave',
    });
    expect(status.status).toBe(200);
    expect(status.body.employee.status).toBe('ON_LEAVE');
    expect(await auditRows('employment.changed')).toHaveLength(1);
    expect(await auditRows('status.changed')).toHaveLength(1);

    const history = await call(app, admin, 'GET', `/api/v1/employees/${emp.id}/history`);
    expect(history.status).toBe(200);
    const types = history.body.data.map(
      (e: { type: string; date: string }) => `${e.date} ${e.type}`,
    );
    expect(types).toEqual([
      '2024-01-15 HIRED',
      '2024-01-15 SALARY',
      '2024-06-01 TRANSFER',
      '2024-09-01 STATUS',
    ]);
    const transferEvent = history.body.data.find((e: { type: string }) => e.type === 'TRANSFER');
    expect(transferEvent).toMatchObject({
      from: { branch: { id: fx.branchId } },
      to: { branch: { id: fx.otherBranchId } },
      reason: 'Transfer to the second branch',
    });

    // Without employee:read:sensitive the SALARY events are left out.
    const plain = await employeesService.history(
      emp.id,
      new Set<PermissionKey>(['employee:read:all']),
    );
    expect(plain.map((e) => e.type)).toEqual(['HIRED', 'TRANSFER', 'STATUS']);
  });

  it('gov IDs and bank account changes need a reason and audit masked values only', async () => {
    const emp = await createEmployee({ govIds: undefined });
    const govUrl = `/api/v1/employees/${emp.id}/gov-ids`;
    expect((await call(app, admin, 'PUT', govUrl, { sss: SSS })).status).toBe(400);
    const gov = await call(app, admin, 'PUT', govUrl, {
      sss: SSS,
      tin: TIN,
      reason: 'Encoding IDs from the 201 file',
    });
    expect(gov.status).toBe(200);
    expect(gov.body.employee.govIds).toEqual({
      sss: { last4: '5678' },
      philhealth: null,
      pagibig: null,
      tin: { last4: '9000' },
    });
    const short = await call(app, admin, 'PUT', govUrl, {
      philhealth: '123',
      reason: 'Encoding IDs from the 201 file',
    });
    expect(short.status).toBe(400);

    const bankUrl = `/api/v1/employees/${emp.id}/bank-account`;
    const bank = await call(app, admin, 'PUT', bankUrl, {
      bankName: 'Sample Bank',
      accountName: 'Ana R. Villanueva',
      accountNo: '0012-3456-78',
      reason: 'Payroll account opened by HR',
    });
    expect(bank.status, JSON.stringify(bank.body)).toBe(200);
    expect(bank.body.employee.bankAccount).toEqual({ last4: '5678' });
    expectNoPlaintext(JSON.stringify(bank.body));

    const reveal = await call(app, admin, 'POST', `/api/v1/employees/${emp.id}/reveal`, {
      field: 'bankAccountNo',
      reason: 'Confirming payroll credit account',
    });
    expect(reveal.body).toEqual({ value: '0012345678' });
    const missing = await call(app, admin, 'POST', `/api/v1/employees/${emp.id}/reveal`, {
      field: 'pagibig',
      reason: 'Confirming the Pag-IBIG number',
    });
    expect(missing.status).toBe(404);

    const [govAudit] = await auditRows('gov_ids.changed');
    expect(govAudit).toMatchObject({
      reason: 'Encoding IDs from the 201 file',
      after: { sss_enc: '[REDACTED]', sss_hash: '[REDACTED]', sss_last4: '5678' },
    });
    const [bankAudit] = await auditRows('bank_account.changed');
    expect(bankAudit!.after).toMatchObject({
      account_no_enc: '[REDACTED]',
      account_no_last4: '5678',
      bank_name: 'Sample Bank',
    });
    expectNoPlaintext(JSON.stringify(govAudit));
    expectNoPlaintext(JSON.stringify(bankAudit));
  });
});

describe('/me/profile', () => {
  it('a linked employee user gets their own record with masked IDs and currentSalary', async () => {
    const other = await createEmployee();
    const own = await createEmployee({
      employeeNo: '0008',
      lastName: 'Santos',
      firstName: 'Ben',
      companyEmail: 'ben.sample@example.test',
      salary: { salaryType: 'MONTHLY', baseRate: '31000.00', isMinimumWageEarner: false },
      govIds: { sss: '0298765432' },
    });
    const user = await createUser(['EMPLOYEE']);
    await testSequelize.query('UPDATE users SET employee_id = :e WHERE id = :u', {
      replacements: { e: own.id, u: user.id },
    });
    const me = await sessionFor(user);
    const res = await call(app, me, 'GET', '/api/v1/me/profile');
    expect(res.status).toBe(200);
    // The linked (second) employee, never the first one.
    expect(res.body.employee.id).toBe(own.id);
    expect(res.body.employee.id).not.toBe(other.id);
    expect(res.body.employee).toMatchObject({
      employeeNo: '0008',
      govIds: { sss: { last4: '5432' } },
      currentSalary: { baseRate: '31000.00' },
    });
    expectNoPlaintext(JSON.stringify(res.body));
    expect(JSON.stringify(res.body)).not.toContain('0298765432');
    // An EMPLOYEE can't read other records.
    expect((await call(app, me, 'GET', `/api/v1/employees/${other.id}`)).status).toBe(403);
  });

  it('an unlinked user gets 404', async () => {
    const me = await actorWith(['EMPLOYEE']);
    const res = await call(app, me, 'GET', '/api/v1/me/profile');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('users.employee_id link errors', () => {
  it('maps only the users.employee_id foreign key to "Employee not found"', () => {
    const fk = (index: string) =>
      new ForeignKeyConstraintError({
        index,
        parent: Object.assign(new Error('fk'), { sql: '' }) as never,
      });
    expect(() => conflictOnUnique(fk('users_employee_id_fk'))).toThrow(
      expect.objectContaining({
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Employee not found',
      }),
    );
    const other = fk('some_other_fk');
    expect(() => conflictOnUnique(other)).toThrow(other);
  });
});
