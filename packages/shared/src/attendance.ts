/** Attendance enums only. DTR import constants live in `dtr-imports.ts`. */

/** Exact set of flags a computed day can carry. `OK` / `PENDING_REVIEW` are statuses, not flags. */
export const ATTENDANCE_FLAGS = [
  'PRESENT',
  'LATE',
  'UNDERTIME',
  'OVERBREAK',
  'INCOMPLETE',
  'SEQUENCE_ERROR',
  'NO_LOGS',
  'INFERRED_TYPES',
  'STRAY_LOG',
  'NO_SCHEDULE',
  'AMBIGUOUS_ATTRIBUTION',
  'REST_DAY',
  'REST_DAY_WORKED',
  'HOLIDAY',
  'OT_UNAPPROVED',
  'ABSENT',
  'EXCUSED',
  'ACCEPTED',
  'OT_ACCEPTED',
] as const;
export type AttendanceFlag = (typeof ATTENDANCE_FLAGS)[number];

export const ATTENDANCE_STATUSES = ['OK', 'PENDING_REVIEW'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const RESOLUTION_KINDS = [
  'ACCEPT_AS_IS',
  'MARK_ABSENT',
  'EXCUSED',
  'ACCEPT_UNAPPROVED_OT',
] as const;
export type ResolutionKind = (typeof RESOLUTION_KINDS)[number];

export const HOLIDAY_TYPES = [
  'REGULAR',
  'SPECIAL_NON_WORKING',
  'SPECIAL_WORKING',
  'LOCAL',
  'COMPANY',
] as const;
export type HolidayType = (typeof HOLIDAY_TYPES)[number];

export const SHIFT_TYPES = ['FIXED', 'FLEXIBLE', 'ROTATING'] as const;
export type ShiftType = (typeof SHIFT_TYPES)[number];

export const LOG_SOURCES = ['IMPORT', 'MANUAL', 'CORRECTION'] as const;
export type LogSource = (typeof LOG_SOURCES)[number];

/** Attendance correction requests (Task 11). Only one PENDING request per employee and day. */
export const CORRECTION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type CorrectionStatus = (typeof CORRECTION_STATUSES)[number];

export const SCHEDULE_TARGET_TYPES = ['EMPLOYEE', 'DEPARTMENT', 'BRANCH'] as const;
export type ScheduleTargetType = (typeof SCHEDULE_TARGET_TYPES)[number];

/**
 * What puts an attendance record in the discrepancy queue (Task 10). `PENDING_REVIEW` is the
 * record status; the others are flags. One day can have several. Which resolutions clear which
 * kind: {@link DISCREPANCY_CLEARED_BY}.
 */
export const DISCREPANCY_KINDS = [
  'PENDING_REVIEW',
  'OT_UNAPPROVED',
  'NO_SCHEDULE',
  'STRAY_LOG',
  'AMBIGUOUS_ATTRIBUTION',
] as const;
export type DiscrepancyKind = (typeof DISCREPANCY_KINDS)[number];

/**
 * The resolution kinds that clear each discrepancy kind on their day (F22): `ACCEPT_AS_IS` clears
 * every kind; `ACCEPT_UNAPPROVED_OT` clears only `OT_UNAPPROVED`; `MARK_ABSENT` and `EXCUSED`
 * settle the day but leave unapproved OT in the queue.
 */
export const DISCREPANCY_CLEARED_BY: Record<DiscrepancyKind, readonly ResolutionKind[]> = {
  PENDING_REVIEW: ['ACCEPT_AS_IS', 'MARK_ABSENT', 'EXCUSED'],
  OT_UNAPPROVED: ['ACCEPT_AS_IS', 'ACCEPT_UNAPPROVED_OT'],
  NO_SCHEDULE: ['ACCEPT_AS_IS', 'MARK_ABSENT', 'EXCUSED'],
  STRAY_LOG: ['ACCEPT_AS_IS', 'MARK_ABSENT', 'EXCUSED'],
  AMBIGUOUS_ATTRIBUTION: ['ACCEPT_AS_IS', 'MARK_ABSENT', 'EXCUSED'],
};

/** The counts key for unmatched logs (no employee) in a discrepancy range: a count only. */
export const UNMATCHED_LOG_KIND = 'UNMATCHED_LOG';
export type DiscrepancyCounts = Record<DiscrepancyKind | typeof UNMATCHED_LOG_KIND, number>;
