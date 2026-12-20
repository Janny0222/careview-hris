import { describe, expect, it } from 'vitest';
import { cleanLogs } from './clean.ts';
import { GOLDEN_CASES, GOLDEN_POLICY } from './golden.ts';
import type { AttendanceLog } from './types.ts';

const log = (id: string, at: string, type: 'IN' | 'OUT' | null): AttendanceLog => ({
  id,
  at: `2026-12-01T${at}`,
  type,
  source: 'IMPORT',
});

describe('cleanLogs', () => {
  it('G2: keeps the first of each burst and ignores the later scans', () => {
    const c = GOLDEN_CASES.find((x) => x.id === 'G2')!;
    const r = cleanLogs(c.logs, [], GOLDEN_POLICY);
    expect(r.kept.map((l) => l.id)).toEqual(['G2-l1', 'G2-l3']);
    expect(r.ignored).toEqual(
      c.expected.duplicateLogIds.map((logId) => ({ logId, reason: 'DUPLICATE_SCAN' })),
    );
  });

  it('boundary: exactly the window is a duplicate, one second more is not', () => {
    const r = cleanLogs(
      [log('a', '08:00:00', 'IN'), log('b', '08:01:00', 'IN'), log('c', '08:02:01', 'IN')],
      [],
      GOLDEN_POLICY,
    );
    expect(r.kept.map((l) => l.id)).toEqual(['a', 'c']);
    expect(r.ignored.map((i) => i.logId)).toEqual(['b']);
  });

  it('a different type within the window is not a duplicate', () => {
    const r = cleanLogs(
      [log('a', '12:00:00', 'OUT'), log('b', '12:00:20', 'IN')],
      [],
      GOLDEN_POLICY,
    );
    expect(r.kept).toHaveLength(2);
  });

  it('untyped scans dedupe against each other, not against typed ones', () => {
    const untyped = cleanLogs(
      [log('a', '07:59:00', null), log('b', '07:59:30', null)],
      [],
      GOLDEN_POLICY,
    );
    expect(untyped.kept.map((l) => l.id)).toEqual(['a']);
    const mixed = cleanLogs(
      [log('a', '07:59:00', null), log('b', '07:59:30', 'IN')],
      [],
      GOLDEN_POLICY,
    );
    expect(mixed.kept).toHaveLength(2);
  });

  it('voided logs are dropped as VOIDED and do not anchor a burst', () => {
    const r = cleanLogs(
      [log('a', '08:00:00', 'IN'), log('b', '08:00:30', 'IN')],
      ['a'],
      GOLDEN_POLICY,
    );
    expect(r.kept.map((l) => l.id)).toEqual(['b']);
    expect(r.ignored).toEqual([{ logId: 'a', reason: 'VOIDED' }]);
  });

  it('orders unsorted input and does not mutate it', () => {
    const logs = [log('b', '17:00:00', 'OUT'), log('a', '08:00:00', 'IN')];
    const copy = structuredClone(logs);
    expect(cleanLogs(logs, [], GOLDEN_POLICY).kept.map((l) => l.id)).toEqual(['a', 'b']);
    expect(logs).toEqual(copy);
  });
});
