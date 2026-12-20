import {
  activatePayRuleSchema,
  createPayRuleSchema,
  HOLIDAY_PAY_DAY_TYPES,
  holidayPayRulesSchema,
  updatePayRuleSchema,
  type HolidayPayRules,
} from '@careview/validation';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormAlert } from '@/components/app/common';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toApiError } from '@/services/http';
import { useActivatePayRule, useCreatePayRule, useUpdatePayRule, type PayRule } from './api';
import { describeError, emptyToNull, Field, fieldErrorsFrom, requiredMessage } from './shared';

type DayType = (typeof HOLIDAY_PAY_DAY_TYPES)[number];

export const DAY_TYPE_LABELS: Record<DayType, string> = {
  ORDINARY: 'Ordinary day',
  REST_DAY: 'Rest day',
  SPECIAL_NON_WORKING: 'Special non-working holiday',
  SPECIAL_NON_WORKING_REST_DAY: 'Special non-working holiday on a rest day',
  REGULAR: 'Regular holiday',
  REGULAR_REST_DAY: 'Regular holiday on a rest day',
  DOUBLE_REGULAR: 'Double regular holiday',
  DOUBLE_REGULAR_REST_DAY: 'Double regular holiday on a rest day',
  SPECIAL_WORKING: 'Special working holiday',
};

const COLUMNS = [
  { key: 'worked', label: 'worked' },
  { key: 'notWorked', label: 'not worked' },
  { key: 'ot', label: 'overtime' },
  { key: 'ndPremium', label: 'night differential' },
] as const;
type ColumnKey = (typeof COLUMNS)[number]['key'];

/** Multipliers as the form holds them: text, a blank "not worked" meaning no rule for that case. */
type RulesDraft = Record<DayType, Record<ColumnKey, string>>;

const blankDraft = (): RulesDraft =>
  Object.fromEntries(
    HOLIDAY_PAY_DAY_TYPES.map((d) => [d, { worked: '', notWorked: '', ot: '', ndPremium: '' }]),
  ) as RulesDraft;

function draftOfRules(rules: HolidayPayRules | null): RulesDraft {
  if (!rules) return blankDraft();
  return Object.fromEntries(
    HOLIDAY_PAY_DAY_TYPES.map((d) => [d, { ...rules[d], notWorked: rules[d].notWorked ?? '' }]),
  ) as RulesDraft;
}

function rulesOfDraft(draft: RulesDraft): Record<string, Record<string, string | null>> {
  return Object.fromEntries(
    HOLIDAY_PAY_DAY_TYPES.map((d) => [
      d,
      {
        worked: draft[d].worked.trim(),
        notWorked: emptyToNull(draft[d].notWorked),
        ot: draft[d].ot.trim(),
        ndPremium: draft[d].ndPremium.trim(),
      },
    ]),
  );
}

