import type {
  AttendanceFlag,
  AttendanceStatus,
  DiscrepancyCounts,
  DiscrepancyKind,
  DtrFormat,
  DtrImportStats,
  DtrPreviewDayStatus,
  ImportBatchStatus,
  LogSource,
  ResolutionKind,
} from '@careview/shared';
import type {
  ApproveAttendanceInput,
  ConfirmDtrImportInput,
  CreateLogVoidInput,
  CreateResolutionInput,
  DtrColumnMapping,
  DtrMappingInput,
  DtrUploadInput,
  ManualLogsInput,
  ReopenAttendanceInput,
} from '@careview/validation';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { keys as setupKeys, type Period } from '@/features/attendance-setup/api';
import { http, type ListResponse } from '@/services/http';

// Shapes mirror apps/api/src/modules/{attendance,attendance-imports,payroll-periods}. Dates are
// Manila calendar dates (`YYYY-MM-DD`); `at` values are Manila wall time (`YYYY-MM-DDTHH:mm:ss`)
// except a record's `firstIn` / `lastOut`, which are ISO instants with +08:00.

export interface ShiftDay {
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

export interface ShiftInstance {
  workDate: string;
  scheduleId: string | null;
  scheduleCode: string | null;
  source: 'ASSIGNMENT' | 'OVERRIDE';
  day: ShiftDay;
  otEligible: boolean;
  ndEligible: boolean;
}

export type IgnoredReason = 'DUPLICATE_SCAN' | 'VOIDED' | 'OUTSIDE_WINDOW';

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  workDate: string;
  shiftSnapshot: ShiftInstance | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMin: number;
  regularMin: number;
  lateMin: number;
  undertimeMin: number;
  breakMin: number;
  otCandidateMin: number;
  otApprovedMin: number;
  ndMin: number;
  ndOtMin: number;
  restDay: boolean;
  holidayIds: string[];
  flags: AttendanceFlag[];
  status: AttendanceStatus;
  computedFrom: {
    logIds: string[];
    ignored: { logId: string; reason: IgnoredReason }[];
    policyVersion: number;
    resolutionId: string | null;
    inputHash: string;
    error?: string;
  };
  payrollPeriodId: string | null;
  /** True once the period's attendance is approved: the day is locked. */
  approved: boolean;
  computedAt: string;
}

export interface AttendanceLog {
  id: string;
  source: LogSource;
  at: string;
  type: 'IN' | 'OUT' | null;
  deviceId: string | null;
  voided: boolean;
  reason: string | null;
}

export interface Adjustment {
  id: string;
  field: string;
  oldValue: unknown;
  newValue: unknown;
  reason: string;
  source: 'MANUAL' | 'CORRECTION_REQUEST';
  refId: string | null;
  actorId: string;
  createdAt: string;
}

export interface Resolution {
  id: string;
  kind: ResolutionKind;
  reason: string;
  resolvedBy: string;
  createdAt: string;
}

export interface RecordDetail {
  record: AttendanceRecord;
  usedLogs: AttendanceLog[];
  ignoredLogs: (AttendanceLog & { ignoredReason: IgnoredReason })[];
  adjustments: Adjustment[];
  resolution: Resolution | null;
}

export interface Discrepancy {
  recordId: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  workDate: string;
  status: string;
  flags: string[];
  kinds: DiscrepancyKind[];
  payrollPeriodId: string | null;
  resolution: { id: string; kind: ResolutionKind } | null;
}

export interface DiscrepancyList extends ListResponse<Discrepancy> {
  range: { from: string; to: string };
  counts: DiscrepancyCounts;
}

export interface UnmatchedGroup {
  employeeNoRaw: string;
  logCount: number;
  firstAt: string;
  lastAt: string;
  batchIds: string[];
  employee: { id: string; employeeNo: string; name: string } | null;
}

export interface RelinkResult {
  linked: number;
  skippedLocked: number;
  skippedNotEmployed: number;
  employees: { employeeId: string; employeeNo: string; logCount: number }[];
  jobIds: string[];
}

export interface ProcessError {
  employeeId: string;
  code: string;
  message: string;
}

