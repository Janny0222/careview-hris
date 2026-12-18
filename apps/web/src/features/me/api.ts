import { useQuery } from '@tanstack/react-query';
import type { AttendanceRecord, ShiftInstance } from '@/features/attendance/api';
import type { Holiday } from '@/features/attendance-setup/api';
import { http } from '@/services/http';

// The signed-in employee's own attendance data. The employee always comes from the session.

export const ownKeys = {
  records: (from: string, to: string) => ['me-attendance', 'records', from, to] as const,
  schedule: (from: string, to: string) => ['me-attendance', 'schedule', from, to] as const,
  period: ['me-attendance', 'current-period'] as const,
  holidays: (year: number) => ['me-attendance', 'holidays', year] as const,
};

export function useOwnRecords(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: ownKeys.records(from, to),
    enabled,
    retry: false,
    queryFn: async () =>
      (await http.get<{ data: AttendanceRecord[] }>('/me/attendance', { params: { from, to } }))
        .data.data,
  });
}

export interface OwnScheduleDay {
  date: string;
  shift: ShiftInstance | null;
}

export function useOwnSchedule(from: string, to: string) {
  return useQuery({
    queryKey: ownKeys.schedule(from, to),
    retry: false,
    queryFn: async () =>
      (await http.get<{ data: OwnScheduleDay[] }>('/me/schedule', { params: { from, to } })).data
        .data,
  });
}

export function useOwnHolidays(year: number) {
  return useQuery({
    queryKey: ownKeys.holidays(year),
    retry: false,
    queryFn: async () =>
      (await http.get<{ data: Holiday[] }>('/me/holidays', { params: { year } })).data.data,
  });
}

/** The payroll period covering today, reduced to what an employee may see. */
export interface OwnPeriod {
  id: string;
  startDate: string;
  endDate: string;
  status: string;
}

/** `null` when no period covers today: the portal then says so instead of guessing a range. */
export function useOwnCurrentPeriod() {
  return useQuery({
    queryKey: ownKeys.period,
    retry: false,
    queryFn: async () =>
      (await http.get<{ period: OwnPeriod | null }>('/me/attendance/current-period')).data.period,
  });
}
