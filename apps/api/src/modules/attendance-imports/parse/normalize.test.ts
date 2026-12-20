import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GOLDEN_CASES } from '@careview/payroll-engine';
import { DTR_FORMATS, type DtrFormat } from '@careview/shared';
import { describe, expect, it } from 'vitest';
import {
  DTR_A_DATA_ROWS,
  DTR_A_HEADER_ROW,
  DTR_A_RECORDS,
  DTR_A_ROWS,
  DTR_B_DATA_ROWS,
  DTR_B_HEADER_ROW,
  DTR_B_RECORDS,
  DTR_B_ROWS,
} from '../../../../tests/fixtures/dtr-contract.ts';
import { readXlsx, type XlsxRow } from '../../../lib/spreadsheet/index.ts';
import {
  buildDtrTemplate,
  detectDtrHeader,
  dtrRequiredKeys,
  normalizeDailyRow,
  normalizeRawRow,
  parseLogType,
} from './index.ts';

const fixtureDir = resolve(import.meta.dirname, '../../../../tests/fixtures');
const ctx = { dateFormat: 'ISO', date1904: false, padLength: 0 } as const;

async function rowsOf(buf: Buffer): Promise<XlsxRow[]> {
  const rows: XlsxRow[] = [];
  for await (const row of readXlsx(buf, { maxRows: 5000 })) rows.push(row);
  return rows;
}
const grid = (rows: XlsxRow[]) => {
  const sheets = new Map<string, string[][]>();
  for (const r of rows) {
    const g = sheets.get(r.sheetName) ?? [];
    g[r.rowNo - 1] = r.cells.map((c) => (c === null || typeof c === 'symbol' ? '' : String(c)));
    sheets.set(r.sheetName, g);
  }
  return [...sheets].map(([name, g]) => ({ name, rows: Array.from(g, (r) => r ?? []) }));
};

describe('DTR header detection', () => {
  it('finds the header of each fixture, past the title rows', async () => {
    const a = detectDtrHeader(
      grid(await rowsOf(readFileSync(resolve(fixtureDir, 'dtr-format-a.xlsx')))),
      'A',
    );
    expect(a?.headerRow).toBe(DTR_A_HEADER_ROW);
    expect(a?.mapping).toEqual({ employeeNo: 0, timestamp: 1, logType: 2, deviceId: 3 });
    const b = detectDtrHeader(
      grid(await rowsOf(readFileSync(resolve(fixtureDir, 'dtr-format-b.xlsx')))),
      'B',
    );
    expect(b?.headerRow).toBe(DTR_B_HEADER_ROW);
    expect(b?.mapping).toEqual({
      employeeNo: 0,
      date: 1,
      timeIn: 2,
      timeOut: 3,
      breakMinutes: 4,
      remarks: 5,
    });
  });

  it('matches the documented aliases with only two matching columns', () => {
    const sheet = (...row: string[]) => [{ name: 'S', rows: [row] }];
    for (const emp of ['Emp No', 'Employee ID', 'ID No.', 'AC-No.', 'User ID']) {
      for (const ts of ['Date/Time', 'Punch Time', 'Check Time']) {
        const d = detectDtrHeader(sheet(emp, ts), 'A');
        expect(d?.mapping, `${emp}/${ts}`).toEqual({ employeeNo: 0, timestamp: 1 });
        expect(d?.confidence.employeeNo).toBe(0.8);
      }
    }
    expect(detectDtrHeader(sheet('State'), 'A')).toBeNull();
    expect(detectDtrHeader(sheet('Employee Number', 'State'), 'A')?.mapping).toEqual({
      employeeNo: 0,
      logType: 1,
    });
    expect(detectDtrHeader(sheet('Emp No', 'Date', 'Clock In', 'Clock Out'), 'B')?.mapping).toEqual(
      {
        employeeNo: 0,
        date: 1,
        timeIn: 2,
        timeOut: 3,
      },
    );
    expect(dtrRequiredKeys('A')).toEqual(['employeeNo', 'timestamp']);
    expect(dtrRequiredKeys('B')).toEqual(['employeeNo', 'date', 'timeIn', 'timeOut']);
  });

  it('templates carry an instructions sheet and headers that detect at confidence 1', async () => {
    for (const format of DTR_FORMATS as readonly DtrFormat[]) {
      const rows = await rowsOf(await buildDtrTemplate(format));
      expect(rows.some((r) => r.sheetName === 'Instructions')).toBe(true);
      const found = detectDtrHeader(grid(rows), format);
      expect(found?.headerRow).toBe(1);
      expect(Object.values(found!.confidence).filter((c) => c === 1)).toHaveLength(
        format === 'A' ? 4 : 6,
      );
    }
  });
});

