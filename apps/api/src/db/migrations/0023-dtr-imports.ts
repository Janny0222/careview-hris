import type { QueryInterface } from 'sequelize';

const AUDIT_COLS = `
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  updated_by uuid NULL`;

const literals = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/** Frozen literals (F6: the employee-import lifecycle): a migration must not drift. */
const BATCH_STATUSES = [
  'UPLOADED',
  'PARSED',
  'MAPPED',
  'VALIDATING',
  'VALIDATED',
  'CONFIRMED',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
const ROW_STATUSES = ['VALID', 'WARNING', 'INVALID', 'DUPLICATE', 'SKIPPED'] as const;
const FORMATS = ['A', 'B'] as const;
const DATE_FORMATS = ['ISO', 'MDY', 'DMY'] as const;
const PROFILE_KINDS_BEFORE = ['EMPLOYEE'] as const;
const PROFILE_KINDS = ['EMPLOYEE', 'DTR_A', 'DTR_B'] as const;
/** Longest range, both ends included. */
const MAX_RANGE_DAYS = 31;

/**
 * DTR import staging (Phase 4): batches over a date range and their validated rows. Rows are not
 * encrypted (Decision 13: employee number, timestamps and device id only). Raw logs and declared
 * breaks written by a commit point back at their batch. Mapping profiles gain the DTR kinds.
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);

  await sql(
    'ALTER TABLE import_mapping_profiles DROP CONSTRAINT import_mapping_profiles_kind_check',
  );
  await sql(`ALTER TABLE import_mapping_profiles ADD CONSTRAINT import_mapping_profiles_kind_check
    CHECK (kind IN (${literals(PROFILE_KINDS)}))`);

  await sql(`CREATE TABLE attendance_import_batches (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    format text NOT NULL,
    range_start date NOT NULL,
    range_end date NOT NULL,
    file_id uuid NOT NULL REFERENCES files(id),
    file_sha256 char(64) NOT NULL,
    original_name text NOT NULL,
    status text NOT NULL,
    sheet_name text NULL,
    header_row integer NULL CHECK (header_row >= 1),
    headers jsonb NULL,
    column_mapping jsonb NULL,
    date_format text NOT NULL DEFAULT 'ISO',
    mapping_profile_id uuid NULL REFERENCES import_mapping_profiles(id) ON DELETE SET NULL,
    override_reason text NULL,
    stats jsonb NULL,
    error_report_file_id uuid NULL REFERENCES files(id),
    validate_job_id uuid NULL,
    commit_job_id uuid NULL,
    uploaded_by uuid NULL REFERENCES users(id),
    confirmed_by uuid NULL REFERENCES users(id),
    confirmed_at timestamptz NULL,
    completed_at timestamptz NULL,${AUDIT_COLS},
    CONSTRAINT attendance_import_batches_format_ck CHECK (format IN (${literals(FORMATS)})),
    CONSTRAINT attendance_import_batches_status_ck CHECK (status IN (${literals(BATCH_STATUSES)})),
    CONSTRAINT attendance_import_batches_date_format_ck CHECK (date_format IN (${literals(DATE_FORMATS)})),
    CONSTRAINT attendance_import_batches_range_ck
      CHECK (range_end >= range_start AND range_end - range_start < ${MAX_RANGE_DAYS}),
    CONSTRAINT attendance_import_batches_override_ck
      CHECK (override_reason IS NULL OR char_length(override_reason) BETWEEN 1 AND 500)
  )`);
  await sql(
    'CREATE INDEX attendance_import_batches_sha_idx ON attendance_import_batches (file_sha256)',
  );
  await sql(
    'CREATE INDEX attendance_import_batches_created_idx ON attendance_import_batches (created_at DESC)',
  );
  await sql(
    'CREATE INDEX attendance_import_batches_profile_idx ON attendance_import_batches (mapping_profile_id)',
  );

  await sql(`CREATE TABLE attendance_import_rows (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    batch_id uuid NOT NULL REFERENCES attendance_import_batches(id) ON DELETE CASCADE,
    row_no integer NOT NULL CHECK (row_no >= 1),
    employee_no text NULL,
    employee_id uuid NULL REFERENCES employees(id),
    payload jsonb NOT NULL,
    status text NOT NULL,
    issues jsonb NOT NULL DEFAULT '[]',
    committed_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT attendance_import_rows_status_ck CHECK (status IN (${literals(ROW_STATUSES)})),
    CONSTRAINT attendance_import_rows_batch_row_uq UNIQUE (batch_id, row_no)
  )`);
  await sql(
    'CREATE INDEX attendance_import_rows_batch_status_idx ON attendance_import_rows (batch_id, status, row_no)',
  );
  await sql(
    'CREATE INDEX attendance_import_rows_employee_idx ON attendance_import_rows (employee_id)',
  );

  await sql(`ALTER TABLE raw_attendance_logs ADD CONSTRAINT raw_attendance_logs_batch_fk
    FOREIGN KEY (batch_id) REFERENCES attendance_import_batches(id)`);
  await sql(`ALTER TABLE attendance_declared_breaks ADD CONSTRAINT attendance_declared_breaks_batch_fk
    FOREIGN KEY (batch_id) REFERENCES attendance_import_batches(id)`);
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql(
    'ALTER TABLE attendance_declared_breaks DROP CONSTRAINT IF EXISTS attendance_declared_breaks_batch_fk',
  );
  await sql(
    'ALTER TABLE raw_attendance_logs DROP CONSTRAINT IF EXISTS raw_attendance_logs_batch_fk',
  );
  await sql('DROP TABLE IF EXISTS attendance_import_rows');
  await sql('DROP TABLE IF EXISTS attendance_import_batches');
  await sql("DELETE FROM import_mapping_profiles WHERE kind <> 'EMPLOYEE'");
  await sql(
    'ALTER TABLE import_mapping_profiles DROP CONSTRAINT import_mapping_profiles_kind_check',
  );
  await sql(`ALTER TABLE import_mapping_profiles ADD CONSTRAINT import_mapping_profiles_kind_check
    CHECK (kind IN (${literals(PROFILE_KINDS_BEFORE)}))`);
}
