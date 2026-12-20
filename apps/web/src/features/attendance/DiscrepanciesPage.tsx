import { DISCREPANCY_KINDS, UNMATCHED_LOG_KIND, type DiscrepancyKind } from '@careview/shared';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePeriods, type Period } from '@/features/attendance-setup/api';
import { StatusBadge } from '@/features/attendance-setup/shared';
import { usePermission } from '@/features/auth/api';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';
import { useDiscrepancies, type Discrepancy } from './api';
import { KIND_LABELS, LockedBadge, RESOLUTION_LABELS } from './labels';
import { PeriodApprovalDialog } from './PeriodApprovalDialog';
import { RecordDrawer } from './RecordDrawer';
import { ResolveDialog } from './ResolveDialog';
import { Pager } from './shared';

const PAGE_SIZE = 25;

/** The period to open on: the latest open one, else the latest. */
function defaultPeriod(periods: Period[]): Period | undefined {
  const byStart = [...periods].sort((a, b) => b.startDate.localeCompare(a.startDate));
  return byStart.find((p) => p.attendanceStatus === 'OPEN') ?? byStart[0];
}

export function DiscrepanciesPage() {
  const canResolve = usePermission('attendance:manage');
  const canApprove = usePermission('attendance:period:approve');
  const [params, setParams] = useSearchParams();
  const periods = usePeriods();
  const [kind, setKind] = useState<DiscrepancyKind | undefined>();
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const [resolving, setResolving] = useState<Discrepancy | null>(null);
  const [opened, setOpened] = useState<{ employeeId: string; workDate: string } | null>(null);
  const [approval, setApproval] = useState<'approve' | 'reopen' | null>(null);

  const all = periods.data ?? [];
  const period = all.find((p) => p.id === params.get('period')) ?? defaultPeriod(all);
  const key = `${period?.id ?? ''}|${kind ?? ''}`;
  const page = paging.key === key ? paging.page : 1;
  const queue = useDiscrepancies(
    period ? { periodId: period.id, ...(kind ? { kind } : {}), page, pageSize: PAGE_SIZE } : null,
  );
  const counts = queue.data?.counts;
  const locked = period?.attendanceStatus === 'APPROVED';

  return (
    <>
      <PageHeader
        title="Discrepancies"
        description="Days that need a decision before a period's attendance can be approved."
        actions={
          period && canApprove ? (
            locked ? (
              <Button variant="outline" onClick={() => setApproval('reopen')}>
                Reopen attendance
              </Button>
            ) : (
              <Button onClick={() => setApproval('approve')}>Approve attendance</Button>
            )
          ) : null
        }
      />

      {periods.isPending ? (
        <InlineLoader label="Loading periods" />
      ) : periods.isError ? (
        <FormAlert>{toApiError(periods.error).message}</FormAlert>
      ) : !period ? (
        <EmptyState
          title="No payroll periods yet"
          description="Create a payroll period to review its attendance."
        />
      ) : (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1.5">
              <label htmlFor="disc-period" className="text-sm font-medium">
                Payroll period
              </label>
              <NativeSelect
                id="disc-period"
                className="w-72"
                value={period.id}
                onChange={(e) => {
                  setParams({ period: e.target.value });
                  setKind(undefined);
                }}
              >
                {[...all]
                  .sort((a, b) => b.startDate.localeCompare(a.startDate))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} ({formatDate(p.startDate)} to {formatDate(p.endDate)})
                    </option>
                  ))}
              </NativeSelect>
            </div>
            {locked ? <LockedBadge /> : <StatusBadge tone="warning">Open</StatusBadge>}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="Discrepancies by kind">
            {DISCREPANCY_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(kind === k ? undefined : k)}
                className={cn(
                  'flex items-baseline justify-between gap-2 rounded-xl border bg-card px-4 py-3 text-left',
                  kind === k && 'border-primary ring-2 ring-primary/30',
                )}
              >
                <span className="text-[13px] text-text-muted">{KIND_LABELS[k]}</span>{' '}
                <span className="text-2xl font-semibold">{counts ? counts[k] : '–'}</span>
              </button>
            ))}
            {canResolve ? (
              <Link
                to="/attendance/unmatched"
                className="flex items-baseline justify-between gap-2 rounded-xl border bg-card px-4 py-3"
              >
                <span className="text-[13px] text-text-muted">{KIND_LABELS.UNMATCHED_LOG}</span>{' '}
                <span className="text-2xl font-semibold">
                  {counts ? counts[UNMATCHED_LOG_KIND] : '–'}
                </span>
              </Link>
            ) : (
              <div className="flex items-baseline justify-between gap-2 rounded-xl border bg-card px-4 py-3">
                <span className="text-[13px] text-text-muted">{KIND_LABELS.UNMATCHED_LOG}</span>{' '}
                <span className="text-2xl font-semibold">
                  {counts ? counts[UNMATCHED_LOG_KIND] : '–'}
                </span>
              </div>
            )}
          </div>

          {queue.isPending ? (
            <InlineLoader label="Loading discrepancies" />
          ) : queue.isError ? (
            <FormAlert>{toApiError(queue.error).message}</FormAlert>
          ) : queue.data.data.length === 0 ? (
            <EmptyState
              title={locked ? 'This period is approved' : 'Nothing to review'}
              description={
                locked
                  ? 'Its attendance is locked. Reopen it to change anything.'
                  : 'No open discrepancies in this view.'
              }
            />
          ) : (
            <div className="overflow-hidden rounded-xl border bg-card">
              <Table>
                <TableHeader>
                  <TableRow className="bg-surface-2">
                    <TableHead scope="col">Employee</TableHead>
                    <TableHead scope="col">Date</TableHead>
                    <TableHead scope="col">Open items</TableHead>
                    <TableHead scope="col">Resolution</TableHead>
                    <TableHead scope="col">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {queue.data.data.map((d) => (
                    <TableRow key={d.recordId}>
                      <TableCell>
                        <span className="mono mr-2 text-text-muted">{d.employeeNo}</span>
                        {d.employeeName}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(d.workDate)}</TableCell>
                      <TableCell>
                        <span className="flex flex-wrap gap-1">
                          {d.kinds.map((k) => (
                            <StatusBadge key={k} tone="warning">
                              {KIND_LABELS[k]}
                            </StatusBadge>
                          ))}
                        </span>
                      </TableCell>
                      <TableCell>
                        {d.resolution ? (
                          RESOLUTION_LABELS[d.resolution.kind].label
                        ) : (
                          <span className="text-text-faint">None</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Open ${d.employeeName} ${formatDate(d.workDate)}`}
                          onClick={() =>
                            setOpened({ employeeId: d.employeeId, workDate: d.workDate })
                          }
                        >
                          Review
                        </Button>
                        {canResolve && !locked ? (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Resolve ${d.employeeName} ${formatDate(d.workDate)}`}
                            onClick={() => setResolving(d)}
                          >
                            Resolve
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {queue.data ? (
            <Pager
              page={page}
              pageSize={PAGE_SIZE}
              total={queue.data.meta.total}
              onPage={(p) => setPaging({ key, page: p })}
            />
          ) : null}
        </div>
      )}

      {resolving ? (
        <ResolveDialog
          employeeId={resolving.employeeId}
          employeeLabel={`${resolving.employeeName} (${resolving.employeeNo})`}
          workDate={resolving.workDate}
          existing={resolving.resolution}
          onClose={() => setResolving(null)}
        />
      ) : null}
      {approval && period ? (
        <PeriodApprovalDialog period={period} mode={approval} onClose={() => setApproval(null)} />
      ) : null}
      {opened ? (
        <RecordDrawer
          employeeId={opened.employeeId}
          workDate={opened.workDate}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </>
  );
}
