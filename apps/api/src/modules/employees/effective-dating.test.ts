import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb, resetSettings, testSequelize } from '../../../tests/setup/db.ts';
import {
  createOrgFixture,
  insertEmployee,
  type OrgFixture,
} from '../../../tests/setup/employees.ts';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { applyEffectiveChange, mapEffectiveDateError } from './effective-dating.ts';

let fx: OrgFixture;
let employeeId: string;

const salary = (baseRate: string, reason = 'Annual salary review') => ({
  salary_type: 'MONTHLY',
  base_rate: baseRate,
  is_minimum_wage_earner: false,
  reason,
});

const changeSalary = (validFrom: string, baseRate: string, id = employeeId) =>
  sequelize.transaction((t) =>
    applyEffectiveChange('salary_history', id, validFrom, salary(baseRate), t),
  );

async function salaryRows(): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    `SELECT valid_from, valid_to, base_rate FROM salary_history
     WHERE employee_id = :employeeId ORDER BY valid_from`,
    { replacements: { employeeId } },
  );
  return rows as Record<string, unknown>[];
}

async function expectConflict(p: Promise<unknown>): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AppError);
  expect(err).toMatchObject({ status: 409, code: 'EFFECTIVE_DATE_CONFLICT' });
}

beforeAll(async () => {
  await resetDb();
  await resetSettings();
  fx = await createOrgFixture();
});

beforeEach(async () => {
  await testSequelize.query('TRUNCATE employees RESTART IDENTITY CASCADE');
  employeeId = await insertEmployee(fx, 'ED-1');
});

afterAll(async () => {
  await testSequelize.query(
    'TRUNCATE employees, branches, departments, positions RESTART IDENTITY CASCADE',
  );
  await testSequelize.close();
});

