import { addDays, type ShiftInstance } from '@careview/payroll-engine';
import { DTR_SUMMARY_DEVICE_ID, type DtrFormat, type ImportRowStatus } from '@careview/shared';
import type { DtrColumnMapping } from '@careview/validation';
import { cellToString, type CellValue, type DateTextFormat } from '../../lib/spreadsheet/index.ts';
import { PROCESSING_STATUSES, type StatusRow } from '../attendance/attendance.repository.ts';
import { shiftKey } from '../schedules/resolve-shift.ts';
import {
  logKey,
  SUPERSEDED_VOID_PREFIX,
  type DtrIssue,
  type DtrLogPayload,
  type DtrRowIssueCode,
  type DtrRowPayload,
  type StoredLogRef,
  type StoredSummaryLog,
} from './imports.repository.ts';
import {
  normalizeDailyRow,
  normalizeRawRow,
  type DtrNormalizeContext,
  type DtrNormalizeIssue,
} from './parse/index.ts';

/** One data row as read from the sheet. */
export interface DtrSourceRow {
  /** 1-based data row: sheet row minus the header row. */
  rowNo: number;
  cells: CellValue[];
  numFmts: (string | undefined)[];
}

export interface ValidatedDtrRow {
  rowNo: number;
  employeeNo: string | null;
  employeeId: string | null;
  status: ImportRowStatus;
  issues: DtrIssue[];
  payload: DtrRowPayload;
  /** The original cells as text, for the error report. */
  cells: string[];
}

/** Everything validation needs from the database, each called once per batch. */
export interface DtrValidationLookups {
  employeesByNo(nos: string[]): Promise<Map<string, { id: string; archived: boolean }>>;
  statusRows(ids: string[], from: string, to: string): Promise<StatusRow[]>;
  lockedDates(from: string, to: string): Promise<Set<string>>;
  /**
   * Resolved shifts keyed by `shiftKey(employeeId, date)`: Format B's overnight rule, and Format
   * A's overnight tolerance on the day after an employee's last active day.
   */
  shifts(ids: string[], from: string, to: string): Promise<Map<string, ShiftInstance>>;
  /** Stored logs by idempotency key whose Manila date is in `[from, to]`, voided ones included. */
  existingLogKeys(nos: string[], from: string, to: string): Promise<Map<string, StoredLogRef>>;
  /** Live stored SUMMARY logs whose Manila date is in `[from, to]` (Format B only). */
  summaryLogs(nos: string[], from: string, to: string): Promise<StoredSummaryLog[]>;
  /** Stored declared breaks of the work dates in `[from, to]` (Format B only). */
  declaredBreaks(
    ids: string[],
    from: string,
    to: string,
  ): Promise<{ employeeId: string; workDate: string; minutes: number }[]>;
}

export interface DtrValidationContext {
  format: DtrFormat;
  mapping: DtrColumnMapping;
  dateFormat: DateTextFormat;
  date1904: boolean;
  /** The company's employee-number pad length (0 = none). */
  padLength: number;
  rangeStart: string;
  rangeEnd: string;
  lookups: DtrValidationLookups;
}

const MESSAGES: Record<DtrRowIssueCode, string> = {
  UNKNOWN_EMPLOYEE: 'Employee number not found in the masterlist',
  EMPLOYEE_SEPARATED:
    'The employee is not active on this date (separated, archived or not yet hired)',
  INVALID_DATETIME: 'Not a valid date and time',
  AMBIGUOUS_DATE: 'The date could be month/day or day/month; choose the date format in the mapping',
  INVALID_TIME: 'Not a valid time',
  TIME_OUT_BEFORE_IN:
    'Time Out is earlier than Time In, and the schedule of that day does not cross midnight',
  OUT_OF_RANGE: 'The date is outside the import range',
  PERIOD_LOCKED: 'The date is in a payroll period whose attendance is approved',
  DUPLICATE_IN_FILE: 'Repeats an earlier row of this file; the first one is kept',
  ALREADY_IMPORTED: 'Already imported; it will be skipped',
  INVALID_LOG_TYPE: 'Log type must be IN, OUT or blank',
  PADDED: 'The employee number was a number; leading zeros were added',
  NUMERIC_EMPLOYEE_NO: 'The employee number was a number and may have lost its leading zeros',
  MISSING_TYPE: 'No log type; it is inferred from the order of the day',
  SUMMARY_CHANGED:
    'This day was imported before with different times or break; the earlier summary is replaced',
  REQUIRED: 'Required',
  INVALID_FORMAT: 'Invalid value',
  INVALID_DATE: 'Not a valid date',
};

