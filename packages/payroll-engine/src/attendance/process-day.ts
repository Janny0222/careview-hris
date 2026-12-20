import { cleanLogs } from './clean.ts';
import {
  assumedBreakWindow,
  gapIntervals,
  gapMinutes,
  ndWindows,
  splitNd,
  overlapMinutes,
  removeWithin,
  subtractInterval as subtractAll,
  type Interval,
} from './metrics.ts';
import { pairLogs } from './pair.ts';
import { applyRounding } from './round.ts';
import { shiftBounds } from './attribute.ts';
import { dateTimeToMinute, toMinute } from './time.ts';
import type {
  ApprovedOtInput,
  AttendanceFlag,
  AttendanceLog,
  AttendancePolicy,
  DailyAttendanceResult,
  DayResolution,
  HolidayRef,
  LeaveInput,
  ShiftInstance,
} from './types.ts';

export interface ProcessDayInput {
  workDate: string;
  shift: ShiftInstance | null;
  /** Logs already attributed to this work date (before cleaning). */
  logs: AttendanceLog[];
  /** Logs `attributeLogs` found outside every window and assigned to this date for review. */
  strayLogs: AttendanceLog[];
  /** `attributeLogs` contested ids (any date); those among this day's live logs force review. */
  contestedLogIds: string[];
  /** Ids of this day's logs stored after its resolution was set (new evidence). */
  logIdsAfterResolution: string[];
  voidedLogIds: string[];
  holidays: HolidayRef[];
  /** Format B declared break; replaces the gap-derived break when present. */
  declaredBreakMinutes: number | null;
  /** Phase 5 input; unused by the Phase 4 engine. */
  leave: LeaveInput | null;
  approvedOt: ApprovedOtInput | null;
  resolution: DayResolution | null;
  policy: AttendancePolicy;
}

const FLAG_ORDER: AttendanceFlag[] = [
  'PRESENT',
  'LATE',
  'UNDERTIME',
  'OVERBREAK',
  'INCOMPLETE',
  'SEQUENCE_ERROR',
  'NO_LOGS',
  'INFERRED_TYPES',
  'STRAY_LOG',
  'NO_SCHEDULE',
  'AMBIGUOUS_ATTRIBUTION',
  'REST_DAY',
  'REST_DAY_WORKED',
  'HOLIDAY',
  'OT_UNAPPROVED',
  'ABSENT',
  'EXCUSED',
  'ACCEPTED',
  'OT_ACCEPTED',
];

const RESOLUTION_FLAG = {
  MARK_ABSENT: 'ABSENT',
  EXCUSED: 'EXCUSED',
  ACCEPT_AS_IS: 'ACCEPTED',
  ACCEPT_UNAPPROVED_OT: 'OT_ACCEPTED',
} as const satisfies Record<DayResolution['kind'], AttendanceFlag>;

/** Resolutions that paired logs contradict: the day stays PENDING_REVIEW (see `processDay`). */
const CONTRADICTED_BY_PRESENCE: ReadonlySet<DayResolution['kind']> = new Set([
  'MARK_ABSENT',
  'EXCUSED',
]);

interface Metrics {
  workedMin: number;
  regularMin: number;
  lateMin: number;
  undertimeMin: number;
  breakMin: number;
  otCandidateMin: number;
  ndMin: number;
  ndOtMin: number;
  overbreak: boolean;
}

const ZERO_METRICS: Metrics = {
  workedMin: 0,
  regularMin: 0,
  lateMin: 0,
  undertimeMin: 0,
  breakMin: 0,
  otCandidateMin: 0,
  ndMin: 0,
  ndOtMin: 0,
  overbreak: false,
};

function lateBy(diff: number, policy: AttendancePolicy): number {
  if (diff <= policy.graceMinutes) return 0;
  const raw = policy.lateMode === 'FROM_START' ? diff : diff - policy.graceMinutes;
  return applyRounding(raw, policy.lateRounding);
}

/** OT candidate minutes: `over` minutes past the normal span, if at least one minimum OT block. */
function otMinutes(over: number, policy: AttendancePolicy, eligible: boolean): number {
  return eligible && over >= Math.max(1, policy.minOtMinutes) ? over : 0;
}

