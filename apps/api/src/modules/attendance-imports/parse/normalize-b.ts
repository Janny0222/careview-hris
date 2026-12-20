import {
  cellToString,
  parseDateCell,
  parseTimeCell,
  type CellValue,
} from '../../../lib/spreadsheet/index.ts';
import {
  normalizeEmployeeNo,
  type DtrNormalizeContext,
  type DtrNormalizeIssue,
} from './normalize-a.ts';

export interface NormalizedDailyRow {
  employeeNo: string | null;
  /** `YYYY-MM-DD`. */
  workDate: string | null;
  /** Minutes after midnight. */
  timeInMin: number | null;
  timeOutMin: number | null;
  breakMinutes: number | null;
  remarks: string | null;
  issues: DtrNormalizeIssue[];
}

export type DailyCells = Partial<
  Record<'employeeNo' | 'date' | 'timeIn' | 'timeOut' | 'breakMinutes' | 'remarks', CellValue>
>;

const MAX_BREAK_MINUTES = 24 * 60;

function breakMinutes(
  v: CellValue | undefined,
): { ok: true; value: number | null } | { ok: false } {
  if (v === undefined || cellToString(v) === '') return { ok: true, value: null };
  const n =
    typeof v === 'number' ? v : /^\d{1,4}$/.test(cellToString(v)) ? Number(cellToString(v)) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > MAX_BREAK_MINUTES) return { ok: false };
  return { ok: true, value: n };
}

/**
 * One Format B (daily summary) row as typed values. Whether a Time Out before Time In is a valid
 * overnight row depends on the day's schedule, so it is decided in validation, not here.
 */
export function normalizeDailyRow(cells: DailyCells, ctx: DtrNormalizeContext): NormalizedDailyRow {
  const issues: DtrNormalizeIssue[] = [];
  const employeeNo = normalizeEmployeeNo(cells.employeeNo, ctx, issues);

  let workDate: string | null = null;
  if (cells.date === undefined || cellToString(cells.date) === '') {
    issues.push({ code: 'REQUIRED', field: 'date', severity: 'ERROR' });
  } else {
    const r = parseDateCell(cells.date, { date1904: ctx.date1904, textFormat: ctx.dateFormat });
    if (r.ok) workDate = r.date;
    else issues.push({ code: r.code, field: 'date', severity: 'ERROR' });
  }

  const times: Record<'timeIn' | 'timeOut', number | null> = { timeIn: null, timeOut: null };
  for (const key of ['timeIn', 'timeOut'] as const) {
    const v = cells[key];
    if (v === undefined || cellToString(v) === '') {
      issues.push({ code: 'REQUIRED', field: key, severity: 'ERROR' });
      continue;
    }
    const r = parseTimeCell(v);
    if (r.ok) times[key] = r.minutes;
    else issues.push({ code: 'INVALID_TIME', field: key, severity: 'ERROR' });
  }

  const brk = breakMinutes(cells.breakMinutes);
  if (!brk.ok) issues.push({ code: 'INVALID_FORMAT', field: 'breakMinutes', severity: 'ERROR' });

  const remarks = cellToString(cells.remarks ?? null);
  return {
    employeeNo,
    workDate,
    timeInMin: times.timeIn,
    timeOutMin: times.timeOut,
    breakMinutes: brk.ok ? brk.value : null,
    remarks: remarks === '' ? null : remarks,
    issues,
  };
}
