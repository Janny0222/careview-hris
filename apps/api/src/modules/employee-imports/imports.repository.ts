import type {
  ImportBatchStatus,
  ImportCommitResult,
  ImportIssueCode,
  ImportMode,
  ImportRowAction,
  ImportRowStatus,
  ImportStats,
} from '@careview/shared';
import type { ColumnMapping, ImportDateFormat } from '@careview/validation';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

export interface ImportIssue {
  code: ImportIssueCode;
  field?: string;
  message: string;
}

export interface BatchRow {
  id: string;
  fileId: string;
  fileSha256: string;
  originalName: string;
  status: ImportBatchStatus;
  sheetName: string | null;
  headerRow: number | null;
  headers: string[] | null;
  columnMapping: ColumnMapping | null;
  dateFormat: ImportDateFormat;
  mappingProfileId: string | null;
  mode: string | null;
  sensitiveGroups: string[];
  reason: string | null;
  stats: ImportStats | null;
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

export interface StagedRow {
  rowNo: number;
  employeeNo: string | null;
  payloadEnc: Buffer;
  status: ImportRowStatus;
  action: ImportRowAction;
  issues: ImportIssue[];
}

export interface StoredRow extends StagedRow {
  entityId: string | null;
}

interface CodeRef {
  id: string;
  code: string;
}

export interface LatestEmployment {
  validFrom: string;
  branch: CodeRef;
  department: CodeRef;
  position: CodeRef;
  costCenter: CodeRef | null;
  employmentType: CodeRef;
}

/** The latest row of each history table of an employee (null when there is none). */
export interface LatestHistory {
  employment: LatestEmployment | null;
  status: { validFrom: string; status: string } | null;
  salary: {
    validFrom: string;
    salaryType: string;
    baseRate: string;
    isMinimumWageEarner: boolean;
  } | null;
}

/** `import_mapping_profiles.kind`: the employee wizard and each DTR format keep their own (F19). */
export type ProfileKind = 'EMPLOYEE' | 'DTR_A' | 'DTR_B';
const EMPLOYEE_KINDS: readonly ProfileKind[] = ['EMPLOYEE'];

export interface ProfileRow<M = ColumnMapping> {
  id: string;
  name: string;
  kind: ProfileKind;
  headerSignature: string;
  mapping: M;
  dateFormat: ImportDateFormat;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const BATCH_COLS = `id, file_id AS "fileId", file_sha256 AS "fileSha256",
  original_name AS "originalName", status, sheet_name AS "sheetName", header_row AS "headerRow",
  headers, column_mapping AS "columnMapping", date_format AS "dateFormat",
  mapping_profile_id AS "mappingProfileId", mode, sensitive_groups AS "sensitiveGroups", reason,
  stats, error_report_file_id AS "errorReportFileId", validate_job_id AS "validateJobId",
  commit_job_id AS "commitJobId", uploaded_by AS "uploadedBy", confirmed_by AS "confirmedBy",
  confirmed_at AS "confirmedAt", completed_at AS "completedAt", version,
  created_at AS "createdAt", updated_at AS "updatedAt", updated_by AS "updatedBy"`;

const PROFILE_COLS = `id, name, kind, header_signature AS "headerSignature", mapping,
  date_format AS "dateFormat", version, created_at AS "createdAt", updated_at AS "updatedAt"`;

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});
const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

/** Batch columns a write may set, keyed as the code names them. */
export interface BatchChanges {
  status?: ImportBatchStatus;
  sheetName?: string | null;
  headerRow?: number | null;
  headers?: string[] | null;
  columnMapping?: ColumnMapping | null;
  dateFormat?: ImportDateFormat;
  mappingProfileId?: string | null;
  stats?: ImportStats | null;
  errorReportFileId?: string | null;
  validateJobId?: string | null;
  mode?: ImportMode | null;
  sensitiveGroups?: string[];
  reason?: string | null;
  commitJobId?: string | null;
  confirmedBy?: string | null;
  confirmedAt?: Date | null;
  completedAt?: Date | null;
}

const CHANGE_COLUMNS: Record<keyof BatchChanges, { col: string; cast?: 'jsonb' | 'text[]' }> = {
  status: { col: 'status' },
  sheetName: { col: 'sheet_name' },
  headerRow: { col: 'header_row' },
  headers: { col: 'headers', cast: 'jsonb' },
  columnMapping: { col: 'column_mapping', cast: 'jsonb' },
  dateFormat: { col: 'date_format' },
  mappingProfileId: { col: 'mapping_profile_id' },
  stats: { col: 'stats', cast: 'jsonb' },
  errorReportFileId: { col: 'error_report_file_id' },
  validateJobId: { col: 'validate_job_id' },
  mode: { col: 'mode' },
  sensitiveGroups: { col: 'sensitive_groups', cast: 'text[]' },
  reason: { col: 'reason' },
  commitJobId: { col: 'commit_job_id' },
  confirmedBy: { col: 'confirmed_by' },
  confirmedAt: { col: 'confirmed_at' },
  completedAt: { col: 'completed_at' },
};

