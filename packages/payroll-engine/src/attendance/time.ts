/**
 * Manila time model. Asia/Manila is a fixed +08:00 (no DST), so all arithmetic is integer
 * seconds/minutes on local wall time. `Date.UTC` is used purely as a calendar calculator;
 * nothing here depends on the host timezone or the current time.
 */

/** `YYYY-MM-DDTHH:mm:ss`, Manila wall time, no offset. */
export type LocalDateTime = string;

const LDT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const MANILA_OFFSET_MIN = 8 * 60;

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** Seconds since 1970-01-01T00:00:00 Manila. */
export function toSecond(ldt: LocalDateTime): number {
  const m = LDT_RE.exec(ldt);
  if (!m) throw new Error(`Invalid LocalDateTime: ${ldt}`);
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
    throw new Error(`Invalid LocalDateTime: ${ldt}`);
  }
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(ms);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new Error(`Invalid LocalDateTime: ${ldt}`);
  }
  return ms / 1000;
}

/** Whole minutes since 1970-01-01T00:00 Manila (seconds are floored). */
export function toMinute(ldt: LocalDateTime): number {
  return Math.floor(toSecond(ldt) / 60);
}

function format(ms: number): LocalDateTime {
  const d = new Date(ms);
  return (
    `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

export function fromMinute(n: number): LocalDateTime {
  return format(n * 60_000);
}

export function fromSecond(n: number): LocalDateTime {
  return format(n * 1000);
}

function parseDate(date: string): number {
  const m = DATE_RE.exec(date);
  if (!m) throw new Error(`Invalid date: ${date}`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).getUTCDate() !== Number(m[3])) throw new Error(`Invalid date: ${date}`);
  return ms;
}

/** `YYYY-MM-DD` plus n calendar days. */
export function addDays(date: string, n: number): string {
  return format(parseDate(date) + n * 86_400_000).slice(0, 10);
}

/** ISO weekday of a `YYYY-MM-DD` date: 1 = Monday .. 7 = Sunday. */
export function isoWeekday(date: string): number {
  const d = new Date(parseDate(date)).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Minutes of a `HH:mm` / `HH:mm:ss` time of day (seconds dropped). */
export function timeToMinutes(time: string): number {
  const m = TIME_RE.exec(time);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`Invalid time: ${time}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Local datetime of `time` on `date`, in minutes since the Manila epoch. */
export function dateTimeToMinute(date: string, time: string): number {
  return toMinute(`${date}T00:00:00`) + timeToMinutes(time);
}

/** Convert an absolute instant (ISO-8601 with `Z` or an offset) to Manila wall time. */
export function instantToManila(iso: string): LocalDateTime {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}(?::?\d{2})?)$/i.test(iso)) {
    // Without an offset Date.parse would use the host timezone.
    throw new Error(`Instant needs an explicit offset: ${iso}`);
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Invalid instant: ${iso}`);
  return format(Math.floor(ms / 1000) * 1000 + MANILA_OFFSET_MIN * 60_000);
}

/** Manila wall time as an ISO-8601 instant string with the fixed `+08:00` offset. */
export function manilaToInstant(ldt: LocalDateTime): string {
  toSecond(ldt);
  return `${ldt.length === 16 ? `${ldt}:00` : ldt}+08:00`;
}
