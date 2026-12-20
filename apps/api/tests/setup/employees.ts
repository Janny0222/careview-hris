import { testSequelize } from './db.ts';

/** Synthetic organization records for employee tests. */
export interface OrgFixture {
  companyId: string;
  branchId: string;
  otherBranchId: string;
  departmentId: string;
  positionId: string;
  employmentTypeId: string;
}

async function scalar(sql: string, replacements: Record<string, unknown> = {}): Promise<string> {
  const [rows] = await testSequelize.query(sql, { replacements });
  return (rows as { id: string }[])[0]!.id;
}

/** Inserts two branches, a department and a position (as the owner); employment types are seeded. */
export async function createOrgFixture(): Promise<OrgFixture> {
  const companyId = await scalar('SELECT id FROM companies ORDER BY created_at, id LIMIT 1');
  const branch = (code: string) =>
    scalar(
      `INSERT INTO branches (company_id, code, name) VALUES (:companyId, :code, :name) RETURNING id`,
      { companyId, code, name: `Branch ${code}` },
    );
  return {
    companyId,
    branchId: await branch('TB1'),
    otherBranchId: await branch('TB2'),
    departmentId: await scalar(
      `INSERT INTO departments (company_id, code, name) VALUES (:companyId, 'TOPS', 'Test Ops') RETURNING id`,
      { companyId },
    ),
    positionId: await scalar(
      `INSERT INTO positions (code, title) VALUES ('TCSR', 'Test Representative') RETURNING id`,
    ),
    employmentTypeId: await scalar("SELECT id FROM employment_types WHERE code = 'REGULAR'"),
  };
}

/** A bare employee row (no history), inserted as the owner. */
export function insertEmployee(fx: OrgFixture, employeeNo: string): Promise<string> {
  return scalar(
    `INSERT INTO employees (employee_no, last_name, first_name, company_id, date_hired)
     VALUES (:employeeNo, 'Sample', 'Test', :companyId, '2024-01-01') RETURNING id`,
    { employeeNo, companyId: fx.companyId },
  );
}

/**
 * Removes every employee and their rows, keeping users (and their sessions): a
 * `TRUNCATE employees CASCADE` would also empty `users` through `users.employee_id`.
 */
export async function clearEmployees(): Promise<void> {
  await testSequelize.query('UPDATE users SET employee_id = NULL WHERE employee_id IS NOT NULL');
  // F23: attendance rows first (TRUNCATE: raw logs reject row-level DELETE by design), with the
  // correction requests their logs reference.
  await testSequelize.query(
    `TRUNCATE attendance_adjustments, daily_attendance_records, attendance_day_resolutions,
       attendance_log_voids, attendance_declared_breaks, raw_attendance_logs, schedule_overrides,
       attendance_correction_requests RESTART IDENTITY`,
  );
  await testSequelize.query("DELETE FROM schedule_assignments WHERE target_type = 'EMPLOYEE'");
  await testSequelize.query(
    `TRUNCATE employment_history, employee_status_history, salary_history, employee_gov_ids,
       employee_bank_accounts RESTART IDENTITY`,
  );
  await testSequelize.query('DELETE FROM employee_documents');
  await testSequelize.query('DELETE FROM employees');
}
