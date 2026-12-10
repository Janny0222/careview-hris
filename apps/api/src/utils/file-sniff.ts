import { extname } from 'node:path';
import { unzipSync } from 'fflate';

export type SniffedType = 'pdf' | 'png' | 'jpeg' | 'xlsx' | 'csv';

const EXTENSIONS: Record<SniffedType, readonly string[]> = {
  pdf: ['.pdf'],
  png: ['.png'],
  jpeg: ['.jpg', '.jpeg'],
  xlsx: ['.xlsx'],
  csv: ['.csv'],
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** Upper bound for the two zip entries we inflate, so a crafted archive cannot balloon memory. */
const MAX_ENTRY_BYTES = 20 * 1024 * 1024;

/** A real workbook: a zip with xl/workbook.xml, and no macro parts or macro-enabled content type. */
function isMacroFreeXlsx(buf: Buffer): boolean {
  try {
    const names = new Set<string>();
    const files = unzipSync(new Uint8Array(buf), {
      filter: (f) => {
        names.add(f.name);
        const wanted = f.name === '[Content_Types].xml' || f.name === 'xl/workbook.xml';
        return wanted && f.originalSize <= MAX_ENTRY_BYTES;
      },
    });
    if (!names.has('xl/workbook.xml') || !files['xl/workbook.xml']) return false;
    if ([...names].some((n) => /^xl\/vbaProject\.bin$/i.test(n))) return false;
    const types = files['[Content_Types].xml'];
    const typesXml = types ? Buffer.from(types).toString('utf8') : '';
    return !/macroEnabled|vbaProject/i.test(typesXml);
  } catch {
    return false;
  }
}

function isUtf8Text(buf: Buffer): boolean {
  if (buf.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

function detect(buf: Buffer, ext: string): SniffedType | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf.subarray(0, 8).equals(PNG_MAGIC)) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 4).equals(ZIP_MAGIC)) return isMacroFreeXlsx(buf) ? 'xlsx' : null;
  if (ext === '.csv' && isUtf8Text(buf)) return 'csv';
  return null;
}

/**
 * Identifies an upload from its bytes, never from its declared type. Returns null for anything
 * outside the allowed set, for macro-enabled workbooks, for legacy .xls, and when the filename
 * extension disagrees with the detected type.
 */
export function sniffFile(buf: Buffer, filename: string): SniffedType | null {
  const ext = extname(filename).toLowerCase();
  const type = detect(buf, ext);
  if (type === null) return null;
  return EXTENSIONS[type].includes(ext) ? type : null;
}
