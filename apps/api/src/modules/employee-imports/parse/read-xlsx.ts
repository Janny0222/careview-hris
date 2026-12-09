import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { Unzip, UnzipInflate, UnzipPassThrough, zipSync, type Zippable } from 'fflate';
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
const invalid = () => reject('The file is not a valid .xlsx workbook');
const corrupt = () => reject('The file is corrupt (zip entries are inconsistent)');

interface CentralEntry {
  name: string;
  offset: number;
  compressedSize: number;
  size: number;
}

/** The central directory, parsed by hand (names and declared sizes only; nothing is inflated). */
function readCentralDirectory(buf: Buffer): CentralEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw invalid();
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || pos === 0xffffffff) throw invalid(); // zip64 is not accepted
  const entries: CentralEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw invalid();
    const flags = buf.readUInt16LE(pos + 8);
    const nameLen = buf.readUInt16LE(pos + 28);
    const skip = nameLen + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
    if (pos + 46 + skip > buf.length) throw invalid();
    const compressedSize = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    if (compressedSize === 0xffffffff || size === 0xffffffff) throw invalid();
    entries.push({
      name: buf.toString(flags & 0x800 ? 'utf8' : 'latin1', pos + 46, pos + 46 + nameLen),
      offset: buf.readUInt32LE(pos + 42),
      compressedSize,
      size,
    });
    pos += 46 + skip;
  }
  return entries;
}

/**
 * The only place attacker bytes are ever inflated. A streaming pass over the local entries counts
 * the bytes that really come out (aborting once the total passes the limit) and keeps them. The
 * file is then rejected unless the central directory agrees with what was actually read:
 * unique names, the same entries in the same order, and the declared sizes equal to the real ones.
 * Nothing but these verified entries is used afterwards; the original archive is never inflated
 * a second time.
 */
function verifyAndExtract(
  buf: Buffer,
  limit: number,
): { entries: Map<string, Uint8Array>; bytes: number } {
  const central = readCentralDirectory(buf);
  const declaredTotal = central.reduce((sum, e) => sum + e.size, 0);
  if (declaredTotal > limit) throw reject('The file is too large when unpacked');

  const chunks = new Map<string, Uint8Array[]>();
  const order: string[] = [];
  let total = 0;
  let failure: AppError | null = null;
  try {
    const unzip = new Unzip((file) => {
      if (chunks.has(file.name)) {
        failure = corrupt(); // the same name twice in the local headers
        throw failure;
      }
      const mine: Uint8Array[] = [];
      chunks.set(file.name, mine);
      order.push(file.name);
      file.ondata = (err, chunk) => {
        if (err) throw err;
        total += chunk.length;
        if (total > limit) {
          failure = reject('The file is too large when unpacked');
          throw failure;
        }
        mine.push(chunk);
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
    throw invalid();
  }

  // The central directory must describe exactly the local entries the stream saw, in file order.
  const byOffset = [...central].sort((a, b) => a.offset - b.offset);
  if (
    new Set(central.map((e) => e.name)).size !== central.length ||
    byOffset.length !== order.length ||
    byOffset.some((e, i) => e.name !== order[i])
  ) {
    throw corrupt();
  }
  const entries = new Map<string, Uint8Array>();
  for (const e of central) {
    const parts = chunks.get(e.name)!;
    const data = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) {
      data.set(p, at);
      at += p.length;
    }
    if (data.length !== e.size) throw corrupt();
    entries.set(e.name, data);
  }
  return { entries, bytes: total };
}

/**
 * Verifies the archive (see `verifyAndExtract`) and reads whether the workbook uses the 1904 date
 * system. Over the limit, a lying size, a duplicate name or an inconsistent directory gives
 * `FILE_REJECTED`.
 */
export function inspectXlsx(
  buf: Buffer,
  maxUncompressedBytes: number = MAX_UNCOMPRESSED_BYTES,
): { date1904: boolean; uncompressedBytes: number } {
  const { entries, bytes } = verifyAndExtract(buf, maxUncompressedBytes);
  return { date1904: workbookIs1904(entries), uncompressedBytes: bytes };
}

function workbookIs1904(entries: Map<string, Uint8Array>): boolean {
  const wb = entries.get('xl/workbook.xml');
  const xml = wb ? new TextDecoder().decode(wb) : '';
  return /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(xml);
}

/** C0 controls other than tab, LF and CR: never legal in XML 1.0. */
function hasIllegalXmlByte(data: Uint8Array): boolean {
  for (const b of data) {
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) return true;
  }
  return false;
}

/**
 * Every XML part must be free of bytes XML 1.0 forbids. ExcelJS's parser slows to a crawl on such
 * input (a small zip of NUL bytes pins a CPU for minutes), so it never gets to see it.
 */
function assertXmlBytes(entries: Map<string, Uint8Array>): void {
  for (const [name, data] of entries) {
    if (/\.(xml|rels)$/i.test(name) && hasIllegalXmlByte(data)) {
      throw reject('The workbook contains characters that are not allowed in a spreadsheet');
    }
  }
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
 * A fresh, canonical archive built only from the verified entries, workbook parts first (ExcelJS's
 * streaming reader needs them before the sheets), stored without compression.
 */
function canonicalZip(entries: Map<string, Uint8Array>): Buffer {
  const rank = (n: string) => {
    const i = ORDER.indexOf(n);
    return i === -1 ? ORDER.length : i;
  };
  const ordered: Zippable = {};
  for (const name of [...entries.keys()].sort((a, b) => rank(a) - rank(b))) {
    if (name.endsWith('/')) continue;
    ordered[name] = [entries.get(name)!, { level: 0 }];
  }
  return Buffer.from(zipSync(ordered));
}

/**
 * Streams the rows of every sheet. Formulas are never evaluated (cached result only), macros are
 * never touched. Over the size or row limit gives `FILE_REJECTED`.
 */
export async function* readXlsx(
  buf: Buffer,
  opts: {
    maxRows: number;
    maxUncompressedBytes?: number;
    /** Called once, before the first row, with workbook-level facts. */
    onWorkbook?: (info: { date1904: boolean }) => void;
  },
): AsyncGenerator<XlsxRow> {
  const limit = opts.maxUncompressedBytes ?? MAX_UNCOMPRESSED_BYTES;
  // Only the verified entries, repacked, ever reach ExcelJS; the upload itself never does.
  const { entries } = verifyAndExtract(buf, limit);
  assertXmlBytes(entries);
  opts.onWorkbook?.({ date1904: workbookIs1904(entries) });

  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([canonicalZip(entries)]), {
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
