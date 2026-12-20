import type { LocalDateTime } from './time.ts';

/*
 * The flag / status / resolution / holiday / source vocabularies mirror
 * `packages/shared/src/attendance.ts`. The engine stays dependency-free, so they are
 * repeated here; keep the two in step.
 */

export type AttendanceFlag =
  | 'PRESENT'
  | 'LATE'
  | 'UNDERTIME'
  | 'OVERBREAK'
  | 'INCOMPLETE'
  | 'SEQUENCE_ERROR'
  | 'NO_LOGS'
  | 'INFERRED_TYPES'
  | 'STRAY_LOG'
  | 'NO_SCHEDULE'
  | 'AMBIGUOUS_ATTRIBUTION'
  | 'REST_DAY'
  | 'REST_DAY_WORKED'
  | 'HOLIDAY'
  | 'OT_UNAPPROVED'
  | 'ABSENT'
  | 'EXCUSED'
  | 'ACCEPTED'
  | 'OT_ACCEPTED';

export type AttendanceStatus = 'OK' | 'PENDING_REVIEW';
export type ResolutionKind = 'ACCEPT_AS_IS' | 'MARK_ABSENT' | 'EXCUSED' | 'ACCEPT_UNAPPROVED_OT';
export type HolidayType =
  'REGULAR' | 'SPECIAL_NON_WORKING' | 'SPECIAL_WORKING' | 'LOCAL' | 'COMPANY';
export type LogSource = 'IMPORT' | 'MANUAL' | 'CORRECTION';

/**
 * One calendar day of a schedule. Times are Manila `HH:mm` (or `HH:mm:ss`) strings; they are
 * null on rest days. When `crossesMidnight`, `endTime` is on D+1, and a `breakStart` earlier
 * than `startTime` is also on D+1.
 */
export interface ShiftDay {
  isRestDay: boolean;
  startTime: string | null;
  endTime: string | null;
  crossesMidnight: boolean;
  breakMinutes: number;
  breakPaid: boolean;
  breakStart: string | null;
  expectedMinutes: number;
  /** Both set only for flexible schedules; `startTime`/`endTime` are then the outer band. */
  flexCoreStart: string | null;
  flexCoreEnd: string | null;
}

/**
 * The shift resolved for one employee on one work date. It carries no attribution window:
 * `attributeLogs` derives it from the policy tolerance (rest day: calendar day +- tolerance).
 */
export interface ShiftInstance {
  workDate: string;
  scheduleId: string | null;
  scheduleCode: string | null;
  source: 'ASSIGNMENT' | 'OVERRIDE';
  day: ShiftDay;
  otEligible: boolean;
  ndEligible: boolean;
}

export interface AttendanceLog {
  id: string;
  at: LocalDateTime;
  type: 'IN' | 'OUT' | null;
  source: LogSource;
}

export type Rounding =
  { mode: 'EXACT' } | { mode: 'BLOCK'; minutes: 5 | 10 | 15 | 30; direction: 'UP' | 'DOWN' };

export interface AttendancePolicy {
  version: number;
  graceMinutes: number;
  lateMode: 'FROM_START' | 'BEYOND_GRACE';
  lateRounding: Rounding;
  undertimeRounding: Rounding;
  duplicateScanSeconds: number;
  minOtMinutes: number;
  attributionToleranceMinutes: number;
  /** Minutes after a workday shift's end in which a log still attributes to that shift (late OT). */
  otTailMinutes: number;
  /** `HH:mm` night-differential window; wraps midnight when end <= start. */
  ndStart: string;
  ndEnd: string;
  normalDayMinutes: number;
}

export interface HolidayRef {
  id: string;
  type: HolidayType;
}

export interface DayResolution {
  kind: ResolutionKind;
  reason: string;
}

/** Phase 5 shape (approved leave on the day). Documented, unused by the Phase 4 engine. */
export interface LeaveInput {
  leaveRequestId: string;
  paid: boolean;
  minutes: number;
}

/** Phase 5 shape (approved overtime on the day). Documented, unused by the Phase 4 engine. */
export interface ApprovedOtInput {
  otRequestId: string;
  minutes: number;
}

export type IgnoredLogReason = 'DUPLICATE_SCAN' | 'VOIDED' | 'OUTSIDE_WINDOW';

export interface IgnoredLog {
  logId: string;
  reason: IgnoredLogReason;
}

export interface LogPair {
  in: LocalDateTime;
  out: LocalDateTime;
  inferred: boolean;
}

export interface DailyAttendanceResult {
  firstIn: LocalDateTime | null;
  lastOut: LocalDateTime | null;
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
  pairs: LogPair[];
  ignoredLogs: IgnoredLog[];
  usedLogIds: string[];
  policyVersion: number;
}