/** The approve job's result (`GET /jobs/:id`.result once COMPLETED). */
export type ApprovalResult =
  | { approved: true; period: Period; recordsApproved: number; counts: DiscrepancyCounts }
  | { approved: false; code: 'OPEN_DISCREPANCIES'; counts: DiscrepancyCounts }
  | { approved: false; code: 'PROCESSING_ERRORS'; errors: ProcessError[] }
  | { approved: false; code: 'VERSION_CONFLICT' | 'ALREADY_APPROVED' | 'NOT_FOUND' };

// ---- query keys -------------------------------------------------------------------------------

const root = ['attendance'] as const;
export const attendanceKeys = {
  all: root,
  records: [...root, 'records'] as const,
  detail: (employeeId: string, workDate: string) =>
    [...root, 'detail', employeeId, workDate] as const,
  discrepancies: [...root, 'discrepancies'] as const,
  unmatched: [...root, 'unmatched'] as const,
  imports: ['attendance-imports'] as const,
};

/** Anything an attendance write can change. */
function refreshAttendance(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: root }),
    queryClient.invalidateQueries({ queryKey: setupKeys.periods }),
  ]);
}

// ---- records ----------------------------------------------------------------------------------

export interface RecordsQuery {
  from: string;
  to: string;
  employeeId?: string;
  branchId?: string;
  departmentId?: string;
  status?: AttendanceStatus;
  flag?: AttendanceFlag;
  page: number;
  pageSize: number;
}

export function useAttendanceRecords(query: RecordsQuery, enabled = true) {
  return useQuery({
    queryKey: [...attendanceKeys.records, query],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (await http.get<ListResponse<AttendanceRecord>>('/attendance/records', { params: query }))
        .data,
  });
}

export function useRecordDetail(employeeId: string | undefined, workDate: string | undefined) {
  return useQuery({
    queryKey: attendanceKeys.detail(employeeId ?? '', workDate ?? ''),
    enabled: !!employeeId && !!workDate,
    retry: false,
    queryFn: async () =>
      (await http.get<RecordDetail>(`/attendance/records/${employeeId}/${workDate}`)).data,
  });
}

// ---- discrepancies, resolutions, voids, manual entry --------------------------------------------

export function useDiscrepancies(
  query: { periodId: string; kind?: DiscrepancyKind; page: number; pageSize: number } | null,
) {
  return useQuery({
    queryKey: [...attendanceKeys.discrepancies, query],
    enabled: query !== null,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (await http.get<DiscrepancyList>('/attendance/discrepancies', { params: query })).data,
  });
}

function useAttendanceWrite<TInput, TOutput>(run: (input: TInput) => Promise<TOutput>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    // A 409 means the page is stale: refresh either way.
    onSettled: () => refreshAttendance(queryClient),
  });
}

export const useResolveDay = () =>
  useAttendanceWrite(
    async (input: CreateResolutionInput) =>
      (await http.post('/attendance/resolutions', input)).data as { resolution: Resolution },
  );

export const useVoidLog = () =>
  useAttendanceWrite(
    async (input: CreateLogVoidInput) =>
      (await http.post('/attendance/log-voids', input)).data as { workDate: string },
  );

export const useManualEntry = () =>
  useAttendanceWrite(
    async (input: ManualLogsInput) =>
      (await http.post('/attendance/manual-logs', input)).data as unknown,
  );

// ---- unmatched logs ------------------------------------------------------------------------------

export function useUnmatchedLogs(page: number, pageSize: number) {
  return useQuery({
    queryKey: [...attendanceKeys.unmatched, page, pageSize],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await http.get<ListResponse<UnmatchedGroup>>('/attendance/unmatched-logs', {
          params: { page, pageSize },
        })
      ).data,
  });
}

export const useRelinkLogs = () =>
  useAttendanceWrite(
    async (input: { employeeNoRaw?: string }) =>
      (await http.post<RelinkResult>('/attendance/unmatched-logs/relink', input)).data,
  );

// ---- period approval -----------------------------------------------------------------------------

