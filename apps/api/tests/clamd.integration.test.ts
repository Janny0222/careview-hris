import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env.ts';
import { clamdPing, createClamdScanner } from '../src/integrations/scanner/index.ts';

const host = env.CLAMAV_HOST ?? 'localhost';
const port = env.CLAMAV_PORT;
const reachable = await clamdPing(host, port);
if (!reachable) {
  console.warn(`clamd not reachable at ${host}:${port}; EICAR integration test skipped`);
}

/** The standard antivirus test string, assembled at runtime so no scanner flags this source file. */
function eicar(): Buffer {
  const parts = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-', 'TEST-FILE!$H+H*'];
  return Buffer.from(parts.join(''));
}

describe('clamd scanner (integration)', () => {
  const scanner = createClamdScanner({ host, port });

  it.skipIf(!reachable)('flags the EICAR test string as INFECTED', async () => {
    const verdict = await scanner.scan(Readable.from([eicar()]));
    expect(verdict.status).toBe('INFECTED');
    if (verdict.status === 'INFECTED') expect(verdict.signature).toContain('Eicar');
  });

  it.skipIf(!reachable)('passes plain text as CLEAN', async () => {
    const verdict = await scanner.scan(Readable.from([Buffer.from('just some synthetic text')]));
    expect(verdict).toEqual({ status: 'CLEAN' });
  });

  it('throws when clamd is unreachable (never clean by default)', async () => {
    const dead = createClamdScanner({ host: '127.0.0.1', port: 1, timeoutMs: 500 });
    await expect(dead.scan(Readable.from([Buffer.from('x')]))).rejects.toThrow();
    expect(await clamdPing('127.0.0.1', 1, 500)).toBe(false);
  });
});
