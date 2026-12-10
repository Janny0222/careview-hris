import type { ImportBatchStatus } from '@careview/shared';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';
import { useBatch, type ImportBatch } from './api';
import { ConfirmStep } from './steps/ConfirmStep';
import { MapStep } from './steps/MapStep';
import { ResultsStep } from './steps/ResultsStep';
import { ReviewStep } from './steps/ReviewStep';
import { UploadStep } from './steps/UploadStep';
import { ValidateStep } from './steps/ValidateStep';

const STEPS = ['Upload', 'Map columns', 'Validate', 'Review', 'Confirm', 'Results'] as const;
type Step = 1 | 2 | 3 | 4 | 5 | 6;

/** Where a batch belongs, from its status alone (so a refresh or a shared link lands correctly). */
function stepOf(status: ImportBatchStatus): Step {
  switch (status) {
    case 'UPLOADED':
    case 'PARSED':
    case 'MAPPED':
      return 2;
    case 'VALIDATING':
      return 3;
    case 'VALIDATED':
      return 4;
    default:
      return 6;
  }
}

function Stepper({ current }: { current: Step }) {
  return (
    <ol aria-label="Import progress" className="mb-6 flex flex-wrap gap-x-2 gap-y-2 text-sm">
      {STEPS.map((label, i) => {
        const n = i + 1;
        const state = n < current ? 'done' : n === current ? 'current' : 'todo';
        return (
          <li
            key={label}
            aria-current={state === 'current' ? 'step' : undefined}
            className="flex items-center gap-2"
          >
            <span
              className={cn(
                'grid size-6 place-items-center rounded-full border text-xs font-medium',
                state === 'current' && 'border-primary bg-primary text-primary-foreground',
                state === 'done' && 'border-primary text-primary',
                state === 'todo' && 'text-text-muted',
              )}
            >
              {state === 'done' ? <Check aria-hidden="true" className="size-3.5" /> : n}
            </span>
            <span className={cn(state === 'todo' ? 'text-text-muted' : 'font-medium')}>
              {label}
              {state === 'done' ? <span className="sr-only"> (done)</span> : null}
            </span>
            {n < STEPS.length ? (
              <span aria-hidden="true" className="mx-1 h-px w-6 bg-border" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** `/employees/import` (upload) and `/employees/import/:batchId` (resume at the batch's step). */
export function ImportWizardPage() {
  const { batchId } = useParams();
  const navigate = useNavigate();
  const batch = useBatch(batchId);

  return (
    <>
      <PageHeader
        title="Import employees"
        description="Bring employees in from a spreadsheet: upload, map the columns, check the result, then confirm."
      />
      {!batchId ? (
        <>
          <Stepper current={1} />
          <UploadStep
            onUploaded={(id) => void navigate(`/employees/import/${encodeURIComponent(id)}`)}
          />
        </>
      ) : batch.isPending ? (
        <InlineLoader label="Loading import" />
      ) : batch.isError ? (
        <div className="grid max-w-xl gap-3">
          <FormAlert>{toApiError(batch.error).message}</FormAlert>
          <div>
            <Button asChild variant="outline">
              <Link to="/employees/import">Start a new import</Link>
            </Button>
          </div>
        </div>
      ) : (
        // Keyed by batch so a different batch never inherits the previous one's step.
        <Wizard key={batch.data.id} batch={batch.data} />
      )}
    </>
  );
}

function Wizard({ batch }: { batch: ImportBatch }) {
  // The batch decides the step; these two views are the only places the user moves without the
  // server changing state (Review to Confirm and back, and back to Review after a failed commit).
  const [view, setView] = useState<'review' | 'confirm' | null>(null);
  const stats = batch.stats;

  if (batch.status === 'CANCELLED') {
    return (
      <EmptyState
        title="This import was cancelled"
        description={
          <Link className="text-primary underline" to="/employees/import">
            Start a new import
          </Link>
        }
      />
    );
  }

  // A view only applies while the batch is where it makes sense: Confirm while VALIDATED (so the
  // step moves on when the confirm lands), Review after the commit ended.
  const base = stepOf(batch.status);
  const step: Step =
    view === 'confirm' && base === 4 ? 5 : view === 'review' && base === 6 ? 4 : base;

  return (
    <>
      <Stepper current={step} />
      {step === 2 ? (
        <MapStep batch={batch} />
      ) : step === 3 ? (
        <ValidateStep batch={batch} />
      ) : step === 4 && stats ? (
        <ReviewStep
          batch={batch}
          stats={stats}
          canContinue={batch.status === 'VALIDATED'}
          onContinue={() => setView('confirm')}
        />
      ) : step === 5 && stats ? (
        <ConfirmStep batch={batch} stats={stats} onBack={() => setView(null)} />
      ) : (
        <ResultsStep batch={batch} onBackToReview={() => setView('review')} />
      )}
    </>
  );
}
