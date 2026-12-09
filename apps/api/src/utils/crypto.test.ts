import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFieldCrypto, decrypt, encrypt, blindIndex, last4 } from './crypto.ts';

const KEY_A = Buffer.alloc(32, 1).toString('base64');
const KEY_B = Buffer.alloc(32, 2).toString('base64');

describe('field encryption', () => {
  const crypto = createFieldCrypto(KEY_A);

  it('round-trips a plaintext value', () => {
    expect(crypto.decrypt(crypto.encrypt('34-1234567-8'))).toBe('34-1234567-8');
  });

  it('round-trips with the env-bound default exports', () => {
    expect(decrypt(encrypt('34-1234567-8'))).toBe('34-1234567-8');
  });

  it('produces different buffers for the same input (random IV)', () => {
    const first = crypto.encrypt('34-1234567-8');
    const second = crypto.encrypt('34-1234567-8');
    expect(first.equals(second)).toBe(false);
  });

  it('writes key version 1 as the first byte and lays out IV and tag', () => {
    const buf = crypto.encrypt('abc');
    expect(buf[0]).toBe(1);
    // 1 version + 12 IV + 3 ciphertext + 16 tag
    expect(buf.length).toBe(1 + 12 + 3 + 16);
  });

  it('throws when a ciphertext byte is tampered with', () => {
    const buf = crypto.encrypt('34-1234567-8');
    buf.writeUInt8(buf.readUInt8(13) ^ 0xff, 13); // first ciphertext byte
    expect(() => crypto.decrypt(buf)).toThrow();
  });

  it('throws when an auth tag byte is tampered with', () => {
    const buf = crypto.encrypt('34-1234567-8');
    buf.writeUInt8(buf.readUInt8(buf.length - 1) ^ 0x01, buf.length - 1);
    expect(() => crypto.decrypt(buf)).toThrow();
  });

  it('throws on an unknown key version byte', () => {
    const buf = crypto.encrypt('34-1234567-8');
    buf[0] = 2;
    expect(() => crypto.decrypt(buf)).toThrow();
  });

  it('throws on a buffer too short to hold version, IV and tag', () => {
    expect(() => crypto.decrypt(Buffer.alloc(1 + 12 + 15, 0))).toThrow();
  });

  it('throws when decrypting with a different key', () => {
    const other = createFieldCrypto(KEY_B);
    expect(() => other.decrypt(crypto.encrypt('34-1234567-8'))).toThrow();
  });
});

describe('blindIndex', () => {
  const crypto = createFieldCrypto(KEY_A);

  it('is deterministic for the same input and key', () => {
    expect(crypto.blindIndex('34-1234567-8')).toBe(crypto.blindIndex('34-1234567-8'));
  });

  it('is a 64-character lowercase hex string', () => {
    expect(crypto.blindIndex('34-1234567-8')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs from a plain SHA-256 of the value', () => {
    const plain = createHash('sha256').update('34-1234567-8').digest('hex');
    expect(crypto.blindIndex('34-1234567-8')).not.toBe(plain);
  });

  it('differs when the same value is hashed under a different key', () => {
    const other = createFieldCrypto(KEY_B);
    expect(other.blindIndex('34-1234567-8')).not.toBe(crypto.blindIndex('34-1234567-8'));
  });

  it('trims surrounding whitespace only', () => {
    expect(crypto.blindIndex('  34-1234567-8 ')).toBe(crypto.blindIndex('34-1234567-8'));
    expect(crypto.blindIndex('34 1234567 8')).not.toBe(crypto.blindIndex('34-1234567-8'));
  });

  it('is exported bound to env', () => {
    expect(blindIndex('34-1234567-8')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('last4', () => {
  it('returns the last four digits, ignoring separators', () => {
    expect(last4('34-1234567-8')).toBe('5678');
  });

  it('returns the digits as they are when there are fewer than four', () => {
    expect(last4('a-12')).toBe('12');
    expect(last4('')).toBe('');
  });
});
