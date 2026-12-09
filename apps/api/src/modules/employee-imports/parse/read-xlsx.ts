import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { Unzip, UnzipInflate, UnzipPassThrough, unzipSync, zipSync, type Zippable } from 'fflate';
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
 * Inflates every entry in a streaming pass, discarding the output, and counts the bytes that
 * really come out. The sizes a zip declares are attacker-controlled, so they are only compared
 * with the truth: an entry whose real size differs from its declared size, or a total over the
 * limit, is rejected (the pass aborts as soon as the limit is crossed, so memory stays flat).
 */
function verifyInflatedSize(buf: Buffer, limit: number): number {
  const declared = new Map<string, number>();
  try {
    unzipSync(buf, {
      filter: (f) => {
        declared.set(f.name, f.originalSize);
        return false;
      },
    });
  } catch {
    throw reject('The file is not a valid .xlsx workbook');
  }
  let total = 0;
  let failure: AppError | null = null;
  const actual = new Map<string, number>();
  try {
    const unzip = new Unzip((file) => {
      actual.set(file.name, 0);
      file.ondata = (err, chunk) => {
        if (err) throw err;
        total += chunk.length;
        actual.set(file.name, actual.get(file.name)! + chunk.length);
        if (total > limit) {
          failure = reject('The file is too large when unpacked');
          throw failure;
        }
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    unzip.register(UnzipPassThrough);
    const CHUNK = 64 * 1024;
    for (let i = 0; i < buf.length; i += CHUNK) {
      unzip.push(buf.subarray(i, Math.min(i + CHUNK, buf.length)), i + CHUNK >= buf.length);
    }
  } catch (err) {
    if (failure) throw failure;
    if (err instanceof AppError) throw err;
    throw reject('The file is not a valid .xlsx workbook');
  }
  for (const [name, size] of declared) {
    if (name.endsWith('/')) continue;
    if (actual.get(name) !== size) throw reject('The file is corrupt (entry size mismatch)');
  }
  for (const name of actual.keys()) {
    if (!declared.has(name)) throw reject('The file is corrupt (entry mismatch)');
  }
  return total;
}

/**
 * Checks the real inflated size (see `verifyInflatedSize`), then reads whether the workbook uses
 * the 1904 date system. Over the limit or a lying size gives `FILE_REJECTED`.
 */
export function inspectXlsx(
  buf: Buffer,
  maxUncompressedBytes: number = MAX_UNCOMPRESSED_BYTES,
): { date1904: boolean; uncompressedBytes: number } {
  const uncompressedBytes = verifyInflatedSize(buf, maxUncompressedBytes);
  let workbook: Uint8Array | undefined;
  try {
    workbook = unzipSync(buf, { filter: (f) => f.name === 'xl/workbook.xml' })['xl/workbook.xml'];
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
  // Real inflated size is verified before ExcelJS (or the repack below) sees any of the data.
  inspectXlsx(buf, limit);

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
