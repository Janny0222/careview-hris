import type { QueryInterface } from 'sequelize';

/** Frozen literals: a migration must not drift when the live constants do. */
const FREQUENCIES = ['SEMI_MONTHLY', 'MONTHLY', 'WEEKLY', 'BI_WEEKLY'];
const ATTENDANCE_STATUSES = ['OPEN', 'APPROVED'];
const literals = (values: string[]) => values.map((v) => `'${v}'`).join(', ');

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('CREATE EXTENSION IF NOT EXISTS btree_gist');
  await sql(`CREATE TABLE payroll_periods (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    code text NOT NULL,
    frequency text NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    pay_date date NULL,
    attendance_status text NOT NULL DEFAULT 'OPEN',
    approved_by uuid NULL REFERENCES users(id),
    approved_at timestamptz NULL,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid NULL,
    updated_by uuid NULL,
    CONSTRAINT payroll_periods_code_uq UNIQUE (code),
    CONSTRAINT payroll_periods_code_ck CHECK (char_length(code) BETWEEN 1 AND 40),
    CONSTRAINT payroll_periods_frequency_ck CHECK (frequency IN (${literals(FREQUENCIES)})),
    CONSTRAINT payroll_periods_status_ck
      CHECK (attendance_status IN (${literals(ATTENDANCE_STATUSES)})),
    CONSTRAINT payroll_periods_range_ck CHECK (end_date >= start_date),
    CONSTRAINT payroll_periods_length_ck CHECK (end_date - start_date <= 30),
    CONSTRAINT payroll_periods_no_overlap EXCLUDE USING gist (
      daterange(start_date, end_date, '[]') WITH &&)
  )`);
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('DROP TABLE IF EXISTS payroll_periods');
}
