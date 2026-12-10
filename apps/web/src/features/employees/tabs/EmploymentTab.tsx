import { EMPLOYEE_STATUSES, type EmployeeStatus } from '@careview/shared';
import { employmentChangeSchema, statusChangeSchema } from '@careview/validation';
import { useState } from 'react';
import { toast } from 'sonner';
import { NativeSelect } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/auth/api';
import { formatDate, todayManila } from '@/lib/format';
import { useChangeEmployment, useChangeStatus, type Assignment, type EmployeeDto } from '../api';
import {
  ASSIGNMENT_LABELS,
  AssignmentFields,
  assignmentBody,
  assignmentValues,
  type AssignmentValues,
} from '../AssignmentFields';
import {
  Detail,
  EmployeeStatusBadge,
  Field,
  FormDialog,
  STATUS_LABELS,
  fieldErrors,
  orNone,
  type FieldErrors,
} from '../shared';

const LABELS = { ...ASSIGNMENT_LABELS, validFrom: 'An effective date', status: 'A status' };

/** The effective date and the audit reason every dated change asks for. */
export function DateAndReason({
  idPrefix,
  validFrom,
  reason,
  errors,
  onValidFrom,
  onReason,
}: {
  idPrefix: string;
  validFrom: string;
  reason: string;
  errors: FieldErrors;
  onValidFrom: (v: string) => void;
  onReason: (v: string) => void;
}) {
  return (
    <>
      <Field
        id={`${idPrefix}-valid-from`}
        label="Effective from"
        error={errors.validFrom}
        hint="The same date as the latest change corrects it. An earlier date is rejected."
      >
        {(props) => (
          <Input
            {...props}
            type="date"
            value={validFrom}
            onChange={(e) => onValidFrom(e.target.value)}
          />
        )}
      </Field>
      <Field
        id={`${idPrefix}-reason`}
        label="Reason (required, kept in the audit log)"
        error={errors.reason}
      >
        {(props) => (
          <Textarea
            {...props}
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => onReason(e.target.value)}
          />
        )}
      </Field>
    </>
  );
}

function StatusDialog({ employee, onClose }: { employee: EmployeeDto; onClose: () => void }) {
  const change = useChangeStatus(employee.id);
  const [status, setStatus] = useState<EmployeeStatus | ''>(employee.status ?? '');
  const [validFrom, setValidFrom] = useState(todayManila());
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const parsed = statusChangeSchema.safeParse({ status, validFrom, reason });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error, LABELS));
    setErrors({});
    try {
      await change.mutateAsync(parsed.data);
      toast.success('Status updated');
      onClose();
    } catch {
      // Shown by the dialog from change.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Change status"
      description="The new status applies from the date you choose."
      submitLabel="Save status"
      error={change.error}
      pending={change.isPending}
      onSubmit={submit}
    >
      <Field id="status-new" label="Status" error={errors.status}>
        {(props) => (
          <NativeSelect
            {...props}
            value={status}
            onChange={(e) => setStatus(e.target.value as EmployeeStatus)}
          >
            <option value="">Select…</option>
            {EMPLOYEE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      <DateAndReason
        idPrefix="status"
        validFrom={validFrom}
        reason={reason}
        errors={errors}
        onValidFrom={setValidFrom}
        onReason={setReason}
      />
    </FormDialog>
  );
}

function AssignmentDialog({ employee, onClose }: { employee: EmployeeDto; onClose: () => void }) {
  const change = useChangeEmployment(employee.id);
  const [values, setValues] = useState<AssignmentValues>(() =>
    assignmentValues(employee.employment),
  );
  const [validFrom, setValidFrom] = useState(todayManila());
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const parsed = employmentChangeSchema.safeParse({
      ...assignmentBody(values),
      validFrom,
      reason,
    });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error, LABELS));
    setErrors({});
    try {
      await change.mutateAsync(parsed.data);
      toast.success('Assignment updated');
      onClose();
    } catch {
      // Shown by the dialog from change.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Change assignment"
      description="A transfer or reassignment, effective from the date you choose."
      submitLabel="Save assignment"
      error={change.error}
      pending={change.isPending}
      onSubmit={submit}
    >
      <AssignmentFields idPrefix="assign" values={values} onChange={setValues} errors={errors} />
      <DateAndReason
        idPrefix="assign"
        validFrom={validFrom}
        reason={reason}
        errors={errors}
        onValidFrom={setValidFrom}
        onReason={setReason}
      />
    </FormDialog>
  );
}

function AssignmentDetails({ a, since }: { a: Assignment; since: string }) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      <Detail label="Branch">{a.branch.name}</Detail>
      <Detail label="Department">{a.department.name}</Detail>
      <Detail label="Position">{a.position.name}</Detail>
      <Detail label="Employment type">{a.employmentType.name}</Detail>
      <Detail label="Cost center">{orNone(a.costCenter?.name)}</Detail>
      <Detail label="Assigned since">{formatDate(since)}</Detail>
    </dl>
  );
}

export function EmploymentTab({ employee }: { employee: EmployeeDto }) {
  const canUpdate = usePermission('employee:update');
  const [dialog, setDialog] = useState<'status' | 'assignment' | null>(null);
  const editable = canUpdate && !employee.archivedAt;
  return (
    <div className="grid gap-6">
      <section aria-labelledby="assignment-heading" className="grid gap-3">
        <div className="flex items-center gap-2">
          <h3 id="assignment-heading" className="text-[15px] font-semibold">
            Assignment
          </h3>
          {editable ? (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              onClick={() => setDialog('assignment')}
            >
              Change assignment
            </Button>
          ) : null}
        </div>
        {employee.employment ? (
          <AssignmentDetails a={employee.employment} since={employee.employment.validFrom} />
        ) : (
          <p className="text-text-muted">No assignment is in effect today.</p>
        )}
      </section>
      <section aria-labelledby="status-heading" className="grid gap-3">
        <div className="flex items-center gap-2">
          <h3 id="status-heading" className="text-[15px] font-semibold">
            Status
          </h3>
          {editable ? (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              onClick={() => setDialog('status')}
            >
              Change status
            </Button>
          ) : null}
        </div>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Current status">
            <EmployeeStatusBadge status={employee.status} />
          </Detail>
          <Detail label="Since">
            {employee.statusSince ? formatDate(employee.statusSince) : orNone(null)}
          </Detail>
        </dl>
      </section>
      {dialog === 'status' ? (
        <StatusDialog employee={employee} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'assignment' ? (
        <AssignmentDialog employee={employee} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}
