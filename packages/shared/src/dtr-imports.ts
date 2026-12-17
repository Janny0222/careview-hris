/** DTR (daily time record) import constants. */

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
  /** Format B: the day was imported before with different times or break (F12). */
  'SUMMARY_CHANGED',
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

/** Mapping profile kind of each DTR format (`import_mapping_profiles.kind`). */
export const DTR_PROFILE_KINDS = { A: 'DTR_A', B: 'DTR_B' } as const satisfies Record<
  DtrFormat,
  string
>;
export type DtrProfileKind = (typeof DTR_PROFILE_KINDS)[DtrFormat];

/** The device id of the logs a Format B (daily summary) row becomes (Decision 14). */
export const DTR_SUMMARY_DEVICE_ID = 'SUMMARY';

/**
 * Row counts of a validated DTR batch. `unknownEmployee` rows are INVALID and counted in
 * `invalid` too; `alreadyImported` rows are WARNING (skipped at commit) and counted in
 * `warning` too.
 *
 * Once the commit has run, the row counts are recounted (a row on a date locked after validation
 * became INVALID PERIOD_LOCKED) and `inserted` and `alreadyImported` count logs, not rows:
 * `inserted` logs this batch stored, `alreadyImported` logs of its committed rows whose
 * idempotency key was already stored (skipped, Decision 15).
 */
export interface DtrImportStats {
  total: number;
  valid: number;
  warning: number;
  invalid: number;
  duplicate: number;
  unknownEmployee: number;
  alreadyImported: number;
  /** Set by the commit: logs inserted. */
  inserted?: number;
}

/** A day of the import preview calendar strip (doc 08 §8). */
export const DTR_PREVIEW_DAY_STATUSES = [
  'complete',
  'incomplete',
  'missing',
  'rest',
  'holiday',
] as const;
export type DtrPreviewDayStatus = (typeof DTR_PREVIEW_DAY_STATUSES)[number];
