import {
  EMPLOYEE_STATUSES,
  SALARY_TYPES,
  type EmployeeStatus,
  type SalaryType,
} from '@careview/shared';
import { createEmployeeSchema, updateEmployeeSchema } from '@careview/validation';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { NativeSelect } from '@/components/app/fields';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { todayManila } from '@/lib/format';
import { useCreateEmployee, useUpdateEmployee, type EmployeeDto } from './api';
import {
  ASSIGNMENT_LABELS,
  AssignmentFields,
  EMPTY_ASSIGNMENT,
  assignmentBody,
  type AssignmentValues,
} from './AssignmentFields';
import { Field, FormDialog, STATUS_LABELS, fieldErrors, type FieldErrors } from './shared';
import { SALARY_TYPE_LABELS } from './tabs/CompensationTab';

type PersonalKey =
  | 'lastName'
  | 'firstName'
  | 'middleName'
  | 'suffix'
  | 'birthDate'
  | 'personalEmail'
  | 'companyEmail'
  | 'mobile'
  | 'address'
  | 'emergencyContactName'
  | 'emergencyContactRelationship'
  | 'emergencyContactPhone';

const PERSONAL_FIELDS: { key: PersonalKey; label: string; type?: 'date' | 'email' | 'textarea' }[] =
  [
    { key: 'lastName', label: 'Last name' },
    { key: 'firstName', label: 'First name' },
    { key: 'middleName', label: 'Middle name' },
    { key: 'suffix', label: 'Suffix' },
    { key: 'birthDate', label: 'Birth date', type: 'date' },
    { key: 'companyEmail', label: 'Company email', type: 'email' },
    { key: 'personalEmail', label: 'Personal email', type: 'email' },
    { key: 'mobile', label: 'Mobile' },
    { key: 'address', label: 'Address', type: 'textarea' },
    { key: 'emergencyContactName', label: 'Emergency contact name' },
    { key: 'emergencyContactRelationship', label: 'Emergency contact relationship' },
    { key: 'emergencyContactPhone', label: 'Emergency contact phone' },
  ];

const LABELS: Record<string, string> = {
  ...ASSIGNMENT_LABELS,
  ...Object.fromEntries(PERSONAL_FIELDS.map((f) => [f.key, f.label])),
  employeeNo: 'The employee number',
  dateHired: 'The hire date',
  status: 'A status',
  salaryType: 'A pay basis',
  baseRate: 'A base rate',
};

type PersonalValues = Record<PersonalKey, string>;

function personalValues(e: EmployeeDto | null): PersonalValues {
  const v = (s: string | null | undefined) => s ?? '';
  return {
    lastName: v(e?.lastName),
    firstName: v(e?.firstName),
    middleName: v(e?.middleName),
    suffix: v(e?.suffix),
    birthDate: v(e?.birthDate),
    personalEmail: v(e?.personalEmail),
    companyEmail: v(e?.companyEmail),
    mobile: v(e?.mobile),
    address: v(e?.address),
    emergencyContactName: v(e?.emergencyContactName),
    emergencyContactRelationship: v(e?.emergencyContactRelationship),
    emergencyContactPhone: v(e?.emergencyContactPhone),
  };
}

/** The personal fields the signed-in user can see: birth date and address need sensitive access. */
function visibleFields(employee: EmployeeDto | null) {
  return PERSONAL_FIELDS.filter(
    (f) =>
      !employee ||
      employee.birthDate !== undefined ||
      (f.key !== 'birthDate' && f.key !== 'address'),
  );
}

function PersonalFields({
  fields,
  values,
  errors,
  onChange,
}: {
  fields: typeof PERSONAL_FIELDS;
  values: PersonalValues;
  errors: FieldErrors;
  onChange: (key: PersonalKey, value: string) => void;
}) {
  return (
    <>
      {fields.map((f) => (
        <Field
          key={f.key}
          id={`emp-${f.key}`}
          label={f.label}
          error={errors[f.key]}
          className={f.type === 'textarea' ? 'sm:col-span-2' : undefined}
        >
          {(props) =>
            f.type === 'textarea' ? (
              <Textarea
                {...props}
                rows={2}
                maxLength={500}
                value={values[f.key]}
                onChange={(e) => onChange(f.key, e.target.value)}
              />
            ) : (
              <Input
                {...props}
                type={f.type ?? 'text'}
                autoComplete="off"
                value={values[f.key]}
                onChange={(e) => onChange(f.key, e.target.value)}
              />
            )
          }
        </Field>
      ))}
    </>
  );
}

/** Blank optional text is left out on create. */
const optional = (values: Partial<Record<PersonalKey, string>>) =>
  Object.fromEntries(
    Object.entries(values)
      .filter(([, v]) => v.trim() !== '')
      .map(([k, v]) => [k, v.trim()]),
  );

