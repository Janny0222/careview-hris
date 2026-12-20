/**
 * Writes the synthetic DTR import fixtures (seeded, deterministic, no real data) and asserts they
 * match `dtr-contract.ts`:
 *   pnpm --filter @careview/api fixtures:dtr
 * Expected record flags are checked against the real attendance engine, and both files are read
 * back through the importer's own parsing, so the contract cannot drift from the bytes.
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GOLDEN_CASES,
  GOLDEN_POLICY,
  GOLDEN_SHIFTS,
  addDays,
  attributeLogs,
  processDay,
  type AttendanceLog,
  type ShiftInstance,
} from '@careview/payroll-engine';
import ExcelJS from 'exceljs';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { readXlsx } from '../../src/lib/spreadsheet/index.ts';
import {
  normalizeDailyRow,
  normalizeRawRow,
} from '../../src/modules/attendance-imports/parse/index.ts';
import {
  DTR_A_DATA_ROWS,
  DTR_A_HEADERS,
  DTR_A_HEADER_ROW,
  DTR_A_RECORDS,
  DTR_A_RECORD_COUNT,
  DTR_A_ROWS,
  DTR_A_SHEET,
  DTR_A_STATS,
  DTR_B_DATA_ROWS,
  DTR_B_HEADERS,
  DTR_B_HEADER_ROW,
  DTR_B_RECORDS,
  DTR_B_RECORD_COUNT,
  DTR_B_ROWS,
  DTR_B_SHEET,
  DTR_B_STATS,
  DTR_FIXTURE_DEFAULT_RECORD,
  DTR_FIXTURE_EMPLOYEES,
  DTR_FIXTURE_RANGE,
  DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO,
  type DtrExpectedRecord,
  type DtrExpectedStats,
} from './dtr-contract.ts';

const here = dirname(fileURLToPath(import.meta.url));
const OUT_A = resolve(here, 'dtr-format-a.xlsx');
const OUT_B = resolve(here, 'dtr-format-b.xlsx');
/** The same Format A bytes for the e2e journeys (e2e/attendance.spec.ts). */
const OUT_A_E2E = resolve(here, '../../../../e2e/fixtures/dtr-format-a-e2e.xlsx');
const FIXED_DATE = new Date(Date.UTC(2026, 0, 1));
/**
 * fflate writes a zip entry's DOS mtime from the Date's local-time getters, so a UTC instant gives
 * different bytes per machine timezone. Local midnight has the same local fields in every
 * timezone, so the output is byte-identical anywhere.
 */
const ZIP_MTIME = new Date(2026, 0, 1);

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261201);
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

const pad = (n: number) => String(n).padStart(2, '0');
/** `HH:mm:ss` from minutes after midnight (wraps past 24h) and seconds. */
const clock = (min: number, sec = 0) =>
  `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}:${pad(sec)}`;

const SCHEDULE_OF = new Map<string, 'DTR-DAY' | 'DTR-NIGHT'>(
  DTR_FIXTURE_EMPLOYEES.map((e) => [e.employeeNo, e.schedule]),
);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const isWorkday = (date: string) => weekday(date) >= 1 && weekday(date) <= 5;
const allDates: string[] = [];
for (let d: string = DTR_FIXTURE_RANGE.start; d <= DTR_FIXTURE_RANGE.end; d = addDays(d, 1)) {
  allDates.push(d);
}
const workdays = allDates.filter(isWorkday);

function shiftFor(employeeNo: string, workDate: string): ShiftInstance {
  const night = SCHEDULE_OF.get(employeeNo) === 'DTR-NIGHT';
  const base = !isWorkday(workDate)
    ? GOLDEN_SHIFTS.REST
    : night
      ? GOLDEN_SHIFTS.NIGHT
      : GOLDEN_SHIFTS.FIXED;
  return { ...base, workDate };
}

type Status = 'VALID' | 'WARNING' | 'INVALID' | 'DUPLICATE';
type TsCell = 'EXCEL' | 'ISO_TEXT' | { text: string };

// ---------------------------------------------------------------------------------------------
// Format A
// ---------------------------------------------------------------------------------------------

interface LogRow {
  employeeNo: string;
  /** The instant the row means, Manila wall time, `YYYY-MM-DDTHH:mm:ss`. */
  at: string;
  type: 'IN' | 'OUT' | null;
  /** How the type is written (`C/In` style or plain). */
  typeText: string | null;
  device: string | null;
  cell: TsCell;
  status: Status;
  code?: string;
  tag: string;
}

