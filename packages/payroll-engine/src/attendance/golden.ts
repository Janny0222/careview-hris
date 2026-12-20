import type { LocalDateTime } from './time.ts';
import type {
  AttendanceFlag,
  AttendanceLog,
  AttendancePolicy,
  AttendanceStatus,
  DayResolution,
  HolidayRef,
  ShiftDay,
  ShiftInstance,
} from './types.ts';

/**
 * The Golden attendance table (plan "Golden attendance cases", G1-G22) as typed data.
 * `logs` are the day's raw logs before attribution (feed them to `attributeLogs` with the
 * case `shift`, then `cleanLogs`, then `processDay`); stray logs are expected out of
 * `attributeLogs`. Unless stated: D = 2026-12-01 (Tuesday), FIXED 08:00-17:00, unpaid break
 * 60 min from 12:00, expected 480.
 */

export const GOLDEN_DATE = '2026-12-01';
const NEXT = '2026-12-02';

export const GOLDEN_POLICY: AttendancePolicy = {
  version: 1,
  graceMinutes: 0,
  lateMode: 'FROM_START',
  lateRounding: { mode: 'EXACT' },
  undertimeRounding: { mode: 'EXACT' },
  duplicateScanSeconds: 60,
  minOtMinutes: 30,
  attributionToleranceMinutes: 240,
  otTailMinutes: 480,
  ndStart: '22:00',
  ndEnd: '06:00',
  normalDayMinutes: 480,
};

const NO_FLEX = { flexCoreStart: null, flexCoreEnd: null } as const;

const FIXED_DAY: ShiftDay = {
  isRestDay: false,
  startTime: '08:00',
  endTime: '17:00',
  crossesMidnight: false,
  breakMinutes: 60,
  breakPaid: false,
  breakStart: '12:00',
  expectedMinutes: 480,
  ...NO_FLEX,
};

const NIGHT_DAY: ShiftDay = {
  ...FIXED_DAY,
  startTime: '22:00',
  endTime: '07:00',
  crossesMidnight: true,
  breakStart: '02:00',
};

const REST_DAY: ShiftDay = {
  isRestDay: true,
  startTime: null,
  endTime: null,
  crossesMidnight: false,
  breakMinutes: 0,
  breakPaid: false,
  breakStart: null,
  expectedMinutes: 0,
  ...NO_FLEX,
};

const FLEX_DAY: ShiftDay = {
  ...FIXED_DAY,
  startTime: '06:00',
  endTime: '20:00',
  flexCoreStart: '10:00',
  flexCoreEnd: '15:00',
  breakStart: null,
};

const shiftOf = (day: ShiftDay, code: string): ShiftInstance => ({
  workDate: GOLDEN_DATE,
  scheduleId: `sched-${code.toLowerCase()}`,
  scheduleCode: code,
  source: 'ASSIGNMENT',
  day,
  otEligible: true,
  ndEligible: true,
});

export const GOLDEN_SHIFTS = {
  FIXED: shiftOf(FIXED_DAY, 'FIXED'),
  NIGHT: shiftOf(NIGHT_DAY, 'NIGHT'),
  REST: shiftOf(REST_DAY, 'REST'),
  FLEX: shiftOf(FLEX_DAY, 'FLEX'),
} as const;

export interface GoldenExpected {
  workedMin: number;
  regularMin: number;
  lateMin: number;
  undertimeMin: number;
  breakMin: number;
  otCandidateMin: number;
  ndMin: number;
  ndOtMin: number;
  flags: AttendanceFlag[];
  status: AttendanceStatus;
  holidayIds: string[];
  /** Log ids `cleanLogs` ignores as `DUPLICATE_SCAN` (keep the first of each burst). */
  duplicateLogIds: string[];
  /** Log ids `attributeLogs` returns as stray (`OUTSIDE_WINDOW`). */
  strayLogIds: string[];
}

export interface GoldenCase {
  id: string;
  title: string;
  shift: ShiftInstance;
  logs: AttendanceLog[];
  holidays: HolidayRef[];
  declaredBreakMinutes: number | null;
  resolution: DayResolution | null;
  expected: GoldenExpected;
}

type LogSpec = [at: string, type?: 'IN' | 'OUT'];

/** `at` is `HH:mm[:ss]` on D, or `+1 HH:mm[:ss]` on D+1. */
function logsOf(id: string, specs: LogSpec[]): AttendanceLog[] {
  return specs.map(([at, type], i) => {
    const next = at.startsWith('+1 ');
    const time = next ? at.slice(3) : at;
    const full: LocalDateTime = `${next ? NEXT : GOLDEN_DATE}T${time.length === 5 ? `${time}:00` : time}`;
    return { id: `${id}-l${i + 1}`, at: full, type: type ?? null, source: 'IMPORT' as const };
  });
}

