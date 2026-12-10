import type { OrgKind } from '@careview/shared';
import { ORG_CREATE_SCHEMAS, ORG_UPDATE_SCHEMAS, archiveOrgSchema } from '@careview/validation';
import { useState } from 'react';
import { useForm, type FieldErrors, type Resolver } from 'react-hook-form';
import { toast } from 'sonner';
import { FormAlert } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toApiError } from '@/services/http';
import { useArchiveOrg, useCreateOrg, useOrgList, useUpdateOrg, type OrgRecord } from './api';

export const ORG_LABELS: Record<OrgKind, { singular: string; plural: string; nameLabel: string }> =
  {
    branches: { singular: 'branch', plural: 'Branches', nameLabel: 'Name' },
    departments: { singular: 'department', plural: 'Departments', nameLabel: 'Name' },
    positions: { singular: 'position', plural: 'Positions', nameLabel: 'Title' },
    'cost-centers': { singular: 'cost center', plural: 'Cost centers', nameLabel: 'Name' },
    'employment-types': {
      singular: 'employment type',
      plural: 'Employment types',
      nameLabel: 'Name',
    },
  };

export const VERSION_CONFLICT_MESSAGE = 'Someone else changed this. Reload to see the latest.';

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The message for a failed save or archive. A 409 CONFLICT on save means the code is taken. */
function describeError(kind: OrgKind, error: unknown, isSave: boolean): string {
  const err = toApiError(error);
  if (err.code === 'VERSION_CONFLICT') return VERSION_CONFLICT_MESSAGE;
  if (isSave && err.status === 409 && err.code === 'CONFLICT') {
    return `A ${ORG_LABELS[kind].singular} with this code already exists`;
  }
  return err.message;
}

// ---------------------------------------------------------------------------------------------
// Add / edit

interface OrgFormValues {
  code: string;
  label: string;
  address: string;
  region: string;
  parentId: string;
  departmentId: string;
  jobLevel: string;
  isRegular: boolean;
}

const EMPTY: OrgFormValues = {
  code: '',
  label: '',
  address: '',
  region: '',
  parentId: '',
  departmentId: '',
  jobLevel: '',
  isRegular: true,
};

/** The text fields each kind has beyond its code and name/title. */
const EXTRA_TEXT: Record<OrgKind, readonly ('address' | 'region' | 'jobLevel')[]> = {
  branches: ['address', 'region'],
  departments: [],
  positions: ['jobLevel'],
  'cost-centers': [],
  'employment-types': [],
};

const FIELD_LABELS: Record<string, string> = {
  code: 'Code',
  label: 'Name',
  address: 'Address',
  region: 'Region',
  jobLevel: 'Job level',
};

function toFormValues(kind: OrgKind, r: OrgRecord | null): OrgFormValues {
  if (!r) return EMPTY;
  return {
    code: r.code,
    label: (kind === 'positions' ? r.title : r.name) ?? '',
    address: r.address ?? '',
    region: r.region ?? '',
    parentId: r.parentId ?? '',
    departmentId: r.departmentId ?? '',
    jobLevel: r.jobLevel ?? '',
    isRegular: r.isRegular ?? true,
  };
}

/** The API fields behind the form (positions call the name `title`); empty optionals are null. */
function apiFieldsOf(kind: OrgKind, v: OrgFormValues): Record<string, unknown> {
  const text = (s: string) => (s.trim() === '' ? null : s.trim());
  switch (kind) {
    case 'branches':
      return { code: v.code, name: v.label, address: text(v.address), region: text(v.region) };
    case 'departments':
      return { code: v.code, name: v.label, parentId: v.parentId || null };
    case 'positions':
      return {
        code: v.code,
        title: v.label,
        departmentId: v.departmentId || null,
        jobLevel: text(v.jobLevel),
      };
    case 'cost-centers':
      return { code: v.code, name: v.label };
    case 'employment-types':
      return { code: v.code, name: v.label, isRegular: v.isRegular };
  }
}

/**
 * The request body. Create sends only what was filled in; edit sends only what changed (an
 * emptied optional field becomes null, which clears it) plus the stored version.
 */
function buildBody(
  kind: OrgKind,
  initial: OrgRecord | null,
  v: OrgFormValues,
): Record<string, unknown> {
  const next = apiFieldsOf(kind, v);
  if (!initial) {
    return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== null));
  }
  const before = apiFieldsOf(kind, toFormValues(kind, initial));
  const changed = Object.entries(next).filter(([key, value]) => value !== before[key]);
  return { ...Object.fromEntries(changed), version: initial.version };
}