export function useApprovePeriod() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ periodId, ...body }: { periodId: string } & ApproveAttendanceInput) =>
      (await http.post<{ jobId: string }>(`/payroll-periods/${periodId}/approve-attendance`, body))
        .data,
    onError: () => queryClient.invalidateQueries({ queryKey: setupKeys.periods }),
  });
}

export function useReopenPeriod() {
  return useAttendanceWrite(
    async ({ periodId, ...body }: { periodId: string } & ReopenAttendanceInput) =>
      (await http.post(`/payroll-periods/${periodId}/reopen-attendance`, body)).data as unknown,
  );
}

/** Re-reads everything an approval (or its failure) may have changed. */
export function useRefreshAttendance() {
  const queryClient = useQueryClient();
  return () => refreshAttendance(queryClient);
}

// ---- DTR import -----------------------------------------------------------------------------------

export interface DtrBatch {
  id: string;
  format: DtrFormat;
  rangeStart: string;
  rangeEnd: string;
  originalName: string;
  fileSha256: string;
  status: ImportBatchStatus;
  sheetName: string | null;
  headerRow: number | null;
  headers: string[] | null;
  mapping: DtrColumnMapping | null;
  dateFormat: 'ISO' | 'MDY' | 'DMY';
  mappingProfileId: string | null;
  overrideReason: string | null;
  stats: DtrImportStats | null;
  hasErrorReport: boolean;
  validateJobId: string | null;
  commitJobId: string | null;
  version: number;
}

/** A batch whose file was already imported for an overlapping range. */
export interface DuplicateFile {
  batchId: string;
  code: 'DUPLICATE_FILE';
}

export interface DtrUploadResult {
  batch: DtrBatch;
  detection: { sheetName: string; headerRow: number; headers: string[] };
  sampleRows: string[][];
  profileApplied: boolean;
  duplicateFile: DuplicateFile | null;
}

export interface DtrIssue {
  code: string;
  field?: string;
  severity: 'ERROR' | 'WARNING';
  message: string;
}

export interface DtrRow {
  rowNo: number;
  employeeNo: string | null;
  employeeId: string | null;
  status: 'VALID' | 'WARNING' | 'INVALID' | 'DUPLICATE' | 'SKIPPED';
  issues: DtrIssue[];
  payload: {
    logs: { at: string; type: 'IN' | 'OUT' | null; deviceId: string | null }[];
    workDate: string | null;
    breakMinutes: number | null;
    remarks?: string | null;
  };
  committed: boolean;
}

export interface DtrProfile {
  id: string;
  name: string;
  format: DtrFormat;
  mapping: DtrColumnMapping;
  dateFormat: 'ISO' | 'MDY' | 'DMY';
  version: number;
}

export interface DtrPreview {
  rangeStart: string;
  rangeEnd: string;
  lockedDates: string[];
  employees: {
    employeeId: string;
    employeeNo: string;
    employeeName: string;
    days: { date: string; status: DtrPreviewDayStatus; flags: string[] }[];
  }[];
  ambiguousDays: {
    employeeId: string;
    employeeNo: string;
    workDate: string;
    status: string | null;
    flags: string[];
    reason?: string;
  }[];
}

export const dtrTemplatePath = (format: DtrFormat) =>
  `/attendance-imports/template?format=${format}`;
export const dtrErrorReportPath = (batchId: string) =>
  `/attendance-imports/${batchId}/error-report`;

const importKey = (id: string) => [...attendanceKeys.imports, id] as const;
const samplesKey = (id: string) => [...attendanceKeys.imports, id, 'samples'] as const;

export function useDtrBatch(id: string | undefined) {
  return useQuery({
    queryKey: importKey(id ?? ''),
    enabled: !!id,
    retry: false,
    queryFn: async () =>
      (
        await http.get<{ batch: DtrBatch; duplicateFile: DuplicateFile | null }>(
          `/attendance-imports/${id}`,
        )
      ).data,
  });
}

/** The first rows of the file, kept from the upload response (the batch itself does not store them). */
export function useDtrSampleRows(id: string): string[][] {
  const { data } = useQuery<string[][]>({
    queryKey: samplesKey(id),
    enabled: false,
    queryFn: () => [],
  });
  return data ?? [];
}

