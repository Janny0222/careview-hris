import { createHash } from 'node:crypto';
import { EMPLOYEE_IMPORT_FIELDS, type ImportFieldKey } from '@careview/shared';

export function normalizeHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const ALIAS_TO_KEY = new Map<string, { key: ImportFieldKey; exact: boolean }>();
for (const field of EMPLOYEE_IMPORT_FIELDS) {
  field.aliases.forEach((alias, i) => {
    const n = normalizeHeader(alias);
    if (!ALIAS_TO_KEY.has(n)) ALIAS_TO_KEY.set(n, { key: field.key, exact: i === 0 });
  });
}

const ALL_KEYS = EMPLOYEE_IMPORT_FIELDS.map((f) => f.key);
const SCAN_ROWS = 20;
const MIN_MATCHES = 3;

export interface HeaderDetection {
  sheetName: string;
  /** 1-based row number of the header. */
  headerRow: number;
  /** Field to 0-based column index. */
  mapping: Partial<Record<ImportFieldKey, number>>;
  /** 1 for a label match, 0.8 for an alias, 0 when unmapped. */
  confidence: Record<ImportFieldKey, number>;
}

function matchRow(row: string[]): Pick<HeaderDetection, 'mapping' | 'confidence'> {
  const mapping: Partial<Record<ImportFieldKey, number>> = {};
  const confidence = Object.fromEntries(ALL_KEYS.map((k) => [k, 0])) as Record<
    ImportFieldKey,
    number
  >;
  row.forEach((cell, col) => {
    const hit = ALIAS_TO_KEY.get(normalizeHeader(cell ?? ''));
    if (!hit) return;
    const score = hit.exact ? 1 : 0.8;
    if (score > confidence[hit.key]) {
      mapping[hit.key] = col;
      confidence[hit.key] = score;
    }
  });
  return { mapping, confidence };
}

/** The header row: the row (first 20 of each sheet) with the most alias matches; ties go first. */
export function detectHeader(sheets: { name: string; rows: string[][] }[]): HeaderDetection | null {
  let best: HeaderDetection | null = null;
  let bestCount = 0;
  for (const sheet of sheets) {
    sheet.rows.slice(0, SCAN_ROWS).forEach((row, i) => {
      const m = matchRow(row);
      const count = Object.keys(m.mapping).length;
      if (count >= MIN_MATCHES && count > bestCount) {
        best = { sheetName: sheet.name, headerRow: i + 1, ...m };
        bestCount = count;
      }
    });
  }
  return best;
}

/** A stable fingerprint of a header row, for remembering a saved mapping. */
export function headerSignature(headers: string[]): string {
  return createHash('sha256').update(headers.map(normalizeHeader).join('|')).digest('hex');
}
