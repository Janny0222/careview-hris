import { PERMISSIONS } from '@careview/shared';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ROLE_LABELS } from '@/lib/roles';
import { toApiError } from '@/services/http';
import { useRoles } from './api';

/** Read-only list of roles and what each one grants. */
export function RolesPage() {
  const roles = useRoles();
  return (
    <>
      <PageHeader title="Roles" description="What each role can do. Assign roles from Users." />
      {roles.isPending ? (
        <InlineLoader label="Loading roles" />
      ) : roles.isError ? (
        <FormAlert>{toApiError(roles.error).message}</FormAlert>
      ) : roles.data.length === 0 ? (
        <EmptyState title="No roles" />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Role</TableHead>
                <TableHead scope="col">Permissions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roles.data.map((role) => (
                <TableRow key={role.code} className="align-top">
                  <TableCell className="w-64">
                    <span className="block font-medium">{ROLE_LABELS[role.code] ?? role.name}</span>
                    <span className="mono block text-xs text-text-faint">{role.code}</span>
                    {role.isSystem ? (
                      <Badge variant="outline" className="mt-1.5">
                        System role
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {role.permissions.length === 0 ? (
                      <span className="text-text-muted">Self-service only</span>
                    ) : (
                      <ul className="flex flex-wrap gap-1.5">
                        {role.permissions.map((p) => (
                          <li key={p}>
                            <Badge variant="secondary" title={p}>
                              {PERMISSIONS[p]?.description ?? p}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
