import type { CorrectionStatus } from '@careview/shared';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { manilaIso, manilaLocal } from './attendance.repository.ts';

const tx = (t?: Transaction) => (t ? { transaction: t } : {});

/** What the employee proposes: the logs that should exist (Manila wall times) and a note. */
export interface CorrectionRequested {
  logs: { at: string; type: 'IN' | 'OUT' }[];
  note: string | null;
}

/** A correction request as both the employee and the reviewer see it. */
export interface CorrectionDto {
  id: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  workDate: string;
  /** The day as it stood when the request was filed: record summary and the logs it used. */
  currentSnapshot: unknown;
  requested: CorrectionRequested;
  reason: string;
  proof: { originalName: string; mime: string; sizeBytes: number; scanStatus: string } | null;
  status: CorrectionStatus;
  requestedBy: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  version: number;
  createdAt: string;
}

export interface CorrectionRow extends CorrectionDto {
  fileId: string | null;
}

/** The fields a decision reads, from the request row locked FOR UPDATE. */
export interface CorrectionState {
  id: string;
  employeeId: string;
  workDate: string;
  status: CorrectionStatus;
  version: number;
  fileId: string | null;
}

const SELECT = `c.id, c.employee_id AS "employeeId", e.employee_no AS "employeeNo",
  e.last_name || ', ' || e.first_name AS "employeeName", to_char(c.work_date, 'YYYY-MM-DD') AS "workDate",
  c.current_snapshot AS "currentSnapshot", c.requested, c.reason, c.file_id AS "fileId",
  CASE WHEN f.id IS NULL THEN NULL ELSE json_build_object('originalName', f.original_name,
    'mime', f.mime, 'sizeBytes', f.size_bytes, 'scanStatus', f.scan_status) END AS proof,
  c.status, c.requested_by AS "requestedBy", c.reviewed_by AS "reviewedBy",
  ${manilaIso('c.reviewed_at')} AS "reviewedAt", c.review_note AS "reviewNote", c.version,
  ${manilaIso('c.created_at')} AS "createdAt"`;
const FROM = `attendance_correction_requests c JOIN employees e ON e.id = c.employee_id
  LEFT JOIN files f ON f.id = c.file_id`;

