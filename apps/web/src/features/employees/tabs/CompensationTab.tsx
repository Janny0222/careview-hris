import { SALARY_TYPES, type SalaryType } from '@careview/shared';
import { bankAccountSchema, salaryChangeSchema } from '@careview/validation';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePermission } from '@/features/auth/api';
import { formatDate, formatMoney, todayManila } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useChangeSalary, useSalaryHistory, useSetBankAccount, type EmployeeDto } from '../api';
import { RevealDialog } from '../RevealDialog';
import { Detail, Field, FormDialog, fieldErrors, orNone, type FieldErrors } from '../shared';
import { DateAndReason } from './EmploymentTab';

export const SALARY_TYPE_LABELS: Record<SalaryType, string> = {
  MONTHLY: 'Monthly',
  DAILY: 'Daily',
  HOURLY: 'Hourly',
};

const LABELS = {
  salaryType: 'A salary type',
  baseRate: 'A base rate',
  bankName: 'The bank name',
  accountName: 'The account name',
  accountNo: 'The account number',
  validFrom: 'An effective date',
};

function SalaryDialog({ employee, onClose }: { employee: EmployeeDto; onClose: () => void }) {
  const change = useChangeSalary(employee.id);
  const current = employee.currentSalary;
  const [salaryType, setSalaryType] = useState<SalaryType>(current?.salaryType ?? 'MONTHLY');
  // Money stays text from the input to the request body.
  const [baseRate, setBaseRate] = useState(current?.baseRate ?? '');
  const [mwe, setMwe] = useState(current?.isMinimumWageEarner ?? false);
  const [validFrom, setValidFrom] = useState(todayManila());
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const parsed = salaryChangeSchema.safeParse({
      salaryType,
      baseRate,
      isMinimumWageEarner: mwe,
      validFrom,
      reason,
    });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error, LABELS));
    setErrors({});
    try {
      await change.mutateAsync(parsed.data);
      toast.success('Salary updated');
      onClose();
    } catch {
      // Shown by the dialog from change.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Change salary"
      description="The new rate applies from the date you choose. Every change is audited."
      submitLabel="Save salary"
      error={change.error}
      pending={change.isPending}
      onSubmit={submit}
    >
      <Field id="salary-type" label="Pay basis" error={errors.salaryType}>
        {(props) => (
          <NativeSelect
            {...props}
            value={salaryType}
            onChange={(e) => setSalaryType(e.target.value as SalaryType)}
          >
            {SALARY_TYPES.map((t) => (
              <option key={t} value={t}>
                {SALARY_TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      <Field id="salary-rate" label="Base rate (PHP)" error={errors.baseRate}>
        {(props) => (
          <Input
            {...props}
            inputMode="decimal"
            autoComplete="off"
            value={baseRate}
            onChange={(e) => setBaseRate(e.target.value)}
          />
        )}
      </Field>
      <div className="flex items-center gap-2">
        <Checkbox id="salary-mwe" checked={mwe} onCheckedChange={(c) => setMwe(c === true)} />
        <label htmlFor="salary-mwe" className="text-sm">
          Minimum wage earner
        </label>
      </div>
      <DateAndReason
        idPrefix="salary"
        validFrom={validFrom}
        reason={reason}
        errors={errors}
        onValidFrom={setValidFrom}
        onReason={setReason}
      />
    </FormDialog>
  );
}

function BankDialog({ employee, onClose }: { employee: EmployeeDto; onClose: () => void }) {
  const change = useSetBankAccount(employee.id);
  const [bankName, setBankName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountNo, setAccountNo] = useState('');
  const [validFrom, setValidFrom] = useState(todayManila());
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const parsed = bankAccountSchema.safeParse({
      bankName,
      accountName,
      accountNo,
      validFrom,
      reason,
    });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error, LABELS));
    setErrors({});
    try {
      await change.mutateAsync(parsed.data);
      toast.success('Bank account updated');
      onClose();
    } catch {
      // Shown by the dialog from change.error.
    }
  }

  const text = (id: string, label: string, value: string, set: (v: string) => void) => (
    <Field id={id} label={label} error={errors[id.replace('bank-', '')]}>
      {(props) => (
        <Input {...props} autoComplete="off" value={value} onChange={(e) => set(e.target.value)} />
      )}
    </Field>
  );

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Set bank account"
      description="The primary payroll account from the date you choose. Only the last 4 digits are shown afterwards."
      submitLabel="Save bank account"
      error={change.error}
      pending={change.isPending}
      onSubmit={submit}
    >
      {text('bank-bankName', 'Bank name', bankName, setBankName)}
      {text('bank-accountName', 'Account name', accountName, setAccountName)}
      {text('bank-accountNo', 'Account number', accountNo, setAccountNo)}
      <DateAndReason
        idPrefix="bank"
        validFrom={validFrom}
        reason={reason}
        errors={errors}
        onValidFrom={setValidFrom}
        onReason={setReason}
      />
    </FormDialog>
  );
}

function SalaryHistory({ employeeId }: { employeeId: string }) {
  const history = useSalaryHistory(employeeId);
  if (history.isPending) return <InlineLoader label="Loading salary history" />;
  if (history.isError) return <FormAlert>{toApiError(history.error).message}</FormAlert>;
  if (history.data.length === 0) return <EmptyState title="No salary on record" />;
  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow className="bg-surface-2">
            <TableHead scope="col">From</TableHead>
            <TableHead scope="col">Basis</TableHead>
            <TableHead scope="col" className="text-right">
              Base rate
            </TableHead>
            <TableHead scope="col">Reason</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {history.data.map((row) => (
            <TableRow key={row.id}>
              <TableCell>{formatDate(row.validFrom)}</TableCell>
              <TableCell>
                {SALARY_TYPE_LABELS[row.salaryType]}
                {row.isMinimumWageEarner ? (
                  <Badge variant="secondary" className="ml-2">
                    MWE
                  </Badge>
                ) : null}
              </TableCell>
              <TableCell className="mono text-right">{formatMoney(row.baseRate)}</TableCell>
              <TableCell className="text-text-muted">{row.reason ?? ''}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Only mounted with `employee:read:sensitive`: salary history and the masked bank account. */
export function CompensationTab({ employee }: { employee: EmployeeDto }) {
  const canUpdate = usePermission('employee:update') && !employee.archivedAt;
  const [dialog, setDialog] = useState<'salary' | 'bank' | null>(null);
  const [revealing, setRevealing] = useState(false);
  const salary = employee.currentSalary;
  return (
    <div className="grid gap-6">
      <section aria-labelledby="salary-heading" className="grid gap-3">
        <div className="flex items-center gap-2">
          <h3 id="salary-heading" className="text-[15px] font-semibold">
            Salary
          </h3>
          {canUpdate ? (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              onClick={() => setDialog('salary')}
            >
              Change salary
            </Button>
          ) : null}
        </div>
        {salary ? (
          <dl className="grid gap-4 sm:grid-cols-2">
            <Detail label="Base rate">
              <span className="mono">{formatMoney(salary.baseRate)}</span>{' '}
              <span className="text-text-muted">{SALARY_TYPE_LABELS[salary.salaryType]}</span>
            </Detail>
            <Detail label="Effective from">{formatDate(salary.validFrom)}</Detail>
            <Detail label="Minimum wage earner">{salary.isMinimumWageEarner ? 'Yes' : 'No'}</Detail>
          </dl>
        ) : (
          <p className="text-text-muted">No salary is in effect today.</p>
        )}
        <SalaryHistory employeeId={employee.id} />
      </section>
      <section aria-labelledby="bank-heading" className="grid gap-3">
        <div className="flex items-center gap-2">
          <h3 id="bank-heading" className="text-[15px] font-semibold">
            Bank account
          </h3>
          {canUpdate ? (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              onClick={() => setDialog('bank')}
            >
              Set bank account
            </Button>
          ) : null}
        </div>
        <dl>
          <Detail label="Primary payroll account">
            {employee.bankAccount ? (
              <span className="flex items-center gap-3">
                <span className="mono">•••• {employee.bankAccount.last4}</span>
                <Button size="sm" variant="ghost" onClick={() => setRevealing(true)}>
                  Reveal account number
                </Button>
              </span>
            ) : (
              orNone(null)
            )}
          </Detail>
        </dl>
      </section>
      {dialog === 'salary' ? (
        <SalaryDialog employee={employee} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'bank' ? (
        <BankDialog employee={employee} onClose={() => setDialog(null)} />
      ) : null}
      <RevealDialog
        employeeId={employee.id}
        field={revealing ? 'bankAccountNo' : null}
        label="account number"
        onClose={() => setRevealing(false)}
      />
    </div>
  );
}
