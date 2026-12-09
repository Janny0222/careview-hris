import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { AppError } from '../../../utils/app-error.ts';
import { cellValue, type CellValue } from './text.ts';

export const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_COLUMNS = 256;

export interface XlsxRow {
  sheetName: string;
  /** 1-based row number in the sheet. */
  rowNo: number;
  /** Cells from column A; gaps are null. */
  cells: CellValue[];
  /** The number format of each cell, same indexing as `cells`. */
  numFmts: (string | undefined)[];
}

const reject = (message: string) => new AppError(422, 'FILE_REJECTED', message);

/**
 * Reads the zip directory only (nothing is inflated except `xl/workbook.xml`): the declared
 * uncompressed total, and whether the workbook uses the 1904 date system.
 */
export function inspectXlsx(buf: Buffer): { date1904: boolean; uncompressedBytes: number } {
  let uncompressedBytes = 0;
  let workbook: Uint8Array | undefined;
  try {
    const files = unzipSync(buf, {
      filter: (f) => {
        uncompressedBytes += f.originalSize;
        return f.name === 'xl/workbook.xml';
      },
    });
    workbook = files['xl/workbook.xml'];
  } catch {
    throw reject('The file is not a valid .xlsx workbook');
  }
  const xml = workbook ? new TextDecoder().decode(workbook) : '';
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(xml);
  return { date1904, uncompressedBytes };
}

const ORDER = [
  '[Content_Types].xml',
  '_rels/.rels',
  'xl/workbook.xml',
  'xl/_rels/workbook.xml.rels',
  'xl/styles.xml',
  'xl/sharedStrings.xml',
];

/**
 * ExcelJS's streaming reader needs the workbook parts before the sheets. Excel writes them first;
 * some writers do not, so such a file is repacked (stored, no recompression) in reading order.
 */
function ensureReadableOrder(buf: Buffer): Buffer {
  const names: string[] = [];
  unzipSync(buf, {
    filter: (f) => {
      names.push(f.name);
      return false;
    },
  });
  const firstSheet = names.findIndex((n) => n.startsWith('xl/worksheets/sheet'));
  const lastPart = Math.max(...ORDER.map((n) => names.indexOf(n)));
  if (firstSheet === -1 || lastPart < firstSheet) return buf;
  const files = unzipSync(buf);
  const rank = (n: string) => {
    const i = ORDER.indexOf(n);
    return i === -1 ? ORDER.length : i;
  };
  const ordered: Zippable = {};
  for (const name of Object.keys(files).sort((a, b) => rank(a) - rank(b))) {
    ordered[name] = [files[name]!, { level: 0 }];
  }
  return Buffer.from(zipSync(ordered));
}

/**
 * Streams the rows of every sheet. Formulas are never evaluated (cached result only), macros are
 * never touched. Over the size or row limit gives `FILE_REJECTED`.
 */
export async function* readXlsx(
  buf: Buffer,
  opts: { maxRows: number; maxUncompressedBytes?: number },
): AsyncGenerator<XlsxRow> {
  const limit = opts.maxUncompressedBytes ?? MAX_UNCOMPRESSED_BYTES;
  const { uncompressedBytes } = inspectXlsx(buf);
  if (uncompressedBytes > limit) throw reject('The file is too large when unpacked');

  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([ensureReadableOrder(buf)]), {
    worksheets: 'emit',
    sharedStrings: 'cache',
    styles: 'cache',
    hyperlinks: 'ignore',
    entries: 'ignore',
  });
  let total = 0;
  try {
    for await (const sheet of reader) {
      const sheetName = (sheet as unknown as { name?: string }).name ?? 'Sheet';
      for await (const row of sheet) {
        if (++total > opts.maxRows) throw reject(`The file has more than ${opts.maxRows} rows`);
        const cells: CellValue[] = [];
        const numFmts: (string | undefined)[] = [];
        row.eachCell({ includeEmpty: true }, (cell, col) => {
          if (col > MAX_COLUMNS) return;
          while (cells.length < col - 1) {
            cells.push(null);
            numFmts.push(undefined);
          }
          cells.push(cellValue(cell));
          numFmts.push(cell.numFmt || undefined);
        });
        yield { sheetName, rowNo: row.number, cells, numFmts };
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw reject('The workbook could not be read');
  }
}