/** Create a draft (`rule` null, grid copied from `base`) or edit an existing draft. */
function RuleEditorForm({
  rule,
  base,
  onClose,
}: {
  rule: PayRule | null;
  base: PayRule | null;
  onClose: () => void;
}) {
  const create = useCreatePayRule();
  const update = useUpdatePayRule();
  const mutation = rule ? update : create;
  const [validFrom, setValidFrom] = useState(rule?.validFrom ?? '');
  const [validTo, setValidTo] = useState(rule?.validTo ?? '');
  const [source, setSource] = useState(rule?.sourceReference ?? '');
  const [grid, setGrid] = useState<RulesDraft>(() => draftOfRules((rule ?? base)?.rules ?? null));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  async function submit() {
    setServerError(null);
    setNotice(null);
    const checks: Record<string, string> = {};
    if (!validFrom) checks.validFrom = requiredMessage('a valid from date');
    if (source.trim() === '') checks.sourceReference = requiredMessage('a source reference');
    const rules = rulesOfDraft(grid);
    const gridCheck = holidayPayRulesSchema.safeParse(rules);
    const gridErrors = gridCheck.success ? {} : fieldErrorsFrom(gridCheck.error.issues);

    let body: Record<string, unknown>;
    if (rule) {
      const rulesChanged =
        JSON.stringify(rules) !== JSON.stringify(rulesOfDraft(draftOfRules(rule.rules)));
      body = {
        ...(validFrom !== rule.validFrom ? { validFrom } : {}),
        ...(validTo !== (rule.validTo ?? '') ? { validTo: validTo || null } : {}),
        ...(source.trim() !== rule.sourceReference ? { sourceReference: source.trim() } : {}),
        ...(rulesChanged ? { rules } : {}),
      };
      if (
        Object.keys(body).length === 0 &&
        Object.keys(checks).length === 0 &&
        !Object.keys(gridErrors).length
      ) {
        setNotice('No changes to save.');
        return;
      }
      body.rowVersion = rule.rowVersion;
    } else {
      body = { validFrom, ...(validTo ? { validTo } : {}), rules, sourceReference: source.trim() };
    }
    const parsed = rule ? updatePayRuleSchema.safeParse(body) : createPayRuleSchema.safeParse(body);
    // Grid problems are reported per cell from the grid check; the rest from the request schema.
    const found = parsed.success
      ? {}
      : fieldErrorsFrom(parsed.error.issues.filter((i) => i.path[0] !== 'rules'));
    const merged = { ...found, ...checks };
    if (Object.keys(merged).length > 0 || Object.keys(gridErrors).length > 0) {
      setErrors({
        ...merged,
        ...Object.fromEntries(Object.entries(gridErrors).map(([k, v]) => [`rules.${k}`, v])),
      });
      return;
    }
    setErrors({});
    try {
      if (rule) {
        await update.mutateAsync({ id: rule.id, ...(body as { rowVersion: number }) });
        toast.success('Draft saved');
      } else {
        await create.mutateAsync(body as Parameters<typeof create.mutateAsync>[0]);
        toast.success('Draft created');
      }
      onClose();
    } catch (e) {
      setServerError(describeError(e));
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
        <DialogTitle>{rule ? `Edit draft version ${rule.version}` : 'New draft'}</DialogTitle>
        <DialogDescription>
          Multipliers are decimal strings such as 1.30. A draft changes nothing until someone else
          activates it. Leave "not worked" empty where the day has no such rule.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      {notice ? (
        <p role="status" className="text-[13px] text-text-muted">
          {notice}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Valid from" htmlFor="rule-from" error={errors.validFrom}>
          <Input
            id="rule-from"
            type="date"
            aria-invalid={errors.validFrom ? true : undefined}
            value={validFrom}
            onChange={(e) => setValidFrom(e.target.value)}
          />
        </Field>
        <Field
          label="Valid to"
          htmlFor="rule-to"
          error={errors.validTo}
          hint="Leave empty for open-ended."
        >
          <Input
            id="rule-to"
            type="date"
            aria-invalid={errors.validTo ? true : undefined}
            value={validTo}
            onChange={(e) => setValidTo(e.target.value)}
          />
        </Field>
      </div>
      <Field
        label="Source reference"
        htmlFor="rule-source"
        error={errors.sourceReference}
        hint="The issuance these multipliers come from. Say NOT VALIDATED if it has not been checked."
      >
        <Input
          id="rule-source"
          autoComplete="off"
          maxLength={500}
          aria-invalid={errors.sourceReference ? true : undefined}
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
      </Field>
      <div className="max-h-[40vh] overflow-auto rounded-md border">
        <table className="w-full text-[13px]">
          <thead className="bg-surface-2 text-left">
            <tr>
              <th scope="col" className="px-2 py-1.5 font-medium">
                Day type
              </th>
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" className="px-2 py-1.5 font-medium capitalize">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {HOLIDAY_PAY_DAY_TYPES.map((d) => (
              <tr key={d} className="border-t align-top">
                <th scope="row" className="px-2 py-1.5 text-left font-normal">
                  {DAY_TYPE_LABELS[d]}
                </th>
                {COLUMNS.map((c) => {
                  const error = errors[`rules.${d}.${c.key}`];
                  return (
                    <td key={c.key} className="px-2 py-1">
                      <Input
                        className="mono w-20"
                        inputMode="decimal"
                        autoComplete="off"
                        aria-label={`${DAY_TYPE_LABELS[d]} ${c.label}`}
                        aria-invalid={error ? true : undefined}
                        value={grid[d][c.key]}
                        onChange={(e) =>
                          setGrid((g) => ({ ...g, [d]: { ...g[d], [c.key]: e.target.value } }))
                        }
                      />
                      {error ? (
                        <p role="alert" className="mt-1 max-w-28 text-xs text-destructive">
                          {error}
                        </p>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {conflict ? 'Close and reload' : 'Cancel'}
        </Button>
        <Button type="submit" disabled={mutation.isPending || conflict}>
          Save draft
        </Button>
      </DialogFooter>
    </form>
  );
}

export function PayRuleEditorDialog({
  open,
  rule,
  base,
  onOpenChange,
}: {
  open: boolean;
  rule: PayRule | null;
  base: PayRule | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        {open ? (
          <RuleEditorForm
            key={`${rule?.id ?? 'new'}@${rule?.rowVersion ?? 0}`}
            rule={rule}
            base={base}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const SAME_AUTHOR_MESSAGE =
  'A holiday pay rule must be activated by someone who neither created nor edited it.';

function ActivateForm({ rule, onClose }: { rule: PayRule; onClose: () => void }) {
  const activate = useActivatePayRule();
  const [source, setSource] = useState('');
  const [verified, setVerified] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  async function submit() {
    setServerError(null);
    const trimmed = source.trim();
    const checks: Record<string, string> = {};
    if (trimmed === '') checks.sourceReference = 'Enter the source you validated against.';
    else if (trimmed.length < 10)
      checks.sourceReference = 'The source reference needs at least 10 characters.';
    else if (/not validated/i.test(trimmed)) {
      checks.sourceReference = 'The source reference must not say NOT VALIDATED';
    } else if (trimmed === rule.sourceReference.trim()) {
      checks.sourceReference = 'Use the issuance you validated against, not the stored reference.';
    }
    if (!verified)
      checks.verifiedAgainstSource = 'Confirm you checked the multipliers against that source.';
    const body = {
      sourceReference: trimmed,
      verifiedAgainstSource: true as const,
      rowVersion: rule.rowVersion,
    };
    if (Object.keys(checks).length === 0) {
      const parsed = activatePayRuleSchema.safeParse(body);
      if (!parsed.success) {
        setErrors(fieldErrorsFrom(parsed.error.issues));
        return;
      }
    }
    if (Object.keys(checks).length > 0) {
      setErrors(checks);
      return;
    }
    setErrors({});
    try {
      await activate.mutateAsync({ id: rule.id, ...body });
      toast.success(`Holiday pay rule version ${rule.version} is active`);
      onClose();
    } catch (e) {
      setServerError(toApiError(e).code === 'SAME_AUTHOR' ? SAME_AUTHOR_MESSAGE : describeError(e));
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
      <DialogHeader>
        <DialogTitle>Activate version {rule.version}</DialogTitle>
        <DialogDescription>
          Activation is the second pair of eyes on a statutory table. Check every multiplier against
          the issuance, then record it here. The version governs pay from its valid from date.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      <Field
        label="Source reference"
        htmlFor="activate-source"
        error={errors.sourceReference}
        hint="At least 10 characters, different from the stored reference."
      >
        <Input
          id="activate-source"
          autoComplete="off"
          maxLength={500}
          aria-invalid={errors.sourceReference ? true : undefined}
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
      </Field>
      <div className="grid gap-1.5">
        <div className="flex items-start gap-2">
          <Checkbox
            id="activate-verified"
            checked={verified}
            onCheckedChange={(c) => setVerified(c === true)}
          />
          <Label htmlFor="activate-verified" className="leading-5">
            I checked every multiplier in this version against the source above.
          </Label>
        </div>
        {errors.verifiedAgainstSource ? (
          <p role="alert" className="text-[13px] text-destructive">
            {errors.verifiedAgainstSource}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={activate.isPending}>
          Activate rule
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ActivatePayRuleDialog({
  rule,
  onOpenChange,
}: {
  rule: PayRule | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={!!rule} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {rule ? (
          <ActivateForm key={rule.id} rule={rule} onClose={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
