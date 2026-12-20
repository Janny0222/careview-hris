import type { QueryInterface } from 'sequelize';

/** Frozen literals: a migration must not drift when the live constants do. */
const LOG_SOURCES = ['IMPORT', 'MANUAL', 'CORRECTION'];
const LOG_TYPES = ['IN', 'OUT'];
const RESOLUTION_KINDS = ['ACCEPT_AS_IS', 'MARK_ABSENT', 'EXCUSED', 'ACCEPT_UNAPPROVED_OT'];
const RECORD_STATUSES = ['OK', 'PENDING_REVIEW'];
const ADJUSTMENT_SOURCES = ['MANUAL', 'CORRECTION_REQUEST'];
const FLAGS = [
  'PRESENT',
  'LATE',
  'UNDERTIME',
  'OVERBREAK',
  'INCOMPLETE',
  'SEQUENCE_ERROR',
  'NO_LOGS',
  'INFERRED_TYPES',
  'STRAY_LOG',
  'NO_SCHEDULE',
  'REST_DAY',
  'REST_DAY_WORKED',
  'HOLIDAY',
  'OT_UNAPPROVED',
  'ABSENT',
  'EXCUSED',
  'ACCEPTED',
  'OT_ACCEPTED',
];
const literals = (values: string[]) => values.map((v) => `'${v}'`).join(', ');

const MINUTE_COLS = [
  'worked_min',
  'regular_min',
  'late_min',
  'undertime_min',
  'break_min',
  'ot_candidate_min',
  'ot_approved_min',
  'nd_min',
  'nd_ot_min',
];

