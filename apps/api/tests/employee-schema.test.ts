import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sequelize } from '../src/db/sequelize.ts';
import { createMigrator } from '../src/db/migrator.ts';
import { redact } from '../src/modules/audit/redact.ts';
import { resetDb, resetSettings, testSequelize } from './setup/db.ts';

// Raw SQL runs as the app role (`sequelize`); fixtures and the down/up case use the owner.
const migratorUrl = process.env.DATABASE_URL_TEST_MIGRATOR as string;

let companyId: string;
let branchId: string;
let departmentId: string;
let positionId: string;
let employmentTypeId: string;

async function scalar<T>(q: string): Promise<T> {
  const [rows] = await testSequelize.query(q);
  return (rows as Record<string, T>[])[0]![Object.keys((rows as object[])[0]!)[0]!]!;
}

/** Runs a statement as the app role and returns the Postgres SQLSTATE it failed with, or null. */
async function sqlState(q: string, replacements: Record<string, unknown> = {}): Promise<string | null> {
  try {
    await sequelize.query(q, { replacements });
    return null;
  } catch (e) {
    const code = (e as { original?: { code?: string } }).original?.code;
    if (!code) throw e;
    return code;
  }
}

async function addEmployee(employeeNo: string): Promise<string> {
  const [rows] = await sequelize.query(
    `INSERT INTO employees (employee_no, last_name, first_name, company_id, date_hired)
     VALUES (:no, 'Dela Cruz', 'Test', :companyId, '2024-01-01') RETURNING id`,
    { replacements: { no: employeeNo, companyId } },
  );
  return (rows as { id: string }[])[0]!.id;
}

const salary = (employeeId: string, from: string, to: string | null, rate = '25000.00') =>
  sqlState(
    `INSERT INTO salary_history (employee_id, valid_from, valid_to, salary_type, base_rate)
     VALUES (:employeeId, :from, :to, 'MONTHLY', :rate)`,
    { employeeId, from, to, rate },
  );

const status = (employeeId: string, from: string, to: string | null) =>
  sqlState(
    `INSERT INTO employee_status_history (employee_id, status, valid_from, valid_to)
     VALUES (:employeeId, 'ACTIVE', :from, :to)`,
    { employeeId, from, to },
  );

const employment = (employeeId: string, from: string, to: string | null) =>
  sqlState(
    `INSERT INTO employment_history
       (employee_id, valid_from, valid_to, branch_id, department_id, position_id, employment_type_id)
     VALUES (:employeeId, :from, :to, :branchId, :departmentId, :positionId, :employmentTypeId)`,
    { employeeId, from, to, branchId, departmentId, positionId, employmentTypeId },
  );

beforeAll(async () => {
  await resetDb();
  await resetSettings();
  companyId = await scalar<string>('SELECT id FROM companies LIMIT 1');
  employmentTypeId = await scalar<string>('SELECT id FROM employment_types LIMIT 1');
});

beforeEach(async () => {
  await testSequelize.query(
    'TRUNCATE employees, branches, departments, positions RESTART IDENTITY CASCADE',
  );
  [branchId, departmentId, positionId] = await Promise.all([
    scalar<string>(
      `INSERT INTO branches (company_id, code, name) VALUES ('${companyId}', 'B1', 'Branch 1') RETURNING id`,
    ),
    scalar<string>(
      `INSERT INTO departments (company_id, code, name) VALUES ('${companyId}', 'D1', 'Dept 1') RETURNING id`,
    ),
    scalar<string>(`INSERT INTO positions (code, title) VALUES ('P1', 'Position 1') RETURNING id`),
  ]);
});

afterAll(async () => {
  await sequelize.close();
  await testSequelize.close();
});

describe('employees', () => {
  it('keeps leading zeros and enforces the employee_no format check', async () => {
    const id = await addEmployee('0007');
    const [rows] = await sequelize.query('SELECT employee_no FROM employees WHERE id = :id', {
      replacements: { id },
    });
    expect((rows as { employee_no: string }[])[0]!.employee_no).toBe('0007');
    expect(await addEmployee('0007').catch((e) => e.original.code)).toBe('23505');
    for (const bad of [' 0007', 'abc', '', 'X'.repeat(41)]) {
      const code = await sqlState(
        `INSERT INTO employees (employee_no, last_name, first_name, company_id, date_hired)
         VALUES (:no, 'L', 'F', :companyId, '2024-01-01')`,
        { no: bad, companyId },
      );
      expect(code, JSON.stringify(bad)).toBe('23514');
    }
  });

  it('company_email is unique case-insensitively', async () => {
    const a = await addEmployee('A1');
    const b = await addEmployee('A2');
    const set = (id: string, email: string) =>
      sqlState('UPDATE employees SET company_email = :email WHERE id = :id', { id, email });
    expect(await set(a, 'one@example.test')).toBeNull();
    expect(await set(b, 'ONE@example.test')).toBe('23505');
  });
});

