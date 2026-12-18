import { DISCREPANCY_CLEARED_BY, DISCREPANCY_KINDS, type DiscrepancyKind } from '@careview/shared';
import type { ListAttendanceRecordsQuery } from '@careview/validation';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import type {
  AttendanceAdjustmentDto,
  AttendanceLogDto,
  AttendanceRecordDto,
  AttendanceResolutionDto,
} from './attendance.models.ts';

type Row = Record<string, unknown>;

const tx = (t?: Transaction) => (t ? { transaction: t } : {});
const day = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;
/** A timestamptz as Manila wall time `YYYY-MM-DDTHH:mm:ss` (the engine's LocalDateTime). */
export const manilaLocal = (col: string) =>
  `to_char(${col} AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD"T"HH24:MI:SS')`;
/** A timestamptz as an ISO instant with the fixed +08:00 offset. */
export const manilaIso = (col: string) =>
  `to_char(${col} AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD"T"HH24:MI:SS"+08:00"')`;

/** F24: the employment statuses that get daily records. */
export const PROCESSING_STATUSES = ['ACTIVE', 'ON_LEAVE', 'SUSPENDED'] as const;

/** A date in an APPROVED payroll period: never written, whatever the caller computed. */
const LOCKED = (dateCol: string) => `EXISTS (SELECT 1 FROM payroll_periods p
  WHERE p.attendance_status = 'APPROVED' AND ${dateCol} BETWEEN p.start_date AND p.end_date)`;

export interface StatusRow {
  employeeId: string;
  validFrom: string;
  validTo: string | null;
  status: string;
}

export interface EngineLogRow {
  id: string;
  employeeId: string;
  at: string;
  type: 'IN' | 'OUT' | null;
  source: 'IMPORT' | 'MANUAL' | 'CORRECTION';
  voided: boolean;
  /** When the log was stored, microseconds since the epoch; absent: not stored yet (preview). */
  storedUs?: number;
}

export interface ExistingRecordRow {
  employeeId: string;
  workDate: string;
  approved: boolean;
  inputHash: string | null;
}

export interface PeriodRow {
  id: string;
  startDate: string;
  endDate: string;
}

/** A row `upsertRecords` writes (snake-case columns as JSON for `jsonb_to_recordset`). */
export interface RecordWrite {
  employee_id: string;
  work_date: string;
  shift_snapshot: unknown;
  first_in: string | null;
  last_out: string | null;
  worked_min: number;
  regular_min: number;
  late_min: number;
  undertime_min: number;
  break_min: number;
  ot_candidate_min: number;
  ot_approved_min: number;
  nd_min: number;
  nd_ot_min: number;
  rest_day: boolean;
  holiday_ids: string[];
  flags: string[];
  status: string;
  computed_from: unknown;
  payroll_period_id: string | null;
}

export interface ManualLogInsert {
  employeeId: string;
  employeeNo: string;
  loggedAt: string;
  logType: 'IN' | 'OUT';
  enteredBy: string;
  reason: string;
}

const RECORD_SELECT = `r.id, r.employee_id AS "employeeId", e.employee_no AS "employeeNo",
  e.last_name || ', ' || e.first_name AS "employeeName", ${day('r.work_date')} AS "workDate",
  r.shift_snapshot AS "shiftSnapshot", ${manilaIso('r.first_in')} AS "firstIn",
  ${manilaIso('r.last_out')} AS "lastOut", r.worked_min AS "workedMin",
  r.regular_min AS "regularMin", r.late_min AS "lateMin", r.undertime_min AS "undertimeMin",
  r.break_min AS "breakMin", r.ot_candidate_min AS "otCandidateMin",
  r.ot_approved_min AS "otApprovedMin", r.nd_min AS "ndMin", r.nd_ot_min AS "ndOtMin",
  r.rest_day AS "restDay", r.holiday_ids AS "holidayIds", r.flags, r.status,
  r.computed_from AS "computedFrom", r.payroll_period_id AS "payrollPeriodId", r.approved,
  ${manilaIso('r.computed_at')} AS "computedAt"`;

const LOG_SELECT = `l.id, l.source, ${manilaLocal('l.logged_at')} AS at, l.log_type AS type,
  l.device_id AS "deviceId", (v.log_id IS NOT NULL) AS voided, l.reason`;