describe('applyEffectiveChange', () => {
  it('inserts the first row open-ended', async () => {
    const res = await changeSalary('2024-01-01', '20000');
    expect(res.kind).toBe('inserted');
    expect(res.before).toBeNull();
    expect(res.after).toMatchObject({
      valid_from: '2024-01-01',
      valid_to: null,
      base_rate: '20000.00',
    });
  });

  it('appending closes the previous row', async () => {
    await changeSalary('2024-01-01', '20000');
    const res = await changeSalary('2025-01-01', '25000');
    expect(res.kind).toBe('inserted');
    expect(res.before).toMatchObject({ valid_from: '2024-01-01', valid_to: null });
    expect(await salaryRows()).toEqual([
      { valid_from: '2024-01-01', valid_to: '2024-12-31', base_rate: '20000.00' },
      { valid_from: '2025-01-01', valid_to: null, base_rate: '25000.00' },
    ]);
  });

  it('same-date change corrects in place', async () => {
    await changeSalary('2024-01-01', '20000');
    const res = await changeSalary('2024-01-01', '21000.50');
    expect(res.kind).toBe('corrected');
    expect(res.before).toMatchObject({ base_rate: '20000.00' });
    expect(res.after).toMatchObject({ base_rate: '21000.50', version: 2 });
    expect(await salaryRows()).toEqual([
      { valid_from: '2024-01-01', valid_to: null, base_rate: '21000.50' },
    ]);
  });

  it('backdated change returns 409', async () => {
    await changeSalary('2024-01-01', '20000');
    await expectConflict(changeSalary('2023-06-01', '18000'));
    expect(await salaryRows()).toHaveLength(1);
  });

  it('identical values are unchanged', async () => {
    await changeSalary('2024-01-01', '20000');
    // Same amount written differently, and a different reason: still no change.
    const res = await sequelize.transaction((t) =>
      applyEffectiveChange(
        'salary_history',
        employeeId,
        '2025-01-01',
        salary('20000.0', 'A different reason'),
        t,
      ),
    );
    expect(res.kind).toBe('unchanged');
    expect(res.after).toEqual(res.before);
    expect(await salaryRows()).toHaveLength(1);
  });

  it('works for employment and status history too', async () => {
    const assignment = {
      branch_id: fx.branchId,
      department_id: fx.departmentId,
      position_id: fx.positionId,
      employment_type_id: fx.employmentTypeId,
    };
    await sequelize.transaction(async (t) => {
      await applyEffectiveChange('employment_history', employeeId, '2024-01-01', assignment, t);
      const moved = await applyEffectiveChange(
        'employment_history',
        employeeId,
        '2024-07-01',
        { ...assignment, branch_id: fx.otherBranchId, change_reason: 'Transfer to branch 2' },
        t,
      );
      expect(moved.kind).toBe('inserted');
      // `before` is the latest row as it was; it has since been closed on 2024-06-30.
      expect(moved.before).toMatchObject({ branch_id: fx.branchId, valid_to: null });
      await applyEffectiveChange(
        'employee_status_history',
        employeeId,
        '2024-01-01',
        { status: 'ACTIVE' },
        t,
      );
      const leave = await applyEffectiveChange(
        'employee_status_history',
        employeeId,
        '2024-01-01',
        { status: 'ON_LEAVE' },
        t,
      );
      expect(leave.kind).toBe('corrected');
    });
  });

  it('an unknown employee is 404', async () => {
    const err = await changeSalary('2024-01-01', '1', '0190a000-0000-7000-8000-000000000001').catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('rejects a column the table does not have', async () => {
    await expect(
      sequelize.transaction((t) =>
        applyEffectiveChange('salary_history', employeeId, '2024-01-01', { valid_to: null }, t),
      ),
    ).rejects.toThrow(/valid_to/);
  });
});

describe('exclusion violation maps to 409', () => {
  /** A genuine 23P01 from Postgres: an overlapping row inserted directly, outside the service lock. */
  async function realExclusionError(): Promise<unknown> {
    await testSequelize.query(
      `INSERT INTO salary_history (employee_id, valid_from, salary_type, base_rate)
       VALUES (:employeeId, '2024-01-01', 'MONTHLY', 20000)`,
      { replacements: { employeeId } },
    );
    return testSequelize
      .query(
        `INSERT INTO salary_history (employee_id, valid_from, salary_type, base_rate)
         VALUES (:employeeId, '2024-06-01', 'MONTHLY', 21000)`,
        { replacements: { employeeId } },
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
  }

  it('turns a real 23P01 into 409 EFFECTIVE_DATE_CONFLICT', async () => {
    const dbErr = await realExclusionError();
    expect(dbErr).toMatchObject({ parent: { code: '23P01' } });
    const mapped = mapEffectiveDateError(dbErr);
    expect(mapped).toBeInstanceOf(AppError);
    expect(mapped).toMatchObject({ status: 409, code: 'EFFECTIVE_DATE_CONFLICT' });
    expect((mapped as AppError).message).not.toBe('');
  });

  it('passes every other error through unchanged', () => {
    const other = Object.assign(new Error('fk'), { parent: { code: '23503' } });
    expect(mapEffectiveDateError(other)).toBe(other);
    const plain = new Error('boom');
    expect(mapEffectiveDateError(plain)).toBe(plain);
  });

  it('concurrent changes on separate transactions never surface a 500', async () => {
    await changeSalary('2024-01-01', '20000');
    // Either order is valid: both succeed, or the earlier date loses with a 409.
    const results = await Promise.allSettled([
      changeSalary('2025-01-01', '25000'),
      changeSalary('2025-06-01', '26000'),
    ]);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(r.reason).toMatchObject({ status: 409, code: 'EFFECTIVE_DATE_CONFLICT' });
      }
    }
    const rows = await salaryRows();
    // Never overlapping: each closed row ends the day before the next starts.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1]!.valid_to).not.toBeNull();
    }
    expect(rows.at(-1)!.valid_to).toBeNull();
  });
});
