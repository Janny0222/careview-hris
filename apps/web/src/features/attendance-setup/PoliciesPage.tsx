import { CirclePlay, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePermission } from '@/features/auth/api';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useActivatePolicy, usePolicies, type Policy } from './api';
import { PolicyDialog } from './PolicyDialog';
import { ConfirmDialog, StatusBadge } from './shared';

export function PoliciesPage() {
  const canManage = usePermission('attendance_policy:manage');
  const list = usePolicies();
  const activate = useActivatePolicy();
  const [editing, setEditing] = useState<{ policy: Policy | null } | null>(null);
  const [activating, setActivating] = useState<Policy | null>(null);
  const policies = [...(list.data ?? [])].sort((a, b) => b.version - a.version);

  return (
    <>
      <PageHeader
        title="Attendance policies"
        description="How lateness, undertime, overtime and night hours are worked out. A version governs the dates it covers once it is activated."
        actions={
          canManage ? (
            <Button onClick={() => setEditing({ policy: null })}>
              <Plus aria-hidden="true" /> New version
            </Button>
          ) : null
        }
      />
      {list.isPending ? (
        <InlineLoader label="Loading policies" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : policies.length === 0 ? (
        <EmptyState title="No attendance policy versions yet" />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Version</TableHead>
                <TableHead scope="col">Label</TableHead>
                <TableHead scope="col">Valid from</TableHead>
                <TableHead scope="col">Valid to</TableHead>
                <TableHead scope="col">Grace</TableHead>
                <TableHead scope="col">Status</TableHead>
                {canManage ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {policies.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="mono font-medium">{p.version}</TableCell>
                  <TableCell>{p.label}</TableCell>
                  <TableCell>{formatDate(p.validFrom)}</TableCell>
                  <TableCell>{p.validTo ? formatDate(p.validTo) : 'Open-ended'}</TableCell>
                  <TableCell>{p.graceMinutes} min</TableCell>
                  <TableCell>
                    {p.active ? (
                      <StatusBadge tone="success">Active</StatusBadge>
                    ) : (
                      <StatusBadge tone="warning">Draft</StatusBadge>
                    )}
                  </TableCell>
                  {canManage ? (
                    <TableCell className="w-24 text-right">
                      {p.active ? null : (
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Edit version ${p.version}`}
                            onClick={() => setEditing({ policy: p })}
                          >
                            <Pencil aria-hidden="true" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Activate version ${p.version}`}
                            onClick={() => setActivating(p)}
                          >
                            <CirclePlay aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <PolicyDialog
        open={!!editing}
        policy={editing?.policy ?? null}
        base={policies[0] ?? null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
      />
      <ConfirmDialog
        open={!!activating}
        onOpenChange={(open) => (open ? undefined : setActivating(null))}
        title="Activate policy"
        confirmLabel="Activate policy"
        description={
          activating
            ? `Activate version ${activating.version} (${activating.label}) from ${formatDate(activating.validFrom)}. It then governs how attendance is computed for those dates, and the open-ended version before it ends the day before.`
            : ''
        }
        onConfirm={async () => {
          if (!activating) return;
          await activate.mutateAsync({ id: activating.id, rowVersion: activating.rowVersion });
          toast.success(`Policy version ${activating.version} is active`);
        }}
      />
    </>
  );
}
