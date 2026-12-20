import { manualLogsSchema } from '@careview/validation';
import { Plus, Trash2 } from 'lucide-react';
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
import {
  describeError,
  EmployeePicker,
  Field,
  fieldErrorsFrom,
} from '@/features/attendance-setup/shared';
import { toApiError } from '@/services/http';
import { useManualEntry } from './api';
import { REASON_MESSAGE, serverFieldMessage } from './shared';

interface Row {
  time: string;
  type: 'IN' | 'OUT';
  nextDay: boolean;
}

const MAX_ROWS = 10;
const DAY_MS = 86_400_000;

/** The next calendar date (a pure date, so UTC arithmetic is exact). */
const nextDate = (iso: string) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

/**
 * Enter IN/OUT logs by hand for one work date. Times are Manila wall time, 24-hour; an OUT after
 * midnight is ticked "Next day". The server recomputes the day and answers 409 LOG_EXISTS for a
 * time that is already stored and 409 PERIOD_LOCKED on an approved period.
 */
export function ManualEntryDialog({
  employee,
  workDate: initialDate,
  onClose,
}: {
  /** A fixed employee (from a record); null shows the picker. */
  employee: { id: string; label: string } | null;
  workDate: string | null;
  onClose: () => void;
}) {
  const entry = useManualEntry();
  const [employeeId, setEmployeeId] = useState(employee?.id ?? '');
  const [workDate, setWorkDate] = useState(initialDate ?? '');
  const [rows, setRows] = useState<Row[]>([{ time: '', type: 'IN', nextDay: false }]);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const setRow = (i: number, patch: Partial<Row>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function submit() {
    setFormError(null);
    const checks: Record<string, string> = {};
    if (!employeeId) checks.employeeId = 'Select an employee.';
    if (!workDate) checks.workDate = 'Enter the work date.';
    rows.forEach((r, i) => {
      if (!r.time) checks[`row-${i}`] = 'Enter a time.';
    });
    const parsed = manualLogsSchema.safeParse({
      employeeId,
      workDate,
      logs: rows.map((r) => ({
        at: `${r.nextDay && workDate ? nextDate(workDate) : workDate}T${r.time}:00`,
        type: r.type,
      })),
      reason: reason.trim(),
    });
    const found = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged: Record<string, string> = { ...checks };
    if (found.reason) merged.reason = REASON_MESSAGE;
    if (found.employeeId && !merged.employeeId) merged.employeeId = 'Select an employee.';
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    if (!parsed.success) {
      setErrors({});
      setFormError(parsed.error.issues[0]?.message ?? 'Check the entry and try again.');
      return;
    }
    setErrors({});
    try {
      await entry.mutateAsync(parsed.data);
      toast.success('Manual entry saved');
      onClose();
    } catch (e) {
      const err = toApiError(e);
      if (err.code === 'PERIOD_LOCKED') setErrors({ workDate: err.message });
      else if (err.code === 'LOG_EXISTS') setErrors({ logs: err.message });
      else if (serverFieldMessage(err.details, 'reason')) {
        setErrors({ reason: serverFieldMessage(err.details, 'reason')! });
      } else setFormError(describeError(e));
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
            <DialogTitle>Manual entry</DialogTitle>
            <DialogDescription>
              Add IN and OUT times for one work date (Manila time, 24-hour). The day is processed
              again straight away.
            </DialogDescription>
          </DialogHeader>
          {formError ? <FormAlert>{formError}</FormAlert> : null}
          {employee ? (
            <p className="text-sm">
              <span className="text-text-muted">Employee: </span>
              {employee.label}
            </p>
          ) : (
            <Field label="Employee" htmlFor="manual-employee" error={errors.employeeId}>
              <EmployeePicker
                id="manual-employee"
                value={employeeId}
                onChange={setEmployeeId}
                error={errors.employeeId}
              />
            </Field>
          )}
          <Field label="Work date" htmlFor="manual-date" error={errors.workDate}>
            <Input
              id="manual-date"
              type="date"
              aria-invalid={errors.workDate ? true : undefined}
              value={workDate}
              onChange={(e) => setWorkDate(e.target.value)}
            />
          </Field>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Logs</legend>
            {rows.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label={`Time ${i + 1}`}
                  type="time"
                  className="w-32"
                  aria-invalid={errors[`row-${i}`] ? true : undefined}
                  value={r.time}
                  onChange={(e) => setRow(i, { time: e.target.value })}
                />
                <NativeSelect
                  aria-label={`Type ${i + 1}`}
                  className="w-24"
                  value={r.type}
                  onChange={(e) => setRow(i, { type: e.target.value as 'IN' | 'OUT' })}
                >
                  <option value="IN">IN</option>
                  <option value="OUT">OUT</option>
                </NativeSelect>
                <label className="flex items-center gap-1.5 text-[13px]">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    aria-label={`Next day ${i + 1}`}
                    checked={r.nextDay}
                    onChange={(e) => setRow(i, { nextDay: e.target.checked })}
                  />
                  Next day
                </label>
                {rows.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove log ${i + 1}`}
                    onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                ) : null}
                {errors[`row-${i}`] ? (
                  <p role="alert" className="w-full text-[13px] text-destructive">
                    {errors[`row-${i}`]}
                  </p>
                ) : null}
              </div>
            ))}
            {errors.logs ? (
              <p role="alert" className="text-[13px] text-destructive">
                {errors.logs}
              </p>
            ) : null}
            {rows.length < MAX_ROWS ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRows([...rows, { time: '', type: 'OUT', nextDay: false }])}
                >
                  <Plus aria-hidden="true" /> Add log
                </Button>
              </div>
            ) : null}
          </fieldset>
          <Field label="Reason" htmlFor="manual-reason" error={errors.reason}>
            <Textarea
              id="manual-reason"
              rows={3}
              maxLength={500}
              aria-invalid={errors.reason ? true : undefined}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={entry.isPending}>
              Save entry
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
