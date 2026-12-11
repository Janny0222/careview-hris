import { describe, expect, it } from 'vitest';
import { GOLDEN_DATE, GOLDEN_POLICY, GOLDEN_SHIFTS } from './golden.ts';
import { dayType } from './metrics.ts';
import { processDay, type ProcessDayInput } from './process-day.ts';
import type { AttendanceLog, ShiftInstance } from './types.ts';

const log = (id: string, time: string, type: 'IN' | 'OUT' | null = null, date = GOLDEN_DATE) =>
  ({ id, at: `${date}T${time}:00`, type, source: 'IMPORT' }) as AttendanceLog;

const base = (over: Partial<ProcessDayInput> = {}): ProcessDayInput => ({
  workDate: GOLDEN_DATE,
  shift: GOLDEN_SHIFTS.FIXED,
  logs: [],
  strayLogs: [],
  voidedLogIds: [],
  holidays: [],
  declaredBreakMinutes: null,
  leave: null,
  approvedOt: null,
  resolution: null,
  policy: GOLDEN_POLICY,
  ...over,
});

const dayLogs = [log('a', '08:20', 'IN'), log('b', '17:00', 'OUT')];

describe('processDay', () => {
  it('is deterministic and does not mutate its input', () => {
    const input = base({ logs: dayLogs, holidays: [{ id: 'h', type: 'REGULAR' }] });
    const snapshot = structuredClone(input);
    const a = processDay(input);
    const b = processDay(input);
    expect(a).toEqual(b);
    expect(input).toEqual(snapshot);
  });

  it('FROM_START counts the whole lateness once grace is exceeded', () => {
    const policy = { ...GOLDEN_POLICY, graceMinutes: 10, lateMode: 'FROM_START' as const };
    expect(processDay(base({ logs: dayLogs, policy })).lateMin).toBe(20);
    const within = [log('a', '08:10', 'IN'), log('b', '17:00', 'OUT')];
    expect(processDay(base({ logs: within, policy })).lateMin).toBe(0);
  });

  it('BEYOND_GRACE counts only the minutes past the grace', () => {
    const policy = { ...GOLDEN_POLICY, graceMinutes: 10, lateMode: 'BEYOND_GRACE' as const };
    expect(processDay(base({ logs: dayLogs, policy })).lateMin).toBe(10);
  });

  it('rounds late and undertime per policy', () => {
    const policy = {
      ...GOLDEN_POLICY,
      lateRounding: { mode: 'BLOCK', minutes: 15, direction: 'UP' } as const,
      undertimeRounding: { mode: 'BLOCK', minutes: 15, direction: 'DOWN' } as const,
    };
    const logs = [log('a', '08:20', 'IN'), log('b', '16:40', 'OUT')];
    const r = processDay(base({ logs, policy }));
    expect(r.lateMin).toBe(30);
    expect(r.undertimeMin).toBe(15);
    expect(r.regularMin).toBe(435);
  });

  it('does not count OT under the minimum block or when not OT-eligible', () => {
    const short = processDay(base({ logs: [log('a', '08:00', 'IN'), log('b', '17:29', 'OUT')] }));
    expect(short.otCandidateMin).toBe(0);
    const longLogs = [log('a', '08:00', 'IN'), log('b', '18:00', 'OUT')];
    const noOt: ShiftInstance = { ...GOLDEN_SHIFTS.FIXED, otEligible: false };
    const r = processDay(base({ shift: noOt, logs: longLogs }));
    expect(r.otCandidateMin).toBe(0);
    expect(r.flags).not.toContain('OT_UNAPPROVED');
  });

  it('approved OT clears OT_UNAPPROVED', () => {
    const logs = [log('a', '08:00', 'IN'), log('b', '19:00', 'OUT')];
    const r = processDay(base({ logs, approvedOt: { otRequestId: 'o', minutes: 120 } }));
    expect(r.otCandidateMin).toBe(120);
    expect(r.otApprovedMin).toBe(120);
    expect(r.flags).not.toContain('OT_UNAPPROVED');
  });

  it('rest day: overtime beyond the normal day, no break deduction', () => {
    const logs = [log('a', '06:00', 'IN'), log('b', '16:00', 'OUT')];
    const r = processDay(base({ shift: GOLDEN_SHIFTS.REST, logs }));
    expect(r.workedMin).toBe(600);
    expect(r.regularMin).toBe(480);
    expect(r.otCandidateMin).toBe(120);
    expect(r.lateMin).toBe(0);
    expect(r.undertimeMin).toBe(0);
    expect(r.restDay).toBe(true);
  });

  it('unscheduled day (no shift) with logs is worked without late or undertime', () => {
    const r = processDay(base({ shift: null, logs: dayLogs }));
    expect(r.workedMin).toBe(520);
    expect(r.regularMin).toBe(480);
    expect(r.lateMin).toBe(0);
    expect(r.restDay).toBe(false);
    expect(r.flags).toEqual(['PRESENT', 'NO_SCHEDULE', 'OT_UNAPPROVED']);
    expect(r.status).toBe('PENDING_REVIEW');
  });

  it('no shift and no logs is OK with no flags', () => {
    const r = processDay(base({ shift: null }));
    expect(r.flags).toEqual([]);
    expect(r.status).toBe('OK');
  });

  it('SPECIAL_WORKING holiday with no logs still needs review (NO_LOGS + HOLIDAY)', () => {
    const r = processDay(base({ holidays: [{ id: 'sw', type: 'SPECIAL_WORKING' }] }));
    expect([...r.flags].sort()).toEqual(['HOLIDAY', 'NO_LOGS']);
    expect(r.status).toBe('PENDING_REVIEW');
  });

  it('special non-working holiday with no logs is OK', () => {
    const r = processDay(base({ holidays: [{ id: 'sn', type: 'SPECIAL_NON_WORKING' }] }));
    expect(r.flags).toEqual(['HOLIDAY']);
    expect(r.status).toBe('OK');
  });

  it('a stray log forces review even when the day is otherwise complete', () => {
    const r = processDay(base({ logs: dayLogs, strayLogs: [log('s', '02:00', 'IN')] }));
    expect(r.flags).toContain('STRAY_LOG');
    expect(r.status).toBe('PENDING_REVIEW');
    expect(r.workedMin).toBe(460);
  });

  it('voided logs are ignored with reason VOIDED', () => {
    const logs = [...dayLogs, log('x', '12:00', 'OUT')];
    const r = processDay(base({ logs, voidedLogIds: ['x'] }));
    expect(r.ignoredLogs).toEqual([{ logId: 'x', reason: 'VOIDED' }]);
    expect(r.flags).toEqual(['PRESENT', 'LATE']);
  });

  it('a resolution keeps the computed flags and sets status OK', () => {
    const r = processDay(
      base({
        logs: [log('a', '08:00', 'IN')],
        resolution: { kind: 'EXCUSED', reason: 'x'.repeat(10) },
      }),
    );
    expect([...r.flags].sort()).toEqual(['EXCUSED', 'INCOMPLETE']);
    expect(r.status).toBe('OK');
  });

  it('ACCEPT_UNAPPROVED_OT adds OT_ACCEPTED and keeps OT_UNAPPROVED', () => {
    const logs = [log('a', '08:00', 'IN'), log('b', '19:00', 'OUT')];
    const r = processDay(
      base({ logs, resolution: { kind: 'ACCEPT_UNAPPROVED_OT', reason: 'x'.repeat(10) } }),
    );
    expect(r.flags).toEqual(expect.arrayContaining(['PRESENT', 'OT_UNAPPROVED', 'OT_ACCEPTED']));
  });

  it('records first IN, last OUT, used log ids and pairs', () => {
    const r = processDay(base({ logs: dayLogs }));
    expect(r.firstIn).toBe(`${GOLDEN_DATE}T08:20:00`);
    expect(r.lastOut).toBe(`${GOLDEN_DATE}T17:00:00`);
    expect(r.usedLogIds).toEqual(['a', 'b']);
    expect(r.pairs).toHaveLength(1);
  });

  it('INFERRED_TYPES is not set when pairing fails', () => {
    const r = processDay(base({ logs: [log('a', '08:00'), log('b', '12:00'), log('c', '17:00')] }));
    expect(r.flags).toEqual(['INCOMPLETE']);
  });
});

