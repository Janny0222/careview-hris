import type {
  AttendanceRecord,
  DiscrepancyList,
  DtrBatch,
  DtrPreview,
  DtrRow,
  RecordDetail,
  UnmatchedGroup,
} from './api';

// Synthetic data only.

export const EMP_A = '0190a0b0-0000-7000-8000-000000000e01';
export const EMP_B = '0190a0b0-0000-7000-8000-000000000e02';

export const LOG_1 = '0190a0b0-0000-7000-8000-000000001001';
const LOG_2 = '0190a0b0-0000-7000-8000-000000001002';
const LOG_3 = '0190a0b0-0000-7000-8000-000000001003';
const LOG_4 = '0190a0b0-0000-7000-8000-000000001004';

export const SHIFT = {
  workDate: '2026-12-03',
  scheduleId: '0190a0b0-0000-7000-8000-0000000005c1',
  scheduleCode: 'DAY',
  source: 'ASSIGNMENT' as const,
  day: {
    isRestDay: false,
    startTime: '09:00',
    endTime: '18:00',
    crossesMidnight: false,
    breakMinutes: 60,
    breakPaid: false,
    breakStart: '12:00',
    expectedMinutes: 480,
    flexCoreStart: null,
    flexCoreEnd: null,
  },
  otEligible: true,
  ndEligible: true,
};

export function makeRecord(overrides: Partial<AttendanceRecord> = {}): AttendanceRecord {
  return {
    id: '0190a0b0-0000-7000-8000-000000000f01',
    employeeId: EMP_A,
    employeeNo: '0101',
    employeeName: 'Reyes, Ana',
    workDate: '2026-12-03',
    shiftSnapshot: SHIFT,
    firstIn: '2026-12-03T09:12:00+08:00',
    lastOut: '2026-12-03T18:05:00+08:00',
    workedMin: 473,
    regularMin: 473,
    lateMin: 12,
    undertimeMin: 0,
    breakMin: 60,
    otCandidateMin: 0,
    otApprovedMin: 0,
    ndMin: 0,
    ndOtMin: 0,
    restDay: false,
    holidayIds: [],
    flags: ['PRESENT', 'LATE'],
    status: 'OK',
    computedFrom: {
      logIds: [LOG_1, LOG_2],
      ignored: [{ logId: LOG_3, reason: 'DUPLICATE_SCAN' }],
      policyVersion: 1,
      resolutionId: null,
      inputHash: 'hash',
    },
    payrollPeriodId: '0190a0b0-0000-7000-8000-000000000ba1',
    approved: false,
    computedAt: '2026-12-04T01:00:00.000Z',
    ...overrides,
  };
}

export const RECORD_OK = makeRecord();
export const RECORD_REVIEW = makeRecord({
  id: '0190a0b0-0000-7000-8000-000000000f02',
  employeeId: EMP_B,
  employeeNo: '0102',
  employeeName: 'Cruz, Ben',
  firstIn: '2026-12-03T09:00:00+08:00',
  lastOut: null,
  workedMin: 0,
  regularMin: 0,
  lateMin: 0,
  flags: ['INCOMPLETE'],
  status: 'PENDING_REVIEW',
});
export const RECORD_LOCKED = makeRecord({
  id: '0190a0b0-0000-7000-8000-000000000f03',
  workDate: '2026-11-20',
  approved: true,
});

export function makeDetail(record: AttendanceRecord = RECORD_OK): RecordDetail {
  return {
    record,
    usedLogs: [
      {
        id: LOG_1,
        source: 'IMPORT',
        at: '2026-12-03T09:12:00',
        type: 'IN',
        deviceId: 'DEV-1',
        voided: false,
        reason: null,
      },
      {
        id: LOG_2,
        source: 'MANUAL',
        at: '2026-12-03T18:05:00',
        type: 'OUT',
        deviceId: null,
        voided: false,
        reason: null,
      },
    ],
    ignoredLogs: [
      {
        id: LOG_3,
        source: 'IMPORT',
        at: '2026-12-03T09:12:30',
        type: 'IN',
        deviceId: 'DEV-1',
        voided: false,
        reason: null,
        ignoredReason: 'DUPLICATE_SCAN',
      },
      {
        id: LOG_4,
        source: 'IMPORT',
        at: '2026-12-03T13:00:00',
        type: 'OUT',
        deviceId: 'DEV-1',
        voided: true,
        reason: 'Scanned by the wrong employee',
        ignoredReason: 'VOIDED',
      },
    ],
    adjustments: [
      {
        id: 'adj-1',
        field: 'log_added',
        oldValue: null,
        newValue: '2026-12-03T18:05:00',
        reason: 'Forgot to scan out',
        source: 'MANUAL',
        refId: null,
        actorId: 'u1',
        createdAt: '2026-12-04T02:00:00.000Z',
      },
    ],
    resolution: null,
  };
}

