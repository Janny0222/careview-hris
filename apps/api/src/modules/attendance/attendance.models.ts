import type { AttendanceFlag, AttendanceStatus, LogSource, ResolutionKind } from '@careview/shared';
import type { IgnoredLog, ShiftInstance } from '@careview/payroll-engine';

/** What a daily record was computed from (`daily_attendance_records.computed_from`). */
export interface ComputedFrom {
  /** Logs the engine paired (after attribution, voids and duplicate-scan cleaning). */
  logIds: string[];
  /** Logs attributed to the day (or stray on it) that the engine did not use, with why. */
  ignored: IgnoredLog[];
  policyVersion: number;
  resolutionId: string | null;
  /** sha256 of the engine input; an unchanged hash means the record is not rewritten. */
  inputHash: string;
  /** Set when the employee's schedule could not be resolved (stored data is malformed). */
  error?: string;
}

/** A daily attendance record as the API returns it. Instants are ISO strings with +08:00. */
export interface AttendanceRecordDto {
  id: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  workDate: string;
  shiftSnapshot: ShiftInstance | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMin: number;
  regularMin: number;
  lateMin: number;
  undertimeMin: number;
  breakMin: number;
  otCandidateMin: number;
  otApprovedMin: number;
  ndMin: number;
  ndOtMin: number;
  restDay: boolean;
  holidayIds: string[];
  flags: AttendanceFlag[];
  status: AttendanceStatus;
  computedFrom: ComputedFrom;
  payrollPeriodId: string | null;
  approved: boolean;
  computedAt: string;
}

/** One raw log as shown next to a record. `at` is Manila wall time `YYYY-MM-DDTHH:mm:ss`. */
export interface AttendanceLogDto {
  id: string;
  source: LogSource;
  at: string;
  type: 'IN' | 'OUT' | null;
  deviceId: string | null;
  voided: boolean;
  reason: string | null;
}

export interface AttendanceAdjustmentDto {
  id: string;
  field: string;
  oldValue: unknown;
  newValue: unknown;
  reason: string;
  source: 'MANUAL' | 'CORRECTION_REQUEST';
  refId: string | null;
  actorId: string;
  createdAt: string;
}

export interface AttendanceResolutionDto {
  id: string;
  kind: ResolutionKind;
  reason: string;
  resolvedBy: string;
  createdAt: string;
}

export interface AttendanceRecordDetailDto {
  record: AttendanceRecordDto;
  usedLogs: AttendanceLogDto[];
  ignoredLogs: (AttendanceLogDto & { ignoredReason: IgnoredLog['reason'] })[];
  adjustments: AttendanceAdjustmentDto[];
  resolution: AttendanceResolutionDto | null;
}

/** The outcome of one `processRange` call (also the job result). */
export interface ProcessResult {
  employees: number;
  /** Records inserted or changed. */
  written: number;
  /** Records whose input hash was unchanged. */
  unchanged: number;
  /** Records removed because the day no longer qualifies (inactive, or unscheduled with no logs). */
  removed: number;
  /** Dates skipped because they are in an APPROVED payroll period. */
  lockedDates: string[];
  /** Per-employee problems that did not stop the batch (e.g. a malformed schedule). */
  errors: { employeeId: string; code: string; message: string }[];
}
