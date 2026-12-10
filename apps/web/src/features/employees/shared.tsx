import { EMPLOYEE_STATUSES, type EmployeeStatus } from '@careview/shared';
import { useState, type FormEvent, type ReactNode } from 'react';
import type { ZodError } from 'zod';
import { FormAlert } from '@/components/app/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';

export const STATUS_LABELS: Record<EmployeeStatus, string> = {
  ACTIVE: 'Active',
  ON_LEAVE: 'On leave',
  SUSPENDED: 'Suspended',
  RESIGNED: 'Resigned',
  TERMINATED: 'Terminated',
  RETIRED: 'Retired',
  INACTIVE: 'Inactive',
};

export const STATUS_OPTIONS = EMPLOYEE_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] }));

const STATUS_TONE: Partial<Record<EmployeeStatus, string>> = {
  ACTIVE: 'border-transparent bg-success-soft text-success-text',
  ON_LEAVE: 'border-transparent bg-warning-soft text-warning-text',
  SUSPENDED: 'border-transparent bg-warning-soft text-warning-text',
};

export function EmployeeStatusBadge({ status }: { status: EmployeeStatus | null }) {
  if (!status) return <span className="text-text-faint">None</span>;
  return (
    <Badge
      variant="outline"
      className={cn(STATUS_TONE[status] ?? 'border-dashed border-line-strong text-text-muted')}
    >
      {STATUS_LABELS[status]}
    </Badge>
  );
}

export const VERSION_CONFLICT_MESSAGE = 'Someone else changed this. Reload to see the latest.';

export const EFFECTIVE_DATE_MESSAGE =
  'That date is earlier than the latest change on record. Pick that date or a later one. Using the same date corrects the latest entry.';

/** The message for a failed save: the effective-dating and version rules are spelled out. */
export function describeEmployeeError(error: unknown): string {
  const err = toApiError(error);
  if (err.code === 'EFFECTIVE_DATE_CONFLICT') return EFFECTIVE_DATE_MESSAGE;
  if (err.code === 'VERSION_CONFLICT') return VERSION_CONFLICT_MESSAGE;
  return err.message;
}

export type FieldErrors = Record<string, string>;

/** First message per top-level field of a zod error. A reason that is too short gets a plain hint. */
export function fieldErrors(error: ZodError, labels: Record<string, string> = {}): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? 'form');
    if (out[key]) continue;
    if (key === 'reason') {
      out[key] = 'Give a reason of at least 10 characters. It is kept in the audit log.';
    } else if (issue.code === 'invalid_type' || issue.message.startsWith('Too small')) {
      out[key] = `Enter ${(labels[key] ?? 'a value').toLowerCase()}.`;
    } else {
      out[key] = issue.message;
    }
  }
  return out;
}

/** A labelled control with an inline error. `children` receives the props the control needs. */
export function Field({
  id,
  label,
  error,
  hint,
  className,
  children,
}: {
  id: string;
  label: string;
  error?: string | undefined;
  hint?: ReactNode;
  className?: string;
  children: (props: {
    id: string;
    'aria-invalid'?: true;
    'aria-describedby'?: string;
  }) => ReactNode;
}) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cn('grid gap-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        ...(error ? { 'aria-invalid': true as const } : {}),
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
      })}
      {hint && !error ? (
        <p id={`${id}-hint`} className="text-[13px] text-text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A dialog whose body is a form. The form is mounted only while open, so it starts fresh every
 * time. `onSubmit` returns once the work is done (the dialog then closes) and throws to stay
 * open with the error shown.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  size = 'sm:max-w-md',
  error,
  onReload,
  pending,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  submitLabel: string;
  size?: string;
  /** A server error to show above the fields. */
  error?: unknown;
  /** When the error is a stale version, offers Reload. */
  onReload?: () => void;
  pending?: boolean;
  onSubmit: () => void | Promise<void>;
  children: ReactNode;
}) {
  const [submitting, setSubmitting] = useState(false);
  const conflict = !!error && toApiError(error).code === 'VERSION_CONFLICT';

  async function handle(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSubmit();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn('max-h-[90svh] overflow-y-auto', size)}>
        <form noValidate className="grid gap-4" onSubmit={(e) => void handle(e)}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          {error ? (
            <div className="grid gap-2">
              <FormAlert>{describeEmployeeError(error)}</FormAlert>
              {conflict && onReload ? (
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
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || pending || conflict}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A definition-list row for read-only values. */
export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-[13px] text-text-muted">{label}</dt>
      <dd className="min-w-0 break-words">
        {children ?? <span className="text-text-faint">None</span>}
      </dd>
    </div>
  );
}

export const none = <span className="text-text-faint">None</span>;
export const orNone = (v: string | null | undefined) => v || none;
