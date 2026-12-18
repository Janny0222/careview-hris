import { formatDate } from '@/lib/format';
import type { AttendanceRecord } from '@/features/attendance/api';
import { monthBounds } from '@/features/attendance/shared';

/**
 * The semi-monthly cutoff a date falls in (1st to 15th, or 16th to month end). The employee has
 * no access to payroll periods (`payroll_period:read` is not theirs), so the portal derives the
 * window instead of reading the period.
 */
export function cutoffOf(date: string): { from: string; to: string; label: string } {
  const month = date.slice(0, 7);
  const first = Number(date.slice(8)) <= 15;
  const from = `${month}-${first ? '01' : '16'}`;
  const to = first ? `${month}-15` : monthBounds(month).to;
  return { from, to, label: `${formatDate(from)} to ${formatDate(to)}` };
}

/** Days worked and lateness over a set of records. */
export function summariseCutoff(records: readonly AttendanceRecord[]): {
  daysWorked: number;
  lateCount: number;
  lateMinutes: number;
} {
  const late = records.filter((r) => r.lateMin > 0);
  return {
    daysWorked: records.filter((r) => r.workedMin > 0).length,
    lateCount: late.length,
    lateMinutes: late.reduce((sum, r) => sum + r.lateMin, 0),
  };
}