function computeMetrics(input: ProcessDayInput, pairs: Interval[]): Metrics {
  const { shift, policy, workDate } = input;
  const firstIn = pairs[0]!.start;
  const lastOut = pairs[pairs.length - 1]!.end;
  const pairTime = pairs.reduce((sum, p) => sum + (p.end - p.start), 0);
  const windows = ndWindows(workDate, policy.ndStart, policy.ndEnd);
  const ndEligible = shift?.ndEligible ?? true;
  const otEligible = shift?.otEligible ?? true;

  // Rest day or unscheduled worked day: no late/undertime, no break deduction.
  if (shift === null || shift.day.isRestDay) {
    const regularMin = Math.min(pairTime, policy.normalDayMinutes);
    const otCandidateMin = otMinutes(pairTime - regularMin, policy, otEligible);
    const split = ndEligible
      ? splitNd(pairs, windows, firstIn + policy.normalDayMinutes)
      : { nd: 0, ndOt: 0 };
    return {
      ...ZERO_METRICS,
      workedMin: pairTime,
      regularMin,
      otCandidateMin,
      ndMin: split.nd,
      ndOtMin: split.ndOt,
    };
  }

  const { day } = shift;
  const flex = day.flexCoreStart !== null && day.flexCoreEnd !== null;
  const bounds = shiftBounds(shift);
  const scheduledBreak = day.breakMinutes;
  const unpaid = !day.breakPaid;

  const coreStart = flex ? dateTimeToMinute(workDate, day.flexCoreStart!) : bounds.start;
  const coreEnd = flex ? dateTimeToMinute(workDate, day.flexCoreEnd!) : bounds.end;
  const midpoint = (coreStart + coreEnd) / 2;
  const window = assumedBreakWindow(workDate, day, midpoint);

  const gaps = gapMinutes(pairs, bounds);
  const breakMin = input.declaredBreakMinutes ?? gaps;
  const spans = firstIn <= window.start && lastOut >= window.end;

  // Unpaid break time still to be taken off worked time, on top of the logged gaps (which pair
  // time already excludes). A declared break replaces the logged gaps, so the gaps count once.
  let deduction = 0;
  let declaredUnpaid = 0;
  if (spans) {
    const declared = input.declaredBreakMinutes;
    if (declared === null) deduction = unpaid ? Math.max(0, scheduledBreak - gaps) : 0;
    else {
      // The declared break replaces the logged gaps entirely: gaps inside the shift count as
      // time on the clock and the declared unpaid amount comes off (may be negative here).
      // Unpaid break: all of max(declared, scheduled). Paid break: only the excess over it.
      declaredUnpaid = unpaid
        ? Math.max(declared, scheduledBreak)
        : Math.max(0, declared - scheduledBreak);
      deduction = declaredUnpaid - gaps;
    }
  }
  const overbreakMin = Math.max(0, breakMin - scheduledBreak);
  const workedMin = Math.max(0, pairTime - deduction);

  // An unworked unpaid break is never charged as late or undertime.
  const breakWithin = (a: number, b: number) =>
    unpaid && b > a ? overlapMinutes(window, { start: a, end: b }) : 0;
  const lateMin = lateBy(firstIn - coreStart - breakWithin(coreStart, firstIn), policy);

  let undertimeRaw: number;
  let shiftEnd: number;
  if (flex) {
    undertimeRaw = Math.max(0, day.expectedMinutes - workedMin);
    shiftEnd = firstIn + day.expectedMinutes + (unpaid ? scheduledBreak : 0);
  } else {
    undertimeRaw =
      Math.max(0, bounds.end - lastOut - breakWithin(lastOut, bounds.end)) + overbreakMin;
    shiftEnd = bounds.end;
  }
  const undertimeMin = applyRounding(undertimeRaw, policy.undertimeRounding);

  let nd = 0;
  let ndOt = 0;
  if (ndEligible) {
    // The undeducted remainder of the break is not worked time: take it from the covered
    // part of the assumed window (logged gaps are already outside the pairs).
    let covered = pairs;
    if (input.declaredBreakMinutes !== null) {
      // Gaps inside the shift are on the clock; the declared unpaid break (centred where the
      // scheduled window sits) comes off, clipped to the covered time.
      // Like worked time, the logged gaps count even when nothing comes off (paid break).
      if (spans) {
        const clock = [...pairs, ...gapIntervals(pairs, bounds)];
        if (declaredUnpaid > 0) {
          const centre = (window.start + window.end) / 2;
          const start = Math.floor(centre - declaredUnpaid / 2);
          covered = subtractAll(clock, { start, end: start + declaredUnpaid });
        } else covered = clock;
      }
    } else if (deduction > 0) {
      covered = removeWithin(pairs, window, deduction);
    }
    ({ nd, ndOt } = splitNd(covered, windows, shiftEnd));
  }

  return {
    workedMin,
    regularMin: Math.max(0, day.expectedMinutes - lateMin - undertimeMin),
    lateMin,
    undertimeMin,
    breakMin,
    // Worked time after the shift end only: a gap between post-shift pairs is not overtime.
    otCandidateMin: otMinutes(
      pairs.reduce((sum, p) => sum + overlapMinutes(p, { start: shiftEnd, end: lastOut }), 0),
      policy,
      otEligible,
    ),
    ndMin: nd,
    ndOtMin: ndOt,
    overbreak: overbreakMin > 0,
  };
}

