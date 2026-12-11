import { addDays, dateTimeToMinute, timeToMinutes } from './time.ts';
import type { HolidayRef, ShiftDay } from './types.ts';

/** Half-open-ish minute interval `[start, end]` in minutes since the Manila epoch. */
export interface Interval {
  start: number;
  end: number;
}

const DAY = 24 * 60;

export function overlapMinutes(a: Interval, b: Interval): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

/** Intervals of `from` with `cut` removed. */
export function subtractInterval(from: Interval[], cut: Interval): Interval[] {
  const out: Interval[] = [];
  for (const i of from) {
    if (cut.end <= i.start || cut.start >= i.end) {
      out.push(i);
      continue;
    }
    if (cut.start > i.start) out.push({ start: i.start, end: cut.start });
    if (cut.end < i.end) out.push({ start: cut.end, end: i.end });
  }
  return out;
}

/**
 * Remove `minutes` of covered time from `intervals`, taking it from the parts that lie inside
 * `window`, earliest first. Used to place the unworked remainder of an unpaid break.
 */
export function removeWithin(intervals: Interval[], window: Interval, minutes: number): Interval[] {
  let left = minutes;
  let out: Interval[] = [];
  for (const i of [...intervals].sort((a, b) => a.start - b.start)) {
    const start = Math.max(i.start, window.start);
    const end = Math.min(i.end, window.end);
    const cut = left > 0 && end > start ? Math.min(left, end - start) : 0;
    if (cut > 0) {
      left -= cut;
      out = out.concat(subtractInterval([i], { start, end: start + cut }));
    } else {
      out.push(i);
    }
  }
  return out;
}

/** The parts of the gaps between consecutive pairs that lie inside `bounds`. */
export function gapIntervals(pairs: Interval[], bounds: Interval): Interval[] {
  const out: Interval[] = [];
  for (let i = 0; i + 1 < pairs.length; i++) {
    const start = Math.max(pairs[i]!.end, bounds.start);
    const end = Math.min(pairs[i + 1]!.start, bounds.end);
    if (end > start) out.push({ start, end });
  }
  return out;
}

/** Total minutes of the gaps between consecutive pairs that lie inside `bounds`. */
export function gapMinutes(pairs: Interval[], bounds: Interval): number {
  return gapIntervals(pairs, bounds).reduce((sum, g) => sum + (g.end - g.start), 0);
}

/**
 * The break window the engine assumes when the break is not (fully) logged: `break_start` for
 * the scheduled minutes (a `break_start` earlier than `start_time` on a crossing shift is on
 * D+1), or centred on `midpoint` when the schedule has no `break_start`.
 */
export function assumedBreakWindow(workDate: string, day: ShiftDay, midpoint: number): Interval {
  const length = day.breakMinutes;
  if (day.breakStart !== null) {
    let start = dateTimeToMinute(workDate, day.breakStart);
    if (
      day.crossesMidnight &&
      day.startTime !== null &&
      timeToMinutes(day.breakStart) < timeToMinutes(day.startTime)
    ) {
      start += DAY;
    }
    return { start, end: start + length };
  }
  const start = Math.floor(midpoint - length / 2);
  return { start, end: start + length };
}

/** Night-differential window instances overlapping the days around `workDate`. */
export function ndWindows(workDate: string, ndStart: string, ndEnd: string): Interval[] {
  const s = timeToMinutes(ndStart);
  const e = timeToMinutes(ndEnd);
  const wraps = e <= s;
  const out: Interval[] = [];
  for (let d = -1; d <= 2; d++) {
    const date = addDays(workDate, d);
    const start = dateTimeToMinute(date, ndStart);
    out.push({ start, end: dateTimeToMinute(date, ndEnd) + (wraps ? DAY : 0) });
  }
  return out;
}

/** ND minutes of `covered` split at `splitAt` into before (`nd`) and after (`ndOt`). */
export function splitNd(
  covered: Interval[],
  windows: Interval[],
  splitAt: number,
): { nd: number; ndOt: number } {
  let nd = 0;
  let ndOt = 0;
  for (const c of covered) {
    for (const w of windows) {
      nd += overlapMinutes(c, { start: w.start, end: Math.min(w.end, splitAt) });
      ndOt += overlapMinutes(c, { start: Math.max(w.start, splitAt), end: w.end });
    }
  }
  return { nd, ndOt };
}

export type DayType =
  | 'ORDINARY'
  | 'REST_DAY'
  | 'SPECIAL_NON_WORKING'
  | 'SPECIAL_NON_WORKING_REST_DAY'
  | 'REGULAR'
  | 'REGULAR_REST_DAY'
  | 'DOUBLE_REGULAR'
  | 'DOUBLE_REGULAR_REST_DAY'
  | 'SPECIAL_WORKING';

/**
 * Day type for holiday pay (keys match the holiday pay rule `rules` keys). Two regular holidays
 * on one day are a double holiday; LOCAL and COMPANY holidays carry no statutory day type, and
 * a special working day on a rest day is paid as a rest day.
 */
export function dayType(restDay: boolean, holidays: readonly HolidayRef[]): DayType {
  const regular = holidays.filter((h) => h.type === 'REGULAR').length;
  if (regular >= 2) return restDay ? 'DOUBLE_REGULAR_REST_DAY' : 'DOUBLE_REGULAR';
  if (regular === 1) return restDay ? 'REGULAR_REST_DAY' : 'REGULAR';
  if (holidays.some((h) => h.type === 'SPECIAL_NON_WORKING')) {
    return restDay ? 'SPECIAL_NON_WORKING_REST_DAY' : 'SPECIAL_NON_WORKING';
  }
  if (restDay) return 'REST_DAY';
  if (holidays.some((h) => h.type === 'SPECIAL_WORKING')) return 'SPECIAL_WORKING';
  return 'ORDINARY';
}
