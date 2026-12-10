import type { QueryInterface } from 'sequelize';

const AUDIT_COLS = `
  archived_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  updated_by uuid NULL`;

const inList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/** Frozen on purpose (like 0011): a migration must not drift when the live constant does. */
const DOCUMENT_CATEGORIES = [
  'CONTRACT',
  'GOVERNMENT_FORM',
  'IDENTIFICATION',
  'CERTIFICATE',
  'PERFORMANCE',
  'OTHER',
] as const;

/**
 * `files` holds one row per stored blob; `retention_until` lives here only (a document's
 * retention is its file's). `employee_documents` links a file to an employee. A file is never
 * served unless its scan_status is CLEAN or NOT_REQUIRED.
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);

  await sql(`CREATE TABLE files (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    storage_key text NOT NULL UNIQUE,
    original_name text NOT NULL,
    mime text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
    sha256 char(64) NOT NULL,
    scan_status text NOT NULL
      CHECK (scan_status IN ('PENDING', 'CLEAN', 'INFECTED', 'ERROR', 'NOT_REQUIRED')),
    scan_signature text NULL,
    scanned_at timestamptz NULL,
    retention_until date NULL,
    uploaded_by uuid NULL REFERENCES users(id),${AUDIT_COLS}
  )`);

  await sql(`CREATE TABLE employee_documents (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_id uuid NOT NULL REFERENCES employees(id),
    category text NOT NULL CHECK (category IN (${inList(DOCUMENT_CATEGORIES)})),
    file_id uuid NOT NULL UNIQUE REFERENCES files(id),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    employee_visible boolean NOT NULL DEFAULT false,
    uploaded_by uuid NULL REFERENCES users(id),${AUDIT_COLS}
  )`);
  await sql(
    'CREATE INDEX employee_documents_employee_idx ON employee_documents (employee_id, created_at)',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('DROP TABLE IF EXISTS employee_documents');
  await qi.sequelize.query('DROP TABLE IF EXISTS files');
}
