import { DTR_SUPERSEDED_VOID_PREFIX } from '@careview/shared';
import { createLogVoidSchema } from '@careview/validation';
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
import { toApiError } from '@/services/http';
import { useVoidLog, type AttendanceLog } from './api';
import { time24 } from './labels';
import { REASON_MESSAGE, serverFieldMessage } from './shared';

const RESERVED_MESSAGE = `A void reason may not start with "${DTR_SUPERSEDED_VOID_PREFIX.trim()}". That wording is reserved for imports.`;

/** Void one raw log (it stays stored, the day is recomputed without it). */
export function VoidLogDialog({ log, onClose }: { log: AttendanceLog; onClose: () => void }) {
  const voidLog = useVoidLog();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const trimmed = reason.trim();
    const parsed = createLogVoidSchema.safeParse({ logId: log.id, reason: trimmed });
    if (!parsed.success) {
      setReasonError(
        trimmed.toLowerCase().startsWith(DTR_SUPERSEDED_VOID_PREFIX)
          ? RESERVED_MESSAGE
          : REASON_MESSAGE,
      );
      return;
    }
    setReasonError(null);
    try {
      await voidLog.mutateAsync(parsed.data);
      toast.success('Log voided');
      onClose();
    } catch (e) {
      const err = toApiError(e);
      const field = serverFieldMessage(err.details, 'reason');
      if (field) setReasonError(field);
      else setError(describeError(e));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Void log</DialogTitle>
            <DialogDescription>
              The {log.type ?? 'untyped'} log at {time24(log.at)} stays stored but no longer counts.
              The day is processed again.
            </DialogDescription>
          </DialogHeader>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <Field label="Reason" htmlFor="void-reason" error={reasonError ?? undefined}>
            <Textarea
              id="void-reason"
              rows={3}
              maxLength={500}
              aria-invalid={reasonError ? true : undefined}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={voidLog.isPending}>
              Void log
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