export const importsRepository = {
  async insertBatch(
    values: {
      fileId: string;
      fileSha256: string;
      originalName: string;
      status: ImportBatchStatus;
      sheetName: string;
      headerRow: number;
      headers: string[];
      columnMapping: ColumnMapping;
      dateFormat: ImportDateFormat;
      mappingProfileId: string | null;
      actorId: string;
    },
    transaction: Transaction,
  ): Promise<BatchRow> {
    const rows = await sequelize.query<BatchRow>(
      `INSERT INTO employee_import_batches (file_id, file_sha256, original_name, status,
         sheet_name, header_row, headers, column_mapping, date_format, mapping_profile_id,
         uploaded_by, created_by, updated_by)
       VALUES (:fileId, :fileSha256, :originalName, :status, :sheetName, :headerRow,
         CAST(:headers AS jsonb), CAST(:columnMapping AS jsonb), :dateFormat, :mappingProfileId,
         :actorId, :actorId, :actorId)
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

  async findBatch(id: string, transaction?: Transaction, lock = false): Promise<BatchRow | null> {
    const rows = await sequelize.query<BatchRow>(
      `SELECT ${BATCH_COLS} FROM employee_import_batches WHERE id = :id${lock ? ' FOR UPDATE' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  async listBatches(q: {
    page: number;
    pageSize: number;
    status?: ImportBatchStatus | undefined;
  }): Promise<{ rows: BatchRow[]; total: number }> {
    const where = q.status ? 'WHERE status = :status' : '';
    const replacements = {
      status: q.status ?? null,
      limit: q.pageSize,
      offset: (q.page - 1) * q.pageSize,
    };
    const [count] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM employee_import_batches ${where}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<BatchRow>(
      `SELECT ${BATCH_COLS} FROM employee_import_batches ${where}
       ORDER BY created_at DESC, id DESC LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    return { rows, total: count?.n ?? 0 };
  },

  /** Applies `changes`, bumps the version and returns the row. */
  async updateBatch(
    id: string,
    changes: BatchChanges,
    actorId: string | null,
    transaction: Transaction,
  ): Promise<BatchRow> {
    const sets: string[] = [];
    const replacements: Record<string, unknown> = { id, actorId };
    for (const [key, value] of Object.entries(changes)) {
      const { col, cast } = CHANGE_COLUMNS[key as keyof BatchChanges];
      if (cast === 'text[]') {
        // Sent as a JSON array, so an empty list needs no special case.
        sets.push(`${col} = ARRAY(SELECT jsonb_array_elements_text(CAST(:c_${key} AS jsonb)))`);
      } else {
        sets.push(cast ? `${col} = CAST(:c_${key} AS ${cast})` : `${col} = :c_${key}`);
      }
      replacements[`c_${key}`] = cast ? json(value) : (value ?? null);
    }
    const rows = await sequelize.query<BatchRow>(
      `UPDATE employee_import_batches
       SET ${[...sets, 'version = version + 1', 'updated_at = now()', 'updated_by = COALESCE(:actorId, updated_by)'].join(', ')}
       WHERE id = :id RETURNING ${BATCH_COLS}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0]!;
  },

  async deleteRows(batchId: string, transaction: Transaction): Promise<void> {
    await sequelize.query('DELETE FROM employee_import_rows WHERE batch_id = :batchId', {
      replacements: { batchId },
      transaction,
    });
  },

  /** Inserts staged rows (one statement per call; callers pass chunks). */
  async insertRows(batchId: string, rows: StagedRow[], transaction: Transaction): Promise<void> {
    if (rows.length === 0) return;
    const bind: unknown[] = [batchId];
    const values = rows.map((r) => {
      const base = bind.length;
      bind.push(r.rowNo, r.employeeNo, r.payloadEnc, r.status, r.action, JSON.stringify(r.issues));
      const p = (i: number) => `$${base + i}`;
      return `($1, ${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}::jsonb)`;
    });
    await sequelize.query(
      `INSERT INTO employee_import_rows (batch_id, row_no, employee_no, payload_enc, status,
         action, issues) VALUES ${values.join(', ')}`,
      { bind, transaction },
    );
  },

  async listRows(
    batchId: string,
    q: { page: number; pageSize: number; status?: ImportRowStatus | undefined },
  ): Promise<{ rows: StoredRow[]; total: number }> {
    const where = `batch_id = :batchId${q.status ? ' AND status = :status' : ''}`;
    const replacements = {
      batchId,
      status: q.status ?? null,
      limit: q.pageSize,
      offset: (q.page - 1) * q.pageSize,
    };
    const [count] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM employee_import_rows WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<StoredRow>(
      `SELECT row_no AS "rowNo", employee_no AS "employeeNo", payload_enc AS "payloadEnc", status,
         action, issues, entity_id AS "entityId"
       FROM employee_import_rows WHERE ${where} ORDER BY row_no LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    return { rows, total: count?.n ?? 0 };
  },

  /** A setting's raw JSON value, or undefined. */
  async setting(key: string, transaction?: Transaction): Promise<unknown> {
    const rows = await sequelize.query<{ value: unknown }>(
      'SELECT value FROM system_settings WHERE key = :key',
      { replacements: { key }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0]?.value;
  },

  /** Live and archived employees whose number is in `nos`. */
  async employeesByNo(nos: string[]): Promise<Map<string, { id: string; archived: boolean }>> {
    const out = new Map<string, { id: string; archived: boolean }>();
    if (nos.length === 0) return out;
    const rows = await sequelize.query<{ id: string; no: string; archived: boolean }>(
      `SELECT id, employee_no AS no, archived_at IS NOT NULL AS archived
       FROM employees WHERE employee_no IN (:nos)`,
      { replacements: { nos }, type: QueryTypes.SELECT },
    );
    for (const r of rows) out.set(r.no, { id: r.id, archived: r.archived });
    return out;
  },

  /** blind index -> employee id, for the given gov-ID column and hashes. */
  async employeesByGovHash(type: string, hashes: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (hashes.length === 0) return out;
    const rows = await sequelize.query<{ hash: string; employeeId: string }>(
      `SELECT ${type}_hash AS hash, employee_id AS "employeeId" FROM employee_gov_ids
       WHERE ${type}_hash IN (:hashes)`,
      { replacements: { hashes }, type: QueryTypes.SELECT },
    );
    for (const r of rows) out.set(r.hash, r.employeeId);
    return out;
  },

  /** lower(company email) -> employee id. */
  async employeesByCompanyEmail(emails: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (emails.length === 0) return out;
    const rows = await sequelize.query<{ email: string; id: string }>(
      `SELECT lower(company_email) AS email, id FROM employees
       WHERE company_email IN (:emails)`,
      { replacements: { emails }, type: QueryTypes.SELECT },
    );
    for (const r of rows) out.set(r.email, r.id);
    return out;
  },

  /**
   * The latest row of each history table (possibly future-dated): the row a new change follows
   * and is compared against (Decision 11), not the row covering today.
   */
  async latestHistory(employeeId: string): Promise<LatestHistory> {
    const q = <T extends object>(sql: string) =>
      sequelize.query<T>(sql, { replacements: { id: employeeId }, type: QueryTypes.SELECT });
    const [employment] = await q<LatestEmployment>(
      `SELECT eh.valid_from::text AS "validFrom",
         json_build_object('id', b.id, 'code', b.code) AS branch,
         json_build_object('id', d.id, 'code', d.code) AS department,
         json_build_object('id', p.id, 'code', p.code) AS position,
         CASE WHEN cc.id IS NULL THEN NULL ELSE json_build_object('id', cc.id, 'code', cc.code) END
           AS "costCenter",
         json_build_object('id', et.id, 'code', et.code) AS "employmentType"
       FROM employment_history eh
       JOIN branches b ON b.id = eh.branch_id
       JOIN departments d ON d.id = eh.department_id
       JOIN positions p ON p.id = eh.position_id
       LEFT JOIN cost_centers cc ON cc.id = eh.cost_center_id
       JOIN employment_types et ON et.id = eh.employment_type_id
       WHERE eh.employee_id = :id ORDER BY eh.valid_from DESC LIMIT 1`,
    );
    const [status] = await q<LatestHistory['status'] & object>(
      `SELECT valid_from::text AS "validFrom", status FROM employee_status_history
       WHERE employee_id = :id ORDER BY valid_from DESC LIMIT 1`,
    );
    const [salary] = await q<LatestHistory['salary'] & object>(
      `SELECT valid_from::text AS "validFrom", salary_type AS "salaryType",
         base_rate::text AS "baseRate", is_minimum_wage_earner AS "isMinimumWageEarner"
       FROM salary_history WHERE employee_id = :id ORDER BY valid_from DESC LIMIT 1`,
    );
    return { employment: employment ?? null, status: status ?? null, salary: salary ?? null };
  },

  /** VALID and WARNING rows the commit has not processed yet. */
  async countPendingRows(batchId: string): Promise<number> {
    const [row] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM employee_import_rows
       WHERE batch_id = :batchId AND status IN ('VALID', 'WARNING') AND committed_at IS NULL`,
      { replacements: { batchId }, type: QueryTypes.SELECT },
    );
    return row?.n ?? 0;
  },

  /** The next `limit` unprocessed VALID and WARNING rows, locked, in row order. */
  async pendingRows(
    batchId: string,
    limit: number,
    transaction: Transaction,
  ): Promise<StoredRow[]> {
    return sequelize.query<StoredRow>(
      `SELECT row_no AS "rowNo", employee_no AS "employeeNo", payload_enc AS "payloadEnc", status,
         action, issues, entity_id AS "entityId"
       FROM employee_import_rows
       WHERE batch_id = :batchId AND status IN ('VALID', 'WARNING') AND committed_at IS NULL
       ORDER BY row_no LIMIT :limit FOR UPDATE`,
      { replacements: { batchId, limit }, type: QueryTypes.SELECT, transaction },
    );
  },

  /** Records what the commit did with a row; `committed_at` marks it processed. */
  async markRowProcessed(
    batchId: string,
    rowNo: number,
    outcome: {
      status: ImportRowStatus;
      action: ImportRowAction;
      issues: ImportIssue[];
      entityId: string | null;
    },
    transaction: Transaction,
  ): Promise<void> {
    await sequelize.query(
      `UPDATE employee_import_rows SET status = :status, action = :action,
         issues = CAST(:issues AS jsonb), entity_id = :entityId, committed_at = now()
       WHERE batch_id = :batchId AND row_no = :rowNo`,
      {
        replacements: { batchId, rowNo, ...outcome, issues: JSON.stringify(outcome.issues) },
        transaction,
      },
    );
  },

  /** A live employee's id by number, or null. */
  /**
   * Locks the employees with these numbers, in id order. A commit chunk takes these locks before
   * its first audited write, so it never waits on an employee while it holds the audit-chain lock
   * (a manual edit locks its employee first and then the audit lock).
   */
  async lockEmployees(employeeNos: string[], transaction: Transaction): Promise<void> {
    if (employeeNos.length === 0) return;
    await sequelize.query(
      'SELECT id FROM employees WHERE employee_no IN (:employeeNos) ORDER BY id FOR UPDATE',
      { replacements: { employeeNos }, type: QueryTypes.SELECT, transaction },
    );
  },

  async liveEmployeeId(employeeNo: string, transaction: Transaction): Promise<string | null> {
    const rows = await sequelize.query<{ id: string }>(
      'SELECT id FROM employees WHERE employee_no = :employeeNo AND archived_at IS NULL',
      { replacements: { employeeNo }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0]?.id ?? null;
  },

  /**
   * Batch totals from the processed rows, so they cover every commit attempt: committed rows
   * keep their status and are counted by action (an update that wrote nothing is NONE); a row
   * the commit failed is INVALID with `committed_at` set.
   */
  async commitTotals(batchId: string, transaction: Transaction): Promise<ImportCommitResult> {
    const [row] = await sequelize.query<ImportCommitResult>(
      `SELECT
         count(*) FILTER (WHERE done AND ok AND action = 'CREATE')::int AS created,
         count(*) FILTER (WHERE done AND ok AND action = 'UPDATE')::int AS updated,
         count(*) FILTER (WHERE done AND ok AND action = 'NONE')::int AS unchanged,
         count(*) FILTER (WHERE status = 'SKIPPED')::int AS skipped,
         count(*) FILTER (WHERE done AND status = 'INVALID')::int AS failed,
         (SELECT count(*)::int FROM salary_history s
            JOIN employee_import_rows u ON u.entity_id = s.employee_id
           WHERE s.import_batch_id = :batchId AND u.batch_id = :batchId
             AND u.action = 'UPDATE' AND u.committed_at IS NOT NULL) AS "salaryChangesApplied"
       FROM (SELECT status, action, committed_at IS NOT NULL AS done,
               status IN ('VALID', 'WARNING') AS ok
             FROM employee_import_rows WHERE batch_id = :batchId) r`,
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    );
    return row!;
  },

  /** Rows for the error report: invalid (including failed at commit), duplicate and skipped. */
  async reportRows(
    batchId: string,
  ): Promise<{ rowNo: number; status: ImportRowStatus; issues: ImportIssue[] }[]> {
    return sequelize.query(
      `SELECT row_no AS "rowNo", status, issues FROM employee_import_rows
       WHERE batch_id = :batchId AND status IN ('INVALID', 'DUPLICATE', 'SKIPPED')
       ORDER BY row_no`,
      { replacements: { batchId }, type: QueryTypes.SELECT },
    );
  },

  /** Profiles of the given kinds (the employee wizard sees EMPLOYEE only). */
  async listProfiles(kinds: readonly ProfileKind[] = EMPLOYEE_KINDS): Promise<ProfileRow[]> {
    return sequelize.query<ProfileRow>(
      `SELECT ${PROFILE_COLS} FROM import_mapping_profiles WHERE kind IN (:kinds) ORDER BY name`,
      { replacements: { kinds: [...kinds] }, type: QueryTypes.SELECT },
    );
  },

  /** A profile of one of `kinds`; another kind's profile is not found. */
  async findProfile(
    id: string,
    transaction?: Transaction,
    lock = false,
    kinds: readonly ProfileKind[] = EMPLOYEE_KINDS,
  ) {
    const rows = await sequelize.query<ProfileRow>(
      `SELECT ${PROFILE_COLS} FROM import_mapping_profiles
       WHERE id = :id AND kind IN (:kinds)${lock ? ' FOR UPDATE' : ''}`,
      { replacements: { id, kinds: [...kinds] }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  /** The most recently updated profile of `kind` for a header signature. */
  async profileForSignature(
    signature: string,
    transaction?: Transaction,
    kind: ProfileKind = 'EMPLOYEE',
  ) {
    const rows = await sequelize.query<ProfileRow>(
      `SELECT ${PROFILE_COLS} FROM import_mapping_profiles
       WHERE kind = :kind AND header_signature = :signature
       ORDER BY updated_at DESC, id DESC LIMIT 1`,
      { replacements: { signature, kind }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  async insertProfile(
    values: {
      name: string;
      headerSignature: string;
      mapping: Partial<Record<string, number>>;
      dateFormat: ImportDateFormat;
      kind?: ProfileKind;
    },
    actorId: string,
    transaction: Transaction,
  ): Promise<ProfileRow> {
    const rows = await sequelize.query<ProfileRow>(
      `INSERT INTO import_mapping_profiles (name, kind, header_signature, mapping, date_format,
         created_by, updated_by)
       VALUES (:name, :kind, :headerSignature, CAST(:mapping AS jsonb), :dateFormat, :actorId,
         :actorId)
       RETURNING ${PROFILE_COLS}`,
      {
        replacements: {
          ...values,
          kind: values.kind ?? 'EMPLOYEE',
          mapping: json(values.mapping),
          actorId,
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return rows[0]!;
  },

  /** Conditional update: null when the stored version is not `version` or the kind differs. */
  async updateProfile(
    id: string,
    version: number,
    changes: { name?: string; mapping?: ColumnMapping; dateFormat?: ImportDateFormat },
    actorId: string,
    transaction: Transaction,
    kinds: readonly ProfileKind[] = EMPLOYEE_KINDS,
  ): Promise<ProfileRow | null> {
    const rows = await sequelize.query<ProfileRow>(
      `UPDATE import_mapping_profiles SET
         name = COALESCE(:name, name),
         mapping = COALESCE(CAST(:mapping AS jsonb), mapping),
         date_format = COALESCE(:dateFormat, date_format),
         version = version + 1, updated_at = now(), updated_by = :actorId
       WHERE id = :id AND version = :version AND kind IN (:kinds) RETURNING ${PROFILE_COLS}`,
      {
        replacements: {
          id,
          version,
          kinds: [...kinds],
          actorId,
          name: changes.name ?? null,
          mapping: json(changes.mapping),
          dateFormat: changes.dateFormat ?? null,
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return rows[0] ?? null;
  },

  async deleteProfile(
    id: string,
    transaction: Transaction,
    kinds: readonly ProfileKind[] = EMPLOYEE_KINDS,
  ): Promise<void> {
    await sequelize.query(
      'DELETE FROM import_mapping_profiles WHERE id = :id AND kind IN (:kinds)',
      {
        replacements: { id, kinds: [...kinds] },
        transaction,
      },
    );
  },
};
export type ImportsRepository = typeof importsRepository;
