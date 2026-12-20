import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge, toMinutes } from './shared';

/** One schedule or override day as the form holds it (numbers stay text until submit). */
export interface DayDraft {
  isRestDay: boolean;
  startTime: string;
  endTime: string;
  breakMinutes: string;
  breakPaid: boolean;
  breakStart: string;
  expectedMinutes: string;
  /** Once the user types expected minutes, the suggestion stops overwriting them. */
  expectedTouched: boolean;
  flexCoreStart: string;
  flexCoreEnd: string;
}

/** The stored shape of a day, for both a schedule day and an override. */
interface StoredDay {
  isRestDay: boolean;
  startTime: string | null;
  endTime: string | null;
  breakMinutes: number;
  breakPaid: boolean;
  breakStart: string | null;
  expectedMinutes: number;
  flexCoreStart?: string | null;
  flexCoreEnd?: string | null;
}

/** Minutes between start and end, an end not after the start meaning the next day, less an unpaid break. */
export function suggestMinutes(
  start: string,
  end: string,
  breakMinutes: string,
  breakPaid: boolean,
): number | null {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s === null || e === null) return null;
  const span = e > s ? e - s : e + 1440 - s;
  const unpaid = breakPaid ? 0 : Number(breakMinutes) || 0;
  return Math.max(0, span - unpaid);
}

export const isOvernight = (d: Pick<DayDraft, 'isRestDay' | 'startTime' | 'endTime'>): boolean => {
  const s = toMinutes(d.startTime);
  const e = toMinutes(d.endTime);
  return !d.isRestDay && s !== null && e !== null && e <= s;
};

export function workdayDraft(): DayDraft {
  return {
    isRestDay: false,
    startTime: '09:00',
    endTime: '18:00',
    breakMinutes: '60',
    breakPaid: false,
    breakStart: '12:00',
    expectedMinutes: '480',
    expectedTouched: false,
    flexCoreStart: '',
    flexCoreEnd: '',
  };
}

export const restDraft = (): DayDraft => ({
  ...workdayDraft(),
  isRestDay: true,
  startTime: '',
  endTime: '',
  breakMinutes: '0',
  breakStart: '',
  expectedMinutes: '0',
});

export function draftFromStored(day: StoredDay): DayDraft {
  if (day.isRestDay) return restDraft();
  const draft: DayDraft = {
    isRestDay: false,
    startTime: day.startTime ?? '',
    endTime: day.endTime ?? '',
    breakMinutes: String(day.breakMinutes),
    breakPaid: day.breakPaid,
    breakStart: day.breakStart ?? '',
    expectedMinutes: String(day.expectedMinutes),
    expectedTouched: false,
    flexCoreStart: day.flexCoreStart ?? '',
    flexCoreEnd: day.flexCoreEnd ?? '',
  };
  // A stored value that differs from the suggestion was set by hand; keep it through time edits.
  const suggested = suggestMinutes(
    draft.startTime,
    draft.endTime,
    draft.breakMinutes,
    draft.breakPaid,
  );
  draft.expectedTouched = suggested !== day.expectedMinutes;
  return draft;
}

/** The API day fields. A rest day carries nothing else (the API rejects extra fields on one). */
export function dayFields(d: DayDraft, flexible: boolean): Record<string, unknown> {
  if (d.isRestDay) return { isRestDay: true };
  const empty = (s: string) => (s.trim() === '' ? null : s.trim());
  return {
    isRestDay: false,
    startTime: empty(d.startTime),
    endTime: empty(d.endTime),
    breakMinutes: d.breakMinutes.trim() === '' ? 0 : Number(d.breakMinutes),
    breakPaid: d.breakPaid,
    breakStart: empty(d.breakStart),
    expectedMinutes: d.expectedMinutes.trim() === '' ? Number.NaN : Number(d.expectedMinutes),
    ...(flexible
      ? { flexCoreStart: empty(d.flexCoreStart), flexCoreEnd: empty(d.flexCoreEnd) }
      : {}),
  };
}