export const DISCREPANCIES: DiscrepancyList = {
  data: [
    {
      recordId: RECORD_REVIEW.id,
      employeeId: EMP_B,
      employeeNo: '0102',
      employeeName: 'Cruz, Ben',
      workDate: '2026-12-03',
      status: 'PENDING_REVIEW',
      flags: ['INCOMPLETE'],
      kinds: ['PENDING_REVIEW'],
      payrollPeriodId: '0190a0b0-0000-7000-8000-000000000ba1',
      resolution: null,
    },
    {
      recordId: RECORD_OK.id,
      employeeId: EMP_A,
      employeeNo: '0101',
      employeeName: 'Reyes, Ana',
      workDate: '2026-12-04',
      status: 'OK',
      flags: ['OT_UNAPPROVED'],
      kinds: ['OT_UNAPPROVED'],
      payrollPeriodId: '0190a0b0-0000-7000-8000-000000000ba1',
      resolution: { id: 'res-1', kind: 'EXCUSED' },
    },
  ],
  meta: { page: 1, pageSize: 25, total: 2 },
  range: { from: '2026-12-01', to: '2026-12-15' },
  counts: {
    PENDING_REVIEW: 1,
    OT_UNAPPROVED: 1,
    NO_SCHEDULE: 0,
    STRAY_LOG: 0,
    AMBIGUOUS_ATTRIBUTION: 0,
    UNMATCHED_LOG: 2,
  },
};

export const UNMATCHED: UnmatchedGroup[] = [
  {
    employeeNoRaw: '0999',
    logCount: 4,
    firstAt: '2026-12-02T08:58:00',
    lastAt: '2026-12-03T18:01:00',
    batchIds: ['b1'],
    employee: { id: EMP_A, employeeNo: '0999', name: 'Lim, Cara' },
  },
  {
    employeeNoRaw: '0888',
    logCount: 1,
    firstAt: '2026-12-02T09:00:00',
    lastAt: '2026-12-02T09:00:00',
    batchIds: ['b1'],
    employee: null,
  },
];

export const BATCH_ID = '0190a0b0-0000-7000-8000-0000000000d1';
export const VALIDATE_JOB = '0190a0b0-0000-7000-8000-0000000000d2';
export const COMMIT_JOB = '0190a0b0-0000-7000-8000-0000000000d3';
export const HEADERS = ['Emp No', 'Date/Time', 'State'];
export const SAMPLES = [
  ['0101', '2026-12-03 09:12:00', 'IN'],
  ['0101', '2026-12-03 18:05:00', 'OUT'],
  ['0102', '2026-12-03 09:00:00', 'IN'],
];

export function makeBatch(overrides: Partial<DtrBatch> = {}): DtrBatch {
  return {
    id: BATCH_ID,
    format: 'A',
    rangeStart: '2026-12-01',
    rangeEnd: '2026-12-15',
    originalName: 'biometrics-dec-a.csv',
    fileSha256: 'abc',
    status: 'MAPPED',
    sheetName: 'CSV',
    headerRow: 1,
    headers: HEADERS,
    mapping: { employeeNo: 0, timestamp: 1, logType: 2 },
    dateFormat: 'ISO',
    mappingProfileId: null,
    overrideReason: null,
    stats: null,
    hasErrorReport: true,
    validateJobId: null,
    commitJobId: null,
    version: 2,
    ...overrides,
  };
}

export const DTR_STATS = {
  total: 616,
  valid: 598,
  warning: 12,
  invalid: 6,
  duplicate: 0,
  unknownEmployee: 4,
  alreadyImported: 2,
};

export const DTR_ROWS: DtrRow[] = [
  {
    rowNo: 37,
    employeeNo: '0099',
    employeeId: null,
    status: 'INVALID',
    issues: [
      { code: 'UNKNOWN_EMPLOYEE', severity: 'ERROR', message: 'No employee has this number' },
    ],
    payload: {
      logs: [{ at: '2026-12-18T08:00:00', type: 'IN', deviceId: 'DEV-1' }],
      workDate: null,
      breakMinutes: null,
    },
    committed: false,
  },
  {
    rowNo: 402,
    employeeNo: '0012',
    employeeId: EMP_A,
    status: 'WARNING',
    issues: [
      { code: 'ALREADY_IMPORTED', severity: 'WARNING', message: 'These logs are already stored' },
    ],
    payload: {
      logs: [{ at: '2026-12-03T09:12:00', type: 'IN', deviceId: 'DEV-1' }],
      workDate: null,
      breakMinutes: null,
    },
    committed: false,
  },
];

export const DTR_PREVIEW: DtrPreview = {
  rangeStart: '2026-12-01',
  rangeEnd: '2026-12-05',
  lockedDates: ['2026-12-02'],
  employees: [
    {
      employeeId: EMP_A,
      employeeNo: '0101',
      employeeName: 'Reyes, Ana',
      days: [
        { date: '2026-12-01', status: 'complete', flags: ['PRESENT'] },
        { date: '2026-12-02', status: 'incomplete', flags: ['INCOMPLETE'] },
        { date: '2026-12-03', status: 'missing', flags: [] },
        { date: '2026-12-04', status: 'rest', flags: [] },
        { date: '2026-12-05', status: 'holiday', flags: ['HOLIDAY'] },
      ],
    },
  ],
  ambiguousDays: [
    {
      employeeId: EMP_A,
      employeeNo: '0101',
      workDate: '2026-12-02',
      status: 'PENDING_REVIEW',
      flags: ['INCOMPLETE'],
    },
  ],
};
