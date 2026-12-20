import type { DateTextFormat } from './dates.ts';
import { excelSerialToIsoDate } from './dates.ts';
import type { CellValue } from './text.ts';

/** `YYYY-MM-DDTHH:mm:ss`, Asia/Manila wall time with no offset (the engine's LocalDateTime). */
export type LocalDateTime = string;

export type DateTimeParse =
  { ok: true; value: LocalDateTime } | { ok: false; code: 'INVALID_DATETIME' | 'AMBIGUOUS_DATE' };

const DAY_SECONDS = 86_400;
const BAD = { ok: false, code: 'INVALID_DATETIME' } as const;
const pad = (n: number): string => String(n).padStart(2, '0');

function ldt(date: string, seconds: number): LocalDateTime {
  return `${date}T${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
}

function realDate(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Seconds of the day from `H:mm[:ss]` with an optional AM/PM; null if it is not a clock time. */
function clockSeconds(h: string, m: string, s: string | undefined, ampm: string | undefined) {
  let hour = Number(h);
  const minute = Number(m);
  const second = s === undefined ? 0 : Number(s);
  if (minute > 59 || second > 59) return null;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  } else if (hour > 23) return null;
  return hour * 3600 + minute * 60 + second;
}

const TIME_PART = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?`;
const ISO_DT = new RegExp(String.raw`^(\d{4})-(\d{2})-(\d{2})[ T]${TIME_PART}$`);
const SLASH_DT = new RegExp(String.raw`^(\d{1,2})/(\d{1,2})/(\d{4})\s+${TIME_PART}$`);

/**
 * A timestamp cell, read as Asia/Manila wall time and never shifted. ExcelJS hands a date-time cell
 * over as a Date whose UTC fields are the wall clock, so those fields are read as they are. Excel
 * serials (either epoch) and ISO text are always accepted; slash text only when the mapping chose
 * MDY or DMY (under ISO it is `AMBIGUOUS_DATE`).
 */
export function parseDateTimeCell(
  v: CellValue,
  opts: { format: DateTextFormat; date1904: boolean },
): DateTimeParse {
  if (v instanceof Date) {
    const ms = v.getTime();
    if (Number.isNaN(ms)) return BAD;
    const secs = Math.round(ms / 1000);
    const day = Math.floor(secs / DAY_SECONDS);
    const date = realDate(...ymd(new Date(day * DAY_SECONDS * 1000)));
    return date ? { ok: true, value: ldt(date, secs - day * DAY_SECONDS) } : BAD;
  }
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return BAD;
    let day = Math.floor(v);
    let secs = Math.round((v - day) * DAY_SECONDS);
    if (secs === DAY_SECONDS) {
      day += 1;
      secs = 0;
    }
    const date = excelSerialToIsoDate(day, opts.date1904);
    return date ? { ok: true, value: ldt(date, secs) } : BAD;
  }
  if (typeof v !== 'string') return BAD;
  const s = v.trim();
  const isoMatch = ISO_DT.exec(s);
  if (isoMatch) {
    const date = realDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    const secs = clockSeconds(isoMatch[4]!, isoMatch[5]!, isoMatch[6], isoMatch[7]);
    return date && secs !== null ? { ok: true, value: ldt(date, secs) } : BAD;
  }
  const slash = SLASH_DT.exec(s);
  if (slash) {
    if (opts.format === 'ISO') return { ok: false, code: 'AMBIGUOUS_DATE' };
    const [a, b, y] = [Number(slash[1]), Number(slash[2]), Number(slash[3])];
    const date = opts.format === 'MDY' ? realDate(y, a, b) : realDate(y, b, a);
    const secs = clockSeconds(slash[4]!, slash[5]!, slash[6], slash[7]);
    return date && secs !== null ? { ok: true, value: ldt(date, secs) } : BAD;
  }
  return BAD;
}

function ymd(d: Date): [number, number, number] {
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

const TIME_ONLY = new RegExp(`^${TIME_PART}$`);

/**
 * A time of day as minutes after midnight (seconds are dropped). Text: `HH:mm`, `H:mm`,
 * `HH:mm:ss`, `h:mm AM/PM`. Numbers are Excel fractions of a day (a date part is ignored); a Date
 * contributes its UTC clock fields.
 */
export function parseTimeCell(v: CellValue): { ok: true; minutes: number } | { ok: false } {
  let secs: number | null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return { ok: false };
    secs = ((Math.round(v.getTime() / 1000) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  } else if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return { ok: false };
    secs = Math.round((v - Math.floor(v)) * DAY_SECONDS) % DAY_SECONDS;
  } else if (typeof v === 'string') {
    const m = TIME_ONLY.exec(v.trim());
    secs = m ? clockSeconds(m[1]!, m[2]!, m[3], m[4]) : null;
  } else return { ok: false };
  return secs === null ? { ok: false } : { ok: true, minutes: Math.floor(secs / 60) };
}
