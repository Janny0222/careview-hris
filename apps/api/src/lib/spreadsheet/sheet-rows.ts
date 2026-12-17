import { extname } from 'node:path';
import { AppError } from '../../utils/app-error.ts';
import { sniffFile } from '../../utils/file-sniff.ts';
import { readCsv } from './read-csv.ts';
import { readXlsx } from './read-xlsx.ts';
import { cellToString, type CellValue } from './text.ts';

/** An accepted import upload: an .xlsx workbook or a UTF-8 .csv. */
export type SourceKind = 'xlsx' | 'csv';

export const SOURCE_MIME: Record<SourceKind, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};
export const XLSX_MIME = SOURCE_MIME.xlsx;

/** `.xlsx` or `.csv` by content; a `.csv` that is not UTF-8 gets the save-as hint (F19). */
export function sniffImportFile(buf: Buffer, name: string): SourceKind {
  const type = sniffFile(buf, name);
  if (type === 'xlsx' || type === 'csv') return type;
  if (extname(name).toLowerCase() === '.csv') {
    throw new AppError(422, 'FILE_REJECTED', 'Save the file as CSV UTF-8');
  }
  throw new AppError(
    422,
    'FILE_REJECTED',
    'Only .xlsx workbooks and .csv files whose content matches their extension are accepted.',
  );
}

export interface SheetRow {
  sheetName: string;
  /** 1-based sheet row. */
  rowNo: number;
  cells: CellValue[];
  numFmts: (string | undefined)[];
}

/** Every row of every sheet (blank rows are not emitted, so `rowNo` places them). */
export async function* readSheetRows(
  buf: Buffer,
  kind: SourceKind,
  maxRows: number,
  onWorkbook?: (info: { date1904: boolean }) => void,
): AsyncGenerator<SheetRow> {
  if (kind === 'xlsx') {
    yield* readXlsx(buf, { maxRows, ...(onWorkbook && { onWorkbook }) });
    return;
  }
  onWorkbook?.({ date1904: false });
  const rows = readCsv(buf, maxRows);
  for (const [i, cells] of rows.entries()) {
    yield { sheetName: 'CSV', rowNo: i + 1, cells, numFmts: [] };
  }
}

/** Header cells as text, without trailing empty cells. */
export function headerTexts(cells: CellValue[]): string[] {
  const texts = cells.map(cellToString);
  while (texts.length > 0 && texts[texts.length - 1] === '') texts.pop();
  return texts;
}
