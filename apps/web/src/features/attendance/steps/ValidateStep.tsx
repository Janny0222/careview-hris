import { useEffect } from 'react';
import { FormAlert } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useJobProgress } from '@/hooks/useJobProgress';
import { useRefreshDtrBatch, type DtrBatch } from '../api';

/** Follows the validate job; when it completes the batch is re-read and the wizard moves on. */
export function ValidateStep({ batch }: { batch: DtrBatch }) {
  const job = useJobProgress(batch.validateJobId);
  const refresh = useRefreshDtrBatch(batch.id);

  useEffect(() => {
    if (job.status === 'COMPLETED') void refresh();
    // `refresh` is a new closure every render; the status change is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.status]);

  if (job.status === 'FAILED') {
    return (
      <section aria-labelledby="validate-heading" className="grid max-w-xl gap-3">
        <h2 id="validate-heading" className="text-lg font-semibold">
          Validation failed
        </h2>
        <FormAlert>{job.message ?? 'The file could not be validated.'}</FormAlert>
        <div>
          <Button type="button" variant="outline" onClick={() => void refresh()}>
            Back to mapping
          </Button>
        </div>
      </section>
    );
  }

  const label =
    job.status === 'RUNNING'
      ? `Checking rows… ${Math.round(job.progress)}%`
      : job.status === 'COMPLETED'
        ? 'Validation finished.'
        : 'Waiting to start…';

  return (
    <section aria-labelledby="validate-heading" className="grid max-w-xl gap-3">
      <h2 id="validate-heading" className="text-lg font-semibold">
        Validating {batch.originalName}
      </h2>
      <div aria-live="polite" className="grid gap-2">
        <p>{job.message ?? label}</p>
        <Progress value={job.progress} aria-label="Validation progress" className="h-2" />
      </div>
      {job.error ? (
        <div className="grid justify-items-start gap-2">
          <FormAlert>Cannot read the validation progress.</FormAlert>
          <Button type="button" variant="outline" onClick={job.retry}>
            Retry
          </Button>
        </div>
      ) : null}
    </section>
  );
}