describe('effective-dated history', () => {
  it('salary rows [2024-01-01, 2024-06-30] and [2024-07-01, NULL] coexist', async () => {
    const e = await addEmployee('S1');
    expect(await salary(e, '2024-01-01', '2024-06-30')).toBeNull();
    expect(await salary(e, '2024-07-01', null)).toBeNull();
  });

  it('overlapping or double open-ended salary rows fail with 23P01', async () => {
    const e = await addEmployee('S2');
    expect(await salary(e, '2024-01-01', '2024-06-30')).toBeNull();
    expect(await salary(e, '2024-07-01', null)).toBeNull();
    expect(await salary(e, '2024-06-01', null)).toBe('23P01');
    expect(await salary(e, '2025-01-01', null)).toBe('23P01');
    // A different employee is unaffected.
    expect(await salary(await addEmployee('S3'), '2024-06-01', null)).toBeNull();
  });

  it('employment_history and employee_status_history reject overlaps with 23P01', async () => {
    const e = await addEmployee('H1');
    for (const insert of [employment, status]) {
      expect(await insert(e, '2024-01-01', '2024-06-30')).toBeNull();
      expect(await insert(e, '2024-07-01', null)).toBeNull();
      expect(await insert(e, '2024-06-01', null)).toBe('23P01');
      expect(await insert(e, '2025-01-01', null)).toBe('23P01');
    }
  });

  it('rejects valid_to before valid_from, a zero rate, and bad enum values', async () => {
    const e = await addEmployee('C1');
    expect(await salary(e, '2024-02-01', '2024-01-01')).toBe('23514');
    expect(await salary(e, '2024-01-01', null, '0')).toBe('23514');
    expect(
      await sqlState(
        `INSERT INTO employee_status_history (employee_id, status, valid_from)
         VALUES (:e, 'GONE', '2024-01-01')`,
        { e },
      ),
    ).toBe('23514');
    expect(
      await sqlState(
        `INSERT INTO salary_history (employee_id, valid_from, salary_type, base_rate, source)
         VALUES (:e, '2024-01-01', 'MONTHLY', 1, 'WEB')`,
        { e },
      ),
    ).toBe('23514');
    expect(
      await sqlState(
        `INSERT INTO salary_history (employee_id, valid_from, salary_type, base_rate)
         VALUES (:e, '2024-01-01', 'WEEKLY', 1)`,
        { e },
      ),
    ).toBe('23514');
  });

  it('allows only one primary bank account per overlapping period', async () => {
    const e = await addEmployee('K1');
    const bank = (primary: boolean, from: string, to: string | null) =>
      sqlState(
        `INSERT INTO employee_bank_accounts
           (employee_id, bank_name, account_name, account_no_enc, account_no_last4, is_primary, valid_from, valid_to)
         VALUES (:e, 'Test Bank', 'Test Name', '\\x00', '1234', :primary, :from, :to)`,
        { e, primary, from, to },
      );
    expect(await bank(true, '2024-01-01', '2024-06-30')).toBeNull();
    expect(await bank(true, '2024-07-01', null)).toBeNull();
    expect(await bank(true, '2024-06-01', null)).toBe('23P01');
    // Non-primary accounts may overlap anything.
    expect(await bank(false, '2024-06-01', null)).toBeNull();
    expect(await bank(false, '2024-06-01', null)).toBeNull();
  });
});

describe('gov ids and users link', () => {
  it('rejects a duplicate blind index with 23505 but allows several NULLs', async () => {
    const a = await addEmployee('G1');
    const b = await addEmployee('G2');
    const c = await addEmployee('G3');
    const put = (id: string, hash: string | null) =>
      sqlState('INSERT INTO employee_gov_ids (employee_id, sss_hash) VALUES (:id, :hash)', {
        id,
        hash,
      });
    expect(await put(a, 'h-sss-1')).toBeNull();
    expect(await put(b, 'h-sss-1')).toBe('23505');
    expect(await put(b, null)).toBeNull();
    expect(await put(c, null)).toBeNull();
  });

  it('users.employee_id must reference an employee (23503)', async () => {
    const [rows] = await sequelize.query(
      `INSERT INTO users (email, password_hash) VALUES ('fk-test@example.test', 'x') RETURNING id`,
    );
    const userId = (rows as { id: string }[])[0]!.id;
    expect(
      await sqlState('UPDATE users SET employee_id = :e WHERE id = :u', {
        e: randomUUID(),
        u: userId,
      }),
    ).toBe('23503');
    const emp = await addEmployee('U1');
    expect(
      await sqlState('UPDATE users SET employee_id = :e WHERE id = :u', { e: emp, u: userId }),
    ).toBeNull();
  });
});

describe('audit redaction of employee columns', () => {
  it('masks blind indexes and ciphertext but keeps last4', () => {
    const row = {
      sssHash: 'abc',
      sss_hash: 'abc',
      tinEnc: 'x',
      account_no_enc: 'x',
      sssLast4: '1234',
      account_no_last4: '5678',
      employeeNo: '0007',
    };
    expect(redact(row)).toEqual({
      sssHash: '[REDACTED]',
      sss_hash: '[REDACTED]',
      tinEnc: '[REDACTED]',
      account_no_enc: '[REDACTED]',
      sssLast4: '1234',
      account_no_last4: '5678',
      employeeNo: '0007',
    });
  });
});

describe('migration 0013', () => {
  it('migrator.down to 0012 and back up succeeds', async () => {
    const migrator = createMigrator(migratorUrl);
    try {
      await migrator.down({ to: '0012-organization.ts' });
      const tables = await scalar<number>(
        `SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public' AND tablename IN
         ('employees','employee_gov_ids','employee_bank_accounts','employment_history','employee_status_history','salary_history')`,
      );
      expect(tables).toBe(0);
      await migrator.up();
      expect(await scalar<number>("SELECT count(*)::int FROM pg_tables WHERE tablename = 'salary_history'")).toBe(1);
    } finally {
      await migrator.up();
    }
  });
});
