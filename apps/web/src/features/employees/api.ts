import type { DocumentCategory, EmployeeStatus, GovIdType, SalaryType } from '@careview/shared';
import type {
  ArchiveEmployeeInput,
  BankAccountInput,
  CreateEmployeeInput,
  EmploymentChangeInput,
  RevealInput,
  SalaryChangeInput,
  SetGovIdsInput,
  StatusChangeInput,
  UpdateEmployeeInput,
} from '@careview/validation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { http, type ListResponse } from '@/services/http';

// Response shapes mirror the API DTOs (apps/api/src/modules/employees/serializers.ts and
// documents/documents.service.ts). Money is always a string.

export interface OrgBrief {
  id: string;
  code: string;
  name: string;
}

export interface Assignment {
  branch: OrgBrief;
  department: OrgBrief;
  position: OrgBrief;
  costCenter: OrgBrief | null;
  employmentType: OrgBrief;
}

export interface EmployeeListItem {
  id: string;
  employeeNo: string;
  /** "Last, First Middle Suffix" */
  name: string;
  position: OrgBrief | null;
  branch: OrgBrief | null;
  department: OrgBrief | null;
  employmentType: OrgBrief | null;
  status: EmployeeStatus | null;
  dateHired: string;
  companyEmail: string | null;
}

export interface Masked {
  last4: string;
}

export interface CurrentSalary {
  salaryType: SalaryType;
  baseRate: string;
  isMinimumWageEarner: boolean;
  validFrom: string;
}

export interface EmployeeDto {
  id: string;
  employeeNo: string;
  lastName: string;
  firstName: string;
  middleName: string | null;
  suffix: string | null;
  personalEmail: string | null;
  companyEmail: string | null;
  mobile: string | null;
  emergencyContactName: string | null;
  emergencyContactRelationship: string | null;
  emergencyContactPhone: string | null;
  dateHired: string;
  regularizationDate: string | null;
  separationDate: string | null;
  status: EmployeeStatus | null;
  statusSince: string | null;
  employment: (Assignment & { validFrom: string }) | null;
  govIds: Record<GovIdType, Masked | null>;
  bankAccount: Masked | null;
  archivedAt: string | null;
  version: number;
  birthDate?: string | null;
  address?: string | null;
  currentSalary?: CurrentSalary | null;
}

export type HistoryEvent =
  | { type: 'HIRED'; date: string; employment: Assignment | null; status: EmployeeStatus | null }
  | { type: 'TRANSFER'; date: string; from: Assignment; to: Assignment; reason: string | null }
  | {
      type: 'STATUS';
      date: string;
      from: EmployeeStatus | null;
      to: EmployeeStatus;
      reason: string | null;
    }
  | {
      type: 'SALARY';
      date: string;
      salaryType: SalaryType;
      baseRate: string;
      isMinimumWageEarner: boolean;
      reason: string | null;
      source: string;
    };

export interface SalaryRow {
  id: string;
  validFrom: string;
  validTo: string | null;
  salaryType: SalaryType;
  baseRate: string;
  isMinimumWageEarner: boolean;
  reason: string | null;
  source: string;
}

export type ScanStatus = 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR' | 'NOT_REQUIRED';

export interface DocumentDto {
  id: string;
  employeeId: string;
  category: DocumentCategory;
  title: string;
  employeeVisible: boolean;
  version: number;
  scanStatus: ScanStatus;
  createdAt: string;
  file: { originalName: string; mime: string; sizeBytes: number };
}

/** The `GET /employees` query as the page builds it (the API applies its own defaults). */
export interface EmployeesQuery {
  page: number;
  pageSize: number;
  q?: string;
  branchId?: string;
  departmentId?: string;
  status?: EmployeeStatus;
}

const employeesKey = ['employees'] as const;
const employeeKey = (id: string) => ['employee', id] as const;
const byNumberKey = ['employee-by-number'] as const;
const selfKey = ['self'] as const;

export function useEmployees(query: EmployeesQuery) {
  return useQuery({
    queryKey: [...employeesKey, query],
    queryFn: async () =>
      (await http.get<ListResponse<EmployeeListItem>>('/employees', { params: query })).data,
    placeholderData: keepPreviousData,
  });
}

export function useEmployee(id: string | undefined) {
  return useQuery({
    queryKey: employeeKey(id ?? ''),
    enabled: !!id,
    queryFn: async () =>
      (await http.get<{ employee: EmployeeDto }>(`/employees/${id}`)).data.employee,
  });
}

/** The directory row for an employee number (the URL carries the number, the API wants the id). */
export function useEmployeeByNumber(employeeNo: string | undefined) {
  return useQuery({
    queryKey: [...byNumberKey, employeeNo ?? ''],
    enabled: !!employeeNo,
    queryFn: async () => {
      const { data } = await http.get<ListResponse<EmployeeListItem>>('/employees', {
        params: { employeeNo, page: 1, pageSize: 1, includeArchived: true },
      });
      return data.data[0] ?? null;
    },
  });
}

export function useEmployeeHistory(id: string) {
  return useQuery({
    queryKey: [...employeeKey(id), 'history'],
    queryFn: async () =>
      (await http.get<{ data: HistoryEvent[] }>(`/employees/${id}/history`)).data.data,
  });
}

export function useSalaryHistory(id: string) {
  return useQuery({
    queryKey: [...employeeKey(id), 'salary-history'],
    queryFn: async () =>
      (await http.get<{ data: SalaryRow[] }>(`/employees/${id}/salary-history`)).data.data,
  });
}

