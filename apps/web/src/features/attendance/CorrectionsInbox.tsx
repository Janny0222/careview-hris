import { CORRECTION_STATUSES, type CorrectionStatus } from '@careview/shared';
import { Paperclip } from 'lucide-react';
import { useState } from 'react';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDate, formatDateTime } from '@/lib/format';
import { toApiError } from '@/services/http';
import { CorrectionReviewDialog } from './CorrectionReviewDialog';
import { CorrectionStatusBadge, requestedTimes } from './CorrectionBits';
import { CORRECTION_STATUS_LABELS, useCorrectionInbox } from './corrections-api';
import { time24 } from './labels';
import { Pager } from './shared';

const PAGE_SIZE = 25;

/** The HR review inbox of attendance correction requests (pending first by default). */
export function CorrectionsInbox() {
  const [status, setStatus] = useState<CorrectionStatus | ''>('PENDING');
  const [paging, setPaging] = useState({ key: 'PENDING', page: 1 });
  const [openId, setOpenId] = useState<string | null>(null);
  // A filter change starts again at page 1.
  const page = paging.key === status ? paging.page : 1;
  const inbox = useCorrectionInbox({ status: status || undefined, page, pageSize: PAGE_SIZE });

  return (
    <>
      <PageHeader
        title="Correction requests"
        description="Employees ask for missing or wrong logs here. Approving adds the logs and recomputes the day."
      />
      <div className="mb-4 grid max-w-xs gap-1.5">
        <label htmlFor="correction-status" className="text-sm font-medium">
          Status
        </label>
        <NativeSelect
          id="correction-status"
          value={status}
          onChange={(e) => setStatus(e.target.value as CorrectionStatus | '')}
        >
          <option value="">Any status</option>
          {CORRECTION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {CORRECTION_STATUS_LABELS[s]}
            </option>
          ))}
        </NativeSelect>
      </div>

      {inbox.isPending ? (
        <InlineLoader label="Loading requests" />
      ) : inbox.isError ? (
        <FormAlert>{toApiError(inbox.error).message}</FormAlert>
      ) : inbox.data.data.length === 0 ? (
        <EmptyState
          title="No correction requests"
          description={
            status === 'PENDING' ? 'Nothing is waiting for review.' : 'Nothing matches this filter.'
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="h-9 bg-surface-2">
                <TableHead scope="col">Employee</TableHead>
                <TableHead scope="col">Work date</TableHead>
                <TableHead scope="col">Requested</TableHead>
                <TableHead scope="col">Filed</TableHead>
                <TableHead scope="col">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inbox.data.data.map((r) => (
                <TableRow key={r.id} className="h-9">
                  <TableCell className="py-0 whitespace-nowrap">
                    <button
                      type="button"
                      className="text-left font-medium text-primary underline-offset-4 hover:underline"
                      aria-label={`Review ${r.employeeName} ${formatDate(r.workDate)}`}
                      onClick={() => setOpenId(r.id)}
                    >
                      <span className="mono mr-2 font-normal text-text-muted">{r.employeeNo}</span>
                      {r.employeeName}
                    </button>
                  </TableCell>
                  <TableCell className="py-0 whitespace-nowrap">{formatDate(r.workDate)}</TableCell>
                  <TableCell className="mono py-0 whitespace-nowrap">
                    {requestedTimes(r.requested.logs, time24)}
                    {r.proof ? (
                      <Paperclip
                        aria-label="Has proof"
                        className="ml-2 inline size-3.5 text-text-muted"
                      />
                    ) : null}
                  </TableCell>
                  <TableCell className="py-0 whitespace-nowrap">
                    {formatDateTime(r.createdAt)}
                  </TableCell>
                  <TableCell className="py-0">
                    <CorrectionStatusBadge status={r.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {inbox.data ? (
        <div className="mt-3">
          <Pager
            page={page}
            pageSize={PAGE_SIZE}
            total={inbox.data.meta.total}
            onPage={(p) => setPaging({ key: status, page: p })}
          />
        </div>
      ) : null}

      {openId ? <CorrectionReviewDialog id={openId} onClose={() => setOpenId(null)} /> : null}
    </>
  );
}
