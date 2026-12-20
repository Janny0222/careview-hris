import type { AttendanceRecord } from '@/features/attendance/api';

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
