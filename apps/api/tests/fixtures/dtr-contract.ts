/**
 * The contract between the synthetic DTR fixtures and everything that consumes them: the
 * validate/commit tests (Tasks 8, 9), the web/e2e journeys and the demo seed (Task 15). The
 * generator (`generate-dtr-fixtures.ts`) builds both files and asserts it produced exactly this.
 * Everything here is synthetic.
 *
 * Employees 0901-0905 are the Phase 3 import baseline (ACTIVE since 2026-01-01). 0906 is an extra
 * synthetic employee the demo seed must add: RESIGNED, effective 2026-12-10. 0999 never exists.
 * Task 15's demo seed assigns the schedules below with these exact times; a test that loads the
 * fixture against a different schedule will see different flags.
 */

export const DTR_FIXTURE_RANGE = { start: '2026-12-01', end: '2026-12-15' } as const;

/** A FIXED schedule assigned to an employee from `validFrom`, open-ended. */
export const DTR_FIXTURE_SCHEDULES = {
  DAY: {
    code: 'DTR-DAY',
    name: 'DTR fixture day shift',
    shiftType: 'FIXED',
    /** Mon-Fri; Sat and Sun are rest days. Unpaid 60 minute break starting 12:00. */
    workdays: [1, 2, 3, 4, 5],
    startTime: '08:00',
    endTime: '17:00',
    crossesMidnight: false,
    breakStart: '12:00',
    breakMinutes: 60,
    breakPaid: false,
    expectedMinutes: 480,
  },
  NIGHT: {
    code: 'DTR-NIGHT',
    name: 'DTR fixture night shift',
    shiftType: 'FIXED',
    /** Mon-Fri starts; each shift ends 07:00 the next morning. Break starts 02:00. */
    workdays: [1, 2, 3, 4, 5],
    startTime: '22:00',
    endTime: '07:00',
    crossesMidnight: true,
    breakStart: '02:00',
    breakMinutes: 60,
    breakPaid: false,
    expectedMinutes: 480,
  },
} as const;

export const DTR_FIXTURE_ASSIGNMENT_VALID_FROM = '2026-01-01';

export const DTR_FIXTURE_EMPLOYEES = [
  { employeeNo: '0901', schedule: 'DTR-DAY' },
  { employeeNo: '0902', schedule: 'DTR-DAY' },
  { employeeNo: '0903', schedule: 'DTR-DAY' },
  { employeeNo: '0904', schedule: 'DTR-DAY' },
  // the overnight schedule: G7 and every night row of both files
  { employeeNo: '0905', schedule: 'DTR-NIGHT' },
  // separated mid-range: logs after the last working day are EMPLOYEE_SEPARATED
  {
    employeeNo: '0906',
    schedule: 'DTR-DAY',
    status: 'RESIGNED',
    hired: '2026-01-01',
    statusEffectiveDate: '2026-12-10',
  },
] as const;

/** Never created by any seed: rows for it are UNKNOWN_EMPLOYEE. */
export const DTR_FIXTURE_UNKNOWN_EMPLOYEE_NO = '0999';

export type DtrExpectedStats = {
  total: number;
  valid: number;
  warning: number;
  /** `unknownEmployee` rows are INVALID, so they are counted in `invalid` as well. */
  invalid: number;
  duplicate: number;
  unknownEmployee: number;
  alreadyImported: number;
};

export interface DtrExpectedRecord {
  employeeNo: string;
  workDate: string;
  /** The engine golden case this day reproduces (packages/payroll-engine golden.ts). */
  golden?: string;
  flags: readonly string[];
  status: 'OK' | 'PENDING_REVIEW';
  workedMin?: number;
}

/**
 * Every (employee, work date) with valid logs that is not listed in `records` is an ordinary
 * present day: flags `['PRESENT']`, status `OK`. Days without logs are not listed anywhere.
 */
export const DTR_FIXTURE_DEFAULT_RECORD = { flags: ['PRESENT'], status: 'OK' } as const;

// ---------------------------------------------------------------------------------------------
// Format A: raw biometric logs (`dtr-format-a.xlsx`)
// ---------------------------------------------------------------------------------------------

export const DTR_A_SHEET = 'Raw Logs';
/** Two title rows sit above the header. */
export const DTR_A_HEADER_ROW = 3;
export const DTR_A_DATA_ROWS = 202;
/** Header texts, a mix of labels and aliases, in column order. */
export const DTR_A_HEADERS = ['Employee Number', 'Date/Time', 'State', 'Device ID'] as const;

export const DTR_A_STATS: DtrExpectedStats = {
  total: 202,
  valid: 191,
  warning: 2,
  invalid: 8,
  duplicate: 1,
  unknownEmployee: 4,
  alreadyImported: 0,
};

