/**
 * Writes the synthetic employee import fixtures (seeded, deterministic, no real data):
 *   pnpm --filter @careview/api fixtures:import
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMPLOYEE_IMPORT_FIELDS, type ImportFieldKey } from '@careview/shared';
import ExcelJS from 'exceljs';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import {
  E2E_EMPLOYEE_NOS,
  FIXTURE_DATA_ROWS,
  FIXTURE_HEADER_ROW,
  FIXTURE_ORG_CODES,
  FIXTURE_SHEET,
  FIXTURE_UNKNOWN_DEPARTMENT,
} from './employee-import-contract.ts';

const here = dirname(fileURLToPath(import.meta.url));
const OUT_API = resolve(here, 'employee-import-50.xlsx');
const OUT_E2E = resolve(here, '../../../../e2e/fixtures/employee-import-e2e.xlsx');
const FIXED_DATE = new Date(Date.UTC(2026, 0, 1));

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = [
  'Ana',
  'Ben',
  'Carla',
  'Dante',
  'Elena',
  'Felix',
  'Gina',
  'Hugo',
  'Iris',
  'Jun',
  'Kara',
  'Luis',
  'Mara',
  'Nico',
  'Olga',
  'Paolo',
];
const LAST = [
  'Reyes',
  'Cruz',
  'Santos',
  'Garcia',
  'Mendoza',
  'Torres',
  'Flores',
  'Ramos',
  'Aquino',
  'Bautista',
  'Castillo',
  'Dizon',
  'Fabian',
  'Lim',
  'Navarro',
  'Ocampo',
];
const MIDDLE = ['Abad', 'Bonifacio', 'Cabrera', 'Domingo', 'Esteban', 'Francisco'];

type Cell = string | number | Date | null;
type RowData = Partial<Record<ImportFieldKey, Cell>>;

const rand = mulberry32(20261209);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const digits = (n: number): string =>
  Array.from({ length: n }, () => Math.floor(rand() * 10)).join('');

const usedIds = new Set<string>();
/** A unique `99`-prefixed ID: it cannot equal a baseline ID (see the contract). */
function govId(len: number): string {
  for (;;) {
    const id = `99${digits(len - 2)}`;
    if (!usedIds.has(id)) {
      usedIds.add(id);
      return id;
    }
  }
}
const dashSss = (s: string) => `${s.slice(0, 2)}-${s.slice(2, 9)}-${s.slice(9)}`;
const dashTin = (s: string) => `${s.slice(0, 3)}-${s.slice(3, 6)}-${s.slice(6, 9)}`;

function isoDate(y: number, m: number, d: number): string {
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
}

/** A complete, valid new-employee row. */
function newEmployee(i: number): RowData {
  const first = pick(FIRST);
  const last = pick(LAST);
  const hired = isoDate(
    2020 + Math.floor(rand() * 5),
    1 + Math.floor(rand() * 12),
    1 + Math.floor(rand() * 28),
  );
  return {
    employeeNo: String(i).padStart(4, '0'),
    lastName: last,
    firstName: first,
    middleName: pick(MIDDLE),
    birthDate: isoDate(
      1975 + Math.floor(rand() * 30),
      1 + Math.floor(rand() * 12),
      1 + Math.floor(rand() * 28),
    ),
    branch: pick(FIXTURE_ORG_CODES.branches),
    department: pick(FIXTURE_ORG_CODES.departments),
    position: pick(FIXTURE_ORG_CODES.positions),
    costCenter: pick(FIXTURE_ORG_CODES.costCenters),
    employmentType: 'REG',
    employmentStatus: 'ACTIVE',
    dateHired: hired,
    salaryType: 'MONTHLY',
    salaryRate: 18000 + Math.floor(rand() * 40) * 500,
    // A Salary Effective Date is always given, so a rerun as an update creates a history row.
    salaryEffectiveDate: hired,
    companyEmail: `${first}.${last}.${i}@fixture.example.test`.toLowerCase(),
    mobile: `0917${digits(7)}`,
    sss: dashSss(govId(10)),
    philhealth: govId(12),
    pagibig: govId(12),
    tin: dashTin(govId(9)),
    minimumWageEarner: 'No',
  };
}

