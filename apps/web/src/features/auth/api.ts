import type { MeDto, PermissionKey } from '@careview/shared';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { http, toApiError } from '@/services/http';

export const meQueryKey = ['me'] as const;

export type LoginResult =
  | { kind: 'signed_in'; user: MeDto }
  | { kind: 'mfa_required' }
  | { kind: 'mfa_enrollment_required' };

export async function login(email: string, password: string): Promise<LoginResult> {
  const { data } = await http.post<
    { user: MeDto } | { mfaRequired: true } | { mfaEnrollmentRequired: true }
  >('/auth/login', { email, password });
  if ('user' in data) return { kind: 'signed_in', user: data.user };
  if ('mfaRequired' in data) return { kind: 'mfa_required' };
  return { kind: 'mfa_enrollment_required' };
}

export type MfaVerifyInput = { code: string } | { recoveryCode: string };

export async function verifyMfaLogin(input: MfaVerifyInput): Promise<MeDto> {
  const { data } = await http.post<{ user: MeDto }>('/auth/mfa/verify-login', input);
  return data.user;
}

export interface MfaEnrollment {
  otpauthUrl: string;
  secretBase32: string;
}

export async function startMfaEnrollment(): Promise<MfaEnrollment> {
  const { data } = await http.post<MfaEnrollment>('/auth/mfa/enroll/start');
  return data;
}

export async function confirmMfaEnrollment(code: string): Promise<string[]> {
  const { data } = await http.post<{ recoveryCodes: string[] }>('/auth/mfa/enroll/confirm', {
    code,
  });
  return data.recoveryCodes;
}

export async function activateAccount(token: string, password: string): Promise<void> {
  await http.post('/auth/activate', { token, password });
}

export async function logout(): Promise<void> {
  await http.post('/auth/logout');
}

/**
 * The signed-in user, or null when there is no session. A session that still has to enroll in
 * MFA surfaces as an error with code MFA_ENROLLMENT_REQUIRED (RequireAuth routes on it).
 */
export async function fetchMe(): Promise<MeDto | null> {
  try {
    const { data } = await http.get<MeDto>('/auth/me');
    return data;
  } catch (error) {
    if (error instanceof AxiosError && error.response?.status === 401) return null;
    throw error;
  }
}

export function useMe() {
  return useQuery({
    queryKey: meQueryKey,
    queryFn: fetchMe,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export function usePermission(key: PermissionKey): boolean {
  const { data: me } = useMe();
  return me?.permissions.includes(key) ?? false;
}

export function isMfaEnrollmentError(error: unknown): boolean {
  return toApiError(error).code === 'MFA_ENROLLMENT_REQUIRED';
}

/** Drops every cached query and marks the user signed out. */
export function clearSession(queryClient: QueryClient): void {
  queryClient.clear();
  queryClient.setQueryData(meQueryKey, null);
}

export function useSignOut() {
  const queryClient = useQueryClient();
  return async () => {
    try {
      await logout();
    } finally {
      clearSession(queryClient);
    }
  };
}

/** Only same-app paths are allowed as a post-login destination. */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) {
    return null;
  }
  if (next.startsWith('/login') || next.startsWith('/activate')) return null;
  return next;
}
