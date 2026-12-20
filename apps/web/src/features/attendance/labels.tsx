import type {
  AttendanceFlag,
  AttendanceStatus,
  DiscrepancyKind,
  ResolutionKind,
} from '@careview/shared';
import {
  AlertTriangle,
  CalendarHeart,
  CheckCircle2,
  CircleDashed,
  ClockAlert,
  Info,
  Lock,
  Timer,
  XOctagon,
  type LucideIcon,
} from 'lucide-react';
import { StatusBadge, type StatusTone } from '@/features/attendance-setup/shared';
import { cn } from '@/lib/utils';
import type { AttendanceRecord, IgnoredReason } from './api';

// ---- times: 24-hour in the back office (doc 09), Manila wall time ------------------------------

/** `HH:mm` of a Manila wall time or an ISO instant written with +08:00; empty for null. */
export function time24(value: string | null | undefined): string {
  return value ? value.slice(11, 16) : '';
}

/** `h:mm AM` of a Manila wall time, an ISO instant written with +08:00, or an `HH:mm` time (the employee portal, doc 09); empty for null. */
export function time12(value: string | null | undefined): string {
  if (!value) return '';
  const hhmm = value.length > 5 ? value.slice(11, 16) : value;
  const [h = 0, m = '00'] = hhmm.split(':');
  const hour = Number(h);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${m} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The `YYYY-MM-DD` part of a Manila wall time (the string already is Manila time). */
export const dateOfLocal = (value: string): string => value.slice(0, 10);

/** Minutes as `h:mm`, e.g. 485 -> "8:05". */
export function hoursMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

// ---- flags and statuses --------------------------------------------------------------------------

interface FlagSpec {
  label: string;
  tone: StatusTone;
  icon: LucideIcon;
}

/** Doc 09 section 2.2: Present success, Late/Undertime warning, Absent danger, Rest neutral,
 *  Holiday teal, Missing punch danger, Unapproved OT warning. */
export const FLAG_SPECS: Record<AttendanceFlag, FlagSpec> = {
  PRESENT: { label: 'Present', tone: 'success', icon: CheckCircle2 },
  LATE: { label: 'Late', tone: 'warning', icon: AlertTriangle },
  UNDERTIME: { label: 'Undertime', tone: 'warning', icon: AlertTriangle },
  OVERBREAK: { label: 'Overbreak', tone: 'warning', icon: AlertTriangle },
  INCOMPLETE: { label: 'Missing punch', tone: 'danger', icon: ClockAlert },
  SEQUENCE_ERROR: { label: 'Sequence error', tone: 'danger', icon: ClockAlert },
  NO_LOGS: { label: 'No logs', tone: 'danger', icon: ClockAlert },
  INFERRED_TYPES: { label: 'In/out inferred', tone: 'neutral', icon: CircleDashed },
  STRAY_LOG: { label: 'Stray log', tone: 'warning', icon: AlertTriangle },
  NO_SCHEDULE: { label: 'No schedule', tone: 'warning', icon: AlertTriangle },
  AMBIGUOUS_ATTRIBUTION: { label: 'Unclear work day', tone: 'warning', icon: AlertTriangle },
  REST_DAY: { label: 'Rest day', tone: 'neutral', icon: CircleDashed },
  REST_DAY_WORKED: { label: 'Rest day worked', tone: 'progress', icon: Info },
  HOLIDAY: { label: 'Holiday', tone: 'progress', icon: CalendarHeart },
  OT_UNAPPROVED: { label: 'Unapproved OT', tone: 'warning', icon: Timer },
  ABSENT: { label: 'Absent', tone: 'danger', icon: XOctagon },
  EXCUSED: { label: 'Excused', tone: 'info', icon: Info },
  ACCEPTED: { label: 'Accepted', tone: 'info', icon: Info },
  OT_ACCEPTED: { label: 'OT accepted', tone: 'info', icon: Timer },
};

/** What a day shows first: problems before ordinary presence, doc 09 section 2.2 tones. */
const HEADLINE_ORDER: AttendanceFlag[] = [
  'ABSENT',
  'INCOMPLETE',
  'SEQUENCE_ERROR',
  'NO_LOGS',
  'NO_SCHEDULE',
  'STRAY_LOG',
  'AMBIGUOUS_ATTRIBUTION',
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

export function headlineFlag(r: Pick<AttendanceRecord, 'flags'>): AttendanceFlag | null {
  return HEADLINE_ORDER.find((f) => r.flags.includes(f)) ?? null;
}

export function FlagChips({
  flags,
  exclude = [],
}: {
  flags: readonly string[];
  exclude?: readonly string[];
}) {
  const shown = flags.filter((f) => !exclude.includes(f));
  if (shown.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((f) => {
        const spec = FLAG_SPECS[f as AttendanceFlag];
        return spec ? (
          <StatusBadge key={f} tone={spec.tone} icon={spec.icon}>
            {spec.label}
          </StatusBadge>
        ) : (
          <StatusBadge key={f} tone="neutral">
            {f}
          </StatusBadge>
        );
      })}
    </span>
  );
}

export function AttendanceStatusBadge({ status }: { status: AttendanceStatus | string }) {
  return status === 'OK' ? (
    <StatusBadge tone="success" icon={CheckCircle2}>
      OK
    </StatusBadge>
  ) : (
    <StatusBadge tone="warning" icon={AlertTriangle}>
      Needs review
    </StatusBadge>
  );
}

/** A day on an approved period: read-only everywhere. */
export function LockedBadge() {
  return (
    <StatusBadge tone="locked" icon={Lock}>
      Locked period
    </StatusBadge>
  );
}

export const STATUS_OPTIONS: { value: AttendanceStatus; label: string }[] = [
  { value: 'OK', label: 'OK' },
  { value: 'PENDING_REVIEW', label: 'Needs review' },
];

export const FLAG_OPTIONS = (Object.keys(FLAG_SPECS) as AttendanceFlag[]).map((f) => ({
  value: f,
  label: FLAG_SPECS[f].label,
}));

export const KIND_LABELS: Record<DiscrepancyKind | 'UNMATCHED_LOG', string> = {
  PENDING_REVIEW: 'Needs review',
  OT_UNAPPROVED: 'Unapproved OT',
  NO_SCHEDULE: 'No schedule',
  STRAY_LOG: 'Stray log',
  AMBIGUOUS_ATTRIBUTION: 'Unclear work day',
  UNMATCHED_LOG: 'Unmatched logs',
};

export const RESOLUTION_LABELS: Record<ResolutionKind, { label: string; help: string }> = {
  ACCEPT_AS_IS: {
    label: 'Accept as is',
    help: 'Take the day as computed. Clears every kind of discrepancy on the day.',
  },
  MARK_ABSENT: { label: 'Mark absent', help: 'Count the day as an absence.' },
  EXCUSED: { label: 'Excused', help: 'Excuse the day; minutes stay as computed.' },
  ACCEPT_UNAPPROVED_OT: {
    label: 'Accept unapproved OT',
    help: 'Clears only the unapproved overtime on the day.',
  },
};

export const IGNORED_LABELS: Record<IgnoredReason, string> = {
  DUPLICATE_SCAN: 'Duplicate scan',
  VOIDED: 'Voided',
  OUTSIDE_WINDOW: 'Outside the shift window',
};

/** A table of the sort used for records: dense 36px rows (doc 09 section 1). */
export const DENSE_ROW = cn('h-9');
