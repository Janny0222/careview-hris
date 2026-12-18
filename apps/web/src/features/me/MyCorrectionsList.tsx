import { useState } from 'react';
import { FormAlert, InlineLoader } from '@/components/app/common';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  CorrectionStatusBadge,
  ProofLine,
  requestedTimes,
} from '@/features/attendance/CorrectionBits';
import {
  describeCorrectionError,
  ownProofPath,
  useCancelCorrection,
  type CorrectionRequest,
} from '@/features/attendance/corrections-api';
import { time12 } from '@/features/attendance/labels';
import { formatDate, formatDateTime } from '@/lib/format';

function CancelDialog({ request, onClose }: { request: CorrectionRequest; onClose: () => void }) {
  const cancel = useCancelCorrection();
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel this request?</AlertDialogTitle>
          <AlertDialogDescription>
            Your request for {formatDate(request.workDate)} will be withdrawn. You can file a new
            one afterwards.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <FormAlert>{error}</FormAlert> : null}
        <AlertDialogFooter>
          <AlertDialogCancel type="button" className="h-11">
            Keep request
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="h-11 px-4"
            disabled={cancel.isPending}
            onClick={async () => {
              setError(null);
              try {
                await cancel.mutateAsync(request.id);
                onClose();
              } catch (e) {
                setError(describeCorrectionError(e));
              }
            }}
          >
            Cancel request
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The employee's own correction requests with status, the reviewer's note and a cancel while pending. */
export function MyCorrectionsList({
  requests,
  loading,
  error,
}: {
  requests: CorrectionRequest[] | undefined;
  loading: boolean;
  error: string | null;
}) {
  const [cancelling, setCancelling] = useState<CorrectionRequest | null>(null);
  return (
    <section aria-labelledby="my-corrections" className="rounded-xl border bg-card p-4">
      <h2 id="my-corrections" className="mb-3 text-[15px] font-semibold">
        My correction requests
      </h2>
      {loading ? (
        <InlineLoader label="Loading your requests" />
      ) : error ? (
        <FormAlert>{error}</FormAlert>
      ) : !requests || requests.length === 0 ? (
        <p className="text-sm text-text-muted">
          You have not asked for any corrections. Pick a day above to request one.
        </p>
      ) : (
        <ul className="divide-y">
          {requests.map((r) => (
            <li
              key={r.id}
              aria-label={`Correction for ${formatDate(r.workDate)}`}
              className="grid gap-1.5 py-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{formatDate(r.workDate)}</span>
                <CorrectionStatusBadge status={r.status} />
              </div>
              <p className="text-sm">{requestedTimes(r.requested.logs, time12)}</p>
              <p className="text-sm text-text-muted">{r.reason}</p>
              {r.reviewNote ? (
                <p className="text-sm">
                  <span className="font-medium">Note from HR: </span>
                  {r.reviewNote}
                </p>
              ) : null}
              {r.reviewedAt ? (
                <p className="text-[13px] text-text-muted">
                  Decided {formatDateTime(r.reviewedAt)}
                </p>
              ) : null}
              {r.proof ? <ProofLine proof={r.proof} path={ownProofPath(r.id)} /> : null}
              {r.status === 'PENDING' ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 px-4"
                    aria-label={`Cancel request for ${formatDate(r.workDate)}`}
                    onClick={() => setCancelling(r)}
                  >
                    Cancel request
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {cancelling ? (
        <CancelDialog request={cancelling} onClose={() => setCancelling(null)} />
      ) : null}
    </section>
  );
}
