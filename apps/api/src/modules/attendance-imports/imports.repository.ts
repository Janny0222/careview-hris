import { DTR_SUPERSEDED_VOID_PREFIX } from '@careview/shared';
import type {
  DtrFormat,
  DtrImportStats,
  ImportBatchStatus,
  ImportRowStatus,
} from '@careview/shared';
import type { DtrColumnMapping, ImportDateFormat, ListDtrImportsQuery } from '@careview/validation';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { manilaLocal } from '../attendance/attendance.repository.ts';
import type { DtrNormalizeIssueCode } from './parse/normalize-a.ts';

export type DtrRowIssueCode = DtrNormalizeIssueCode;

export interface DtrIssue {
  code: DtrRowIssueCode;
  field?: string;
  severity: 'ERROR' | 'WARNING';
  message: string;
}

/** A log a staged row becomes at commit; `at` is Manila wall time `YYYY-MM-DDTHH:mm:ss`. */
export interface DtrLogPayload {
  at: string;
  type: 'IN' | 'OUT' | null;
  deviceId: string | null;
}

/**
 * The normalized row (`attendance_import_rows.payload`). Format A: one log, no work date. Format
 * B: an IN and an OUT log (device `SUMMARY`), the work date, the declared break and, for a
 * SUMMARY_CHANGED row, `supersedes` (the stored live SUMMARY logs of that day the commit voids,
 * F12) and `restores` (stored SUMMARY logs with the row's own keys that an earlier import voided
 * as superseded; the commit un-voids them, see {@link SUPERSEDED_VOID_PREFIX}).
 */
export interface DtrRowPayload {
  logs: DtrLogPayload[];
  workDate: string | null;
  breakMinutes: number | null;
  remarks?: string | null;
  supersedes?: string[];
  restores?: string[];
}

/**
 * The void reason a DTR commit writes for a log it supersedes: this prefix and the batch id
 * (`supersededReason`). Only voids with this reason are undone when a later import brings the
 * same log back; a void entered by a person (any other reason, which may not use this reserved
 * prefix) always stands.
 */
export const SUPERSEDED_VOID_PREFIX = DTR_SUPERSEDED_VOID_PREFIX;
export const supersededReason = (batchId: string) => `${SUPERSEDED_VOID_PREFIX}${batchId}`;

/** A stored log found by its idempotency key: its id and, when voided, the void reason. */
export interface StoredLogRef {
  id: string;
  deviceId: string | null;
  voidReason: string | null;
}

export interface DtrBatchRow {
  id: string;
  format: DtrFormat;
  rangeStart: string;
  rangeEnd: string;
  fileId: string;
  fileSha256: string;
  originalName: string;
  status: ImportBatchStatus;
  sheetName: string | null;
  headerRow: number | null;
  headers: string[] | null;
  columnMapping: DtrColumnMapping | null;
  dateFormat: ImportDateFormat;
  mappingProfileId: string | null;
  overrideReason: string | null;
  stats: DtrImportStats | null;
  errorReportFileId: string | null;
  validateJobId: string | null;
  commitJobId: string | null;
  uploadedBy: string | null;
  confirmedBy: string | null;
  confirmedAt: Date | null;
  completedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  updatedBy: string | null;
}

export interface DtrStagedRow {
  rowNo: number;
  employeeNo: string | null;
  employeeId: string | null;
  payload: DtrRowPayload;
  status: ImportRowStatus;
  issues: DtrIssue[];
}

export interface DtrStoredRow extends DtrStagedRow {
  committedAt: Date | null;
}

/** A live (not voided) stored SUMMARY log of a Format B day. */
export interface StoredSummaryLog {
  id: string;
  employeeNo: string;
  workDate: string | null;
  at: string;
  type: 'IN' | 'OUT' | null;
}

const BATCH_COLS = `id, format, to_char(range_start, 'YYYY-MM-DD') AS "rangeStart",
  to_char(range_end, 'YYYY-MM-DD') AS "rangeEnd", file_id AS "fileId",
  file_sha256 AS "fileSha256", original_name AS "originalName", status, sheet_name AS "sheetName",
  header_row AS "headerRow", headers, column_mapping AS "columnMapping",
  date_format AS "dateFormat", mapping_profile_id AS "mappingProfileId",
  override_reason AS "overrideReason", stats, error_report_file_id AS "errorReportFileId",
  validate_job_id AS "validateJobId", commit_job_id AS "commitJobId",
  uploaded_by AS "uploadedBy", confirmed_by AS "confirmedBy", confirmed_at AS "confirmedAt",
  completed_at AS "completedAt", version, created_at AS "createdAt", updated_at AS "updatedAt",
  updated_by AS "updatedBy"`;

