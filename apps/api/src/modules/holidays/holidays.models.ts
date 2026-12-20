import type { AttendancePolicy, Rounding } from '@careview/payroll-engine';
import type { HolidayType } from '@careview/shared';
import type { HolidayPayRules } from '@careview/validation';

export interface HolidayDto {
  id: string;
  date: string;
  name: string;
  holidayType: HolidayType;
  branchId: string | null;
  sourceReference: string | null;
  /** Row version for optimistic concurrency. */
  version: number;
}

/** The slice of a holiday the attendance processor needs. */
export interface HolidayRefDto {
  id: string;
  date: string;
  name: string;
  holidayType: HolidayType;
  branchId: string | null;
}

export interface PolicyDto {
  id: string;
  /** The policy version number (1, 2, ...), not the row version. */
  version: number;
  label: string;
  validFrom: string;
  validTo: string | null;
  graceMinutes: number;
  lateMode: 'FROM_START' | 'BEYOND_GRACE';
  lateRounding: Rounding;
  undertimeRounding: Rounding;
  duplicateScanSeconds: number;
  minOtMinutes: number;
  attributionToleranceMinutes: number;
  otTailMinutes: number;
  ndStart: string;
  ndEnd: string;
  normalDayMinutes: number;
  /** True once activated; only a version that is not yet active can be edited. */
  active: boolean;
  activatedBy: string | null;
  activatedAt: string | null;
  rowVersion: number;
}

/** One activated policy version and the dates it governs (inclusive; `validTo` null = open). */
export interface PolicyPeriod {
  validFrom: string;
  validTo: string | null;
  policy: AttendancePolicy;
}

export type PayRuleStatus = 'DRAFT' | 'ACTIVE' | 'RETIRED';

export interface PayRuleDto {
  id: string;
  /** The rule version number, not the row version. */
  version: number;
  status: PayRuleStatus;
  validFrom: string;
  validTo: string | null;
  rules: HolidayPayRules;
  sourceReference: string;
  createdBy: string | null;
  /** Everyone who created or edited the draft; none of them may activate it. */
  editorIds: string[];
  activatedBy: string | null;
  activatedAt: string | null;
  rowVersion: number;
}
