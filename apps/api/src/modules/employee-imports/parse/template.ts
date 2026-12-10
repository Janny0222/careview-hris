import { EMPLOYEE_IMPORT_FIELDS, EMPLOYEE_STATUSES, SALARY_TYPES } from '@careview/shared';
import ExcelJS from 'exceljs';

export type TemplateLists = Record<
  'branch' | 'department' | 'position' | 'costCenter' | 'employmentType',
  string[]
>;

const TEXT_COLUMNS = new Set([
  'employeeNo',
  'mobile',
  'sss',
  'philhealth',
  'pagibig',
  'tin',
  'birthDate',
  'dateHired',
  'effectiveDate',
  'salaryEffectiveDate',
]);
const VALIDATED_ROWS = 2000;

const INSTRUCTIONS = [
  'Careview HRIS employee import template',
  '',
  'Fill the Employees sheet, one employee per row, then upload it. Do not rename the headers.',
  'Employee Number, IDs and dates are formatted as text so leading zeros are kept (0007, not 7).',
  'Dates: write YYYY-MM-DD (for example 2024-01-31).',
  'Branch, Department, Position, Cost Center and Employment Type: pick from the drop-down (code or name).',
  'Salary Rate: a plain amount with up to 2 decimals. Salary Effective Date is when that rate starts.',
  'For updates, fill only the Employee Number and the columns to change. A blank cell leaves the value as it is.',
  'Use real company data only in your own copy; never share a filled file by email.',
];

/** The downloadable .xlsx template: instructions, an empty Employees sheet and a hidden Lists sheet. */
export async function buildTemplate(lists: TemplateLists): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet('Instructions');
  info.getColumn(1).width = 110;
  INSTRUCTIONS.forEach((line, i) => {
    const row = info.addRow([line]);
    if (i === 0) row.font = { bold: true, size: 14 };
  });

  const ws = wb.addWorksheet('Employees', { views: [{ state: 'frozen', ySplit: 1 }] });
  const lookup = wb.addWorksheet('Lists', { state: 'hidden' });

  const columnOf = new Map<string, number>();
  EMPLOYEE_IMPORT_FIELDS.forEach((field, i) => {
    columnOf.set(field.key, i + 1);
    const col = ws.getColumn(i + 1);
    col.width = Math.max(14, field.label.length + 4);
    if (TEXT_COLUMNS.has(field.key)) col.numFmt = '@';
  });
  const header = ws.getRow(1);
  header.values = EMPLOYEE_IMPORT_FIELDS.map((f) => f.label);
  header.font = { bold: true };

  const listColumns: [string, string[]][] = [
    ['branch', lists.branch],
    ['department', lists.department],
    ['position', lists.position],
    ['costCenter', lists.costCenter],
    ['employmentType', lists.employmentType],
  ];
  listColumns.forEach(([key, values], i) => {
    lookup.getRow(1).getCell(i + 1).value = key;
    values.forEach((v, j) => {
      lookup.getRow(j + 2).getCell(i + 1).value = v;
    });
    const letter = lookup.getColumn(i + 1).letter;
    if (values.length === 0) return;
    applyList(ws, columnOf.get(key)!, `Lists!$${letter}$2:$${letter}$${values.length + 1}`);
  });
  applyList(ws, columnOf.get('employmentStatus')!, `"${EMPLOYEE_STATUSES.join(',')}"`);
  applyList(ws, columnOf.get('salaryType')!, `"${SALARY_TYPES.join(',')}"`);
  applyList(ws, columnOf.get('minimumWageEarner')!, '"Yes,No"');

  return Buffer.from(await wb.xlsx.writeBuffer());
}

function applyList(ws: ExcelJS.Worksheet, col: number, formula: string): void {
  for (let r = 2; r <= VALIDATED_ROWS + 1; r++) {
    ws.getCell(r, col).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [formula],
      showErrorMessage: true,
      errorStyle: 'warning',
    };
  }
}
