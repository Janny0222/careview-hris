import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import type {
  HolidayDto,
  HolidayRefDto,
  PayRuleDto,
  PayRuleStatus,
  PolicyDto,
} from './holidays.models.ts';

type Row = Record<string, unknown>;

/** The previous open-ended version an activation closed. */
export interface ClosedVersion {
  id: string;
  version: number;
  validTo: string;
}

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});
const lockClause = (lock: boolean) => (lock ? ' FOR UPDATE' : '');
const day = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;
const time = (col: string) => `to_char(${col}, 'HH24:MI')`;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * `SET` list for a conditional update: only the keys present in `changes`, mapped to columns.
 * `params` is filled with the values (so they stay bound parameters).
 */
function setList(
  columns: Record<string, string>,
  changes: Record<string, unknown>,
  params: Record<string, unknown>,
  jsonKeys: readonly string[] = [],
): string[] {
  const sets: string[] = [];
  for (const [key, col] of Object.entries(columns)) {
    const value = changes[key];
    if (value === undefined) continue;
    if (jsonKeys.includes(key)) {
      sets.push(`${col} = CAST(:${key} AS jsonb)`);
      params[key] = JSON.stringify(value);
    } else {
      sets.push(`${col} = :${key}`);
      params[key] = value;
    }
  }
  return sets;
}

// ---- holidays ---------------------------------------------------------------------------------

const HOLIDAY_SELECT = `id, ${day('"date"')} AS date, name, holiday_type AS "holidayType",
  branch_id AS "branchId", source_reference AS "sourceReference", row_version AS version`;

export interface HolidayFields {
  date: string;
  name: string;
  holidayType: string;
  branchId: string | null;
  sourceReference: string | null;
}

const HOLIDAY_COLUMNS = {
  date: '"date"',
  name: 'name',
  branchId: 'branch_id',
  sourceReference: 'source_reference',
};

