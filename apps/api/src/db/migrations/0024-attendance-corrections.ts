import type { QueryInterface } from 'sequelize';

/** Frozen literals: a migration must not drift when the live constants do. */
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];
const literals = (values: string[]) => values.map((v) => `'${v}'`).join(', ');

/**
 * Attendance correction requests (Phase 4 Task 11): an employee proposes the IN/OUT logs that
 * should exist on one work date, with a reason and an optional scanned proof file; a reviewer
 * approves (CORRECTION logs are inserted, pointing back here) or rejects it. One PENDING request
 * per employee and work date. `raw_attendance_logs.correction_request_id` gets its foreign key,
 * and a CORRECTION log must name its request (and only a CORRECTION log may).
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);

  await sql(`CREATE TABLE attendance_correction_requests (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    employee_id uuid NOT NULL REFERENCES employees(id),
    work_date date NOT NULL,
    current_snapshot jsonb NOT NULL,
    requested jsonb NOT NULL,
    reason text NOT NULL,
    file_id uuid NULL REFERENCES files(id),
    status text NOT NULL DEFAULT 'PENDING',
    requested_by uuid NOT NULL REFERENCES users(id),
    reviewed_by uuid NULL REFERENCES users(id),
    reviewed_at timestamptz NULL,
    review_note text NULL,
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT attendance_correction_requests_status_ck CHECK (status IN (${literals(STATUSES)})),
    CONSTRAINT attendance_correction_requests_reason_ck CHECK (char_length(reason) BETWEEN 10 AND 500),
    CONSTRAINT attendance_correction_requests_note_ck
      CHECK (review_note IS NULL OR char_length(review_note) BETWEEN 1 AND 500),
    CONSTRAINT attendance_correction_requests_review_ck CHECK (
      (status IN ('APPROVED', 'REJECTED')) = (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
    CONSTRAINT attendance_correction_requests_reject_note_ck
      CHECK (status <> 'REJECTED' OR review_note IS NOT NULL)
  )`);
  await sql(`CREATE UNIQUE INDEX attendance_correction_requests_pending_uq
    ON attendance_correction_requests (employee_id, work_date) WHERE status = 'PENDING'`);
  await sql(`CREATE INDEX attendance_correction_requests_employee_idx
    ON attendance_correction_requests (employee_id, created_at DESC)`);
  await sql(`CREATE INDEX attendance_correction_requests_status_idx
    ON attendance_correction_requests (status, created_at DESC)`);
  await sql(
    'CREATE INDEX attendance_correction_requests_file_idx ON attendance_correction_requests (file_id)',
  );

  await sql(`ALTER TABLE raw_attendance_logs ADD CONSTRAINT raw_attendance_logs_correction_fk
    FOREIGN KEY (correction_request_id) REFERENCES attendance_correction_requests(id)`);
  await sql(`ALTER TABLE raw_attendance_logs ADD CONSTRAINT raw_attendance_logs_correction_ck
    CHECK ((source = 'CORRECTION') = (correction_request_id IS NOT NULL))`);
  await sql(`CREATE INDEX raw_attendance_logs_correction_idx ON raw_attendance_logs (correction_request_id)
    WHERE correction_request_id IS NOT NULL`);
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('DROP INDEX IF EXISTS raw_attendance_logs_correction_idx');
  await sql(
    'ALTER TABLE raw_attendance_logs DROP CONSTRAINT IF EXISTS raw_attendance_logs_correction_ck',
  );
  await sql(
    'ALTER TABLE raw_attendance_logs DROP CONSTRAINT IF EXISTS raw_attendance_logs_correction_fk',
  );
  await sql('DROP TABLE IF EXISTS attendance_correction_requests');
}
