import type { ShiftDay } from '@careview/payroll-engine';
import { describe, expect, it } from 'vitest';
import {
  REST_SHIFT_DAY,
  isoWeekday,
  resolveFromData,
  rotationDayKey,
  shiftKey,
  type ResolutionData,
  type ResolutionSchedule,
} from './resolve-shift.ts';

const workday = (start: string, end: string, extra: Partial<ShiftDay> = {}): ShiftDay => ({
  ...REST_SHIFT_DAY,
  isRestDay: false,
  startTime: start,
  endTime: end,
  crossesMidnight: end <= start,
  expectedMinutes: 480,
  ...extra,
});

const schedule = (
  id: string,
  shiftType: ResolutionSchedule['shiftType'],
  days: [number, ShiftDay][],
  rotationLengthDays: number | null = null,
): ResolutionSchedule => ({
  id,
  code: id.toUpperCase(),
  shiftType,
  rotationLengthDays,
  otEligible: true,
  ndEligible: id === 'night',
  days: new Map([
    ...Array.from({ length: rotationLengthDays ?? 7 }, (_, i): [number, ShiftDay] => [
      i + 1,
      REST_SHIFT_DAY,
    ]),
    ...days,
  ]),
});

const EMP = 'emp-1';
const empty: ResolutionData = {
  schedules: new Map(),
  assignments: [],
  employment: [],
  overrides: [],
};

describe('calendar helpers', () => {
  it('numbers ISO weekdays Monday 1 to Sunday 7', () => {
    expect(isoWeekday('2026-12-07')).toBe(1);
    expect(isoWeekday('2026-12-13')).toBe(7);
    expect(isoWeekday('1969-12-31')).toBe(3);
  });

  it('counts rotation days from the anchor, wrapping before it with a positive modulo', () => {
    expect(rotationDayKey('2026-12-10', 4, '2026-12-10')).toBe(1);
    expect(rotationDayKey('2026-12-10', 4, '2026-12-13')).toBe(4);
    expect(rotationDayKey('2026-12-10', 4, '2026-12-14')).toBe(1);
    expect(rotationDayKey('2026-12-10', 4, '2026-12-09')).toBe(4);
    expect(rotationDayKey('2026-12-10', 4, '2026-12-06')).toBe(1);
    expect(rotationDayKey('2026-12-10', 4, '2026-12-05')).toBe(4);
  });
});