const ZERO = {
  workedMin: 0,
  regularMin: 0,
  lateMin: 0,
  undertimeMin: 0,
  breakMin: 0,
  otCandidateMin: 0,
  ndMin: 0,
  ndOtMin: 0,
  holidayIds: [] as string[],
  duplicateLogIds: [] as string[],
  strayLogIds: [] as string[],
};

interface CaseInit {
  id: string;
  title: string;
  shift?: ShiftInstance;
  logs?: LogSpec[];
  holidays?: HolidayRef[];
  declaredBreakMinutes?: number;
  resolution?: DayResolution;
  expected: Partial<GoldenExpected> & Pick<GoldenExpected, 'flags' | 'status'>;
}

const make = (c: CaseInit): GoldenCase => ({
  id: c.id,
  title: c.title,
  shift: c.shift ?? GOLDEN_SHIFTS.FIXED,
  logs: logsOf(c.id, c.logs ?? []),
  holidays: c.holidays ?? [],
  declaredBreakMinutes: c.declaredBreakMinutes ?? null,
  resolution: c.resolution ?? null,
  expected: { ...ZERO, ...c.expected },
});

const HOLIDAY_REGULAR: HolidayRef = { id: 'h', type: 'REGULAR' };
const IN = 'IN' as const;
const OUT = 'OUT' as const;

