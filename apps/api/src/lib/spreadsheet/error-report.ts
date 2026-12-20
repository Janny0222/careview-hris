import ExcelJS from 'exceljs';
import { escapeCell } from './escape.ts';

export interface ErrorReportRow {
  rowNo: number;
  cells: unknown[];
  status: string;
  codes: string[];
  messages: string[];
}

/** The original columns plus Row, Status, Error Codes and Messages; every cell is escaped. */
export async function buildErrorReport(headers: string[], rows: ErrorReportRow[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Errors', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.addRow([...headers, 'Row', 'Status', 'Error Codes', 'Messages'].map(escapeCell)).font = {
    bold: true,
  };
  for (const r of rows) {
    const cells = headers.map((_, i) => escapeCell(r.cells[i] ?? null));
    ws.addRow([
      ...cells,
      r.rowNo,
      escapeCell(r.status),
      escapeCell(r.codes.join(', ')),
      escapeCell(r.messages.join('; ')),
    ]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
