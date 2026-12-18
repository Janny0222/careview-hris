import type {
  HolidayType,
  PayrollFrequency,
  PeriodAttendanceStatus,
  ScheduleTargetType,
  ShiftType,
} from '@careview/shared';
import type {
  CreateHolidayInput,
  CreatePayRuleInput,
  CreatePeriodInput,
  CreatePolicyInput,
  CreateScheduleAssignmentInput,
  CreateScheduleInput,
  CreateScheduleOverrideInput,
  HolidayPayRules,
  UpdateHolidayInput,
  UpdatePayRuleInput,
  UpdatePeriodInput,
  UpdatePolicyInput,
  UpdateScheduleAssignmentInput,
  UpdateScheduleInput,
} from '@careview/validation';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { http } from '@/services/http';

// Response shapes mirror the API DTOs (apps/api/src/modules/{schedules,holidays,payroll-periods}/
// *.models.ts). Dates are Manila calendar dates (`YYYY-MM-DD`), times Manila `HH:mm`.

export interface ScheduleDay {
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

export interface Schedule {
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
  days?: ScheduleDay[];
}

export interface ScheduleAssignment {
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

export interface ScheduleOverride {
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

export interface Holiday {
  id: string;
  date: string;
  name: string;
  holidayType: HolidayType;
  branchId: string | null;
  sourceReference: string | null;
  version: number;
}

export type Rounding =
  { mode: 'EXACT' } | { mode: 'BLOCK'; minutes: 5 | 10 | 15 | 30; direction: 'UP' | 'DOWN' };

export interface Policy {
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
  active: boolean;
  activatedBy: string | null;
  activatedAt: string | null;
  rowVersion: number;
}

export type PayRuleStatus = 'DRAFT' | 'ACTIVE' | 'RETIRED';

export interface PayRule {
  id: string;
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

export interface Period {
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

const root = 'attendance-setup';
export const keys = {
  schedules: [root, 'schedules'] as const,
  assignments: [root, 'assignments'] as const,
  overrides: [root, 'overrides'] as const,
  holidays: [root, 'holidays'] as const,
  policies: [root, 'policies'] as const,
  payRules: [root, 'pay-rules'] as const,
  periods: [root, 'periods'] as const,
};

/** A write that refreshes every query under `key` whether it worked or not (a 409 means stale). */
function useWrite<TInput, TOutput>(
  key: QueryKey,
  run: (input: TInput) => Promise<TOutput>,
  alsoInvalidate: QueryKey[] = [],
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: async () => {
      await Promise.all(
        [key, ...alsoInvalidate].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    },
  });
}

// ---- schedules ------------------------------------------------------------------------------

export function useSchedules(active?: boolean) {
  return useQuery({
    queryKey: [...keys.schedules, 'list', active ?? 'all'],
    queryFn: async () =>
      (
        await http.get<{ data: Schedule[] }>('/schedules', {
          params: active === undefined ? {} : { active },
        })
      ).data.data,
  });
}

export function useSchedule(id: string | null) {
  return useQuery({
    queryKey: [...keys.schedules, 'one', id],
    enabled: id !== null,
    queryFn: async () => (await http.get<{ record: Schedule }>(`/schedules/${id}`)).data.record,
  });
}

export const useCreateSchedule = () =>
  useWrite(
    keys.schedules,
    async (input: CreateScheduleInput) =>
      (await http.post<{ record: Schedule }>('/schedules', input)).data.record,
  );

export const useUpdateSchedule = (id: string) =>
  useWrite(
    keys.schedules,
    async (input: UpdateScheduleInput) =>
      (await http.patch<{ record: Schedule }>(`/schedules/${id}`, input)).data.record,
  );

export const useArchiveSchedule = () =>
  useWrite(
    keys.schedules,
    async ({ id, ...body }: { id: string; version: number; reason?: string }) =>
      (await http.post<{ record: Schedule }>(`/schedules/${id}/archive`, body)).data.record,
  );

// ---- assignments ----------------------------------------------------------------------------

export function useAssignments() {
  return useQuery({
    queryKey: [...keys.assignments, 'list'],
    queryFn: async () =>
      (await http.get<{ data: ScheduleAssignment[] }>('/schedule-assignments')).data.data,
  });
}

export const useCreateAssignment = () =>
  useWrite(
    keys.assignments,
    async (input: CreateScheduleAssignmentInput) =>
      (await http.post<{ record: ScheduleAssignment }>('/schedule-assignments', input)).data.record,
  );

export const useUpdateAssignment = () =>
  useWrite(
    keys.assignments,
    async ({ id, ...body }: { id: string } & UpdateScheduleAssignmentInput) =>
      (await http.patch<{ record: ScheduleAssignment }>(`/schedule-assignments/${id}`, body)).data
        .record,
  );

export const useDeleteAssignment = () =>
  useWrite(keys.assignments, async (id: string) => {
    await http.delete(`/schedule-assignments/${id}`);
  });

// ---- overrides ------------------------------------------------------------------------------

export function useOverrides(employeeId: string | null) {
  return useQuery({
    queryKey: [...keys.overrides, employeeId],
    enabled: employeeId !== null,
    queryFn: async () =>
      (
        await http.get<{ data: ScheduleOverride[] }>('/schedule-overrides', {
          params: { employeeId },
        })
      ).data.data,
  });
}

export const useCreateOverride = () =>
  useWrite(
    keys.overrides,
    async (input: CreateScheduleOverrideInput) =>
      (await http.post<{ record: ScheduleOverride }>('/schedule-overrides', input)).data.record,
  );

export const useDeleteOverride = () =>
  useWrite(keys.overrides, async (id: string) => {
    await http.delete(`/schedule-overrides/${id}`);
  });

// ---- holidays -------------------------------------------------------------------------------

export function useHolidays(year: number) {
  return useQuery({
    queryKey: [...keys.holidays, year],
    queryFn: async () =>
      (await http.get<{ data: Holiday[] }>('/holidays', { params: { year } })).data.data,
  });
}

export const useCreateHoliday = () =>
  useWrite(
    keys.holidays,
    async (input: CreateHolidayInput) =>
      (await http.post<{ record: Holiday }>('/holidays', input)).data.record,
  );

export const useUpdateHoliday = () =>
  useWrite(
    keys.holidays,
    async ({ id, ...body }: { id: string } & UpdateHolidayInput) =>
      (await http.patch<{ record: Holiday }>(`/holidays/${id}`, body)).data.record,
  );

export const useDeleteHoliday = () =>
  useWrite(keys.holidays, async (id: string) => {
    await http.delete(`/holidays/${id}`);
  });

// ---- attendance policies --------------------------------------------------------------------

export function usePolicies() {
  return useQuery({
    queryKey: keys.policies,
    queryFn: async () => (await http.get<{ data: Policy[] }>('/attendance-policies')).data.data,
  });
}

export const useCreatePolicy = () =>
  useWrite(
    keys.policies,
    async (input: CreatePolicyInput) =>
      (await http.post<{ record: Policy }>('/attendance-policies', input)).data.record,
  );

export const useUpdatePolicy = () =>
  useWrite(
    keys.policies,
    async ({ id, ...body }: { id: string } & UpdatePolicyInput) =>
      (await http.patch<{ record: Policy }>(`/attendance-policies/${id}`, body)).data.record,
  );

export const useActivatePolicy = () =>
  useWrite(
    keys.policies,
    async ({ id, rowVersion }: { id: string; rowVersion: number }) =>
      (await http.post<{ record: Policy }>(`/attendance-policies/${id}/activate`, { rowVersion }))
        .data.record,
  );

// ---- holiday pay rules ----------------------------------------------------------------------

export function usePayRules() {
  return useQuery({
    queryKey: keys.payRules,
    queryFn: async () => (await http.get<{ data: PayRule[] }>('/holiday-pay-rules')).data.data,
  });
}

export const useCreatePayRule = () =>
  useWrite(
    keys.payRules,
    async (input: CreatePayRuleInput) =>
      (await http.post<{ record: PayRule }>('/holiday-pay-rules', input)).data.record,
  );

export const useUpdatePayRule = () =>
  useWrite(
    keys.payRules,
    async ({ id, ...body }: { id: string } & UpdatePayRuleInput) =>
      (await http.patch<{ record: PayRule }>(`/holiday-pay-rules/${id}`, body)).data.record,
  );

export const useActivatePayRule = () =>
  useWrite(
    keys.payRules,
    async ({
      id,
      ...body
    }: {
      id: string;
      sourceReference: string;
      verifiedAgainstSource: true;
      rowVersion: number;
    }) =>
      (await http.post<{ record: PayRule }>(`/holiday-pay-rules/${id}/activate`, body)).data.record,
  );

export const useRetirePayRule = () =>
  useWrite(
    keys.payRules,
    async ({ id, ...body }: { id: string; rowVersion: number; reason?: string }) =>
      (await http.post<{ record: PayRule }>(`/holiday-pay-rules/${id}/retire`, body)).data.record,
  );

// ---- payroll periods ------------------------------------------------------------------------

export function usePeriods() {
  return useQuery({
    queryKey: keys.periods,
    queryFn: async () => (await http.get<{ data: Period[] }>('/payroll-periods')).data.data,
  });
}

export const useCreatePeriod = () =>
  useWrite(
    keys.periods,
    async (input: CreatePeriodInput) =>
      (await http.post<{ record: Period }>('/payroll-periods', input)).data.record,
  );

export const useUpdatePeriod = () =>
  useWrite(
    keys.periods,
    async ({ id, ...body }: { id: string } & UpdatePeriodInput) =>
      (await http.patch<{ record: Period }>(`/payroll-periods/${id}`, body)).data.record,
  );