/** The form field an API field's issue belongs to. */
const FORM_FIELD_OF: Record<string, string> = {
  name: 'label',
  title: 'label',
  code: 'code',
  address: 'address',
  region: 'region',
  parentId: 'parentId',
  departmentId: 'departmentId',
  jobLevel: 'jobLevel',
  isRegular: 'isRegular',
};

/** Validates with the shared zod schemas, so the form and the API agree on every rule. */
function makeResolver(kind: OrgKind, initial: OrgRecord | null): Resolver<OrgFormValues> {
  return (values) => {
    const schema = initial ? ORG_UPDATE_SCHEMAS[kind] : ORG_CREATE_SCHEMAS[kind];
    const result = schema.safeParse(buildBody(kind, initial, values));
    if (result.success) return { values, errors: {} };
    const errors: Record<string, { type: string; message: string }> = {};
    for (const issue of result.error.issues) {
      const field = FORM_FIELD_OF[String(issue.path[0])] ?? 'root';
      if (errors[field]) continue;
      const empty = field !== 'root' && values[field as keyof OrgFormValues] === '';
      errors[field] = {
        type: 'validation',
        message: empty
          ? `Enter ${(FIELD_LABELS[field] ?? 'a value').toLowerCase()}.`
          : issue.message,
      };
    }
    return { values: {}, errors: errors as FieldErrors<OrgFormValues> };
  };
}

