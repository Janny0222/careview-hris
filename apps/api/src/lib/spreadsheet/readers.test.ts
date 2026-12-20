import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EMPLOYEE_IMPORT_FIELDS } from '@careview/shared';
import ExcelJS from 'exceljs';
import { unzipSync, zipSync } from 'fflate';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  FIXTURE_BASELINE_EMPLOYEES,
  FIXTURE_DATA_ROWS,
  FIXTURE_EXPECTED,
  FIXTURE_HEADER_ROW,
  FIXTURE_SHEET,
  FIXTURE_UNKNOWN_DEPARTMENT,
} from '../../../tests/fixtures/employee-import-contract.ts';
import { parseDateCell } from './dates.ts';
import { buildErrorReport } from './error-report.ts';
import { detectHeader as detectWith, headerSignature } from './headers.ts';
import { readCsv } from './read-csv.ts';
import { inspectXlsx, readXlsx, type XlsxRow } from './read-xlsx.ts';
import { buildTemplate } from '../../modules/employee-imports/parse/template.ts';
import { FORMULA_NO_VALUE, cellToString } from './text.ts';
import { parseEmployeeNoCell, parseGovId, parseMoney } from './values.ts';

const detectHeader = (sheets: { name: string; rows: string[][] }[]) =>
  detectWith(sheets, EMPLOYEE_IMPORT_FIELDS, 3);

const fixture = readFileSync(
  resolve(import.meta.dirname, '../../../tests/fixtures/employee-import-50.xlsx'),
);

async function collect(buf: Buffer, maxRows = 1000): Promise<XlsxRow[]> {
  const rows: XlsxRow[] = [];
  for await (const r of readXlsx(buf, { maxRows })) rows.push(r);
  return rows;
}
const col = (key: string) => EMPLOYEE_IMPORT_FIELDS.findIndex((f) => f.key === key);
const dataRows = async () =>
  (await collect(fixture)).filter(
    (r) => r.sheetName === FIXTURE_SHEET && r.rowNo > FIXTURE_HEADER_ROW,
  );

