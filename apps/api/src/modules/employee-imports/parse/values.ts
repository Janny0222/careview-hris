import { money, toMoneyString } from '@careview/payroll-engine';
import type { GovIdType } from '@careview/shared';
import { govIdsSchema, moneySchema, normalizeEmployeeNo } from '@careview/validation';
import { normalizeText, type CellValue } from './text.ts';

/** `₱12,000.50`, `12000.5` or a number to a 2-decimal string. Never returns a JS number. */
export function parseMoney(v: CellValue): { ok: true; value: string } | { ok: false } {
  let text: string;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { ok: false };
    text = String(Number(v.toPrecision(15)));
  } else if (typeof v === 'string') {
    text = v.replace(/[₱,\s]/g, '');
  } else return { ok: false };
  if (!/^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(text)) return { ok: false };
  const d = money(text);
  if (!d.isFinite() || d.lte(0) || d.decimalPlaces() > 2) return { ok: false };
  const value = toMoneyString(d);
  return moneySchema.safeParse(value).success ? { ok: true, value } : { ok: false };
}

export interface EmployeeNoParse {
  value: string;
  warning?: 'PADDED' | 'NUMERIC_EMPLOYEE_NO';
}

/**
 * An employee number from a cell. Text keeps its leading zeros. A number lost them in the source:
 * a `0000` format restores them silently; otherwise it is padded (warning PADDED) when the pad
 * setting is above 0, and flagged (NUMERIC_EMPLOYEE_NO) when it is not. Never silently `7`.
 */
export function parseEmployeeNoCell(
  v: CellValue,
  opts: { numFmt?: string; padLength: number },
): EmployeeNoParse {
  if (typeof v !== 'number') {
    return { value: normalizeEmployeeNo(normalizeText(v === null ? '' : String(v))) };
  }
  const digits = String(Math.trunc(v));
  if (opts.numFmt && /^0+$/.test(opts.numFmt)) {
    return { value: digits.padStart(opts.numFmt.length, '0') };
  }
  if (opts.padLength > 0) return { value: digits.padStart(opts.padLength, '0'), warning: 'PADDED' };
  return { value: digits, warning: 'NUMERIC_EMPLOYEE_NO' };
}

/** SSS, PhilHealth, Pag-IBIG or TIN digits (spaces and dashes stripped; lengths per the schema). */
export function parseGovId(
  type: GovIdType,
  v: CellValue,
): { ok: true; digits: string } | { ok: false } {
  if (typeof v !== 'string' && typeof v !== 'number') return { ok: false };
  const s = String(v).trim();
  if (!/^[\d\s-]+$/.test(s)) return { ok: false };
  const r = govIdsSchema.shape[type].safeParse(s);
  return r.success && typeof r.data === 'string' ? { ok: true, digits: r.data } : { ok: false };
}

/** `+639XXXXXXXXX` from `09XXXXXXXXX`, `639XXXXXXXXX` or `+639XXXXXXXXX`; else null. */
export function parseMobile(v: CellValue): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\s()-]/g, '');
  if (/^09\d{9}$/.test(s)) return `+63${s.slice(1)}`;
  if (/^\+?639\d{9}$/.test(s)) return `+${s.replace('+', '')}`;
  return null;
}
