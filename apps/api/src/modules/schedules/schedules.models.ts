import type { ScheduleTargetType, ShiftType } from '@careview/shared';

/** One day of a schedule as the API returns it. Times are Manila `HH:mm`. */
export interface ScheduleDayDto {
  dayKey: number;
  isRestDay: boolean;
  startTime: string | null;
  endTime: string | null;
  crossesMidnight: boolean;
  breakMinutes: number;
  breakPaid: boolean;
  breakStart: string | null;
  expectedMinutes: number;
  flexCoreStart: string | null;
  flexCoreEnd: string | null;
}

export interface ScheduleDto {
  id: string;
  code: string;
  name: string;
  shiftType: ShiftType;
  rotationLengthDays: number | null;
  otEligible: boolean;
  ndEligible: boolean;
  active: boolean;
  version: number;
  /** Present on a single-schedule read, not in the list. */
  days?: ScheduleDayDto[];
}

export interface ScheduleAssignmentDto {
  id: string;
  targetType: ScheduleTargetType;
  targetId: string;
  scheduleId: string;
  scheduleCode: string;
  validFrom: string;
  validTo: string | null;
  rotationAnchorDate: string | null;
  version: number;
}

export interface ScheduleOverrideDto {
  id: string;
  employeeId: string;
  workDate: string;
  isRestDay: boolean;
  startTime: string | null;
  endTime: string | null;
  crossesMidnight: boolean;
  breakMinutes: number;
  breakPaid: boolean;
  breakStart: string | null;
  expectedMinutes: number;
  reason: string;
}
