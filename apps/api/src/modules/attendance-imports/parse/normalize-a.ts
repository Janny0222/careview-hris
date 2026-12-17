import type { DtrIssueCode, ImportIssueCode } from '@careview/shared';
import {
  cellToString,
  parseDateTimeCell,
  parseEmployeeNoCell,
  type CellValue,
  type DateTextFormat,
  type LocalDateTime,
} from '../../../lib/spreadsheet/index.ts';

/** The codes a DTR row can carry: the DTR codes plus the cell checks shared with the employee import. */
export type DtrNormalizeIssueCode =
  DtrIssueCode | Extract<ImportIssueCode, 'REQUIRED' | 'INVALID_FORMAT' | 'INVALID_DATE'>;

export interface DtrNormalizeIssue {
  code: DtrNormalizeIssueCode;
  field: string;
  /** WARNING for a value that was repaired or inferred, ERROR for a row that cannot be used. */
  severity: 'WARNING' | 'ERROR';
}

export interface DtrNormalizeContext {
  dateFormat: DateTextFormat;
  date1904: boolean;
  /** The company's employee-number pad length (0 = none). */
  padLength: number;
  /** The number format of the employee number cell, to restore leading zeros of a `0000` format. */
  employeeNoNumFmt?: string;
}

export interface NormalizedRawRow {
  employeeNo: string | null;
  loggedAt: LocalDateTime | null;
  /** null when the device gave no type (the engine infers it by alternation). */
  logType: 'IN' | 'OUT' | null;
  deviceId: string | null;
  issues: DtrNormalizeIssue[];
}

export type RawCells = Partial<
  Record<'employeeNo' | 'timestamp' | 'logType' | 'deviceId', CellValue>
>;

const IN_TYPES = new Set(['in', 'i', 'checkin', 'cin', 'clockin', 'timein']);
const OUT_TYPES = new Set(['out', 'o', 'checkout', 'cout', 'clockout', 'timeout']);

/** `IN`, `OUT`, or null for blank; undefined for text that is neither (INVALID_LOG_TYPE). */
export function parseLogType(v: CellValue): 'IN' | 'OUT' | null | undefined {
  const text = cellToString(v);
  if (text === '') return null;
  const n = text.toLowerCase().replace(/[^a-z]/g, '');
  if (IN_TYPES.has(n)) return 'IN';
  if (OUT_TYPES.has(n)) return 'OUT';
  return undefined;
}

/** The employee number cell shared by both formats. */
export function normalizeEmployeeNo(
  v: CellValue | undefined,
  ctx: DtrNormalizeContext,
  issues: DtrNormalizeIssue[],
): string | null {
  if (v === undefined || cellToString(v) === '') {
    issues.push({ code: 'REQUIRED', field: 'employeeNo', severity: 'ERROR' });
    return null;
  }
  const parsed = parseEmployeeNoCell(v, { numFmt: ctx.employeeNoNumFmt, padLength: ctx.padLength });
  if (parsed.warning) {
    issues.push({ code: parsed.warning, field: 'employeeNo', severity: 'WARNING' });
  }
  return parsed.value === '' ? null : parsed.value;
}

/**
 * One Format A (raw punch) row as typed values. It reports cell-level problems only; unknown
 * employees, range, duplicates and locks belong to validation.
 */
export function normalizeRawRow(cells: RawCells, ctx: DtrNormalizeContext): NormalizedRawRow {
  const issues: DtrNormalizeIssue[] = [];
  const employeeNo = normalizeEmployeeNo(cells.employeeNo, ctx, issues);

  let loggedAt: LocalDateTime | null = null;
  if (cells.timestamp === undefined || cellToString(cells.timestamp) === '') {
    issues.push({ code: 'REQUIRED', field: 'timestamp', severity: 'ERROR' });
  } else {
    const r = parseDateTimeCell(cells.timestamp, {
      format: ctx.dateFormat,
      date1904: ctx.date1904,
    });
    if (r.ok) loggedAt = r.value;
    else issues.push({ code: r.code, field: 'timestamp', severity: 'ERROR' });
  }

  const type = parseLogType(cells.logType ?? null);
  let logType: 'IN' | 'OUT' | null = null;
  if (type === undefined) {
    issues.push({ code: 'INVALID_LOG_TYPE', field: 'logType', severity: 'ERROR' });
  } else {
    logType = type;
    if (type === null) issues.push({ code: 'MISSING_TYPE', field: 'logType', severity: 'WARNING' });
  }

  const device = cellToString(cells.deviceId ?? null);
  return { employeeNo, loggedAt, logType, deviceId: device === '' ? null : device, issues };
}