describe('normalizeRawRow (Format A)', () => {
  it('reads an Excel date-time cell as Manila local time', () => {
    const r = normalizeRawRow(
      {
        employeeNo: '0901',
        timestamp: new Date(Date.UTC(2026, 11, 1, 7, 58)),
        logType: 'IN',
        deviceId: 'DEV-01',
      },
      ctx,
    );
    expect(r).toMatchObject({ employeeNo: '0901', loggedAt: '2026-12-01T07:58:00', logType: 'IN' });
    expect(r.issues).toEqual([]);
  });

  it('flags a blank type as MISSING_TYPE and an unknown one as INVALID_LOG_TYPE', () => {
    const blank = normalizeRawRow({ employeeNo: '0902', timestamp: '2026-12-01 07:59' }, ctx);
    expect(blank.logType).toBeNull();
    expect(blank.issues).toEqual([{ code: 'MISSING_TYPE', field: 'logType', severity: 'WARNING' }]);
    const bad = normalizeRawRow(
      { employeeNo: '0902', timestamp: '2026-12-01 07:59', logType: 'BREAK' },
      ctx,
    );
    expect(bad.issues.map((i) => i.code)).toEqual(['INVALID_LOG_TYPE']);
    expect(['IN', 'in', 'C/In', 'Check-In'].map((t) => parseLogType(t))).toEqual(
      Array(4).fill('IN'),
    );
    expect(['OUT', 'C/Out', 'Check Out'].map((t) => parseLogType(t))).toEqual(Array(3).fill('OUT'));
  });

  it('text datetime needs explicit format', () => {
    const cells = { employeeNo: '0904', timestamp: '03/12/2026 08:00', logType: 'IN' };
    expect(normalizeRawRow(cells, ctx).issues.map((i) => i.code)).toEqual(['AMBIGUOUS_DATE']);
    expect(normalizeRawRow(cells, { ...ctx, dateFormat: 'MDY' }).loggedAt).toBe(
      '2026-03-12T08:00:00',
    );
    expect(normalizeRawRow(cells, { ...ctx, dateFormat: 'DMY' }).loggedAt).toBe(
      '2026-12-03T08:00:00',
    );
  });

  it('restores or flags the employee number of a numeric cell', () => {
    const base = { timestamp: '2026-12-01 08:00', logType: 'IN' };
    expect(normalizeRawRow({ ...base, employeeNo: 901 }, ctx).issues.map((i) => i.code)).toEqual([
      'NUMERIC_EMPLOYEE_NO',
    ]);
    const padded = normalizeRawRow({ ...base, employeeNo: 901 }, { ...ctx, padLength: 4 });
    expect(padded.employeeNo).toBe('0901');
    expect(padded.issues.map((i) => i.code)).toEqual(['PADDED']);
    expect(
      normalizeRawRow({ ...base, employeeNo: 901 }, { ...ctx, employeeNoNumFmt: '0000' }),
    ).toMatchObject({ employeeNo: '0901', issues: [] });
  });

  it('reports the missing required cells', () => {
    expect(normalizeRawRow({}, ctx).issues.map((i) => [i.code, i.field])).toEqual([
      ['REQUIRED', 'employeeNo'],
      ['REQUIRED', 'timestamp'],
      ['MISSING_TYPE', 'logType'],
    ]);
  });
});

