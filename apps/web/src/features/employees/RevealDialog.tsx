import { revealSchema, type RevealableField } from '@careview/validation';
import { useEffect, useRef, useState } from 'react';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toApiError } from '@/services/http';
import { useRevealField } from './api';

/** How long a revealed value stays on screen before it is cleared on its own. */
const VISIBLE_MS = 30_000;

export const REVEAL_REASON_ERROR =
  'Give a reason of at least 10 characters. It is kept in the audit log.';

function RevealBody({
  employeeId,
  field,
  label,
  onClose,
}: {
  employeeId: string;
  field: RevealableField;
  label: string;
  onClose: () => void;
}) {
  const reveal = useRevealField(employeeId);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  // The full value lives only in this component's state: never in a query or mutation cache.
  const [value, setValue] = useState<string | null>(null);
  // A safe message only (from the API error), never the value.
  const [serverError, setServerError] = useState<string | null>(null);
  const trimmedLength = reason.trim().length;

  // The latest onClose, so a parent re-render does not restart the auto-close timer.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (value === null) return;
    const t = setTimeout(() => onCloseRef.current(), VISIBLE_MS);
    return () => clearTimeout(t);
  }, [value]);

  async function submit() {
    const parsed = revealSchema.safeParse({ field, reason });
    if (!parsed.success) {
      setReasonError(REVEAL_REASON_ERROR);
      return;
    }
    setReasonError(null);
    setServerError(null);
    try {
      setValue(await reveal.mutateAsync(parsed.data));
    } catch (error) {
      setServerError(toApiError(error).message);
    } finally {
      // Drop the response from the mutation cache; the value is held in state only.
      reveal.reset();
    }
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (value === null) void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>Reveal {label}</DialogTitle>
        <DialogDescription>
          {value === null
            ? 'Showing the full value is recorded in the audit log with your reason.'
            : 'The value is cleared when you close this window.'}
        </DialogDescription>
      </DialogHeader>
      {value !== null ? (
        <p
          aria-label={`${label} (full value)`}
          className="mono rounded-md border bg-surface-2 px-3 py-2 text-base select-all"
        >
          {value}
        </p>
      ) : (
        <>
          {serverError ? <FormAlert>{serverError}</FormAlert> : null}
          <div className="grid gap-1.5">
            <Label htmlFor="reveal-reason">Reason (at least 10 characters)</Label>
            <Textarea
              id="reveal-reason"
              rows={3}
              maxLength={500}
              value={reason}
              aria-invalid={reasonError ? true : undefined}
              onChange={(e) => setReason(e.target.value)}
            />
            {reasonError ? (
              <p role="alert" className="text-[13px] text-destructive">
                {reasonError}
              </p>
            ) : null}
          </div>
        </>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
        {value === null ? (
          <Button type="submit" disabled={trimmedLength < 10 || reveal.isPending}>
            Reveal
          </Button>
        ) : null}
      </DialogFooter>
    </form>
  );
}

/** Asks for a reason, then shows one full government ID or account number until closed. */
export function RevealDialog({
  employeeId,
  field,
  label,
  onClose,
}: {
  employeeId: string;
  field: RevealableField | null;
  label: string;
  onClose: () => void;
}) {
  return (
    <Dialog open={!!field} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        {field ? (
          <RevealBody
            key={field}
            employeeId={employeeId}
            field={field}
            label={label}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