function buildMasterlistRows(): RowData[] {
  const rows: RowData[] = [];
  for (let i = 1; i <= 36; i++) rows.push(newEmployee(i));
  rows[3]!.dateHired = new Date(Date.UTC(2022, 5, 15)); // row 4: an Excel date cell
  rows[4]!.dateHired = '2022-07-01'; // row 5: ISO text
  // Salary starts on the hire date (an earlier Salary Effective Date is SALARY_BEFORE_HIRE).
  rows[3]!.salaryEffectiveDate = '2022-06-15';
  rows[4]!.salaryEffectiveDate = '2022-07-01';
  rows[5]!.lastName = '  Peña  '; // row 6: padded name
  rows.push({ ...newEmployee(37), employeeNo: 37 }); // rows 37-38: numeric, General format
  rows.push({ ...newEmployee(38), employeeNo: 38 });
  // Updates carry only the Employee Number and the changed cells; blank means unchanged.
  rows.push({ employeeNo: '0901', salaryRate: 26000.0, salaryEffectiveDate: '2027-01-01' });
  rows.push({ employeeNo: '0902', salaryRate: 31500.5, salaryEffectiveDate: '2027-01-16' });
  rows.push({ employeeNo: '0903', mobile: '09181234567' });
  rows.push({ employeeNo: '0904', position: 'ACC', effectiveDate: '2027-01-01' });
  rows.push({ ...newEmployee(43), lastName: null });
  rows.push({ ...newEmployee(44), department: FIXTURE_UNKNOWN_DEPARTMENT });
  rows.push({ ...newEmployee(45), dateHired: '13/45/2020', salaryEffectiveDate: '2020-01-01' });
  rows.push({ ...newEmployee(46), salaryRate: '12,000.505' });
  rows.push({ ...newEmployee(47), lastName: '=1+2', dateHired: null });
  rows.push({ ...newEmployee(48), sss: '34-1234567-8' }); // equals baseline 0905
  rows.push({ ...newEmployee(49), employeeNo: '0049' });
  rows.push({ ...newEmployee(49), employeeNo: '0049' }); // second 0049, own IDs and email
  const last = rows[49]!;
  last.companyEmail = `second.0049@fixture.example.test`;
  last.lastName = pick(LAST);
  if (rows.length !== FIXTURE_DATA_ROWS) throw new Error(`expected ${FIXTURE_DATA_ROWS} rows`);
  return rows;
}

function writeSheetRows(ws: ExcelJS.Worksheet, firstRow: number, rows: RowData[]): void {
  const keys = EMPLOYEE_IMPORT_FIELDS.map((f) => f.key);
  rows.forEach((data, r) => {
    keys.forEach((key, c) => {
      const v = data[key];
      if (v === null || v === undefined) return;
      ws.getCell(firstRow + r, c + 1).value = v;
    });
  });
}

function setHeader(ws: ExcelJS.Worksheet, rowNo: number): void {
  const row = ws.getRow(rowNo);
  EMPLOYEE_IMPORT_FIELDS.forEach((f, i) => {
    row.getCell(i + 1).value = f.label;
  });
  row.font = { bold: true };
}

/** ExcelJS stamps zip entries with the current time; repack with a fixed one so bytes are stable. */
async function toStableBuffer(wb: ExcelJS.Workbook): Promise<Buffer> {
  const files = unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()));
  const out: Zippable = {};
  for (const name of Object.keys(files).sort()) {
    out[name] = [files[name]!, { level: 9, mtime: FIXED_DATE }];
  }
  return Buffer.from(zipSync(out));
}

function newWorkbook(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Careview synthetic fixture';
  wb.created = FIXED_DATE;
  wb.modified = FIXED_DATE;
  return wb;
}

async function buildMasterlist(): Promise<Buffer> {
  const wb = newWorkbook();
  const notes = wb.addWorksheet('Notes');
  notes.addRow(['Synthetic data for tests. No real employees.']);
  notes.addRow(['Generated by apps/api/tests/fixtures/generate-employee-import.ts']);

  const ws = wb.addWorksheet(FIXTURE_SHEET);
  ws.getCell(1, 1).value = 'Careview Masterlist (synthetic)';
  ws.getCell(2, 1).value = 'Test data only';
  // row 3 stays blank; the header is on row 4
  setHeader(ws, FIXTURE_HEADER_ROW);
  const rows = buildMasterlistRows();
  writeSheetRows(ws, FIXTURE_HEADER_ROW + 1, rows);
  const first = FIXTURE_HEADER_ROW + 1;
  for (let i = 0; i < 3; i++) {
    // rows 1-3: numeric employee numbers that carry a 0000 number format
    const cell = ws.getCell(first + i, 1);
    cell.value = i + 1;
    cell.numFmt = '0000';
  }
  const hiredCol = EMPLOYEE_IMPORT_FIELDS.findIndex((f) => f.key === 'dateHired') + 1;
  ws.getCell(first + 3, hiredCol).numFmt = 'yyyy-mm-dd'; // row 4's Excel date cell
  return toStableBuffer(wb);
}

async function buildE2e(): Promise<Buffer> {
  const wb = newWorkbook();
  const ws = wb.addWorksheet('Employees');
  setHeader(ws, 1);
  const rows = E2E_EMPLOYEE_NOS.map((no, i) => ({
    ...newEmployee(900 + i),
    employeeNo: no,
    companyEmail: `e2e.${no}@fixture.example.test`,
    lastName: `Import${i + 1}`,
  }));
  writeSheetRows(ws, 2, rows);
  return toStableBuffer(wb);
}

writeFileSync(OUT_API, await buildMasterlist());
writeFileSync(OUT_E2E, await buildE2e());
console.log(`wrote ${OUT_API}\nwrote ${OUT_E2E}`);
