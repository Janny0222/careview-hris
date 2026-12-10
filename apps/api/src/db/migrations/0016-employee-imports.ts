import type { QueryInterface } from 'sequelize';

const AUDIT_COLS = `
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  updated_by uuid NULL`;

const inList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/** Frozen on purpose (like 0011): a migration must not drift when the live constant does. */
const IMPORT_BATCH_STATUSES = [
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
const IMPORT_ROW_STATUSES = ['VALID', 'WARNING', 'INVALID', 'DUPLICATE', 'SKIPPED'] as const;
const DATE_FORMATS = `'ISO', 'MDY', 'DMY'`;

/**
 * Employee import staging. A batch points at its private source file; each data row is staged
 * with its payload encrypted (Decision 9): only the employee number, status, action and issue
 * codes stay in clear. Mapping profiles remember a column mapping by header signature.
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);

  await sql(`CREATE TABLE import_mapping_profiles (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 120),
    kind text NOT NULL DEFAULT 'EMPLOYEE' CHECK (kind IN ('EMPLOYEE')),
    header_signature char(64) NOT NULL,
    mapping jsonb NOT NULL,
    date_format text NOT NULL DEFAULT 'ISO' CHECK (date_format IN (${DATE_FORMATS})),${AUDIT_COLS}
  )`);
  await sql(
    'CREATE INDEX import_mapping_profiles_signature_idx ON import_mapping_profiles (kind, header_signature)',
  );

  await sql(`CREATE TABLE employee_import_batches (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    file_id uuid NOT NULL REFERENCES files(id),
    file_sha256 char(64) NOT NULL,
    original_name text NOT NULL,
    status text NOT NULL CHECK (status IN (${inList(IMPORT_BATCH_STATUSES)})),
    sheet_name text NULL,
    header_row integer NULL CHECK (header_row >= 1),
    headers jsonb NULL,
    column_mapping jsonb NULL,
    date_format text NOT NULL DEFAULT 'ISO' CHECK (date_format IN (${DATE_FORMATS})),
    mapping_profile_id uuid NULL REFERENCES import_mapping_profiles(id) ON DELETE SET NULL,
    mode text NULL CHECK (mode IN ('CREATE_ONLY', 'UPDATE_ONLY', 'UPSERT')),
    sensitive_groups text[] NOT NULL DEFAULT '{}',
    reason text NULL,
    stats jsonb NULL,
    error_report_file_id uuid NULL REFERENCES files(id),
    validate_job_id uuid NULL,
    commit_job_id uuid NULL,
    uploaded_by uuid NULL REFERENCES users(id),
    confirmed_by uuid NULL REFERENCES users(id),
    confirmed_at timestamptz NULL,
    completed_at timestamptz NULL,${AUDIT_COLS}
  )`);
  await sql(
    'CREATE INDEX employee_import_batches_created_idx ON employee_import_batches (created_at DESC)',
  );
  await sql(
    'CREATE INDEX employee_import_batches_profile_idx ON employee_import_batches (mapping_profile_id)',
  );

  await sql(`CREATE TABLE employee_import_rows (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    batch_id uuid NOT NULL REFERENCES employee_import_batches(id) ON DELETE CASCADE,
    row_no integer NOT NULL CHECK (row_no >= 1),
    employee_no text NULL,
    payload_enc bytea NOT NULL,
    status text NOT NULL CHECK (status IN (${inList(IMPORT_ROW_STATUSES)})),
    action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'NONE')),
    issues jsonb NOT NULL DEFAULT '[]',
    entity_id uuid NULL,
    committed_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT employee_import_rows_batch_row_uq UNIQUE (batch_id, row_no)
  )`);
  await sql(
    'CREATE INDEX employee_import_rows_batch_status_idx ON employee_import_rows (batch_id, status, row_no)',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('DROP TABLE IF EXISTS employee_import_rows');
  await qi.sequelize.query('DROP TABLE IF EXISTS employee_import_batches');
  await qi.sequelize.query('DROP TABLE IF EXISTS import_mapping_profiles');
}