/**
 * Compute one employee's attendance for one work date from attributed logs. Pure and
 * deterministic: the same input always gives the same output and nothing is mutated.
 */
export function processDay(input: ProcessDayInput): DailyAttendanceResult {
  const { shift, policy, holidays, resolution } = input;
  const restDay = shift?.day.isRestDay ?? false;
  const scheduledWorkday = shift !== null && !restDay;

  const { kept, ignored } = cleanLogs(input.logs, input.voidedLogIds, policy);
  const paired = pairLogs(kept);

  const flags = new Set<AttendanceFlag>();
  let metrics = ZERO_METRICS;
  let firstIn: string | null = null;
  let lastOut: string | null = null;

  if (holidays.length > 0) flags.add('HOLIDAY');
  if (restDay) flags.add('REST_DAY');
  if (shift === null && kept.length > 0) flags.add('NO_SCHEDULE');

  if (paired.problem !== null) {
    flags.add(paired.problem);
  } else if (paired.pairs.length > 0) {
    const intervals: Interval[] = paired.pairs.map((p) => ({
      start: toMinute(p.in),
      end: toMinute(p.out),
    }));
    metrics = computeMetrics(input, intervals);
    firstIn = paired.pairs[0]!.in;
    lastOut = paired.pairs[paired.pairs.length - 1]!.out;
    flags.add('PRESENT');
    if (paired.inferred) flags.add('INFERRED_TYPES');
    if (restDay) flags.add('REST_DAY_WORKED');
    if (metrics.lateMin > 0) flags.add('LATE');
    if (metrics.undertimeMin > 0) flags.add('UNDERTIME');
    if (metrics.overbreak) flags.add('OVERBREAK');
  } else if (scheduledWorkday) {
    const nonWorking = holidays.some((h) => h.type !== 'SPECIAL_WORKING');
    if (!nonWorking) flags.add('NO_LOGS');
  }

  const otApprovedMin = input.approvedOt?.minutes ?? 0;
  if (metrics.otCandidateMin > 0 && otApprovedMin === 0) flags.add('OT_UNAPPROVED');
  if (input.strayLogs.length > 0) flags.add('STRAY_LOG');
  const contested = new Set(input.contestedLogIds);
  if (kept.some((l) => contested.has(l.id))) flags.add('AMBIGUOUS_ATTRIBUTION');

  let review =
    paired.problem !== null ||
    flags.has('NO_LOGS') ||
    flags.has('STRAY_LOG') ||
    flags.has('NO_SCHEDULE') ||
    flags.has('AMBIGUOUS_ATTRIBUTION');
  if (resolution !== null) {
    flags.add(RESOLUTION_FLAG[resolution.kind]);
    // An absence or excuse contradicted by paired logs that arrived after it was set still
    // needs a person: the day cannot be both absent and worked.
    const late = new Set(input.logIdsAfterResolution);
    review =
      CONTRADICTED_BY_PRESENCE.has(resolution.kind) &&
      flags.has('PRESENT') &&
      kept.some((l) => late.has(l.id));
  }

  return {
    firstIn,
    lastOut,
    workedMin: metrics.workedMin,
    regularMin: metrics.regularMin,
    lateMin: metrics.lateMin,
    undertimeMin: metrics.undertimeMin,
    breakMin: metrics.breakMin,
    otCandidateMin: metrics.otCandidateMin,
    otApprovedMin,
    ndMin: metrics.ndMin,
    ndOtMin: metrics.ndOtMin,
    restDay,
    holidayIds: holidays.map((h) => h.id),
    flags: FLAG_ORDER.filter((f) => flags.has(f)),
    status: review ? 'PENDING_REVIEW' : 'OK',
    pairs: paired.pairs,
    ignoredLogs: ignored,
    usedLogIds: kept.map((l) => l.id),
    policyVersion: policy.version,
  };
}
