export const PAYROLL_FREQUENCIES = ['SEMI_MONTHLY', 'MONTHLY', 'WEEKLY', 'BI_WEEKLY'] as const;
export type PayrollFrequency = (typeof PAYROLL_FREQUENCIES)[number];

export const PERIOD_ATTENDANCE_STATUSES = ['OPEN', 'APPROVED'] as const;
export type PeriodAttendanceStatus = (typeof PERIOD_ATTENDANCE_STATUSES)[number];

/** Longest allowed period, inclusive of both end dates. */
export const MAX_PERIOD_DAYS = 31;