describe('processDay break, flex and ND corrections', () => {
  const pick = (r: ReturnType<typeof processDay>) => ({
    worked: r.workedMin,
    late: r.lateMin,
    under: r.undertimeMin,
    regular: r.regularMin,
    nd: r.ndMin,
    ndOt: r.ndOtMin,
  });
  const next = '2026-12-02';

  it('night shift with a partly logged break: ND excludes the logged gap and the rest of the break', () => {
    const logs = [
      log('a', '22:00', 'IN'),
      log('b', '02:00', 'OUT', next),
      log('c', '02:30', 'IN', next),
      log('d', '07:00', 'OUT', next),
    ];
    const r = processDay(base({ shift: GOLDEN_SHIFTS.NIGHT, logs }));
    expect(pick(r)).toMatchObject({ worked: 480, nd: 420, ndOt: 0 });
  });

  it('flexible early leave is not counted twice (worked 180, undertime 300)', () => {
    const logs = [log('a', '10:00', 'IN'), log('b', '14:00', 'OUT')];
    const r = processDay(base({ shift: GOLDEN_SHIFTS.FLEX, logs }));
    expect(pick(r)).toMatchObject({ worked: 180, under: 300, regular: 180 });
  });

  it('half day morning: the unworked lunch is not undertime', () => {
    const r = processDay(base({ logs: [log('a', '08:00', 'IN'), log('b', '12:00', 'OUT')] }));
    expect(pick(r)).toMatchObject({ worked: 240, under: 240, regular: 240, late: 0 });
  });

  it('half day afternoon: the unworked lunch is not late', () => {
    const r = processDay(base({ logs: [log('a', '13:00', 'IN'), log('b', '17:00', 'OUT')] }));
    expect(pick(r)).toMatchObject({ worked: 240, late: 240, under: 0, regular: 240 });
  });

  it('declared break replaces logged gaps: 08-12 + 13:30-17 with declared 60 gives worked 480', () => {
    const logs = [
      log('a', '08:00', 'IN'),
      log('b', '12:00', 'OUT'),
      log('c', '13:30', 'IN'),
      log('d', '17:00', 'OUT'),
    ];
    const r = processDay(base({ logs, declaredBreakMinutes: 60 }));
    expect(r.workedMin).toBe(480);
    expect(r.regularMin).toBe(480);
  });

  it('night shift with a declared 90 minute break: ND is 390', () => {
    const logs = [log('a', '22:00', 'IN'), log('b', '07:00', 'OUT', next)];
    const r = processDay(base({ shift: GOLDEN_SHIFTS.NIGHT, logs, declaredBreakMinutes: 90 }));
    expect(pick(r)).toMatchObject({ worked: 450, nd: 390 });
  });

  describe('paid break with a declared break', () => {
    const paid = {
      ...GOLDEN_SHIFTS.FIXED,
      day: { ...GOLDEN_SHIFTS.FIXED.day, breakPaid: true },
    };
    const full = [log('a', '08:00', 'IN'), log('b', '17:00', 'OUT')];

    it('declared shorter than scheduled deducts nothing', () => {
      const r = processDay(base({ shift: paid, logs: full, declaredBreakMinutes: 30 }));
      expect(r.workedMin).toBe(540);
      expect(processDay(base({ shift: paid, logs: full, declaredBreakMinutes: 0 })).workedMin).toBe(
        540,
      );
    });

    it('declared longer than scheduled deducts only the excess', () => {
      const r = processDay(base({ shift: paid, logs: full, declaredBreakMinutes: 90 }));
      expect(r.workedMin).toBe(510);
      expect(r.undertimeMin).toBe(30);
    });

    it('night shift: ND loses only the unpaid excess', () => {
      const night = {
        ...GOLDEN_SHIFTS.NIGHT,
        day: { ...GOLDEN_SHIFTS.NIGHT.day, breakPaid: true },
      };
      const logs = [log('a', '22:00', 'IN'), log('b', '07:00', 'OUT', next)];
      const r = processDay(base({ shift: night, logs, declaredBreakMinutes: 90 }));
      expect(pick(r)).toMatchObject({ worked: 510, nd: 450 });
    });
  });

  it('BLOCK rounding with a block of 0 behaves as EXACT', () => {
    const policy = {
      ...GOLDEN_POLICY,
      lateRounding: { mode: 'BLOCK', minutes: 0, direction: 'UP' } as never,
    };
    const r = processDay(
      base({ logs: [log('a', '08:20', 'IN'), log('b', '17:00', 'OUT')], policy }),
    );
    expect(r.lateMin).toBe(20);
  });
});