const rowsA: LogRow[] = [];

function punch(
  employeeNo: string,
  date: string,
  time: string,
  type: 'IN' | 'OUT' | null,
  cell: TsCell,
  tag = 'normal',
  style: 'PLAIN' | 'DEVICE' = 'PLAIN',
): LogRow {
  const typeText =
    type === null ? null : style === 'DEVICE' ? (type === 'IN' ? 'C/In' : 'C/Out') : type;
  const row: LogRow = {
    employeeNo,
    at: `${date}T${time}`,
    type,
    typeText,
    device: 'DEV-01',
    cell,
    status: type === null ? 'WARNING' : 'VALID',
    ...(type === null ? { code: 'MISSING_TYPE' } : {}),
    tag,
  };
  rowsA.push(row);
  return row;
}

/** A golden case's logs on `date` (the case's D+1 becomes date + 1). */
function golden(id: string, employeeNo: string, date: string, cell: TsCell): void {
  const c = GOLDEN_CASES.find((g) => g.id === id)!;
  for (const l of c.logs) {
    const [d, t] = l.at.split('T') as [string, string];
    punch(employeeNo, d === '2026-12-01' ? date : addDays(date, 1), t, l.type, cell, id);
  }
}

function dayFiller(
  employeeNo: string,
  date: string,
  cell: TsCell,
  lunch: boolean,
  style: 'PLAIN' | 'DEVICE',
) {
  const sec = () => between(0, 59);
  punch(employeeNo, date, clock(480 - between(1, 12), sec()), 'IN', cell, 'normal', style);
  if (lunch) {
    const out = 720 + between(0, 6);
    punch(employeeNo, date, clock(out, sec()), 'OUT', cell, 'normal', style);
    // exactly 60 minutes later, so the break is neither short nor over
    punch(employeeNo, date, clock(out + 60, sec()), 'IN', cell, 'normal', style);
  }
  punch(employeeNo, date, clock(1020 + between(0, 14), sec()), 'OUT', cell, 'normal', style);
}

function nightFiller(employeeNo: string, date: string, cell: TsCell) {
  punch(employeeNo, date, clock(1320 - between(1, 10), between(0, 59)), 'IN', cell);
  punch(employeeNo, addDays(date, 1), clock(420 + between(0, 9), between(0, 59)), 'OUT', cell);
}

const goldenDay: Record<string, string> = {
  G1: '2026-12-01',
  G2: '2026-12-02',
  G3: '2026-12-03',
  G4: '2026-12-04',
  G5: '2026-12-07',
};

function buildRowsA(): LogRow[] {
  // 0901: the golden days, then plain two-punch days
  for (const [id, date] of Object.entries(goldenDay)) golden(id, '0901', date, 'EXCEL');
  for (const d of workdays)
    if (!Object.values(goldenDay).includes(d)) dayFiller('0901', d, 'EXCEL', false, 'PLAIN');
  // 0902: ISO text timestamps; G12 (no types) on the first day, lunch punches after
  golden('G12', '0902', '2026-12-01', 'ISO_TEXT');
  for (const d of workdays.slice(1)) dayFiller('0902', d, 'ISO_TEXT', true, 'PLAIN');
  // 0903: Excel cells, device-style types, one row past the range end
  for (const d of workdays) dayFiller('0903', d, 'EXCEL', true, 'DEVICE');
  const out = punch('0903', '2026-12-18', '08:00:00', 'IN', 'EXCEL', 'outOfRange');
  out.status = 'INVALID';
  out.code = 'OUT_OF_RANGE';
  // 0904: ISO text, lunch punches, an ambiguous slash date and an exact repeat of one row
  for (const d of workdays) dayFiller('0904', d, 'ISO_TEXT', true, 'PLAIN');
  const amb = punch(
    '0904',
    '2026-12-03',
    '08:00:00',
    'IN',
    { text: '03/12/2026 08:00' },
    'ambiguous',
  );
  amb.status = 'INVALID';
  amb.code = 'AMBIGUOUS_DATE';
  const original = rowsA.find(
    (r) => r.employeeNo === '0904' && r.at.startsWith('2026-12-09T') && r.type === 'OUT',
  )!;
  rowsA.push({ ...original, status: 'DUPLICATE', code: 'DUPLICATE_IN_FILE', tag: 'duplicate' });
  // 0905: the overnight schedule; G7 first, every other night is a plain 22:00-07:00
  golden('G7', '0905', '2026-12-01', 'EXCEL');
  for (const d of workdays.slice(1)) nightFiller('0905', d, 'EXCEL');
  // 0906: separated on 2026-12-10, so the 12-11 punches are INVALID
  for (const d of workdays.filter((x) => x < '2026-12-10'))
    dayFiller('0906', d, 'EXCEL', false, 'PLAIN');
  for (const [time, type] of [
    ['07:58:00', 'IN'],
    ['17:03:00', 'OUT'],
  ] as const) {
    const r = punch('0906', '2026-12-11', time, type, 'EXCEL', 'separated');
    r.status = 'INVALID';
    r.code = 'EMPLOYEE_SEPARATED';
  }
  // 0999: no such employee
  for (const d of ['2026-12-02', '2026-12-09']) {
    for (const [time, type] of [
      ['08:01:00', 'IN'],
      ['17:02:00', 'OUT'],
    ] as const) {
      const r = punch(DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO, d, time, type, 'EXCEL', 'unknownEmployee');
      r.status = 'INVALID';
      r.code = 'UNKNOWN_EMPLOYEE';
    }
  }
  // A biometric export is chronological; ties keep the insertion order (a repeat follows its original).
  return rowsA
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.at < b.r.at ? -1 : a.r.at > b.r.at ? 1 : a.i - b.i))
    .map((x) => x.r);
}

