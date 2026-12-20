import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { plusYears, toBuffer } from './transfer.ts';

describe('plusYears', () => {
  it('adds calendar years; Feb 29 lands on Feb 28 in a year without one', () => {
    expect(plusYears('2026-12-17', 2)).toBe('2028-12-17');
    expect(plusYears('2028-02-29', 2)).toBe('2030-02-28');
    expect(plusYears('2028-02-29', 4)).toBe('2032-02-29');
  });
});

describe('toBuffer', () => {
  it('joins every chunk of a stream', async () => {
    const buf = await toBuffer(Readable.from([Buffer.from('ab'), Buffer.from('c')]));
    expect(buf.toString()).toBe('abc');
  });
});
