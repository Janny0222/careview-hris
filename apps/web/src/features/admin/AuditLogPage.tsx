import { AUDIT_ACTIONS, type AuditAction } from '@careview/shared';
import { useState } from 'react';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useAuditLogs } from './api';

const PAGE_SIZE = 50;

/** Read-only, newest-first audit trail with an action filter. */
export function AuditLogPage() {
  const [action, setAction] = useState<'' | AuditAction>('');
  const [page, setPage] = useState(1);
  const logs = useAuditLogs({ page, pageSize: PAGE_SIZE, ...(action ? { action } : {}) });
  const total = logs.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every sign-in, account change and settings change. Times are PHT (Asia/Manila)."
      />
      <div className="mb-4 grid w-64 gap-1.5">
        <Label htmlFor="audit-action">Action</Label>
        <NativeSelect
          id="audit-action"
          value={action}
          onChange={(e) => {
            setAction(e.target.value as '' | AuditAction);
            setPage(1);
          }}
        >
          <option value="">All actions</option>
          {AUDIT_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </NativeSelect>
      </div>

      {logs.isPending ? (
        <InlineLoader label="Loading audit log" />
      ) : logs.isError ? (
        <FormAlert>{toApiError(logs.error).message}</FormAlert>
      ) : logs.data.data.length === 0 ? (
        <EmptyState title="No audit entries" />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">When (PHT)</TableHead>
                <TableHead scope="col">Action</TableHead>
                <TableHead scope="col">Resource</TableHead>
                <TableHead scope="col">Actor</TableHead>
                <TableHead scope="col">Reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.data.data.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell className="whitespace-nowrap">{formatDateTime(entry.occurredAt)}</TableCell>
                  <TableCell className="mono text-xs">{entry.action}</TableCell>
                  <TableCell>
                    <span className="block">{entry.resourceType}</span>
                    {entry.resourceId ? (
                      <span className="mono block text-xs text-text-faint">{entry.resourceId}</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="mono text-xs text-text-muted">
                    {entry.actorUserId ?? 'System'}
                  </TableCell>
                  <TableCell className="max-w-xs truncate" title={entry.reason ?? undefined}>
                    {entry.reason ?? <span className="text-text-faint">—</span>}
                  </TableCell>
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
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      ) : null}
    </>
  );
}
