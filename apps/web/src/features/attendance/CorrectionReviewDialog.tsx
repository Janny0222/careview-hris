import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { FormAlert, InlineLoader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/features/attendance-setup/shared';
import { useMe } from '@/features/auth/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { toApiError } from '@/services/http';
import { CorrectionStatusBadge, ProofLine } from './CorrectionBits';
import {
  describeCorrectionError,
  errorField,
  reviewProofPath,
  useApproveCorrection,
  useCorrectionDetail,
  useRejectCorrection,
} from './corrections-api';
import { FlagChips, hoursMinutes, time24 } from './labels';

const NOTE_REQUIRED = 'Tell the employee why you are rejecting it.';

function Panel({ title, children }: { title: string; children: ReactNode }) {
  const id = `review-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="grid content-start gap-1.5 rounded-lg border p-3">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Review one correction request: the day as filed against the requested logs, then decide. */
export function CorrectionReviewDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: me } = useMe();
  const detail = useCorrectionDetail(id);
  const approve = useApproveCorrection();
  const reject = useRejectCorrection();
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const request = detail.data?.request;
  const live = detail.data?.record ?? null;
  // The API refuses it too (409 SAME_AUTHOR); say so up front where the data allows.
  const own = !!request && !!me && request.requestedBy === me.id;
  const busy = approve.isPending || reject.isPending;

  function fail(e: unknown) {
    const field = errorField(e);
    if (field === 'note') setNoteError(toApiError(e).message);
    else setError(describeCorrectionError(e));
  }

  async function decide(kind: 'approve' | 'reject') {
    if (!request) return;
    setError(null);
    setNoteError(null);
    const trimmed = note.trim();
    try {
      if (kind === 'approve') {
        await approve.mutateAsync({
          id: request.id,
          version: request.version,
          ...(trimmed ? { note: trimmed } : {}),
        });
        toast.success('Correction approved');
      } else {
        if (!trimmed) {
          setNoteError(NOTE_REQUIRED);
          return;
        }
        await reject.mutateAsync({ id: request.id, version: request.version, note: trimmed });
        toast.success('Correction rejected');
      }
      onClose();
    } catch (e) {
      fail(e);
    }
  }

  const snapshot = request?.currentSnapshot;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review correction request</DialogTitle>
          <DialogDescription>
            {request
              ? `${request.employeeNo} ${request.employeeName}, ${formatDate(request.workDate)}`
              : 'Loading the request'}
          </DialogDescription>
        </DialogHeader>

        {detail.isPending ? (
          <InlineLoader label="Loading request" />
        ) : detail.isError || !request || !snapshot ? (
          <FormAlert>{toApiError(detail.error).message}</FormAlert>
        ) : (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <CorrectionStatusBadge status={request.status} />
              <span className="text-text-muted">Filed {formatDateTime(request.createdAt)}</span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <section
                aria-label="Record when filed"
                className="grid content-start gap-1.5 rounded-lg border p-3"
              >
                <h3 className="text-sm font-semibold">Record when filed</h3>
                {snapshot.record ? (
                  <>
                    <p className="mono text-sm">
                      {time24(snapshot.record.firstIn) || '--:--'} to{' '}
                      {time24(snapshot.record.lastOut) || '--:--'}, worked{' '}
                      {hoursMinutes(snapshot.record.workedMin)}
                    </p>
                    <FlagChips flags={snapshot.record.flags} />
                  </>
                ) : (
                  <p className="text-sm text-text-muted">The day had no record.</p>
                )}
                {snapshot.logs.length > 0 ? (
                  <ul className="grid gap-0.5 text-sm">
                    {snapshot.logs.map((l) => (
                      <li key={l.id} className="flex gap-2">
                        <span className="mono">{time24(l.at)}</span>
                        <span>{l.type ?? 'Untyped'}</span>
                        <span className="text-text-muted">{l.source.toLowerCase()}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {live && request.status === 'PENDING' ? (
                  <p className="mt-1 text-[13px] text-text-muted">
                    Now: {time24(live.firstIn) || '--:--'} to {time24(live.lastOut) || '--:--'}
                    {live.computedAt !== snapshot.record?.computedAt ? ' (recomputed since)' : ''}
                  </p>
                ) : null}
              </section>

              <section
                aria-label="Requested logs"
                className="grid content-start gap-1.5 rounded-lg border p-3"
              >
                <h3 className="text-sm font-semibold">Requested logs</h3>
                <ul className="grid gap-0.5 text-sm">
                  {request.requested.logs.map((l) => (
                    <li key={`${l.at}-${l.type}`} className="flex gap-2">
                      <span className="mono">{time24(l.at)}</span>
                      <span>{l.type === 'IN' ? 'In' : 'Out'}</span>
                      {l.at.slice(0, 10) !== request.workDate ? (
                        <span className="text-text-muted">{formatDate(l.at.slice(0, 10))}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
                <p className="text-[13px] text-text-muted">
                  Times already stored as logs are skipped on approval; nothing is voided.
                </p>
              </section>
            </div>

            <Panel title="Reason">
              <p className="text-sm">{request.reason}</p>
              {request.requested.note ? (
                <p className="text-sm text-text-muted">{request.requested.note}</p>
              ) : null}
            </Panel>

            <Panel title="Proof">
              <ProofLine proof={request.proof} path={reviewProofPath(request.id)} />
            </Panel>

            {request.status !== 'PENDING' ? (
              <Panel title="Decision">
                <p className="text-sm">
                  {request.status === 'CANCELLED'
                    ? 'The employee cancelled this request.'
                    : `${request.status === 'APPROVED' ? 'Approved' : 'Rejected'}${
                        request.reviewedAt ? ` ${formatDateTime(request.reviewedAt)}` : ''
                      }`}
                </p>
                {request.reviewNote ? <p className="text-sm">{request.reviewNote}</p> : null}
              </Panel>
            ) : (
              <form
                noValidate
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                }}
              >
                {error ? <FormAlert>{error}</FormAlert> : null}
                {own ? (
                  <FormAlert>
                    You cannot decide your own request. Another reviewer has to approve or reject
                    it.
                  </FormAlert>
                ) : null}
                <Field
                  label="Note"
                  htmlFor="review-note"
                  error={noteError ?? undefined}
                  hint="Optional when approving. Required when rejecting; the employee sees it."
                >
                  <Textarea
                    id="review-note"
                    rows={2}
                    maxLength={500}
                    aria-invalid={noteError ? true : undefined}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </Field>
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={onClose}>
                    Close
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={own || busy}
                    onClick={() => void decide('reject')}
                  >
                    Reject
                  </Button>
                  <Button
                    type="button"
                    disabled={own || busy}
                    onClick={() => void decide('approve')}
                  >
                    Approve
                  </Button>
                </DialogFooter>
              </form>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
