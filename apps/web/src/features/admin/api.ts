import type { AuditAction, PermissionKey, RoleCode } from '@careview/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { meQueryKey } from '@/features/auth/api';
import { http, type ListResponse } from '@/services/http';

// Response shapes mirror the API DTOs (apps/api: UserDto, CompanyDto, SettingDto, audit toDto).

export interface UserDto {
  id: string;
  email: string;
  status: 'ACTIVE' | 'DISABLED';
  roles: RoleCode[];
  employeeId: string | null;
  mfaEnabled: boolean;
  lastLoginAt: string | null;
  version: number;
}

export interface RoleDto {
  code: RoleCode;
  name: string;
  isSystem: boolean;
  permissions: PermissionKey[];
}

export interface CompanyDto {
  id: string;
  legalName: string;
  tradeName: string | null;
  address: string | null;
  tinLast4: string | null;
  sssEmployerNo: string | null;
  philhealthEmployerNo: string | null;
  pagibigEmployerNo: string | null;
  rdoCode: string | null;
  version: number;
}

export type CompanyUpdate = Partial<{
  legalName: string;
  tradeName: string | null;
  address: string | null;
  tin: string | null;
  sssEmployerNo: string | null;
  philhealthEmployerNo: string | null;
  pagibigEmployerNo: string | null;
  rdoCode: string | null;
}> & { version: number };

export interface SettingDto {
  key: string;
  value: unknown;
  version: number;
}

export interface AuditLogDto {
  id: string;
  occurredAt: string;
  actorUserId: string | null;
  actorIp: string | null;
  action: AuditAction;
  resourceType: string;
  resourceId: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  correlationId: string | null;
  prevHash: string;
  hash: string;
}

export interface UsersQuery {
  page: number;
  pageSize: number;
  q?: string;
  status?: 'ACTIVE' | 'DISABLED';
}

const usersKey = ['users'] as const;

export function useUsers(query: UsersQuery) {
  return useQuery({
    queryKey: [...usersKey, query],
    queryFn: async () => (await http.get<ListResponse<UserDto>>('/users', { params: query })).data,
    placeholderData: keepPreviousData,
  });
}

function useInvalidateUsers() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: usersKey });
}

/** Users plus the signed-in user: an admin may have just changed their own roles or status. */
function useInvalidateUsersAndMe() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: usersKey }),
      queryClient.invalidateQueries({ queryKey: meQueryKey }),
    ]);
}

export function useCreateUser() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: async (input: { email: string; roles: RoleCode[] }) =>
      (await http.post<{ user: UserDto; activationToken?: string }>('/users', input)).data,
    onSuccess: invalidate,
  });
}

export function useAssignRoles() {
  const invalidate = useInvalidateUsersAndMe();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; roles: RoleCode[]; reason: string }) =>
      (await http.put<{ roles: RoleCode[] }>(`/users/${id}/roles`, body)).data,
    onSuccess: invalidate,
  });
}

export function useSetUserStatus() {
  const invalidate = useInvalidateUsersAndMe();
  return useMutation({
    mutationFn: async ({
      id,
      action,
      reason,
    }: {
      id: string;
      action: 'disable' | 'enable';
      reason: string;
    }) => (await http.post<{ user: UserDto }>(`/users/${id}/${action}`, { reason })).data.user,
    onSuccess: invalidate,
  });
}

export function useRoles() {
  return useQuery({
    queryKey: ['roles'],
    queryFn: async () => (await http.get<ListResponse<RoleDto>>('/roles')).data.data,
  });
}

const companyKey = ['company'] as const;

export function useCompany() {
  return useQuery({
    queryKey: companyKey,
    queryFn: async () => (await http.get<{ company: CompanyDto }>('/company')).data.company,
  });
}

export function useUpdateCompany() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CompanyUpdate) =>
      (await http.put<{ company: CompanyDto }>('/company', input)).data.company,
    onSuccess: (company) => queryClient.setQueryData(companyKey, company),
  });
}

const settingsKey = ['settings'] as const;

export function useSettings() {
  return useQuery({
    queryKey: settingsKey,
    queryFn: async () => (await http.get<{ data: SettingDto[] }>('/settings')).data.data,
  });
}

export function useUpdateSetting() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ key, value, version }: { key: string; value: unknown; version: number }) =>
      (
        await http.put<{ setting: SettingDto }>(`/settings/${encodeURIComponent(key)}`, {
          value,
          version,
        })
      ).data.setting,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKey }),
  });
}

export interface AuditQuery {
  page: number;
  pageSize: number;
  action?: AuditAction;
}

export function useAuditLogs(query: AuditQuery) {
  return useQuery({
    queryKey: ['audit-logs', query],
    queryFn: async () =>
      (await http.get<ListResponse<AuditLogDto>>('/audit-logs', { params: query })).data,
    placeholderData: keepPreviousData,
  });
}
