import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { migrations } from '../src/db/migrations/index.ts';

const dir = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));

describe('migration list', () => {
  it('lists every migration file in the folder, in filename order', () => {
    const files = readdirSync(dir)
      .filter((f) => /^\d{4}-.+\.ts$/.test(f))
      .sort();
    expect(migrations.map((m) => m.name)).toEqual(files);
  });

  it('every entry has up and down functions', () => {
    for (const m of migrations) {
      expect(typeof m.up, m.name).toBe('function');
      expect(typeof m.down, m.name).toBe('function');
    }
  });
});