const ROW_COLS = `row_no AS "rowNo", employee_no AS "employeeNo", employee_id AS "employeeId",
  payload, status, issues, committed_at AS "committedAt"`;

/** Batch states whose file counts as imported for the duplicate-file rule (doc 08 §6). */
const IMPORTED_STATUSES: readonly ImportBatchStatus[] = [
  'CONFIRMED',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
];

/**
 * The staged rows a commit writes (on `attendance_import_rows`): VALID or WARNING rows matched to
 * an employee (ALREADY_IMPORTED ones included: their logs meet ON CONFLICT DO NOTHING and are
 * counted as already imported), and rows whose only error is UNKNOWN_EMPLOYEE (F20: stored with
 * `employee_id` NULL, doc 08 §5). A row the commit finds on a locked date becomes INVALID
 * PERIOD_LOCKED and so drops out.
 */
const COMMITTABLE = `((status IN ('VALID', 'WARNING') AND employee_id IS NOT NULL)
  OR (status = 'INVALID' AND employee_id IS NULL AND employee_no IS NOT NULL
    AND issues @> '[{"code": "UNKNOWN_EMPLOYEE"}]'::jsonb
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(issues) i
      WHERE i->>'severity' = 'ERROR' AND i->>'code' <> 'UNKNOWN_EMPLOYEE')))`;

/** First key of the DTR file advisory lock (`'DTRF'`): confirms of one file serialise. */
const DTR_FILE_LOCK_NAMESPACE = 0x44545246;

/** A log the commit inserts. */
export interface DtrLogInsert {
  employeeId: string | null;
  employeeNo: string;
  /** Manila wall time `YYYY-MM-DDTHH:mm:ss`. */
  at: string;
  type: 'IN' | 'OUT' | null;
  deviceId: string | null;
  sourceRow: number;
  raw: Record<string, unknown> | null;
}

/** An unmatched log a relink can link: its employee number matches a live employee now. */
export interface RelinkCandidate {
  id: string;
  employeeId: string;
  employeeNo: string;
  batchId: string | null;
  /** Manila calendar date of the log. */
  date: string;
  deviceId: string | null;
  raw: { workDate?: string; breakMinutes?: number | null } | null;
}

export interface UnmatchedGroup {
  employeeNoRaw: string;
  logCount: number;
  /** Manila wall time of the first and last log. */
  firstAt: string;
  lastAt: string;
  batchIds: string[];
  /** The live employee the number matches now (a relink would link the logs), else null. */
  employee: { id: string; employeeNo: string; name: string } | null;
}

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});
const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

/** Batch columns a write may set, keyed as the code names them. */
export interface DtrBatchChanges {
  status?: ImportBatchStatus;
  sheetName?: string | null;
  headerRow?: number | null;
  headers?: string[] | null;
  columnMapping?: DtrColumnMapping | null;
  dateFormat?: ImportDateFormat;
  mappingProfileId?: string | null;
  overrideReason?: string | null;
  stats?: DtrImportStats | null;
  errorReportFileId?: string | null;
  validateJobId?: string | null;
  commitJobId?: string | null;
  confirmedBy?: string | null;
  confirmedAt?: Date | null;
  completedAt?: Date | null;
}

const CHANGE_COLUMNS: Record<keyof DtrBatchChanges, { col: string; jsonb?: true }> = {
  status: { col: 'status' },
  sheetName: { col: 'sheet_name' },
  headerRow: { col: 'header_row' },
  headers: { col: 'headers', jsonb: true },
  columnMapping: { col: 'column_mapping', jsonb: true },
  dateFormat: { col: 'date_format' },
  mappingProfileId: { col: 'mapping_profile_id' },
  overrideReason: { col: 'override_reason' },
  stats: { col: 'stats', jsonb: true },
  errorReportFileId: { col: 'error_report_file_id' },
  validateJobId: { col: 'validate_job_id' },
  commitJobId: { col: 'commit_job_id' },
  confirmedBy: { col: 'confirmed_by' },
  confirmedAt: { col: 'confirmed_at' },
  completedAt: { col: 'completed_at' },
};

