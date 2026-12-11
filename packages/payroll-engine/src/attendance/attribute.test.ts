import { describe, expect, it } from 'vitest';
import { attributeLogs } from './attribute.ts';
import { GOLDEN_CASES, GOLDEN_POLICY, GOLDEN_SHIFTS } from './golden.ts';
import type { AttendanceLog, ShiftInstance } from './types.ts';

const log = (id: string, at: string): AttendanceLog => ({ id, at, type: null, source: 'IMPORT' });
const ids = (logs: AttendanceLog[] | undefined) => (logs ?? []).map((l) => l.id);
const golden = (id: string) => GOLDEN_CASES.find((c) => c.id === id)!;

describe('attributeLogs', () => {
  it('G7: overnight logs on D and D+1 both belong to D', () => {
    const c = golden('G7');
    const r = attributeLogs(c.logs, [c.shift], GOLDEN_POLICY);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['G7-l1', 'G7-l2']);
    expect(r.stray).toEqual([]);
  });

  it('G18: a log before the window start is stray, the rest attribute', () => {
    const c = golden('G18');
    const r = attributeLogs(c.logs, [c.shift], GOLDEN_POLICY);
    expect(ids(r.stray)).toEqual(c.expected.strayLogIds);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['G18-l2', 'G18-l3']);
  });

  it('window edges are inclusive (04:00 is in, 03:59:59 is out)', () => {
    const c = golden('G1');
    const r = attributeLogs(
      [
        log('a', '2026-12-01T03:59:59'),
        log('b', '2026-12-01T04:00:00'),
        log('c', '2026-12-01T21:00:00'),
      ],
      [c.shift],
      GOLDEN_POLICY,
    );
    expect(ids(r.stray)).toEqual(['a']);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['b', 'c']);
  });

  it('back-to-back overnight shifts: overlapping window goes to the nearer shift', () => {
    const d1: ShiftInstance = GOLDEN_SHIFTS.NIGHT;
    const d2: ShiftInstance = { ...GOLDEN_SHIFTS.NIGHT, workDate: '2026-12-02' };
    const logs = [
      log('in1', '2026-12-01T21:55:00'),
      log('out1', '2026-12-02T07:02:00'),
      log('in2', '2026-12-02T21:58:00'),
      log('out2', '2026-12-03T07:05:00'),
      // 14:30 is 7.5 h after shift 1 ends and 7.5 h before shift 2 starts: a tie goes to the earlier
      log('tie', '2026-12-02T14:30:00'),
    ];
    // D2 window [2026-12-02T18:00, 2026-12-03T11:00]; D1 window [..., 2026-12-02T11:00]: no overlap, so
    // 14:30 is stray here. Use a wider tolerance to force overlap.
    const wide = { ...GOLDEN_POLICY, attributionToleranceMinutes: 480 };
    const r = attributeLogs(logs, [d2, d1], wide);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['in1', 'out1', 'tie']);
    expect(ids(r.byDate.get('2026-12-02'))).toEqual(['in2', 'out2']);
    expect(r.stray).toEqual([]);

    const narrow = attributeLogs(logs, [d1, d2], GOLDEN_POLICY);
    expect(ids(narrow.stray)).toEqual(['tie']);
  });

  it('overlap: a log nearer the later shift start goes to the later shift', () => {
    const d1: ShiftInstance = GOLDEN_SHIFTS.NIGHT;
    const d2: ShiftInstance = { ...GOLDEN_SHIFTS.NIGHT, workDate: '2026-12-02' };
    const wide = { ...GOLDEN_POLICY, attributionToleranceMinutes: 480 };
    // 16:00 is 9 h after shift 1 end (07:00) and 6 h before shift 2 start (22:00)
    const r = attributeLogs([log('x', '2026-12-02T16:00:00')], [d1, d2], wide);
    expect(ids(r.byDate.get('2026-12-02'))).toEqual(['x']);
  });

  it('rest days accept logs across the calendar day', () => {
    const c = golden('G8');
    const r = attributeLogs(c.logs, [c.shift], GOLDEN_POLICY);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['G8-l1', 'G8-l2']);
    const out = attributeLogs([log('far', '2026-12-02T05:00:00')], [c.shift], GOLDEN_POLICY);
    expect(ids(out.stray)).toEqual(['far']);
  });

  it('orders logs by time and does not mutate the input', () => {
    const c = golden('G1');
    const logs = [log('b', '2026-12-01T17:00:00'), log('a', '2026-12-01T08:00:00')];
    const copy = structuredClone(logs);
    const r = attributeLogs(logs, [c.shift], GOLDEN_POLICY);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['a', 'b']);
    expect(logs).toEqual(copy);
  });
});

describe('attributeLogs: rest day after an overnight shift', () => {
  it('mid-shift logs stay with the night shift, not the following rest day', () => {
    const night: ShiftInstance = { ...GOLDEN_SHIFTS.NIGHT, workDate: '2026-11-30' };
    const logs = [
      log('l1', '2026-11-30T22:00:00'),
      log('l2', '2026-12-01T02:00:00'),
      log('l3', '2026-12-01T03:00:00'),
      log('l4', '2026-12-01T07:00:00'),
    ];
    const r = attributeLogs(logs, [night, GOLDEN_SHIFTS.REST], GOLDEN_POLICY);
    expect(ids(r.byDate.get('2026-11-30'))).toEqual(['l1', 'l2', 'l3', 'l4']);
    expect(r.byDate.has('2026-12-01')).toBe(false);
  });
});
