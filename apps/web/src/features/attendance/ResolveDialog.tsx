import { RESOLUTION_KINDS, type ResolutionKind } from '@careview/shared';
import { createResolutionSchema } from '@careview/validation';
import { useState } from 'react';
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
import { Textarea } from '@/components/ui/textarea';
import { describeError, Field } from '@/features/attendance-setup/shared';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useResolveDay } from './api';
import { RESOLUTION_LABELS } from './labels';
import { REASON_MESSAGE } from './shared';

/** Settle one day: a resolution kind from the API enum plus a reason of at least 10 characters. */
export function ResolveDialog({
  employeeId,
  employeeLabel,
  workDate,
  existing,
  onClose,
}: {
  employeeId: string;
  employeeLabel: string;
  workDate: string;
  /** The day's current resolution, when it has one (resolving again replaces it). */
  existing: { id: string; kind: ResolutionKind } | null;
  onClose: () => void;
}) {
  const resolve = useResolveDay();
  const [kind, setKind] = useState<ResolutionKind>('ACCEPT_AS_IS');
  const [reason, setReason] = useState('');
  const [replace, setReplace] = useState(existing !== null);
  const [showReplace, setShowReplace] = useState(existing !== null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const parsed = createResolutionSchema.safeParse({
      employeeId,
      workDate,
      kind,
      reason: reason.trim(),
      ...(replace ? { replace: true } : {}),
    });
    if (!parsed.success) {
      setReasonError(REASON_MESSAGE);
      return;
    }
    setReasonError(null);
    try {
      await resolve.mutateAsync(parsed.data);
      toast.success('Day resolved');
      onClose();
    } catch (e) {
      // Every code (PERIOD_LOCKED, RESOLUTION_EXISTS, NOT_FOUND, ...) stays in the dialog.
      if (toApiError(e).code === 'RESOLUTION_EXISTS') setShowReplace(true);
      setError(describeError(e));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Resolve day</DialogTitle>
            <DialogDescription>
              {employeeLabel}, {formatDate(workDate)}
            </DialogDescription>
          </DialogHeader>
          {error ? <FormAlert>{error}</FormAlert> : null}
          {existing ? (
            <p className="text-[13px] text-text-muted">
              This day is already resolved as {RESOLUTION_LABELS[existing.kind].label}. Saving
              replaces that resolution.
            </p>
          ) : null}
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Resolution</legend>
            {RESOLUTION_KINDS.map((k) => (
              <label key={k} className="flex items-start gap-2.5 text-sm">
                <input
                  type="radio"
                  name="resolution-kind"
                  className="mt-0.5 size-4 accent-primary"
                  checked={kind === k}
                  onChange={() => setKind(k)}
                />
                <span>
                  {RESOLUTION_LABELS[k].label}
                  <span className="block text-[13px] text-text-muted">
                    {RESOLUTION_LABELS[k].help}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <Field label="Reason" htmlFor="resolve-reason" error={reasonError ?? undefined}>
            <Textarea
              id="resolve-reason"
              rows={3}
              maxLength={500}
              value={reason}
              aria-invalid={reasonError ? true : undefined}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          {showReplace ? (
            <label className="flex items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={replace}
                onChange={(e) => setReplace(e.target.checked)}
              />
              Replace the existing resolution
            </label>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={resolve.isPending}>
              Resolve day
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
