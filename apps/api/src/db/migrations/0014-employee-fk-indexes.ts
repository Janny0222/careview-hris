import type { QueryInterface } from 'sequelize';

/**
 * Foreign-key indexes for the employee directory: it filters the employment row covering today
 * by branch, department and employment type. `employees.company_id` backs the company
 * foreign key (a company-wide lookup or a company delete would otherwise scan employees).
 */
const INDEXES: readonly [name: string, table: string, column: string][] = [
  ['employment_history_branch_idx', 'employment_history', 'branch_id'],
  ['employment_history_department_idx', 'employment_history', 'department_id'],
  ['employment_history_employment_type_idx', 'employment_history', 'employment_type_id'],
  ['employees_company_idx', 'employees', 'company_id'],
];

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const [name, table, column] of INDEXES) {
    await qi.sequelize.query(`CREATE INDEX IF NOT EXISTS ${name} ON ${table} (${column})`);
  }
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  for (const [name] of INDEXES) {
    await qi.sequelize.query(`DROP INDEX IF EXISTS ${name}`);
  }
}