describe('readXlsx', () => {
  it('reads the 50-row fixture and finds the header on row 4', async () => {
    const rows = await collect(fixture);
    const sheets = [...new Set(rows.map((r) => r.sheetName))];
    expect(sheets).toEqual(['Notes', FIXTURE_SHEET]);
    // Blank rows are not emitted, so place each row at its sheet row number.
    const text = (name: string) => {
      const out: string[][] = [];
      for (const r of rows.filter((x) => x.sheetName === name))
        out[r.rowNo - 1] = r.cells.map(cellToString);
      return Array.from(out, (r) => r ?? []);
    };
    const found = detectHeader(sheets.map((name) => ({ name, rows: text(name) })));
    expect(found).toMatchObject({ sheetName: FIXTURE_SHEET, headerRow: FIXTURE_HEADER_ROW });
    expect(found?.mapping.employeeNo).toBe(0);
    expect(found?.confidence.employeeNo).toBe(1);
    expect(await dataRows()).toHaveLength(FIXTURE_DATA_ROWS);
  });

  it('keeps employee number types, formats and the specified edge cells', async () => {
    const data = await dataRows();
    const no = (i: number) => data[i - 1]!;
    expect(no(1).cells[0]).toBe(1);
    expect(no(1).numFmts[0]).toBe('0000');
    expect(
      parseEmployeeNoCell(no(1).cells[0]!, { numFmt: no(1).numFmts[0], padLength: 0 }),
    ).toEqual({ value: '0001' });
    expect(no(4).cells[0]).toBe('0004');
    expect(no(4).cells[col('dateHired')]).toBeInstanceOf(Date);
    expect(no(5).cells[col('dateHired')]).toBe('2022-07-01');
    expect(no(6).cells[col('lastName')]).toBe('  Peña  ');
    expect(no(37).cells[0]).toBe(37);
    expect(no(39).cells.slice(1, col('salaryRate'))).toEqual(
      Array(col('salaryRate') - 1).fill(null),
    );
  });

  it('matches the exact expected cell-level issue counts', async () => {
    const data = await dataRows();
    const issues: Record<number, string[]> = {};
    const add = (n: number, c: string) => (issues[n] ??= []).push(c);
    data.forEach((r, idx) => {
      const n = idx + 1;
      const get = (k: string) => r.cells[col(k)] ?? null;
      if (n <= 38 || n >= 43) {
        for (const k of ['lastName', 'firstName', 'dateHired', 'salaryRate']) {
          if (cellToString(get(k)) === '') add(n, 'REQUIRED');
        }
      }
      const hired = get('dateHired');
      if (hired !== null && !parseDateCell(hired, { date1904: false, textFormat: 'DMY' }).ok) {
        add(n, 'INVALID_DATE');
      }
      if (get('salaryRate') !== null && !parseMoney(get('salaryRate')).ok) add(n, 'INVALID_MONEY');
      if (get('sss') !== null && !parseGovId('sss', get('sss')).ok) add(n, 'INVALID_GOV_ID');
      const emp = parseEmployeeNoCell(r.cells[0]!, { numFmt: r.numFmts[0], padLength: 0 });
      if (emp.warning) add(n, emp.warning);
    });
    expect(issues).toEqual({
      37: ['NUMERIC_EMPLOYEE_NO'],
      38: ['NUMERIC_EMPLOYEE_NO'],
      43: ['REQUIRED'],
      45: ['INVALID_DATE'],
      46: ['INVALID_MONEY'],
      47: ['REQUIRED'],
    });
    // Derive the contract counts from the parsed rows (cell-level issues here, the in-file
    // duplicate and known-baseline checks as validation would do them).
    const baselineNos = new Set<string>(FIXTURE_BASELINE_EMPLOYEES.map((b) => b.employeeNo));
    const baselineSss = new Set<string>(
      FIXTURE_BASELINE_EMPLOYEES.flatMap((b) => ('sss' in b ? [b.sss] : [])),
    );
    const noOf = (r: XlsxRow) =>
      parseEmployeeNoCell(r.cells[0]!, { numFmt: r.numFmts[0], padLength: 4 }).value;
    const seen = new Map<string, number>();
    data.forEach((r) => seen.set(noOf(r), (seen.get(noOf(r)) ?? 0) + 1));
    const derived = { total: 0, valid: 0, warning: 0, invalid: 0, duplicate: 0, new: 0, update: 0 };
    data.forEach((r, idx) => {
      const n = idx + 1;
      derived.total++;
      const sss = parseGovId('sss', r.cells[col('sss')] ?? null);
      const isUpdate = baselineNos.has(noOf(r));
      if ((seen.get(noOf(r)) ?? 0) > 1) {
        derived.duplicate++;
        return;
      }
      if (
        issues[n]?.some((c) => c !== 'NUMERIC_EMPLOYEE_NO') ||
        (sss.ok && baselineSss.has(sss.digits) && !isUpdate) ||
        r.cells[col('department')] === FIXTURE_UNKNOWN_DEPARTMENT
      ) {
        derived.invalid++;
        return;
      }
      // new/update count only the rows that will be acted on (valid or warning)
      if (isUpdate) derived.update++;
      else derived.new++;
      if (issues[n]) derived.warning++;
      else derived.valid++;
    });
    expect(derived).toEqual(FIXTURE_EXPECTED.counts);
    expect(FIXTURE_EXPECTED.invalidRows).toHaveLength(derived.invalid);
    expect(FIXTURE_EXPECTED.duplicateRows).toHaveLength(derived.duplicate);
    expect(data.filter((r) => String(r.cells[0]) === '0049')).toHaveLength(2);
    expect(data[47]!.cells[col('sss')]).toBe('34-1234567-8');
    expect(new Set(data.slice(0, 36).map((r) => String(r.cells[col('sss')]))).size).toBe(36);
  });

  it('reads a 1904-date workbook as 2024-01-01', async () => {
    const wb = new ExcelJS.Workbook();
    wb.properties.date1904 = true;
    wb.addWorksheet('S').addRow([new Date(Date.UTC(2024, 0, 1)), 43830]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const info = inspectXlsx(buf);
    expect(info.date1904).toBe(true);
    const [row] = await collect(buf);
    const opts = { date1904: info.date1904, textFormat: 'ISO' } as const;
    expect(parseDateCell(row!.cells[0]!, opts)).toEqual({ ok: true, date: '2024-01-01' });
    expect(parseDateCell(row!.cells[1]!, opts)).toEqual({ ok: true, date: '2024-01-01' });
  });

  it('reports a formula without a cached result as FORMULA_NO_VALUE', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('S').addRow([{ formula: '1+2' }, { formula: '1+2', result: 3 }]);
    const [row] = await collect(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(row!.cells).toEqual([FORMULA_NO_VALUE, 3]);
  });

  it('rejects a file over the row limit and a zip bomb', async () => {
    await expect(collect(fixture, 10)).rejects.toMatchObject({
      status: 422,
      code: 'FILE_REJECTED',
    });
    const bomb = Buffer.from(zipSync({ 'xl/big.bin': new Uint8Array(101 * 1024 * 1024) }));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(() => inspectXlsx(bomb)).toThrowError(/too large/);
    await expect(collect(bomb)).rejects.toMatchObject({ status: 422, code: 'FILE_REJECTED' });
  });

  it('rejects XML parts holding control bytes before ExcelJS parses them (CPU DoS)', async () => {
    // A real workbook whose sharedStrings.xml is swapped for zeros: ExcelJS would spin on it.
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('S').addRow(['Employee Number', 'Last Name', 'First Name']);
    const files = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()));
    files['xl/sharedStrings.xml'] = new Uint8Array(4 * 1024 * 1024);
    const crafted = Buffer.from(zipSync(files));
    expect(crafted.length).toBeLessThan(64 * 1024);
    const started = Date.now();
    await expect(collect(crafted)).rejects.toMatchObject({
      status: 422,
      code: 'FILE_REJECTED',
      message: expect.stringMatching(/not allowed/),
    });
    expect(Date.now() - started).toBeLessThan(5000);
    // One stray control byte in a sheet is enough; tab, LF and CR are fine.
    const sheetFiles = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()));
    const sheet = new TextDecoder().decode(sheetFiles['xl/worksheets/sheet1.xml']);
    sheetFiles['xl/worksheets/sheet1.xml'] = new TextEncoder().encode(
      sheet.replace('<sheetData>', '<sheetData>\u0001'),
    );
    await expect(collect(Buffer.from(zipSync(sheetFiles)))).rejects.toMatchObject({
      code: 'FILE_REJECTED',
    });
    const ok = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()));
    ok['xl/worksheets/sheet1.xml'] = new TextEncoder().encode(
      sheet.replace('<sheetData>', '<sheetData>\t\r\n'),
    );
    expect(await collect(Buffer.from(zipSync(ok)))).toHaveLength(1);
  });

  describe('lying size fields', () => {
    /** Patch the declared uncompressed size in the local and central headers. */
    function lie(zip: Uint8Array, size: number): Buffer {
      const b = Buffer.from(zip);
      for (let i = 0; i + 30 < b.length; i++) {
        if (b.readUInt32LE(i) === 0x04034b50) b.writeUInt32LE(size, i + 22);
        if (b.readUInt32LE(i) === 0x02014b50) b.writeUInt32LE(size, i + 24);
      }
      return b;
    }
    const zeros = (mib: number) => new Uint8Array(mib * 1024 * 1024);

    it('counts the bytes really inflated, not the declared size', async () => {
      const crafted = lie(zipSync({ 'xl/sharedStrings.xml': zeros(3) }), 10);
      expect(() => inspectXlsx(crafted, 1024 * 1024)).toThrowError(
        expect.objectContaining({ status: 422, code: 'FILE_REJECTED' }),
      );
      const opts = { maxRows: 10, maxUncompressedBytes: 1024 * 1024 };
      await expect(
        (async () => {
          for await (const _ of readXlsx(crafted, opts)) void _;
        })(),
      ).rejects.toMatchObject({ code: 'FILE_REJECTED' });
    });

    it('rejects a size mismatch even when under the limit (no silent truncation)', async () => {
      const crafted = lie(zipSync({ 'xl/worksheets/sheet1.xml': zeros(1) }), 10);
      expect(() => inspectXlsx(crafted)).toThrowError(/inconsistent/);
      await expect(collect(crafted)).rejects.toMatchObject({ code: 'FILE_REJECTED' });
    });

    // Hand-built zips (nothing here is committed): local and central headers written directly.
    const local = (name: string, method: number, csize: number, usize: number) => {
      const n = Buffer.from(name);
      const b = Buffer.alloc(30);
      b.writeUInt32LE(0x04034b50, 0);
      b.writeUInt16LE(20, 4);
      b.writeUInt16LE(method, 8);
      b.writeUInt32LE(csize, 18);
      b.writeUInt32LE(usize, 22);
      b.writeUInt16LE(n.length, 26);
      return Buffer.concat([b, n]);
    };
    const central = (name: string, method: number, c: number, u: number, off: number) => {
      const n = Buffer.from(name);
      const b = Buffer.alloc(46);
      b.writeUInt32LE(0x02014b50, 0);
      b.writeUInt16LE(20, 4);
      b.writeUInt16LE(20, 6);
      b.writeUInt16LE(method, 10);
      b.writeUInt32LE(c, 20);
      b.writeUInt32LE(u, 24);
      b.writeUInt16LE(n.length, 28);
      b.writeUInt32LE(off, 42);
      return Buffer.concat([b, n]);
    };
    const assemble = (body: Buffer[], cd: Buffer[], count: number) => {
      const bodyLen = body.reduce((n, b) => n + b.length, 0);
      const dir = Buffer.concat(cd);
      const e = Buffer.alloc(22);
      e.writeUInt32LE(0x06054b50, 0);
      e.writeUInt16LE(count, 8);
      e.writeUInt16LE(count, 10);
      e.writeUInt32LE(dir.length, 12);
      e.writeUInt32LE(bodyLen, 16);
      return Buffer.concat([...body, dir, e]);
    };

    it('rejects a duplicate central-directory name with a hidden local header', async () => {
      const wbXml = Buffer.from('<workbook><workbookPr/></workbook>');
      const wbC = deflateRawSync(wbXml);
      const bombRaw = Buffer.alloc(3 * 1024 * 1024);
      const bomb = deflateRawSync(bombRaw);
      const real = Buffer.concat([local('xl/workbook.xml', 8, wbC.length, wbXml.length), wbC]);
      const hidden = Buffer.concat([
        local('xl/workbook.xml', 8, bomb.length, bombRaw.length),
        bomb,
      ]);
      const padHead = local('pad.bin', 0, hidden.length, hidden.length);
      const crafted = assemble(
        [real, padHead, hidden],
        [
          central('xl/workbook.xml', 8, bomb.length, bombRaw.length, real.length + padHead.length),
          central('xl/workbook.xml', 8, wbC.length, wbXml.length, 0),
          central('pad.bin', 0, hidden.length, hidden.length, real.length),
        ],
        3,
      );
      expect(() => inspectXlsx(crafted, 1024 * 1024)).toThrowError(
        expect.objectContaining({ code: 'FILE_REJECTED' }),
      );
      expect(() => inspectXlsx(crafted)).toThrowError(
        expect.objectContaining({ code: 'FILE_REJECTED' }),
      );
      await expect(collect(crafted)).rejects.toMatchObject({ code: 'FILE_REJECTED' });
    });

    it('rejects the same name twice in the local headers', async () => {
      const a = Buffer.concat([local('xl/workbook.xml', 0, 3, 3), Buffer.from('abc')]);
      const crafted = assemble(
        [a, a],
        [central('xl/workbook.xml', 0, 3, 3, 0), central('xl/workbook.xml', 0, 3, 3, a.length)],
        2,
      );
      expect(() => inspectXlsx(crafted)).toThrowError(/inconsistent/);
    });

    it('rejects a central directory that names entries the stream never saw', async () => {
      const a = Buffer.concat([local('a.txt', 0, 3, 3), Buffer.from('abc')]);
      const crafted = assemble(
        [a],
        [central('a.txt', 0, 3, 3, 0), central('ghost.txt', 0, 3, 3, 1)],
        2,
      );
      expect(() => inspectXlsx(crafted)).toThrowError(/inconsistent/);
    });

    it('reads an ExcelJS workbook, which uses data descriptors, through the canonical repack', async () => {
      const wb = new ExcelJS.Workbook();
      wb.addWorksheet('S').addRow(['x', 7]);
      const buf = Buffer.from(await wb.xlsx.writeBuffer());
      const flags: number[] = [];
      for (let i = 0; i + 10 < buf.length; i++) {
        if (buf.readUInt32LE(i) === 0x04034b50) flags.push(buf.readUInt16LE(i + 6));
      }
      expect(flags.length).toBeGreaterThan(0);
      const [row] = await collect(buf);
      expect(row!.cells).toEqual(['x', 7]);
    });

    it('rejects a lying workbook that needs the repack path', async () => {
      const wb = new ExcelJS.Workbook();
      wb.addWorksheet('S').addRow(['a', 'b']); // ExcelJS puts workbook.xml last: repack path
      const crafted = lie(await wb.xlsx.writeBuffer().then((x) => Buffer.from(x)), 5);
      await expect(collect(crafted)).rejects.toMatchObject({ code: 'FILE_REJECTED' });
    });
  });

  it('rejects something that is not a workbook', async () => {
    await expect(collect(Buffer.from('not a zip'))).rejects.toMatchObject({
      code: 'FILE_REJECTED',
    });
  });
});