export function useUploadDtr() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, ...fields }: { file: File } & DtrUploadInput) => {
      const body = new FormData();
      body.append('format', fields.format);
      body.append('rangeStart', fields.rangeStart);
      body.append('rangeEnd', fields.rangeEnd);
      body.append('file', file);
      return (await http.post<DtrUploadResult>('/attendance-imports', body)).data;
    },
    onSuccess: (result) => {
      queryClient.setQueryData(importKey(result.batch.id), {
        batch: result.batch,
        duplicateFile: result.duplicateFile,
      });
      queryClient.setQueryData(samplesKey(result.batch.id), result.sampleRows);
    },
  });
}

export function useDtrProfiles(format: DtrFormat) {
  return useQuery({
    queryKey: [...attendanceKeys.imports, 'profiles', format],
    queryFn: async () =>
      (
        await http.get<{ data: DtrProfile[] }>('/attendance-imports/mapping-profiles', {
          params: { format },
        })
      ).data.data,
  });
}

export function useSaveDtrProfile(batchId: string, format: DtrFormat) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) =>
      (
        await http.post<{ profile: DtrProfile }>('/attendance-imports/mapping-profiles', {
          name,
          batchId,
        })
      ).data.profile,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: [...attendanceKeys.imports, 'profiles', format],
      }),
  });
}

export function useSetDtrMapping(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: DtrMappingInput) =>
      (await http.put<{ batch: DtrBatch }>(`/attendance-imports/${id}/mapping`, input)).data.batch,
    onSuccess: (batch) =>
      queryClient.setQueryData<{ batch: DtrBatch; duplicateFile: DuplicateFile | null }>(
        importKey(id),
        (old) => ({ duplicateFile: old?.duplicateFile ?? null, batch }),
      ),
  });
}

/** Starts the validate job. The cached batch moves to VALIDATING so the wizard follows the job. */
export function useValidateDtr(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      (await http.post<{ jobId: string }>(`/attendance-imports/${id}/validate`)).data,
    onSuccess: ({ jobId }) => {
      queryClient.setQueryData<{ batch: DtrBatch; duplicateFile: DuplicateFile | null }>(
        importKey(id),
        (old) =>
          old
            ? { ...old, batch: { ...old.batch, status: 'VALIDATING', validateJobId: jobId } }
            : old,
      );
      void queryClient.invalidateQueries({ queryKey: importKey(id), exact: true });
    },
  });
}

export function useConfirmDtr(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: ConfirmDtrImportInput) =>
      (await http.post<{ jobId: string }>(`/attendance-imports/${id}/confirm`, input)).data,
    onSuccess: ({ jobId }) => {
      queryClient.setQueryData<{ batch: DtrBatch; duplicateFile: DuplicateFile | null }>(
        importKey(id),
        (old) =>
          old ? { ...old, batch: { ...old.batch, status: 'CONFIRMED', commitJobId: jobId } } : old,
      );
      void queryClient.invalidateQueries({ queryKey: importKey(id), exact: true });
    },
    // A stale version or a second confirm (409): show the server's state again.
    onError: () => queryClient.invalidateQueries({ queryKey: importKey(id), exact: true }),
  });
}

/** Re-reads the batch, for when a job has finished. */
export function useRefreshDtrBatch(id: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: importKey(id), exact: true });
}

export const DTR_ROW_PAGE_SIZE = 50;

export function useDtrRows(id: string, status: DtrRow['status'] | undefined, page: number) {
  return useQuery({
    queryKey: [...importKey(id), 'rows', status ?? 'ALL', page],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await http.get<ListResponse<DtrRow>>(`/attendance-imports/${id}/rows`, {
          params: { page, pageSize: DTR_ROW_PAGE_SIZE, ...(status ? { status } : {}) },
        })
      ).data,
  });
}

export function useDtrPreview(id: string, enabled: boolean) {
  return useQuery({
    queryKey: [...importKey(id), 'preview'],
    enabled,
    retry: false,
    queryFn: async () => (await http.get<DtrPreview>(`/attendance-imports/${id}/preview`)).data,
  });
}
