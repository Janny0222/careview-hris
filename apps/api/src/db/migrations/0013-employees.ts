import type { QueryInterface } from 'sequelize';

const AUDIT_COLS = `
  archived_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  updated_by uuid NULL`;

const GOV_ID_TYPES = ['sss', 'philhealth', 'pagibig', 'tin'] as const;

const inList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/** Frozen on purpose (like 0011): a migration must not drift when the live constant does. */
const EMPLOYEE_STATUSES = [
  'ACTIVE',
  'ON_LEAVE',
  'SUSPENDED',
  'RESIGNED',
  'TERMINATED',
  'RETIRED',
  'INACTIVE',
] as const;
const SALARY_TYPES = ['MONTHLY', 'DAILY', 'HOURLY'] as const;

const HISTORY_TABLES = [
  'salary_history',
  'employee_status_history',
  'employment_history',
] as const;

/** Columns and constraints shared by every effective-dated table. */
const HISTORY_COMMON = `
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  employee_id uuid NOT NULL REFERENCES employees(id),
  valid_from date NOT NULL,
  valid_to date NULL,`;

const historyConstraints = (table: string) => `,
  CONSTRAINT ${table}_valid_range_ck CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT ${table}_no_overlap EXCLUDE USING gist (
    employee_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)`;

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);

  await sql(`CREATE TABLE employees (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_no text NOT NULL UNIQUE
      CHECK (length(employee_no) BETWEEN 1 AND 40 AND employee_no = upper(btrim(employee_no))),
    last_name text NOT NULL CHECK (length(last_name) BETWEEN 1 AND 100),
    first_name text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 100),
    middle_name text NULL CHECK (length(middle_name) <= 100),
    suffix text NULL CHECK (length(suffix) <= 100),
    birth_date date NULL,
    personal_email citext NULL,
    company_email citext NULL UNIQUE,
    mobile text NULL,
    address text NULL,
    emergency_contact_name text NULL,
    emergency_contact_relationship text NULL,
    emergency_contact_phone text NULL,
    company_id uuid NOT NULL REFERENCES companies(id),
    date_hired date NOT NULL,
    regularization_date date NULL,
    separation_date date NULL,
    separation_reason text NULL,${AUDIT_COLS}
  )`);
  await sql(
    `CREATE INDEX employees_search_trgm ON employees
       USING gin (lower(last_name || ' ' || first_name || ' ' || employee_no) gin_trgm_ops)`,
  );

  const govCols = GOV_ID_TYPES.map(
    (t) => `${t}_enc bytea NULL, ${t}_last4 text NULL, ${t}_hash text NULL`,
  ).join(',\n    ');
  await sql(`CREATE TABLE employee_gov_ids (
    employee_id uuid PRIMARY KEY REFERENCES employees(id),
    ${govCols},${AUDIT_COLS}
  )`);
  for (const t of GOV_ID_TYPES) {
    await sql(
      `CREATE UNIQUE INDEX employee_gov_ids_${t}_hash_uq ON employee_gov_ids (${t}_hash)
         WHERE ${t}_hash IS NOT NULL`,
    );
  }

  await sql(`CREATE TABLE employee_bank_accounts (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_id uuid NOT NULL REFERENCES employees(id),
    bank_name text NOT NULL,
    account_name text NOT NULL,
    account_no_enc bytea NOT NULL,
    account_no_last4 text NOT NULL,
    is_primary boolean NOT NULL DEFAULT false,
    valid_from date NOT NULL,
    valid_to date NULL,${AUDIT_COLS},
    CONSTRAINT employee_bank_accounts_valid_range_ck CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT employee_bank_accounts_one_primary EXCLUDE USING gist (
      employee_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&) WHERE (is_primary)
  )`);
  await sql(
    'CREATE INDEX employee_bank_accounts_employee_idx ON employee_bank_accounts (employee_id, valid_from)',
  );

  await sql(`CREATE TABLE employment_history (${HISTORY_COMMON}
    branch_id uuid NOT NULL REFERENCES branches(id),
    department_id uuid NOT NULL REFERENCES departments(id),
    position_id uuid NOT NULL REFERENCES positions(id),
    cost_center_id uuid NULL REFERENCES cost_centers(id),
    employment_type_id uuid NOT NULL REFERENCES employment_types(id),
    change_reason text NULL,${AUDIT_COLS}${historyConstraints('employment_history')}
  )`);

  await sql(`CREATE TABLE employee_status_history (${HISTORY_COMMON}
    status text NOT NULL CHECK (status IN (${inList(EMPLOYEE_STATUSES)})),
    reason text NULL,${AUDIT_COLS}${historyConstraints('employee_status_history')}
  )`);

  await sql(`CREATE TABLE salary_history (${HISTORY_COMMON}
    salary_type text NOT NULL CHECK (salary_type IN (${inList(SALARY_TYPES)})),
    base_rate numeric(14,2) NOT NULL CHECK (base_rate > 0),
    is_minimum_wage_earner boolean NOT NULL DEFAULT false,
    reason text NULL,
    source text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'IMPORT')),
    import_batch_id uuid NULL,${AUDIT_COLS}${historyConstraints('salary_history')}
  )`);

  for (const t of HISTORY_TABLES) {
    await sql(`CREATE INDEX ${t}_employee_idx ON ${t} (employee_id, valid_from)`);
  }

  // No employees exist yet, so any existing link points at nothing.
  await sql('UPDATE users SET employee_id = NULL WHERE employee_id IS NOT NULL');
  await sql(
    'ALTER TABLE users ADD CONSTRAINT users_employee_id_fk FOREIGN KEY (employee_id) REFERENCES employees(id)',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('ALTER TABLE users DROP CONSTRAINT IF EXISTS users_employee_id_fk');
  for (const t of [
    ...HISTORY_TABLES,
    'employee_bank_accounts',
    'employee_gov_ids',
    'employees',
  ]) {
    await sql(`DROP TABLE IF EXISTS ${t}`);
  }
}
