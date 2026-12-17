import { DTR_FIELDS_BY_FORMAT, type DtrFormat } from '@careview/shared';
import ExcelJS from 'exceljs';

const SHEET_NAMES: Record<DtrFormat, string> = { A: 'Raw Logs', B: 'Daily Summary' };

/** Column formats: the employee number stays text so leading zeros survive. */
const COLUMN_FORMATS: Record<string, string> = {
  employeeNo: '@',
  timestamp: 'yyyy-mm-dd hh:mm:ss',
  date: 'yyyy-mm-dd',
  timeIn: 'hh:mm',
  timeOut: 'hh:mm',
};

const COMMON = [
  'Times are Philippine time (Asia/Manila). Do not rename the headers.',
  'Employee Number is formatted as text so leading zeros are kept (0007, not 7).',
  'Never share a filled file by email; use real company data only in your own copy.',
];

const INSTRUCTIONS: Record<DtrFormat, string[]> = {
  A: [
    'Careview HRIS DTR template: raw biometric logs',
    '',
    'Fill the Raw Logs sheet with one row per punch, then upload it.',
    ...COMMON,
    'Timestamp: an Excel date-time cell or text as YYYY-MM-DD HH:mm:ss (for example 2026-12-01 07:58:00).',
    'Text such as 12/01/2026 07:58 is accepted only if you pick MM/DD/YYYY or DD/MM/YYYY while mapping.',
    'Log Type is optional: IN, OUT or blank. A blank type is inferred from the order of the day and flagged.',
    'Device ID is optional.',
  ],
  B: [
    'Careview HRIS DTR template: daily summary',
    '',
    'Fill the Daily Summary sheet with one row per employee per day, then upload it.',
    ...COMMON,
    'Date: YYYY-MM-DD. Time In and Time Out: HH:mm (for example 07:58) or h:mm AM/PM.',
    'A Time Out earlier than Time In is the next day only when that day is on an overnight (night) schedule; otherwise the row is rejected.',
    'Break Minutes is optional and counts as the declared break for that day.',
    'Re-uploading a day with different times replaces the earlier summary, with a warning.',
  ],
};

/** The downloadable DTR .xlsx template of a format: an instructions sheet and an empty data sheet. */
export async function buildDtrTemplate(format: DtrFormat): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet('Instructions');
  info.getColumn(1).width = 110;
  INSTRUCTIONS[format].forEach((line, i) => {
    const row = info.addRow([line]);
    if (i === 0) row.font = { bold: true, size: 14 };
  });

  const fields = DTR_FIELDS_BY_FORMAT[format];
  const ws = wb.addWorksheet(SHEET_NAMES[format], { views: [{ state: 'frozen', ySplit: 1 }] });
  fields.forEach((f, i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.max(16, f.label.length + 4);
    const numFmt = COLUMN_FORMATS[f.key];
    if (numFmt) col.numFmt = numFmt;
  });
  const header = ws.getRow(1);
  header.values = fields.map((f) => f.label);
  header.font = { bold: true };

  if (format === 'A') {
    const col = fields.findIndex((f) => f.key === 'logType') + 1;
    for (let r = 2; r <= 2001; r++) {
      ws.getCell(r, col).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"IN,OUT"'],
        showErrorMessage: true,
        errorStyle: 'warning',
      };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
