import { describe, expect, it } from 'vitest';
import { attributeLogs } from './attribute.ts';
import { cleanLogs } from './clean.ts';
import { GOLDEN_CASES, GOLDEN_POLICY } from './golden.ts';
import { pairLogs } from './pair.ts';
import type { AttendanceLog } from './types.ts';

const D = '2026-12-01T';
const log = (id: string, time: string, type: 'IN' | 'OUT' | null): AttendanceLog => ({
  id,
  at: `${D}${time}`,
  type,
  source: 'IMPORT',
});

/** The engine path up to pairing, for a golden case. */
function pairGolden(id: string) {
  const c = GOLDEN_CASES.find((x) => x.id === id)!;
  const { byDate } = attributeLogs(c.logs, [c.shift], GOLDEN_POLICY);
  const { kept } = cleanLogs(byDate.get(c.shift.workDate) ?? [], [], GOLDEN_POLICY);
  return pairLogs(kept);
}

describe('pairLogs', () => {
  it('G2: duplicates cleaned, one pair', () => {
    expect(pairGolden('G2')).toEqual({
      pairs: [{ in: `${D}07:58:00`, out: `${D}17:00:00`, inferred: false }],
      problem: null,
      inferred: false,
    });
  });

  it('G4: missing OUT is INCOMPLETE', () => {
    expect(pairGolden('G4')).toEqual({ pairs: [], problem: 'INCOMPLETE', inferred: false });
  });

  it('G5: several typed pairs', () => {
    const r = pairGolden('G5');
    expect(r.problem).toBeNull();
    expect(r.pairs.map((p) => [p.in.slice(11, 16), p.out.slice(11, 16)])).toEqual([
      ['08:00', '12:00'],
      ['12:45', '15:00'],
      ['15:15', '17:00'],
    ]);
  });

  it('G7: overnight pair spans midnight', () => {
    expect(pairGolden('G7').pairs).toEqual([
      { in: '2026-12-01T21:55:00', out: '2026-12-02T07:02:00', inferred: false },
    ]);
  });

  it('G12: untyped logs alternate IN/OUT and are inferred', () => {
    expect(pairGolden('G12')).toEqual({
      pairs: [{ in: `${D}07:59:00`, out: `${D}17:02:00`, inferred: true }],
      problem: null,
      inferred: true,
    });
  });

  it('G13: untyped odd count is INCOMPLETE and not inferred', () => {
    expect(pairGolden('G13')).toEqual({ pairs: [], problem: 'INCOMPLETE', inferred: false });
  });

  it('G15: OUT before IN is SEQUENCE_ERROR', () => {
    expect(pairGolden('G15')).toEqual({ pairs: [], problem: 'SEQUENCE_ERROR', inferred: false });
  });

  it('G18: the stray log is left out, the remaining pair is complete', () => {
    const r = pairGolden('G18');
    expect(r.problem).toBeNull();
    expect(r.pairs).toEqual([{ in: `${D}08:00:00`, out: `${D}17:00:00`, inferred: false }]);
  });

  it('two INs in a row is SEQUENCE_ERROR, two OUTs likewise', () => {
    expect(pairLogs([log('a', '08:00:00', 'IN'), log('b', '09:00:00', 'IN')]).problem).toBe(
      'SEQUENCE_ERROR',
    );
    expect(
      pairLogs([
        log('a', '08:00:00', 'IN'),
        log('b', '12:00:00', 'OUT'),
        log('c', '13:00:00', 'OUT'),
      ]).problem,
    ).toBe('SEQUENCE_ERROR');
  });

  it('sequence error wins over a trailing missing OUT', () => {
    expect(pairLogs([log('a', '07:00:00', 'OUT'), log('b', '08:00:00', 'IN')]).problem).toBe(
      'SEQUENCE_ERROR',
    );
  });

  it('IN OUT IN is INCOMPLETE', () => {
    expect(
      pairLogs([
        log('a', '08:00:00', 'IN'),
        log('b', '12:00:00', 'OUT'),
        log('c', '13:00:00', 'IN'),
      ]).problem,
    ).toBe('INCOMPLETE');
  });

  it('mixed typed and untyped logs are not paired', () => {
    expect(pairLogs([log('a', '08:00:00', 'IN'), log('b', '17:00:00', null)])).toEqual({
      pairs: [],
      problem: 'INCOMPLETE',
      inferred: false,
    });
  });

  it('no logs is no pairs and no problem', () => {
    expect(pairLogs([])).toEqual({ pairs: [], problem: null, inferred: false });
  });
});