/**
 * Attendance (Phase 4): raw logs (insert-only), voids, declared breaks, day resolutions, the
 * computed daily records and the adjustment trail. `raw_attendance_logs.batch_id` and
 * `correction_request_id` get their foreign keys with the DTR import and correction tables.
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);

  await sql(`CREATE TABLE raw_attendance_logs (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    batch_id uuid NULL,
    source text NOT NULL,
    employee_id uuid NULL REFERENCES employees(id),
    employee_no_raw text NOT NULL,
    logged_at timestamptz NOT NULL,
    log_type text NULL,
    device_id text NULL,
    source_row integer NULL,
    raw jsonb NULL,
    entered_by uuid NULL REFERENCES users(id),
    reason text NULL,
    correction_request_id uuid NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT raw_attendance_logs_source_ck CHECK (source IN (${literals(LOG_SOURCES)})),
    CONSTRAINT raw_attendance_logs_type_ck CHECK (log_type IS NULL OR log_type IN (${literals(LOG_TYPES)})),
    CONSTRAINT raw_attendance_logs_employee_no_ck CHECK (char_length(employee_no_raw) BETWEEN 1 AND 100),
    CONSTRAINT raw_attendance_logs_reason_ck CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 500),
    CONSTRAINT raw_attendance_logs_manual_ck CHECK (
      source = 'IMPORT' OR (entered_by IS NOT NULL AND reason IS NOT NULL)),
    CONSTRAINT raw_attendance_logs_idem_uq
      UNIQUE NULLS NOT DISTINCT (employee_no_raw, logged_at, log_type, device_id)
  )`);
  await sql(
    'CREATE INDEX raw_attendance_logs_employee_idx ON raw_attendance_logs (employee_id, logged_at)',
  );
  await sql('CREATE INDEX raw_attendance_logs_batch_idx ON raw_attendance_logs (batch_id)');
  // Insert-only: no DELETE, and the only UPDATE is linking an unknown employee (NULL -> id).
  await sql(`CREATE FUNCTION raw_attendance_logs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND OLD.employee_id IS NULL AND NEW.employee_id IS NOT NULL
         AND (to_jsonb(NEW) - 'employee_id') = (to_jsonb(OLD) - 'employee_id') THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'raw_attendance_logs is insert-only (% rejected)', TG_OP
        USING ERRCODE = 'insufficient_privilege';
    END $$`);
  await sql(`CREATE TRIGGER raw_attendance_logs_insert_only
    BEFORE UPDATE OR DELETE ON raw_attendance_logs
    FOR EACH ROW EXECUTE FUNCTION raw_attendance_logs_guard()`);

  await sql(`CREATE TABLE attendance_declared_breaks (
    employee_id uuid NOT NULL REFERENCES employees(id),
    work_date date NOT NULL,
    minutes smallint NOT NULL,
    batch_id uuid NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (employee_id, work_date),
    CONSTRAINT attendance_declared_breaks_minutes_ck CHECK (minutes BETWEEN 0 AND 1440)
  )`);

  await sql(`CREATE TABLE attendance_log_voids (
    log_id uuid PRIMARY KEY REFERENCES raw_attendance_logs(id),
    reason text NOT NULL,
    voided_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT attendance_log_voids_reason_ck CHECK (char_length(reason) BETWEEN 1 AND 500)
  )`);

  await sql(`CREATE TABLE attendance_day_resolutions (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_id uuid NOT NULL REFERENCES employees(id),
    work_date date NOT NULL,
    kind text NOT NULL,
    reason text NOT NULL,
    resolved_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT attendance_day_resolutions_uq UNIQUE (employee_id, work_date),
    CONSTRAINT attendance_day_resolutions_kind_ck CHECK (kind IN (${literals(RESOLUTION_KINDS)})),
    CONSTRAINT attendance_day_resolutions_reason_ck CHECK (char_length(reason) BETWEEN 1 AND 500)
  )`);

  await sql(`CREATE TABLE daily_attendance_records (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_id uuid NOT NULL REFERENCES employees(id),
    work_date date NOT NULL,
    shift_snapshot jsonb NULL,
    first_in timestamptz NULL,
    last_out timestamptz NULL,
    ${MINUTE_COLS.map((c) => `${c} integer NOT NULL DEFAULT 0`).join(',\n    ')},
    rest_day boolean NOT NULL DEFAULT false,
    holiday_ids uuid[] NOT NULL DEFAULT '{}',
    flags text[] NOT NULL DEFAULT '{}',
    status text NOT NULL,
    computed_from jsonb NOT NULL,
    payroll_period_id uuid NULL REFERENCES payroll_periods(id),
    approved boolean NOT NULL DEFAULT false,
    computed_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT daily_attendance_records_uq UNIQUE (employee_id, work_date),
    CONSTRAINT daily_attendance_records_status_ck CHECK (status IN (${literals(RECORD_STATUSES)})),
    CONSTRAINT daily_attendance_records_flags_ck CHECK (flags <@ ARRAY[${literals(FLAGS)}]::text[]),
    CONSTRAINT daily_attendance_records_minutes_ck CHECK (${MINUTE_COLS.map((c) => `${c} >= 0`).join(' AND ')})
  )`);
  await sql(
    'CREATE INDEX daily_attendance_records_date_idx ON daily_attendance_records (work_date)',
  );
  await sql(
    'CREATE INDEX daily_attendance_records_flags_idx ON daily_attendance_records USING gin (flags)',
  );
  await sql(
    'CREATE INDEX daily_attendance_records_period_idx ON daily_attendance_records (payroll_period_id)',
  );

  await sql(`CREATE TABLE attendance_adjustments (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_id uuid NOT NULL REFERENCES employees(id),
    work_date date NOT NULL,
    field text NOT NULL,
    old_value jsonb NULL,
    new_value jsonb NULL,
    reason text NOT NULL,
    source text NOT NULL,
    ref_id uuid NULL,
    actor_id uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT attendance_adjustments_source_ck CHECK (source IN (${literals(ADJUSTMENT_SOURCES)})),
    CONSTRAINT attendance_adjustments_field_ck CHECK (char_length(field) BETWEEN 1 AND 60),
    CONSTRAINT attendance_adjustments_reason_ck CHECK (char_length(reason) BETWEEN 1 AND 500)
  )`);
  await sql(
    'CREATE INDEX attendance_adjustments_employee_idx ON attendance_adjustments (employee_id, work_date)',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('DROP TABLE IF EXISTS attendance_adjustments');
  await sql('DROP TABLE IF EXISTS daily_attendance_records');
  await sql('DROP TABLE IF EXISTS attendance_day_resolutions');
  await sql('DROP TABLE IF EXISTS attendance_log_voids');
  await sql('DROP TABLE IF EXISTS attendance_declared_breaks');
  await sql('DROP TABLE IF EXISTS raw_attendance_logs');
  await sql('DROP FUNCTION IF EXISTS raw_attendance_logs_guard()');
}
