/** Neutralise spreadsheet formula injection: a leading =, +, -, @, tab or CR gets a ' prefix. */
export function escapeCell(v: unknown): unknown {
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) return `'${v}`;
  return v;
}
