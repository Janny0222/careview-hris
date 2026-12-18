import { describe, expect, it } from 'vitest';
import { attributeLogs } from './attribute.ts';
import { GOLDEN_CASES, GOLDEN_POLICY, GOLDEN_SHIFTS } from './golden.ts';
import { processDay } from './process-day.ts';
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
    const wide = { ...GOLDEN_POLICY, attributionToleranceMinutes: 480, otTailMinutes: 480 };
    const r = attributeLogs(logs, [d2, d1], wide);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['in1', 'out1', 'tie']);
    expect(ids(r.byDate.get('2026-12-02'))).toEqual(['in2', 'out2']);
    expect(r.stray).toEqual([]);

    const narrow = attributeLogs(logs, [d1, d2], { ...GOLDEN_POLICY, otTailMinutes: 240 });
    expect(ids(narrow.stray)).toEqual(['tie']);
  });

  it('overlap: a log nearer the later shift start goes to the later shift', () => {
    const d1: ShiftInstance = GOLDEN_SHIFTS.NIGHT;
    const d2: ShiftInstance = { ...GOLDEN_SHIFTS.NIGHT, workDate: '2026-12-02' };
    const wide = { ...GOLDEN_POLICY, attributionToleranceMinutes: 480, otTailMinutes: 480 };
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

  describe('OT tail and rest-day precedence', () => {
    const dayShift = (workDate: string): ShiftInstance => ({
      ...GOLDEN_SHIFTS.FIXED,
      workDate,
    });
    const restShift = (workDate: string): ShiftInstance => ({ ...GOLDEN_SHIFTS.REST, workDate });

    it('G17: 23:00 OUT belongs to the day shift (inside end + 480)', () => {
      const c = golden('G17');
      const r = attributeLogs(c.logs, [c.shift], GOLDEN_POLICY);
      expect(r.stray).toEqual([]);
      expect(ids(r.byDate.get('2026-12-01'))).toEqual(['G17-l1', 'G17-l2']);
    });

    it('day shift then a rest day: a 23:00 log on D goes to D, not the rest day', () => {
      const r = attributeLogs(
        [log('late', '2026-12-01T23:00:00'), log('rest', '2026-12-02T09:00:00')],
        [dayShift('2026-12-01'), restShift('2026-12-02')],
        GOLDEN_POLICY,
      );
      expect(ids(r.byDate.get('2026-12-01'))).toEqual(['late']);
      expect(ids(r.byDate.get('2026-12-02'))).toEqual(['rest']);
    });

    it('past the OT tail the log is no longer the shift (01:01 D+1 is stray without a rest day)', () => {
      const r = attributeLogs(
        [log('x', '2026-12-02T01:01:00')],
        [dayShift('2026-12-01')],
        GOLDEN_POLICY,
      );
      expect(ids(r.stray)).toEqual(['x']);
    });

    it('night shift then a rest day: the morning OUT stays with the night shift', () => {
      const c = golden('G7');
      const r = attributeLogs(c.logs, [c.shift, restShift('2026-12-02')], GOLDEN_POLICY);
      expect(ids(r.byDate.get('2026-12-01'))).toEqual(['G7-l1', 'G7-l2']);
      expect(r.byDate.get('2026-12-02')).toBeUndefined();
    });

    it('night shift then a worked rest day: a typed IN after the shift end goes to the rest day', () => {
      const night = GOLDEN_SHIFTS.NIGHT;
      const typed = (id: string, at: string, type: 'IN' | 'OUT'): AttendanceLog => ({
        id,
        at,
        type,
        source: 'IMPORT',
      });
      const r = attributeLogs(
        [typed('in', '2026-12-02T09:00:00', 'IN'), typed('out', '2026-12-02T17:00:00', 'OUT')],
        [night, restShift('2026-12-02')],
        GOLDEN_POLICY,
      );
      expect(ids(r.byDate.get('2026-12-02'))).toEqual(['in', 'out']);
      expect(r.byDate.get('2026-12-01')).toBeUndefined();
    });

    it('two consecutive day shifts: OUT at 01:00 D+1 goes to D, IN at 07:30 D+1 goes to D+1', () => {
      const r = attributeLogs(
        [log('out', '2026-12-02T01:00:00'), log('in', '2026-12-02T07:30:00')],
        [dayShift('2026-12-01'), dayShift('2026-12-02')],
        GOLDEN_POLICY,
      );
      expect(ids(r.byDate.get('2026-12-01'))).toEqual(['out']);
      expect(ids(r.byDate.get('2026-12-02'))).toEqual(['in']);
    });
  });
});

describe('attributeLogs: contested untyped logs after a night shift (I3)', () => {
  const night = GOLDEN_SHIFTS.NIGHT; // 2026-12-01 22:00 - 2026-12-02 07:00
  const rest: ShiftInstance = { ...GOLDEN_SHIFTS.REST, workDate: '2026-12-02' };
  // Review probe: untyped 21:58, 07:01, 09:00, 15:00 with the next day a rest day.
  const probe = [
    log('in', '2026-12-01T21:58:00'),
    log('out', '2026-12-02T07:01:00'),
    log('r-in', '2026-12-02T09:00:00'),
    log('r-out', '2026-12-02T15:00:00'),
  ];

  it('an untyped log past end + tolerance that a rest day also claims is contested', () => {
    const r = attributeLogs(probe, [night, rest], GOLDEN_POLICY);
    expect(ids(r.byDate.get('2026-12-01'))).toEqual(['in', 'out', 'r-in', 'r-out']);
    // 07:01 and 09:00 are within end + 240 tolerance: the shift's own window, not the OT tail.
    expect(r.contested).toEqual(['r-out']);
  });

  it('without a rest-day claimant the OT tail is not contested (G17 next day ordinary)', () => {
    const c = golden('G17');
    const next: ShiftInstance = { ...GOLDEN_SHIFTS.FIXED, workDate: '2026-12-02' };
    expect(attributeLogs(c.logs, [c.shift, next], GOLDEN_POLICY).contested).toEqual([]);
    expect(attributeLogs(c.logs, [c.shift], GOLDEN_POLICY).contested).toEqual([]);
  });

  it('review probe end to end: the night shift day is PENDING_REVIEW with AMBIGUOUS_ATTRIBUTION', () => {
    const r = attributeLogs(probe, [night, rest], GOLDEN_POLICY);
    const day = processDay({
      workDate: '2026-12-01',
      shift: night,
      logs: r.byDate.get('2026-12-01') ?? [],
      strayLogs: [],
      contestedLogIds: r.contested,
      logIdsAfterResolution: [],
      voidedLogIds: [],
      holidays: [],
      declaredBreakMinutes: null,
      leave: null,
      approvedOt: null,
      resolution: null,
      policy: GOLDEN_POLICY,
    });
    expect(day.flags).toContain('AMBIGUOUS_ATTRIBUTION');
    expect(day.status).toBe('PENDING_REVIEW');
  });

  it('typed logs are never contested', () => {
    const typed = probe.map((l, i) => ({
      ...l,
      type: i % 2 === 0 ? ('IN' as const) : ('OUT' as const),
    }));
    expect(attributeLogs(typed, [night, rest], GOLDEN_POLICY).contested).toEqual([]);
  });
});