/** Polls while a document is still being scanned so "Scanning…" turns into a download on its own. */
function refetchWhileScanning(docs: DocumentDto[] | undefined): number | false {
  return docs?.some((d) => d.scanStatus === 'PENDING') ? 5000 : false;
}

export function useDocuments(id: string) {
  return useQuery({
    queryKey: [...employeeKey(id), 'documents'],
    queryFn: async () =>
      (await http.get<{ data: DocumentDto[] }>(`/employees/${id}/documents`)).data.data,
    refetchInterval: (query) => refetchWhileScanning(query.state.data),
  });
}

export function useOwnProfile() {
  return useQuery({
    queryKey: [...selfKey, 'profile'],
    retry: false,
    queryFn: async () => (await http.get<{ employee: EmployeeDto }>('/me/profile')).data.employee,
  });
}

export function useOwnDocuments() {
  return useQuery({
    queryKey: [...selfKey, 'documents'],
    queryFn: async () => (await http.get<{ data: DocumentDto[] }>('/me/documents')).data.data,
    refetchInterval: (query) => refetchWhileScanning(query.state.data),
  });
}

/** Download paths for DownloadLink (API paths without the `/api/v1` prefix). */
export const documentDownloadPath = (employeeId: string, docId: string) =>
  `/employees/${employeeId}/documents/${docId}/download`;
export const ownDocumentDownloadPath = (docId: string) => `/me/documents/${docId}/download`;

/** Any change to an employee refreshes the directory, the lookup by number and that record. */
function useInvalidateEmployee() {
  const queryClient = useQueryClient();
  return (id?: string) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: employeesKey }),
      queryClient.invalidateQueries({ queryKey: byNumberKey }),
      queryClient.invalidateQueries({ queryKey: id ? employeeKey(id) : ['employee'] }),
      queryClient.invalidateQueries({ queryKey: selfKey }),
    ]);
}

export function useCreateEmployee() {
  const invalidate = useInvalidateEmployee();
  return useMutation({
    mutationFn: async (input: CreateEmployeeInput) =>
      (await http.post<{ employee: EmployeeDto }>('/employees', input)).data.employee,
    onSettled: () => invalidate(),
  });
}

export function useUpdateEmployee(id: string) {
  const invalidate = useInvalidateEmployee();
  return useMutation({
    mutationFn: async (input: UpdateEmployeeInput) =>
      (await http.patch<{ employee: EmployeeDto }>(`/employees/${id}`, input)).data.employee,
    onSettled: () => invalidate(id),
  });
}

export function useArchiveEmployee(id: string) {
  const invalidate = useInvalidateEmployee();
  return useMutation({
    mutationFn: async (input: ArchiveEmployeeInput) =>
      (await http.post<{ employee: EmployeeDto }>(`/employees/${id}/archive`, input)).data.employee,
    onSettled: () => invalidate(id),
  });
}

/** An effective-dated POST: `kind` says whether a row was added or the same-date row corrected. */
function useDatedChange<I>(id: string, path: string) {
  const invalidate = useInvalidateEmployee();
  return useMutation({
    mutationFn: async (input: I) =>
      (
        await http.post<{ employee: EmployeeDto; kind: 'inserted' | 'corrected' | 'unchanged' }>(
          `/employees/${id}/${path}`,
          input,
        )
      ).data,
    onSettled: () => invalidate(id),
  });
}

export const useChangeEmployment = (id: string) =>
  useDatedChange<EmploymentChangeInput>(id, 'employment');
export const useChangeStatus = (id: string) => useDatedChange<StatusChangeInput>(id, 'status');
export const useChangeSalary = (id: string) => useDatedChange<SalaryChangeInput>(id, 'salary');

// Mutations that carry full government IDs or account numbers keep nothing: gcTime 0 drops the
// request variables from the mutation cache as soon as the form unmounts.
export function useSetGovIds(id: string) {
  const invalidate = useInvalidateEmployee();
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: SetGovIdsInput) =>
      (await http.put<{ employee: EmployeeDto }>(`/employees/${id}/gov-ids`, input)).data.employee,
    onSettled: () => invalidate(id),
  });
}

export function useSetBankAccount(id: string) {
  const invalidate = useInvalidateEmployee();
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: BankAccountInput) =>
      (await http.put<{ employee: EmployeeDto }>(`/employees/${id}/bank-account`, input)).data
        .employee,
    onSettled: () => invalidate(id),
  });
}

/**
 * Reveals one full value. The caller keeps the result in component state only and must call
 * `reset()` once it has read it: nothing sensitive stays in the query or mutation cache.
 */
export function useRevealField(id: string) {
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: RevealInput) =>
      (await http.post<{ value: string }>(`/employees/${id}/reveal`, input)).data.value,
  });
}

export interface UploadDocumentInput {
  file: File;
  title: string;
  category: DocumentCategory;
  employeeVisible: boolean;
}

export function useUploadDocument(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: UploadDocumentInput) => {
      const form = new FormData();
      form.append('title', input.title);
      form.append('category', input.category);
      form.append('employeeVisible', String(input.employeeVisible));
      // The file goes last so the text fields are already parsed when the file part arrives.
      form.append('file', input.file);
      return (await http.post<{ document: DocumentDto }>(`/employees/${id}/documents`, form)).data
        .document;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...employeeKey(id), 'documents'] }),
  });
}

export function useArchiveDocument(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ docId, reason }: { docId: string; reason: string }) => {
      await http.post(`/employees/${id}/documents/${docId}/archive`, { reason });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...employeeKey(id), 'documents'] }),
  });
}
