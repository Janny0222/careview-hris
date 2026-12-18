import { PAYROLL_FREQUENCIES, MAX_PERIOD_DAYS, type PayrollFrequency } from '@careview/shared';
import { createPeriodSchema, updatePeriodSchema } from '@careview/validation';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { PeriodApprovalDialog } from '@/features/attendance/PeriodApprovalDialog';
import { usePermission } from '@/features/auth/api';
import { formatDate } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useCreatePeriod, usePeriods, useUpdatePeriod, type Period } from './api';
import { describeError, Field, fieldErrorsFrom, requiredMessage, StatusBadge } from './shared';

const FREQUENCY_LABELS: Record<PayrollFrequency, string> = {
  SEMI_MONTHLY: 'Semi-monthly',
  MONTHLY: 'Monthly',
  WEEKLY: 'Weekly',
  BI_WEEKLY: 'Bi-weekly',
};

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

function PeriodForm({ period, onClose }: { period: Period | null; onClose: () => void }) {
  const create = useCreatePeriod();
  const update = useUpdatePeriod();
  const mutation = period ? update : create;
  const [code, setCode] = useState(period?.code ?? '');
  const [frequency, setFrequency] = useState<PayrollFrequency>(period?.frequency ?? 'SEMI_MONTHLY');
  const [startDate, setStartDate] = useState(period?.startDate ?? '');
  const [endDate, setEndDate] = useState(period?.endDate ?? '');
  const [payDate, setPayDate] = useState(period?.payDate ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  async function submit() {
    setServerError(null);
    setNotice(null);
    const checks: Record<string, string> = {};
    if (code.trim() === '') checks.code = requiredMessage('a code');
    if (!startDate) checks.startDate = requiredMessage('a start date');
    if (!endDate) checks.endDate = requiredMessage('an end date');
    if (startDate && endDate) {
      if (endDate < startDate) checks.endDate = 'The period must not end before it starts';
      else if (dayNumber(endDate) - dayNumber(startDate) + 1 > MAX_PERIOD_DAYS) {
        checks.endDate = `A period cannot be longer than ${MAX_PERIOD_DAYS} days`;
      }
    }
    let body: Record<string, unknown>;
    if (period) {
      body = {
        ...(code.trim() !== period.code ? { code: code.trim() } : {}),
        ...(frequency !== period.frequency ? { frequency } : {}),
        ...(startDate !== period.startDate ? { startDate } : {}),
        ...(endDate !== period.endDate ? { endDate } : {}),
        ...(payDate !== (period.payDate ?? '') ? { payDate: payDate || null } : {}),
      };
      if (Object.keys(body).length === 0 && Object.keys(checks).length === 0) {
        setNotice('No changes to save.');
        return;
      }
      body.version = period.version;
    } else {
      body = { code, frequency, startDate, endDate, ...(payDate ? { payDate } : {}) };
    }
    const parsed = period ? updatePeriodSchema.safeParse(body) : createPeriodSchema.safeParse(body);
    const found = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged = { ...found, ...checks };
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    setErrors({});
    try {
      if (period) {
        await update.mutateAsync({ id: period.id, ...(body as { version: number }) });
      } else {
        await create.mutateAsync(body as Parameters<typeof create.mutateAsync>[0]);
      }
      toast.success(period ? 'Period saved' : 'Period created');
      onClose();
    } catch (e) {
      const err = toApiError(e);
      if (err.code === 'CONFLICT') setErrors({ code: err.message });
      else setServerError(describeError(e));
    }
  }

  const conflict = toApiError(mutation.error).code === 'VERSION_CONFLICT';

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
        <DialogTitle>{period ? `Edit ${period.code}` : 'New period'}</DialogTitle>
        <DialogDescription>
          Periods cannot overlap and run at most {MAX_PERIOD_DAYS} days. Dates are Manila calendar
          dates.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      {notice ? (
        <p role="status" className="text-[13px] text-text-muted">
          {notice}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Code" htmlFor="period-code" error={errors.code}>
          <Input
            id="period-code"
            autoComplete="off"
            maxLength={40}
            aria-invalid={errors.code ? true : undefined}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <Field label="Frequency" htmlFor="period-frequency" error={errors.frequency}>
          <NativeSelect
            id="period-frequency"
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as PayrollFrequency)}
          >
            {PAYROLL_FREQUENCIES.map((f) => (
              <option key={f} value={f}>
                {FREQUENCY_LABELS[f]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Start date" htmlFor="period-start" error={errors.startDate}>
          <Input
            id="period-start"
            type="date"
            aria-invalid={errors.startDate ? true : undefined}
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
          />
        </Field>
        <Field label="End date" htmlFor="period-end" error={errors.endDate}>
          <Input
            id="period-end"
            type="date"
            aria-invalid={errors.endDate ? true : undefined}
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
          />
        </Field>
        <Field label="Pay date" htmlFor="period-pay" error={errors.payDate} hint="Optional.">
          <Input
            id="period-pay"
            type="date"
            aria-invalid={errors.payDate ? true : undefined}
            value={payDate}
            onChange={(e) => setPayDate(e.target.value)}
          />
        </Field>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {conflict ? 'Close and reload' : 'Cancel'}
        </Button>
        <Button type="submit" disabled={mutation.isPending || conflict}>
          {period ? 'Save changes' : 'Create period'}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function PeriodsPage() {
  const canManage = usePermission('payroll_period:manage');
  const canApprove = usePermission('attendance:period:approve');
  const list = usePeriods();
  const [editing, setEditing] = useState<{ period: Period | null } | null>(null);
  const [approval, setApproval] = useState<{ period: Period; mode: 'approve' | 'reopen' } | null>(
    null,
  );
  const periods = [...(list.data ?? [])].sort((a, b) => b.startDate.localeCompare(a.startDate));

  return (
    <>
      <PageHeader
        title="Payroll periods"
        description="The cutoffs attendance is approved and locked by."
        actions={
          canManage ? (
            <Button onClick={() => setEditing({ period: null })}>
              <Plus aria-hidden="true" /> New period
            </Button>
          ) : null
        }
      />
      {list.isPending ? (
        <InlineLoader label="Loading periods" />
      ) : list.isError ? (
        <FormAlert>{toApiError(list.error).message}</FormAlert>
      ) : periods.length === 0 ? (
        <EmptyState
          title="No payroll periods yet"
          description={
            canManage ? 'Create the first period to start approving attendance.' : undefined
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Code</TableHead>
                <TableHead scope="col">Frequency</TableHead>
                <TableHead scope="col">Dates</TableHead>
                <TableHead scope="col">Pay date</TableHead>
                <TableHead scope="col">Attendance</TableHead>
                {canManage || canApprove ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {periods.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="mono font-medium">{p.code}</TableCell>
                  <TableCell>{FREQUENCY_LABELS[p.frequency]}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDate(p.startDate)} to {formatDate(p.endDate)}
                  </TableCell>
                  <TableCell>
                    {p.payDate ? (
                      formatDate(p.payDate)
                    ) : (
                      <span className="text-text-faint">None</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {p.attendanceStatus === 'APPROVED' ? (
                      <StatusBadge tone="success">Approved</StatusBadge>
                    ) : (
                      <StatusBadge tone="warning">Open</StatusBadge>
                    )}
                  </TableCell>
                  {canManage || canApprove ? (
                    <TableCell className="text-right whitespace-nowrap">
                      {canApprove ? (
                        p.attendanceStatus === 'APPROVED' ? (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Reopen ${p.code}`}
                            onClick={() => setApproval({ period: p, mode: 'reopen' })}
                          >
                            Reopen
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Approve ${p.code}`}
                            onClick={() => setApproval({ period: p, mode: 'approve' })}
                          >
                            Approve
                          </Button>
                        )
                      ) : null}
                      {canManage ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${p.code}`}
                          disabled={p.attendanceStatus === 'APPROVED'}
                          title={
                            p.attendanceStatus === 'APPROVED'
                              ? 'Attendance is approved. Reopen it before editing.'
                              : undefined
                          }
                          onClick={() => setEditing({ period: p })}
                        >
                          <Pencil aria-hidden="true" />
                        </Button>
                      ) : null}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {approval ? (
        <PeriodApprovalDialog
          period={approval.period}
          mode={approval.mode}
          onClose={() => setApproval(null)}
        />
      ) : null}

      <Dialog open={!!editing} onOpenChange={(open) => (open ? undefined : setEditing(null))}>
        <DialogContent className="sm:max-w-lg">
          {editing ? (
            <PeriodForm
              key={`${editing.period?.id ?? 'new'}@${editing.period?.version ?? 0}`}
              period={editing.period}
              onClose={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
