import type { QueryInterface } from 'sequelize';

/** Frozen literals: a migration must not drift when the live constants do. */
const FLAGS_0022 = [
  'PRESENT',
  'LATE',
  'UNDERTIME',
  'OVERBREAK',
  'INCOMPLETE',
  'SEQUENCE_ERROR',
  'NO_LOGS',
  'INFERRED_TYPES',
  'STRAY_LOG',
  'NO_SCHEDULE',
  'REST_DAY',
  'REST_DAY_WORKED',
  'HOLIDAY',
  'OT_UNAPPROVED',
  'ABSENT',
  'EXCUSED',
  'ACCEPTED',
  'OT_ACCEPTED',
];
const FLAGS = [...FLAGS_0022, 'AMBIGUOUS_ATTRIBUTION'];
const literals = (values: string[]) => values.map((v) => `'${v}'`).join(', ');

const constraint = (flags: string[]) =>
  `ALTER TABLE daily_attendance_records ADD CONSTRAINT daily_attendance_records_flags_ck
   CHECK (flags <@ ARRAY[${literals(flags)}]::text[])`;

/**
 * Phase 4 final review I3: a day whose untyped logs may be rest-day work after a night shift is
 * flagged AMBIGUOUS_ATTRIBUTION (PENDING_REVIEW), so the flags CHECK gains that flag.
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql(
    `ALTER TABLE daily_attendance_records DROP CONSTRAINT daily_attendance_records_flags_ck`,
  );
  await sql(constraint(FLAGS));
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql(
    `ALTER TABLE daily_attendance_records DROP CONSTRAINT daily_attendance_records_flags_ck`,
  );
  await sql(`UPDATE daily_attendance_records
    SET flags = array_remove(flags, 'AMBIGUOUS_ATTRIBUTION')
    WHERE 'AMBIGUOUS_ATTRIBUTION' = ANY(flags)`);
  await sql(constraint(FLAGS_0022));
}
