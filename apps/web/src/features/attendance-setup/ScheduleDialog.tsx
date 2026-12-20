import { SHIFT_TYPES, type ShiftType } from '@careview/shared';
import { createScheduleSchema, updateScheduleSchema } from '@careview/validation';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormAlert, InlineLoader } from '@/components/app/common';
import { NativeSelect } from '@/components/app/fields';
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
import {
  useCreateSchedule,
  useSchedule,
  useUpdateSchedule,
  type Schedule,
  type ScheduleDay,
} from './api';
import {
  DayEditor,
  dayFields,
  draftFromStored,
  restDraft,
  workdayDraft,
  type DayDraft,
} from './DayEditor';
import { describeError, errorFor, Field, fieldErrorsFrom, requiredMessage } from './shared';

export const SHIFT_TYPE_LABELS: Record<ShiftType, string> = {
  FIXED: 'Fixed',
  FLEXIBLE: 'Flexible',
  ROTATING: 'Rotating',
};

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const MAX_ROTATION_DAYS = 31;

/** Monday to Friday worked, the weekend off: the usual starting point. */
const defaultWeek = (): DayDraft[] =>
  WEEKDAYS.map((_, i) => (i < 5 ? workdayDraft() : restDraft()));

const rotationCount = (text: string): number => {
  const n = Math.trunc(Number(text));
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), MAX_ROTATION_DAYS) : 0;
};

/** Always every day key: a missing day is rejected by the API, never read as a rest day. */
function buildDays(drafts: DayDraft[], flexible: boolean) {
  return drafts.map((d, i) => ({ dayKey: i + 1, ...dayFields(d, flexible) }));
}

