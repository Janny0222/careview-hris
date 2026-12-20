import type { QueryInterface } from 'sequelize';

/** Frozen literals: a migration must not drift when the live constants do. */
const HOLIDAY_TYPES = ['REGULAR', 'SPECIAL_NON_WORKING', 'SPECIAL_WORKING', 'LOCAL', 'COMPANY'];
const PAY_RULE_STATUSES = ['DRAFT', 'ACTIVE', 'RETIRED'];
const LATE_MODES = ['FROM_START', 'BEYOND_GRACE'];
const ROUNDING_MODES = ['EXACT', 'BLOCK'];
const literals = (values: string[]) => values.map((v) => `'${v}'`).join(', ');

/**
 * Row version for optimistic concurrency is `row_version`: `version` is the policy / rule
 * version number on two of the tables, so the audit columns here do not use that name.
 */
const AUDIT_COLS = `
    row_version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid NULL,
    updated_by uuid NULL`;

/**
 * Holiday pay multipliers from doc 07 section 5 (Labor Code Arts. 87, 93, 94, 86; DOLE holiday
 * advisories). They are DRAFT data, NOT VALIDATED, and no code path reads them in Phase 4.
 * `notWorked` is null where the day is unpaid when not worked; `ndPremium` is the +10% night
 * differential on the hourly rate applicable on that hour.
 */
const DRAFT_RULES = {
  ORDINARY: { worked: '1.00', notWorked: null, ot: '1.25', ndPremium: '0.10' },
  REST_DAY: { worked: '1.30', notWorked: null, ot: '1.69', ndPremium: '0.10' },
  SPECIAL_NON_WORKING: { worked: '1.30', notWorked: null, ot: '1.69', ndPremium: '0.10' },
  SPECIAL_NON_WORKING_REST_DAY: { worked: '1.50', notWorked: null, ot: '1.95', ndPremium: '0.10' },
  REGULAR: { worked: '2.00', notWorked: '1.00', ot: '2.60', ndPremium: '0.10' },
  REGULAR_REST_DAY: { worked: '2.60', notWorked: '1.00', ot: '3.38', ndPremium: '0.10' },
  DOUBLE_REGULAR: { worked: '3.00', notWorked: '2.00', ot: '3.90', ndPremium: '0.10' },
  DOUBLE_REGULAR_REST_DAY: { worked: '3.90', notWorked: '2.00', ot: '5.07', ndPremium: '0.10' },
  SPECIAL_WORKING: { worked: '1.00', notWorked: null, ot: '1.25', ndPremium: '0.10' },
};
const DRAFT_SOURCE = 'Labor Code Arts. 87, 93, 94, 86; DOLE holiday advisories — NOT VALIDATED';

/**
 * Seeds attendance policy v1 (active, neutral defaults, Decision 6) and one DRAFT holiday pay
 * rule (Decision 7). Idempotent; also replayed by the test helper `resetAttendanceConfig`.
 * Nothing is ever seeded as an active pay rule.
 */