describe('readCsv', () => {
  it('csv with BOM parses; cp1252 bytes rejected', () => {
    const rows = readCsv(Buffer.from('﻿Employee Number,Last Name\n0007,Peña', 'utf8'), 100);
    expect(rows[0]![0]).toBe('Employee Number');
    expect(rows[1]).toEqual(['0007', 'Peña']);
    const cp1252 = Buffer.from([...Buffer.from('0007,Pe'), 0xf1, ...Buffer.from('a')]);
    expect(() => readCsv(cp1252, 100)).toThrowError(/Save the file as CSV UTF-8/);
    expect(() => readCsv(cp1252, 100)).toThrowError(
      expect.objectContaining({ status: 422, code: 'FILE_REJECTED' }),
    );
  });
  it('keeps leading zeros and enforces the row limit', () => {
    expect(readCsv(Buffer.from('a\n0007\n'), 10)[1]).toEqual(['0007']);
    expect(() => readCsv(Buffer.from('a\n1\n2\n3\n'), 2)).toThrowError(/more than 2 rows/);
  });
});

describe('headers', () => {
  it('matches aliases and builds a stable signature', () => {
    const d = detectHeader([
      { name: 'S', rows: [['Emp No', 'Surname', 'Given Name', 'Hire Date']] },
    ]);
    expect(d?.mapping).toMatchObject({ employeeNo: 0, lastName: 1, firstName: 2, dateHired: 3 });
    expect(d?.confidence.employeeNo).toBe(0.8);
    expect(detectHeader([{ name: 'S', rows: [['Foo', 'Bar']] }])).toBeNull();
    expect(headerSignature(['Emp No', 'Last Name'])).toBe(
      headerSignature(['emp no ', 'LAST-NAME']),
    );
    expect(headerSignature(['a'])).not.toBe(headerSignature(['b']));
  });
  it('maps the other employee number aliases', () => {
    for (const alias of ['Employee ID', 'ID No.']) {
      const d = detectHeader([{ name: 'S', rows: [[alias, 'Last Name', 'First Name']] }]);
      expect(d?.mapping.employeeNo).toBe(0);
    }
  });
  it('a tie goes to the first row', () => {
    const row = ['Employee Number', 'Last Name', 'First Name'];
    expect(detectHeader([{ name: 'S', rows: [['x'], row, row] }])?.headerRow).toBe(2);
  });
});

