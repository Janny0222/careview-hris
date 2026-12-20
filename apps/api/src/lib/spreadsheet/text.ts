/** Stands in for a formula cell that has no cached result (never computed, never evaluated). */
export const FORMULA_NO_VALUE = Symbol.for('careview.import.formulaNoValue');

/** A spreadsheet cell after reading: no formulas, no rich text, no hyperlink objects. */
export type CellValue = string | number | boolean | Date | null | typeof FORMULA_NO_VALUE;

/** NFC, trimmed, runs of whitespace collapsed to one space. */
export function normalizeText(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

interface CellLike {
  value?: unknown;
}

/**
 * The plain value of an ExcelJS cell. A formula yields its cached result (the formula is never
 * evaluated); with no result, or an error result, it yields `FORMULA_NO_VALUE`. Rich text is
 * joined and a hyperlink yields its text.
 */
export function cellValue(cell: CellLike): CellValue {
  return plainValue(cell.value);
}

function plainValue(v: unknown): CellValue {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if ('formula' in o || 'sharedFormula' in o) {
    const result = o.result;
    if (result === undefined || result === null) return FORMULA_NO_VALUE;
    if (typeof result === 'object' && !(result instanceof Date)) return FORMULA_NO_VALUE; // error
    return plainValue(result);
  }
  if (Array.isArray(o.richText)) {
    return (o.richText as { text?: string }[]).map((r) => r.text ?? '').join('');
  }
  if ('error' in o) return FORMULA_NO_VALUE;
  if ('text' in o) return plainValue(o.text);
  return null;
}

/** A cell as display text, for headers and text fields. Empty cells give ''. */
export function cellToString(v: CellValue): string {
  if (v === null || v === FORMULA_NO_VALUE) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return normalizeText(String(v));
}
