import type { CellValue } from './text.ts';

export type DateTextFormat = 'ISO' | 'MDY' | 'DMY';
export type DateParse =
  { ok: true; date: string } | { ok: false; code: 'INVALID_DATE' | 'AMBIGUOUS_DATE' };

const DAY_MS = 86_400_000;
const MAX_SERIAL_1900 = 2_958_465; // 9999-12-31

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * An Excel date serial as `YYYY-MM-DD`. The fractional time is dropped. Serial 60 (the fictitious
 * 1900-02-29), serials below 1 (below 0 in the 1904 system) and serials past 9999-12-31 give null.
 */
export function excelSerialToIsoDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial)) return null;
  const day = Math.floor(serial);
  if (date1904) {
    if (day < 0 || day > MAX_SERIAL_1900 - 1462) return null;
    return iso(Date.UTC(1904, 0, 1) + day * DAY_MS);
  }
  if (day < 1 || day === 60 || day > MAX_SERIAL_1900) return null;
  // Serials 1-59 sit before Excel's phantom leap day, so they count from 1899-12-31.
  const epoch = day < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  return iso(epoch + day * DAY_MS);
}

function realDate(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2100) return null;
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return iso(ms);
}

/**
 * A date cell: a Date (its UTC calendar day), an Excel serial, ISO text (always), or slash text
 * (only when the mapping chose MDY or DMY; under ISO it is ambiguous).
 */
export function parseDateCell(
  v: CellValue,
  opts: { date1904: boolean; textFormat: DateTextFormat },
): DateParse {
  const bad = { ok: false, code: 'INVALID_DATE' } as const;
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? bad : { ok: true, date: iso(v.getTime()) };
  }
  if (typeof v === 'number') {
    const date = excelSerialToIsoDate(v, opts.date1904);
    return date ? { ok: true, date } : bad;
  }
  if (typeof v !== 'string') return bad;
  const s = v.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (isoMatch) {
    const date = realDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    return date ? { ok: true, date } : bad;
  }
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (slash) {
    if (opts.textFormat === 'ISO') return { ok: false, code: 'AMBIGUOUS_DATE' };
    const [a, b, y] = [Number(slash[1]), Number(slash[2]), Number(slash[3])];
    const date = opts.textFormat === 'MDY' ? realDate(y, a, b) : realDate(y, b, a);
    return date ? { ok: true, date } : bad;
  }
  return bad;
}
