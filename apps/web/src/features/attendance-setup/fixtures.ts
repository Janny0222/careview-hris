import type {
  Holiday,
  PayRule,
  Period,
  Policy,
  Schedule,
  ScheduleAssignment,
  ScheduleDay,
} from './api';

// Synthetic data only.

export const SCHEDULE_ID = '0190a0b0-0000-7000-8000-0000000005c1';
export const NIGHT_ID = '0190a0b0-0000-7000-8000-0000000005c2';

const workday = (dayKey: number): ScheduleDay => ({
  dayKey,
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
});
const rest = (dayKey: number): ScheduleDay => ({
  dayKey,
  isRestDay: true,
  startTime: null,
  endTime: null,
  crossesMidnight: false,
  breakMinutes: 0,
  breakPaid: false,
  breakStart: null,
  expectedMinutes: 0,
  flexCoreStart: null,
  flexCoreEnd: null,
});

export const DAY_SCHEDULE: Schedule = {
  id: SCHEDULE_ID,
  code: 'DAY',
  name: 'Day shift',
  shiftType: 'FIXED',
  rotationLengthDays: null,
  otEligible: true,
  ndEligible: true,
  active: true,
  version: 3,
  days: [1, 2, 3, 4, 5].map(workday).concat([6, 7].map(rest)),
};

export const NIGHT_SCHEDULE: Schedule = {
  id: NIGHT_ID,
  code: 'NIGHT',
  name: 'Night rotation',
  shiftType: 'ROTATING',
  rotationLengthDays: 3,
  otEligible: true,
  ndEligible: true,
  active: false,
  version: 1,
  days: [
    {
      ...workday(1),
      startTime: '22:00',
      endTime: '06:00',
      crossesMidnight: true,
      breakStart: null,
      breakMinutes: 0,
      expectedMinutes: 480,
    },
    rest(2),
    rest(3),
  ],
};

export const ASSIGNMENT: ScheduleAssignment = {
  id: '0190a0b0-0000-7000-8000-0000000006a1',
  targetType: 'DEPARTMENT',
  targetId: '0190a0b0-0000-7000-8000-0000000000d1',
  scheduleId: NIGHT_ID,
  scheduleCode: 'NIGHT',
  validFrom: '2026-12-01',
  validTo: null,
  rotationAnchorDate: '2026-12-01',
  version: 2,
};

export const HOLIDAY: Holiday = {
  id: '0190a0b0-0000-7000-8000-0000000007a1',
  date: '2026-12-25',
  name: 'Christmas Day',
  holidayType: 'REGULAR',
  branchId: null,
  sourceReference: 'Proclamation No. TEST-1',
  version: 1,
};

export const LOCAL_HOLIDAY: Holiday = {
  id: '0190a0b0-0000-7000-8000-0000000007a2',
  date: '2026-03-10',
  name: 'Head Office Foundation Day',
  holidayType: 'LOCAL',
  branchId: '0190a0b0-0000-7000-8000-0000000000b1',
  sourceReference: null,
  version: 1,
};

export const POLICY: Policy = {
  id: '0190a0b0-0000-7000-8000-0000000008a1',
  version: 1,
  label: 'Standard policy',
  validFrom: '2000-01-01',
  validTo: null,
  graceMinutes: 10,
  lateMode: 'BEYOND_GRACE',
  lateRounding: { mode: 'EXACT' },
  undertimeRounding: { mode: 'BLOCK', minutes: 15, direction: 'UP' },
  duplicateScanSeconds: 60,
  minOtMinutes: 30,
  attributionToleranceMinutes: 120,
  otTailMinutes: 480,
  ndStart: '22:00',
  ndEnd: '06:00',
  normalDayMinutes: 480,
  active: true,
  activatedBy: null,
  activatedAt: '2026-01-01T00:00:00.000Z',
  rowVersion: 1,
};

export const DRAFT_POLICY: Policy = {
  ...POLICY,
  id: '0190a0b0-0000-7000-8000-0000000008a2',
  version: 2,
  label: 'Stricter grace',
  validFrom: '2027-01-01',
  graceMinutes: 5,
  active: false,
  activatedAt: null,
  rowVersion: 4,
};

const rule = (worked: string, notWorked: string | null, ot: string, nd = '1.10') => ({
  worked,
  notWorked,
  ot,
  ndPremium: nd,
});

export const RULES: PayRule['rules'] = {
  ORDINARY: rule('1.00', null, '1.25'),
  REST_DAY: rule('1.30', null, '1.69'),
  SPECIAL_NON_WORKING: rule('1.30', '0.00', '1.69'),
  SPECIAL_NON_WORKING_REST_DAY: rule('1.50', '0.00', '1.95'),
  REGULAR: rule('2.00', '1.00', '2.60'),
  REGULAR_REST_DAY: rule('2.60', '1.00', '3.38'),
  DOUBLE_REGULAR: rule('3.00', '2.00', '3.90'),
  DOUBLE_REGULAR_REST_DAY: rule('3.90', '2.00', '5.07'),
  SPECIAL_WORKING: rule('1.00', null, '1.25'),
};

export const EDITOR_ID = '0190a0b0-0000-7000-8000-000000000001';
export const OTHER_ID = '0190a0b0-0000-7000-8000-000000000002';

export const DRAFT_RULE: PayRule = {
  id: '0190a0b0-0000-7000-8000-0000000009a1',
  version: 2,
  status: 'DRAFT',
  validFrom: '2027-01-01',
  validTo: null,
  rules: RULES,
  sourceReference: 'NOT VALIDATED: copied from seed',
  createdBy: EDITOR_ID,
  editorIds: [EDITOR_ID],
  activatedBy: null,
  activatedAt: null,
  rowVersion: 5,
};

export const ACTIVE_RULE: PayRule = {
  ...DRAFT_RULE,
  id: '0190a0b0-0000-7000-8000-0000000009a0',
  version: 1,
  status: 'ACTIVE',
  validFrom: '2000-01-01',
  validTo: '2026-12-31',
  sourceReference: 'Labor Advisory TEST-2026',
  activatedBy: OTHER_ID,
  activatedAt: '2026-01-02T00:00:00.000Z',
};

export const PERIOD: Period = {
  id: '0190a0b0-0000-7000-8000-000000000ba1',
  code: '2026-12A',
  frequency: 'SEMI_MONTHLY',
  startDate: '2026-12-01',
  endDate: '2026-12-15',
  payDate: '2026-12-20',
  attendanceStatus: 'OPEN',
  approvedBy: null,
  approvedAt: null,
  version: 1,
};

export const APPROVED_PERIOD: Period = {
  ...PERIOD,
  id: '0190a0b0-0000-7000-8000-000000000ba2',
  code: '2026-11B',
  startDate: '2026-11-16',
  endDate: '2026-11-30',
  payDate: null,
  attendanceStatus: 'APPROVED',
  approvedBy: OTHER_ID,
  approvedAt: '2026-12-01T01:00:00.000Z',
};