function ScheduleForm({
  schedule,
  days,
  onClose,
}: {
  schedule: Schedule | null;
  days: ScheduleDay[] | null;
  onClose: () => void;
}) {
  const create = useCreateSchedule();
  const update = useUpdateSchedule(schedule?.id ?? '');
  const mutation = schedule ? update : create;
  const editing = schedule !== null;

  const [code, setCode] = useState(schedule?.code ?? '');
  const [name, setName] = useState(schedule?.name ?? '');
  const [shiftType, setShiftType] = useState<ShiftType>(schedule?.shiftType ?? 'FIXED');
  const [rotationLength, setRotationLength] = useState(String(schedule?.rotationLengthDays ?? 7));
  const [otEligible, setOtEligible] = useState(schedule?.otEligible ?? true);
  const [ndEligible, setNdEligible] = useState(schedule?.ndEligible ?? true);
  const [drafts, setDrafts] = useState<DayDraft[]>(() => {
    if (days) return [...days].sort((a, b) => a.dayKey - b.dayKey).map(draftFromStored);
    return defaultWeek();
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const rotating = shiftType === 'ROTATING';
  const count = rotating ? rotationCount(rotationLength) : 7;
  // Rows beyond what was edited start as workdays; the list is trimmed to the count on submit.
  const rows = Array.from({ length: count }, (_, i) => drafts[i] ?? workdayDraft());
  const labelOf = (i: number) => (rotating ? `Day ${i + 1}` : WEEKDAYS[i]!);

  function changeShiftType(next: ShiftType) {
    setShiftType(next);
    // Weekday rows and rotation rows are different shapes: start the new kind from its default.
    setDrafts(next === 'ROTATING' ? [] : defaultWeek());
  }

  function setRow(i: number, next: DayDraft) {
    setDrafts(rows.map((d, j) => (j === i ? next : d)));
  }

  async function submit() {
    setServerError(null);
    const flexible = shiftType === 'FLEXIBLE';
    const dayList = buildDays(rows, flexible);
    const checks: Record<string, string> = {};
    if (!editing && code.trim() === '') checks.code = requiredMessage('a code');
    if (name.trim() === '') checks.name = requiredMessage('a name');
    if (rotating && count < 1) checks.rotationLengthDays = 'Enter a rotation length from 1 to 31.';

    const body = editing
      ? { name, otEligible, ndEligible, days: dayList, version: schedule.version }
      : {
          code,
          name,
          shiftType,
          ...(rotating ? { rotationLengthDays: count } : {}),
          otEligible,
          ndEligible,
          days: dayList,
        };
    const parsed = editing
      ? updateScheduleSchema.safeParse(body)
      : createScheduleSchema.safeParse(body);
    const found = parsed.success ? {} : fieldErrorsFrom(parsed.error.issues);
    const merged = { ...found, ...checks };
    if (Object.keys(merged).length > 0) {
      setErrors(merged);
      return;
    }
    setErrors({});
    try {
      if (editing) {
        await update.mutateAsync(body as Parameters<typeof update.mutateAsync>[0]);
      } else {
        await create.mutateAsync(body as Parameters<typeof create.mutateAsync>[0]);
      }
      toast.success(editing ? 'Schedule saved' : 'Schedule created');
      onClose();
    } catch (e) {
      const err = toApiError(e);
      if (err.code === 'CONFLICT' && !editing) setErrors({ code: err.message });
      else setServerError(describeError(e));
    }
  }

  const dayProblems = Object.entries(errors)
    .filter(([key]) => key === 'days' || key.startsWith('days.'))
    .map(([key, message]) => {
      const index = Number(key.split('.')[1]);
      return Number.isInteger(index) ? `${labelOf(index)}: ${message}` : message;
    });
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
        <DialogTitle>{editing ? `Edit ${schedule.code}` : 'New schedule'}</DialogTitle>
        <DialogDescription>
          Every day is listed, rest days included. Times are Manila time. Expected minutes follow
          the times less an unpaid break until you edit them.
        </DialogDescription>
      </DialogHeader>
      {serverError ? <FormAlert>{serverError}</FormAlert> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Code" htmlFor="schedule-code" error={errors.code}>
          <Input
            id="schedule-code"
            autoComplete="off"
            maxLength={40}
            disabled={editing}
            aria-invalid={errors.code ? true : undefined}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <Field label="Name" htmlFor="schedule-name" error={errors.name}>
          <Input
            id="schedule-name"
            autoComplete="off"
            maxLength={120}
            aria-invalid={errors.name ? true : undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Shift type" htmlFor="schedule-type" error={errors.shiftType}>
          <NativeSelect
            id="schedule-type"
            value={shiftType}
            disabled={editing}
            onChange={(e) => changeShiftType(e.target.value as ShiftType)}
          >
            {SHIFT_TYPES.map((t) => (
              <option key={t} value={t}>
                {SHIFT_TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {rotating ? (
          <Field
            label="Rotation length (days)"
            htmlFor="schedule-rotation"
            error={errors.rotationLengthDays}
          >
            <Input
              id="schedule-rotation"
              type="number"
              min={1}
              max={MAX_ROTATION_DAYS}
              disabled={editing}
              aria-invalid={errors.rotationLengthDays ? true : undefined}
              value={rotationLength}
              onChange={(e) => setRotationLength(e.target.value)}
            />
          </Field>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <div className="flex items-center gap-2">
          <Checkbox
            id="schedule-ot"
            checked={otEligible}
            onCheckedChange={(c) => setOtEligible(c === true)}
          />
          <Label htmlFor="schedule-ot">Overtime eligible</Label>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id="schedule-nd"
            checked={ndEligible}
            onCheckedChange={(c) => setNdEligible(c === true)}
          />
          <Label htmlFor="schedule-nd">Night differential eligible</Label>
        </div>
      </div>
      {dayProblems.length > 0 ? (
        <FormAlert>
          <ul className="list-disc pl-4">
            {[...new Set(dayProblems)].map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </FormAlert>
      ) : null}
      <div className="grid max-h-[46vh] gap-2 overflow-y-auto pr-1">
        {rows.map((d, i) => (
          <DayEditor
            key={`${shiftType}-${i}`}
            name={labelOf(i)}
            draft={d}
            flexible={shiftType === 'FLEXIBLE'}
            onChange={(next) => setRow(i, next)}
          />
        ))}
      </div>
      {errorFor(errors, 'form') ? <FormAlert>{errors.form}</FormAlert> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {conflict ? 'Close and reload' : 'Cancel'}
        </Button>
        <Button type="submit" disabled={mutation.isPending || conflict}>
          {editing ? 'Save changes' : 'Create schedule'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The editing form needs the schedule's days, which the list does not carry. */
function EditLoader({ schedule, onClose }: { schedule: Schedule; onClose: () => void }) {
  const full = useSchedule(schedule.id);
  if (full.isPending) return <InlineLoader label="Loading schedule" />;
  if (full.isError || !full.data) return <FormAlert>{describeError(full.error)}</FormAlert>;
  return (
    <ScheduleForm
      key={`${full.data.id}@${full.data.version}`}
      schedule={full.data}
      days={full.data.days ?? []}
      onClose={onClose}
    />
  );
}

/** Create (`schedule` null) or edit one schedule. */
export function ScheduleDialog({
  open,
  schedule,
  onOpenChange,
}: {
  open: boolean;
  schedule: Schedule | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        {open ? (
          schedule ? (
            <EditLoader schedule={schedule} onClose={() => onOpenChange(false)} />
          ) : (
            <ScheduleForm schedule={null} days={null} onClose={() => onOpenChange(false)} />
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