export interface ResolutionRow extends AttendanceResolutionDto {
  employeeId: string;
  workDate: string;
}
const RESOLUTION_SELECT = `id, employee_id AS "employeeId", ${day('work_date')} AS "workDate",
  kind, reason, resolved_by AS "resolvedBy", ${manilaIso('created_at')} AS "createdAt"`;

export interface LogVoidState {
  id: string;
  employeeId: string | null;
  at: string;
  voided: boolean;
  voidReason: string | null;
}

export interface LogVoidDto {
  logId: string;
  reason: string;
  voidedBy: string;
  createdAt: string;
}
const VOID_SELECT = `log_id AS "logId", reason, voided_by AS "voidedBy",
  ${manilaIso('created_at')} AS "createdAt"`;

/** A timestamptz column as microseconds since the epoch (a JS number, exact to 2^53). */
const STORED_US = (col: string) => `floor(extract(epoch FROM ${col}) * 1000000)::float8`;

/** A day in the discrepancy queue. */
export interface DiscrepancyDto {
  recordId: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  workDate: string;
  status: string;
  flags: string[];
  kinds: DiscrepancyKind[];
  payrollPeriodId: string | null;
  resolution: { id: string; kind: AttendanceResolutionDto['kind'] } | null;
}

/** Flags that make a day PENDING_REVIEW when it has no resolution (the engine's review rule). */
const REVIEW_FLAGS = [
  'INCOMPLETE',
  'SEQUENCE_ERROR',
  'NO_LOGS',
  'STRAY_LOG',
  'NO_SCHEDULE',
  'AMBIGUOUS_ATTRIBUTION',
];

const literals = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/**
 * Resolutions that paired logs contradict (the engine keeps such a day PENDING_REVIEW): the day
 * is back in the queue as PENDING_REVIEW although the resolution would otherwise clear it.
 */
const CONTRADICTED_BY_PRESENCE = ['MARK_ABSENT', 'EXCUSED'];

/**
 * Records in `[:from, :to]` on unlocked dates (an OPEN period or none) with `kinds`: the
 * discrepancy kinds no resolution of the day clears (DISCREPANCY_CLEARED_BY). A resolution sets
 * the status OK, so PENDING_REVIEW under a resolution that does not clear it (only
 * ACCEPT_UNAPPROVED_OT) is read from the review flags; an absence or excuse that later paired
 * logs contradict (PRESENT with status PENDING_REVIEW) is PENDING_REVIEW whatever it clears.
 * With `byBranch`, only employees in branch `:branchId` on the record's date (employment
 * history).
 */
function discrepancySql(byBranch: boolean): string {
  const notCleared = (kind: DiscrepancyKind) =>
    `(res.kind IS NULL OR res.kind NOT IN (${literals(DISCREPANCY_CLEARED_BY[kind])}))`;
  return `SELECT r.id, r.employee_id, r.work_date, r.status, r.flags, r.payroll_period_id,
      res.id AS res_id, res.kind AS res_kind,
      array_remove(ARRAY[
        CASE WHEN (((res.kind IS NULL AND r.status = 'PENDING_REVIEW')
            OR (res.kind IS NOT NULL AND r.flags && ARRAY[${literals(REVIEW_FLAGS)}]::text[]))
          AND ${notCleared('PENDING_REVIEW')})
          OR (res.kind IN (${literals(CONTRADICTED_BY_PRESENCE)}) AND r.status = 'PENDING_REVIEW'
            AND 'PRESENT' = ANY(r.flags)) THEN 'PENDING_REVIEW' END,
        CASE WHEN 'OT_UNAPPROVED' = ANY(r.flags) AND ${notCleared('OT_UNAPPROVED')}
          THEN 'OT_UNAPPROVED' END,
        CASE WHEN 'NO_SCHEDULE' = ANY(r.flags) AND ${notCleared('NO_SCHEDULE')}
          THEN 'NO_SCHEDULE' END,
        CASE WHEN 'STRAY_LOG' = ANY(r.flags) AND ${notCleared('STRAY_LOG')} THEN 'STRAY_LOG' END,
        CASE WHEN 'AMBIGUOUS_ATTRIBUTION' = ANY(r.flags) AND ${notCleared('AMBIGUOUS_ATTRIBUTION')}
          THEN 'AMBIGUOUS_ATTRIBUTION' END
      ], NULL) AS kinds
    FROM daily_attendance_records r
    LEFT JOIN attendance_day_resolutions res
      ON res.employee_id = r.employee_id AND res.work_date = r.work_date
    WHERE r.work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)
      AND NOT ${LOCKED('r.work_date')}
      ${
        byBranch
          ? `AND EXISTS (SELECT 1 FROM employment_history eh WHERE eh.employee_id = r.employee_id
        AND eh.valid_from <= r.work_date AND (eh.valid_to IS NULL OR eh.valid_to >= r.work_date)
        AND eh.branch_id = :branchId)`
          : ''
      }`;
}

