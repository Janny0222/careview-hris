const REDACTED = '[REDACTED]';

/**
 * Keys (normalized: lower-cased, `_` and `-` removed) whose value is always masked. Matching is
 * exact, so company employer registration numbers (`sssEmployerNo`) and `*Last4` display keys
 * stay visible, which a substring match could not allow (`tin` also sits inside `setting`).
 */
const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'password',
  'passwordhash',
  'token',
  'refreshtoken',
  'accesstoken',
  'secret',
  'mfasecret',
  'recoverycodes',
  'totp',
  'sss',
  'sssno',
  'sssnumber',
  'philhealth',
  'philhealthno',
  'philhealthnumber',
  'pagibig',
  'pagibigno',
  'pagibignumber',
  'tin',
  'tinno',
  'tinnumber',
  'accountno',
  'bankaccountno',
  'accountnumber',
  'bankaccountnumber',
  'activationtoken',
]);

/** A key ending in one of these is masked (`mfaSecretEnc`, `passwordHash`, `apiToken`). */
const SENSITIVE_SUFFIXES = ['enc', 'hash', 'secret', 'password', 'token'] as const;

/** Hash-like keys that are safe to keep despite a sensitive suffix. */
const SAFE_KEYS: ReadonlySet<string> = new Set(['filesha256', 'sha256']);

function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[_-]/g, '');
  if (SAFE_KEYS.has(k)) return false;
  return SENSITIVE_KEYS.has(k) || SENSITIVE_SUFFIXES.some((s) => k.endsWith(s));
}

/** Returns a copy with values of sensitive keys replaced by '[REDACTED]', recursively. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSensitiveKey(k) ? REDACTED : redact(v);
    }
    return out;
  }
  return value;
}
