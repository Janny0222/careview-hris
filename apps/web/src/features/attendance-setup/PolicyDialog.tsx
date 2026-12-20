import { createPolicySchema, updatePolicySchema } from '@careview/validation';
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
import { toApiError } from '@/services/http';
import { useCreatePolicy, useUpdatePolicy, type Policy, type Rounding } from './api';
import { describeError, emptyToNull, Field, fieldErrorsFrom, requiredMessage } from './shared';

interface RoundingDraft {
  mode: 'EXACT' | 'BLOCK';
  minutes: string;
  direction: 'UP' | 'DOWN';
}

interface PolicyDraft {
  label: string;
  validFrom: string;
  validTo: string;
  graceMinutes: string;
  lateMode: Policy['lateMode'];
  lateRounding: RoundingDraft;
  undertimeRounding: RoundingDraft;
  duplicateScanSeconds: string;
  minOtMinutes: string;
  attributionToleranceMinutes: string;
  otTailMinutes: string;
  ndStart: string;
  ndEnd: string;
  normalDayMinutes: string;
}

const roundingDraft = (r: Rounding): RoundingDraft =>
  r.mode === 'EXACT'
    ? { mode: 'EXACT', minutes: '15', direction: 'UP' }
    : { mode: 'BLOCK', minutes: String(r.minutes), direction: r.direction };

const roundingValue = (d: RoundingDraft): Rounding =>
  d.mode === 'EXACT'
    ? { mode: 'EXACT' }
    : { mode: 'BLOCK', minutes: Number(d.minutes) as 5 | 10 | 15 | 30, direction: d.direction };

/** A new version starts from `base` (the latest version) with a fresh label and start date. */
function draftOf(base: Policy | null, keepIdentity: boolean): PolicyDraft {
  const p = base;
  return {
    label: keepIdentity && p ? p.label : '',
    validFrom: keepIdentity && p ? p.validFrom : '',
    validTo: keepIdentity && p?.validTo ? p.validTo : '',
    graceMinutes: String(p?.graceMinutes ?? 0),
    lateMode: p?.lateMode ?? 'BEYOND_GRACE',
    lateRounding: roundingDraft(p?.lateRounding ?? { mode: 'EXACT' }),
    undertimeRounding: roundingDraft(p?.undertimeRounding ?? { mode: 'EXACT' }),
    duplicateScanSeconds: String(p?.duplicateScanSeconds ?? 60),
    minOtMinutes: String(p?.minOtMinutes ?? 30),
    attributionToleranceMinutes: String(p?.attributionToleranceMinutes ?? 120),
    otTailMinutes: String(p?.otTailMinutes ?? 480),
    ndStart: p?.ndStart ?? '22:00',
    ndEnd: p?.ndEnd ?? '06:00',
    normalDayMinutes: String(p?.normalDayMinutes ?? 480),
  };
}

/** The API fields for a draft. Empty optionals are left out on create and null on edit. */
function fieldsOf(d: PolicyDraft): Record<string, unknown> {
  const n = (s: string) => (s.trim() === '' ? Number.NaN : Number(s));
  return {
    label: d.label.trim(),
    validFrom: d.validFrom,
    validTo: emptyToNull(d.validTo),
    graceMinutes: n(d.graceMinutes),
    lateMode: d.lateMode,
    lateRounding: roundingValue(d.lateRounding),
    undertimeRounding: roundingValue(d.undertimeRounding),
    duplicateScanSeconds: n(d.duplicateScanSeconds),
    minOtMinutes: n(d.minOtMinutes),
    attributionToleranceMinutes: n(d.attributionToleranceMinutes),
    otTailMinutes: n(d.otTailMinutes),
    ndStart: d.ndStart,
    ndEnd: d.ndEnd,
    normalDayMinutes: n(d.normalDayMinutes),
  };
}

