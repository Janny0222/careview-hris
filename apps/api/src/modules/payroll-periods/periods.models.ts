import type { PayrollFrequency, PeriodAttendanceStatus } from '@careview/shared';

/** A payroll period as the API returns it. Dates are `YYYY-MM-DD` (Asia/Manila calendar dates). */
export interface PeriodDto {
  id: string;
  code: string;
  frequency: PayrollFrequency;
  startDate: string;
  endDate: string;
  payDate: string | null;
  attendanceStatus: PeriodAttendanceStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  version: number;
}
