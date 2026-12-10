import type { EmployeeStatus, GovIdType, SalaryType } from '@careview/shared';
import type { ListEmployeesQuery } from '@careview/validation';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { escapeLike } from '../users/users.repository.ts';
import type { Row } from './effective-dating.ts';

/** An organization record referenced by an assignment. */
export interface OrgRef {
  id: string;
  code: string;
  name: string;
}

export interface Assignment {
  branch: OrgRef;
  department: OrgRef;
  position: OrgRef;
  costCenter: OrgRef | null;
  employmentType: OrgRef;
}

/** The employee's own columns, keyed as the API names them. */
export interface EmployeeBase {
  id: string;
  employeeNo: string;
  lastName: string;
  firstName: string;
  middleName: string | null;
  suffix: string | null;
  birthDate: string | null;
  personalEmail: string | null;
  companyEmail: string | null;
  mobile: string | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactRelationship: string | null;
  emergencyContactPhone: string | null;
  dateHired: string;
  regularizationDate: string | null;
  separationDate: string | null;
  archivedAt: Date | null;
  version: number;
}

/** An employee with the history rows that cover the given day (Decision 8). */
export interface EmployeeRecord extends EmployeeBase {
  employment: (Assignment & { validFrom: string }) | null;
  status: EmployeeStatus | null;
  statusSince: string | null;
  salary: {
    salaryType: SalaryType;
    baseRate: string;
    isMinimumWageEarner: boolean;
    validFrom: string;
  } | null;
  govIdsLast4: Record<GovIdType, string | null>;
  bankAccountLast4: string | null;
}

export interface EmployeeListRow {
  id: string;
  employeeNo: string;
  lastName: string;
  firstName: string;
  middleName: string | null;
  suffix: string | null;
  position: OrgRef | null;
  branch: OrgRef | null;
  department: OrgRef | null;
  employmentType: OrgRef | null;
  status: EmployeeStatus | null;
  dateHired: string;
  companyEmail: string | null;
}

/** API field -> column, for the personal fields `PATCH /employees/:id` may change. */
export const PERSONAL_COLUMNS = {
  lastName: 'last_name',
  firstName: 'first_name',
  middleName: 'middle_name',
  suffix: 'suffix',
  birthDate: 'birth_date',
  personalEmail: 'personal_email',
  companyEmail: 'company_email',
  mobile: 'mobile',
  address: 'address',
  emergencyContactName: 'emergency_contact_name',
  emergencyContactRelationship: 'emergency_contact_relationship',
  emergencyContactPhone: 'emergency_contact_phone',
} as const;
export type PersonalField = keyof typeof PERSONAL_COLUMNS;

const BASE_COLS = `e.id, e.employee_no AS "employeeNo", ${Object.entries(PERSONAL_COLUMNS)
  .map(([key, col]) => `e.${col} AS "${key}"`)
  .join(', ')}, e.date_hired AS "dateHired", e.regularization_date AS "regularizationDate",
  e.separation_date AS "separationDate", e.archived_at AS "archivedAt", e.version`;

const covers = (alias: string) =>
  `${alias}.valid_from <= CAST(:today AS date) AND (${alias}.valid_to IS NULL OR ${alias}.valid_to >= CAST(:today AS date))`;

const ref = (alias: string, nameCol = 'name') =>
  `CASE WHEN ${alias}.id IS NULL THEN NULL
   ELSE json_build_object('id', ${alias}.id, 'code', ${alias}.code, 'name', ${alias}.${nameCol}) END`;

/** Joins the organization records of an employment_history row aliased `eh`. */
const ASSIGNMENT_JOINS = `
  LEFT JOIN branches b ON b.id = eh.branch_id
  LEFT JOIN departments d ON d.id = eh.department_id
  LEFT JOIN positions p ON p.id = eh.position_id
  LEFT JOIN cost_centers cc ON cc.id = eh.cost_center_id
  LEFT JOIN employment_types et ON et.id = eh.employment_type_id`;

const ASSIGNMENT_REFS = `${ref('b')} AS branch, ${ref('d')} AS department,
  ${ref('p', 'title')} AS position, ${ref('cc')} AS "costCenter", ${ref('et')} AS "employmentType"`;

