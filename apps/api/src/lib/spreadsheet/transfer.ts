import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { XLSX_MIME } from './sheet-rows.ts';

/** Reads a whole stream (a stored import file) into one buffer. */
export async function toBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

/** `isoDate` plus `years` calendar years (import file retention dates). */
export function plusYears(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const pad = (n: number) => String(n).padStart(2, '0');
  // Feb 29 + n years where that year has none: Feb 28 (never a later date).
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${pad(m)}-${pad(Math.min(d, last))}`;
}

/** Sends a workbook (template or error report) as a download that is never cached. */
export async function sendXlsx(
  res: Response,
  body: Readable | Buffer,
  fileName: string,
): Promise<void> {
  res.status(200);
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (Buffer.isBuffer(body)) {
    res.end(body);
    return;
  }
  try {
    await pipeline(body, res);
  } catch {
    // Headers are already out: all that is left is to cut the connection.
    res.destroy();
  }
}
