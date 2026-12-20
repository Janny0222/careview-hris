import {
  DTR_FIELDS_BY_FORMAT,
  DTR_MIN_HEADER_MATCHES,
  type DtrFieldKey,
  type DtrFormat,
} from '@careview/shared';
import {
  detectHeader,
  type FieldDef,
  type HeaderDetection,
} from '../../../lib/spreadsheet/index.ts';

export type DtrHeaderDetection = HeaderDetection<DtrFieldKey>;

/** The mappable columns of a DTR format, as the header matcher wants them. */
export function dtrFieldDefs(format: DtrFormat): readonly FieldDef<DtrFieldKey>[] {
  return DTR_FIELDS_BY_FORMAT[format];
}

/** The keys a row cannot be imported without. */
export function dtrRequiredKeys(format: DtrFormat): DtrFieldKey[] {
  return DTR_FIELDS_BY_FORMAT[format].filter((f) => f.required).map((f) => f.key);
}

/** The header row of a DTR file: a row of the first 20 with at least 2 alias matches. */
export function detectDtrHeader(
  sheets: { name: string; rows: string[][] }[],
  format: DtrFormat,
): DtrHeaderDetection | null {
  return detectHeader(sheets, dtrFieldDefs(format), DTR_MIN_HEADER_MATCHES);
}
