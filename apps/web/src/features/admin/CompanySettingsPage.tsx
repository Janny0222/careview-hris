import { SETTING_VALUE_SCHEMAS } from '@careview/validation';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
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
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
import { toApiError } from '@/services/http';
import {
  useCompany,
  useSettings,
  useUpdateCompany,
  useUpdateSetting,
  type CompanyDto,
  type CompanyUpdate,
  type SettingDto,
} from './api';

export const CONFLICT_MESSAGE = 'Someone else changed this. Reload to see the latest.';

const optionalText = (max: number) => z.string().trim().max(max, `Use at most ${max} characters.`);

const companySchema = z.object({
  legalName: z.string().trim().min(1, 'Enter the legal name.').max(200),
  tradeName: optionalText(200),
  address: optionalText(500),
  tin: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || /^\d{9,12}$/.test(v.replace(/\D/g, '')),
      'A TIN has 9 to 12 digits.',
    ),
  sssEmployerNo: optionalText(40),
  philhealthEmployerNo: optionalText(40),
  pagibigEmployerNo: optionalText(40),
  rdoCode: optionalText(20),
});
type CompanyForm = z.infer<typeof companySchema>;

const NULLABLE_FIELDS = [
  'tradeName',
  'address',
  'sssEmployerNo',
  'philhealthEmployerNo',
  'pagibigEmployerNo',
  'rdoCode',
] as const;

function toForm(c: CompanyDto): CompanyForm {
  return {
    legalName: c.legalName,
    tradeName: c.tradeName ?? '',
    address: c.address ?? '',
    tin: '',
    sssEmployerNo: c.sssEmployerNo ?? '',
    philhealthEmployerNo: c.philhealthEmployerNo ?? '',
    pagibigEmployerNo: c.pagibigEmployerNo ?? '',
    rdoCode: c.rdoCode ?? '',
  };
}

/** Only changed fields are sent; an emptied optional field clears it (null). */
function toUpdate(c: CompanyDto, v: CompanyForm): CompanyUpdate | null {
  const update: CompanyUpdate = { version: c.version };
  let changed = false;
  if (v.legalName !== c.legalName) {
    update.legalName = v.legalName;
    changed = true;
  }
  for (const key of NULLABLE_FIELDS) {
    const next = v[key] === '' ? null : v[key];
    if (next !== c[key]) {
      update[key] = next;
      changed = true;
    }
  }
  if (v.tin !== '') {
    update.tin = v.tin;
    changed = true;
  }
  return changed ? update : null;
}

