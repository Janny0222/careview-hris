import type {
  ImportBatchStatus,
  ImportFieldKey,
  ImportIssueCode,
  ImportMode,
  ImportRowAction,
  ImportRowStatus,
  ImportStats,
} from '@careview/shared';
import type { ColumnMapping, ConfirmImportInput, ImportDateFormat } from '@careview/validation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { http, type ListResponse } from '@/services/http';

// Shapes mirror apps/api/src/modules/employee-imports (BatchDto and the upload/rows responses).

export interface ImportBatch {
  id: string;
  originalName: string;
  status: ImportBatchStatus;
  sheetName: string | null;
  headerRow: number | null;
  headers: string[] | null;
  mapping: ColumnMapping | null;
  dateFormat: ImportDateFormat;
  mappingProfileId: string | null;
  mode: ImportMode | null;
  sensitiveGroups: string[];
  stats: ImportStats | null;
  hasErrorReport: boolean;
  validateJobId: string | null;
  commitJobId: string | null;
  version: number;
}

export interface UploadResult {
  batch: ImportBatch;
  detection: { sheetName: string; headerRow: number; headers: string[] };
  sampleRows: string[][];
  profileApplied: boolean;
}

export interface RowIssue {
  code: ImportIssueCode;
  field?: string;
  message: string;
}

/** Gov IDs arrive as last 4 only; nothing here is ever more than the API returned. */
export interface DiffEntry {
  field: ImportFieldKey;
  from: string | boolean | null;
  to: string | boolean | null;
}

export interface ImportRow {
  rowNo: number;
  employeeNo: string | null;
  status: ImportRowStatus;
  action: ImportRowAction;
  issues: RowIssue[];
  lastName: string | null;
  firstName: string | null;
  diff?: DiffEntry[];
}

export const TEMPLATE_PATH = '/employee-imports/template';
export const errorReportPath = (batchId: string) => `/employee-imports/${batchId}/error-report`;

const importsKey = ['employee-imports'] as const;
const batchKey = (id: string) => [...importsKey, id] as const;
const samplesKey = (id: string) => [...importsKey, id, 'samples'] as const;

export function useBatch(id: string | undefined) {
  return useQuery({
    queryKey: batchKey(id ?? ''),
    enabled: !!id,
    retry: false,
    queryFn: async () =>
      (await http.get<{ batch: ImportBatch }>(`/employee-imports/${id}`)).data.batch,
  });
}

/** The first rows of the file, kept from the upload response (the batch itself does not store them). */
export function useSampleRows(id: string): string[][] {
  const { data } = useQuery<string[][]>({
    queryKey: samplesKey(id),
    enabled: false,
    queryFn: () => [],
  });
  return data ?? [];
}

export function useUploadImport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (file: File) => {
      const body = new FormData();
      body.append('file', file);
      return (await http.post<UploadResult>('/employee-imports', body)).data;
    },
    onSuccess: (result) => {
      queryClient.setQueryData(batchKey(result.batch.id), result.batch);
      queryClient.setQueryData(samplesKey(result.batch.id), result.sampleRows);
    },
  });
}

export interface MappingInput {
  sheetName: string;
  headerRow: number;
  mapping: ColumnMapping;
  dateFormat: ImportDateFormat;
  version: number;
}

export function useSetMapping(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: MappingInput) =>
      (await http.put<{ batch: ImportBatch }>(`/employee-imports/${id}/mapping`, input)).data.batch,
    onSuccess: (batch) => queryClient.setQueryData(batchKey(id), batch),
  });
}

export function useSaveProfile(batchId: string) {
  return useMutation({
    mutationFn: async (name: string) =>
      (
        await http.post<{ profile: { id: string; name: string } }>('/import-mapping-profiles', {
          name,
          batchId,
        })
      ).data.profile,
  });
}

/** Starts the validate job. The cached batch moves to VALIDATING so the wizard follows the job. */
export function useValidateImport(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      (await http.post<{ jobId: string }>(`/employee-imports/${id}/validate`)).data,
    onSuccess: ({ jobId }) => {
      queryClient.setQueryData<ImportBatch>(batchKey(id), (b) =>
        b ? { ...b, status: 'VALIDATING', validateJobId: jobId } : b,
      );
      void queryClient.invalidateQueries({ queryKey: batchKey(id), exact: true });
    },
  });
}

export function useConfirmImport(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: ConfirmImportInput) =>
      (await http.post<{ jobId: string }>(`/employee-imports/${id}/confirm`, input)).data,
    onSuccess: ({ jobId }) => {
      queryClient.setQueryData<ImportBatch>(batchKey(id), (b) =>
        b ? { ...b, status: 'CONFIRMED', commitJobId: jobId } : b,
      );
      void queryClient.invalidateQueries({ queryKey: batchKey(id), exact: true });
    },
    // A stale version or a second confirm (409): show the server's state again.
    onError: () => queryClient.invalidateQueries({ queryKey: batchKey(id), exact: true }),
  });
}

/** Re-reads the batch, for when a job has finished. */
export function useRefreshBatch(id: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: batchKey(id), exact: true });
}

export const ROW_PAGE_SIZE = 50;

export function useImportRows(id: string, status: ImportRowStatus | undefined, page: number) {
  return useQuery({
    queryKey: [...batchKey(id), 'rows', status ?? 'ALL', page],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (
        await http.get<ListResponse<ImportRow>>(`/employee-imports/${id}/rows`, {
          params: { page, pageSize: ROW_PAGE_SIZE, ...(status ? { status } : {}) },
        })
      ).data,
  });
}
