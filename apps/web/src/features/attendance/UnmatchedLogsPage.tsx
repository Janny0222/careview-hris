import { Link2 } from 'lucide-react';
import { useState } from 'react';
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
import { describeError } from '@/features/attendance-setup/shared';
import { usePermission } from '@/features/auth/api';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useRelinkLogs, useUnmatchedLogs, type RelinkResult } from './api';
import { time24 } from './labels';
import { Pager } from './shared';

const PAGE_SIZE = 25;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function describeResult(r: RelinkResult): string {
  const parts = [
    `Linked ${plural(r.linked, 'log', 'logs')} for ${plural(r.employees.length, 'employee', 'employees')}.`,
  ];
  if (r.skippedLocked > 0) {
    parts.push(`Not linked: ${plural(r.skippedLocked, 'log', 'logs')} on a locked period.`);
  }
  if (r.skippedNotEmployed > 0) {
    parts.push(
      `Not linked: ${plural(r.skippedNotEmployed, 'log', 'logs')} dated outside the employee's employment.`,
    );
  }
  return parts.join(' ');
}

/** Imported logs whose employee number matched no one, with the re-link action. */
export function UnmatchedLogsPage() {
  const canManage = usePermission('attendance:manage');
  const [page, setPage] = useState(1);
  const list = useUnmatchedLogs(page, PAGE_SIZE);
  const relink = useRelinkLogs();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const groups = list.data?.data ?? [];

  async function run(employeeNoRaw?: string) {
    setNotice(null);
    setError(null);
    try {
      const result = await relink.mutateAsync(employeeNoRaw ? { employeeNoRaw } : {});
      setNotice(describeResult(result));
    } catch (e) {
      setError(describeError(e));
    }
  }

  return (
    <>
      <PageHeader
        title="Unmatched logs"
        description="Imported logs whose employee number matched no employee. Add the employee, then re-link."
        actions={
          canManage && groups.some((g) => g.employee) ? (
            <Button disabled={relink.isPending} onClick={() => void run()}>
              <Link2 aria-hidden="true" /> Re-link all matching
            </Button>
          ) : null
        }
      />
      {notice ? (
        <p role="status" className="mb-3 text-sm">
          {notice}
        </p>
      ) : null}
      {error ? (
        <div className="mb-3">
          <FormAlert>{error}</FormAlert>
        </div>
      ) : null}
      {list.isPending ? (
        <InlineLoader label="Loading unmatched logs" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : groups.length === 0 ? (
        <EmptyState title="No unmatched logs" description="Every imported log has an employee." />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Employee number</TableHead>
                <TableHead scope="col" className="text-right">
                  Logs
                </TableHead>
                <TableHead scope="col">First log</TableHead>
                <TableHead scope="col">Last log</TableHead>
                <TableHead scope="col">Matches now</TableHead>
                {canManage ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((g) => (
                <TableRow key={g.employeeNoRaw}>
                  <TableCell className="mono font-medium">{g.employeeNoRaw}</TableCell>
                  <TableCell className="mono text-right">{g.logCount}</TableCell>
                  <TableCell className="mono whitespace-nowrap">
                    {formatDate(g.firstAt.slice(0, 10))} {time24(g.firstAt)}
                  </TableCell>
                  <TableCell className="mono whitespace-nowrap">
                    {formatDate(g.lastAt.slice(0, 10))} {time24(g.lastAt)}
                  </TableCell>
                  <TableCell>
                    {g.employee ? (
                      `${g.employee.name} (${g.employee.employeeNo})`
                    ) : (
                      <span className="text-text-muted">No employee has this number</span>
                    )}
                  </TableCell>
                  {canManage ? (
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!g.employee || relink.isPending}
                        aria-label={`Re-link ${g.employeeNoRaw}`}
                        onClick={() => void run(g.employeeNoRaw)}
                      >
                        Re-link
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {list.data ? (
        <div className="mt-3">
          <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />
        </div>
      ) : null}
    </>
  );
}