/** Employees with their assignment and status on `:today`. */
const CURRENT_FROM = `FROM employees e
  LEFT JOIN employment_history eh ON eh.employee_id = e.id AND ${covers('eh')}
  ${ASSIGNMENT_JOINS}
  LEFT JOIN employee_status_history sh ON sh.employee_id = e.id AND ${covers('sh')}`;

const SORTS: Record<ListEmployeesQuery['sort'], string> = {
  employeeNo: 'e.employee_no, e.id',
  lastName: 'e.last_name, e.first_name, e.id',
  dateHired: 'e.date_hired, e.employee_no, e.id',
};

type RecordRow = EmployeeBase & {
  employment: Assignment | null;
  employmentFrom: string | null;
  status: EmployeeStatus | null;
  statusSince: string | null;
  salaryType: SalaryType | null;
  baseRate: string | null;
  isMinimumWageEarner: boolean | null;
  salaryFrom: string | null;
  sssLast4: string | null;
  philhealthLast4: string | null;
  pagibigLast4: string | null;
  tinLast4: string | null;
  bankAccountLast4: string | null;
};

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});

export const employeesRepository = {
  /** The raw `employee.numberPattern` setting ('' when unset). */
  async numberPattern(transaction?: Transaction): Promise<string> {
    const rows = await sequelize.query<{ value: unknown }>(
      "SELECT value FROM system_settings WHERE key = 'employee.numberPattern'",
      { type: QueryTypes.SELECT, ...tx(transaction) },
    );
    const value = rows[0]?.value;
    return typeof value === 'string' ? value : '';
  },

  /** True when `id` is a live (not archived) record of `table`. */
  async isActive(table: string, id: string, transaction: Transaction): Promise<boolean> {
    const rows = await sequelize.query(
      `SELECT 1 FROM ${table} WHERE id = :id AND archived_at IS NULL`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    return rows.length > 0;
  },

  /** Inserts the employee under the (single) company; `values` is keyed by column. */
  async insert(
    values: Record<string, unknown>,
    actorId: string,
    transaction: Transaction,
  ): Promise<EmployeeBase> {
    const cols = Object.keys(values);
    const replacements: Record<string, unknown> = { actorId };
    cols.forEach((c) => (replacements[`v_${c}`] = values[c] ?? null));
    const rows = await sequelize.query<EmployeeBase>(
      `INSERT INTO employees AS e (${cols.join(', ')}, company_id, created_by, updated_by)
       VALUES (${cols.map((c) => `:v_${c}`).join(', ')},
         (SELECT id FROM companies ORDER BY created_at, id LIMIT 1), :actorId, :actorId)
       RETURNING ${BASE_COLS}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0]!;
  },

  /** Row-locks the employee for the rest of the transaction. */
  async lock(id: string, transaction: Transaction): Promise<EmployeeBase | null> {
    const rows = await sequelize.query<EmployeeBase>(
      `SELECT ${BASE_COLS} FROM employees e WHERE e.id = :id FOR UPDATE`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ?? null;
  },

  /** Conditional update of personal fields: null when the stored version is not `version`. */
  async update(
    id: string,
    version: number,
    changes: Partial<Record<PersonalField, unknown>>,
    actorId: string,
    transaction: Transaction,
  ): Promise<EmployeeBase | null> {
    const sets: string[] = [];
    const replacements: Record<string, unknown> = { id, version, actorId };
    for (const [key, value] of Object.entries(changes)) {
      const col = PERSONAL_COLUMNS[key as PersonalField];
      sets.push(`${col} = :f_${key}`);
      replacements[`f_${key}`] = value ?? null;
    }
    const rows = await sequelize.query<EmployeeBase>(
      `UPDATE employees e
       SET ${[...sets, 'version = version + 1', 'updated_by = :actorId', 'updated_at = now()'].join(', ')}
       WHERE e.id = :id AND e.version = :version RETURNING ${BASE_COLS}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ?? null;
  },

  async archive(
    id: string,
    version: number,
    actorId: string,
    transaction: Transaction,
  ): Promise<EmployeeBase | null> {
    const rows = await sequelize.query<EmployeeBase>(
      `UPDATE employees e
       SET archived_at = now(), version = version + 1, updated_by = :actorId, updated_at = now()
       WHERE e.id = :id AND e.version = :version AND e.archived_at IS NULL
       RETURNING ${BASE_COLS}`,
      { replacements: { id, version, actorId }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ?? null;
  },

  /** The employee with the assignment, status, salary and primary bank account covering `today`. */
  async findRecord(
    id: string,
    today: string,
    transaction?: Transaction,
  ): Promise<EmployeeRecord | null> {
    const rows = await sequelize.query<RecordRow>(
      `SELECT ${BASE_COLS},
         CASE WHEN eh.id IS NULL THEN NULL ELSE json_build_object(
           'branch', ${ref('b')}, 'department', ${ref('d')}, 'position', ${ref('p', 'title')},
           'costCenter', ${ref('cc')}, 'employmentType', ${ref('et')}) END AS employment,
         eh.valid_from AS "employmentFrom",
         sh.status, sh.valid_from AS "statusSince",
         sal.salary_type AS "salaryType", sal.base_rate AS "baseRate",
         sal.is_minimum_wage_earner AS "isMinimumWageEarner", sal.valid_from AS "salaryFrom",
         g.sss_last4 AS "sssLast4", g.philhealth_last4 AS "philhealthLast4",
         g.pagibig_last4 AS "pagibigLast4", g.tin_last4 AS "tinLast4",
         ba.account_no_last4 AS "bankAccountLast4"
       ${CURRENT_FROM}
       LEFT JOIN salary_history sal ON sal.employee_id = e.id AND ${covers('sal')}
       LEFT JOIN employee_gov_ids g ON g.employee_id = e.id
       LEFT JOIN employee_bank_accounts ba ON ba.employee_id = e.id AND ba.is_primary
         AND ba.archived_at IS NULL AND ${covers('ba')}
       WHERE e.id = :id`,
      { replacements: { id, today }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    const r = rows[0];
    if (!r) return null;
    const {
      employment,
      employmentFrom,
      salaryType,
      baseRate,
      isMinimumWageEarner,
      salaryFrom,
      sssLast4,
      philhealthLast4,
      pagibigLast4,
      tinLast4,
      ...rest
    } = r;
    return {
      ...rest,
      employment: employment ? { ...employment, validFrom: employmentFrom! } : null,
      salary:
        salaryType === null
          ? null
          : {
              salaryType,
              baseRate: baseRate!,
              isMinimumWageEarner: isMinimumWageEarner!,
              validFrom: salaryFrom!,
            },
      govIdsLast4: {
        sss: sssLast4,
        philhealth: philhealthLast4,
        pagibig: pagibigLast4,
        tin: tinLast4,
      },
    };
  },

  async list(
    query: ListEmployeesQuery,
    today: string,
  ): Promise<{ rows: EmployeeListRow[]; total: number }> {
    const where: string[] = [];
    const replacements: Record<string, unknown> = { today };
    if (!query.includeArchived) where.push('e.archived_at IS NULL');
    if (query.q !== undefined) {
      // Same expression as the employees_search_trgm index.
      where.push(
        `lower(e.last_name || ' ' || e.first_name || ' ' || e.employee_no) LIKE :q ESCAPE '!'`,
      );
      replacements.q = `%${escapeLike(query.q.toLowerCase())}%`;
    }
    const filters = {
      employeeNo: 'e.employee_no',
      branchId: 'eh.branch_id',
      departmentId: 'eh.department_id',
      employmentTypeId: 'eh.employment_type_id',
      status: 'sh.status',
    } as const;
    for (const [key, col] of Object.entries(filters)) {
      const value = query[key as keyof typeof filters];
      if (value === undefined) continue;
      where.push(`${col} = :${key}`);
      replacements[key] = value;
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [countRow] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n ${CURRENT_FROM} ${whereSql}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<EmployeeListRow>(
      `SELECT e.id, e.employee_no AS "employeeNo", e.last_name AS "lastName",
         e.first_name AS "firstName", e.middle_name AS "middleName", e.suffix,
         ${ASSIGNMENT_REFS}, sh.status, e.date_hired AS "dateHired",
         e.company_email AS "companyEmail"
       ${CURRENT_FROM} ${whereSql}
       ORDER BY ${SORTS[query.sort]}
       LIMIT :limit OFFSET :offset`,
      {
        replacements: {
          ...replacements,
          limit: query.pageSize,
          offset: (query.page - 1) * query.pageSize,
        },
        type: QueryTypes.SELECT,
      },
    );
    return { rows, total: countRow?.n ?? 0 };
  },

  /** The gov-ID row (locked when inside a transaction), or null. */
  async govIds(employeeId: string, transaction?: Transaction): Promise<Row | null> {
    const rows = await sequelize.query<Row>(
      `SELECT * FROM employee_gov_ids WHERE employee_id = :employeeId${transaction ? ' FOR UPDATE' : ''}`,
      { replacements: { employeeId }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  /** Creates or updates the gov-ID row; `values` is keyed by column. */
  async upsertGovIds(
    employeeId: string,
    values: Record<string, unknown>,
    actorId: string,
    transaction: Transaction,
  ): Promise<Row> {
    const cols = Object.keys(values);
    const replacements: Record<string, unknown> = { employeeId, actorId };
    cols.forEach((c) => (replacements[`v_${c}`] = values[c]));
    const rows = await sequelize.query<Row>(
      `INSERT INTO employee_gov_ids (employee_id, ${cols.join(', ')}, created_by, updated_by)
       VALUES (:employeeId, ${cols.map((c) => `:v_${c}`).join(', ')}, :actorId, :actorId)
       ON CONFLICT (employee_id) DO UPDATE SET
         ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')},
         version = employee_gov_ids.version + 1, updated_at = now(), updated_by = :actorId
       RETURNING *`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0]!;
  },

  /** The primary bank account covering `today`, or null. */
  async primaryBankAccount(
    employeeId: string,
    today: string,
    transaction?: Transaction,
  ): Promise<Row | null> {
    const rows = await sequelize.query<Row>(
      `SELECT * FROM employee_bank_accounts ba
       WHERE ba.employee_id = :employeeId AND ba.is_primary AND ba.archived_at IS NULL
         AND ${covers('ba')}`,
      { replacements: { employeeId, today }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  /** Every employment row, oldest first, with its organization records. */
  async employmentHistory(employeeId: string): Promise<(Assignment & Row)[]> {
    return sequelize.query<Assignment & Row>(
      `SELECT eh.valid_from AS "validFrom", eh.valid_to AS "validTo",
         eh.change_reason AS reason, ${ASSIGNMENT_REFS}
       FROM employment_history eh ${ASSIGNMENT_JOINS}
       WHERE eh.employee_id = :employeeId ORDER BY eh.valid_from`,
      { replacements: { employeeId }, type: QueryTypes.SELECT },
    );
  },

  async statusHistory(employeeId: string): Promise<Row[]> {
    return sequelize.query<Row>(
      `SELECT valid_from AS "validFrom", valid_to AS "validTo", status, reason
       FROM employee_status_history WHERE employee_id = :employeeId ORDER BY valid_from`,
      { replacements: { employeeId }, type: QueryTypes.SELECT },
    );
  },

  /** The minimum-wage-earner flag of the latest salary row (false when there is none). */
  async latestMinimumWageFlag(employeeId: string, transaction: Transaction): Promise<boolean> {
    const rows = await sequelize.query<{ flag: boolean }>(
      `SELECT is_minimum_wage_earner AS flag FROM salary_history
       WHERE employee_id = :employeeId ORDER BY valid_from DESC LIMIT 1`,
      { replacements: { employeeId }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0]?.flag ?? false;
  },

  /** Every salary row, newest first. */
  async salaryHistory(employeeId: string): Promise<Row[]> {
    return sequelize.query<Row>(
      `SELECT id, valid_from AS "validFrom", valid_to AS "validTo", salary_type AS "salaryType",
         base_rate AS "baseRate", is_minimum_wage_earner AS "isMinimumWageEarner", reason, source
       FROM salary_history WHERE employee_id = :employeeId ORDER BY valid_from DESC`,
      { replacements: { employeeId }, type: QueryTypes.SELECT },
    );
  },

  async exists(id: string): Promise<boolean> {
    const rows = await sequelize.query('SELECT 1 FROM employees WHERE id = :id', {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    return rows.length > 0;
  },

  /** The employee linked to a user account, or null. */
  async employeeIdOfUser(userId: string): Promise<string | null> {
    const rows = await sequelize.query<{ employee_id: string | null }>(
      'SELECT employee_id FROM users WHERE id = :userId',
      { replacements: { userId }, type: QueryTypes.SELECT },
    );
    return rows[0]?.employee_id ?? null;
  },
};
export type EmployeesRepository = typeof employeesRepository;
