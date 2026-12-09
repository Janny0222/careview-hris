const SENSITIVE_KEY = /password|token|secret|sss|tin|philhealth|pagibig|account_?no/i;

/** Returns a copy with values of sensitive keys replaced by '[REDACTED]', recursively. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v);
    }
    return out;
  }
  return value;
}
