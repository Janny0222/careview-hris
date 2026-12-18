import { createScheduleOverrideSchema } from '@careview/validation';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/auth/api';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useCreateOverride, useDeleteOverride, useOverrides, type ScheduleOverride } from './api';
import { DayEditor, dayFields, workdayDraft, type DayDraft } from './DayEditor';
import {
  ConfirmDialog,
  describeError,
  EmployeePicker,
  Field,
  fieldErrorsFrom,
  requiredMessage,
  StatusBadge,
} from './shared';

function OverrideForm({ employeeId, onClose }: { employeeId: string; onClose: () => void }) {
  const create = useCreateOverride();
  const [workDate, setWorkDate] = useState('');
  const [day, setDay] = useState<DayDraft>(workdayDraft());
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  async function submit() {
    setServerError(null);
    const checks: Record<string, string> = {};
    if (!workDate) checks.workDate = requiredMessage('a work date');
    if (reason.trim() === '') checks.reason = requiredMessage('a reason');
    const body = { employeeId, workDate, ...dayFields(day, false), reason };
    const parsed = createScheduleOverrideSchema.safeParse(body);
    const found = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged = { ...found, ...checks };
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    setErrors({});
    try {
      await create.mutateAsync(body as Parameters<typeof create.mutateAsync>[0]);
      toast.success('Override added');
      onClose();
    } catch (e) {
      setServerError(describeError(e));
    }
  }

  // Day-shape problems (missing times) have no field of their own; show them together.
  const dayProblems = Object.entries(errors)
    .filter(([key]) => !['workDate', 'reason'].includes(key))
    .map(([, message]) => message);

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>New override</DialogTitle>
        <DialogDescription>
          Replaces the employee's scheduled day for this date only. The reason is kept in the audit
          log.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      <Field label="Work date" htmlFor="override-date" error={errors.workDate}>
        <Input
          id="override-date"
          type="date"
          aria-invalid={errors.workDate ? true : undefined}
          value={workDate}
          onChange={(e) => setWorkDate(e.target.value)}
        />
      </Field>
      <DayEditor name="" draft={day} onChange={setDay} />
      {dayProblems.length > 0 ? <FormAlert>{[...new Set(dayProblems)].join(' ')}</FormAlert> : null}
      <Field label="Reason" htmlFor="override-reason" error={errors.reason}>
        <Textarea
          id="override-reason"
          rows={2}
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
        <Button type="submit" disabled={create.isPending}>
          Add override
        </Button>
      </DialogFooter>
    </form>
  );
}

function describeDay(o: ScheduleOverride): string {
  if (o.isRestDay) return 'Rest day';
  return `${o.startTime} to ${o.endTime}${o.crossesMidnight ? ' (next day)' : ''}, ${o.expectedMinutes} min expected`;
}

export function OverridesTab() {
  const canManage = usePermission('schedule:manage');
  const [employeeId, setEmployeeId] = useState('');
  const list = useOverrides(employeeId || null);
  const remove = useDeleteOverride();
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<ScheduleOverride | null>(null);
  const overrides = [...(list.data ?? [])].sort((a, b) => a.workDate.localeCompare(b.workDate));

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="Employee" htmlFor="override-employee" className="w-full max-w-sm">
          <EmployeePicker id="override-employee" value={employeeId} onChange={setEmployeeId} />
        </Field>
        {canManage ? (
          <Button className="ml-auto" disabled={!employeeId} onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" /> New override
          </Button>
        ) : null}
      </div>

      {!employeeId ? (
        <EmptyState title="Choose an employee to see their overrides." />
      ) : list.isPending ? (
        <InlineLoader label="Loading overrides" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : overrides.length === 0 ? (
        <EmptyState title="No overrides for this employee" />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Date</TableHead>
                <TableHead scope="col">Day</TableHead>
                <TableHead scope="col">Reason</TableHead>
                {canManage ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {overrides.map((o) => (
                <TableRow key={o.id}>
                  <TableCell>{formatDate(o.workDate)}</TableCell>
                  <TableCell>
                    {o.isRestDay ? (
                      <StatusBadge tone="neutral">Rest day</StatusBadge>
                    ) : (
                      describeDay(o)
                    )}
                  </TableCell>
                  <TableCell>{o.reason}</TableCell>
                  {canManage ? (
                    <TableCell className="w-16 text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove override of ${formatDate(o.workDate)}`}
                        onClick={() => setRemoving(o)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-xl">
          {creating ? (
            <OverrideForm employeeId={employeeId} onClose={() => setCreating(false)} />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title="Remove override"
        confirmLabel="Remove override"
        destructive
        description={
          removing
            ? `The employee goes back to their scheduled day on ${formatDate(removing.workDate)}.`
            : ''
        }
        onConfirm={async () => {
          if (!removing) return;
          await remove.mutateAsync(removing.id);
          toast.success('Override removed');
        }}
      />
    </>
  );
}
