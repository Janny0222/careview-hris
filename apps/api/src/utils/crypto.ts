import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { env } from '../config/env.ts';

const KEY_VERSION = 1;
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const BLIND_INDEX_INFO = 'careview-blind-index';

/**
 * Field-level crypto bound to one base64-encoded 32-byte key.
 *
 * Ciphertext layout: [1-byte key version][12-byte IV][ciphertext][16-byte GCM tag].
 * The blind-index key is derived from the same secret with HKDF, so it is separate from
 * the encryption key but still rotates with it.
 */
export function createFieldCrypto(base64Key: string) {
  const key = Buffer.from(base64Key, 'base64');
  if (key.length !== 32) {
    throw new Error('field encryption key must be base64 of exactly 32 bytes');
  }
  const blindKey = Buffer.from(
    hkdfSync('sha256', key, Buffer.alloc(0), BLIND_INDEX_INFO, 32),
  );

  function encrypt(plaintext: string): Buffer {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([
      Buffer.from([KEY_VERSION]),
      iv,
      ciphertext,
      cipher.getAuthTag(),
    ]);
  }

  function decrypt(buf: Buffer): string {
    if (buf.length < 1 + IV_LENGTH + TAG_LENGTH) {
      throw new Error('ciphertext is too short');
    }
    const version = buf[0];
    if (version !== KEY_VERSION) {
      throw new Error(`unsupported key version: ${String(version)}`);
    }
    const iv = buf.subarray(1, 1 + IV_LENGTH);
    const ciphertext = buf.subarray(1 + IV_LENGTH, buf.length - TAG_LENGTH);
    const tag = buf.subarray(buf.length - TAG_LENGTH);
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
    decipher.setAuthTag(tag);
    // final() throws on GCM authentication failure.
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  /** Deterministic keyed index for equality lookups on encrypted fields. Callers normalise further. */
  function blindIndex(value: string): string {
    return createHmac('sha256', blindKey).update(value.trim()).digest('hex');
  }

  /** Last four digits of the value, ignoring non-digit characters. */
  function last4(value: string): string {
    return value.replace(/\D/g, '').slice(-4);
  }

  return { encrypt, decrypt, blindIndex, last4 };
}

const bound = createFieldCrypto(env.DATA_ENCRYPTION_KEY);

export const encrypt = bound.encrypt;
export const decrypt = bound.decrypt;
export const blindIndex = bound.blindIndex;
export const last4 = bound.last4;