// ---------------------------------------------------------------------------------------------
// Format B
// ---------------------------------------------------------------------------------------------

interface DailyRow {
  employeeNo: string;
  date: string;
  timeIn: string; // HH:mm text as the human sees it, or '' for a cell kind that overrides
  timeOut: string;
  inMin: number | null;
  outMin: number | null;
  breakMinutes: number | null;
  remarks: string | null;
  dateCell: 'EXCEL' | 'ISO_TEXT';
  timeCell: 'TEXT' | 'FRACTION' | 'AM_PM';
  status: Status;
  code?: string;
  tag: string;
}

const hm = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const hm12 = (min: number) => {
  const h = Math.floor(min / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${pad(min % 60)} ${h < 12 ? 'AM' : 'PM'}`;
};

function daily(
  employeeNo: string,
  date: string,
  inMin: number,
  outMin: number,
  breakMinutes: number | null,
  dateCell: DailyRow['dateCell'],
  timeCell: DailyRow['timeCell'],
  tag = 'normal',
): DailyRow {
  const text = (m: number) =>
    timeCell === 'AM_PM'
      ? hm12(m)
      : timeCell === 'TEXT' && employeeNo === '0904'
        ? `${Math.floor(m / 60)}:${pad(m % 60)}`
        : hm(m);
  return {
    employeeNo,
    date,
    timeIn: text(inMin),
    timeOut: text(outMin),
    inMin,
    outMin,
    breakMinutes,
    remarks: null,
    dateCell,
    timeCell,
    status: 'VALID',
    tag,
  };
}

function buildRowsB(): DailyRow[] {
  const rows: DailyRow[] = [];
  const dayTimes = () => [480 - between(1, 12), 1020 + between(0, 14)] as const;
  const nightTimes = () => [1320 - between(1, 10), 420 + between(0, 9)] as const;
  for (const d of workdays) {
    const [i1, o1] = d === '2026-12-01' ? ([478, 1025] as const) : dayTimes(); // 12-01 is G1
    rows.push(daily('0901', d, i1, o1, 60, 'EXCEL', 'TEXT'));
  }
  rows.push(daily('0901', '2026-12-05', 540, 900, null, 'EXCEL', 'TEXT', 'restDayWorked'));
  for (const d of workdays) rows.push(daily('0902', d, ...dayTimes(), 60, 'ISO_TEXT', 'FRACTION'));
  for (const d of workdays) {
    if (d === '2026-12-03') {
      // 22:00 to 07:00 on a day shift
      const r = daily('0903', d, 1320, 420, 60, 'EXCEL', 'TEXT', 'timeOutBeforeIn');
      r.status = 'INVALID';
      r.code = 'TIME_OUT_BEFORE_IN';
      rows.push(r);
    } else rows.push(daily('0903', d, ...dayTimes(), 60, 'EXCEL', 'TEXT'));
  }
  for (const d of workdays) {
    if (d === '2026-12-09') {
      const r = daily('0904', d, 478, 0, 60, 'ISO_TEXT', 'TEXT', 'invalidTime');
      r.timeOut = '25:00';
      r.outMin = null;
      r.status = 'INVALID';
      r.code = 'INVALID_TIME';
      rows.push(r);
    } else if (d === '2026-12-08' || d === '2026-12-10') {
      rows.push(daily('0904', d, 478, 1025, 60, 'ISO_TEXT', 'AM_PM', 'amPm'));
    } else rows.push(daily('0904', d, ...dayTimes(), 60, 'ISO_TEXT', 'TEXT'));
  }
  for (const d of workdays) {
    const times = d === '2026-12-01' || d === '2026-12-15' ? ([1315, 422] as const) : nightTimes();
    rows.push(daily('0905', d, ...times, 60, 'EXCEL', 'TEXT', 'overnightValid'));
  }
  rows.push(daily('0906', '2026-12-07', 478, 1025, 60, 'ISO_TEXT', 'TEXT'));
  const unknown = daily(
    DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO,
    '2026-12-01',
    480,
    1020,
    60,
    'EXCEL',
    'TEXT',
    'unknownEmployee',
  );
  unknown.status = 'INVALID';
  unknown.code = 'UNKNOWN_EMPLOYEE';
  rows.push(unknown);
  const oor = daily('0901', '2026-12-20', 480, 1020, 60, 'EXCEL', 'TEXT', 'outOfRange');
  oor.status = 'INVALID';
  oor.code = 'OUT_OF_RANGE';
  rows.push(oor);
  const dup = { ...rows.find((r) => r.employeeNo === '0902' && r.date === '2026-12-01')! };
  dup.status = 'DUPLICATE';
  dup.code = 'DUPLICATE_IN_FILE';
  dup.tag = 'duplicate';
  rows.push(dup);
  return rows
    .sort((a, b) =>
      a.date < b.date
        ? -1
        : a.date > b.date
          ? 1
          : a.employeeNo < b.employeeNo
            ? -1
            : a.employeeNo > b.employeeNo
              ? 1
              : 0,
    )
    .map((r) => r);
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

const wallDate = (at: string) => new Date(`${at}Z`);

function newWorkbook(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Careview synthetic fixture';
  wb.created = FIXED_DATE;
  wb.modified = FIXED_DATE;
  return wb;
}

function writeA(rows: LogRow[]): ExcelJS.Workbook {
  const wb = newWorkbook();
  const ws = wb.addWorksheet(DTR_A_SHEET);
  ws.getCell(1, 1).value = 'Careview synthetic biometric export (fixture, not real data)';
  ws.getCell(2, 1).value = 'Range 2026-12-01 to 2026-12-15, device DEV-01';
  const header = ws.getRow(DTR_A_HEADER_ROW);
  DTR_A_HEADERS.forEach((h, i) => (header.getCell(i + 1).value = h));
  header.font = { bold: true };
  ws.getColumn(1).numFmt = '@';
  ws.getColumn(2).width = 22;
  rows.forEach((r, i) => {
    const row = DTR_A_HEADER_ROW + 1 + i;
    ws.getCell(row, 1).value = r.employeeNo;
    const ts = ws.getCell(row, 2);
    if (r.cell === 'EXCEL') {
      ts.value = wallDate(r.at);
      ts.numFmt = 'yyyy-mm-dd hh:mm:ss';
    } else ts.value = r.cell === 'ISO_TEXT' ? r.at.replace('T', ' ') : r.cell.text;
    if (r.typeText) ws.getCell(row, 3).value = r.typeText;
    if (r.device) ws.getCell(row, 4).value = r.device;
  });
  return wb;
}

function writeB(rows: DailyRow[]): ExcelJS.Workbook {
  const wb = newWorkbook();
  const ws = wb.addWorksheet(DTR_B_SHEET);
  ws.getCell(1, 1).value = 'Careview synthetic daily summary (fixture, not real data)';
  const header = ws.getRow(DTR_B_HEADER_ROW);
  DTR_B_HEADERS.forEach((h, i) => (header.getCell(i + 1).value = h));
  header.font = { bold: true };
  ws.getColumn(1).numFmt = '@';
  rows.forEach((r, i) => {
    const row = DTR_B_HEADER_ROW + 1 + i;
    ws.getCell(row, 1).value = r.employeeNo;
    const date = ws.getCell(row, 2);
    if (r.dateCell === 'EXCEL') {
      date.value = new Date(`${r.date}T00:00:00Z`);
      date.numFmt = 'yyyy-mm-dd';
    } else date.value = r.date;
    for (const [col, text, min] of [
      [3, r.timeIn, r.inMin],
      [4, r.timeOut, r.outMin],
    ] as const) {
      const cell = ws.getCell(row, col);
      if (r.timeCell === 'FRACTION' && min !== null) {
        cell.value = min / 1440;
        cell.numFmt = 'hh:mm';
      } else cell.value = text;
    }
    if (r.breakMinutes !== null) ws.getCell(row, 5).value = r.breakMinutes;
    if (r.remarks) ws.getCell(row, 6).value = r.remarks;
  });
  return wb;
}

/** ExcelJS stamps zip entries with the current time; repack with a fixed one so bytes are stable. */
async function toStableBuffer(wb: ExcelJS.Workbook): Promise<Buffer> {
  const files = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()));
  const out: Zippable = {};
  for (const name of Object.keys(files).sort())
    out[name] = [files[name]!, { level: 9, mtime: ZIP_MTIME }];
  return Buffer.from(zipSync(out));
}

// ---------------------------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------------------------

function fail(message: string): never {
  throw new Error(`DTR fixture contract: ${message}`);
}
function same(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
  }
}

function tally(statuses: { status: Status; code?: string }[]): DtrExpectedStats {
  const count = (s: Status) => statuses.filter((r) => r.status === s).length;
  return {
    total: statuses.length,
    valid: count('VALID'),
    warning: count('WARNING'),
    invalid: count('INVALID'),
    duplicate: count('DUPLICATE'),
    unknownEmployee: statuses.filter((r) => r.code === 'UNKNOWN_EMPLOYEE').length,
    alreadyImported: 0,
  };
}

const indexesOf = <T extends { tag: string }>(rows: T[], tag: string) =>
  rows.flatMap((r, i) => (r.tag === tag ? [i + 1] : []));

/** Runs the real engine over the usable rows' logs and checks the contract's records. */
function checkRecords(
  label: string,
  days: Map<string, { logs: AttendanceLog[]; declaredBreak: Map<string, number | null> }>,
  contract: readonly DtrExpectedRecord[],
  expectedCount: number,
) {
  const results = new Map<string, ReturnType<typeof processDay>>();
  for (const [employeeNo, { logs, declaredBreak }] of days) {
    const shifts = allDates.map((d) => shiftFor(employeeNo, d));
    const attributed = attributeLogs(logs, shifts, GOLDEN_POLICY);
    if (attributed.stray.length > 0) fail(`${label}: ${employeeNo} has stray logs`);
    for (const [workDate, dayLogs] of attributed.byDate) {
      if (workDate < DTR_FIXTURE_RANGE.start || workDate > DTR_FIXTURE_RANGE.end) {
        fail(`${label}: ${employeeNo} logs attribute to ${workDate}, outside the range`);
      }
      results.set(
        `${employeeNo}|${workDate}`,
        processDay({
          workDate,
          shift: shiftFor(employeeNo, workDate),
          logs: dayLogs,
          strayLogs: [],
          contestedLogIds: attributed.contested,
          logIdsAfterResolution: [],
          voidedLogIds: [],
          holidays: [],
          declaredBreakMinutes: declaredBreak.get(workDate) ?? null,
          leave: null,
          approvedOt: null,
          resolution: null,
          policy: GOLDEN_POLICY,
        }),
      );
    }
  }
  same(`${label} record count`, results.size, expectedCount);
  const listed = new Map(contract.map((c) => [`${c.employeeNo}|${c.workDate}`, c]));
  for (const key of listed.keys()) if (!results.has(key)) fail(`${label}: no record for ${key}`);
  for (const [key, result] of results) {
    const want = listed.get(key) ?? { ...DTR_FIXTURE_DEFAULT_RECORD, workedMin: undefined };
    same(`${label} ${key} flags`, [...result.flags].sort(), [...want.flags].sort());
    same(`${label} ${key} status`, result.status, want.status);
    if (want.workedMin !== undefined)
      same(`${label} ${key} workedMin`, result.workedMin, want.workedMin);
  }
}

function toLogs(employeeNo: string, rows: LogRow[]): AttendanceLog[] {
  return rows.map((r, i) => ({
    id: `${employeeNo}-${i}`,
    at: r.at,
    type: r.type,
    source: 'IMPORT' as const,
  }));
}

async function main() {
  // ---- Format A
  const a = buildRowsA();
  const bufA = await toStableBuffer(writeA(a));
  same('A data rows', a.length, DTR_A_DATA_ROWS);
  same('A stats', tally(a), DTR_A_STATS);
  same('A unknownEmployee rows', indexesOf(a, 'unknownEmployee'), DTR_A_ROWS.unknownEmployee);
  same('A separated rows', indexesOf(a, 'separated'), DTR_A_ROWS.separated);
  same('A outOfRange rows', indexesOf(a, 'outOfRange'), DTR_A_ROWS.outOfRange);
  same('A ambiguous rows', indexesOf(a, 'ambiguous'), DTR_A_ROWS.ambiguousDate);
  same('A duplicate rows', indexesOf(a, 'duplicate'), DTR_A_ROWS.duplicate);
  same(
    'A missingType rows',
    a.flatMap((r, i) => (r.code === 'MISSING_TYPE' ? [i + 1] : [])),
    DTR_A_ROWS.missingType,
  );
  const dupAt = DTR_A_ROWS.duplicate[0]!;
  const copy = a[dupAt - 1]!;
  const firstAt =
    a.findIndex(
      (r) => r.employeeNo === copy.employeeNo && r.at === copy.at && r.type === copy.type,
    ) + 1;
  same('A duplicateOf', [firstAt], DTR_A_ROWS.duplicateOf);

  // Read the bytes back through the importer's own parsing.
  let date1904 = false;
  const parsedA: { cells: unknown[]; numFmts: (string | undefined)[]; rowNo: number }[] = [];
  for await (const row of readXlsx(bufA, {
    maxRows: 1000,
    onWorkbook: (i) => (date1904 = i.date1904),
  })) {
    if (row.rowNo > DTR_A_HEADER_ROW) parsedA.push(row);
  }
  same('A rows read back', parsedA.length, a.length);
  a.forEach((r, i) => {
    const cells = parsedA[i]!.cells as never[];
    const n = normalizeRawRow(
      { employeeNo: cells[0], timestamp: cells[1], logType: cells[2], deviceId: cells[3] },
      { dateFormat: 'ISO', date1904, padLength: 0, employeeNoNumFmt: parsedA[i]!.numFmts[0] },
    );
    if (r.code === 'AMBIGUOUS_DATE') {
      same(
        `A row ${i + 1} issues`,
        n.issues.map((x) => x.code),
        ['AMBIGUOUS_DATE'],
      );
      return;
    }
    same(
      `A row ${i + 1}`,
      [n.employeeNo, n.loggedAt, n.logType, n.deviceId],
      [r.employeeNo, r.at, r.type, r.device],
    );
    same(
      `A row ${i + 1} issues`,
      n.issues.map((x) => x.code),
      r.code === 'MISSING_TYPE' ? ['MISSING_TYPE'] : [],
    );
  });

  const usableA = a.filter((r) => r.status === 'VALID' || r.status === 'WARNING');
  const byEmpA = new Map<
    string,
    { logs: AttendanceLog[]; declaredBreak: Map<string, number | null> }
  >();
  for (const no of new Set(usableA.map((r) => r.employeeNo))) {
    byEmpA.set(no, {
      logs: toLogs(
        no,
        usableA.filter((r) => r.employeeNo === no),
      ),
      declaredBreak: new Map(),
    });
  }
  checkRecords('A', byEmpA, DTR_A_RECORDS, DTR_A_RECORD_COUNT);

  // ---- Format B
  const b = buildRowsB();
  const bufB = await toStableBuffer(writeB(b));
  same('B data rows', b.length, DTR_B_DATA_ROWS);
  same('B stats', tally(b), DTR_B_STATS);
  same('B unknownEmployee rows', indexesOf(b, 'unknownEmployee'), DTR_B_ROWS.unknownEmployee);
  same('B outOfRange rows', indexesOf(b, 'outOfRange'), DTR_B_ROWS.outOfRange);
  same('B invalidTime rows', indexesOf(b, 'invalidTime'), DTR_B_ROWS.invalidTime);
  same('B timeOutBeforeIn rows', indexesOf(b, 'timeOutBeforeIn'), DTR_B_ROWS.timeOutBeforeIn);
  same('B overnightValid rows', indexesOf(b, 'overnightValid'), DTR_B_ROWS.overnightValid);
  same('B amPm rows', indexesOf(b, 'amPm'), DTR_B_ROWS.amPm);
  same('B duplicate rows', indexesOf(b, 'duplicate'), DTR_B_ROWS.duplicate);
  const dup = b[DTR_B_ROWS.duplicate[0]! - 1]!;
  same(
    'B duplicateOf',
    [b.findIndex((r) => r.employeeNo === dup.employeeNo && r.date === dup.date) + 1],
    DTR_B_ROWS.duplicateOf,
  );

  const parsedB: { cells: unknown[]; numFmts: (string | undefined)[] }[] = [];
  date1904 = false;
  for await (const row of readXlsx(bufB, {
    maxRows: 1000,
    onWorkbook: (i) => (date1904 = i.date1904),
  })) {
    if (row.rowNo > DTR_B_HEADER_ROW) parsedB.push(row);
  }
  same('B rows read back', parsedB.length, b.length);
  b.forEach((r, i) => {
    const cells = parsedB[i]!.cells as never[];
    const n = normalizeDailyRow(
      {
        employeeNo: cells[0],
        date: cells[1],
        timeIn: cells[2],
        timeOut: cells[3],
        breakMinutes: cells[4],
        remarks: cells[5],
      },
      { dateFormat: 'ISO', date1904, padLength: 0, employeeNoNumFmt: parsedB[i]!.numFmts[0] },
    );
    same(
      `B row ${i + 1}`,
      [n.employeeNo, n.workDate, n.timeInMin, n.timeOutMin, n.breakMinutes],
      [r.employeeNo, r.date, r.inMin, r.outMin, r.breakMinutes],
    );
    same(
      `B row ${i + 1} issues`,
      n.issues.map((x) => x.code),
      r.code === 'INVALID_TIME' ? ['INVALID_TIME'] : [],
    );
  });

  // The Format B rule (Decision 14), applied independently to the generated rows: Time Out earlier
  // than Time In is the next day only on the overnight schedule, else TIME_OUT_BEFORE_IN.
  const usableB = b.filter((r) => r.status === 'VALID');
  for (const r of b) {
    if (r.inMin === null || r.outMin === null || r.outMin >= r.inMin) continue;
    const night = SCHEDULE_OF.get(r.employeeNo) === 'DTR-NIGHT';
    if (night !== (r.status === 'VALID'))
      fail(`B ${r.employeeNo} ${r.date}: overnight rule disagrees`);
  }
  const byEmpB = new Map<
    string,
    { logs: AttendanceLog[]; declaredBreak: Map<string, number | null> }
  >();
  for (const no of new Set(usableB.map((r) => r.employeeNo))) {
    const logs: AttendanceLog[] = [];
    const declaredBreak = new Map<string, number | null>();
    for (const r of usableB.filter((x) => x.employeeNo === no)) {
      const outDate = r.outMin! < r.inMin! ? addDays(r.date, 1) : r.date;
      logs.push(
        {
          id: `${no}-${r.date}-in`,
          at: `${r.date}T${clock(r.inMin!)}`,
          type: 'IN',
          source: 'IMPORT',
        },
        {
          id: `${no}-${r.date}-out`,
          at: `${outDate}T${clock(r.outMin!)}`,
          type: 'OUT',
          source: 'IMPORT',
        },
      );
      declaredBreak.set(r.date, r.breakMinutes);
    }
    byEmpB.set(no, { logs, declaredBreak });
  }
  checkRecords('B', byEmpB, DTR_B_RECORDS, DTR_B_RECORD_COUNT);

  writeFileSync(OUT_A, bufA);
  writeFileSync(OUT_B, bufB);
  writeFileSync(OUT_A_E2E, bufA);
  console.log(`wrote ${OUT_A} (${a.length} rows)`);
  console.log(`wrote ${OUT_B} (${b.length} rows)`);
  console.log(`wrote ${OUT_A_E2E}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
