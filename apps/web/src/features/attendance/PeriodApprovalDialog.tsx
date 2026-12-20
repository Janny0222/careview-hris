import { DISCREPANCY_KINDS, UNMATCHED_LOG_KIND, type DiscrepancyCounts } from '@careview/shared';
import { approveAttendanceSchema, reopenAttendanceSchema } from '@careview/validation';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { FormAlert } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import type { Period } from '@/features/attendance-setup/api';
import { describeError, Field } from '@/features/attendance-setup/shared';
import { useJobProgress } from '@/hooks/useJobProgress';
import { formatDate } from '@/lib/format';
import {
  useApprovePeriod,
  useRefreshAttendance,
  useReopenPeriod,
  type ApprovalResult,
} from './api';
import { KIND_LABELS } from './labels';
import { REASON_MESSAGE } from './shared';

/** The approval job each period is following, per query client, so reopening the dialog resumes it. */
const jobKey = (periodId: string) => ['attendance', 'approval-job', periodId] as const;

function BlockedCounts({ counts }: { counts: DiscrepancyCounts }) {
  const kinds: (keyof DiscrepancyCounts)[] = [...DISCREPANCY_KINDS, UNMATCHED_LOG_KIND];
  const open = kinds.filter((k) => counts[k] > 0);
  return (
    <ul className="grid gap-1 text-sm">
      {open.map((k) => (
        <li key={k}>
          {KIND_LABELS[k]}: {counts[k]}
        </li>
      ))}
    </ul>
  );
}

/** What the finished approve job says. */
function Outcome({
  result,
  period,
  onClose,
}: {
  result: ApprovalResult | null;
  period: Period;
  onClose: () => void;
}) {
  const close = (
    <DialogFooter>
      <Button type="button" onClick={onClose}>
        Close
      </Button>
    </DialogFooter>
  );
  if (!result) {
    return (
      <>
        <FormAlert>
          The approval finished without a result. Reload the period to check it.
        </FormAlert>
        {close}
      </>
    );
  }
  if (result.approved) {
    return (
      <>
        <h3 className="font-semibold">Attendance approved</h3>
        <p>
          {result.recordsApproved} {result.recordsApproved === 1 ? 'record is' : 'records are'} now
          locked.
        </p>
        {close}
      </>
    );
  }
  switch (result.code) {
    case 'OPEN_DISCREPANCIES':
      return (
        <>
          <h3 className="font-semibold">Approval blocked by open discrepancies</h3>
          <p className="text-text-muted">Resolve these first. {period.code} stays open.</p>
          <BlockedCounts counts={result.counts} />
          {result.counts[UNMATCHED_LOG_KIND] > 0 ? (
            <p className="text-[13px] text-text-muted">
              Unmatched logs can be re-linked on the{' '}
              <Link className="text-primary underline" to="/attendance/unmatched">
                unmatched logs page
              </Link>
              , or accepted when you approve (with a reason).
            </p>
          ) : null}
          {close}
        </>
      );
    case 'PROCESSING_ERRORS':
      return (
        <>
          <h3 className="font-semibold">Approval blocked: days without an attendance policy</h3>
          <p className="text-text-muted">
            These days have no attendance policy in force, so they have no record. Activate a policy
            that covers them, then approve again.
          </p>
          <ul className="grid gap-1 text-sm">
            {result.errors.map((e, i) => (
              <li key={`${e.employeeId}-${i}`}>
                <span className="mono text-[13px]">{e.code}</span>: {e.message}
              </li>
            ))}
          </ul>
          <Link className="text-primary underline" to="/hr/attendance-policies">
            Attendance policies
          </Link>
          {close}
        </>
      );
    case 'VERSION_CONFLICT':
      return (
        <>
          <FormAlert>
            The period was changed by someone else while it was being approved. Close this and try
            again.
          </FormAlert>
          {close}
        </>
      );
    case 'ALREADY_APPROVED':
      return (
        <>
          <FormAlert>This period is already approved.</FormAlert>
          {close}
        </>
      );
    default:
      return (
        <>
          <FormAlert>The period no longer exists.</FormAlert>
          {close}
        </>
      );
  }
}