/**
 * Edits one day. `name` prefixes the control labels ("Mon start"); an empty name gives plain
 * labels for a single-day form (an override).
 */
export function DayEditor({
  name,
  draft,
  onChange,
  flexible = false,
}: {
  name: string;
  draft: DayDraft;
  onChange: (next: DayDraft) => void;
  flexible?: boolean;
}) {
  const label = (text: string) =>
    name ? `${name} ${text}` : text.charAt(0).toUpperCase() + text.slice(1);
  const id = (text: string) => `day-${name || 'single'}-${text}`.replace(/\s+/g, '-');

  /** A change that also re-suggests the expected minutes unless they were typed by hand. */
  function edit(patch: Partial<DayDraft>) {
    const next = { ...draft, ...patch };
    if (!next.isRestDay && !next.expectedTouched) {
      const suggested = suggestMinutes(
        next.startTime,
        next.endTime,
        next.breakMinutes,
        next.breakPaid,
      );
      if (suggested !== null) next.expectedMinutes = String(suggested);
    }
    onChange(next);
  }

  const timeInput = (
    field: 'startTime' | 'endTime' | 'breakStart' | 'flexCoreStart' | 'flexCoreEnd',
    text: string,
  ) => (
    <Input
      id={id(text)}
      type="time"
      aria-label={label(text)}
      value={draft[field]}
      onChange={(e) => edit({ [field]: e.target.value })}
    />
  );

  return (
    <div
      role="group"
      aria-label={name || 'Day'}
      className="grid gap-2 rounded-md border bg-card p-3 sm:grid-cols-[5.5rem_1fr]"
    >
      <div className="flex items-start gap-3 sm:flex-col">
        {name ? <span className="font-medium">{name}</span> : null}
        <div className="flex items-center gap-2">
          <Checkbox
            id={id('rest')}
            aria-label={label('rest day')}
            checked={draft.isRestDay}
            onCheckedChange={(c) => edit({ isRestDay: c === true })}
          />
          <Label htmlFor={id('rest')} className="text-[13px] font-normal">
            Rest day
          </Label>
        </div>
      </div>
      {draft.isRestDay ? (
        <p className="self-center text-[13px] text-text-muted">No work scheduled.</p>
      ) : (
        <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-4">
          <div className="grid gap-1">
            <span className="text-xs text-text-muted">Start</span>
            {timeInput('startTime', 'start')}
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-text-muted">End</span>
            {timeInput('endTime', 'end')}
            {isOvernight(draft) ? <StatusBadge tone="warning">Overnight</StatusBadge> : null}
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-text-muted">Break (min)</span>
            <Input
              type="number"
              min={0}
              max={240}
              aria-label={label('break (minutes)')}
              value={draft.breakMinutes}
              onChange={(e) => edit({ breakMinutes: e.target.value })}
            />
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-text-muted">Break starts</span>
            {timeInput('breakStart', 'break starts')}
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id={id('break-paid')}
              aria-label={label('break paid')}
              checked={draft.breakPaid}
              onCheckedChange={(c) => edit({ breakPaid: c === true })}
            />
            <Label htmlFor={id('break-paid')} className="text-[13px] font-normal">
              Paid break
            </Label>
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-text-muted">Expected (min)</span>
            <Input
              type="number"
              min={0}
              max={960}
              aria-label={label('expected minutes')}
              value={draft.expectedMinutes}
              onChange={(e) =>
                onChange({ ...draft, expectedMinutes: e.target.value, expectedTouched: true })
              }
            />
          </div>
          {flexible ? (
            <>
              <div className="grid gap-1">
                <span className="text-xs text-text-muted">Core start</span>
                {timeInput('flexCoreStart', 'core start')}
              </div>
              <div className="grid gap-1">
                <span className="text-xs text-text-muted">Core end</span>
                {timeInput('flexCoreEnd', 'core end')}
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