describe('error report and template', () => {
  it('escapes formulas and writes no formula cells', async () => {
    const buf = await buildErrorReport(
      ['Employee Number', 'Last Name'],
      [
        {
          rowNo: 47,
          cells: ['0047', '=1+2'],
          status: 'INVALID',
          codes: ['REQUIRED'],
          messages: ['=cmd|x'],
        },
      ],
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    expect(ws.getRow(1).values).toEqual([
      undefined,
      'Employee Number',
      'Last Name',
      'Row',
      'Status',
      'Error Codes',
      'Messages',
    ]);
    expect(ws.getCell(2, 2).text).toBe("'=1+2");
    expect(ws.getCell(2, 4).text).toBe('INVALID');
    expect(ws.getCell(2, 5).text).toBe('REQUIRED');
    expect(ws.getCell(2, 6).text).toBe("'=cmd|x");
    ws.eachRow((row) =>
      row.eachCell((c) => {
        const v = c.value;
        expect(typeof v === 'object' && v !== null && 'formula' in v).toBe(false);
      }),
    );
  });

  it('builds a template that the header detector maps in full', async () => {
    const buf = await buildTemplate({
      branch: ['BR-A'],
      department: ['DEP-ADM'],
      position: [],
      costCenter: ['CC-100'],
      employmentType: ['REG'],
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Instructions', 'Employees', 'Lists']);
    const emp = wb.getWorksheet('Employees')!;
    expect(wb.getWorksheet('Lists')!.state).toBe('hidden');
    expect(emp.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(emp.getCell(2, 1).numFmt).toBe('@');
    expect(emp.getCell(2, col('branch') + 1).dataValidation.formulae?.[0]).toBe('Lists!$A$2:$A$2');
    expect(emp.getCell(2, col('position') + 1).dataValidation?.type).toBeUndefined();
    const header = (emp.getRow(1).values as unknown[]).slice(1).map(String);
    const d = detectHeader([{ name: 'Employees', rows: [header] }]);
    expect(Object.keys(d!.mapping)).toHaveLength(EMPLOYEE_IMPORT_FIELDS.length);
    let withData = 0;
    emp.eachRow((row, n) => {
      if (n > 1) row.eachCell((c) => c.value !== null && c.value !== undefined && withData++);
    });
    expect(withData).toBe(0);
  });
});
