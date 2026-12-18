import { CalendarHeart, ChevronLeft, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import type { AttendanceRecord, ShiftInstance } from '@/features/attendance/api';
import { useOwnCorrections } from '@/features/attendance/corrections-api';
import {
  AttendanceStatusBadge,
  FLAG_SPECS,
  FlagChips,
  headlineFlag,
  hoursMinutes,
  LockedBadge,
  time12,
} from '@/features/attendance/labels';
import { isMonth, monthBounds, shiftMonth } from '@/features/attendance/shared';
import type { Holiday } from '@/features/attendance-setup/api';
import { formatDate, todayManila } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toApiError } from '@/services/http';
import { useOwnHolidays, useOwnRecords, useOwnSchedule } from './api';
import { MyCorrectionDialog } from './MyCorrectionDialog';
import { MyCorrectionsList } from './MyCorrectionsList';

export const UNLINKED = 'Your account is not linked to an employee record yet.';

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const MONTH_FORMAT = new Intl.DateTimeFormat('en-PH', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function shiftText(shift: ShiftInstance | null | undefined): string {
  if (!shift) return 'No schedule';
  const { day } = shift;
  if (day.isRestDay) return 'Rest day';
  const times = `${time12(day.startTime)} to ${time12(day.endTime)}${day.crossesMidnight ? ' (next day)' : ''}`;
  const brk = day.breakMinutes ? `, ${day.breakMinutes} min break` : '';
  return `${times}${brk}`;
}

/** What a day cell says, for screen readers and the label: the record first, then the holiday. */
function dayLabel(
  date: string,
  record: AttendanceRecord | undefined,
  holidays: Holiday[],
  shift: ShiftInstance | null | undefined,
): string {
  if (record) {
    const head = headlineFlag(record);
    const times =
      record.firstIn || record.lastOut
        ? `, ${time12(record.firstIn) || '--'} to ${time12(record.lastOut) || '--'}`
        : '';
    return `${formatDate(date)}: ${head ? FLAG_SPECS[head].label : 'Recorded'}${times}`;
  }
  if (holidays[0]) return `${formatDate(date)}: ${holidays[0].name}`;
  if (shift?.day.isRestDay) return `${formatDate(date)}: Rest day`;
  return `${formatDate(date)}: No record`;
}

function DayCell({
  date,
  label,
  record,
  holiday,
  selected,
  isToday,
  onSelect,
}: {
  date: string;
  label: string;
  record: AttendanceRecord | undefined;
  holiday: boolean;
  selected: boolean;
  isToday: boolean;
  onSelect: () => void;
}) {
  const head = record ? headlineFlag(record) : null;
  const spec = head ? FLAG_SPECS[head] : holiday ? FLAG_SPECS.HOLIDAY : null;
  const Icon = spec?.icon;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      aria-current={isToday ? 'date' : undefined}
      onClick={onSelect}
      className={cn(
        'flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md border bg-card text-[13px] focus-visible:ring-3 focus-visible:ring-ring/50',
        !record && !holiday && 'border-dashed text-text-muted',
        isToday && 'font-bold',
        selected && 'border-primary bg-primary-soft',
      )}
    >
      {Number(date.slice(8))}
      {Icon ? <Icon aria-hidden="true" className="size-3.5" /> : <span className="size-3.5" />}
    </button>
  );
}

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-[13px] text-text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** My attendance (doc 09 5.4): the month, a day, and requests to fix a day. Mobile first. */
export function MyAttendancePage() {
  const [params, setParams] = useSearchParams();
  const today = todayManila();
  const requested = params.get('month');
  const month = isMonth(requested) ? requested : today.slice(0, 7);
  const bounds = monthBounds(month);
  const dayParam = params.get('day');
  const selected =
    dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam) && dayParam.startsWith(month)
      ? dayParam
      : today.startsWith(month)
        ? today
        : null;
  const [asking, setAsking] = useState<string | null>(null);

  const records = useOwnRecords(bounds.from, bounds.to);
  const schedule = useOwnSchedule(bounds.from, bounds.to);
  const holidays = useOwnHolidays(Number(month.slice(0, 4)));
  const corrections = useOwnCorrections(1, 100);

  const byDate = new Map((records.data ?? []).map((r) => [r.workDate, r]));
  const shiftByDate = new Map((schedule.data ?? []).map((d) => [d.date, d.shift]));
  const monthHolidays = (holidays.data ?? []).filter((h) => h.date.startsWith(month));
  const holidaysOn = (date: string) => monthHolidays.filter((h) => h.date === date);
  const leading = (new Date(`${bounds.from}T00:00:00Z`).getUTCDay() + 6) % 7;
  const dates = Array.from(
    { length: bounds.days },
    (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`,
  );
  const go = (next: { month?: string; day?: string | null }) => {
    const m = next.month ?? month;
    const d = next.day === undefined ? selected : next.day;
    setParams(d && d.startsWith(m) ? { month: m, day: d } : { month: m }, { replace: true });
  };

  const unlinked = [records.error, schedule.error, holidays.error, corrections.error].some(
    (e) => e && toApiError(e).status === 404,
  );

  const record = selected ? byDate.get(selected) : undefined;
  const pending = selected
    ? (corrections.data?.data ?? []).find((c) => c.workDate === selected && c.status === 'PENDING')
    : undefined;
  const shift = selected ? shiftByDate.get(selected) : undefined;

  function requestBlock(): { canAsk: boolean; message: string | null } {
    if (!selected) return { canAsk: false, message: null };
    if (selected > today) {
      return {
        canAsk: false,
        message: 'A correction can only be requested for today or an earlier day.',
      };
    }
    if (record?.approved) {
      return {
        canAsk: false,
        message:
          'This day is in an approved payroll period, so it can no longer be corrected. Ask HR if something is wrong.',
      };
    }
    if (pending) return { canAsk: false, message: 'Your correction request is pending review.' };
    if (!record && !schedule.data) return { canAsk: false, message: null };
    if (!record && (!shift || shift.day.isRestDay)) {
      return {
        canAsk: false,
        message:
          'There is no attendance record and no scheduled workday here, so there is nothing to correct.',
      };
    }
    return { canAsk: true, message: null };
  }
  const { canAsk, message } = requestBlock();

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-[28px] leading-[34px] font-bold tracking-[-0.02em]">My attendance</h1>
        <p className="mt-1 text-text-muted">
          Your days, your schedule and your correction requests.
        </p>
      </div>

      {unlinked ? (
        <EmptyState title={UNLINKED} description="Ask HR to link your account." />
      ) : (
        <>
          <section aria-label="Month" className="rounded-xl border bg-card p-3">
            <div className="mb-3 flex items-center justify-between gap-2">
              <Button
                variant="outline"
                className="size-11"
                aria-label="Previous month"
                onClick={() => go({ month: shiftMonth(month, -1), day: null })}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <h2 aria-live="polite" className="font-semibold">
                {MONTH_FORMAT.format(new Date(`${bounds.from}T00:00:00Z`))}
              </h2>
              <Button
                variant="outline"
                className="size-11"
                aria-label="Next month"
                onClick={() => go({ month: shiftMonth(month, 1), day: null })}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
            {records.isPending ? (
              <InlineLoader label="Loading your month" />
            ) : records.isError ? (
              <FormAlert>{toApiError(records.error).message}</FormAlert>
            ) : (
              <div role="group" aria-label="Month calendar" className="grid gap-1">
                <div
                  aria-hidden="true"
                  className="grid grid-cols-7 gap-1 text-center text-[13px] text-text-muted"
                >
                  {WEEKDAYS.map((d, i) => (
                    <span key={i}>{d}</span>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {Array.from({ length: leading }, (_, i) => (
                    <div key={`blank-${i}`} aria-hidden="true" />
                  ))}
                  {dates.map((d) => (
                    <DayCell
                      key={d}
                      date={d}
                      label={dayLabel(d, byDate.get(d), holidaysOn(d), shiftByDate.get(d))}
                      record={byDate.get(d)}
                      holiday={holidaysOn(d).length > 0}
                      selected={d === selected}
                      isToday={d === today}
                      onSelect={() => go({ day: d })}
                    />
                  ))}
                </div>
              </div>
            )}
          </section>

          <section aria-label="Day details" className="grid gap-3 rounded-xl border bg-card p-4">
            {selected ? (
              <>
                <h2 className="text-[15px] font-semibold">{formatDate(selected)}</h2>
                <dl className="grid grid-cols-2 gap-3">
                  <Metric label="Schedule">{shiftText(shift)}</Metric>
                  <Metric label="Status">
                    {record ? <AttendanceStatusBadge status={record.status} /> : 'No record'}
                  </Metric>
                  <Metric label="In">{time12(record?.firstIn) || '—'}</Metric>
                  <Metric label="Out">{time12(record?.lastOut) || '—'}</Metric>
                  {record ? (
                    <>
                      <Metric label="Worked">{hoursMinutes(record.workedMin)}</Metric>
                      <Metric label="Late / undertime">
                        {record.lateMin} / {record.undertimeMin} min
                      </Metric>
                    </>
                  ) : null}
                </dl>
                {holidaysOn(selected).map((h) => (
                  <p key={h.id} className="text-sm">
                    <span className="font-medium">Holiday:</span> {h.name}
                  </p>
                ))}
                {record ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <FlagChips flags={record.flags} exclude={['PRESENT']} />
                    {record.approved ? <LockedBadge /> : null}
                  </div>
                ) : null}
                {message ? <p className="text-sm text-text-muted">{message}</p> : null}
                {canAsk ? (
                  <div>
                    <Button className="h-11 px-4" onClick={() => setAsking(selected)}>
                      Request correction
                    </Button>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-text-muted">Pick a day to see its details.</p>
            )}
          </section>

          <section aria-labelledby="month-holidays" className="rounded-xl border bg-card p-4">
            <h2 id="month-holidays" className="mb-2 text-[15px] font-semibold">
              Holidays this month
            </h2>
            {holidays.isPending ? (
              <InlineLoader label="Loading holidays" />
            ) : monthHolidays.length === 0 ? (
              <EmptyState icon={CalendarHeart} description="No holidays this month." />
            ) : (
              <ul className="grid gap-1.5 text-sm">
                {monthHolidays.map((h) => (
                  <li key={h.id} className="flex justify-between gap-3">
                    <span>{h.name}</span>
                    <span className="text-text-muted">{formatDate(h.date)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <MyCorrectionsList
            requests={corrections.data?.data}
            loading={corrections.isPending}
            error={
              corrections.isError && toApiError(corrections.error).status !== 404
                ? toApiError(corrections.error).message
                : null
            }
          />
        </>
      )}

      {asking ? (
        <MyCorrectionDialog
          workDate={asking}
          record={byDate.get(asking) ?? null}
          onClose={() => setAsking(null)}
        />
      ) : null}
    </div>
  );
}