function TextField({
  form,
  name,
  label,
  description,
  multiline,
  disabled,
}: {
  form: ReturnType<typeof useForm<CompanyForm>>;
  name: keyof CompanyForm;
  label: string;
  description?: string;
  multiline?: boolean;
  disabled: boolean;
}) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            {multiline ? (
              <Textarea rows={2} disabled={disabled} {...field} />
            ) : (
              <Input disabled={disabled} {...field} />
            )}
          </FormControl>
          {description ? <FormDescription>{description}</FormDescription> : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

function CompanySection() {
  const company = useCompany();
  const update = useUpdateCompany();
  const canEdit = usePermission('company:update');
  const [notice, setNotice] = useState<string | null>(null);
  const form = useForm<CompanyForm>({
    resolver: zodResolver(companySchema),
    values: company.data ? toForm(company.data) : undefined,
  });

  if (company.isPending) return <InlineLoader label="Loading company profile" />;
  if (company.isError) {
    const err = toApiError(company.error);
    return err.status === 404 ? (
      <EmptyState title="No company profile yet" />
    ) : (
      <FormAlert>{err.message}</FormAlert>
    );
  }
  const current = company.data;
  const conflict = toApiError(update.error).code === 'VERSION_CONFLICT';

  async function onSubmit(values: CompanyForm) {
    setNotice(null);
    const body = toUpdate(current, values);
    if (!body) {
      setNotice('No changes to save.');
      return;
    }
    try {
      await update.mutateAsync(body);
      toast.success('Company profile saved');
    } catch {
      // Shown below.
    }
  }

  async function reload() {
    update.reset();
    setNotice(null);
    const { data } = await company.refetch();
    if (data) form.reset(toForm(data));
  }

  return (
    <section aria-labelledby="company-heading" className="rounded-xl border bg-card p-5">
      <h2 id="company-heading" className="mb-4 text-lg font-semibold">
        Company profile
      </h2>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4">
          {conflict ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 rounded-sm border border-warning/50 bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
            >
              <span>{CONFLICT_MESSAGE}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void reload()}>
                Reload
              </Button>
            </div>
          ) : update.error ? (
            <FormAlert>{toApiError(update.error).message}</FormAlert>
          ) : null}
          {notice ? (
            <p role="status" className="text-[13px] text-text-muted">
              {notice}
            </p>
          ) : null}
          <div className="grid gap-4 md:grid-cols-2">
            <TextField form={form} name="legalName" label="Legal name" disabled={!canEdit} />
            <TextField form={form} name="tradeName" label="Trade name" disabled={!canEdit} />
          </div>
          <TextField form={form} name="address" label="Address" multiline disabled={!canEdit} />
          <div className="grid gap-4 md:grid-cols-2">
            <TextField
              form={form}
              name="tin"
              label="TIN"
              disabled={!canEdit}
              description={
                current.tinLast4
                  ? `Current TIN ends in ${current.tinLast4}. Leave blank to keep it, or enter a new one.`
                  : 'No TIN on file. Enter one to add it.'
              }
            />
            <TextField form={form} name="rdoCode" label="RDO code" disabled={!canEdit} />
            <TextField
              form={form}
              name="sssEmployerNo"
              label="SSS employer no."
              disabled={!canEdit}
            />
            <TextField
              form={form}
              name="philhealthEmployerNo"
              label="PhilHealth employer no."
              disabled={!canEdit}
            />
            <TextField
              form={form}
              name="pagibigEmployerNo"
              label="Pag-IBIG employer no."
              disabled={!canEdit}
            />
          </div>
          {canEdit ? (
            <div className="flex justify-end">
              <Button type="submit" disabled={form.formState.isSubmitting}>
                Save company profile
              </Button>
            </div>
          ) : null}
        </form>
      </Form>
    </section>
  );
}

const SETTING_LABELS: Record<string, string> = {
  'app.timezone': 'Time zone',
  'app.currency': 'Currency',
  'payslip.certifierName': 'Payslip certifier name',
  'payslip.certifierTitle': 'Payslip certifier title',
  'payslip.acknowledgementText': 'Payslip acknowledgement text',
  'payslip.formCode': 'Payslip form code',
};

