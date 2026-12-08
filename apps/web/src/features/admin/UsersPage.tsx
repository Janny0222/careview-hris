import { CheckCircle2, CircleSlash, MoreHorizontal, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePermission } from '@/features/auth/api';
import { formatDateTime } from '@/lib/format';
import { ROLE_LABELS } from '@/lib/roles';
import { toApiError } from '@/services/http';
import { useUsers, type UserDto, type UsersQuery } from './api';
import { ChangeRolesDialog, CreateUserDialog, UserStatusDialog } from './UserDialogs';

const PAGE_SIZE = 25;

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

export function StatusBadge({ status }: { status: UserDto['status'] }) {
  return status === 'ACTIVE' ? (
    <Badge variant="outline" className="border-transparent bg-success-soft text-success-text">
      <CheckCircle2 aria-hidden="true" /> Active
    </Badge>
  ) : (
    <Badge variant="outline" className="border-dashed border-line-strong text-text-muted">
      <CircleSlash aria-hidden="true" /> Disabled
    </Badge>
  );
}

export function UsersPage() {
  const canCreate = usePermission('user:create');
  const canAssign = usePermission('role:assign');
  const canDisable = usePermission('user:disable');

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | UserDto['status']>('');
  const q = useDebounced(search.trim(), 300);
  // The page belongs to one filter combination: a new search or status starts again at page 1
  // (derived during render, not reset in an effect).
  const filterKey = `${q}|${status}`;
  const [paging, setPaging] = useState({ filterKey, page: 1 });
  const page = paging.filterKey === filterKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ filterKey, page: next });

  const query: UsersQuery = {
    page,
    pageSize: PAGE_SIZE,
    ...(q ? { q } : {}),
    ...(status ? { status } : {}),
  };
  const users = useUsers(query);

  const [creating, setCreating] = useState(false);
  const [rolesFor, setRolesFor] = useState<UserDto | null>(null);
  const [statusFor, setStatusFor] = useState<UserDto | null>(null);

  const total = users.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasActions = canAssign || canDisable;

  return (
    <>
      <PageHeader
        title="Users"
        description="Accounts that can sign in to Careview, and the roles they hold."
        actions={
          canCreate ? (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" /> Create user
            </Button>
          ) : null
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="grid w-full gap-1.5 sm:w-72">
          <Label htmlFor="user-search">Search</Label>
          <Input
            id="user-search"
            type="search"
            placeholder="Email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="grid w-40 gap-1.5">
          <Label htmlFor="user-status">Status</Label>
          <NativeSelect
            id="user-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as '' | UserDto['status'])}
          >
            <option value="">All</option>
            <option value="ACTIVE">Active</option>
            <option value="DISABLED">Disabled</option>
          </NativeSelect>
        </div>
      </div>

      {users.isPending ? (
        <InlineLoader label="Loading users" />
      ) : users.isError ? (
        <FormAlert>{toApiError(users.error).message}</FormAlert>
      ) : users.data.data.length === 0 ? (
        <EmptyState
          title={q || status ? 'No users match these filters' : 'No users yet'}
          description={q || status ? 'Try a different search or status.' : undefined}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Email</TableHead>
                <TableHead scope="col">Roles</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Two-step</TableHead>
                <TableHead scope="col">Last sign-in</TableHead>
                {hasActions ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.data.data.map((user) => (
                <TableRow key={user.id}>
                  <TableCell className="font-medium">{user.email}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {user.roles.map((r) => (
                        <Badge key={r} variant="secondary">
                          {ROLE_LABELS[r]}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={user.status} />
                  </TableCell>
                  <TableCell className="text-text-muted">
                    {user.mfaEnabled ? 'On' : 'Off'}
                  </TableCell>
                  <TableCell className="text-text-muted">
                    {user.lastLoginAt ? formatDateTime(user.lastLoginAt) : 'Never'}
                  </TableCell>
                  {hasActions ? (
                    <TableCell className="w-12 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Actions for ${user.email}`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {canAssign ? (
                            <DropdownMenuItem onSelect={() => setRolesFor(user)}>
                              Change roles
                            </DropdownMenuItem>
                          ) : null}
                          {canDisable ? (
                            <DropdownMenuItem
                              variant={user.status === 'ACTIVE' ? 'destructive' : 'default'}
                              onSelect={() => setStatusFor(user)}
                            >
                              {user.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                            </DropdownMenuItem>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {total > PAGE_SIZE ? (
        <div className="mt-3 flex items-center justify-end gap-2 text-[13px] text-text-muted">
          <span>
            Page {page} of {pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      ) : null}

      <CreateUserDialog open={creating} onOpenChange={setCreating} />
      <ChangeRolesDialog user={rolesFor} onOpenChange={() => setRolesFor(null)} />
      <UserStatusDialog user={statusFor} onOpenChange={() => setStatusFor(null)} />
    </>
  );
}
