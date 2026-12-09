import type { OrgKind } from '@careview/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { http } from '@/services/http';

/** An organization record as the API returns it. Positions carry `title`; the other kinds `name`. */
export interface OrgRecord {
  id: string;
  code: string;
  name?: string;
  title?: string;
  address?: string | null;
  region?: string | null;
  parentId?: string | null;
  departmentId?: string | null;
  jobLevel?: string | null;
  isRegular?: boolean;
  archivedAt: string | null;
  version: number;
}

export interface OrgListOptions {
  includeArchived?: boolean;
  q?: string;
}

export const orgKey = (kind: OrgKind, opts?: OrgListOptions) =>
  opts ? (['org', kind, opts] as const) : (['org', kind] as const);

export function useOrgList(kind: OrgKind, opts: OrgListOptions = {}) {
  const params = {
    ...(opts.includeArchived ? { includeArchived: true } : {}),
    ...(opts.q ? { q: opts.q } : {}),
  };
  return useQuery({
    queryKey: orgKey(kind, opts),
    queryFn: async () =>
      (await http.get<{ data: OrgRecord[] }>(`/org/${kind}`, { params })).data.data,
  });
}

/** Any change to a kind refreshes every list of that kind (all filters). */
function useInvalidateKind(kind: OrgKind) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: orgKey(kind) });
}

export function useCreateOrg(kind: OrgKind) {
  const invalidate = useInvalidateKind(kind);
  return useMutation({
    mutationFn: async (input: Record<string, unknown>) =>
      (await http.post<{ record: OrgRecord }>(`/org/${kind}`, input)).data.record,
    onSettled: invalidate,
  });
}

export function useUpdateOrg(kind: OrgKind) {
  const invalidate = useInvalidateKind(kind);
  return useMutation({
    mutationFn: async ({
      id,
      ...body
    }: { id: string; version: number } & Record<string, unknown>) =>
      (await http.patch<{ record: OrgRecord }>(`/org/${kind}/${id}`, body)).data.record,
    onSettled: invalidate,
  });
}

export function useArchiveOrg(kind: OrgKind) {
  const invalidate = useInvalidateKind(kind);
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; reason: string; version: number }) =>
      (await http.post<{ record: OrgRecord }>(`/org/${kind}/${id}/archive`, body)).data.record,
    onSettled: invalidate,
  });
}