export const holidaysRepository = {
  async list(f: {
    from?: string | undefined;
    to?: string | undefined;
    branchId?: string | undefined;
    holidayType?: string | undefined;
  }): Promise<HolidayDto[]> {
    const where: string[] = [];
    const replacements: Record<string, unknown> = {};
    if (f.from) {
      where.push('"date" >= CAST(:from AS date)');
      replacements.from = f.from;
    }
    if (f.to) {
      where.push('"date" <= CAST(:to AS date)');
      replacements.to = f.to;
    }
    if (f.branchId) {
      where.push('(branch_id IS NULL OR branch_id = :branchId)');
      replacements.branchId = f.branchId;
    }
    if (f.holidayType) {
      where.push('holiday_type = :holidayType');
      replacements.holidayType = f.holidayType;
    }
    return sequelize.query<HolidayDto>(
      `SELECT ${HOLIDAY_SELECT} FROM holidays ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY "date", name, id`,
      { replacements, type: QueryTypes.SELECT },
    );
  },

  async get(id: string, t?: Transaction, lock = false): Promise<HolidayDto | null> {
    const rows = await sequelize.query<HolidayDto>(
      `SELECT ${HOLIDAY_SELECT} FROM holidays WHERE id = :id${lockClause(lock)}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ?? null;
  },

  async insert(values: HolidayFields, actorId: string, t: Transaction): Promise<HolidayDto> {
    const rows = await sequelize.query<HolidayDto>(
      `INSERT INTO holidays ("date", name, holiday_type, branch_id, source_reference,
         created_by, updated_by)
       VALUES (:date, :name, :holidayType, :branchId, :sourceReference, :actorId, :actorId)
       RETURNING ${HOLIDAY_SELECT}`,
      { replacements: { ...values, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]!;
  },

  /** Conditional update: null when the stored row version is not `version`. */
  async update(
    id: string,
    version: number,
    changes: Partial<Omit<HolidayFields, 'holidayType'>>,
    actorId: string,
    t: Transaction,
  ): Promise<HolidayDto | null> {
    const params: Record<string, unknown> = { id, version, actorId };
    const sets = setList(HOLIDAY_COLUMNS, changes, params);
    const rows = await sequelize.query<HolidayDto>(
      `UPDATE holidays SET ${sets.join(', ')}, row_version = row_version + 1,
         updated_at = now(), updated_by = :actorId
       WHERE id = :id AND row_version = :version RETURNING ${HOLIDAY_SELECT}`,
      { replacements: params, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ?? null;
  },

  async delete(id: string, t: Transaction): Promise<void> {
    await sequelize.query('DELETE FROM holidays WHERE id = :id', {
      replacements: { id },
      transaction: t,
    });
  },

  /**
   * Holidays on `[from, to]`. With `branchIds`: national rows plus LOCAL rows of those branches;
   * without: every row, whatever its branch.
   */
  async forRange(
    from: string,
    to: string,
    branchIds?: readonly string[],
  ): Promise<HolidayRefDto[]> {
    const branchFilter = branchIds
      ? branchIds.length > 0
        ? 'AND (branch_id IS NULL OR branch_id IN (:branchIds))'
        : 'AND branch_id IS NULL'
      : '';
    return sequelize.query<HolidayRefDto>(
      `SELECT id, ${day('"date"')} AS date, name, holiday_type AS "holidayType",
         branch_id AS "branchId"
       FROM holidays
       WHERE "date" BETWEEN CAST(:from AS date) AND CAST(:to AS date) ${branchFilter}
       ORDER BY "date", name, id`,
      { replacements: { from, to, branchIds: [...(branchIds ?? [])] }, type: QueryTypes.SELECT },
    );
  },
};
export type HolidaysRepository = typeof holidaysRepository;

// ---- attendance policies ----------------------------------------------------------------------

const POLICY_SELECT = `id, version, label, ${day('valid_from')} AS "validFrom",
  ${day('valid_to')} AS "validTo", grace_minutes AS "graceMinutes", late_mode AS "lateMode",
  late_rounding AS "lateRounding", undertime_rounding AS "undertimeRounding",
  duplicate_scan_seconds AS "duplicateScanSeconds", min_ot_minutes AS "minOtMinutes",
  attribution_tolerance_minutes AS "attributionToleranceMinutes",
  ot_tail_minutes AS "otTailMinutes", ${time('nd_start')} AS "ndStart",
  ${time('nd_end')} AS "ndEnd", normal_day_minutes AS "normalDayMinutes",
  (activated_at IS NOT NULL) AS active, activated_by AS "activatedBy",
  activated_at AS "activatedAtRaw", row_version AS "rowVersion"`;

function toPolicy(row: Row): PolicyDto {
  const { activatedAtRaw, ...rest } = row;
  return { ...rest, activatedAt: iso(activatedAtRaw as Date | null) } as unknown as PolicyDto;
}

export interface PolicyFields {
  label: string;
  validFrom: string;
  validTo: string | null;
  graceMinutes: number;
  lateMode: string;
  lateRounding: unknown;
  undertimeRounding: unknown;
  duplicateScanSeconds: number;
  minOtMinutes: number;
  attributionToleranceMinutes: number;
  otTailMinutes: number;
  ndStart: string;
  ndEnd: string;
  normalDayMinutes: number;
}

const POLICY_COLUMNS = {
  label: 'label',
  validFrom: 'valid_from',
  validTo: 'valid_to',
  graceMinutes: 'grace_minutes',
  lateMode: 'late_mode',
  lateRounding: 'late_rounding',
  undertimeRounding: 'undertime_rounding',
  duplicateScanSeconds: 'duplicate_scan_seconds',
  minOtMinutes: 'min_ot_minutes',
  attributionToleranceMinutes: 'attribution_tolerance_minutes',
  otTailMinutes: 'ot_tail_minutes',
  ndStart: 'nd_start',
  ndEnd: 'nd_end',
  normalDayMinutes: 'normal_day_minutes',
};
const POLICY_JSON = ['lateRounding', 'undertimeRounding'] as const;

export const policiesRepository = {
  async list(): Promise<PolicyDto[]> {
    const rows = await sequelize.query<Row>(
      `SELECT ${POLICY_SELECT} FROM attendance_policies ORDER BY version DESC`,
      { type: QueryTypes.SELECT },
    );
    return rows.map(toPolicy);
  },

  async get(id: string, t?: Transaction, lock = false): Promise<PolicyDto | null> {
    const rows = await sequelize.query<Row>(
      `SELECT ${POLICY_SELECT} FROM attendance_policies WHERE id = :id${lockClause(lock)}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ? toPolicy(rows[0]) : null;
  },

  /** Serialises version numbering: held until the transaction ends. */
  async lockNumbering(t: Transaction): Promise<void> {
    await sequelize.query("SELECT pg_advisory_xact_lock(hashtext('attendance_policies.version'))", {
      transaction: t,
    });
  },

  async insert(values: PolicyFields, actorId: string, t: Transaction): Promise<PolicyDto> {
    const rows = await sequelize.query<Row>(
      `INSERT INTO attendance_policies
         (version, label, valid_from, valid_to, grace_minutes, late_mode, late_rounding,
          undertime_rounding, duplicate_scan_seconds, min_ot_minutes,
          attribution_tolerance_minutes, ot_tail_minutes, nd_start, nd_end, normal_day_minutes,
          created_by, updated_by)
       VALUES ((SELECT coalesce(max(version), 0) + 1 FROM attendance_policies), :label,
          :validFrom, :validTo, :graceMinutes, :lateMode, CAST(:lateRounding AS jsonb),
          CAST(:undertimeRounding AS jsonb), :duplicateScanSeconds, :minOtMinutes,
          :attributionToleranceMinutes, :otTailMinutes, :ndStart, :ndEnd, :normalDayMinutes,
          :actorId, :actorId)
       RETURNING ${POLICY_SELECT}`,
      {
        replacements: {
          ...values,
          lateRounding: JSON.stringify(values.lateRounding),
          undertimeRounding: JSON.stringify(values.undertimeRounding),
          actorId,
        },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    return toPolicy(rows[0]!);
  },

  /** Conditional update of a version that is not yet active; null on a stale row version. */
  async update(
    id: string,
    version: number,
    changes: Partial<PolicyFields>,
    actorId: string,
    t: Transaction,
  ): Promise<PolicyDto | null> {
    const params: Record<string, unknown> = { id, version, actorId };
    const sets = setList(POLICY_COLUMNS, changes, params, POLICY_JSON);
    const rows = await sequelize.query<Row>(
      `UPDATE attendance_policies SET ${sets.join(', ')}, row_version = row_version + 1,
         updated_at = now(), updated_by = :actorId
       WHERE id = :id AND row_version = :version AND activated_at IS NULL
       RETURNING ${POLICY_SELECT}`,
      { replacements: params, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ? toPolicy(rows[0]) : null;
  },

  /**
   * Closes the activated, open-ended version that starts before `validFrom` so the new one can
   * take over (`valid_to = validFrom - 1`). Returns the version closed, if any.
   */
  async closeOpenEnded(
    validFrom: string,
    actorId: string,
    t: Transaction,
  ): Promise<ClosedVersion | null> {
    const rows = await sequelize.query<ClosedVersion>(
      `UPDATE attendance_policies SET valid_to = CAST(:validFrom AS date) - 1,
         row_version = row_version + 1, updated_at = now(), updated_by = :actorId
       WHERE activated_at IS NOT NULL AND valid_to IS NULL AND valid_from < CAST(:validFrom AS date)
       RETURNING id, version, to_char(valid_to, 'YYYY-MM-DD') AS "validTo"`,
      { replacements: { validFrom, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ?? null;
  },

  async activate(id: string, actorId: string, t: Transaction): Promise<PolicyDto> {
    const rows = await sequelize.query<Row>(
      `UPDATE attendance_policies SET activated_at = now(), activated_by = :actorId,
         row_version = row_version + 1, updated_at = now(), updated_by = :actorId
       WHERE id = :id RETURNING ${POLICY_SELECT}`,
      { replacements: { id, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return toPolicy(rows[0]!);
  },

  /** Activated versions whose dates touch `[from, to]`, oldest first. */
  async activeInRange(from: string, to: string, t?: Transaction): Promise<PolicyDto[]> {
    const rows = await sequelize.query<Row>(
      `SELECT ${POLICY_SELECT} FROM attendance_policies
       WHERE activated_at IS NOT NULL AND valid_from <= CAST(:to AS date)
         AND (valid_to IS NULL OR valid_to >= CAST(:from AS date))
       ORDER BY valid_from`,
      { replacements: { from, to }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows.map(toPolicy);
  },
};
export type PoliciesRepository = typeof policiesRepository;

// ---- holiday pay rules ------------------------------------------------------------------------

const RULE_SELECT = `id, version, status, ${day('valid_from')} AS "validFrom",
  ${day('valid_to')} AS "validTo", rules, source_reference AS "sourceReference",
  created_by AS "createdBy", editor_ids AS "editorIds", activated_by AS "activatedBy", activated_at AS "activatedAtRaw",
  row_version AS "rowVersion"`;

function toRule(row: Row): PayRuleDto {
  const { activatedAtRaw, ...rest } = row;
  return { ...rest, activatedAt: iso(activatedAtRaw as Date | null) } as unknown as PayRuleDto;
}

export interface PayRuleFields {
  validFrom: string;
  validTo: string | null;
  rules: unknown;
  sourceReference: string;
}

const RULE_COLUMNS = {
  validFrom: 'valid_from',
  validTo: 'valid_to',
  rules: 'rules',
  sourceReference: 'source_reference',
};

export const payRulesRepository = {
  async list(status?: PayRuleStatus): Promise<PayRuleDto[]> {
    const rows = await sequelize.query<Row>(
      `SELECT ${RULE_SELECT} FROM holiday_pay_rules ${status ? 'WHERE status = :status' : ''}
       ORDER BY version DESC`,
      { replacements: status ? { status } : {}, type: QueryTypes.SELECT },
    );
    return rows.map(toRule);
  },

  async get(id: string, t?: Transaction, lock = false): Promise<PayRuleDto | null> {
    const rows = await sequelize.query<Row>(
      `SELECT ${RULE_SELECT} FROM holiday_pay_rules WHERE id = :id${lockClause(lock)}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ? toRule(rows[0]) : null;
  },

  async lockNumbering(t: Transaction): Promise<void> {
    await sequelize.query("SELECT pg_advisory_xact_lock(hashtext('holiday_pay_rules.version'))", {
      transaction: t,
    });
  },

  async insert(values: PayRuleFields, actorId: string, t: Transaction): Promise<PayRuleDto> {
    const rows = await sequelize.query<Row>(
      `INSERT INTO holiday_pay_rules
         (version, status, valid_from, valid_to, rules, source_reference, created_by, updated_by,
          editor_ids)
       VALUES ((SELECT coalesce(max(version), 0) + 1 FROM holiday_pay_rules), 'DRAFT', :validFrom,
          :validTo, CAST(:rules AS jsonb), :sourceReference, :actorId, :actorId,
          ARRAY[CAST(:actorId AS uuid)])
       RETURNING ${RULE_SELECT}`,
      {
        replacements: { ...values, rules: JSON.stringify(values.rules), actorId },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    return toRule(rows[0]!);
  },

  /** Conditional update of a DRAFT; null on a stale row version or when it is no longer a draft. */
  async update(
    id: string,
    version: number,
    changes: Partial<PayRuleFields>,
    actorId: string,
    t: Transaction,
  ): Promise<PayRuleDto | null> {
    const params: Record<string, unknown> = { id, version, actorId };
    const sets = setList(RULE_COLUMNS, changes, params, ['rules']);
    const rows = await sequelize.query<Row>(
      `UPDATE holiday_pay_rules SET ${sets.join(', ')}, row_version = row_version + 1,
         updated_at = now(), updated_by = :actorId,
         editor_ids = CASE WHEN CAST(:actorId AS uuid) = ANY(editor_ids) THEN editor_ids
           ELSE array_append(editor_ids, CAST(:actorId AS uuid)) END
       WHERE id = :id AND row_version = :version AND status = 'DRAFT'
       RETURNING ${RULE_SELECT}`,
      { replacements: params, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ? toRule(rows[0]) : null;
  },

  /** Closes the ACTIVE open-ended version that starts before `validFrom`. */
  async closeOpenEnded(
    validFrom: string,
    actorId: string,
    t: Transaction,
  ): Promise<ClosedVersion | null> {
    const rows = await sequelize.query<ClosedVersion>(
      `UPDATE holiday_pay_rules SET valid_to = CAST(:validFrom AS date) - 1,
         row_version = row_version + 1, updated_at = now(), updated_by = :actorId
       WHERE status = 'ACTIVE' AND valid_to IS NULL AND valid_from < CAST(:validFrom AS date)
       RETURNING id, version, to_char(valid_to, 'YYYY-MM-DD') AS "validTo"`,
      { replacements: { validFrom, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0] ?? null;
  },

  async activate(
    id: string,
    sourceReference: string,
    actorId: string,
    t: Transaction,
  ): Promise<PayRuleDto> {
    const rows = await sequelize.query<Row>(
      `UPDATE holiday_pay_rules SET status = 'ACTIVE', source_reference = :sourceReference,
         activated_at = now(), activated_by = :actorId, row_version = row_version + 1,
         updated_at = now(), updated_by = :actorId
       WHERE id = :id RETURNING ${RULE_SELECT}`,
      { replacements: { id, sourceReference, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return toRule(rows[0]!);
  },

  async retire(id: string, actorId: string, t: Transaction): Promise<PayRuleDto> {
    const rows = await sequelize.query<Row>(
      `UPDATE holiday_pay_rules SET status = 'RETIRED', row_version = row_version + 1,
         updated_at = now(), updated_by = :actorId
       WHERE id = :id RETURNING ${RULE_SELECT}`,
      { replacements: { id, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return toRule(rows[0]!);
  },
};
export type PayRulesRepository = typeof payRulesRepository;
