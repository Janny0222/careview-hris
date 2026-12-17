import { createHash } from 'node:crypto';

export function normalizeHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** A mappable column: `aliases[0]` is the label (an exact match scores 1, any other alias 0.8). */
export interface FieldDef<K extends string = string> {
  key: K;
  label: string;
  aliases: readonly string[];
}

const SCAN_ROWS = 20;

export interface HeaderDetection<K extends string = string> {
  sheetName: string;
  /** 1-based row number of the header. */
  headerRow: number;
  /** Field to 0-based column index. */
  mapping: Partial<Record<K, number>>;
  /** 1 for a label match, 0.8 for an alias, 0 when unmapped. */
  confidence: Record<K, number>;
}

function aliasIndex<K extends string>(fields: readonly FieldDef<K>[]) {
  const index = new Map<string, { key: K; exact: boolean }>();
  for (const field of fields) {
    field.aliases.forEach((alias, i) => {
      const n = normalizeHeader(alias);
      if (!index.has(n)) index.set(n, { key: field.key, exact: i === 0 });
    });
  }
  return index;
}

/**
 * The header row: the row (first 20 of each sheet) with the most alias matches of `fields`, at
 * least `minMatches` of them; ties go first. The employee import needs 3, a DTR file 2.
 */
export function detectHeader<K extends string>(
  sheets: { name: string; rows: string[][] }[],
  fields: readonly FieldDef<K>[],
  minMatches: number,
): HeaderDetection<K> | null {
  const index = aliasIndex(fields);
  const keys = fields.map((f) => f.key);
  let best: HeaderDetection<K> | null = null;
  let bestCount = 0;
  for (const sheet of sheets) {
    sheet.rows.slice(0, SCAN_ROWS).forEach((row, i) => {
      const mapping: Partial<Record<K, number>> = {};
      const confidence = Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
      row.forEach((cell, col) => {
        const hit = index.get(normalizeHeader(cell ?? ''));
        if (!hit) return;
        const score = hit.exact ? 1 : 0.8;
        if (score > confidence[hit.key]) {
          mapping[hit.key] = col;
          confidence[hit.key] = score;
        }
      });
      const count = Object.keys(mapping).length;
      if (count >= minMatches && count > bestCount) {
        best = { sheetName: sheet.name, headerRow: i + 1, mapping, confidence };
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
