/** DTR (daily time record) import constants. Task 7 adds the field definitions. */

export const DTR_FORMATS = ['A', 'B'] as const;
export type DtrFormat = (typeof DTR_FORMATS)[number];

/** Validation issue codes for DTR import rows (doc 08 §6-7). */
export const DTR_ISSUE_CODES = [
  'UNKNOWN_EMPLOYEE',
  'EMPLOYEE_SEPARATED',
  'INVALID_DATETIME',
  'AMBIGUOUS_DATE',
  'INVALID_TIME',
  'TIME_OUT_BEFORE_IN',
  'OUT_OF_RANGE',
  'PERIOD_LOCKED',
  'DUPLICATE_IN_FILE',
  'ALREADY_IMPORTED',
  'INVALID_LOG_TYPE',
  'PADDED',
  'NUMERIC_EMPLOYEE_NO',
  'MISSING_TYPE',
] as const;
export type DtrIssueCode = (typeof DTR_ISSUE_CODES)[number];

/** A mappable DTR import column; `aliases[0]` is the template label (doc 08 §2.2-2.3). */
export interface DtrImportField<K extends string = string> {
  key: K;
  label: string;
  aliases: string[];
  required: boolean;
}

const field = <K extends string>(
  key: K,
  label: string,
  required: boolean,
  aliases: string[] = [],
): DtrImportField<K> => ({ key, label, aliases: [label, ...aliases], required });

const EMPLOYEE_NO_ALIASES = [
  'Emp No',
  'Employee ID',
  'ID No.',
  'AC-No.',
  'User ID',
  'Employee No',
  'Emp ID',
];

/** Format A: one row per raw biometric punch. */
export const DTR_RAW_FIELDS = [
  field('employeeNo', 'Employee Number', true, EMPLOYEE_NO_ALIASES),
  field('timestamp', 'Timestamp', true, [
    'Date/Time',
    'Punch Time',
    'Check Time',
    'DateTime',
    'Date Time',
    'Time',
  ]),
  field('logType', 'Log Type', false, ['State', 'In/Out', 'Punch Type', 'Check Type', 'Type']),
  field('deviceId', 'Device ID', false, ['Device', 'Device No', 'Machine No', 'Terminal']),
] as const;
export type DtrRawFieldKey = (typeof DTR_RAW_FIELDS)[number]['key'];

/** Format B: one row per employee per day with the times already paired. */
export const DTR_DAILY_FIELDS = [
  field('employeeNo', 'Employee Number', true, EMPLOYEE_NO_ALIASES),
  field('date', 'Date', true, ['Work Date', 'Day', 'DTR Date']),
  field('timeIn', 'Time In', true, ['Clock In', 'In', 'Time-In', 'Check In']),
  field('timeOut', 'Time Out', true, ['Clock Out', 'Out', 'Time-Out', 'Check Out']),
  field('breakMinutes', 'Break Minutes', false, ['Break', 'Break (min)', 'Break Mins']),
  field('remarks', 'Remarks', false, ['Remark', 'Notes', 'Note']),
] as const;
export type DtrDailyFieldKey = (typeof DTR_DAILY_FIELDS)[number]['key'];

export type DtrFieldKey = DtrRawFieldKey | DtrDailyFieldKey;

export const DTR_FIELDS_BY_FORMAT = {
  A: DTR_RAW_FIELDS,
  B: DTR_DAILY_FIELDS,
} as const;

/** Alias matches a row needs to count as a DTR header (the employee import needs 3). */
export const DTR_MIN_HEADER_MATCHES = 2;

/** Template file names (doc 08 §2.2-2.3). */
export const DTR_TEMPLATE_FILE_NAMES = {
  A: 'careview-dtr-raw-template.xlsx',
  B: 'careview-dtr-daily-template.xlsx',
} as const satisfies Record<DtrFormat, string>;