/** Follows one approve job until it settles. */
function ApprovalProgress({
  jobId,
  period,
  alreadyRunning,
  onRetry,
  onClose,
}: {
  jobId: string;
  period: Period;
  alreadyRunning: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const job = useJobProgress(jobId);
  const queryClient = useQueryClient();
  const refresh = useRefreshAttendance();

  useEffect(() => {
    if (job.status === 'COMPLETED' || job.status === 'FAILED') {
      queryClient.removeQueries({ queryKey: jobKey(period.id), exact: true });
      void refresh();
    }
    // `refresh` is a new closure every render; the status change is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.status]);

  if (job.status === 'COMPLETED') {
    return (
      <Outcome result={job.result as ApprovalResult | null} period={period} onClose={onClose} />
    );
  }
  if (job.status === 'FAILED') {
    return (
      <>
        <h3 className="font-semibold">Approval did not finish</h3>
        <FormAlert>{job.message ?? 'The approval failed. Please try again.'}</FormAlert>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button type="button" onClick={onRetry}>
            Try again
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <div aria-live="polite" className="grid gap-2">
      <p>
        {alreadyRunning
          ? 'Approval in progress: an approval for this period was already started, and this follows it.'
          : 'Approval in progress.'}{' '}
        <span className="text-text-muted">
          {job.message ?? (job.status === 'RUNNING' ? `${Math.round(job.progress)}%` : 'Queued…')}
        </span>
      </p>
      <Progress value={job.progress} aria-label="Approval progress" className="h-2" />
      {job.error ? (
        <div className="grid justify-items-start gap-2">
          <FormAlert>Cannot read the approval progress.</FormAlert>
          <Button type="button" variant="outline" onClick={job.retry}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ApproveBody({ period, onClose }: { period: Period; onClose: () => void }) {
  const queryClient = useQueryClient();
  const approve = useApprovePeriod();
  const tracked = queryClient.getQueryData<string>(jobKey(period.id));
  const [jobId, setJobId] = useState<string | null>(tracked ?? null);
  const [alreadyRunning, setAlreadyRunning] = useState(tracked !== undefined);
  const [acceptUnmatched, setAcceptUnmatched] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const body = {
      version: period.version,
      ...(acceptUnmatched ? { acceptUnmatched: true, reason: reason.trim() } : {}),
    };
    const parsed = approveAttendanceSchema.safeParse(body);
    if (!parsed.success) {
      setReasonError(REASON_MESSAGE);
      return;
    }
    setReasonError(null);
    try {
      const { jobId: id } = await approve.mutateAsync({ periodId: period.id, ...parsed.data });
      // The API answers with the queued job's id when an approval is already waiting.
      setAlreadyRunning(queryClient.getQueryData<string>(jobKey(period.id)) === id);
      queryClient.setQueryData(jobKey(period.id), id);
      setJobId(id);
    } catch (e) {
      setError(describeError(e));
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Approve attendance for {period.code}</DialogTitle>
        <DialogDescription>
          {formatDate(period.startDate)} to {formatDate(period.endDate)}. Approving checks the whole
          period, then locks its dates: nothing can be added, voided or resolved until it is
          reopened.
        </DialogDescription>
      </DialogHeader>
      {jobId ? (
        <ApprovalProgress
          jobId={jobId}
          period={period}
          alreadyRunning={alreadyRunning}
          onClose={onClose}
          onRetry={() => {
            setJobId(null);
            setAlreadyRunning(false);
          }}
        />
      ) : (
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {error ? <FormAlert>{error}</FormAlert> : null}
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={acceptUnmatched}
              onChange={(e) => setAcceptUnmatched(e.target.checked)}
            />
            <span>
              Accept unmatched logs in this period
              <span className="block text-[13px] text-text-muted">
                Logs whose employee number matched no one normally block approval.
              </span>
            </span>
          </label>
          {acceptUnmatched ? (
            <Field
              label="Reason for accepting unmatched logs"
              htmlFor="approve-reason"
              error={reasonError ?? undefined}
            >
              <Textarea
                id="approve-reason"
                rows={3}
                maxLength={500}
                value={reason}
                aria-invalid={reasonError ? true : undefined}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={approve.isPending}>
              Approve attendance
            </Button>
          </DialogFooter>
        </form>
      )}
    </>
  );
}

function ReopenBody({ period, onClose }: { period: Period; onClose: () => void }) {
  const reopen = useReopenPeriod();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const parsed = reopenAttendanceSchema.safeParse({ reason });
    if (!parsed.success) {
      setReasonError(REASON_MESSAGE);
      return;
    }
    setReasonError(null);
    try {
      await reopen.mutateAsync({ periodId: period.id, ...parsed.data });
      toast.success('Attendance reopened');
      onClose();
    } catch (e) {
      setError(describeError(e));
    }
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>Reopen attendance for {period.code}</DialogTitle>
        <DialogDescription>
          Reopening unlocks {formatDate(period.startDate)} to {formatDate(period.endDate)}. Its
          records become unapproved and are processed again. The reason is kept in the audit log.
        </DialogDescription>
      </DialogHeader>
      {error ? <FormAlert>{error}</FormAlert> : null}
      <Field label="Reason" htmlFor="reopen-reason" error={reasonError ?? undefined}>
        <Textarea
          id="reopen-reason"
          rows={3}
          maxLength={500}
          value={reason}
          aria-invalid={reasonError ? true : undefined}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={reopen.isPending}>
          Reopen attendance
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Approve or reopen a period's attendance. One dialog for the periods page and the discrepancies
 * page. Approval is a job: the dialog follows it and shows whichever outcome it ends with.
 */
export function PeriodApprovalDialog({
  period,
  mode,
  onClose,
}: {
  period: Period;
  mode: 'approve' | 'reopen';
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        {mode === 'approve' ? (
          <ApproveBody period={period} onClose={onClose} />
        ) : (
          <ReopenBody period={period} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}
