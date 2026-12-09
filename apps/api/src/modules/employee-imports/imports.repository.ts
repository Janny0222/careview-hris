import type {
  ImportBatchStatus,
  ImportIssueCode,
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

export interface ProfileRow {
  id: string;
  name: string;
  kind: string;
  headerSignature: string;
  mapping: ColumnMapping;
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
}

const CHANGE_COLUMNS: Record<keyof BatchChanges, { col: string; cast?: string }> = {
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
      sets.push(cast ? `${col} = CAST(:c_${key} AS ${cast})` : `${col} = :c_${key}`);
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

  /** The latest `valid_from` of each history table for an employee. */
  async latestValidFrom(
    employeeId: string,
  ): Promise<{ employment: string | null; status: string | null; salary: string | null }> {
    const rows = await sequelize.query<{
      employment: string | null;
      status: string | null;
      salary: string | null;
    }>(
      `SELECT
         (SELECT max(valid_from) FROM employment_history WHERE employee_id = :id)::text AS employment,
         (SELECT max(valid_from) FROM employee_status_history WHERE employee_id = :id)::text AS status,
         (SELECT max(valid_from) FROM salary_history WHERE employee_id = :id)::text AS salary`,
      { replacements: { id: employeeId }, type: QueryTypes.SELECT },
    );
    return rows[0]!;
  },

  async listProfiles(): Promise<ProfileRow[]> {
    return sequelize.query<ProfileRow>(
      `SELECT ${PROFILE_COLS} FROM import_mapping_profiles ORDER BY name`,
      { type: QueryTypes.SELECT },
    );
  },

  async findProfile(id: string, transaction?: Transaction, lock = false) {
    const rows = await sequelize.query<ProfileRow>(
      `SELECT ${PROFILE_COLS} FROM import_mapping_profiles WHERE id = :id${lock ? ' FOR UPDATE' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  /** The most recently updated employee profile for a header signature. */
  async profileForSignature(signature: string, transaction?: Transaction) {
    const rows = await sequelize.query<ProfileRow>(
      `SELECT ${PROFILE_COLS} FROM import_mapping_profiles
       WHERE kind = 'EMPLOYEE' AND header_signature = :signature
       ORDER BY updated_at DESC, id DESC LIMIT 1`,
      { replacements: { signature }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  async insertProfile(
    values: {
      name: string;
      headerSignature: string;
      mapping: ColumnMapping;
      dateFormat: ImportDateFormat;
    },
    actorId: string,
    transaction: Transaction,
  ): Promise<ProfileRow> {
    const rows = await sequelize.query<ProfileRow>(
      `INSERT INTO import_mapping_profiles (name, header_signature, mapping, date_format,
         created_by, updated_by)
       VALUES (:name, :headerSignature, CAST(:mapping AS jsonb), :dateFormat, :actorId, :actorId)
       RETURNING ${PROFILE_COLS}`,
      {
        replacements: { ...values, mapping: json(values.mapping), actorId },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return rows[0]!;
  },

  /** Conditional update: null when the stored version is not `version`. */
  async updateProfile(
    id: string,
    version: number,
    changes: { name?: string; mapping?: ColumnMapping; dateFormat?: ImportDateFormat },
    actorId: string,
    transaction: Transaction,
  ): Promise<ProfileRow | null> {
    const rows = await sequelize.query<ProfileRow>(
      `UPDATE import_mapping_profiles SET
         name = COALESCE(:name, name),
         mapping = COALESCE(CAST(:mapping AS jsonb), mapping),
         date_format = COALESCE(:dateFormat, date_format),
         version = version + 1, updated_at = now(), updated_by = :actorId
       WHERE id = :id AND version = :version RETURNING ${PROFILE_COLS}`,
      {
        replacements: {
          id,
          version,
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

  async deleteProfile(id: string, transaction: Transaction): Promise<void> {
    await sequelize.query('DELETE FROM import_mapping_profiles WHERE id = :id', {
      replacements: { id },
      transaction,
    });
  },
};
export type ImportsRepository = typeof importsRepository;