/** First key of the attendance advisory locks (`'ATND'`), so they never collide with others. */
export const ATTENDANCE_LOCK_NAMESPACE = 0x41544e44;

export const attendanceRepository = {
  /**
   * Takes `pg_advisory_xact_lock(namespace, hashtext(employee_id))` for each employee in sorted
   * id order (one statement), held until `t` ends: concurrent processing of one employee
   * serialises, and the consistent order rules out deadlocks between chunks.
   */
  async lockEmployees(ids: readonly string[], t: Transaction): Promise<void> {
    if (ids.length === 0) return;
    await sequelize.query(
      `SELECT count(pg_advisory_xact_lock(:ns, hashtext(s.id)))
       FROM (SELECT x AS id FROM unnest(CAST(ARRAY[:ids] AS text[])) AS x ORDER BY x) s`,
      { replacements: { ns: ATTENDANCE_LOCK_NAMESPACE, ids: [...ids] }, transaction: t },
    );
  },

  /** Status history rows touching `[from, to]` (every employee when `ids` is null). */
  statusRows(
    ids: readonly string[] | null,
    from: string,
    to: string,
    t?: Transaction,
  ): Promise<StatusRow[]> {
    return sequelize.query<StatusRow>(
      `SELECT employee_id AS "employeeId", ${day('valid_from')} AS "validFrom",
         ${day('valid_to')} AS "validTo", status
       FROM employee_status_history
       WHERE valid_from <= CAST(:to AS date) AND (valid_to IS NULL OR valid_to >= CAST(:from AS date))
         ${ids ? 'AND employee_id IN (:ids)' : ''}`,
      { replacements: { ids: [...(ids ?? [])], from, to }, type: QueryTypes.SELECT, ...tx(t) },
    );
  },

  /**
   * Employees a whole-company processing run covers: active for processing (F24) on at least
   * one day of `[from, to]`, plus anyone with an unapproved record there (so stale records of a
   * now-inactive employee are removed).
   */
  async employeesForRange(from: string, to: string, t?: Transaction): Promise<string[]> {
    const rows = await sequelize.query<{ id: string }>(
      `SELECT employee_id AS id FROM employee_status_history
       WHERE status IN (:statuses) AND valid_from <= CAST(:to AS date)
         AND (valid_to IS NULL OR valid_to >= CAST(:from AS date))
       UNION
       SELECT employee_id FROM daily_attendance_records
       WHERE work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date) AND NOT approved
       ORDER BY 1`,
      {
        replacements: { statuses: [...PROCESSING_STATUSES], from, to },
        type: QueryTypes.SELECT,
        ...tx(t),
      },
    );
    return rows.map((r) => r.id);
  },

  /** Linked logs of the employees in `[fromTs, toTs)` with their void state, as Manila wall time. */
  logs(ids: readonly string[], fromTs: string, toTs: string, t?: Transaction) {
    return sequelize.query<EngineLogRow>(
      `SELECT l.id, l.employee_id AS "employeeId", ${manilaLocal('l.logged_at')} AS at,
         l.log_type AS type, l.source, (v.log_id IS NOT NULL) AS voided,
         ${STORED_US('l.created_at')} AS "storedUs"
       FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
       WHERE l.employee_id IN (:ids) AND l.logged_at >= CAST(:fromTs AS timestamptz)
         AND l.logged_at < CAST(:toTs AS timestamptz)`,
      { replacements: { ids: [...ids], fromTs, toTs }, type: QueryTypes.SELECT, ...tx(t) },
    );
  },

  resolutions(ids: readonly string[], from: string, to: string, t?: Transaction) {
    return sequelize.query<{
      id: string;
      employeeId: string;
      workDate: string;
      kind: AttendanceResolutionDto['kind'];
      reason: string;
      storedUs: number;
    }>(
      `SELECT id, employee_id AS "employeeId", ${day('work_date')} AS "workDate", kind, reason,
         ${STORED_US('created_at')} AS "storedUs"
       FROM attendance_day_resolutions
       WHERE employee_id IN (:ids) AND work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)`,
      { replacements: { ids: [...ids], from, to }, type: QueryTypes.SELECT, ...tx(t) },
    );
  },

  declaredBreaks(ids: readonly string[], from: string, to: string, t?: Transaction) {
    return sequelize.query<{ employeeId: string; workDate: string; minutes: number }>(
      `SELECT employee_id AS "employeeId", ${day('work_date')} AS "workDate", minutes
       FROM attendance_declared_breaks
       WHERE employee_id IN (:ids) AND work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)`,
      { replacements: { ids: [...ids], from, to }, type: QueryTypes.SELECT, ...tx(t) },
    );
  },

  existingRecords(ids: readonly string[], from: string, to: string, t?: Transaction) {
    return sequelize.query<ExistingRecordRow>(
      `SELECT employee_id AS "employeeId", ${day('work_date')} AS "workDate", approved,
         computed_from->>'inputHash' AS "inputHash"
       FROM daily_attendance_records
       WHERE employee_id IN (:ids) AND work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)`,
      { replacements: { ids: [...ids], from, to }, type: QueryTypes.SELECT, ...tx(t) },
    );
  },

  /** Payroll periods (any status) touching `[from, to]`. */
  periods(from: string, to: string, t?: Transaction): Promise<PeriodRow[]> {
    return sequelize.query<PeriodRow>(
      `SELECT id, ${day('start_date')} AS "startDate", ${day('end_date')} AS "endDate"
       FROM payroll_periods
       WHERE start_date <= CAST(:to AS date) AND end_date >= CAST(:from AS date)`,
      { replacements: { from, to }, type: QueryTypes.SELECT, ...tx(t) },
    );
  },

  /**
   * Inserts or updates records in one statement. An approved record, a record on a locked date
   * and a record whose input hash is unchanged are left alone. Returns how many rows changed.
   */
  async upsertRecords(rows: RecordWrite[], t: Transaction): Promise<number> {
    if (rows.length === 0) return 0;
    const [changed] = await sequelize.query(
      `INSERT INTO daily_attendance_records (employee_id, work_date, shift_snapshot, first_in,
         last_out, worked_min, regular_min, late_min, undertime_min, break_min, ot_candidate_min,
         ot_approved_min, nd_min, nd_ot_min, rest_day, holiday_ids, flags, status, computed_from,
         payroll_period_id)
       SELECT r.employee_id, r.work_date, r.shift_snapshot, r.first_in, r.last_out, r.worked_min,
         r.regular_min, r.late_min, r.undertime_min, r.break_min, r.ot_candidate_min,
         r.ot_approved_min, r.nd_min, r.nd_ot_min, r.rest_day, r.holiday_ids, r.flags, r.status,
         r.computed_from, r.payroll_period_id
       FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(employee_id uuid, work_date date,
         shift_snapshot jsonb, first_in timestamptz, last_out timestamptz, worked_min integer,
         regular_min integer, late_min integer, undertime_min integer, break_min integer,
         ot_candidate_min integer, ot_approved_min integer, nd_min integer, nd_ot_min integer,
         rest_day boolean, holiday_ids uuid[], flags text[], status text, computed_from jsonb,
         payroll_period_id uuid)
       WHERE NOT ${LOCKED('r.work_date')}
       ON CONFLICT (employee_id, work_date) DO UPDATE SET
         shift_snapshot = EXCLUDED.shift_snapshot, first_in = EXCLUDED.first_in,
         last_out = EXCLUDED.last_out, worked_min = EXCLUDED.worked_min,
         regular_min = EXCLUDED.regular_min, late_min = EXCLUDED.late_min,
         undertime_min = EXCLUDED.undertime_min, break_min = EXCLUDED.break_min,
         ot_candidate_min = EXCLUDED.ot_candidate_min, ot_approved_min = EXCLUDED.ot_approved_min,
         nd_min = EXCLUDED.nd_min, nd_ot_min = EXCLUDED.nd_ot_min, rest_day = EXCLUDED.rest_day,
         holiday_ids = EXCLUDED.holiday_ids, flags = EXCLUDED.flags, status = EXCLUDED.status,
         computed_from = EXCLUDED.computed_from, payroll_period_id = EXCLUDED.payroll_period_id,
         computed_at = now()
       WHERE NOT daily_attendance_records.approved
         AND daily_attendance_records.computed_from->>'inputHash'
           IS DISTINCT FROM EXCLUDED.computed_from->>'inputHash'
       RETURNING 1`,
      { replacements: { rows: JSON.stringify(rows) }, transaction: t },
    );
    return (changed as unknown[]).length;
  },

  /** Removes unapproved records on unlocked dates that no longer qualify for a record. */
  async deleteRecords(
    keys: { employeeId: string; workDate: string }[],
    t: Transaction,
  ): Promise<number> {
    if (keys.length === 0) return 0;
    const [rows] = await sequelize.query(
      `DELETE FROM daily_attendance_records d
       USING jsonb_to_recordset(CAST(:keys AS jsonb)) AS k("employeeId" uuid, "workDate" date)
       WHERE d.employee_id = k."employeeId" AND d.work_date = k."workDate" AND NOT d.approved
         AND NOT ${LOCKED('d.work_date')}
       RETURNING d.id`,
      { replacements: { keys: JSON.stringify(keys) }, transaction: t },
    );
    return (rows as unknown[]).length;
  },

  // ---- reads for the API ------------------------------------------------------------------------

  async listRecords(
    q: ListAttendanceRecordsQuery,
  ): Promise<{ rows: AttendanceRecordDto[]; total: number }> {
    const where = ['r.work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)'];
    if (q.employeeId) where.push('r.employee_id = :employeeId');
    if (q.status) where.push('r.status = :status');
    if (q.flag) where.push('r.flags @> ARRAY[CAST(:flag AS text)]');
    // Branch and department are the employee's own on the record's date (Phase 3 history).
    const org: string[] = [];
    if (q.branchId) org.push('eh.branch_id = :branchId');
    if (q.departmentId) org.push('eh.department_id = :departmentId');
    if (org.length > 0) {
      where.push(`EXISTS (SELECT 1 FROM employment_history eh WHERE eh.employee_id = r.employee_id
        AND eh.valid_from <= r.work_date AND (eh.valid_to IS NULL OR eh.valid_to >= r.work_date)
        AND ${org.join(' AND ')})`);
    }
    const replacements = { ...q, offset: (q.page - 1) * q.pageSize, limit: q.pageSize };
    const clause = where.join(' AND ');
    const [{ total }] = (await sequelize.query<{ total: string }>(
      `SELECT count(*) AS total FROM daily_attendance_records r WHERE ${clause}`,
      { replacements, type: QueryTypes.SELECT },
    )) as [{ total: string }];
    const rows = await sequelize.query<AttendanceRecordDto>(
      `SELECT ${RECORD_SELECT} FROM daily_attendance_records r
       JOIN employees e ON e.id = r.employee_id
       WHERE ${clause}
       ORDER BY r.work_date, e.employee_no LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    return { rows, total: Number(total) };
  },

  ownRecords(employeeId: string, from: string, to: string): Promise<AttendanceRecordDto[]> {
    return sequelize.query<AttendanceRecordDto>(
      `SELECT ${RECORD_SELECT} FROM daily_attendance_records r
       JOIN employees e ON e.id = r.employee_id
       WHERE r.employee_id = :employeeId
         AND r.work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)
       ORDER BY r.work_date`,
      { replacements: { employeeId, from, to }, type: QueryTypes.SELECT },
    );
  },

  async findRecord(employeeId: string, workDate: string): Promise<AttendanceRecordDto | null> {
    const rows = await sequelize.query<AttendanceRecordDto>(
      `SELECT ${RECORD_SELECT} FROM daily_attendance_records r
       JOIN employees e ON e.id = r.employee_id
       WHERE r.employee_id = :employeeId AND r.work_date = CAST(:workDate AS date)`,
      { replacements: { employeeId, workDate }, type: QueryTypes.SELECT },
    );
    return rows[0] ?? null;
  },

  logsByIds(ids: readonly string[]): Promise<AttendanceLogDto[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return sequelize.query<AttendanceLogDto>(
      `SELECT ${LOG_SELECT}
       FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
       WHERE l.id IN (:ids) ORDER BY l.logged_at, l.id`,
      { replacements: { ids: [...ids] }, type: QueryTypes.SELECT },
    );
  },

  adjustments(employeeId: string, workDate: string): Promise<AttendanceAdjustmentDto[]> {
    return sequelize.query<AttendanceAdjustmentDto>(
      `SELECT id, field, old_value AS "oldValue", new_value AS "newValue", reason, source,
         ref_id AS "refId", actor_id AS "actorId", ${manilaIso('created_at')} AS "createdAt"
       FROM attendance_adjustments
       WHERE employee_id = :employeeId AND work_date = CAST(:workDate AS date)
       ORDER BY created_at, id`,
      { replacements: { employeeId, workDate }, type: QueryTypes.SELECT },
    );
  },

  async resolution(employeeId: string, workDate: string): Promise<AttendanceResolutionDto | null> {
    const rows = await sequelize.query<AttendanceResolutionDto>(
      `SELECT id, kind, reason, resolved_by AS "resolvedBy", ${manilaIso('created_at')} AS "createdAt"
       FROM attendance_day_resolutions
       WHERE employee_id = :employeeId AND work_date = CAST(:workDate AS date)`,
      { replacements: { employeeId, workDate }, type: QueryTypes.SELECT },
    );
    return rows[0] ?? null;
  },

  // ---- manual entry ----------------------------------------------------------------------------

  /**
   * The employee's number (archived employees included: their final days can still be entered,
   * I5) and whether they are active for processing (F24) on `workDate`.
   */
  async employeeForDay(
    employeeId: string,
    workDate: string,
    t: Transaction,
  ): Promise<{ employeeNo: string; active: boolean } | null> {
    const rows = await sequelize.query<{ employeeNo: string; active: boolean }>(
      `SELECT e.employee_no AS "employeeNo", EXISTS (
         SELECT 1 FROM employee_status_history s
         WHERE s.employee_id = e.id AND s.status IN (:statuses)
           AND s.valid_from <= CAST(:workDate AS date)
           AND (s.valid_to IS NULL OR s.valid_to >= CAST(:workDate AS date))) AS active
       FROM employees e WHERE e.id = :employeeId FOR SHARE OF e`,
      {
        replacements: { employeeId, workDate, statuses: [...PROCESSING_STATUSES] },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    return rows[0] ?? null;
  },

  async insertManualLog(log: ManualLogInsert, t: Transaction): Promise<{ id: string; at: string }> {
    const rows = await sequelize.query<{ id: string; at: string }>(
      `INSERT INTO raw_attendance_logs
         (source, employee_id, employee_no_raw, logged_at, log_type, entered_by, reason)
       VALUES ('MANUAL', :employeeId, :employeeNo, CAST(:loggedAt AS timestamptz), :logType,
         :enteredBy, :reason)
       RETURNING id, ${manilaLocal('logged_at')} AS at`,
      { replacements: { ...log }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]!;
  },

  async insertAdjustment(
    a: {
      employeeId: string;
      workDate: string;
      field: string;
      oldValue: unknown;
      newValue: unknown;
      reason: string;
      source: 'MANUAL' | 'CORRECTION_REQUEST';
      refId: string | null;
      actorId: string;
    },
    t: Transaction,
  ): Promise<string> {
    const rows = await sequelize.query<{ id: string }>(
      `INSERT INTO attendance_adjustments
         (employee_id, work_date, field, old_value, new_value, reason, source, ref_id, actor_id)
       VALUES (:employeeId, :workDate, :field, CAST(:oldValue AS jsonb), CAST(:newValue AS jsonb),
         :reason, :source, :refId, :actorId)
       RETURNING id`,
      {
        replacements: {
          ...a,
          oldValue: a.oldValue === null ? null : JSON.stringify(a.oldValue),
          newValue: a.newValue === null ? null : JSON.stringify(a.newValue),
        },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    return rows[0]!.id;
  },

  // ---- recompute scope ---------------------------------------------------------------------------

  async latestRecordDate(): Promise<string | null> {
    const rows = await sequelize.query<{ d: string | null }>(
      `SELECT ${day('max(work_date)')} AS d FROM daily_attendance_records`,
      { type: QueryTypes.SELECT },
    );
    return rows[0]?.d ?? null;
  },

  /**
   * Per employee, the first and last date of their existing, unapproved, unlocked records in
   * `[from, to]` that `scopeSql` (a condition on `r`) selects.
   */
  recordSpans(
    scopeSql: string,
    replacements: Row,
    from: string,
    to: string,
  ): Promise<{ employeeId: string; first: string; last: string }[]> {
    return sequelize.query(
      `SELECT r.employee_id AS "employeeId", ${day('min(r.work_date)')} AS first,
         ${day('max(r.work_date)')} AS last
       FROM daily_attendance_records r
       WHERE r.work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date) AND NOT r.approved
         AND NOT ${LOCKED('r.work_date')} AND (${scopeSql})
       GROUP BY r.employee_id ORDER BY r.employee_id`,
      { replacements: { ...replacements, from, to }, type: QueryTypes.SELECT },
    );
  },

  // ---- resolutions and voids -------------------------------------------------------------------

  async recordExists(employeeId: string, workDate: string, t: Transaction): Promise<boolean> {
    const rows = await sequelize.query(
      `SELECT 1 FROM daily_attendance_records
       WHERE employee_id = :employeeId AND work_date = CAST(:workDate AS date)`,
      { replacements: { employeeId, workDate }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows.length > 0;
  },

  async resolutionById(id: string, t?: Transaction): Promise<ResolutionRow | null> {
    const rows = await sequelize.query<ResolutionRow>(
      `SELECT ${RESOLUTION_SELECT} FROM attendance_day_resolutions WHERE id = :id`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ?? null;
  },

  async resolutionOn(
    employeeId: string,
    workDate: string,
    t: Transaction,
  ): Promise<ResolutionRow | null> {
    const rows = await sequelize.query<ResolutionRow>(
      `SELECT ${RESOLUTION_SELECT} FROM attendance_day_resolutions
       WHERE employee_id = :employeeId AND work_date = CAST(:workDate AS date)`,
      { replacements: { employeeId, workDate }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ?? null;
  },

  async insertResolution(
    r: { employeeId: string; workDate: string; kind: string; reason: string; actorId: string },
    t: Transaction,
  ): Promise<ResolutionRow> {
    const rows = await sequelize.query<ResolutionRow>(
      `INSERT INTO attendance_day_resolutions (employee_id, work_date, kind, reason, resolved_by)
       VALUES (:employeeId, :workDate, :kind, :reason, :actorId)
       RETURNING ${RESOLUTION_SELECT}`,
      { replacements: { ...r }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]!;
  },

  /** True when the row was there to delete. */
  async deleteResolution(id: string, t: Transaction): Promise<boolean> {
    const rows = await sequelize.query(
      'DELETE FROM attendance_day_resolutions WHERE id = :id RETURNING id',
      { replacements: { id }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows.length > 0;
  },

  /** A raw log with its employee and its void, if any (`at` is Manila wall time). */
  async logWithVoid(logId: string, t?: Transaction): Promise<LogVoidState | null> {
    const rows = await sequelize.query<LogVoidState>(
      `SELECT l.id, l.employee_id AS "employeeId", ${manilaLocal('l.logged_at')} AS at,
         v.log_id IS NOT NULL AS voided, v.reason AS "voidReason"
       FROM raw_attendance_logs l LEFT JOIN attendance_log_voids v ON v.log_id = l.id
       WHERE l.id = :logId`,
      { replacements: { logId }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ?? null;
  },

  /** Null when the log is already voided. */
  async insertVoid(
    logId: string,
    reason: string,
    actorId: string,
    t: Transaction,
  ): Promise<LogVoidDto | null> {
    const rows = await sequelize.query<LogVoidDto>(
      `INSERT INTO attendance_log_voids (log_id, reason, voided_by)
       VALUES (:logId, :reason, :actorId) ON CONFLICT (log_id) DO NOTHING
       RETURNING ${VOID_SELECT}`,
      { replacements: { logId, reason, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ?? null;
  },

  /** The removed void, or null when the log had none. */
  async deleteVoid(logId: string, t: Transaction): Promise<LogVoidDto | null> {
    const rows = await sequelize.query<LogVoidDto>(
      `DELETE FROM attendance_log_voids WHERE log_id = :logId RETURNING ${VOID_SELECT}`,
      { replacements: { logId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ?? null;
  },

  /**
   * The work date of the employee's record in `[from, to]` that used or ignored the log (its
   * `computed_from`), or null when no record refers to it.
   */
  async workDateOfLog(
    employeeId: string,
    logId: string,
    from: string,
    to: string,
    t: Transaction,
  ): Promise<string | null> {
    const rows = await sequelize.query<{ workDate: string }>(
      `SELECT ${day('work_date')} AS "workDate" FROM daily_attendance_records
       WHERE employee_id = :employeeId
         AND work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)
         AND (computed_from->'logIds' @> jsonb_build_array(CAST(:logId AS text))
           OR computed_from->'ignored' @> jsonb_build_array(
             jsonb_build_object('logId', CAST(:logId AS text))))
       ORDER BY work_date LIMIT 1`,
      { replacements: { employeeId, logId, from, to }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]?.workDate ?? null;
  },

  // ---- discrepancies and approval ----------------------------------------------------------------

  /** One page of discrepancy days in `[from, to]` (oldest first), and how many there are. */
  async discrepancies(q: {
    from: string;
    to: string;
    kind?: DiscrepancyKind;
    branchId?: string;
    page: number;
    pageSize: number;
  }): Promise<{ rows: DiscrepancyDto[]; total: number }> {
    const replacements = {
      ...q,
      kind: q.kind ?? null,
      offset: (q.page - 1) * q.pageSize,
      limit: q.pageSize,
    };
    const filter = `cardinality(d.kinds) > 0 ${q.kind ? 'AND CAST(:kind AS text) = ANY(d.kinds)' : ''}`;
    const base = discrepancySql(q.branchId !== undefined);
    const [{ total }] = (await sequelize.query<{ total: string }>(
      `SELECT count(*) AS total FROM (${base}) d WHERE ${filter}`,
      { replacements, type: QueryTypes.SELECT },
    )) as [{ total: string }];
    const rows = await sequelize.query<DiscrepancyDto>(
      `SELECT d.id AS "recordId", d.employee_id AS "employeeId", e.employee_no AS "employeeNo",
         e.last_name || ', ' || e.first_name AS "employeeName", ${day('d.work_date')} AS "workDate",
         d.status, d.flags, d.kinds, d.payroll_period_id AS "payrollPeriodId",
         CASE WHEN d.res_id IS NULL THEN NULL
           ELSE jsonb_build_object('id', d.res_id, 'kind', d.res_kind) END AS resolution
       FROM (${base}) d JOIN employees e ON e.id = d.employee_id
       WHERE ${filter}
       ORDER BY d.work_date, e.employee_no LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    return { rows, total: Number(total) };
  },

  /** Discrepancy days per kind in `[from, to]` (a day may count under several kinds). */
  async discrepancyCounts(
    q: { from: string; to: string; branchId?: string },
    t?: Transaction,
  ): Promise<Record<DiscrepancyKind, number>> {
    const rows = await sequelize.query<Record<DiscrepancyKind, number>>(
      `SELECT ${DISCREPANCY_KINDS.map(
        (k) => `count(*) FILTER (WHERE '${k}' = ANY(d.kinds))::int AS "${k}"`,
      ).join(', ')}
       FROM (${discrepancySql(q.branchId !== undefined)}) d`,
      { replacements: { ...q }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0]!;
  },

  /** Live (not voided) logs without an employee whose Manila date is in `[from, to]`. */
  async unmatchedLogCount(from: string, to: string, t?: Transaction): Promise<number> {
    const rows = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM raw_attendance_logs l
       WHERE l.employee_id IS NULL
         AND l.logged_at >= CAST(:from AS date)::timestamp AT TIME ZONE 'Asia/Manila'
         AND l.logged_at < (CAST(:to AS date) + 1)::timestamp AT TIME ZONE 'Asia/Manila'
         AND NOT EXISTS (SELECT 1 FROM attendance_log_voids v WHERE v.log_id = l.id)`,
      { replacements: { from, to }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0]!.n;
  },

  /** Marks every record dated in `[from, to]` approved (or not); returns how many. */
  async setRecordsApproved(
    from: string,
    to: string,
    approved: boolean,
    t: Transaction,
  ): Promise<number> {
    const rows = await sequelize.query(
      `UPDATE daily_attendance_records SET approved = :approved
       WHERE work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)
         AND approved IS DISTINCT FROM :approved
       RETURNING id`,
      { replacements: { from, to, approved }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows.length;
  },
};
export type AttendanceRepository = typeof attendanceRepository;