export const correctionsRepository = {
  /**
   * One request. With `employeeId` (the `/me` routes) the row must also belong to that employee,
   * so another employee's id simply finds nothing.
   */
  async find(id: string, employeeId?: string, t?: Transaction): Promise<CorrectionRow | null> {
    const rows = await sequelize.query<CorrectionRow>(
      `SELECT ${SELECT} FROM ${FROM}
       WHERE c.id = :id ${employeeId !== undefined ? 'AND c.employee_id = :employeeId' : ''}`,
      { replacements: { id, employeeId: employeeId ?? null }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ?? null;
  },

  /** Locks the request row FOR UPDATE (with `employeeId`: only when it is that employee's). */
  async lock(
    id: string,
    employeeId: string | undefined,
    t: Transaction,
  ): Promise<CorrectionState | null> {
    const rows = await sequelize.query<CorrectionState>(
      `SELECT id, employee_id AS "employeeId", to_char(work_date, 'YYYY-MM-DD') AS "workDate",
         status, version, file_id AS "fileId"
       FROM attendance_correction_requests
       WHERE id = :id ${employeeId !== undefined ? 'AND employee_id = :employeeId' : ''}
       FOR UPDATE`,
      {
        replacements: { id, employeeId: employeeId ?? null },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    return rows[0] ?? null;
  },

  /** Newest first; `employeeId` narrows to one employee (the `/me` list). */
  async list(q: {
    status?: CorrectionStatus | undefined;
    employeeId?: string;
    page: number;
    pageSize: number;
  }): Promise<{ rows: CorrectionRow[]; total: number }> {
    const where = ['true'];
    if (q.status) where.push('c.status = :status');
    if (q.employeeId !== undefined) where.push('c.employee_id = :employeeId');
    const clause = where.join(' AND ');
    const replacements = {
      status: q.status ?? null,
      employeeId: q.employeeId ?? null,
      limit: q.pageSize,
      offset: (q.page - 1) * q.pageSize,
    };
    const [{ total }] = (await sequelize.query<{ total: string }>(
      `SELECT count(*) AS total FROM attendance_correction_requests c WHERE ${clause}`,
      { replacements, type: QueryTypes.SELECT },
    )) as [{ total: string }];
    const rows = await sequelize.query<CorrectionRow>(
      `SELECT ${SELECT} FROM ${FROM} WHERE ${clause}
       ORDER BY c.created_at DESC, c.id DESC LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    return { rows, total: Number(total) };
  },

  async hasPending(employeeId: string, workDate: string): Promise<boolean> {
    const rows = await sequelize.query(
      `SELECT 1 FROM attendance_correction_requests
       WHERE employee_id = :employeeId AND work_date = CAST(:workDate AS date) AND status = 'PENDING'`,
      { replacements: { employeeId, workDate }, type: QueryTypes.SELECT },
    );
    return rows.length > 0;
  },

  async insert(
    r: {
      employeeId: string;
      workDate: string;
      currentSnapshot: unknown;
      requested: CorrectionRequested;
      reason: string;
      fileId: string | null;
      requestedBy: string;
    },
    t: Transaction,
  ): Promise<string> {
    const rows = await sequelize.query<{ id: string }>(
      `INSERT INTO attendance_correction_requests
         (employee_id, work_date, current_snapshot, requested, reason, file_id, requested_by)
       VALUES (:employeeId, :workDate, CAST(:currentSnapshot AS jsonb), CAST(:requested AS jsonb),
         :reason, :fileId, :requestedBy)
       RETURNING id`,
      {
        replacements: {
          ...r,
          currentSnapshot: JSON.stringify(r.currentSnapshot),
          requested: JSON.stringify(r.requested),
        },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    return rows[0]!.id;
  },

  /** Moves a PENDING request to its final status (a decision stamps the reviewer). */
  async setStatus(
    id: string,
    change:
      | { status: 'APPROVED' | 'REJECTED'; reviewedBy: string; note: string | null }
      | { status: 'CANCELLED' },
    t: Transaction,
  ): Promise<void> {
    const decided = change.status !== 'CANCELLED';
    await sequelize.query(
      `UPDATE attendance_correction_requests
       SET status = :status, reviewed_by = :reviewedBy, reviewed_at = ${decided ? 'now()' : 'NULL'},
         review_note = :note, version = version + 1, updated_at = now()
       WHERE id = :id AND status = 'PENDING'`,
      {
        replacements: {
          id,
          status: change.status,
          reviewedBy: decided ? change.reviewedBy : null,
          note: decided ? change.note : null,
        },
        transaction: t,
      },
    );
  },

  /**
   * Stored logs at exactly this instant and type that matter to an approval: the employee's own
   * logs (any source), and any log holding the idempotency key a CORRECTION insert would take
   * (same employee number, no device). Live rows come first.
   */
  storedAt(
    q: { employeeId: string; employeeNo: string; loggedAt: string; logType: 'IN' | 'OUT' },
    t: Transaction,
  ): Promise<{ id: string; source: string; voided: boolean; own: boolean; holdsKey: boolean }[]> {
    return sequelize.query(
      `SELECT l.id, l.source, (v.log_id IS NOT NULL) AS voided,
         (l.employee_id IS NOT DISTINCT FROM CAST(:employeeId AS uuid)) AS own,
         (l.employee_no_raw = :employeeNo AND l.device_id IS NULL) AS "holdsKey"
       FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
       WHERE l.logged_at = CAST(:loggedAt AS timestamptz) AND l.log_type = :logType
         AND (l.employee_id = :employeeId
           OR (l.employee_no_raw = :employeeNo AND l.device_id IS NULL))
       ORDER BY (v.log_id IS NULL) DESC, l.id`,
      { replacements: { ...q }, type: QueryTypes.SELECT, transaction: t },
    );
  },

  /** A CORRECTION log for an approved request (no device; points back at the request). */
  async insertCorrectionLog(
    log: {
      employeeId: string;
      employeeNo: string;
      loggedAt: string;
      logType: 'IN' | 'OUT';
      enteredBy: string;
      reason: string;
      requestId: string;
    },
    t: Transaction,
  ): Promise<{ id: string; at: string }> {
    const rows = await sequelize.query<{ id: string; at: string }>(
      `INSERT INTO raw_attendance_logs (source, employee_id, employee_no_raw, logged_at, log_type,
         entered_by, reason, correction_request_id)
       VALUES ('CORRECTION', :employeeId, :employeeNo, CAST(:loggedAt AS timestamptz), :logType,
         :enteredBy, :reason, :requestId)
       RETURNING id, ${manilaLocal('logged_at')} AS at`,
      { replacements: { ...log }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]!;
  },
};

export type CorrectionsRepository = typeof correctionsRepository;
