import type { QueryInterface } from 'sequelize';

/** Frozen literals: a migration must not drift when the live constants do. */
const SHIFT_TYPES = ['FIXED', 'FLEXIBLE', 'ROTATING'];
const TARGET_TYPES = ['EMPLOYEE', 'DEPARTMENT', 'BRANCH'];
const literals = (values: string[]) => values.map((v) => `'${v}'`).join(', ');

const AUDIT_COLS = `
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid NULL,
    updated_by uuid NULL`;

/**
 * Columns and checks of one day's shape, shared by schedule days and overrides. A rest day has
 * no times, no break and no expected minutes; a workday has both times and `crosses_midnight`
 * is true exactly when the end is not after the start.
 */
const DAY_COLS = `
    is_rest_day boolean NOT NULL,
    start_time time NULL,
    end_time time NULL,
    crosses_midnight boolean NOT NULL DEFAULT false,
    break_minutes smallint NOT NULL DEFAULT 0,
    break_paid boolean NOT NULL DEFAULT false,
    break_start time NULL,
    expected_minutes smallint NOT NULL DEFAULT 0`;

const dayChecks = (t: string) => `,
    CONSTRAINT ${t}_break_ck CHECK (break_minutes BETWEEN 0 AND 240),
    CONSTRAINT ${t}_expected_ck CHECK (expected_minutes BETWEEN 0 AND 960),
    CONSTRAINT ${t}_shape_ck CHECK (
      (is_rest_day AND start_time IS NULL AND end_time IS NULL AND NOT crosses_midnight
        AND break_minutes = 0 AND NOT break_paid AND break_start IS NULL AND expected_minutes = 0)
      OR (NOT is_rest_day AND start_time IS NOT NULL AND end_time IS NOT NULL
        AND crosses_midnight = (end_time <= start_time)))`;

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('CREATE EXTENSION IF NOT EXISTS btree_gist');

  await sql(`CREATE TABLE work_schedules (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    code text NOT NULL,
    name text NOT NULL,
    shift_type text NOT NULL,
    rotation_length_days integer NULL,
    ot_eligible boolean NOT NULL DEFAULT true,
    nd_eligible boolean NOT NULL DEFAULT true,
    active boolean NOT NULL DEFAULT true,${AUDIT_COLS},
    CONSTRAINT work_schedules_code_uq UNIQUE (code),
    CONSTRAINT work_schedules_code_ck CHECK (char_length(code) BETWEEN 1 AND 40),
    CONSTRAINT work_schedules_name_ck CHECK (char_length(name) BETWEEN 1 AND 120),
    CONSTRAINT work_schedules_type_ck CHECK (shift_type IN (${literals(SHIFT_TYPES)})),
    CONSTRAINT work_schedules_rotation_ck CHECK (
      (shift_type = 'ROTATING' AND rotation_length_days BETWEEN 1 AND 31)
      OR (shift_type <> 'ROTATING' AND rotation_length_days IS NULL))
  )`);

  await sql(`CREATE TABLE work_schedule_days (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    schedule_id uuid NOT NULL REFERENCES work_schedules(id) ON DELETE CASCADE,
    day_key smallint NOT NULL,${DAY_COLS},
    flex_core_start time NULL,
    flex_core_end time NULL,
    CONSTRAINT work_schedule_days_key_uq UNIQUE (schedule_id, day_key),
    CONSTRAINT work_schedule_days_key_ck CHECK (day_key BETWEEN 1 AND 31),
    CONSTRAINT work_schedule_days_flex_ck CHECK (
      (flex_core_start IS NULL) = (flex_core_end IS NULL)
      AND (flex_core_start IS NULL OR NOT is_rest_day))${dayChecks('work_schedule_days')}
  )`);

  await sql(`CREATE TABLE schedule_assignments (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    target_type text NOT NULL,
    target_id uuid NOT NULL,
    schedule_id uuid NOT NULL REFERENCES work_schedules(id),
    valid_from date NOT NULL,
    valid_to date NULL,
    rotation_anchor_date date NULL,${AUDIT_COLS},
    CONSTRAINT schedule_assignments_target_ck CHECK (target_type IN (${literals(TARGET_TYPES)})),
    CONSTRAINT schedule_assignments_range_ck CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT schedule_assignments_no_overlap EXCLUDE USING gist (
      target_type WITH =, target_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)
  )`);
  await sql('CREATE INDEX schedule_assignments_schedule_idx ON schedule_assignments (schedule_id)');

  await sql(`CREATE TABLE schedule_overrides (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_id uuid NOT NULL REFERENCES employees(id),
    work_date date NOT NULL,${DAY_COLS},
    reason text NOT NULL,${AUDIT_COLS},
    CONSTRAINT schedule_overrides_employee_date_uq UNIQUE (employee_id, work_date),
    CONSTRAINT schedule_overrides_reason_ck CHECK (char_length(reason) BETWEEN 1 AND 500)${dayChecks(
      'schedule_overrides',
    )}
  )`);
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('DROP TABLE IF EXISTS schedule_overrides');
  await sql('DROP TABLE IF EXISTS schedule_assignments');
  await sql('DROP TABLE IF EXISTS work_schedule_days');
  await sql('DROP TABLE IF EXISTS work_schedules');
}
