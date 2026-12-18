import type { AttendanceFlag } from '@careview/shared';
import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { EmptyState, FormAlert, InlineLoader, PageHeader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { EmployeePicker, StatusBadge } from '@/features/attendance-setup/shared';
import { formatDate, todayManila } from '@/lib/format';
import { toApiError } from '@/services/http';
import { useAttendanceRecords, type AttendanceRecord } from './api';
import { FLAG_SPECS, time24 } from './labels';
import { RecordDrawer } from './RecordDrawer';
import { isMonth, monthBounds, shiftMonth } from './shared';

/** What a day shows first: problems before ordinary presence, doc 09 section 2.2 tones. */
const HEADLINE_ORDER: AttendanceFlag[] = [
  'ABSENT',
  'INCOMPLETE',
  'SEQUENCE_ERROR',
  'NO_LOGS',
  'NO_SCHEDULE',
  'STRAY_LOG',
  'LATE',
  'UNDERTIME',
  'OVERBREAK',
  'OT_UNAPPROVED',
  'EXCUSED',
  'REST_DAY_WORKED',
  'PRESENT',
  'HOLIDAY',
  'REST_DAY',
  'ACCEPTED',
  'OT_ACCEPTED',
  'INFERRED_TYPES',
];

export function headlineFlag(r: AttendanceRecord): AttendanceFlag | null {
  return HEADLINE_ORDER.find((f) => r.flags.includes(f)) ?? null;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_FORMAT = new Intl.DateTimeFormat('en-PH', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function DayCell({
  date,
  record,
  onOpen,
}: {
  date: string;
  record: AttendanceRecord | undefined;
  onOpen: () => void;
}) {
  const day = Number(date.slice(8));
  if (!record) {
    return (
      <div className="min-h-20 rounded-md border border-dashed border-line p-2 text-text-faint">
        <span className="text-[13px]">{day}</span>
      </div>
    );
  }
  const head = headlineFlag(record);
  const spec = head ? FLAG_SPECS[head] : null;
  const extra = record.flags.filter((f) => f !== head && f !== 'PRESENT').length;
  const times =
    record.firstIn || record.lastOut
      ? `${time24(record.firstIn) || '--:--'} to ${time24(record.lastOut) || '--:--'}`
      : '';
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${formatDate(date)}: ${spec?.label ?? 'No flags'}${times ? `, ${times}` : ''}`}
      className="grid min-h-20 content-start gap-1 rounded-md border bg-card p-2 text-left hover:border-primary focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="flex items-center justify-between text-[13px] font-medium">
        {day}
        {record.approved ? (
          <Lock aria-label="Locked period" className="size-3.5 text-text-muted" />
        ) : null}
      </span>
      {spec ? (
        <StatusBadge tone={spec.tone} icon={spec.icon}>
          {spec.label}
        </StatusBadge>
      ) : null}
      {extra > 0 ? <span className="text-[12px] text-text-muted">+{extra} more</span> : null}
      {times ? (
        <span className="mono text-[12px] text-text-muted">{times.replace(' to ', '-')}</span>
      ) : null}
    </button>
  );
}

/** A month grid of one employee's attendance. Opens `RecordDrawer` on a day. */
export function EmployeeAttendanceCalendar() {
  const { employeeId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get('month');
  const month = isMonth(requested) ? requested : todayManila().slice(0, 7);
  const bounds = monthBounds(month);
  const [opened, setOpened] = useState<string | null>(null);
  const records = useAttendanceRecords(
    { from: bounds.from, to: bounds.to, employeeId: employeeId ?? '', page: 1, pageSize: 100 },
    !!employeeId,
  );
  const byDate = new Map((records.data?.data ?? []).map((r) => [r.workDate, r]));
  const name = records.data?.data[0]?.employeeName;
  const leading = (new Date(`${bounds.from}T00:00:00Z`).getUTCDay() + 6) % 7;
  const dates = Array.from(
    { length: bounds.days },
    (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`,
  );
  const goto = (m: string) => setParams({ month: m }, { replace: true });

  return (
    <>
      <PageHeader
        title="Employee calendar"
        description={name ? `${name}'s attendance by day.` : 'One employee, one month, day by day.'}
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="grid w-80 gap-1.5">
          <span className="text-sm font-medium">Employee</span>
          <EmployeePicker
            id="calendar-employee"
            value={employeeId ?? ''}
            onChange={(id) =>
              void navigate(
                id ? `/attendance/calendar/${id}?month=${month}` : '/attendance/calendar',
              )
            }
          />
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="Previous month"
            onClick={() => goto(shiftMonth(month, -1))}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <h2 aria-live="polite" className="min-w-36 text-center font-semibold">
            {MONTH_FORMAT.format(new Date(`${bounds.from}T00:00:00Z`))}
          </h2>
          <Button
            variant="outline"
            size="icon"
            aria-label="Next month"
            onClick={() => goto(shiftMonth(month, 1))}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>

      {!employeeId ? (
        <EmptyState title="Pick an employee" description="Search above to see their month." />
      ) : records.isPending ? (
        <InlineLoader label="Loading calendar" />
      ) : records.isError ? (
        <FormAlert>{toApiError(records.error).message}</FormAlert>
      ) : (
        <div role="group" aria-label="Month calendar" className="grid gap-1">
          <div className="grid grid-cols-7 gap-1 text-center text-[13px] text-text-muted">
            {WEEKDAYS.map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: leading }, (_, i) => (
              <div key={`blank-${i}`} aria-hidden="true" />
            ))}
            {dates.map((d) => (
              <DayCell key={d} date={d} record={byDate.get(d)} onOpen={() => setOpened(d)} />
            ))}
          </div>
          {records.data.data.length === 0 ? (
            <p className="mt-2 text-[13px] text-text-muted">No records this month.</p>
          ) : null}
        </div>
      )}

      {opened && employeeId ? (
        <RecordDrawer employeeId={employeeId} workDate={opened} onClose={() => setOpened(null)} />
      ) : null}
    </>
  );
}
