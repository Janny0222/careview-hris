import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

/** The numbered steps of an import wizard; `current` is 1-based. */
export function Stepper({ steps, current }: { steps: readonly string[]; current: number }) {
  return (
    <ol aria-label="Import progress" className="mb-6 flex flex-wrap gap-x-2 gap-y-2 text-sm">
      {steps.map((label, i) => {
        const n = i + 1;
        const state = n < current ? 'done' : n === current ? 'current' : 'todo';
        return (
          <li
            key={label}
            aria-current={state === 'current' ? 'step' : undefined}
            className="flex items-center gap-2"
          >
            <span
              className={cn(
                'grid size-6 place-items-center rounded-full border text-xs font-medium',
                state === 'current' && 'border-primary bg-primary text-primary-foreground',
                state === 'done' && 'border-primary text-primary',
                state === 'todo' && 'text-text-muted',
              )}
            >
              {state === 'done' ? <Check aria-hidden="true" className="size-3.5" /> : n}
            </span>
            <span className={cn(state === 'todo' ? 'text-text-muted' : 'font-medium')}>
              {label}
              {state === 'done' ? <span className="sr-only"> (done)</span> : null}
            </span>
            {n < steps.length ? (
              <span aria-hidden="true" className="mx-1 h-px w-6 bg-border" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