export const dtrImportsRepository = {
  async insertBatch(
    values: {
      format: DtrFormat;
      rangeStart: string;
      rangeEnd: string;
      fileId: string;
      fileSha256: string;
      originalName: string;
      status: ImportBatchStatus;
      sheetName: string;
      headerRow: number;
      headers: string[];
      columnMapping: Partial<Record<string, number>>;
      dateFormat: ImportDateFormat;
      mappingProfileId: string | null;
      actorId: string;
    },
    transaction: Transaction,
  ): Promise<DtrBatchRow> {
    const rows = await sequelize.query<DtrBatchRow>(
      `INSERT INTO attendance_import_batches (format, range_start, range_end, file_id,
         file_sha256, original_name, status, sheet_name, header_row, headers, column_mapping,
         date_format, mapping_profile_id, uploaded_by, created_by, updated_by)
       VALUES (:format, :rangeStart, :rangeEnd, :fileId, :fileSha256, :originalName, :status,
         :sheetName, :headerRow, CAST(:headers AS jsonb), CAST(:columnMapping AS jsonb),
         :dateFormat, :mappingProfileId, :actorId, :actorId, :actorId)
       RETURNING ${BATCH_COLS}`,
      {
        replacements: {
          ...values,
          headers: json(values.headers),
          columnMapping: json(values.columnMapping),
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return rows[0]!;
  },

  async findBatch(
    id: string,
    transaction?: Transaction,
    lock = false,
  ): Promise<DtrBatchRow | null> {
    const rows = await sequelize.query<DtrBatchRow>(
      `SELECT ${BATCH_COLS} FROM attendance_import_batches WHERE id = :id${lock ? ' FOR UPDATE' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  async listBatches(q: ListDtrImportsQuery): Promise<{ rows: DtrBatchRow[]; total: number }> {
    const where: string[] = [];
    if (q.status) where.push('status = :status');
    if (q.format) where.push('format = :format');
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const replacements = {
      status: q.status ?? null,
      format: q.format ?? null,
      limit: q.pageSize,
      offset: (q.page - 1) * q.pageSize,
    };
    const [count] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM attendance_import_batches ${clause}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<DtrBatchRow>(
      `SELECT ${BATCH_COLS} FROM attendance_import_batches ${clause}
       ORDER BY created_at DESC, id DESC LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    return { rows, total: count?.n ?? 0 };
  },

  /** Applies `changes`, bumps the version and returns the row. */
  async updateBatch(
    id: string,
    changes: DtrBatchChanges,
    actorId: string | null,
    transaction: Transaction,
  ): Promise<DtrBatchRow> {
    const sets: string[] = [];
    const replacements: Record<string, unknown> = { id, actorId };
    for (const [key, value] of Object.entries(changes)) {
      const { col, jsonb } = CHANGE_COLUMNS[key as keyof DtrBatchChanges];
      sets.push(jsonb ? `${col} = CAST(:c_${key} AS jsonb)` : `${col} = :c_${key}`);
      replacements[`c_${key}`] = jsonb ? json(value) : (value ?? null);
    }
    const rows = await sequelize.query<DtrBatchRow>(
      `UPDATE attendance_import_batches
       SET ${[...sets, 'version = version + 1', 'updated_at = now()', 'updated_by = COALESCE(:actorId, updated_by)'].join(', ')}
       WHERE id = :id RETURNING ${BATCH_COLS}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0]!;
  },

  /**
   * The most recent other batch of the same file whose range overlaps `[start, end]` and that was
   * confirmed (imported, importing or failed part way), or null (doc 08 §6).
   */
  async duplicateFileBatch(
    sha256: string,
    rangeStart: string,
    rangeEnd: string,
    excludeId: string,
    transaction?: Transaction,
  ): Promise<{ id: string } | null> {
    const rows = await sequelize.query<{ id: string }>(
      `SELECT id FROM attendance_import_batches
       WHERE file_sha256 = :sha256 AND id <> :excludeId AND status IN (:statuses)
         AND range_start <= CAST(:rangeEnd AS date) AND range_end >= CAST(:rangeStart AS date)
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      {
        replacements: {
          sha256,
          excludeId,
          rangeStart,
          rangeEnd,
          statuses: [...IMPORTED_STATUSES],
        },
        type: QueryTypes.SELECT,
        ...tx(transaction),
      },
    );
    return rows[0] ?? null;
  },

  async deleteRows(batchId: string, transaction: Transaction): Promise<void> {
    await sequelize.query('DELETE FROM attendance_import_rows WHERE batch_id = :batchId', {
      replacements: { batchId },
      transaction,
    });
  },

  /** Inserts staged rows (one statement per call; callers pass chunks). */
  async insertRows(batchId: string, rows: DtrStagedRow[], transaction: Transaction): Promise<void> {
    if (rows.length === 0) return;
    const bind: unknown[] = [batchId];
    const values = rows.map((r) => {
      const base = bind.length;
      bind.push(
        r.rowNo,
        r.employeeNo,
        r.employeeId,
        JSON.stringify(r.payload),
        r.status,
        JSON.stringify(r.issues),
      );
      const p = (i: number) => `$${base + i}`;
      return `($1, ${p(1)}, ${p(2)}, ${p(3)}::uuid, ${p(4)}::jsonb, ${p(5)}, ${p(6)}::jsonb)`;
    });
    await sequelize.query(
      `INSERT INTO attendance_import_rows (batch_id, row_no, employee_no, employee_id, payload,
         status, issues) VALUES ${values.join(', ')}`,
      { bind, transaction },
    );
  },

  async listRows(
    batchId: string,
    q: { page: number; pageSize: number; status?: ImportRowStatus | undefined },
  ): Promise<{ rows: DtrStoredRow[]; total: number }> {
    const where = `batch_id = :batchId${q.status ? ' AND status = :status' : ''}`;
    const replacements = {
      batchId,
      status: q.status ?? null,
      limit: q.pageSize,
      offset: (q.page - 1) * q.pageSize,
    };
    const [count] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM attendance_import_rows WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<DtrStoredRow>(
      `SELECT ${ROW_COLS} FROM attendance_import_rows WHERE ${where}
       ORDER BY row_no LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    return { rows, total: count?.n ?? 0 };
  },

  /**
   * Rows matched to an employee that a commit would not reject: VALID, WARNING (ALREADY_IMPORTED
   * included) and DUPLICATE. The preview lists their employees; only usable rows add logs.
   */
  matchedRows(batchId: string): Promise<DtrStoredRow[]> {
    return sequelize.query<DtrStoredRow>(
      `SELECT ${ROW_COLS} FROM attendance_import_rows
       WHERE batch_id = :batchId AND status IN ('VALID', 'WARNING', 'DUPLICATE')
         AND employee_id IS NOT NULL
       ORDER BY row_no`,
      { replacements: { batchId }, type: QueryTypes.SELECT },
    );
  },

  /**
   * VALID and WARNING rows matched to an employee, except ALREADY_IMPORTED ones: the rows whose
   * logs a commit would add.
   */
  usableRows(batchId: string): Promise<DtrStoredRow[]> {
    return sequelize.query<DtrStoredRow>(
      `SELECT ${ROW_COLS} FROM attendance_import_rows
       WHERE batch_id = :batchId AND status IN ('VALID', 'WARNING') AND employee_id IS NOT NULL
         AND NOT issues @> '[{"code": "ALREADY_IMPORTED"}]'::jsonb
       ORDER BY row_no`,
      { replacements: { batchId }, type: QueryTypes.SELECT },
    );
  },

  /**
   * The stored logs of these employee numbers in `[fromTs, toTs)` by idempotency key
   * ({@link logKey}, Manila wall time), voided ones included (the unique key covers them) with
   * their void reason.
   */
  async existingLogKeys(
    nos: string[],
    fromTs: string,
    toTs: string,
  ): Promise<Map<string, StoredLogRef>> {
    const out = new Map<string, StoredLogRef>();
    if (nos.length === 0) return out;
    const rows = await sequelize.query<{
      id: string;
      no: string;
      at: string;
      type: string | null;
      deviceId: string | null;
      voidReason: string | null;
    }>(
      `SELECT l.id, l.employee_no_raw AS no, ${manilaLocal('l.logged_at')} AS at,
         l.log_type AS type, l.device_id AS "deviceId", v.reason AS "voidReason"
       FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
       WHERE l.employee_no_raw IN (:nos) AND l.logged_at >= CAST(:fromTs AS timestamptz)
         AND l.logged_at < CAST(:toTs AS timestamptz)`,
      { replacements: { nos, fromTs, toTs }, type: QueryTypes.SELECT },
    );
    for (const r of rows) {
      out.set(logKey(r.no, r.at, r.type, r.deviceId), {
        id: r.id,
        deviceId: r.deviceId,
        voidReason: r.voidReason,
      });
    }
    return out;
  },

  /** Live stored SUMMARY logs (Format B) of these employee numbers in `[fromTs, toTs)`. */
  summaryLogs(nos: string[], fromTs: string, toTs: string): Promise<StoredSummaryLog[]> {
    if (nos.length === 0) return Promise.resolve([]);
    return sequelize.query<StoredSummaryLog>(
      `SELECT l.id, l.employee_no_raw AS "employeeNo", l.raw->>'workDate' AS "workDate",
         ${manilaLocal('l.logged_at')} AS at, l.log_type AS type
       FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
       WHERE l.device_id = 'SUMMARY' AND v.log_id IS NULL AND l.employee_no_raw IN (:nos)
         AND l.logged_at >= CAST(:fromTs AS timestamptz) AND l.logged_at < CAST(:toTs AS timestamptz)`,
      { replacements: { nos, fromTs, toTs }, type: QueryTypes.SELECT },
    );
  },

  /** `employee_no` and display name of these employees. */
  employeeLabels(ids: string[]): Promise<{ id: string; employeeNo: string; name: string }[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return sequelize.query(
      `SELECT id, employee_no AS "employeeNo", last_name || ', ' || first_name AS name
       FROM employees WHERE id IN (:ids) ORDER BY employee_no`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    );
  },

  // ---- confirm and commit ----------------------------------------------------------------------

  /** Serialises confirms of one file (sha256) so the duplicate-file rule sees the other's. */
  async lockFile(sha256: string, transaction: Transaction): Promise<void> {
    await sequelize.query('SELECT pg_advisory_xact_lock(:ns, hashtext(:sha256))', {
      replacements: { ns: DTR_FILE_LOCK_NAMESPACE, sha256 },
      transaction,
    });
  },

  /** Committable rows not yet committed, in row order, locked for this chunk. */
  pendingCommitRows(batchId: string, limit: number, transaction: Transaction) {
    return sequelize.query<DtrStoredRow>(
      `SELECT ${ROW_COLS} FROM attendance_import_rows
       WHERE batch_id = :batchId AND committed_at IS NULL AND ${COMMITTABLE}
       ORDER BY row_no LIMIT :limit FOR UPDATE`,
      { replacements: { batchId, limit }, type: QueryTypes.SELECT, transaction },
    );
  },

  async countPendingCommitRows(batchId: string): Promise<number> {
    const [row] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM attendance_import_rows
       WHERE batch_id = :batchId AND committed_at IS NULL AND ${COMMITTABLE}`,
      { replacements: { batchId }, type: QueryTypes.SELECT },
    );
    return row?.n ?? 0;
  },

  /**
   * Inserts logs of the batch with ON CONFLICT DO NOTHING on the idempotency key (Decision 15),
   * one statement per call (callers pass at most 500). Returns how many were inserted.
   */
  async insertLogs(batchId: string, logs: DtrLogInsert[], transaction: Transaction) {
    if (logs.length === 0) return 0;
    const [rows] = await sequelize.query(
      `INSERT INTO raw_attendance_logs (batch_id, source, employee_id, employee_no_raw, logged_at,
         log_type, device_id, source_row, raw)
       SELECT :batchId, 'IMPORT', l."employeeId", l."employeeNo",
         CAST(l.at || '+08:00' AS timestamptz), l.type, l."deviceId", l."sourceRow", l.raw
       FROM jsonb_to_recordset(CAST(:logs AS jsonb)) AS l("employeeId" uuid, "employeeNo" text,
         at text, type text, "deviceId" text, "sourceRow" integer, raw jsonb)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      { replacements: { batchId, logs: JSON.stringify(logs) }, transaction },
    );
    return (rows as unknown[]).length;
  },

  /** Voids logs (a void already there stands); returns the ids this call voided. */
  async insertVoids(
    logIds: string[],
    reason: string,
    voidedBy: string,
    transaction: Transaction,
  ): Promise<string[]> {
    if (logIds.length === 0) return [];
    const rows = await sequelize.query<{ logId: string }>(
      `INSERT INTO attendance_log_voids (log_id, reason, voided_by)
       SELECT x, :reason, :voidedBy FROM unnest(CAST(ARRAY[:logIds] AS uuid[])) AS x
       ON CONFLICT (log_id) DO NOTHING
       RETURNING log_id AS "logId"`,
      { replacements: { logIds, reason, voidedBy }, type: QueryTypes.SELECT, transaction },
    );
    return rows.map((r) => r.logId);
  },

  /**
   * Deletes the voids of these logs whose reason starts with `prefix` (an import's supersede; a
   * person's void is never removed). Returns the removed voids.
   */
  deleteVoids(
    logIds: string[],
    prefix: string,
    transaction: Transaction,
  ): Promise<{ logId: string; reason: string }[]> {
    if (logIds.length === 0) return Promise.resolve([]);
    return sequelize.query(
      `DELETE FROM attendance_log_voids
       WHERE log_id IN (:logIds) AND left(reason, char_length(:prefix)) = :prefix
       RETURNING log_id AS "logId", reason`,
      { replacements: { logIds, prefix }, type: QueryTypes.SELECT, transaction },
    );
  },

  /**
   * Declares the break of each (employee, work date); `minutes: null` removes it (a blank Break
   * Minutes means no declared break).
   */
  async writeBreaks(
    batchId: string,
    breaks: { employeeId: string; workDate: string; minutes: number | null }[],
    transaction: Transaction,
  ): Promise<void> {
    const set = breaks.filter((b) => b.minutes !== null);
    const cleared = breaks.filter((b) => b.minutes === null);
    if (set.length > 0) {
      await sequelize.query(
        `INSERT INTO attendance_declared_breaks (employee_id, work_date, minutes, batch_id)
         SELECT b."employeeId", b."workDate", b.minutes, :batchId
         FROM jsonb_to_recordset(CAST(:rows AS jsonb))
           AS b("employeeId" uuid, "workDate" date, minutes smallint)
         ON CONFLICT (employee_id, work_date) DO UPDATE SET minutes = EXCLUDED.minutes,
           batch_id = EXCLUDED.batch_id, updated_at = now()`,
        { replacements: { batchId, rows: JSON.stringify(set) }, transaction },
      );
    }
    if (cleared.length > 0) {
      await sequelize.query(
        `DELETE FROM attendance_declared_breaks d
         USING jsonb_to_recordset(CAST(:rows AS jsonb)) AS b("employeeId" uuid, "workDate" date)
         WHERE d.employee_id = b."employeeId" AND d.work_date = b."workDate"`,
        { replacements: { rows: JSON.stringify(cleared) }, transaction },
      );
    }
  },

  /** Marks rows committed; `lockedIssue` turns them INVALID with that issue added instead. */
  async markRowsCommitted(
    batchId: string,
    rowNos: number[],
    transaction: Transaction,
    lockedIssue?: DtrIssue,
  ): Promise<void> {
    if (rowNos.length === 0) return;
    const invalidate = lockedIssue
      ? `, status = 'INVALID', issues = issues || CAST(:issue AS jsonb)`
      : '';
    await sequelize.query(
      `UPDATE attendance_import_rows SET committed_at = now()${invalidate}
       WHERE batch_id = :batchId AND row_no IN (:rowNos)`,
      {
        replacements: {
          batchId,
          rowNos,
          issue: lockedIssue ? JSON.stringify([lockedIssue]) : null,
        },
        transaction,
      },
    );
  },

  /**
   * The batch's final stats: the row counts recounted from the staged rows (same meanings as at
   * validation), and the log counts of the commit, all read from what is stored (adjustment rows
   * carry the batch id in `ref_id`), so exact after any number of retries.
   */
  async commitStats(batchId: string, transaction: Transaction): Promise<DtrImportStats> {
    const [row] = await sequelize.query<DtrImportStats & { attempted: number }>(
      `SELECT count(*)::int AS total,
         count(*) FILTER (WHERE status = 'VALID')::int AS valid,
         count(*) FILTER (WHERE status = 'WARNING')::int AS warning,
         count(*) FILTER (WHERE status = 'INVALID')::int AS invalid,
         count(*) FILTER (WHERE status = 'DUPLICATE')::int AS duplicate,
         count(*) FILTER (WHERE issues @> '[{"code": "UNKNOWN_EMPLOYEE"}]'::jsonb)::int
           AS "unknownEmployee",
         count(*) FILTER (WHERE issues @> '[{"code": "ALREADY_IMPORTED"}]'::jsonb)::int
           AS "alreadyImported",
         COALESCE(sum(jsonb_array_length(payload->'logs'))
           FILTER (WHERE committed_at IS NOT NULL AND ${COMMITTABLE}), 0)::int AS attempted,
         (SELECT count(*)::int FROM raw_attendance_logs WHERE batch_id = :batchId)
           AS "logsInserted",
         (SELECT count(*)::int FROM attendance_adjustments
           WHERE ref_id = :batchId AND field = 'log_link') AS "logsLinked",
         (SELECT count(*)::int FROM attendance_adjustments
           WHERE ref_id = :batchId AND field = 'log_void' AND new_value->>'voided' = 'true')
           AS "logsSuperseded",
         (SELECT count(*)::int FROM attendance_adjustments
           WHERE ref_id = :batchId AND field = 'log_void' AND new_value->>'voided' = 'false')
           AS "logsRestored"
       FROM attendance_import_rows WHERE batch_id = :batchId`,
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    );
    const { attempted, ...counts } = row!;
    return { ...counts, logsAlreadyStored: attempted - counts.logsInserted! };
  },

  // ---- unmatched logs ----------------------------------------------------------------------------

  /** Logs stored with `employee_id` NULL, grouped by employee number. */
  async listUnmatched(q: {
    page: number;
    pageSize: number;
  }): Promise<{ rows: UnmatchedGroup[]; total: number }> {
    const [count] = await sequelize.query<{ n: number }>(
      `SELECT count(DISTINCT employee_no_raw)::int AS n FROM raw_attendance_logs
       WHERE employee_id IS NULL`,
      { type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<
      Omit<UnmatchedGroup, 'employee'> & {
        employeeId: string | null;
        employeeNo: string | null;
        name: string | null;
      }
    >(
      `SELECT g.no AS "employeeNoRaw", g.n AS "logCount", g."firstAt", g."lastAt", g."batchIds",
         e.id AS "employeeId", e.employee_no AS "employeeNo",
         e.last_name || ', ' || e.first_name AS name
       FROM (SELECT employee_no_raw AS no, count(*)::int AS n,
               ${manilaLocal('min(logged_at)')} AS "firstAt",
               ${manilaLocal('max(logged_at)')} AS "lastAt",
               array_remove(array_agg(DISTINCT batch_id), NULL) AS "batchIds"
             FROM raw_attendance_logs WHERE employee_id IS NULL GROUP BY employee_no_raw) g
       LEFT JOIN employees e ON e.employee_no = g.no
       ORDER BY g.no LIMIT :limit OFFSET :offset`,
      {
        replacements: { limit: q.pageSize, offset: (q.page - 1) * q.pageSize },
        type: QueryTypes.SELECT,
      },
    );
    return {
      rows: rows.map(({ employeeId, employeeNo, name, ...g }) => ({
        ...g,
        employee: employeeId ? { id: employeeId, employeeNo: employeeNo!, name: name! } : null,
      })),
      total: count?.n ?? 0,
    };
  },

  /**
   * Unmatched logs (optionally of one employee number) whose number matches an employee now,
   * archived ones included (the relink date-checks each log against the employment, I5),
   * row-locked for the relink unless `lock` is false.
   */
  relinkCandidates(employeeNoRaw: string | null, transaction: Transaction, lock = true) {
    return sequelize.query<RelinkCandidate>(
      `SELECT l.id, e.id AS "employeeId", e.employee_no AS "employeeNo", l.batch_id AS "batchId",
         to_char(l.logged_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS date,
         l.device_id AS "deviceId", l.raw
       FROM raw_attendance_logs l
       JOIN employees e ON e.employee_no = l.employee_no_raw
       WHERE l.employee_id IS NULL ${employeeNoRaw !== null ? 'AND l.employee_no_raw = :no' : ''}
       ORDER BY l.logged_at, l.id${lock ? ' FOR UPDATE OF l' : ''}`,
      { replacements: { no: employeeNoRaw }, type: QueryTypes.SELECT, transaction },
    );
  },

  /**
   * Links unmatched logs to their employee: the only UPDATE the raw-log trigger allows
   * (`employee_id` from NULL). Returns how many rows were linked.
   */
  async linkLogs(
    links: { id: string; employeeId: string }[],
    transaction: Transaction,
  ): Promise<number> {
    if (links.length === 0) return 0;
    const [rows] = await sequelize.query(
      `UPDATE raw_attendance_logs l SET employee_id = k."employeeId"
       FROM jsonb_to_recordset(CAST(:links AS jsonb)) AS k(id uuid, "employeeId" uuid)
       WHERE l.id = k.id AND l.employee_id IS NULL
       RETURNING l.id`,
      { replacements: { links: JSON.stringify(links) }, transaction },
    );
    return (rows as unknown[]).length;
  },

  /** Inserts declared breaks that are not there yet (a relinked summary day). */
  async insertMissingBreaks(
    breaks: { employeeId: string; workDate: string; minutes: number; batchId: string | null }[],
    transaction: Transaction,
  ): Promise<{ employeeId: string; workDate: string; minutes: number }[]> {
    if (breaks.length === 0) return [];
    return sequelize.query(
      `INSERT INTO attendance_declared_breaks (employee_id, work_date, minutes, batch_id)
       SELECT b."employeeId", b."workDate", b.minutes, b."batchId"
       FROM jsonb_to_recordset(CAST(:rows AS jsonb))
         AS b("employeeId" uuid, "workDate" date, minutes smallint, "batchId" uuid)
       ON CONFLICT (employee_id, work_date) DO NOTHING
       RETURNING employee_id AS "employeeId", to_char(work_date, 'YYYY-MM-DD') AS "workDate",
         minutes`,
      { replacements: { rows: JSON.stringify(breaks) }, type: QueryTypes.SELECT, transaction },
    );
  },

  /**
   * Links stored logs with these idempotency keys that have no employee to the given employee
   * (the permitted UPDATE, `employee_id` from NULL only). Returns the linked logs with the
   * `sourceRow` of the key that matched.
   */
  async linkLogsByKey(
    keys: DtrLogInsert[],
    transaction: Transaction,
  ): Promise<{ id: string; employeeId: string; sourceRow: number }[]> {
    if (keys.length === 0) return [];
    return sequelize.query(
      `UPDATE raw_attendance_logs l SET employee_id = k."employeeId"
       FROM jsonb_to_recordset(CAST(:keys AS jsonb)) AS k("employeeId" uuid, "employeeNo" text,
         at text, type text, "deviceId" text, "sourceRow" integer)
       WHERE l.employee_id IS NULL AND l.employee_no_raw = k."employeeNo"
         AND l.logged_at = CAST(k.at || '+08:00' AS timestamptz)
         AND l.log_type IS NOT DISTINCT FROM k.type AND l.device_id IS NOT DISTINCT FROM k."deviceId"
       RETURNING l.id, k."employeeId", k."sourceRow"`,
      { replacements: { keys: JSON.stringify(keys) }, type: QueryTypes.SELECT, transaction },
    );
  },

  /** Of these log ids, the ones not voided now. */
  async liveLogIds(ids: string[], transaction: Transaction): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await sequelize.query<{ id: string }>(
      `SELECT l.id FROM raw_attendance_logs l
       WHERE l.id IN (:ids)
         AND NOT EXISTS (SELECT 1 FROM attendance_log_voids v WHERE v.log_id = l.id)
       ORDER BY l.id`,
      { replacements: { ids }, type: QueryTypes.SELECT, transaction },
    );
    return rows.map((r) => r.id);
  },

  /** Employees of the batch's committed matched rows (processed after the commit). */
  async committedEmployees(batchId: string, transaction: Transaction): Promise<string[]> {
    const rows = await sequelize.query<{ id: string }>(
      `SELECT DISTINCT employee_id AS id FROM attendance_import_rows
       WHERE batch_id = :batchId AND committed_at IS NOT NULL AND employee_id IS NOT NULL
         AND status IN ('VALID', 'WARNING')`,
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    );
    return rows.map((r) => r.id);
  },

  /** Range of each batch. */
  batchRanges(ids: string[]): Promise<{ id: string; rangeStart: string; rangeEnd: string }[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return sequelize.query(
      `SELECT id, to_char(range_start, 'YYYY-MM-DD') AS "rangeStart",
         to_char(range_end, 'YYYY-MM-DD') AS "rangeEnd"
       FROM attendance_import_batches WHERE id IN (:ids) ORDER BY range_start, id`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    );
  },
};
export type DtrImportsRepository = typeof dtrImportsRepository;

/** The `raw_attendance_logs` idempotency key (Decision 15) as one string. */
export function logKey(
  employeeNo: string,
  at: string,
  type: string | null,
  deviceId: string | null,
): string {
  return JSON.stringify([employeeNo, at, type, deviceId]);
}
