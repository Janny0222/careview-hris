import { useEffect } from 'react';
import { Link } from 'react-router';
import { FormAlert } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useJobProgress } from '@/hooks/useJobProgress';
import { errorReportPath, useRefreshBatch, type ImportBatch } from '../api';
import { DownloadLink } from '@/components/app/DownloadLink';

function Count({ value, label }: { value: number; label: string }) {
  return (
    <div
      role="group"
      aria-label={`${value} ${label}`}
      className="rounded-xl border bg-card px-4 py-3"
    >
      <p aria-hidden="true" className="text-2xl font-semibold">
        {value}
      </p>
      <p aria-hidden="true" className="text-[13px] text-text-muted">
        {label}
      </p>
    </div>
  );
}

/** Follows the commit job, then shows what the import did. */
export function ResultsStep({
  batch,
  onBackToReview,
}: {
  batch: ImportBatch;
  onBackToReview: () => void;
}) {
  const job = useJobProgress(batch.commitJobId);
  const refresh = useRefreshBatch(batch.id);
  const committed = batch.stats?.committed;

  useEffect(() => {
    if (job.status === 'COMPLETED' || job.status === 'FAILED') void refresh();
    // `refresh` is a new closure every render; the status change is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.status]);

  if (job.status === 'FAILED' || batch.status === 'FAILED') {
    return (
      <section aria-labelledby="results-heading" className="grid max-w-xl gap-3">
        <h2 id="results-heading" className="text-lg font-semibold">
          The import failed
        </h2>
        <FormAlert>{job.message ?? 'The import could not be completed.'}</FormAlert>
        <p className="text-[13px] text-text-muted">
          Rows saved before the failure stay saved. Check the employee directory before uploading
          the file again.
        </p>
        <div>
          <Button type="button" variant="outline" onClick={onBackToReview}>
            Back to review
          </Button>
        </div>
      </section>
    );
  }

  if (job.error && batch.status !== 'COMPLETED') {
    return (
      <section aria-labelledby="results-heading" className="grid max-w-xl gap-3">
        <h2 id="results-heading" className="text-lg font-semibold">
          Importing {batch.originalName}
        </h2>
        <FormAlert>
          Cannot read the progress of the import. It may still be running; try again, or check the
          employee directory.
        </FormAlert>
        <div>
          <Button type="button" variant="outline" onClick={job.retry}>
            Retry
          </Button>
        </div>
      </section>
    );
  }

  if (batch.status !== 'COMPLETED' || !committed) {
    return (
      <section aria-labelledby="results-heading" className="grid max-w-xl gap-3">
        <h2 id="results-heading" className="text-lg font-semibold">
          Importing {batch.originalName}
        </h2>
        <div aria-live="polite" className="grid gap-2">
          <p>
            {job.message ??
              (job.status === 'RUNNING'
                ? `Saving rows… ${Math.round(job.progress)}%`
                : 'Waiting to start…')}
          </p>
          <Progress value={job.progress} aria-label="Import progress" className="h-2" />
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="results-heading" className="grid gap-5">
      <h2 id="results-heading" className="text-lg font-semibold">
        Import complete
      </h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Count value={committed.created} label="created" />
        <Count value={committed.updated} label="updated" />
        <Count value={committed.unchanged} label="unchanged" />
        <Count value={committed.skipped} label="skipped" />
        <Count value={committed.failed} label="failed" />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {batch.hasErrorReport ? (
          <DownloadLink path={errorReportPath(batch.id)} fileName="careview-import-errors.xlsx">
            Download error report
          </DownloadLink>
        ) : null}
        <Button asChild>
          <Link to="/employees">Go to employees</Link>
        </Button>
      </div>
    </section>
  );
}
