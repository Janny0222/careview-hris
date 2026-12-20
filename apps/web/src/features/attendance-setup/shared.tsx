import type { HolidayType } from '@careview/shared';
import type { LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useEmployees } from '@/features/employees/api';
import { VERSION_CONFLICT_MESSAGE } from '@/features/org/OrgDialogs';
import { useDebounced } from '@/hooks/useDebounced';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';

/** The message for a failed write. A stale row version gets one fixed wording; the rest come from the API. */
export function describeError(error: unknown): string {
  const err = toApiError(error);
  if (err.code === 'VERSION_CONFLICT') return VERSION_CONFLICT_MESSAGE;
  return err.message;
}

/** First message per top-level field of a zod error; issues with no field go under `form`. */
export function fieldErrorsFrom(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : 'form';
    errors[key] ??= issue.message;
  }
  return errors;
}

/** The first error for `field` itself or anything nested under it, e.g. `days.2`. */
export function errorFor(errors: Record<string, string>, field: string): string | undefined {
  return errors[field] ?? Object.entries(errors).find(([k]) => k.startsWith(`${field}.`))?.[1];
}

export function Field({
  label,
  htmlFor,
  error,
  hint,
  className,
  children,
}: {
  label: ReactNode;
  htmlFor: string;
  error?: string | undefined;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('grid content-start gap-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-text-muted">{hint}</p> : null}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A required-field message in the form's wording instead of zod's raw "Invalid input". */
export const requiredMessage = (label: string) => `Enter ${label.toLowerCase()}.`;

/** Confirm a change. Runs `onConfirm`; a rejected promise shows its message and keeps the dialog open. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive = false,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<unknown>;
  children?: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <FormAlert>{error}</FormAlert> : null}
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            disabled={busy}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Search the directory, then pick one employee. Reports the id and a display label. */
export function EmployeePicker({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: string;
  onChange: (employeeId: string) => void;
  error?: string | undefined;
}) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<{ id: string; label: string } | null>(null);
  const debounced = useDebounced(q.trim(), 250);
  const results = useEmployees({ page: 1, pageSize: 10, ...(debounced ? { q: debounced } : {}) });
  const options = results.data?.data ?? [];
  const known = options.some((e) => e.id === value);

  return (
    <div className="grid gap-1.5">
      <Input
        aria-label="Search employees"
        placeholder="Search by name or employee number"
        autoComplete="off"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <NativeSelect
        id={id}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          const chosen = options.find((o) => o.id === e.target.value);
          setPicked(
            chosen ? { id: chosen.id, label: `${chosen.employeeNo} ${chosen.name}` } : null,
          );
          onChange(e.target.value);
        }}
      >
        <option value="">Select an employee</option>
        {!known && picked && picked.id === value ? (
          <option value={picked.id}>{picked.label}</option>
        ) : null}
        {options.map((e) => (
          <option key={e.id} value={e.id}>
            {e.employeeNo} {e.name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

export const HOLIDAY_TYPE_LABELS: Record<HolidayType, string> = {
  REGULAR: 'Regular',
  SPECIAL_NON_WORKING: 'Special non-working',
  SPECIAL_WORKING: 'Special working',
  LOCAL: 'Local',
  COMPANY: 'Company',
};

/** Holiday tone is the teal "progress" status of doc 09 §2.2; the type is told by the label. */
export function HolidayTypeBadge({ type }: { type: HolidayType }) {
  const national =
    type === 'REGULAR' || type === 'SPECIAL_NON_WORKING' || type === 'SPECIAL_WORKING';
  return (
    <Badge
      variant="outline"
      className={cn(
        national
          ? 'border-transparent bg-teal-soft text-teal-text'
          : 'border-line-strong text-text-muted',
      )}
    >
      {HOLIDAY_TYPE_LABELS[type]}
    </Badge>
  );
}

/** The semantic status tones of doc 09 section 2.2. */
export type StatusTone =
  'neutral' | 'info' | 'progress' | 'success' | 'warning' | 'danger' | 'locked';

const TONE_CLASS: Record<StatusTone, string> = {
  neutral: 'border-dashed border-line-strong text-text-muted',
  info: 'border-transparent bg-primary-soft text-primary-text',
  progress: 'border-transparent bg-teal-soft text-teal-text',
  success: 'border-transparent bg-success-soft text-success-text',
  warning: 'border-transparent bg-warning-soft text-warning-text',
  danger: 'border-transparent bg-danger-soft text-danger-text',
  locked: 'border-dashed border-line-strong bg-surface-2 text-text-muted',
};

export function StatusBadge({
  tone,
  icon: Icon,
  children,
}: {
  tone: StatusTone;
  /** A status is never colour alone: the icon (doc 09 section 2.2) backs the tone. */
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <Badge variant="outline" className={cn(TONE_CLASS[tone])}>
      {Icon ? <Icon aria-hidden="true" /> : null}
      {children}
    </Badge>
  );
}

/** "HH:mm" minutes-of-day, or null when empty or malformed. */
export function toMinutes(time: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export const emptyToNull = (s: string): string | null => (s.trim() === '' ? null : s.trim());