/** 1-based data row numbers (sheet row = data row + header row) with a special expectation. */
export const DTR_A_ROWS = {
  /** INVALID UNKNOWN_EMPLOYEE (0999). */
  unknownEmployee: [23, 33, 120, 130] as number[],
  /** INVALID EMPLOYEE_SEPARATED (0906 after 2026-12-09). */
  separated: [155, 163] as number[],
  /** INVALID OUT_OF_RANGE (2026-12-18). */
  outOfRange: [202] as number[],
  /** INVALID AMBIGUOUS_DATE: slash text while the mapping format is ISO. */
  ambiguousDate: [43] as number[],
  /** The repeat of an earlier identical row: DUPLICATE DUPLICATE_IN_FILE. */
  duplicate: [123] as number[],
  /** The row it repeats. */
  duplicateOf: [122] as number[],
  /** WARNING MISSING_TYPE: blank log type (G12). */
  missingType: [5, 10] as number[],
};

/** The record a day produces; days not listed are the default record. */
export const DTR_A_RECORDS: readonly DtrExpectedRecord[] = [
  {
    employeeNo: '0901',
    workDate: '2026-12-01',
    golden: 'G1',
    flags: ['PRESENT'],
    status: 'OK',
    workedMin: 487,
  },
  {
    employeeNo: '0901',
    workDate: '2026-12-02',
    golden: 'G2',
    flags: ['PRESENT'],
    status: 'OK',
    workedMin: 482,
  },
  {
    employeeNo: '0901',
    workDate: '2026-12-03',
    golden: 'G3',
    flags: ['PRESENT', 'LATE', 'UNDERTIME'],
    status: 'OK',
    workedMin: 435,
  },
  {
    employeeNo: '0901',
    workDate: '2026-12-04',
    golden: 'G4',
    flags: ['INCOMPLETE'],
    status: 'PENDING_REVIEW',
    workedMin: 0,
  },
  {
    employeeNo: '0901',
    workDate: '2026-12-07',
    golden: 'G5',
    flags: ['PRESENT'],
    status: 'OK',
    workedMin: 480,
  },
  {
    employeeNo: '0902',
    workDate: '2026-12-01',
    golden: 'G12',
    flags: ['PRESENT', 'INFERRED_TYPES'],
    status: 'OK',
    workedMin: 483,
  },
  {
    employeeNo: '0905',
    workDate: '2026-12-01',
    golden: 'G7',
    flags: ['PRESENT'],
    status: 'OK',
    workedMin: 487,
  },
];

/** (employee, work date) pairs with at least one valid log, i.e. the records a commit creates. */
export const DTR_A_RECORD_COUNT = 62;

// ---------------------------------------------------------------------------------------------
// Format B: daily summary (`dtr-format-b.xlsx`)
// ---------------------------------------------------------------------------------------------

export const DTR_B_SHEET = 'Daily Summary';
export const DTR_B_HEADER_ROW = 2;
export const DTR_B_DATA_ROWS = 60;
export const DTR_B_HEADERS = [
  'Employee Number',
  'Date',
  'Time In',
  'Time Out',
  'Break Minutes',
  'Remarks',
] as const;

export const DTR_B_STATS: DtrExpectedStats = {
  total: 60,
  valid: 55,
  warning: 0,
  invalid: 4,
  duplicate: 1,
  unknownEmployee: 1,
  alreadyImported: 0,
};

export const DTR_B_ROWS = {
  unknownEmployee: [7] as number[],
  outOfRange: [60] as number[],
  /** INVALID INVALID_TIME (Time Out 25:00). */
  invalidTime: [38] as number[],
  /** 22:00 to 07:00 on a day shift: INVALID TIME_OUT_BEFORE_IN. */
  timeOutBeforeIn: [15] as number[],
  /** 0905 rows whose Time Out is before Time In: valid, the OUT is the next day. */
  overnightValid: [6, 12, 17, 22, 28, 34, 39, 44, 49, 54, 59] as number[],
  duplicate: [3] as number[],
  duplicateOf: [2] as number[],
  /** 12-hour `h:mm AM/PM` text times. */
  amPm: [33, 43] as number[],
};

export const DTR_B_RECORDS: readonly DtrExpectedRecord[] = [
  { employeeNo: '0901', workDate: '2026-12-01', flags: ['PRESENT'], status: 'OK' },
  {
    employeeNo: '0901',
    workDate: '2026-12-05',
    flags: ['PRESENT', 'REST_DAY', 'REST_DAY_WORKED'],
    status: 'OK',
  },
  { employeeNo: '0905', workDate: '2026-12-01', flags: ['PRESENT'], status: 'OK' },
  { employeeNo: '0905', workDate: '2026-12-15', flags: ['PRESENT'], status: 'OK' },
];

export const DTR_B_RECORD_COUNT = 55;