function RoundingFields({
  idPrefix,
  label,
  value,
  onChange,
}: {
  idPrefix: string;
  label: string;
  value: RoundingDraft;
  onChange: (next: RoundingDraft) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label={label} htmlFor={`${idPrefix}-mode`}>
        <NativeSelect
          id={`${idPrefix}-mode`}
          value={value.mode}
          onChange={(e) => onChange({ ...value, mode: e.target.value as RoundingDraft['mode'] })}
        >
          <option value="EXACT">Exact minutes</option>
          <option value="BLOCK">Round to a block</option>
        </NativeSelect>
      </Field>
      {value.mode === 'BLOCK' ? (
        <>
          <Field label={`${label} block (minutes)`} htmlFor={`${idPrefix}-minutes`}>
            <NativeSelect
              id={`${idPrefix}-minutes`}
              value={value.minutes}
              onChange={(e) => onChange({ ...value, minutes: e.target.value })}
            >
              {[5, 10, 15, 30].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label={`${label} direction`} htmlFor={`${idPrefix}-direction`}>
            <NativeSelect
              id={`${idPrefix}-direction`}
              value={value.direction}
              onChange={(e) => onChange({ ...value, direction: e.target.value as 'UP' | 'DOWN' })}
            >
              <option value="UP">Up</option>
              <option value="DOWN">Down</option>
            </NativeSelect>
          </Field>
        </>
      ) : null}
    </div>
  );
}

/** Maps an API validation message onto the field it is about, when it names one. */
function serverFieldError(message: string): [string, string] | null {
  if (/ndStart and ndEnd must differ/i.test(message)) return ['ndEnd', message];
  if (/validTo must not be before/i.test(message)) return ['validTo', message];
  return null;
}

function PolicyForm({
  policy,
  base,
  onClose,
}: {
  policy: Policy | null;
  base: Policy | null;
  onClose: () => void;
}) {
  const create = useCreatePolicy();
  const update = useUpdatePolicy();
  const mutation = policy ? update : create;
  const [draft, setDraft] = useState<PolicyDraft>(() => draftOf(policy ?? base, policy !== null));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const set = <K extends keyof PolicyDraft>(key: K, value: PolicyDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const numberField = (
    key: keyof PolicyDraft,
    label: string,
    min: number,
    max: number,
    hint?: string,
  ) => (
    <Field label={label} htmlFor={`policy-${key}`} error={errors[key]} hint={hint}>
      <Input
        id={`policy-${key}`}
        type="number"
        min={min}
        max={max}
        aria-invalid={errors[key] ? true : undefined}
        value={draft[key] as string}
        onChange={(e) => set(key, e.target.value as never)}
      />
    </Field>
  );

  async function submit() {
    setServerError(null);
    setNotice(null);
    const checks: Record<string, string> = {};
    if (draft.label.trim() === '') checks.label = requiredMessage('a label');
    if (!draft.validFrom) checks.validFrom = requiredMessage('a valid from date');
    const next = fieldsOf(draft);
    let body: Record<string, unknown>;
    if (policy) {
      const before = fieldsOf(draftOf(policy, true));
      const changed = Object.entries(next).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]),
      );
      if (changed.length === 0 && Object.keys(checks).length === 0) {
        setNotice('No changes to save.');
        return;
      }
      body = { ...Object.fromEntries(changed), rowVersion: policy.rowVersion };
    } else {
      body = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null));
    }
    const parsed = policy ? updatePolicySchema.safeParse(body) : createPolicySchema.safeParse(body);
    const found = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged = { ...found, ...checks };
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    setErrors({});
    try {
      if (policy) {
        await update.mutateAsync({ id: policy.id, ...(body as { rowVersion: number }) });
        toast.success('Policy version saved');
      } else {
        await create.mutateAsync(body as Parameters<typeof create.mutateAsync>[0]);
        toast.success('Policy version saved as a draft');
      }
      onClose();
    } catch (e) {
      const message = describeError(e);
      const mapped = toApiError(e).status === 400 ? serverFieldError(message) : null;
      if (mapped) setErrors({ [mapped[0]]: mapped[1] });
      else setServerError(message);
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
        <DialogTitle>
          {policy ? `Edit version ${policy.version}` : 'New policy version'}
        </DialogTitle>
        <DialogDescription>
          A new version is saved as a draft and changes nothing until it is activated. The values
          start from the latest version.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      {notice ? (
        <p role="status" className="text-[13px] text-text-muted">
          {notice}
        </p>
      ) : null}
      <div className="grid max-h-[60vh] gap-4 overflow-y-auto pr-1">
        <Field label="Label" htmlFor="policy-label" error={errors.label}>
          <Input
            id="policy-label"
            autoComplete="off"
            maxLength={200}
            aria-invalid={errors.label ? true : undefined}
            value={draft.label}
            onChange={(e) => set('label', e.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Valid from" htmlFor="policy-validFrom" error={errors.validFrom}>
            <Input
              id="policy-validFrom"
              type="date"
              aria-invalid={errors.validFrom ? true : undefined}
              value={draft.validFrom}
              onChange={(e) => set('validFrom', e.target.value)}
            />
          </Field>
          <Field
            label="Valid to"
            htmlFor="policy-validTo"
            error={errors.validTo}
            hint="Leave empty for open-ended."
          >
            <Input
              id="policy-validTo"
              type="date"
              aria-invalid={errors.validTo ? true : undefined}
              value={draft.validTo}
              onChange={(e) => set('validTo', e.target.value)}
            />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {numberField('graceMinutes', 'Grace minutes', 0, 120)}
          <Field label="Late counted" htmlFor="policy-lateMode">
            <NativeSelect
              id="policy-lateMode"
              value={draft.lateMode}
              onChange={(e) => set('lateMode', e.target.value as Policy['lateMode'])}
            >
              <option value="BEYOND_GRACE">Only the minutes beyond the grace</option>
              <option value="FROM_START">From the start time once past the grace</option>
            </NativeSelect>
          </Field>
        </div>
        <RoundingFields
          idPrefix="policy-late"
          label="Late rounding"
          value={draft.lateRounding}
          onChange={(v) => set('lateRounding', v)}
        />
        <RoundingFields
          idPrefix="policy-undertime"
          label="Undertime rounding"
          value={draft.undertimeRounding}
          onChange={(v) => set('undertimeRounding', v)}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          {numberField('duplicateScanSeconds', 'Duplicate scan window (seconds)', 0, 600)}
          {numberField('minOtMinutes', 'Minimum overtime (minutes)', 0, 240)}
          {numberField('attributionToleranceMinutes', 'Attribution tolerance (minutes)', 30, 480)}
          {numberField('otTailMinutes', 'Overtime tail (minutes)', 0, 960)}
          {numberField('normalDayMinutes', 'Normal day (minutes)', 60, 720)}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Night differential starts" htmlFor="policy-ndStart" error={errors.ndStart}>
            <Input
              id="policy-ndStart"
              type="time"
              aria-invalid={errors.ndStart ? true : undefined}
              value={draft.ndStart}
              onChange={(e) => set('ndStart', e.target.value)}
            />
          </Field>
          <Field label="Night differential ends" htmlFor="policy-ndEnd" error={errors.ndEnd}>
            <Input
              id="policy-ndEnd"
              type="time"
              aria-invalid={errors.ndEnd ? true : undefined}
              value={draft.ndEnd}
              onChange={(e) => set('ndEnd', e.target.value)}
            />
          </Field>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {conflict ? 'Close and reload' : 'Cancel'}
        </Button>
        <Button type="submit" disabled={mutation.isPending || conflict}>
          {policy ? 'Save changes' : 'Save draft'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Create (`policy` null, values copied from `base`) or edit a version that is not yet active. */
export function PolicyDialog({
  open,
  policy,
  base,
  onOpenChange,
}: {
  open: boolean;
  policy: Policy | null;
  base: Policy | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        {open ? (
          <PolicyForm
            key={`${policy?.id ?? 'new'}@${policy?.rowVersion ?? 0}`}
            policy={policy}
            base={base}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