describe('resolveFromData', () => {
  const day = workday('08:00', '17:00');
  const data: ResolutionData = {
    schedules: new Map([
      ['own', schedule('own', 'FIXED', [[1, day]])],
      ['dept', schedule('dept', 'FIXED', [[1, workday('09:00', '18:00')]])],
      ['branch', schedule('branch', 'FIXED', [[1, workday('10:00', '19:00')]])],
    ]),
    employment: [
      {
        employeeId: EMP,
        validFrom: '2020-01-01',
        validTo: null,
        branchId: 'b1',
        departmentId: 'd1',
      },
    ],
    assignments: [
      {
        targetType: 'BRANCH',
        targetId: 'b1',
        scheduleId: 'branch',
        validFrom: '2020-01-01',
        validTo: null,
        rotationAnchorDate: null,
      },
      {
        targetType: 'DEPARTMENT',
        targetId: 'd1',
        scheduleId: 'dept',
        validFrom: '2020-01-01',
        validTo: null,
        rotationAnchorDate: null,
      },
      {
        targetType: 'EMPLOYEE',
        targetId: EMP,
        scheduleId: 'own',
        validFrom: '2026-12-07',
        validTo: '2026-12-13',
        rotationAnchorDate: null,
      },
    ],
    overrides: [],
  };
  const monday = '2026-12-07';
  const nextMonday = '2026-12-14';

  it('prefers employee over department over branch', () => {
    const r = resolveFromData(data, [EMP], monday, nextMonday);
    expect(r.get(shiftKey(EMP, monday))?.scheduleCode).toBe('OWN');
    // The employee assignment ended; the department one now applies.
    expect(r.get(shiftKey(EMP, nextMonday))?.scheduleCode).toBe('DEPT');
    const noDept = {
      ...data,
      assignments: data.assignments.filter((a) => a.targetType === 'BRANCH'),
    };
    expect(
      resolveFromData(noDept, [EMP], monday, monday).get(shiftKey(EMP, monday))?.scheduleCode,
    ).toBe('BRANCH');
  });

  it('uses the department and branch the employee had on that date', () => {
    const moved: ResolutionData = {
      ...data,
      assignments: data.assignments.filter((a) => a.targetType !== 'EMPLOYEE'),
      employment: [
        {
          employeeId: EMP,
          validFrom: '2020-01-01',
          validTo: '2026-12-09',
          branchId: 'b1',
          departmentId: 'd1',
        },
        {
          employeeId: EMP,
          validFrom: '2026-12-10',
          validTo: null,
          branchId: 'b1',
          departmentId: 'd2',
        },
      ],
    };
    const r = resolveFromData(moved, [EMP], '2026-12-07', '2026-12-14');
    expect(r.get(shiftKey(EMP, '2026-12-07'))?.scheduleCode).toBe('DEPT');
    expect(r.get(shiftKey(EMP, '2026-12-14'))?.scheduleCode).toBe('BRANCH');
    // The boundary: Dec 9 is the last day in d1, Dec 10 the first in d2 (no schedule for d2).
    expect(r.get(shiftKey(EMP, '2026-12-09'))?.scheduleCode).toBe('DEPT');
    expect(r.get(shiftKey(EMP, '2026-12-10'))?.scheduleCode).toBe('BRANCH');
  });

  it('lets an override beat the assignment and inherits its eligibility', () => {
    const withOverride: ResolutionData = {
      ...data,
      overrides: [{ employeeId: EMP, workDate: monday, day: workday('22:00', '06:00') }],
    };
    const shift = resolveFromData(withOverride, [EMP], monday, monday).get(shiftKey(EMP, monday))!;
    expect(shift).toMatchObject({
      source: 'OVERRIDE',
      scheduleId: null,
      scheduleCode: null,
      otEligible: true,
      ndEligible: false,
    });
    expect(shift.day).toMatchObject({
      startTime: '22:00',
      endTime: '06:00',
      crossesMidnight: true,
    });
  });

  it('returns nothing when no assignment applies, and a rest day for an unlisted weekday', () => {
    expect(resolveFromData(empty, [EMP], monday, monday).size).toBe(0);
    const tuesday = resolveFromData(data, [EMP], '2026-12-08', '2026-12-08').get(
      shiftKey(EMP, '2026-12-08'),
    )!;
    expect(tuesday.day).toEqual(REST_SHIFT_DAY);
    expect(tuesday.source).toBe('ASSIGNMENT');
  });

  it('keeps an overnight day on its work date with D+1 times flagged by crossesMidnight', () => {
    const night: ResolutionData = {
      ...data,
      schedules: new Map([
        [
          'own',
          schedule('night', 'FIXED', [
            [1, workday('22:00', '06:00', { breakStart: '01:00', breakMinutes: 60 })],
          ]),
        ],
      ]),
      assignments: [data.assignments[2]!],
    };
    const shift = resolveFromData(night, [EMP], monday, monday).get(shiftKey(EMP, monday))!;
    expect(shift.workDate).toBe(monday);
    expect(shift.day).toMatchObject({ crossesMidnight: true, breakStart: '01:00' });
  });

  it('rotates from the anchor, including dates before it', () => {
    const rot: ResolutionData = {
      schedules: new Map([
        [
          'rot',
          schedule(
            'rot',
            'ROTATING',
            [
              [1, workday('06:00', '14:00')],
              [2, workday('14:00', '22:00')],
              [3, REST_SHIFT_DAY],
            ],
            3,
          ),
        ],
      ]),
      employment: [],
      overrides: [],
      assignments: [
        {
          targetType: 'EMPLOYEE',
          targetId: EMP,
          scheduleId: 'rot',
          validFrom: '2026-11-01',
          validTo: null,
          rotationAnchorDate: '2026-12-10',
        },
      ],
    };
    const r = resolveFromData(rot, [EMP], '2026-12-08', '2026-12-12');
    const start = (d: string) => r.get(shiftKey(EMP, d))!.day.startTime;
    expect(start('2026-12-10')).toBe('06:00');
    expect(start('2026-12-11')).toBe('14:00');
    expect(r.get(shiftKey(EMP, '2026-12-12'))!.day.isRestDay).toBe(true);
    expect(r.get(shiftKey(EMP, '2026-12-09'))!.day.isRestDay).toBe(true);
    expect(start('2026-12-08')).toBe('14:00');
  });

  it('throws when a stored schedule is missing a day key instead of guessing a rest day', () => {
    const broken: ResolutionData = {
      ...data,
      schedules: new Map([['own', { ...schedule('own', 'FIXED', []), days: new Map([[1, day]]) }]]),
    };
    expect(() => resolveFromData(broken, [EMP], '2026-12-08', '2026-12-08')).toThrow(/no day 2/);
  });

  it('returns an empty map for an empty request or a reversed range', () => {
    expect(resolveFromData(data, [], monday, monday).size).toBe(0);
    expect(resolveFromData(data, [EMP], nextMonday, monday).size).toBe(0);
  });
});
