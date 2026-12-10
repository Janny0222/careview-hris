import { GOV_ID_TYPES, type GovIdType } from '@careview/shared';
import { setGovIdsSchema } from '@careview/validation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { usePermission } from '@/features/auth/api';
import { useSetGovIds, type EmployeeDto } from '../api';
import { RevealDialog } from '../RevealDialog';
import { Field, FormDialog, fieldErrors, type FieldErrors } from '../shared';

export const GOV_ID_LABELS: Record<GovIdType, string> = {
  sss: 'SSS number',
  philhealth: 'PhilHealth number',
  pagibig: 'Pag-IBIG number',
  tin: 'TIN',
};

function GovIdsDialog({ employee, onClose }: { employee: EmployeeDto; onClose: () => void }) {
  const change = useSetGovIds(employee.id);
  // Typed values stay in this form's state and go straight into the request; blank means unchanged.
  const [values, setValues] = useState<Record<GovIdType, string>>({
    sss: '',
    philhealth: '',
    pagibig: '',
    tin: '',
  });
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const filled = Object.fromEntries(
      GOV_ID_TYPES.filter((t) => values[t].trim() !== '').map((t) => [t, values[t]]),
    );
    const parsed = setGovIdsSchema.safeParse({ ...filled, reason });
    if (!parsed.success) {
      const errs = fieldErrors(parsed.error, GOV_ID_LABELS);
      // "Nothing to update" belongs to the form, not a field.
      if (errs.form) errs.sss = 'Enter at least one number to change.';
      return setErrors(errs);
    }
    setErrors({});
    try {
      await change.mutateAsync(parsed.data);
      toast.success('Government IDs updated');
      onClose();
    } catch {
      // Shown by the dialog from change.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Update government IDs"
      description="Enter only the numbers that change. Digits only, dashes and spaces are ignored."
      submitLabel="Save IDs"
      error={change.error}
      pending={change.isPending}
      onSubmit={submit}
    >
      {GOV_ID_TYPES.map((t) => (
        <Field key={t} id={`gov-${t}`} label={GOV_ID_LABELS[t]} error={errors[t]}>
          {(props) => (
            <Input
              {...props}
              className="mono"
              autoComplete="off"
              inputMode="numeric"
              value={values[t]}
              onChange={(e) => setValues({ ...values, [t]: e.target.value })}
            />
          )}
        </Field>
      ))}
      <Field id="gov-reason" label="Reason (required, kept in the audit log)" error={errors.reason}>
        {(props) => (
          <Textarea
            {...props}
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}

/** Masked IDs for everyone who can open the record; Reveal needs `employee:read:sensitive`. */
export function GovIdsTab({ employee }: { employee: EmployeeDto }) {
  const canReveal = usePermission('employee:read:sensitive');
  const canUpdate = usePermission('employee:update') && !employee.archivedAt;
  const [revealing, setRevealing] = useState<GovIdType | null>(null);
  const [editing, setEditing] = useState(false);
  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-2">
        <h3 className="text-[15px] font-semibold">Government IDs</h3>
        {canUpdate ? (
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => setEditing(true)}>
            Update IDs
          </Button>
        ) : null}
      </div>
      <dl className="divide-y rounded-md border">
        {GOV_ID_TYPES.map((t) => {
          const masked = employee.govIds[t];
          return (
            <div key={t} className="flex items-center gap-3 px-3 py-2.5">
              <dt className="w-40 text-text-muted">{GOV_ID_LABELS[t]}</dt>
              <dd className="mono min-w-0 flex-1">
                {masked ? (
                  `•••• ${masked.last4}`
                ) : (
                  <span className="font-sans text-text-faint">Not on file</span>
                )}
              </dd>
              {canReveal && masked ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Reveal ${GOV_ID_LABELS[t]}`}
                  onClick={() => setRevealing(t)}
                >
                  Reveal
                </Button>
              ) : null}
            </div>
          );
        })}
      </dl>
      {editing ? <GovIdsDialog employee={employee} onClose={() => setEditing(false)} /> : null}
      <RevealDialog
        employeeId={employee.id}
        field={revealing}
        label={revealing ? GOV_ID_LABELS[revealing] : ''}
        onClose={() => setRevealing(null)}
      />
    </div>
  );
}