function CreateForm({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (employee: EmployeeDto) => void;
}) {
  const create = useCreateEmployee();
  const [employeeNo, setEmployeeNo] = useState('');
  const [dateHired, setDateHired] = useState(todayManila());
  const [personal, setPersonal] = useState<PersonalValues>(() => personalValues(null));
  const [assignment, setAssignment] = useState<AssignmentValues>(EMPTY_ASSIGNMENT);
  const [status, setStatus] = useState<EmployeeStatus>('ACTIVE');
  const [salaryType, setSalaryType] = useState<SalaryType>('MONTHLY');
  // Money is typed text from the input to the request body, never a number.
  const [baseRate, setBaseRate] = useState('');
  const [mwe, setMwe] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit() {
    const parsed = createEmployeeSchema.safeParse({
      employeeNo,
      ...optional(personal),
      dateHired,
      employment: assignmentBody(assignment),
      status,
      salary: { salaryType, baseRate, isMinimumWageEarner: mwe },
    });
    if (!parsed.success) {
      const errs: FieldErrors = {};
      for (const [key, message] of Object.entries(fieldErrors(parsed.error, LABELS))) {
        errs[key] = message;
      }
      // Nested issues (employment.*, salary.*) are keyed by their leaf field.
      for (const issue of parsed.error.issues) {
        const leaf = String(issue.path[issue.path.length - 1]);
        if (issue.path.length > 1 && !errs[leaf]) {
          errs[leaf] =
            leaf === 'baseRate' && baseRate.trim() !== ''
              ? issue.message
              : `Enter ${(LABELS[leaf] ?? 'a value').toLowerCase()}.`;
        }
      }
      return setErrors(errs);
    }
    setErrors({});
    try {
      const employee = await create.mutateAsync(parsed.data);
      toast.success('Employee added');
      onSaved(employee);
    } catch {
      // Shown by the dialog from create.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Add employee"
      description="Creates the record with its starting assignment, status and salary."
      submitLabel="Add employee"
      size="sm:max-w-2xl"
      error={create.error}
      pending={create.isPending}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="emp-employeeNo"
          label="Employee no."
          error={errors.employeeNo}
          hint="Leading zeros are kept."
        >
          {(props) => (
            <Input
              {...props}
              className="mono"
              autoComplete="off"
              value={employeeNo}
              onChange={(e) => setEmployeeNo(e.target.value)}
            />
          )}
        </Field>
        <Field id="emp-dateHired" label="Date hired" error={errors.dateHired}>
          {(props) => (
            <Input
              {...props}
              type="date"
              value={dateHired}
              onChange={(e) => setDateHired(e.target.value)}
            />
          )}
        </Field>
        <PersonalFields
          fields={PERSONAL_FIELDS}
          values={personal}
          errors={errors}
          onChange={(key, value) => setPersonal({ ...personal, [key]: value })}
        />
      </div>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-[15px] font-semibold">Assignment</legend>
        <AssignmentFields
          idPrefix="new"
          values={assignment}
          onChange={setAssignment}
          errors={errors}
        />
        <Field id="new-status" label="Status" error={errors.status}>
          {(props) => (
            <NativeSelect
              {...props}
              value={status}
              onChange={(e) => setStatus(e.target.value as EmployeeStatus)}
            >
              {EMPLOYEE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-[15px] font-semibold">Starting salary</legend>
        <Field id="new-salaryType" label="Pay basis" error={errors.salaryType}>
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
        <Field id="new-baseRate" label="Base rate (PHP)" error={errors.baseRate}>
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
        <div className="flex items-center gap-2 sm:col-span-2">
          <Checkbox id="new-mwe" checked={mwe} onCheckedChange={(c) => setMwe(c === true)} />
          <label htmlFor="new-mwe" className="text-sm">
            Minimum wage earner
          </label>
        </div>
      </fieldset>
    </FormDialog>
  );
}

function EditForm({
  employee,
  onClose,
  onReload,
}: {
  employee: EmployeeDto;
  onClose: () => void;
  onReload: () => void;
}) {
  const update = useUpdateEmployee(employee.id);
  const initial = personalValues(employee);
  const fields = visibleFields(employee);
  const [values, setValues] = useState<PersonalValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<string | null>(null);

  async function submit() {
    setNotice(null);
    // Only changed fields go out; a field emptied by the user clears it (null).
    const changes: Record<string, string | null> = {};
    for (const f of fields) {
      const next = values[f.key].trim();
      if (next !== initial[f.key]) changes[f.key] = next === '' ? null : next;
    }
    if (Object.keys(changes).length === 0) {
      setNotice('No changes to save.');
      return;
    }
    const parsed = updateEmployeeSchema.safeParse({ ...changes, version: employee.version });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error, LABELS));
    setErrors({});
    try {
      await update.mutateAsync(parsed.data);
      toast.success('Employee saved');
      onClose();
    } catch {
      // Shown by the dialog from update.error.
    }
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Edit employee"
      description="Personal details. Pay, status, assignment and IDs are changed from their own tabs."
      submitLabel="Save changes"
      size="sm:max-w-2xl"
      error={update.error}
      onReload={onReload}
      pending={update.isPending}
      onSubmit={submit}
    >
      {notice ? (
        <p role="status" className="text-[13px] text-text-muted">
          {notice}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <PersonalFields
          fields={fields}
          values={values}
          errors={errors}
          onChange={(key, value) => setValues({ ...values, [key]: value })}
        />
      </div>
    </FormDialog>
  );
}

/** Add an employee (`employee` null) or edit the personal details of one. */
export function EmployeeFormDialog({
  open,
  employee,
  onClose,
  onSaved,
}: {
  open: boolean;
  employee: EmployeeDto | null;
  onClose: () => void;
  onSaved?: (employee: EmployeeDto) => void;
}) {
  const queryClient = useQueryClient();
  // Bumped by Reload only. A save refreshes `employee.version`, but the form must not remount on
  // that (or on any failed save), or the user's edits and the error would be lost.
  const [generation, setGeneration] = useState(0);
  if (!open) return null;
  if (!employee) {
    return <CreateForm onClose={onClose} onSaved={(e) => onSaved?.(e)} />;
  }
  return (
    <EditForm
      key={`${employee.id}:${generation}`}
      employee={employee}
      onClose={onClose}
      onReload={() => {
        void queryClient
          .refetchQueries({ queryKey: ['employee', employee.id], exact: true })
          .then(() => setGeneration((g) => g + 1));
      }}
    />
  );
}