function displayValue(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function EditSettingForm({ setting, onClose }: { setting: SettingDto; onClose: () => void }) {
  const queryClient = useQueryClient();
  const update = useUpdateSetting();
  const [value, setValue] = useState(() => displayValue(setting.value));
  const err = update.error ? toApiError(update.error) : null;
  const conflict = err?.code === 'VERSION_CONFLICT';
  const label = SETTING_LABELS[setting.key] ?? setting.key;

  function close() {
    if (conflict) void queryClient.invalidateQueries({ queryKey: ['settings'] });
    onClose();
  }

  async function save() {
    let next: unknown = value;
    if (typeof setting.value !== 'string') {
      try {
        next = JSON.parse(value);
      } catch {
        next = value;
      }
    }
    try {
      await update.mutateAsync({ key: setting.key, value: next, version: setting.version });
      toast.success('Setting saved');
      onClose();
    } catch {
      // Shown below.
    }
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>Edit setting</DialogTitle>
        <DialogDescription className="mono text-xs">{setting.key}</DialogDescription>
      </DialogHeader>
      {err ? <FormAlert>{conflict ? CONFLICT_MESSAGE : err.message}</FormAlert> : null}
      <div className="grid gap-2">
        <Label htmlFor="setting-value">{label}</Label>
        {setting.key === 'payslip.acknowledgementText' ? (
          <Textarea
            id="setting-value"
            rows={4}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        ) : (
          <Input id="setting-value" value={value} onChange={(e) => setValue(e.target.value)} />
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          {conflict ? 'Close and reload' : 'Cancel'}
        </Button>
        <Button type="submit" disabled={update.isPending || conflict}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

function EditSettingDialog({
  setting,
  onClose,
}: {
  setting: SettingDto | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={!!setting} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        {setting ? (
          <EditSettingForm
            key={`${setting.key}@${setting.version}`}
            setting={setting}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const PATTERN_KEY = 'employee.numberPattern';
const PAD_KEY = 'import.employeeNoPadLength';
/** Edited in their own section, so the generic table leaves them out. */
const DEDICATED_KEYS: readonly string[] = [PATTERN_KEY, PAD_KEY];

function EmployeeNumberForm({
  pattern,
  pad,
  canEdit,
  onReload,
}: {
  pattern: SettingDto;
  pad: SettingDto;
  canEdit: boolean;
  onReload: () => void;
}) {
  const update = useUpdateSetting();
  const [patternValue, setPatternValue] = useState(() => displayValue(pattern.value));
  const [padValue, setPadValue] = useState(() => String(pad.value ?? 0));
  const [errors, setErrors] = useState<{ pattern?: string; pad?: string }>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  async function save() {
    setNotice(null);
    setServerError(null);
    setConflict(false);
    const nextPattern = patternValue.trim();
    const patternResult = SETTING_VALUE_SCHEMAS[PATTERN_KEY].safeParse(nextPattern);
    const padText = padValue.trim();
    const padResult = SETTING_VALUE_SCHEMAS[PAD_KEY].safeParse(
      /^\d+$/.test(padText) ? Number(padText) : NaN,
    );
    const next = {
      pattern: patternResult.success
        ? undefined
        : 'Enter a valid regular expression, or leave it empty.',
      pad: padResult.success ? undefined : 'Enter a whole number from 0 to 20.',
    };
    setErrors(next);
    if (next.pattern || next.pad) return;

    const changes: { setting: SettingDto; value: string | number }[] = [];
    if (nextPattern !== pattern.value) changes.push({ setting: pattern, value: nextPattern });
    if (padResult.success && padResult.data !== pad.value) {
      changes.push({ setting: pad, value: padResult.data });
    }
    if (changes.length === 0) {
      setNotice('No changes to save.');
      return;
    }
    try {
      for (const { setting, value } of changes) {
        await update.mutateAsync({ key: setting.key, value, version: setting.version });
      }
      toast.success('Employee number settings saved');
    } catch (error) {
      const err = toApiError(error);
      setConflict(err.code === 'VERSION_CONFLICT');
      setServerError(err.code === 'VERSION_CONFLICT' ? CONFLICT_MESSAGE : err.message);
    }
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {serverError ? (
        <div className="grid gap-2">
          <FormAlert>{serverError}</FormAlert>
          {conflict ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="justify-self-start"
              onClick={onReload}
            >
              Reload
            </Button>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="text-[13px] text-text-muted">
          {notice}
        </p>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="employee-number-pattern">Employee number pattern</Label>
          <Input
            id="employee-number-pattern"
            className="mono"
            disabled={!canEdit}
            value={patternValue}
            aria-invalid={errors.pattern ? true : undefined}
            aria-describedby="employee-number-pattern-help"
            onChange={(e) => setPatternValue(e.target.value)}
          />
          <p id="employee-number-pattern-help" className="text-[13px] text-text-muted">
            A regular expression every employee number must match in full, for example{' '}
            <span className="mono">{String.raw`^\d{4}$`}</span>. Leave empty to accept any number.
            Leading zeros are always kept.
          </p>
          {errors.pattern ? (
            <p role="alert" className="text-[13px] text-destructive">
              {errors.pattern}
            </p>
          ) : null}
        </div>
        <div className="grid gap-2">
          <Label htmlFor="import-pad-length">Import zero-pad length</Label>
          <Input
            id="import-pad-length"
            inputMode="numeric"
            disabled={!canEdit}
            value={padValue}
            aria-invalid={errors.pad ? true : undefined}
            aria-describedby="import-pad-length-help"
            onChange={(e) => setPadValue(e.target.value)}
          />
          <p id="import-pad-length-help" className="text-[13px] text-text-muted">
            Imported numeric employee numbers are padded with leading zeros to this length. 0 leaves
            them as they are and flags them for review.
          </p>
          {errors.pad ? (
            <p role="alert" className="text-[13px] text-destructive">
              {errors.pad}
            </p>
          ) : null}
        </div>
      </div>
      {canEdit ? (
        <div className="flex justify-end">
          <Button type="submit" disabled={update.isPending}>
            Save employee number settings
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function EmployeeNumberSection() {
  const queryClient = useQueryClient();
  const settings = useSettings();
  // Bumped by Reload only: a successful save refreshes the versions but must not remount the
  // form, or a failure after a partial save would lose its error and the user's edit.
  const [generation, setGeneration] = useState(0);
  const canEdit = usePermission('settings:update');
  const pattern = settings.data?.find((s) => s.key === PATTERN_KEY);
  const pad = settings.data?.find((s) => s.key === PAD_KEY);
  return (
    <section aria-labelledby="employee-numbers-heading" className="rounded-xl border bg-card p-5">
      <h2 id="employee-numbers-heading" className="mb-4 text-lg font-semibold">
        Employee numbers
      </h2>
      {settings.isPending ? (
        <InlineLoader label="Loading employee number settings" />
      ) : settings.isError ? (
        <FormAlert>{toApiError(settings.error).message}</FormAlert>
      ) : pattern && pad ? (
        <EmployeeNumberForm
          key={generation}
          pattern={pattern}
          pad={pad}
          canEdit={canEdit}
          onReload={() => {
            void queryClient
              .invalidateQueries({ queryKey: ['settings'] })
              .then(() => setGeneration((g) => g + 1));
          }}
        />
      ) : (
        <EmptyState title="Employee number settings are not available" />
      )}
    </section>
  );
}

function SettingsSection() {
  const settings = useSettings();
  const canEdit = usePermission('settings:update');
  const [editing, setEditing] = useState<SettingDto | null>(null);

  return (
    <section aria-labelledby="settings-heading" className="rounded-xl border bg-card p-5">
      <h2 id="settings-heading" className="mb-4 text-lg font-semibold">
        System settings
      </h2>
      {settings.isPending ? (
        <InlineLoader label="Loading settings" />
      ) : settings.isError ? (
        <FormAlert>{toApiError(settings.error).message}</FormAlert>
      ) : settings.data.filter((s) => !DEDICATED_KEYS.includes(s.key)).length === 0 ? (
        <EmptyState title="No settings yet" />
      ) : (
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-2">
                <TableHead scope="col">Setting</TableHead>
                <TableHead scope="col">Value</TableHead>
                {canEdit ? (
                  <TableHead scope="col">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {settings.data
                .filter((s) => !DEDICATED_KEYS.includes(s.key))
                .map((s) => (
                  <TableRow key={s.key}>
                    <TableCell>
                      <span className="block font-medium">{SETTING_LABELS[s.key] ?? s.key}</span>
                      <span className="mono block text-xs text-text-faint">{s.key}</span>
                    </TableCell>
                    <TableCell className="max-w-md truncate" title={displayValue(s.value)}>
                      {displayValue(s.value) || <span className="text-text-faint">Not set</span>}
                    </TableCell>
                    {canEdit ? (
                      <TableCell className="w-12 text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${SETTING_LABELS[s.key] ?? s.key}`}
                          onClick={() => setEditing(s)}
                        >
                          <Pencil aria-hidden="true" />
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </div>
      )}
      <EditSettingDialog setting={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

export function CompanySettingsPage() {
  const canReadSettings = usePermission('settings:read');
  return (
    <>
      <PageHeader
        title="Company & settings"
        description="The employer details printed on payslips and government reports."
      />
      <div className="grid gap-6">
        <CompanySection />
        {canReadSettings ? <EmployeeNumberSection /> : null}
        {canReadSettings ? <SettingsSection /> : null}
      </div>
    </>
  );
}
