import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalStorage } from './local-storage.ts';
import { newStorageKey, type StorageDriver } from './storage.ts';

let dir: string;
let storage: StorageDriver;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'careview-storage-'));
  storage = createLocalStorage(dir);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

async function read(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of stream as AsyncIterable<Buffer>) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

describe('local storage', () => {
  it('round-trips a buffer and a stream', async () => {
    const a = newStorageKey('documents', new Date());
    await storage.put(a, Buffer.from('hello'));
    expect(await read(await storage.getStream(a))).toBe('hello');
    const b = newStorageKey('imports', new Date());
    await storage.put(b, Readable.from([Buffer.from('str'), Buffer.from('eam')]));
    expect(await read(await storage.getStream(b))).toBe('stream');
  });

  it('exists is false after delete, and deleting twice is fine', async () => {
    const key = newStorageKey('documents', new Date());
    await storage.put(key, Buffer.from('x'));
    expect(await storage.exists(key)).toBe(true);
    await storage.delete(key);
    expect(await storage.exists(key)).toBe(false);
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });

  it('rejects keys that are not generated ones', async () => {
    const bad = ['../etc/passwd', 'documents/2026/12/../../x', `/abs/2026/12/${'a'.repeat(36)}`];
    for (const key of bad) {
      await expect(storage.put(key, Buffer.from('x'))).rejects.toThrow('invalid storage key');
      await expect(storage.getStream(key)).rejects.toThrow('invalid storage key');
      await expect(storage.delete(key)).rejects.toThrow('invalid storage key');
      await expect(storage.exists(key)).rejects.toThrow('invalid storage key');
    }
  });

  it('newStorageKey is prefix/yyyy/mm/uuid', () => {
    expect(newStorageKey('documents', new Date('2026-12-09'))).toMatch(
      /^documents\/2026\/12\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('leaves no temp file behind when a stream fails mid-write', async () => {
    const key = newStorageKey('import-reports', new Date());
    const broken = new Readable({
      read() {
        this.destroy(new Error('boom'));
      },
    });
    await expect(storage.put(key, broken)).rejects.toThrow('boom');
    expect(await storage.exists(key)).toBe(false);
    const folder = join(dir, ...key.split('/').slice(0, -1));
    expect(await readdir(folder)).toEqual([]);
  });
});
