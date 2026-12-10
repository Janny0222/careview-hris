import { createEmployeesService } from '../../src/modules/employees/employees.service.ts';
import {
  FIXTURE_BASELINE_EMPLOYEES,
  FIXTURE_ORG_CODES,
} from '../fixtures/employee-import-contract.ts';
import { testSequelize } from './db.ts';

export interface ImportBaseline {
  /** Org record ids by upper-case code. */
  org: Record<string, string>;
  /** Employee ids by employee number. */
  employees: Record<string, string>;
}

async function insertReturningId(sql: string, replacements: Record<string, unknown>) {
  const [rows] = await testSequelize.query(sql, { replacements });
  return (rows as { id: string }[])[0]!.id;
}

/**
 * The org records and baseline employees the import fixture refers to
 * (`employee-import-contract.ts`), plus `import.employeeNoPadLength = 4`. Employment types live in
 * a migration-seeded table that resetDb keeps, so `clearImportBaseline` removes the three added
 * here. All data is synthetic.
 */
export async function seedImportBaseline(actorId: string): Promise<ImportBaseline> {
  const [companies] = await testSequelize.query(
    'SELECT id FROM companies ORDER BY created_at, id LIMIT 1',
  );
  const companyId = (companies as { id: string }[])[0]!.id;
  const org: Record<string, string> = {};
  for (const code of FIXTURE_ORG_CODES.branches) {
    org[code] = await insertReturningId(
      'INSERT INTO branches (company_id, code, name) VALUES (:companyId, :code, :name) RETURNING id',
      { companyId, code, name: `Branch ${code}` },
    );
  }
  for (const code of FIXTURE_ORG_CODES.departments) {
    org[code] = await insertReturningId(
      'INSERT INTO departments (company_id, code, name) VALUES (:companyId, :code, :name) RETURNING id',
      { companyId, code, name: `Department ${code}` },
    );
  }
  for (const code of FIXTURE_ORG_CODES.positions) {
    org[code] = await insertReturningId(
      'INSERT INTO positions (code, title) VALUES (:code, :title) RETURNING id',
      { code, title: `Position ${code}` },
    );
  }
  for (const code of FIXTURE_ORG_CODES.costCenters) {
    org[code] = await insertReturningId(
      'INSERT INTO cost_centers (code, name) VALUES (:code, :name) RETURNING id',
      { code, name: `Cost center ${code}` },
    );
  }
  for (const code of FIXTURE_ORG_CODES.employmentTypes) {
    org[code] = await insertReturningId(
      `INSERT INTO employment_types (code, name, is_regular) VALUES (:code, :name, :regular)
       RETURNING id`,
      { code, name: `Fixture type ${code}`, regular: code === 'REG' },
    );
  }

  const employees = await seedBaselineEmployees(actorId, org);
  await testSequelize.query(
    `UPDATE system_settings SET value = '4'::jsonb WHERE key = 'import.employeeNoPadLength'`,
  );
  return { org, employees };
}

/** The baseline employees 0901-0905 (call after clearEmployees for a fresh baseline). */
export async function seedBaselineEmployees(
  actorId: string,
  org: Record<string, string>,
): Promise<Record<string, string>> {
  const service = createEmployeesService();
  const meta = { ip: '127.0.0.1', userAgent: 'test', correlationId: 'import-baseline' };
  const employees: Record<string, string> = {};
  for (const [i, e] of FIXTURE_BASELINE_EMPLOYEES.entries()) {
    const rec = await service.create(
      actorId,
      {
        employeeNo: e.employeeNo,
        lastName: `Baseline${i + 1}`,
        firstName: 'Sample',
        dateHired: e.salaryValidFrom,
        employment: {
          branchId: org['BR-A']!,
          departmentId: org['DEP-ADM']!,
          positionId: org[e.employeeNo === '0904' ? 'HRO' : 'SUP']!,
          employmentTypeId: org.REG!,
        },
        status: 'ACTIVE',
        salary: { salaryType: e.salaryType, baseRate: e.baseRate, isMinimumWageEarner: false },
        ...('sss' in e && { govIds: { sss: e.sss } }),
      },
      meta,
    );
    employees[e.employeeNo] = rec.id;
  }
  return employees;
}

/** Removes the fixture employment types (call after clearEmployees). */
export async function clearImportBaseline(): Promise<void> {
  await testSequelize.query('DELETE FROM employment_types WHERE code IN (:codes)', {
    replacements: { codes: [...FIXTURE_ORG_CODES.employmentTypes] },
  });
  await testSequelize.query(
    `UPDATE system_settings SET value = '0'::jsonb WHERE key = 'import.employeeNoPadLength'`,
  );
}
