import { addDays, dateTimeToMinute, toMinute, toSecond } from './time.ts';
import type { AttendanceLog, AttendancePolicy, ShiftInstance } from './types.ts';

/**
 * Nominal bounds of a shift instance in minutes since the Manila epoch. Rest days span the
 * calendar day; workdays run start .. end (end is D+1 when the shift crosses midnight).
 */
export function shiftBounds(shift: ShiftInstance): { start: number; end: number } {
  const { day, workDate } = shift;
  if (day.isRestDay || day.startTime === null || day.endTime === null) {
    return {
      start: toMinute(`${workDate}T00:00:00`),
      end: toMinute(`${addDays(workDate, 1)}T00:00:00`),
    };
  }
  const start = dateTimeToMinute(workDate, day.startTime);
  let end = dateTimeToMinute(workDate, day.endTime);
  if (day.crossesMidnight || end <= start) end += 24 * 60;
  return { start, end };
}

export interface AttributionResult {
  /** Attributed logs per work date, time-ordered. Dates with no logs have no entry. */
  byDate: Map<string, AttendanceLog[]>;
  /** Logs outside every shift window (`OUTSIDE_WINDOW`), time-ordered. */
  stray: AttendanceLog[];
}

/**
 * Assign each log to the shift whose window [start - tol, end + tol] contains it. When windows
 * overlap (back-to-back overnight shifts) the log goes to the shift whose start or end is
 * nearer; ties go to the earlier shift.
 */
export function attributeLogs(
  logs: AttendanceLog[],
  shifts: ShiftInstance[],
  policy: AttendancePolicy,
): AttributionResult {
  const tolSec = policy.attributionToleranceMinutes * 60;
  const candidates = shifts
    .map((shift) => {
      const b = shiftBounds(shift);
      return {
        workDate: shift.workDate,
        start: b.start * 60,
        end: b.end * 60,
        isRestDay: shift.day.isRestDay,
      };
    })
    .sort((a, b) => a.start - b.start || a.workDate.localeCompare(b.workDate));

  const byDate = new Map<string, AttendanceLog[]>();
  const stray: AttendanceLog[] = [];

  const ordered = logs
    .map((log) => ({ log, t: toSecond(log.at) }))
    .sort((a, b) => a.t - b.t || a.log.id.localeCompare(b.log.id));

  for (const { log, t } of ordered) {
    let best: { workDate: string; distance: number } | null = null;
    for (const c of candidates) {
      if (t < c.start - tolSec || t > c.end + tolSec) continue;
      // A log inside a workday span belongs to that shift outright (-1 also beats a rest day at 0).
      const inside = !c.isRestDay && t >= c.start && t <= c.end;
      const distance = inside ? -1 : Math.min(Math.abs(t - c.start), Math.abs(t - c.end));
      // Candidates are ordered earliest first, so a strict < keeps the earlier shift on ties.
      if (best === null || distance < best.distance) best = { workDate: c.workDate, distance };
    }
    if (best === null) {
      stray.push(log);
      continue;
    }
    const list = byDate.get(best.workDate);
    if (list) list.push(log);
    else byDate.set(best.workDate, [log]);
  }
  return { byDate, stray };
}
