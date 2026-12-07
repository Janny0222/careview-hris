import { ROLE_CODES, type RoleCode } from '@careview/shared';
import { ChevronDown } from 'lucide-react';
import type { ComponentProps } from 'react';
import { ROLE_LABELS } from '@/lib/roles';
import { cn } from '@/lib/utils';

/** A token-styled native select (keyboard and screen-reader behaviour for free). */
export function NativeSelect({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <div className={cn('relative', className)}>
      <select
        className="h-9 w-full appearance-none rounded-sm border border-input bg-surface py-0 pr-8 pl-2.5 text-sm text-text disabled:opacity-50"
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-text-muted"
      />
    </div>
  );
}

/** Checkbox list of the four role codes, labelled for humans. */
export function RoleCheckboxes({
  value,
  onChange,
  disabled,
  invalid,
  describedBy,
}: {
  value: RoleCode[];
  onChange: (roles: RoleCode[]) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <fieldset
      className="grid gap-2"
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      disabled={disabled}
    >
      <legend className="mb-2 text-sm font-medium">Roles</legend>
      {ROLE_CODES.map((code) => (
        <label key={code} className="flex items-center gap-2.5 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={value.includes(code)}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? ROLE_CODES.filter((c) => c === code || value.includes(c))
                  : value.filter((c) => c !== code),
              )
            }
          />
          {ROLE_LABELS[code]}
        </label>
      ))}
    </fieldset>
  );
}
