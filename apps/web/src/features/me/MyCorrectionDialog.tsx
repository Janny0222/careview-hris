import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormAlert } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { AttendanceRecord } from '@/features/attendance/api';
import {
  describeCorrectionError,
  errorField,
  PROOF_EXTENSIONS,
  PROOF_MAX_BYTES,
  useCreateCorrection,
} from '@/features/attendance/corrections-api';
import { Field } from '@/features/attendance-setup/shared';
import { formatDate, todayManila } from '@/lib/format';
import { toApiError } from '@/services/http';

const MAX_LOGS = 10;
const MIN_REASON = 10;

interface Row {
  time: string;
  day: 'same' | 'next';
  type: 'IN' | 'OUT';
}

type Errors = Partial<Record<'date' | 'logs' | 'reason' | 'note' | 'proof' | 'form', string>>;

function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** The day's own first in and last out, as the starting point of the request. */
function initialRows(date: string, record: AttendanceRecord | null): Row[] {
  const from = (value: string | null, type: Row['type']): Row => ({
    time: value ? value.slice(11, 16) : '',
    day: value && value.slice(0, 10) !== date ? 'next' : 'same',
    type,
  });
  return [from(record?.firstIn ?? null, 'IN'), from(record?.lastOut ?? null, 'OUT')];
}

function proofError(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!(PROOF_EXTENSIONS as readonly string[]).includes(ext)) {
    return 'The proof must be a PDF, JPG or PNG file.';
  }
  if (file.size > PROOF_MAX_BYTES) return 'The proof must be 5 MB or smaller.';
  return null;
}

/** Ask HR to fix one of the employee's own days: the times that should exist, why, and optional proof. */
export function MyCorrectionDialog({
  workDate,
  record,
  onClose,
}: {
  workDate: string;
  record: AttendanceRecord | null;
  onClose: () => void;
}) {
  const create = useCreateCorrection();
  const today = todayManila();
  const [date, setDate] = useState(workDate);
  const [rows, setRows] = useState<Row[]>(() => initialRows(workDate, record));
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [errors, setErrors] = useState<Errors>({});

  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((current) => current.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  function validate(): Errors {
    const found: Errors = {};
    if (!date) found.date = 'Pick the day to correct.';
    else if (date > today) found.date = 'Pick today or an earlier day.';
    if (rows.some((r) => !r.time)) found.logs = 'Enter a time for every log.';
    else {
      const keys = rows.map((r) => `${r.day}|${r.time}|${r.type}`);
      if (new Set(keys).size !== keys.length) {
        found.logs = 'The same time and type is listed more than once.';
      }
    }
    if (reason.trim().length < MIN_REASON) {
      found.reason = `Give a reason of at least ${MIN_REASON} characters.`;
    }
    const fileProblem = proof ? proofError(proof) : null;
    if (fileProblem) found.proof = fileProblem;
    return found;
  }

  async function submit() {
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    try {
      await create.mutateAsync({
        workDate: date,
        logs: rows.map((r) => ({
          at: `${r.day === 'same' ? date : nextDate(date)}T${r.time}:00`,
          type: r.type,
        })),
        reason: reason.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
        proof,
      });
      toast.success('Request sent to HR');
      onClose();
    } catch (e) {
      const err = toApiError(e);
      const field = errorField(e);
      if (err.code === 'FILE_REJECTED' || err.status === 413) {
        setErrors({
          proof: err.status === 413 ? 'The proof must be 5 MB or smaller.' : err.message,
        });
      } else if (err.status === 400 && field === 'workDate') {
        setErrors({ date: err.message });
      } else if (
        err.status === 400 &&
        (field === 'logs' || field === 'reason' || field === 'note')
      ) {
        setErrors({ [field]: err.message });
      } else {
        setErrors({ form: describeCorrectionError(e) });
      }
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Request correction</DialogTitle>
            <DialogDescription>
              List the in and out times that should be on {formatDate(workDate)}. HR reviews the
              request; nothing changes until it is approved.
            </DialogDescription>
          </DialogHeader>
          {errors.form ? <FormAlert>{errors.form}</FormAlert> : null}

          <Field label="Date" htmlFor="corr-date" error={errors.date}>
            <Input
              id="corr-date"
              type="date"
              className="h-11"
              max={today}
              value={date}
              aria-invalid={errors.date ? true : undefined}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Times that should be recorded</legend>
            {rows.map((row, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2">
                <Input
                  type="time"
                  className="h-11"
                  aria-label={`Log ${i + 1} time`}
                  value={row.time}
                  onChange={(e) => setRow(i, { time: e.target.value })}
                />
                <NativeSelect
                  className="h-11"
                  aria-label={`Log ${i + 1} day`}
                  value={row.day}
                  onChange={(e) => setRow(i, { day: e.target.value as Row['day'] })}
                >
                  <option value="same">Same day</option>
                  <option value="next">Next day</option>
                </NativeSelect>
                <NativeSelect
                  className="h-11"
                  aria-label={`Log ${i + 1} type`}
                  value={row.type}
                  onChange={(e) => setRow(i, { type: e.target.value as Row['type'] })}
                >
                  <option value="IN">In</option>
                  <option value="OUT">Out</option>
                </NativeSelect>
                <Button
                  type="button"
                  variant="ghost"
                  className="size-11"
                  aria-label={`Remove log ${i + 1}`}
                  disabled={rows.length === 1}
                  onClick={() => setRows((current) => current.filter((_, n) => n !== i))}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            ))}
            {errors.logs ? (
              <p role="alert" className="text-[13px] text-destructive">
                {errors.logs}
              </p>
            ) : null}
            <div>
              <Button
                type="button"
                variant="outline"
                className="h-11 px-4"
                disabled={rows.length >= MAX_LOGS}
                onClick={() =>
                  setRows((current) => [...current, { time: '', day: 'same', type: 'IN' }])
                }
              >
                <Plus aria-hidden="true" /> Add a log
              </Button>
            </div>
          </fieldset>

          <Field label="Reason" htmlFor="corr-reason" error={errors.reason}>
            <Textarea
              id="corr-reason"
              rows={3}
              maxLength={500}
              aria-invalid={errors.reason ? true : undefined}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Field label="Note to HR (optional)" htmlFor="corr-note" error={errors.note}>
            <Textarea
              id="corr-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Field
            label="Proof (optional)"
            htmlFor="corr-proof"
            error={errors.proof}
            hint="PDF, JPG or PNG, up to 5 MB. It is scanned before HR can open it."
          >
            <Input
              id="corr-proof"
              type="file"
              className="h-11 pt-2"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              aria-invalid={errors.proof ? true : undefined}
              onChange={(e) => setProof(e.target.files?.[0] ?? null)}
            />
          </Field>

          <DialogFooter>
            <Button type="button" variant="outline" className="h-11 px-4" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 px-4" disabled={create.isPending}>
              Send request
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