const issue = (
  code: DtrRowIssueCode,
  severity: DtrIssue['severity'],
  field?: string,
): DtrIssue => ({ code, ...(field && { field }), severity, message: MESSAGES[code] });

const fromNormalize = (i: DtrNormalizeIssue): DtrIssue => issue(i.code, i.severity, i.field);

const LOOKUP_CHUNK = 1000;
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}:00`;

async function chunked<T>(items: string[], fn: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < items.length; i += LOOKUP_CHUNK) {
    out.push(...(await fn(items.slice(i, i + LOOKUP_CHUNK))));
  }
  return out;
}

/** A row after the cell checks, before the checks that need the database. */
interface Draft {
  rowNo: number;
  cells: string[];
  employeeNo: string | null;
  issues: DtrIssue[];
  /** The calendar date the row's checks use: the log's Manila date (A), the work date (B). */
  date: string | null;
  payload: DtrRowPayload;
  /** Format B: minutes after midnight, for the overnight rule. */
  times?: { inMin: number; outMin: number };
}

function cellOf(row: DtrSourceRow, col: number | undefined): CellValue | undefined {
  return col === undefined ? undefined : (row.cells[col] ?? null);
}

function draftRow(row: DtrSourceRow, ctx: DtrValidationContext): Draft {
  const m = ctx.mapping;
  const normCtx: DtrNormalizeContext = {
    dateFormat: ctx.dateFormat,
    date1904: ctx.date1904,
    padLength: ctx.padLength,
    ...(m.employeeNo !== undefined && { employeeNoNumFmt: row.numFmts[m.employeeNo] }),
  };
  const cells = row.cells.map(cellToString);
  if (ctx.format === 'A') {
    const n = normalizeRawRow(
      {
        employeeNo: cellOf(row, m.employeeNo),
        timestamp: cellOf(row, m.timestamp),
        logType: cellOf(row, m.logType),
        deviceId: cellOf(row, m.deviceId),
      },
      normCtx,
    );
    return {
      rowNo: row.rowNo,
      cells,
      employeeNo: n.employeeNo,
      issues: n.issues.map(fromNormalize),
      date: n.loggedAt?.slice(0, 10) ?? null,
      payload: {
        logs: n.loggedAt ? [{ at: n.loggedAt, type: n.logType, deviceId: n.deviceId }] : [],
        workDate: null,
        breakMinutes: null,
      },
    };
  }
  const n = normalizeDailyRow(
    {
      employeeNo: cellOf(row, m.employeeNo),
      date: cellOf(row, m.date),
      timeIn: cellOf(row, m.timeIn),
      timeOut: cellOf(row, m.timeOut),
      breakMinutes: cellOf(row, m.breakMinutes),
      remarks: cellOf(row, m.remarks),
    },
    normCtx,
  );
  const times =
    n.timeInMin !== null && n.timeOutMin !== null
      ? { inMin: n.timeInMin, outMin: n.timeOutMin }
      : undefined;
  return {
    rowNo: row.rowNo,
    cells,
    employeeNo: n.employeeNo,
    issues: n.issues.map(fromNormalize),
    date: n.workDate,
    payload: { logs: [], workDate: n.workDate, breakMinutes: n.breakMinutes, remarks: n.remarks },
    ...(times && { times }),
  };
}

const hasError = (issues: DtrIssue[]) => issues.some((i) => i.severity === 'ERROR');

/**
 * Validates every row of a DTR batch (doc 08 §6-7). Cell problems come from the Task 7
 * normalizers; then, per row: UNKNOWN_EMPLOYEE (no employee with that number),
 * OUT_OF_RANGE (Format A: the log's Manila date outside `[start, end + 1]`, Decision 16; Format B:
 * the work date outside `[start, end]`), PERIOD_LOCKED (that date is in an APPROVED period),
 * EMPLOYEE_SEPARATED (an archived employee, or not active for processing on that date; a Format A
 * log on the day after the last active day is accepted only when that last day's resolved shift is
 * a workday crossing midnight, for its OUT), the Format B overnight rule
 * (Decision 14: Time Out before Time In is the next day only when that day's resolved shift
 * crosses midnight, else TIME_OUT_BEFORE_IN), DUPLICATE_IN_FILE (first kept; Format A: same
 * employee, timestamp and type; Format B: same employee and date), ALREADY_IMPORTED (every log
 * already stored, Decision 15; a log voided by a person counts as stored) and SUMMARY_CHANGED
 * (Format B day stored before with other times or break, F12, or whose logs an earlier import
 * voided as superseded: `restores` lists them). Status: any ERROR is INVALID, else a repeat is
 * DUPLICATE, else any WARNING is WARNING, else VALID.
 */
export async function validateDtrRows(
  rows: DtrSourceRow[],
  ctx: DtrValidationContext,
): Promise<ValidatedDtrRow[]> {
  const { format, rangeStart, rangeEnd, lookups } = ctx;
  const drafts = rows.map((r) => draftRow(r, ctx));
  const windowEnd = format === 'A' ? addDays(rangeEnd, 1) : rangeEnd;

  const nos = [...new Set(drafts.flatMap((d) => (d.employeeNo ? [d.employeeNo] : [])))];
  const employees = new Map(await chunked(nos, async (c) => [...(await lookups.employeesByNo(c))]));
  const liveId = (no: string | null) => {
    const e = no === null ? undefined : employees.get(no);
    return e && !e.archived ? e.id : null;
  };
  const archived = (no: string | null) => no !== null && employees.get(no)?.archived === true;
  const ids = [...new Set(nos.flatMap((no) => liveId(no) ?? []))];
  const knownNos = nos.filter((no) => liveId(no) !== null);

  // Lookups cover a day either side: the overnight tolerance reads the previous day's status.
  const statusRows = await chunked(ids, (c) =>
    lookups.statusRows(c, addDays(rangeStart, -1), windowEnd),
  );
  const locked = await lookups.lockedDates(rangeStart, windowEnd);
  const existing = new Map(
    await chunked(knownNos, async (c) => [
      ...(await lookups.existingLogKeys(c, rangeStart, addDays(rangeEnd, 1))),
    ]),
  );
  let shifts = new Map<string, ShiftInstance>();
  let summaries: StoredSummaryLog[] = [];
  let breaks = new Map<string, number>();
  if (format === 'B') {
    shifts = new Map(
      await chunked(ids, async (c) => [...(await lookups.shifts(c, rangeStart, rangeEnd))]),
    );
    summaries = await chunked(knownNos, (c) =>
      lookups.summaryLogs(c, rangeStart, addDays(rangeEnd, 1)),
    );
    breaks = new Map(
      (await chunked(ids, (c) => lookups.declaredBreaks(c, rangeStart, rangeEnd))).map((b) => [
        shiftKey(b.employeeId, b.workDate),
        b.minutes,
      ]),
    );
  }

  const active = new Set<string>(PROCESSING_STATUSES);
  const statusByEmployee = new Map<string, StatusRow[]>();
  for (const r of statusRows) {
    const list = statusByEmployee.get(r.employeeId) ?? [];
    list.push(r);
    statusByEmployee.set(r.employeeId, list);
  }
  const activeOn = (employeeId: string, date: string) =>
    (statusByEmployee.get(employeeId) ?? []).some(
      (r) =>
        active.has(r.status) && r.validFrom <= date && (r.validTo === null || r.validTo >= date),
    );
  // Format A: a log on a day the employee is not active, the day after an active one, is kept
  // only for an overnight shift ending that morning; those employees' shifts are resolved here.
  if (format === 'A') {
    const tolerance = new Set<string>();
    for (const d of drafts) {
      const id = liveId(d.employeeNo);
      if (id === null || d.date === null || d.date < rangeStart || d.date > windowEnd) continue;
      if (!activeOn(id, d.date) && activeOn(id, addDays(d.date, -1))) tolerance.add(id);
    }
    shifts = new Map(
      await chunked([...tolerance], async (c) => [
        ...(await lookups.shifts(c, addDays(rangeStart, -1), rangeEnd)),
      ]),
    );
  }
  const overnightBefore = (employeeId: string, date: string) => {
    const prev = addDays(date, -1);
    const day = shifts.get(shiftKey(employeeId, prev))?.day;
    return activeOn(employeeId, prev) && day?.isRestDay === false && day.crossesMidnight;
  };

  const summariesByDay = new Map<string, StoredSummaryLog[]>();
  for (const s of summaries) {
    const key = `${s.employeeNo}|${s.workDate}`;
    summariesByDay.set(key, [...(summariesByDay.get(key) ?? []), s]);
  }

  const seen = new Set<string>();
  return drafts.map((d): ValidatedDtrRow => {
    const issues = [...d.issues];
    const employeeId = liveId(d.employeeNo);
    if (archived(d.employeeNo)) {
      issues.push(issue('EMPLOYEE_SEPARATED', 'ERROR', 'employeeNo'));
    } else if (d.employeeNo !== null && employeeId === null) {
      issues.push(issue('UNKNOWN_EMPLOYEE', 'ERROR', 'employeeNo'));
    }
    const dateField = format === 'A' ? 'timestamp' : 'date';
    const inRange = d.date !== null && d.date >= rangeStart && d.date <= windowEnd;
    if (d.date !== null && !inRange) issues.push(issue('OUT_OF_RANGE', 'ERROR', dateField));
    if (d.date !== null && inRange) {
      if (locked.has(d.date)) issues.push(issue('PERIOD_LOCKED', 'ERROR', dateField));
      if (employeeId !== null) {
        const ok =
          activeOn(employeeId, d.date) || (format === 'A' && overnightBefore(employeeId, d.date));
        if (!ok) issues.push(issue('EMPLOYEE_SEPARATED', 'ERROR', 'employeeNo'));
      }
    }

    // Format B: the IN on the work date; the OUT the same day, or the next on an overnight shift.
    if (format === 'B' && d.date !== null && d.times) {
      const { inMin, outMin } = d.times;
      let outDate: string | null = d.date;
      if (outMin <= inMin) {
        const day = employeeId ? shifts.get(shiftKey(employeeId, d.date))?.day : undefined;
        const overnight = outMin < inMin && day?.isRestDay === false && day.crossesMidnight;
        outDate = overnight ? addDays(d.date, 1) : null;
        if (!overnight && employeeId !== null && inRange) {
          issues.push(issue('TIME_OUT_BEFORE_IN', 'ERROR', 'timeOut'));
        }
      }
      if (outDate !== null) {
        const logs: DtrLogPayload[] = [
          { at: `${d.date}T${clock(inMin)}`, type: 'IN', deviceId: DTR_SUMMARY_DEVICE_ID },
          { at: `${outDate}T${clock(outMin)}`, type: 'OUT', deviceId: DTR_SUMMARY_DEVICE_ID },
        ];
        d.payload.logs = logs;
      }
    }

    const invalid = hasError(issues);
    let duplicate = false;
    if (!invalid && d.employeeNo !== null) {
      const log = d.payload.logs[0];
      const key =
        format === 'A'
          ? JSON.stringify([d.employeeNo, log?.at, log?.type])
          : JSON.stringify([d.employeeNo, d.date]);
      duplicate = seen.has(key);
      seen.add(key);
      if (duplicate) issues.push(issue('DUPLICATE_IN_FILE', 'WARNING', 'employeeNo'));
    }

    if (!invalid && !duplicate && d.employeeNo !== null && employeeId !== null) {
      const no = d.employeeNo;
      const refs = d.payload.logs.map((l) => existing.get(logKey(no, l.at, l.type, l.deviceId)));
      if (format === 'A') {
        if (refs.length > 0 && refs.every(Boolean))
          issues.push(issue('ALREADY_IMPORTED', 'WARNING'));
      } else {
        // A SUMMARY log an earlier import voided as superseded comes back; a person's void stands.
        const restores = refs
          .filter(
            (r): r is StoredLogRef => r?.voidReason?.startsWith(SUPERSEDED_VOID_PREFIX) === true,
          )
          .filter((r) => r.deviceId === DTR_SUMMARY_DEVICE_ID)
          .map((r) => r.id);
        const allStored =
          refs.length > 0 && refs.every((r) => r !== undefined && !restores.includes(r.id));
        const stored = summariesByDay.get(`${no}|${d.date}`) ?? [];
        const fresh = new Set(d.payload.logs.map((l) => `${l.at}|${l.type}`));
        const supersedes = stored.filter((s) => !fresh.has(`${s.at}|${s.type}`)).map((s) => s.id);
        const storedBreak = breaks.get(shiftKey(employeeId, d.date!)) ?? null;
        const breakChanged = stored.length > 0 && storedBreak !== d.payload.breakMinutes;
        if (supersedes.length > 0 || restores.length > 0 || (allStored && breakChanged)) {
          d.payload.supersedes = supersedes.sort();
          if (restores.length > 0) d.payload.restores = restores.sort();
          issues.push(issue('SUMMARY_CHANGED', 'WARNING'));
        } else if (allStored) {
          issues.push(issue('ALREADY_IMPORTED', 'WARNING'));
        }
      }
    }

    const status: ImportRowStatus = invalid
      ? 'INVALID'
      : duplicate
        ? 'DUPLICATE'
        : issues.length > 0
          ? 'WARNING'
          : 'VALID';
    return {
      rowNo: d.rowNo,
      employeeNo: d.employeeNo,
      employeeId,
      status,
      issues,
      payload: d.payload,
      cells: d.cells,
    };
  });
}