describe('normalizeDailyRow (Format B)', () => {
  const row = { employeeNo: '0903', date: '2026-12-03', timeIn: '07:58', timeOut: '17:05' };

  it('reads text, 12-hour and Excel fraction times', () => {
    expect(normalizeDailyRow({ ...row, breakMinutes: 60, remarks: ' late bus ' }, ctx)).toEqual({
      employeeNo: '0903',
      workDate: '2026-12-03',
      timeInMin: 478,
      timeOutMin: 1025,
      breakMinutes: 60,
      remarks: 'late bus',
      issues: [],
    });
    const pm = normalizeDailyRow({ ...row, timeIn: '7:58 AM', timeOut: '5:05 PM' }, ctx);
    expect([pm.timeInMin, pm.timeOutMin]).toEqual([478, 1025]);
    const fraction = normalizeDailyRow({ ...row, timeIn: 478 / 1440, timeOut: 1025 / 1440 }, ctx);
    expect([fraction.timeInMin, fraction.timeOutMin]).toEqual([478, 1025]);
  });

  it('leaves Time Out before Time In to validation (it depends on the schedule)', () => {
    const r = normalizeDailyRow({ ...row, timeIn: '22:00', timeOut: '07:00' }, ctx);
    expect([r.timeInMin, r.timeOutMin, r.issues]).toEqual([1320, 420, []]);
  });

  it('reports INVALID_TIME, a bad break and a bad date', () => {
    const r = normalizeDailyRow(
      { ...row, date: '2026-13-01', timeOut: '25:00', breakMinutes: -5 },
      ctx,
    );
    expect(r.issues.map((i) => [i.code, i.field])).toEqual([
      ['INVALID_DATE', 'date'],
      ['INVALID_TIME', 'timeOut'],
      ['INVALID_FORMAT', 'breakMinutes'],
    ]);
    expect(normalizeDailyRow({ ...row, breakMinutes: null }, ctx).breakMinutes).toBeNull();
  });
});

describe('DTR fixtures and contract', () => {
  it('Format A and B have the contract row counts and special rows', async () => {
    const a = (await rowsOf(readFileSync(resolve(fixtureDir, 'dtr-format-a.xlsx')))).filter(
      (r) => r.rowNo > DTR_A_HEADER_ROW,
    );
    expect(a).toHaveLength(DTR_A_DATA_ROWS);
    const unknown = DTR_A_ROWS.unknownEmployee.map((n) => a[n - 1]!.cells[0]);
    expect(new Set(unknown)).toEqual(new Set(['0999']));
    const ambiguous = a[DTR_A_ROWS.ambiguousDate[0]! - 1]!.cells[1];
    expect(ambiguous).toBe('03/12/2026 08:00');
    expect(a[DTR_A_ROWS.duplicate[0]! - 1]!.cells).toEqual(
      a[DTR_A_ROWS.duplicateOf[0]! - 1]!.cells,
    );

    const b = (await rowsOf(readFileSync(resolve(fixtureDir, 'dtr-format-b.xlsx')))).filter(
      (r) => r.rowNo > DTR_B_HEADER_ROW,
    );
    expect(b).toHaveLength(DTR_B_DATA_ROWS);
    expect(DTR_B_ROWS.overnightValid.every((n) => b[n - 1]!.cells[0] === '0905')).toBe(true);
    expect(b[DTR_B_ROWS.timeOutBeforeIn[0]! - 1]!.cells.slice(2, 4)).toEqual(['22:00', '07:00']);
  });

  it('the golden days of the contract agree with the engine golden table', () => {
    for (const rec of DTR_A_RECORDS.filter((r) => r.golden)) {
      const g = GOLDEN_CASES.find((c) => c.id === rec.golden)!;
      expect([...rec.flags].sort(), rec.golden).toEqual([...g.expected.flags].sort());
      expect(rec.status, rec.golden).toBe(g.expected.status);
      expect(rec.workedMin, rec.golden).toBe(g.expected.workedMin);
    }
    expect(new Set(DTR_A_RECORDS.map((r) => r.golden))).toEqual(
      new Set(['G1', 'G2', 'G3', 'G4', 'G5', 'G7', 'G12']),
    );
    expect(DTR_B_RECORDS.length).toBeGreaterThan(0);
  });
});