describe('dayType', () => {
  it('maps rest day and holiday combinations to pay rule keys', () => {
    expect(dayType(false, [])).toBe('ORDINARY');
    expect(dayType(true, [])).toBe('REST_DAY');
    expect(dayType(false, [{ id: '1', type: 'REGULAR' }])).toBe('REGULAR');
    expect(dayType(true, [{ id: '1', type: 'REGULAR' }])).toBe('REGULAR_REST_DAY');
    expect(
      dayType(false, [
        { id: '1', type: 'REGULAR' },
        { id: '2', type: 'REGULAR' },
      ]),
    ).toBe('DOUBLE_REGULAR');
    expect(
      dayType(true, [
        { id: '1', type: 'REGULAR' },
        { id: '2', type: 'REGULAR' },
      ]),
    ).toBe('DOUBLE_REGULAR_REST_DAY');
    expect(dayType(false, [{ id: '1', type: 'SPECIAL_NON_WORKING' }])).toBe('SPECIAL_NON_WORKING');
    expect(dayType(true, [{ id: '1', type: 'SPECIAL_NON_WORKING' }])).toBe(
      'SPECIAL_NON_WORKING_REST_DAY',
    );
    expect(dayType(false, [{ id: '1', type: 'SPECIAL_WORKING' }])).toBe('SPECIAL_WORKING');
    expect(dayType(true, [{ id: '1', type: 'SPECIAL_WORKING' }])).toBe('REST_DAY');
    expect(dayType(false, [{ id: '1', type: 'LOCAL' }])).toBe('ORDINARY');
  });
});