export async function seedAttendanceConfig(qi: QueryInterface): Promise<void> {
  const sql = qi.sequelize;
  await sql.query(
    `INSERT INTO attendance_policies
       (version, label, valid_from, valid_to, grace_minutes, late_mode, late_rounding,
        undertime_rounding, duplicate_scan_seconds, min_ot_minutes, attribution_tolerance_minutes,
        ot_tail_minutes, nd_start, nd_end, normal_day_minutes, activated_by, activated_at)
     VALUES (1, :label, '2000-01-01', NULL, 0, 'FROM_START', '{"mode":"EXACT"}'::jsonb,
        '{"mode":"EXACT"}'::jsonb, 60, 30, 240, 480, '22:00', '06:00', 480, NULL, now())
     ON CONFLICT DO NOTHING`,
    { replacements: { label: 'Default — pending HR confirmation (questionnaire §3)' } },
  );
  await sql.query(
    `INSERT INTO holiday_pay_rules
       (version, status, valid_from, valid_to, rules, source_reference, created_by)
     VALUES (1, 'DRAFT', '2000-01-01', NULL, CAST(:rules AS jsonb), :source, NULL)
     ON CONFLICT DO NOTHING`,
    { replacements: { rules: JSON.stringify(DRAFT_RULES), source: DRAFT_SOURCE } },
  );
}

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('CREATE EXTENSION IF NOT EXISTS btree_gist');

  await sql(`CREATE TABLE holidays (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    "date" date NOT NULL,
    name text NOT NULL,
    holiday_type text NOT NULL,
    branch_id uuid NULL REFERENCES branches(id),
    source_reference text NULL,${AUDIT_COLS},
    CONSTRAINT holidays_name_ck CHECK (char_length(name) BETWEEN 1 AND 200),
    CONSTRAINT holidays_type_ck CHECK (holiday_type IN (${literals(HOLIDAY_TYPES)})),
    CONSTRAINT holidays_branch_ck CHECK ((holiday_type = 'LOCAL') = (branch_id IS NOT NULL)),
    CONSTRAINT holidays_source_ck CHECK (
      holiday_type NOT IN ('REGULAR', 'SPECIAL_NON_WORKING', 'SPECIAL_WORKING')
      OR char_length(btrim(coalesce(source_reference, ''))) > 0),
    CONSTRAINT holidays_source_len_ck CHECK (
      source_reference IS NULL OR char_length(source_reference) <= 500),
    CONSTRAINT holidays_date_branch_name_uq UNIQUE NULLS NOT DISTINCT ("date", branch_id, name)
  )`);
  await sql('CREATE INDEX holidays_date_idx ON holidays ("date")');
  await sql('CREATE INDEX holidays_branch_idx ON holidays (branch_id) WHERE branch_id IS NOT NULL');

  // Only activated versions take part in the exclusion, so drafts can overlap freely.
  await sql(`CREATE TABLE attendance_policies (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    version integer NOT NULL,
    label text NOT NULL,
    valid_from date NOT NULL,
    valid_to date NULL,
    grace_minutes smallint NOT NULL,
    late_mode text NOT NULL,
    late_rounding jsonb NOT NULL,
    undertime_rounding jsonb NOT NULL,
    duplicate_scan_seconds smallint NOT NULL,
    min_ot_minutes smallint NOT NULL,
    attribution_tolerance_minutes smallint NOT NULL,
    ot_tail_minutes smallint NOT NULL,
    nd_start time NOT NULL,
    nd_end time NOT NULL,
    normal_day_minutes smallint NOT NULL,
    activated_by uuid NULL,
    activated_at timestamptz NULL,${AUDIT_COLS},
    CONSTRAINT attendance_policies_version_uq UNIQUE (version),
    CONSTRAINT attendance_policies_label_ck CHECK (char_length(label) BETWEEN 1 AND 200),
    CONSTRAINT attendance_policies_range_ck CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT attendance_policies_grace_ck CHECK (grace_minutes BETWEEN 0 AND 120),
    CONSTRAINT attendance_policies_late_mode_ck CHECK (late_mode IN (${literals(LATE_MODES)})),
    CONSTRAINT attendance_policies_late_rounding_ck CHECK (
      late_rounding->>'mode' IN (${literals(ROUNDING_MODES)})),
    CONSTRAINT attendance_policies_undertime_rounding_ck CHECK (
      undertime_rounding->>'mode' IN (${literals(ROUNDING_MODES)})),
    CONSTRAINT attendance_policies_dup_ck CHECK (duplicate_scan_seconds BETWEEN 0 AND 600),
    CONSTRAINT attendance_policies_min_ot_ck CHECK (min_ot_minutes BETWEEN 0 AND 240),
    CONSTRAINT attendance_policies_tolerance_ck CHECK (
      attribution_tolerance_minutes BETWEEN 30 AND 480),
    CONSTRAINT attendance_policies_ot_tail_ck CHECK (ot_tail_minutes BETWEEN 0 AND 960),
    CONSTRAINT attendance_policies_normal_day_ck CHECK (normal_day_minutes BETWEEN 60 AND 720),
    CONSTRAINT attendance_policies_no_overlap EXCLUDE USING gist (
      daterange(valid_from, valid_to, '[]') WITH &&) WHERE (activated_at IS NOT NULL)
  )`);

  await sql(`CREATE TABLE holiday_pay_rules (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    version integer NOT NULL,
    status text NOT NULL DEFAULT 'DRAFT',
    valid_from date NOT NULL,
    valid_to date NULL,
    rules jsonb NOT NULL,
    source_reference text NOT NULL,
    activated_by uuid NULL,
    activated_at timestamptz NULL,${AUDIT_COLS},
    CONSTRAINT holiday_pay_rules_version_uq UNIQUE (version),
    CONSTRAINT holiday_pay_rules_status_ck CHECK (status IN (${literals(PAY_RULE_STATUSES)})),
    CONSTRAINT holiday_pay_rules_range_ck CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT holiday_pay_rules_source_ck CHECK (char_length(source_reference) BETWEEN 1 AND 500),
    CONSTRAINT holiday_pay_rules_no_overlap EXCLUDE USING gist (
      daterange(valid_from, valid_to, '[]') WITH &&) WHERE (status = 'ACTIVE')
  )`);

  await seedAttendanceConfig(qi);
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('DROP TABLE IF EXISTS holiday_pay_rules');
  await sql('DROP TABLE IF EXISTS attendance_policies');
  await sql('DROP TABLE IF EXISTS holidays');
}
