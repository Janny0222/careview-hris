import type { DtrImportStats } from '@careview/shared';
import { useState } from 'react';
import { FormAlert } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { describeError, Field } from '@/features/attendance-setup/shared';
import { toApiError } from '@/services/http';
import { useConfirmDtr, type DtrBatch, type DuplicateFile } from '../api';

/** The final check: acknowledge the warnings, and give the reason when the file was imported before. */
export function ConfirmStep({
  batch,
  stats,
  duplicateFile,
  carriedReason,
  onBack,
}: {
  batch: DtrBatch;
  stats: DtrImportStats;
  duplicateFile: DuplicateFile | null;
  /** The override reason typed on the upload step, if any. */
  carriedReason: string;
  onBack: () => void;
}) {
  const confirm = useConfirmDtr(batch.id);
  const [acknowledged, setAcknowledged] = useState(false);
  const [reason, setReason] = useState(carriedReason);
  // The server decides at confirm time: a DUPLICATE_FILE answer reveals the field too.
  const [duplicateShown, setDuplicateShown] = useState(
    duplicateFile !== null || carriedReason !== '',
  );
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const warnings = stats.warning;
  const ready = acknowledged && !confirm.isPending;

  async function submit() {
    if (!ready) return;
    setError(null);
    if (duplicateShown && reason.trim() === '') {
      setReasonError('Enter a reason for importing this file again.');
      return;
    }
    setReasonError(null);
    try {
      await confirm.mutateAsync({
        reviewedWarnings: true,
        ...(duplicateShown && reason.trim() !== '' ? { overrideReason: reason.trim() } : {}),
        version: batch.version,
      });
    } catch (e) {
      const err = toApiError(e);
      if (err.code === 'DUPLICATE_FILE') {
        setDuplicateShown(true);
        setReasonError(err.message);
      } else {
        // VERSION_CONFLICT, INVALID_STATE and the rest: shown, never swallowed.
        setError(describeError(e));
      }
    }
  }

  return (
    <section aria-labelledby="confirm-heading" className="grid max-w-2xl gap-5">
      <div>
        <h2 id="confirm-heading" className="text-lg font-semibold">
          Confirm import
        </h2>
        <p className="text-text-muted">
          {stats.valid + stats.warning} of {stats.total} rows will be imported. Rows with errors or
          duplicates are skipped. Imported days are processed straight away.
        </p>
      </div>

      {duplicateShown ? (
        <div className="grid gap-3">
          <div
            role="note"
            className="rounded-xl border border-warning/50 bg-warning-soft px-4 py-3 text-sm"
          >
            This file was already imported for an overlapping range. Logs that are already stored
            are skipped.
          </div>
          <Field
            label="Override reason"
            htmlFor="confirm-override"
            error={reasonError ?? undefined}
            hint="Why is this file being imported again? It is kept in the audit log."
          >
            <Textarea
              id="confirm-override"
              rows={3}
              maxLength={500}
              value={reason}
              aria-invalid={reasonError ? true : undefined}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </div>
      ) : null}

      <label className="flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-primary"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
        <span>
          {warnings === 0
            ? 'I reviewed the preview (no warnings)'
            : `I reviewed ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`}
        </span>
      </label>

      {error ? <FormAlert>{error}</FormAlert> : null}

      <div className="flex gap-3">
        <Button type="button" variant="outline" disabled={confirm.isPending} onClick={onBack}>
          Back
        </Button>
        <Button type="button" disabled={!ready} onClick={() => void submit()}>
          {confirm.isPending ? 'Starting…' : 'Confirm import'}
        </Button>
      </div>
    </section>
  );
}
