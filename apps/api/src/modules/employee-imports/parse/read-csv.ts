import { parse } from 'csv-parse/sync';
import { AppError } from '../../../utils/app-error.ts';

/** Parse a CSV upload into string rows (all values stay text, so `0007` stays `0007`). */
export function readCsv(buf: Buffer, maxRows: number): string[][] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    throw new AppError(422, 'FILE_REJECTED', 'Save the file as CSV UTF-8');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let rows: string[][];
  try {
    rows = parse(text, {
      cast: false,
      relax_column_count: true,
      skip_empty_lines: true,
      to: maxRows + 1,
    }) as string[][];
  } catch {
    throw new AppError(422, 'FILE_REJECTED', 'The CSV file could not be read');
  }
  if (rows.length > maxRows) {
    throw new AppError(422, 'FILE_REJECTED', `The file has more than ${maxRows} rows`);
  }
  return rows;
}
