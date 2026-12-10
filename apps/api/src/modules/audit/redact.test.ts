import { describe, expect, it } from 'vitest';
import { redact } from './redact.ts';

describe('redact', () => {
  it('keeps keys that merely contain a sensitive substring', () => {
    const input = {
      setting: 'a',
      routing: 'b',
      meeting: 'c',
      destination: 'd',
      tinLast4: '5678',
      sssEmployerNo: '03-1',
    };
    expect(redact(input)).toEqual(input);
  });

  it('masks every sensitive key regardless of case and separators', () => {
    const out = redact({
      sss: 'x',
      sss_no: 'x',
      philhealthNo: 'x',
      pagibig_no: 'x',
      tin: 'x',
      bankAccountNo: 'x',
      account_no: 'x',
      mfa_secret_enc: 'x',
      password: 'x',
      refreshToken: 'x',
    }) as Record<string, unknown>;
    expect(Object.values(out).every((v) => v === '[REDACTED]')).toBe(true);
    expect(Object.keys(out)).toHaveLength(10);
  });

  it('keeps file hashes that are safe to show', () => {
    expect(redact({ fileSha256: 'abc', sha256: 'def', passwordHash: 'h' })).toEqual({
      fileSha256: 'abc',
      sha256: 'def',
      passwordHash: '[REDACTED]',
    });
  });

  it('redacts inside nested arrays and objects', () => {
    expect(redact({ rows: [[{ tin: '1', ok: 2 }], { nested: { apiToken: 't' } }] })).toEqual({
      rows: [[{ tin: '[REDACTED]', ok: 2 }], { nested: { apiToken: '[REDACTED]' } }],
    });
  });
});
