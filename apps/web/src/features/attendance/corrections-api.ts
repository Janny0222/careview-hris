import type { AttendanceFlag, AttendanceStatus, CorrectionStatus } from '@careview/shared';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { http, toApiError, type ListResponse } from '@/services/http';
import type { AttendanceRecord } from './api';

// Shapes mirror apps/api/src/modules/attendance/corrections.*. `at` values are Manila wall time
// (`YYYY-MM-DDTHH:mm:ss`).

export interface CorrectionLog {
  at: string;
  type: 'IN' | 'OUT';
}

/** The day as it stood when the request was filed. */
export interface CorrectionSnapshot {
  record: {
    status: AttendanceStatus;
    flags: AttendanceFlag[];
    firstIn: string | null;
    lastOut: string | null;
    workedMin: number;
    lateMin: number;
    undertimeMin: number;
    computedAt: string;
  } | null;
  logs: { id: string; at: string; type: 'IN' | 'OUT' | null; source: string }[];
}

export interface CorrectionRequest {
  id: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  workDate: string;
  currentSnapshot: CorrectionSnapshot;
  requested: { logs: CorrectionLog[]; note: string | null };
  reason: string;
  proof: { originalName: string; mime: string; sizeBytes: number; scanStatus: string } | null;
  status: CorrectionStatus;
  requestedBy: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  version: number;
  createdAt: string;
}

export interface CorrectionDetail {
  request: CorrectionRequest;
  /** The live record of the day; null when it has none. */
  record: AttendanceRecord | null;
}

/** Largest proof the API accepts, and the types it accepts (sniffed server-side too). */
export const PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const PROOF_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png'] as const;

export const CORRECTION_STATUS_LABELS: Record<CorrectionStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
};

const root = ['attendance-corrections'] as const;
export const correctionKeys = {
  all: root,
  inbox: [...root, 'inbox'] as const,
  detail: (id: string) => [...root, 'detail', id] as const,
  own: [...root, 'own'] as const,
};

/** Paths (without the `/api/v1` prefix) for `DownloadLink`. */
export const reviewProofPath = (id: string) => `/attendance/corrections/${id}/proof`;
export const ownProofPath = (id: string) => `/me/attendance/corrections/${id}/proof`;

/** Anything a decision or a cancel can change: requests, and the records a decision recomputes. */
function refresh(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: root }),
    queryClient.invalidateQueries({ queryKey: ['attendance'] }),
    queryClient.invalidateQueries({ queryKey: ['me-attendance'] }),
  ]);
}

// ---- HR inbox -----------------------------------------------------------------------------------

export function useCorrectionInbox(query: {
  status: CorrectionStatus | undefined;
  page: number;
  pageSize: number;
}) {
  return useQuery({
    queryKey: [...correctionKeys.inbox, query],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await http.get<ListResponse<CorrectionRequest>>('/attendance/corrections', {
          params: {
            page: query.page,
            pageSize: query.pageSize,
            ...(query.status ? { status: query.status } : {}),
          },
        })
      ).data,
  });
}

export function useCorrectionDetail(id: string | undefined) {
  return useQuery({
    queryKey: correctionKeys.detail(id ?? ''),
    enabled: !!id,
    retry: false,
    queryFn: async () => (await http.get<CorrectionDetail>(`/attendance/corrections/${id}`)).data,
  });
}

interface DecisionInput {
  id: string;
  version: number;
  note?: string;
}

export function useApproveCorrection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: DecisionInput) =>
      (await http.post<CorrectionDetail>(`/attendance/corrections/${id}/approve`, body)).data,
    // A 409 (stale, already decided, locked) means the page is stale: refresh either way.
    onSettled: () => refresh(queryClient),
  });
}

export function useRejectCorrection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: DecisionInput & { note: string }) =>
      (
        await http.post<{ request: CorrectionRequest }>(
          `/attendance/corrections/${id}/reject`,
          body,
        )
      ).data,
    onSettled: () => refresh(queryClient),
  });
}

// ---- the employee ---------------------------------------------------------------------------------

export function useOwnCorrections(page: number, pageSize: number) {
  return useQuery({
    queryKey: [...correctionKeys.own, page, pageSize],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await http.get<ListResponse<CorrectionRequest>>('/me/attendance/corrections', {
          params: { page, pageSize },
        })
      ).data,
  });
}

export interface CreateCorrectionBody {
  workDate: string;
  logs: CorrectionLog[];
  reason: string;
  note?: string;
  proof?: File | null;
}

export function useCreateCorrection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ proof, logs, note, ...rest }: CreateCorrectionBody) => {
      const body = new FormData();
      body.append('workDate', rest.workDate);
      body.append('logs', JSON.stringify(logs));
      body.append('reason', rest.reason);
      if (note) body.append('note', note);
      if (proof) body.append('proof', proof);
      return (await http.post<{ request: CorrectionRequest }>('/me/attendance/corrections', body))
        .data.request;
    },
    onSettled: () => refresh(queryClient),
  });
}

export function useCancelCorrection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      (await http.post<{ request: CorrectionRequest }>(`/me/attendance/corrections/${id}/cancel`))
        .data.request,
    onSettled: () => refresh(queryClient),
  });
}

// ---- error wording ----------------------------------------------------------------------------------

/** The message for a correction call that failed, by API code (never a silent failure). */
export function describeCorrectionError(error: unknown): string {
  const err = toApiError(error);
  switch (err.code) {
    case 'SAME_AUTHOR':
      return 'A correction request must be decided by someone other than the employee who filed it.';
    case 'INVALID_STATE':
      return 'This request has already been decided or cancelled. It was reloaded with its current state.';
    case 'VERSION_CONFLICT':
      return 'This request was changed by someone else. It was reloaded; check it and try again.';
    case 'CORRECTION_EXISTS':
      return 'You already have a pending request for this day. Cancel it first to file a new one.';
    case 'PERIOD_LOCKED':
      return 'The date falls in an approved payroll period, so attendance there can no longer change.';
    case 'LOG_EXISTS':
      return `${err.message} A requested time matches a voided log and cannot be added again.`;
    default:
      return err.message;
  }
}

/** The form field a 400 points at (`details: { field }` from the service, or zod's `[{ path }]`). */
export function errorField(error: unknown): string | null {
  const { details } = toApiError(error);
  if (Array.isArray(details)) {
    const first = (details as { path?: unknown[] }[])[0]?.path?.[0];
    return typeof first === 'string' ? first : null;
  }
  const field = (details as { field?: unknown } | undefined)?.field;
  return typeof field === 'string' ? field : null;
}
