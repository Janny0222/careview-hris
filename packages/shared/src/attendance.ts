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

export const SCHEDULE_TARGET_TYPES = ['EMPLOYEE', 'DEPARTMENT', 'BRANCH'] as const;
export type ScheduleTargetType = (typeof SCHEDULE_TARGET_TYPES)[number];
