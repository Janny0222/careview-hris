import { resolve } from 'node:path';
import { env } from '../../config/env.ts';
import { createLocalStorage } from './local-storage.ts';
import type { StorageDriver } from './storage.ts';

export { createLocalStorage } from './local-storage.ts';
export { newStorageKey, type StorageDriver, type StoragePrefix } from './storage.ts';

/** The process-wide private file store (`FILE_STORAGE_DIR`). */
export const storage: StorageDriver = createLocalStorage(resolve(env.FILE_STORAGE_DIR));