export const GOLDEN_CASES: GoldenCase[] = [
  make({
    id: 'G1',
    title: 'Normal day',
    logs: [
      ['07:58', IN],
      ['17:05', OUT],
    ],
    expected: { workedMin: 487, regularMin: 480, flags: ['PRESENT'], status: 'OK' },
  }),
  make({
    id: 'G2',
    title: 'Duplicate scans',
    logs: [
      ['07:58:00', IN],
      ['07:58:40', IN],
      ['17:00:00', OUT],
      ['17:00:30', OUT],
    ],
    expected: {
      workedMin: 482,
      regularMin: 480,
      flags: ['PRESENT'],
      status: 'OK',
      duplicateLogIds: ['G2-l2', 'G2-l4'],
    },
  }),
  make({
    id: 'G3',
    title: 'Late + undertime',
    logs: [
      ['08:15', IN],
      ['16:30', OUT],
    ],
    expected: {
      workedMin: 435,
      regularMin: 435,
      lateMin: 15,
      undertimeMin: 30,
      flags: ['PRESENT', 'LATE', 'UNDERTIME'],
      status: 'OK',
    },
  }),
  make({
    id: 'G4',
    title: 'Missing OUT',
    logs: [['07:55', IN]],
    expected: { flags: ['INCOMPLETE'], status: 'PENDING_REVIEW' },
  }),
  make({
    id: 'G5',
    title: 'Multiple breaks',
    logs: [
      ['08:00', IN],
      ['12:00', OUT],
      ['12:45', IN],
      ['15:00', OUT],
      ['15:15', IN],
      ['17:00', OUT],
    ],
    expected: { workedMin: 480, regularMin: 480, breakMin: 60, flags: ['PRESENT'], status: 'OK' },
  }),
  make({
    id: 'G6',
    title: 'Overbreak',
    logs: [
      ['08:00', IN],
      ['12:00', OUT],
      ['13:30', IN],
      ['17:00', OUT],
    ],
    expected: {
      workedMin: 450,
      regularMin: 450,
      breakMin: 90,
      undertimeMin: 30,
      flags: ['PRESENT', 'OVERBREAK', 'UNDERTIME'],
      status: 'OK',
    },
  }),
  make({
    id: 'G7',
    title: 'Overnight shift (22:00-07:00 +1, break_start 02:00)',
    shift: GOLDEN_SHIFTS.NIGHT,
    logs: [
      ['21:55', IN],
      ['+1 07:02', OUT],
    ],
    expected: {
      workedMin: 487,
      regularMin: 480,
      ndMin: 420,
      ndOtMin: 0,
      flags: ['PRESENT'],
      status: 'OK',
    },
  }),
  make({
    id: 'G8',
    title: 'Rest day worked',
    shift: GOLDEN_SHIFTS.REST,
    logs: [
      ['09:00', IN],
      ['15:00', OUT],
    ],
    expected: {
      workedMin: 360,
      regularMin: 360,
      flags: ['PRESENT', 'REST_DAY', 'REST_DAY_WORKED'],
      status: 'OK',
    },
  }),
  make({
    id: 'G9',
    title: 'Rest day, no logs',
    shift: GOLDEN_SHIFTS.REST,
    expected: { flags: ['REST_DAY'], status: 'OK' },
  }),
  make({
    id: 'G10',
    title: 'Regular holiday, not worked',
    holidays: [HOLIDAY_REGULAR],
    expected: { flags: ['HOLIDAY'], status: 'OK', holidayIds: ['h'] },
  }),
  make({
    id: 'G11',
    title: 'Regular holiday, worked',
    holidays: [HOLIDAY_REGULAR],
    logs: [
      ['08:00', IN],
      ['17:00', OUT],
    ],
    expected: {
      workedMin: 480,
      regularMin: 480,
      flags: ['PRESENT', 'HOLIDAY'],
      status: 'OK',
      holidayIds: ['h'],
    },
  }),
  make({
    id: 'G12',
    title: 'Untyped logs',
    logs: [['07:59'], ['17:02']],
    expected: {
      workedMin: 483,
      regularMin: 480,
      flags: ['PRESENT', 'INFERRED_TYPES'],
      status: 'OK',
    },
  }),
  make({
    id: 'G13',
    title: 'Untyped odd count',
    logs: [['07:59'], ['12:01'], ['17:02']],
    expected: { flags: ['INCOMPLETE'], status: 'PENDING_REVIEW' },
  }),
  make({
    id: 'G14',
    title: 'No logs, workday',
    expected: { flags: ['NO_LOGS'], status: 'PENDING_REVIEW' },
  }),
  make({
    id: 'G15',
    title: 'OUT before IN',
    logs: [
      ['07:58', OUT],
      ['17:03', IN],
    ],
    expected: { flags: ['SEQUENCE_ERROR'], status: 'PENDING_REVIEW' },
  }),
  make({
    id: 'G16',
    title: 'Unapproved OT',
    logs: [
      ['08:00', IN],
      ['19:00', OUT],
    ],
    expected: {
      workedMin: 600,
      regularMin: 480,
      otCandidateMin: 120,
      flags: ['PRESENT', 'OT_UNAPPROVED'],
      status: 'OK',
    },
  }),
  make({
    id: 'G17',
    title: 'OT into ND',
    logs: [
      ['08:00', IN],
      ['23:00', OUT],
    ],
    expected: {
      workedMin: 840,
      regularMin: 480,
      otCandidateMin: 360,
      ndMin: 0,
      ndOtMin: 60,
      flags: ['PRESENT', 'OT_UNAPPROVED'],
      status: 'OK',
    },
  }),
  make({
    id: 'G18',
    title: 'Stray log (02:00 is outside the 04:00 window start)',
    logs: [
      ['02:00', IN],
      ['08:00', IN],
      ['17:00', OUT],
    ],
    expected: {
      workedMin: 480,
      regularMin: 480,
      flags: ['PRESENT', 'STRAY_LOG'],
      status: 'PENDING_REVIEW',
      strayLogIds: ['G18-l1'],
    },
  }),
  make({
    id: 'G19',
    title: 'Resolution MARK_ABSENT on G14',
    resolution: { kind: 'MARK_ABSENT', reason: 'Employee did not report for work' },
    expected: { flags: ['NO_LOGS', 'ABSENT'], status: 'OK' },
  }),
  make({
    id: 'G20',
    title: 'Resolution ACCEPT_AS_IS on G4',
    logs: [['07:55', IN]],
    resolution: { kind: 'ACCEPT_AS_IS', reason: 'Forgot to tap out, supervisor confirmed' },
    expected: { flags: ['INCOMPLETE', 'ACCEPTED'], status: 'OK' },
  }),
  make({
    id: 'G21',
    title: 'Format B declared break',
    logs: [
      ['08:00', IN],
      ['17:00', OUT],
    ],
    declaredBreakMinutes: 90,
    expected: {
      workedMin: 450,
      regularMin: 450,
      breakMin: 90,
      undertimeMin: 30,
      flags: ['PRESENT', 'OVERBREAK', 'UNDERTIME'],
      status: 'OK',
    },
  }),
  make({
    id: 'G22',
    title: 'Flexible (band 06:00-20:00, core 10:00-15:00)',
    shift: GOLDEN_SHIFTS.FLEX,
    logs: [
      ['09:30', IN],
      ['18:00', OUT],
    ],
    expected: {
      workedMin: 450,
      regularMin: 450,
      undertimeMin: 30,
      flags: ['PRESENT', 'UNDERTIME'],
      status: 'OK',
    },
  }),
];
