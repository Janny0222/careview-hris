import { useEffect } from 'react';
import { Link } from 'react-router';
import { FormAlert } from '@/components/app/common';
import { DownloadLink } from '@/components/app/DownloadLink';
import { Count } from '@/components/import/StatTile';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useJobProgress } from '@/hooks/useJobProgress';
import { dtrErrorReportPath, useRefreshDtrBatch, type DtrBatch } from '../api';

/** Follows the commit job, then shows what the import did: rows and logs, counted separately. */
export function ResultsStep({
  batch,
  onBackToReview,
}: {
  batch: DtrBatch;
  onBackToReview: () => void;
}) {
  const job = useJobProgress(batch.commitJobId);
  const refresh = useRefreshDtrBatch(batch.id);
  const stats = batch.stats;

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
          Logs saved before the failure stay saved
          {stats?.logsInserted !== undefined ? ` (${stats.logsInserted} so far)` : ''}. Check the
          attendance records before uploading the file again.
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
          attendance records.
        </FormAlert>
        <div>
          <Button type="button" variant="outline" onClick={job.retry}>
            Retry
          </Button>
        </div>
      </section>
    );
  }

  if (batch.status !== 'COMPLETED' || !stats) {
    return (
      <section aria-labelledby="results-heading" className="grid max-w-xl gap-3">
        <h2 id="results-heading" className="text-lg font-semibold">
          Importing {batch.originalName}
        </h2>
        <div aria-live="polite" className="grid gap-2">
          <p>
            {job.message ??
              (job.status === 'RUNNING'
                ? `Saving logs… ${Math.round(job.progress)}%`
                : 'Waiting to start…')}
          </p>
          <Progress value={job.progress} aria-label="Import progress" className="h-2" />
        </div>
      </section>
    );
  }

  const logs = (n: number | undefined) => n ?? 0;
  return (
    <section aria-labelledby="results-heading" className="grid gap-5">
      <h2 id="results-heading" className="text-lg font-semibold">
        Import complete
      </h2>

      <div className="grid gap-2">
        <h3 id="rows-heading" className="font-semibold">
          Rows in the file
        </h3>
        <div
          role="group"
          aria-labelledby="rows-heading"
          className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7"
        >
          <Count value={stats.total} label="rows in file" />
          <Count value={stats.valid} label="valid rows" />
          <Count value={stats.warning} label="warning rows" />
          <Count value={stats.invalid} label="invalid rows" />
          <Count value={stats.duplicate} label="duplicate rows" />
          <Count value={stats.unknownEmployee} label="unknown employee rows" />
          <Count value={stats.alreadyImported} label="already imported rows" />
        </div>
      </div>

      <div className="grid gap-2">
        <h3 id="logs-heading" className="font-semibold">
          Logs written
        </h3>
        <div
          role="group"
          aria-labelledby="logs-heading"
          className="grid grid-cols-2 gap-3 sm:grid-cols-5"
        >
          <Count value={logs(stats.logsInserted)} label="logs inserted" />
          <Count value={logs(stats.logsAlreadyStored)} label="logs already stored" />
          <Count value={logs(stats.logsLinked)} label="logs linked to employees" />
          <Count value={logs(stats.logsSuperseded)} label="logs superseded" />
          <Count value={logs(stats.logsRestored)} label="logs restored" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        {batch.hasErrorReport ? (
          <DownloadLink
            path={dtrErrorReportPath(batch.id)}
            fileName="careview-dtr-import-errors.xlsx"
          >
            Download error report
          </DownloadLink>
        ) : null}
        <Button asChild>
          <Link to={`/attendance/records?from=${batch.rangeStart}&to=${batch.rangeEnd}`}>
            View attendance records
          </Link>
        </Button>
      </div>
    </section>
  );
}
