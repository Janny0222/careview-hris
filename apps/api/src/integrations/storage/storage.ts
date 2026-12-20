import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';

/** Where file bytes live. Keys come from `newStorageKey`; drivers reject anything else. */
export interface StorageDriver {
  put(key: string, body: Buffer | Readable): Promise<void>;
  getStream(key: string): Promise<Readable>;
  /** Idempotent: deleting a missing key is not an error. */
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export type StoragePrefix = 'documents' | 'imports' | 'import-reports' | 'attendance-proofs';

export const STORAGE_KEY_PATTERN = /^[a-z-]+\/\d{4}\/\d{2}\/[0-9a-f-]{36}$/;

/** `<prefix>/<yyyy>/<mm>/<uuid>`, by UTC month. */
export function newStorageKey(prefix: StoragePrefix, now: Date): string {
  const yyyy = String(now.getUTCFullYear()).padStart(4, '0');
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${prefix}/${yyyy}/${mm}/${randomUUID()}`;
}
