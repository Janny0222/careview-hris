import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { STORAGE_KEY_PATTERN, type StorageDriver } from './storage.ts';

/** Local-disk storage under `rootDir`. Writes go to a temp file in the target folder, then rename. */
export function createLocalStorage(rootDir: string): StorageDriver {
  function pathFor(key: string): string {
    if (!STORAGE_KEY_PATTERN.test(key)) throw new Error('invalid storage key');
    return join(rootDir, ...key.split('/'));
  }

  return {
    async put(key, body) {
      const target = pathFor(key);
      await mkdir(dirname(target), { recursive: true });
      const tmp = `${target}.${randomUUID()}.tmp`;
      try {
        if (Buffer.isBuffer(body)) await writeFile(tmp, body);
        else await pipeline(body, createWriteStream(tmp));
        await rename(tmp, target);
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
    },
    async getStream(key) {
      const target = pathFor(key);
      await access(target); // fail now (ENOENT) rather than on first read
      return createReadStream(target);
    },
    async delete(key) {
      await rm(pathFor(key), { force: true });
    },
    async exists(key) {
      const target = pathFor(key);
      try {
        await access(target);
        return true;
      } catch {
        return false;
      }
    },
  };
}