function DepartmentSelect({
  value,
  onChange,
  options,
  archivedSelected,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  options: OrgRecord[];
  archivedSelected: OrgRecord | undefined;
  id?: string;
}) {
  return (
    <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">None</option>
      {archivedSelected ? (
        <option value={archivedSelected.id}>{archivedSelected.name} (archived)</option>
      ) : null}
      {options.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </NativeSelect>
  );
}

function OrgForm({
  kind,
  record,
  onClose,
}: {
  kind: OrgKind;
  record: OrgRecord | null;
  onClose: () => void;
}) {
  const labels = ORG_LABELS[kind];
  const create = useCreateOrg(kind);
  const update = useUpdateOrg(kind);
  const mutation = record ? update : create;
  const departments = useOrgList('departments', { includeArchived: true });
  const [notice, setNotice] = useState<string | null>(null);
  const form = useForm<OrgFormValues>({
    resolver: makeResolver(kind, record),
    defaultValues: toFormValues(kind, record),
  });

  const all = departments.data ?? [];
  const options = all.filter((d) => !d.archivedAt && d.id !== record?.id);
  const archived = (id: string) => all.find((d) => d.id === id && d.archivedAt);

  async function onSubmit(values: OrgFormValues) {
    setNotice(null);
    // The resolver already passed; parsing again yields the normalised body (codes in capitals).
    const schema = record ? ORG_UPDATE_SCHEMAS[kind] : ORG_CREATE_SCHEMAS[kind];
    const body = schema.parse(buildBody(kind, record, values)) as Record<string, unknown>;
    try {
      if (record) {
        const { version, ...changes } = body as { version: number } & Record<string, unknown>;
        if (Object.keys(changes).length === 0) {
          setNotice('No changes to save.');
          return;
        }
        await update.mutateAsync({ id: record.id, version, ...changes });
      } else {
        await create.mutateAsync(body);
      }
      toast.success(`${capitalize(labels.singular)} ${record ? 'saved' : 'added'}`);
      onClose();
    } catch {
      // Shown from mutation.error below.
    }
  }

  const conflict = toApiError(mutation.error).code === 'VERSION_CONFLICT';

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4">
        <DialogHeader>
          <DialogTitle>{record ? `Edit ${labels.singular}` : `Add ${labels.singular}`}</DialogTitle>
          <DialogDescription>
            {record
              ? 'Changes are recorded in the audit log.'
              : 'Codes are unique and are saved in capitals.'}
          </DialogDescription>
        </DialogHeader>
        {mutation.error ? <FormAlert>{describeError(kind, mutation.error, true)}</FormAlert> : null}
        {notice ? (
          <p role="status" className="text-[13px] text-text-muted">
            {notice}
          </p>
        ) : null}
        <FormField
          control={form.control}
          name="code"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Code</FormLabel>
              <FormControl>
                <Input autoComplete="off" maxLength={30} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="label"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{labels.nameLabel}</FormLabel>
              <FormControl>
                <Input autoComplete="off" maxLength={200} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {EXTRA_TEXT[kind].map((name) => (
          <FormField
            key={name}
            control={form.control}
            name={name}
            render={({ field }) => (
              <FormItem>
                <FormLabel>{FIELD_LABELS[name]}</FormLabel>
                <FormControl>
                  {name === 'address' ? (
                    <Textarea rows={2} maxLength={500} {...field} />
                  ) : (
                    <Input autoComplete="off" maxLength={name === 'region' ? 100 : 60} {...field} />
                  )}
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ))}
        {kind === 'departments' ? (
          <FormField
            control={form.control}
            name="parentId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Parent department</FormLabel>
                <FormControl>
                  <DepartmentSelect
                    value={field.value}
                    onChange={field.onChange}
                    options={options}
                    archivedSelected={archived(field.value)}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}
        {kind === 'positions' ? (
          <FormField
            control={form.control}
            name="departmentId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Department</FormLabel>
                <FormControl>
                  <DepartmentSelect
                    value={field.value}
                    onChange={field.onChange}
                    options={options}
                    archivedSelected={archived(field.value)}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}
        {kind === 'employment-types' ? (
          <FormField
            control={form.control}
            name="isRegular"
            render={({ field }) => (
              <FormItem className="flex items-center gap-2">
                <FormControl>
                  <Checkbox
                    checked={field.value}
                    onCheckedChange={(checked) => field.onChange(checked === true)}
                  />
                </FormControl>
                <FormLabel>Regular employment</FormLabel>
              </FormItem>
            )}
          />
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {conflict ? 'Close and reload' : 'Cancel'}
          </Button>
          <Button type="submit" disabled={form.formState.isSubmitting || conflict}>
            {record ? 'Save changes' : `Add ${labels.singular}`}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}

/** Add (`record` null) or edit one record. The form remounts per record so it never shows stale values. */
export function OrgFormDialog({
  kind,
  open,
  record,
  onOpenChange,
}: {
  kind: OrgKind;
  open: boolean;
  record: OrgRecord | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open ? (
          <OrgForm
            key={`${kind}:${record?.id ?? 'new'}@${record?.version ?? 0}`}
            kind={kind}
            record={record}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Archive

function ArchiveForm({
  kind,
  record,
  onClose,
}: {
  kind: OrgKind;
  record: OrgRecord;
  onClose: () => void;
}) {
  const archive = useArchiveOrg(kind);
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const labels = ORG_LABELS[kind];
  const display = (kind === 'positions' ? record.title : record.name) ?? record.code;

  async function submit() {
    const parsed = archiveOrgSchema.safeParse({ reason, version: record.version });
    if (!parsed.success) {
      setFieldError('Give a reason. It is kept in the audit log.');
      return;
    }
    setFieldError(null);
    try {
      await archive.mutateAsync({ id: record.id, ...parsed.data });
      toast.success(`${capitalize(labels.singular)} archived`);
      onClose();
    } catch {
      // Shown from archive.error below.
    }
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>Archive {labels.singular}</AlertDialogTitle>
        <AlertDialogDescription>
          {record.code} ({display}) will no longer be offered for new employees. Existing records
          keep it.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {archive.error ? <FormAlert>{describeError(kind, archive.error, false)}</FormAlert> : null}
      <div className="grid gap-1.5">
        <Label htmlFor="archive-reason">Reason (required, kept in the audit log)</Label>
        <Textarea
          id="archive-reason"
          rows={3}
          maxLength={500}
          value={reason}
          aria-invalid={fieldError ? true : undefined}
          onChange={(e) => setReason(e.target.value)}
        />
        {fieldError ? (
          <p role="alert" className="text-[13px] text-destructive">
            {fieldError}
          </p>
        ) : null}
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
        <Button type="submit" variant="destructive" disabled={archive.isPending}>
          Archive {labels.singular}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}

export function ArchiveOrgDialog({
  kind,
  record,
  onOpenChange,
}: {
  kind: OrgKind;
  record: OrgRecord | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <AlertDialog open={!!record} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        {record ? (
          <ArchiveForm
            key={record.id}
            kind={kind}
            record={record}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}
