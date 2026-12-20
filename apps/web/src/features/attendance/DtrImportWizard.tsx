import type { ImportBatchStatus } from '@careview/shared';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Stepper } from '@/components/import/Stepper';
import { Button } from '@/components/ui/button';
import { toApiError } from '@/services/http';
import { useDtrBatch, type DtrBatch, type DuplicateFile } from './api';
import { ConfirmStep } from './steps/ConfirmStep';
import { MapStep } from './steps/MapStep';
import { ResultsStep } from './steps/ResultsStep';
import { ReviewStep } from './steps/ReviewStep';
import { UploadStep } from './steps/UploadStep';
import { ValidateStep } from './steps/ValidateStep';

const STEPS = ['Upload', 'Map columns', 'Validate', 'Review', 'Confirm', 'Results'] as const;
type Step = 1 | 2 | 3 | 4 | 5 | 6;
const BASE = '/attendance/import';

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

/** `/attendance/import` (upload) and `/attendance/import/:batchId` (resume at the batch's step). */
export function DtrImportWizard() {
  const { batchId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const batch = useDtrBatch(batchId);
  // Carried from the upload step when the file was already imported (the confirm step needs it).
  const carried = (location.state as { overrideReason?: string } | null)?.overrideReason;

  return (
    <>
      <PageHeader
        title="Import DTR"
        description="Bring attendance logs in from a biometric export: upload, map the columns, check the result, then confirm."
      />
      {!batchId ? (
        <>
          <Stepper steps={STEPS} current={1} />
          <UploadStep
            onUploaded={(id, overrideReason) =>
              void navigate(`${BASE}/${encodeURIComponent(id)}`, {
                state: overrideReason ? { overrideReason } : null,
              })
            }
          />
        </>
      ) : batch.isPending ? (
        <InlineLoader label="Loading import" />
      ) : batch.isError ? (
        <div className="grid max-w-xl gap-3">
          <FormAlert>{toApiError(batch.error).message}</FormAlert>
          <div>
            <Button asChild variant="outline">
              <Link to={BASE}>Start a new import</Link>
            </Button>
          </div>
        </div>
      ) : (
        // Keyed by batch so a different batch never inherits the previous one's step.
        <Wizard
          key={batch.data.batch.id}
          batch={batch.data.batch}
          duplicateFile={batch.data.duplicateFile}
          carriedReason={carried ?? ''}
        />
      )}
    </>
  );
}

function Wizard({
  batch,
  duplicateFile,
  carriedReason,
}: {
  batch: DtrBatch;
  duplicateFile: DuplicateFile | null;
  carriedReason: string;
}) {
  // The batch decides the step; these two views are the only places the user moves without the
  // server changing state (Review to Confirm and back, and back to Review after a failed commit).
  const [view, setView] = useState<'review' | 'confirm' | null>(null);
  const stats = batch.stats;

  if (batch.status === 'CANCELLED') {
    return (
      <EmptyState
        title="This import was cancelled"
        description={
          <Link className="text-primary underline" to={BASE}>
            Start a new import
          </Link>
        }
      />
    );
  }

  const base = stepOf(batch.status);
  const step: Step =
    view === 'confirm' && base === 4 ? 5 : view === 'review' && base === 6 ? 4 : base;

  return (
    <>
      <Stepper steps={STEPS} current={step} />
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
        <ConfirmStep
          batch={batch}
          stats={stats}
          duplicateFile={duplicateFile}
          carriedReason={carriedReason}
          onBack={() => setView(null)}
        />
      ) : (
        <ResultsStep batch={batch} onBackToReview={() => setView('review')} />
      )}
    </>
  );
}
