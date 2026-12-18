import { describe, expect, it } from 'vitest';
import { attributeLogs } from './attribute.ts';
import { cleanLogs } from './clean.ts';
import { GOLDEN_CASES, GOLDEN_DATE, GOLDEN_POLICY } from './golden.ts';
import { processDay } from './process-day.ts';

describe('golden attendance cases G1-G22', () => {
  it('covers G1..G22 exactly once', () => {
    expect(GOLDEN_CASES.map((c) => c.id)).toEqual(
      Array.from({ length: 22 }, (_, i) => `G${i + 1}`),
    );
  });

  for (const c of GOLDEN_CASES) {
    it(`${c.id}: ${c.title}`, () => {
      const attributed = attributeLogs(c.logs, [c.shift], GOLDEN_POLICY);
      expect(attributed.stray.map((l) => l.id)).toEqual(c.expected.strayLogIds);
      const dayLogs = attributed.byDate.get(GOLDEN_DATE) ?? [];
      const stray = attributed.stray;

      const result = processDay({
        workDate: GOLDEN_DATE,
        shift: c.shift,
        logs: dayLogs,
        strayLogs: stray,
        contestedLogIds: attributed.contested,
        logIdsAfterResolution: [],
        voidedLogIds: [],
        holidays: c.holidays,
        declaredBreakMinutes: c.declaredBreakMinutes,
        leave: null,
        approvedOt: null,
        resolution: c.resolution,
        policy: GOLDEN_POLICY,
      });
      const e = c.expected;

      expect({
        workedMin: result.workedMin,
        regularMin: result.regularMin,
        lateMin: result.lateMin,
        undertimeMin: result.undertimeMin,
        breakMin: result.breakMin,
        otCandidateMin: result.otCandidateMin,
        ndMin: result.ndMin,
        ndOtMin: result.ndOtMin,
        status: result.status,
        holidayIds: result.holidayIds,
      }).toEqual({
        workedMin: e.workedMin,
        regularMin: e.regularMin,
        lateMin: e.lateMin,
        undertimeMin: e.undertimeMin,
        breakMin: e.breakMin,
        otCandidateMin: e.otCandidateMin,
        ndMin: e.ndMin,
        ndOtMin: e.ndOtMin,
        status: e.status,
        holidayIds: e.holidayIds,
      });
      expect(result.restDay).toBe(c.shift.day.isRestDay);
      expect(result.otApprovedMin).toBe(0);
      const dupes = new Set(c.expected.duplicateLogIds);
      expect(result.usedLogIds).toEqual(dayLogs.filter((l) => !dupes.has(l.id)).map((l) => l.id));
      const used = new Set(result.usedLogIds);
      for (const id of result.ignoredLogs.map((i) => i.logId)) expect(used.has(id)).toBe(false);
      if (result.pairs.length > 0) {
        expect(result.firstIn).toBe(result.pairs[0]!.in);
        expect(result.lastOut).toBe(result.pairs[result.pairs.length - 1]!.out);
      } else {
        expect(result.firstIn).toBeNull();
        expect(result.lastOut).toBeNull();
      }
      expect([...result.flags].sort()).toEqual([...e.flags].sort());
      expect(
        result.ignoredLogs.filter((i) => i.reason === 'DUPLICATE_SCAN').map((i) => i.logId),
      ).toEqual(e.duplicateLogIds);
      expect(result.policyVersion).toBe(1);
    });
  }

  it('cleaning is the same step production runs (sanity: G2 keeps the first of each burst)', () => {
    const g2 = GOLDEN_CASES.find((c) => c.id === 'G2')!;
    expect(cleanLogs(g2.logs, [], GOLDEN_POLICY).kept.map((l) => l.id)).toEqual(['G2-l1', 'G2-l3']);
  });
});
