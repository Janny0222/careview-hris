import {
  GOV_ID_TYPES,
  type AuditAction,
  type EmployeeStatus,
  type GovIdType,
  type ImportSensitiveGroup,
  type PermissionKey,
  type SalaryType,
} from '@careview/shared';
import {
  compileEmployeeNumberPattern,
  type ArchiveEmployeeInput,
  type BankAccountInput,
  type CreateEmployeeInput,
  type EmploymentChangeInput,
  type GovIdsInput,
  type ListEmployeesQuery,
  type RevealInput,
  type SalaryChangeInput,
  type SetGovIdsInput,
  type StatusChangeInput,
  type UpdateEmployeeInput,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { blindIndex, decrypt, encrypt, last4 } from '../../utils/crypto.ts';
import { todayInManila } from '../../utils/dates.ts';
import { attendanceRecompute } from '../attendance/recompute.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import {
  applyDatedChange,
  applyEffectiveChange,
  latestHistoryRow,
  mapEffectiveDateError,
  PRIMARY_BANK_ACCOUNT,
  sameAsLatest,
  type EffectiveChange,
  type HistoryTable,
  type Row,
} from './effective-dating.ts';
import {
  employeesRepository,
  PERSONAL_COLUMNS,
  type EmployeeBase,
  type EmployeeRecord,
  type EmployeesRepository,
  type PersonalField,
} from './employees.repository.ts';
import {
  toHistoryEvents,
  toListRow,
  type EmployeeListItem,
  type HistoryEvent,
} from './serializers.ts';

const notFound = () => new AppError(404, 'NOT_FOUND', 'Employee not found');
const staleVersion = () =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    'The employee was changed by someone else; reload and try again',
  );

const CONFLICT_LABELS: Record<string, string> = {
  employeeNo: 'employee number',
  companyEmail: 'company email',
  sss: 'SSS number',
  philhealth: 'PhilHealth number',
  pagibig: 'Pag-IBIG number',
  tin: 'TIN',
};

/** Maps the database errors an employee write can cause onto API errors. */
export function mapEmployeeWriteError(err: unknown): unknown {
  const parent = (err as { parent?: { code?: string; constraint?: string } } | null)?.parent;
  if (parent?.code === '23505') {
    const c = parent.constraint ?? '';
    const field = c.includes('employee_no')
      ? 'employeeNo'
      : c.includes('company_email')
        ? 'companyEmail'
        : (/^employee_gov_ids_(\w+?)_hash_uq$/.exec(c)?.[1] ?? 'record');
    return new AppError(
      409,
      'CONFLICT',
      `That ${CONFLICT_LABELS[field] ?? 'value'} is already in use`,
      { field },
    );
  }
  if (parent?.code === '23503') {
    return new AppError(400, 'VALIDATION_FAILED', 'A referenced record does not exist');
  }
  return mapEffectiveDateError(err);
}

/** Runs `fn` in a transaction and maps database errors. */
async function inTransaction<T>(fn: (t: Transaction) => Promise<T>): Promise<T> {
  try {
    return await sequelize.transaction(fn);
  } catch (err) {
    throw mapEmployeeWriteError(err);
  }
}

/** Gov-ID columns for the given IDs: null clears one, an omitted key is left alone. */
function govIdColumns(ids: GovIdsInput): Record<string, unknown> {
  const cols: Record<string, unknown> = {};
  for (const t of GOV_ID_TYPES) {
    const digits = ids[t];
    if (digits === undefined) continue;
    cols[`${t}_enc`] = digits === null ? null : encrypt(digits);
    cols[`${t}_last4`] = digits === null ? null : last4(digits);
    cols[`${t}_hash`] = digits === null ? null : blindIndex(`${t}:${digits}`);
  }
  return cols;
}

/** The gov-ID columns of a row, for the audit log (the redactor masks `*_enc` and `*_hash`). */
function govIdSnapshot(row: Row | null): Row | null {
  if (!row) return null;
  return Object.fromEntries(
    GOV_ID_TYPES.flatMap((t) => [`${t}_enc`, `${t}_last4`, `${t}_hash`].map((c) => [c, row[c]])),
  );
}

function pickPersonal(row: EmployeeBase, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, row[k as keyof EmployeeBase]]));
}

const ASSIGNMENT_REFS = [
  ['branchId', 'branches'],
  ['departmentId', 'departments'],
  ['positionId', 'positions'],
  ['costCenterId', 'cost_centers'],
  ['employmentTypeId', 'employment_types'],
] as const;

type AssignmentInput = Pick<
  EmploymentChangeInput,
  'branchId' | 'departmentId' | 'positionId' | 'costCenterId' | 'employmentTypeId'
>;

/** Who and what an import write is recorded under. */
export interface ImportWriteContext {
  actorId: string;
  /** Stamped on salary rows (`import_batch_id`) and used as the audit correlation id. */
  batchId: string;
  /** The batch reason (required when sensitive groups are ticked); recorded on the audits. */
  reason: string | null;
  /** Sensitive groups an update may change; a change to any other group is skipped. */
  sensitiveGroups: ReadonlySet<ImportSensitiveGroup>;
}

/** The personal columns an import carries. */
export type ImportPersonalField =
  | 'lastName'
  | 'firstName'
  | 'middleName'
  | 'suffix'
  | 'birthDate'
  | 'companyEmail'
  | 'personalEmail'
  | 'mobile';

type ImportSalary = { salaryType: SalaryType; baseRate: string; isMinimumWageEarner: boolean };

export interface ImportCreateInput {
  employeeNo: string;
  personal: Partial<Record<ImportPersonalField, string>>;
  dateHired: string;
  employment: AssignmentInput;
  status: EmployeeStatus;
  /** `validFrom` is the Salary Effective Date, else the hire date. */
  salary: ImportSalary & { validFrom: string };
  govIds: Partial<Record<GovIdType, string>>;
}

/**
 * The non-empty cells of an update row (an empty cell never clears). Each dated group is built
 * from its latest history row plus these values, so the commit writes what the preview showed.
 */
export interface ImportUpdateChanges {
  personal: Partial<Record<ImportPersonalField, string>>;
  employment?: { validFrom: string; values: Partial<AssignmentInput> };
  status?: { validFrom: string; status: EmployeeStatus };
  /** `validFrom` null: no Salary Effective Date was given. */
  salary?: { validFrom: string | null; values: Partial<ImportSalary> };
  govIds?: Partial<Record<GovIdType, string>>;
}

export interface ImportUpdateResult {
  /** Something was written. */
  changed: boolean;
  /** How the salary group was applied (null: not written). */
  salary: 'inserted' | 'corrected' | null;
  /** Sensitive groups that would have changed but were not ticked. */
  sensitiveSkipped: ImportSensitiveGroup[];
}

const salaryRequiresDate = () =>
  new AppError(400, 'VALIDATION_FAILED', 'A salary change needs a Salary Effective Date', {
    field: 'salaryEffectiveDate',
  });

/** Tags an effective-date conflict with the import column whose date caused it. */
async function withDateField<T>(field: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError && err.code === 'EFFECTIVE_DATE_CONFLICT') {
      throw new AppError(err.status, err.code, err.message, { field });
    }
    throw err;
  }
}

const employmentColumns = (a: AssignmentInput) => ({
  branch_id: a.branchId,
  department_id: a.departmentId,
  position_id: a.positionId,
  cost_center_id: a.costCenterId ?? null,
  employment_type_id: a.employmentTypeId,
});

export function createEmployeesService(
  repo: EmployeesRepository = employeesRepository,
  audit: AuditService = auditService,
  today: () => string = () => todayInManila(),
) {
  function record(
    action: AuditAction,
    employeeId: string,
    actorId: string,
    meta: RequestMeta,
    transaction: Transaction,
    change: { before?: unknown; after: unknown; reason?: string },
  ) {
    return audit.record(
      {
        action,
        resourceType: 'employee',
        resourceId: employeeId,
        actorUserId: actorId,
        actorIp: meta.ip,
        correlationId: meta.correlationId,
        ...(change.before != null && { before: change.before }),
        after: change.after,
        ...(change.reason !== undefined && { reason: change.reason }),
      },
      { transaction },
    );
  }

  /** Locks a live employee: 404 when missing, 409 when archived. */
  async function lockActive(id: string, t: Transaction): Promise<EmployeeBase> {
    const row = await repo.lock(id, t);
    if (!row) throw notFound();
    if (row.archivedAt) throw new AppError(409, 'INVALID_STATE', 'The employee is archived');
    return row;
  }

  async function assertEmployeeNo(employeeNo: string, t: Transaction): Promise<void> {
    let pattern: RegExp | null;
    try {
      pattern = compileEmployeeNumberPattern(await repo.numberPattern(t));
    } catch {
      throw new AppError(
        422,
        'INVALID_STATE',
        'The employee number pattern setting is not a valid pattern; correct it in Settings',
      );
    }
    if (pattern && !pattern.test(employeeNo)) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'The employee number does not match the required format',
        { field: 'employeeNo' },
      );
    }
  }

  /** Every referenced organization record must exist and be live. */
  async function assertAssignment(a: Partial<AssignmentInput>, prefix: string, t: Transaction) {
    for (const [field, table] of ASSIGNMENT_REFS) {
      const id = a[field];
      if (id == null) continue;
      if (!(await repo.isActive(table, id, t))) {
        throw new AppError(
          400,
          'VALIDATION_FAILED',
          'The selected organization record does not exist or is archived',
          { field: `${prefix}${field}` },
        );
      }
    }
  }

  /**
   * A department/branch move or a status change from `from` changes which schedule, holidays
   * and processing status apply: recompute that employee's unlocked records from then on.
   */
  function recomputeAttendance(
    id: string,
    from: string,
    table: 'employment_history' | 'employee_status_history',
    t: Transaction,
  ): Promise<void> {
    return attendanceRecompute.enqueueForWindow(
      {
        from,
        to: null,
        employeeIds: [id],
        reason: table === 'employment_history' ? 'employment.changed' : 'status.changed',
      },
      t,
    );
  }

  async function get(id: string): Promise<EmployeeRecord> {
    const rec = await repo.findRecord(id, today());
    if (!rec) throw notFound();
    return rec;
  }

  /** One effective-dated change on a live employee, audited as `action(kind)`. */
  async function datedChange(
    actorId: string,
    id: string,
    meta: RequestMeta,
    reason: string,
    apply: (t: Transaction) => Promise<EffectiveChange>,
    actionFor: (kind: 'inserted' | 'corrected') => AuditAction,
    recompute?: { from: string; table: 'employment_history' | 'employee_status_history' },
  ): Promise<{ record: EmployeeRecord; kind: EffectiveChange['kind'] }> {
    const change = await inTransaction(async (t) => {
      await lockActive(id, t);
      const result = await apply(t);
      if (result.kind !== 'unchanged') {
        await record(actionFor(result.kind), id, actorId, meta, t, {
          before: result.before,
          after: result.after,
          reason,
        });
        if (recompute) await recomputeAttendance(id, recompute.from, recompute.table, t);
      }
      return result;
    });
    return { record: await get(id), kind: change.kind };
  }

  /**
   * Creates an employee from an import row inside `t` (the caller's savepoint): the employee,
   * gov IDs, and employment and status rows from the hire date, and the salary row from its
   * effective date (`source 'IMPORT'`). Audited as employee.created. Returns the new id.
   */
  async function createFromImport(
    input: ImportCreateInput,
    ctx: ImportWriteContext,
    t: Transaction,
  ): Promise<string> {
    const meta: RequestMeta = { correlationId: ctx.batchId };
    // Validation resolved the codes; a record archived since then must not be assigned.
    await assertAssignment(input.employment, '', t);
    const columns: Record<string, unknown> = {
      employee_no: input.employeeNo,
      date_hired: input.dateHired,
    };
    for (const [key, value] of Object.entries(input.personal)) {
      columns[PERSONAL_COLUMNS[key as ImportPersonalField]] = value;
    }
    const employee = await repo.insert(columns, ctx.actorId, t);
    const apply = (table: HistoryTable, from: string, values: Record<string, unknown>) =>
      applyEffectiveChange(table, employee.id, from, values, t, ctx.actorId);
    const employment = await apply(
      'employment_history',
      input.dateHired,
      employmentColumns(input.employment),
    );
    const status = await apply('employee_status_history', input.dateHired, {
      status: input.status,
    });
    const salary = await apply('salary_history', input.salary.validFrom, {
      salary_type: input.salary.salaryType,
      base_rate: input.salary.baseRate,
      is_minimum_wage_earner: input.salary.isMinimumWageEarner,
      reason: ctx.reason,
      source: 'IMPORT',
      import_batch_id: ctx.batchId,
    });
    const govCols = govIdColumns(input.govIds);
    const govIds =
      Object.keys(govCols).length > 0
        ? await repo.upsertGovIds(employee.id, govCols, ctx.actorId, t)
        : null;
    await record('employee.created', employee.id, ctx.actorId, meta, t, {
      after: {
        employee,
        employment: employment.after,
        status: status.after,
        salary: salary.after,
        govIds: govIdSnapshot(govIds),
      },
      ...(ctx.reason !== null && { reason: ctx.reason }),
    });
    return employee.id;
  }

  /**
   * Applies an import update row inside `t` (the caller's savepoint). Personal fields are always
   * applied. Each dated group is the latest history row plus the row's values, written with
   * {@link applyEffectiveChange} only when it differs from that row; salary, gov IDs and status
   * are written only when their group is ticked, otherwise reported in `sensitiveSkipped`. Each
   * write is audited in `t` with the batch reason.
   */
  async function updateFromImport(
    id: string,
    changes: ImportUpdateChanges,
    ctx: ImportWriteContext,
    t: Transaction,
  ): Promise<ImportUpdateResult> {
    const meta: RequestMeta = { correlationId: ctx.batchId };
    const reason = ctx.reason !== null ? { reason: ctx.reason } : {};
    const result: ImportUpdateResult = { changed: false, salary: null, sensitiveSkipped: [] };
    /** False (and reported) when a sensitive group that would change is not ticked. */
    const allowed = (group: ImportSensitiveGroup) => {
      if (ctx.sensitiveGroups.has(group)) return true;
      result.sensitiveSkipped.push(group);
      return false;
    };
    const before = await lockActive(id, t);

    const personal = Object.fromEntries(
      Object.entries(changes.personal).filter(([key, value]) => {
        const current = before[key as ImportPersonalField];
        // Emails are citext in the database.
        return key.endsWith('Email')
          ? current?.toLowerCase() !== value.toLowerCase()
          : current !== value;
      }),
    );
    if (Object.keys(personal).length > 0) {
      const after = await repo.update(id, before.version, personal, ctx.actorId, t);
      if (!after) throw staleVersion();
      await record('employee.updated', id, ctx.actorId, meta, t, {
        before: pickPersonal(before, Object.keys(personal)),
        after: pickPersonal(after, Object.keys(personal)),
        ...reason,
      });
      result.changed = true;
    }

    /** Latest row + values; written (and audited) only when it differs from the latest row. */
    async function dated(
      table: HistoryTable,
      validFrom: string | null,
      dateField: string,
      values: (latest: Row | null) => Record<string, unknown>,
      group: ImportSensitiveGroup | null,
      actionFor: (kind: 'inserted' | 'corrected') => AuditAction,
    ): Promise<'inserted' | 'corrected' | null> {
      const latest = await latestHistoryRow(table, id, t);
      const merged = values(latest);
      if (sameAsLatest(table, latest, merged)) return null;
      if (group && !allowed(group)) return null;
      if (validFrom === null) throw salaryRequiresDate();
      const change = await withDateField(dateField, () =>
        applyEffectiveChange(table, id, validFrom, merged, t, ctx.actorId),
      );
      if (change.kind === 'unchanged') return null;
      await record(actionFor(change.kind), id, ctx.actorId, meta, t, {
        before: change.before,
        after: change.after,
        ...reason,
      });
      if (table !== 'salary_history') await recomputeAttendance(id, validFrom, table, t);
      result.changed = true;
      return change.kind;
    }

    if (changes.employment) {
      const v = changes.employment.values;
      // Validation resolved the codes to live records; one archived since then fails the row.
      await assertAssignment(v, '', t);
      await dated(
        'employment_history',
        changes.employment.validFrom,
        'effectiveDate',
        (latest) => ({
          branch_id: v.branchId ?? latest?.branch_id,
          department_id: v.departmentId ?? latest?.department_id,
          position_id: v.positionId ?? latest?.position_id,
          cost_center_id: v.costCenterId ?? latest?.cost_center_id ?? null,
          employment_type_id: v.employmentTypeId ?? latest?.employment_type_id,
          change_reason: ctx.reason,
        }),
        null,
        () => 'employment.changed',
      );
    }
    if (changes.status) {
      const { status } = changes.status;
      await dated(
        'employee_status_history',
        changes.status.validFrom,
        'effectiveDate',
        () => ({ status, reason: ctx.reason }),
        'status',
        () => 'status.changed',
      );
    }
    if (changes.salary) {
      const v = changes.salary.values;
      result.salary = await dated(
        'salary_history',
        changes.salary.validFrom,
        'salaryEffectiveDate',
        (latest) => ({
          salary_type: v.salaryType ?? latest?.salary_type,
          base_rate: v.baseRate ?? latest?.base_rate,
          is_minimum_wage_earner: v.isMinimumWageEarner ?? latest?.is_minimum_wage_earner ?? false,
          reason: ctx.reason,
          source: 'IMPORT',
          import_batch_id: ctx.batchId,
        }),
        'salary',
        (kind) => (kind === 'corrected' ? 'salary.corrected' : 'salary.created'),
      );
    }
    if (changes.govIds) {
      const current = await repo.govIds(id, t);
      const changed = Object.fromEntries(
        Object.entries(changes.govIds).filter(
          ([type, digits]) => current?.[`${type}_hash`] !== blindIndex(`${type}:${digits}`),
        ),
      );
      if (Object.keys(changed).length > 0 && allowed('govIds')) {
        const after = await repo.upsertGovIds(id, govIdColumns(changed), ctx.actorId, t);
        await record('gov_ids.changed', id, ctx.actorId, meta, t, {
          before: govIdSnapshot(current),
          after: govIdSnapshot(after),
          ...reason,
        });
        result.changed = true;
      }
    }
    return result;
  }

  return {
    get,
    createFromImport,
    updateFromImport,

    async list(query: ListEmployeesQuery) {
      const { rows, total } = await repo.list(query, today());
      const data: EmployeeListItem[] = rows.map(toListRow);
      return { data, meta: { page: query.page, pageSize: query.pageSize, total } };
    },

    async create(
      actorId: string,
      input: CreateEmployeeInput,
      meta: RequestMeta,
    ): Promise<EmployeeRecord> {
      const id = await inTransaction(async (t) => {
        await assertEmployeeNo(input.employeeNo, t);
        await assertAssignment(input.employment, 'employment.', t);
        const columns: Record<string, unknown> = {
          employee_no: input.employeeNo,
          date_hired: input.dateHired,
        };
        for (const [key, col] of Object.entries(PERSONAL_COLUMNS)) {
          const value = input[key as PersonalField];
          if (value !== undefined) columns[col] = value;
        }
        const employee = await repo.insert(columns, actorId, t);
        const from = input.dateHired;
        const employment = await applyEffectiveChange(
          'employment_history',
          employee.id,
          from,
          employmentColumns(input.employment),
          t,
          actorId,
        );
        const status = await applyEffectiveChange(
          'employee_status_history',
          employee.id,
          from,
          { status: input.status },
          t,
          actorId,
        );
        const salary = await applyEffectiveChange(
          'salary_history',
          employee.id,
          from,
          {
            salary_type: input.salary.salaryType,
            base_rate: input.salary.baseRate,
            is_minimum_wage_earner: input.salary.isMinimumWageEarner,
          },
          t,
          actorId,
        );
        const govCols = input.govIds ? govIdColumns(input.govIds) : {};
        const govIds =
          Object.keys(govCols).length > 0
            ? await repo.upsertGovIds(employee.id, govCols, actorId, t)
            : null;
        await record('employee.created', employee.id, actorId, meta, t, {
          after: {
            employee,
            employment: employment.after,
            status: status.after,
            salary: salary.after,
            govIds: govIdSnapshot(govIds),
          },
        });
        return employee.id;
      });
      return get(id);
    },

    async update(
      actorId: string,
      id: string,
      input: UpdateEmployeeInput,
      meta: RequestMeta,
    ): Promise<EmployeeRecord> {
      const { version, ...changes } = input;
      const keys = Object.keys(changes);
      await inTransaction(async (t) => {
        const before = await lockActive(id, t);
        const after = await repo.update(id, version, changes, actorId, t);
        if (!after) throw staleVersion();
        await record('employee.updated', id, actorId, meta, t, {
          before: pickPersonal(before, keys),
          after: pickPersonal(after, keys),
        });
      });
      return get(id);
    },

    async archive(
      actorId: string,
      id: string,
      input: ArchiveEmployeeInput,
      meta: RequestMeta,
    ): Promise<EmployeeRecord> {
      await inTransaction(async (t) => {
        const before = await repo.lock(id, t);
        if (!before) throw notFound();
        const after = await repo.archive(id, input.version, actorId, t);
        if (!after) {
          throw before.archivedAt
            ? new AppError(409, 'CONFLICT', 'The employee is already archived')
            : staleVersion();
        }
        await record('employee.archived', id, actorId, meta, t, {
          before: { archivedAt: null, version: before.version },
          after: { archivedAt: after.archivedAt, version: after.version },
          reason: input.reason,
        });
      });
      return get(id);
    },

    async changeEmployment(
      actorId: string,
      id: string,
      input: EmploymentChangeInput,
      meta: RequestMeta,
    ) {
      return datedChange(
        actorId,
        id,
        meta,
        input.reason,
        async (t) => {
          await assertAssignment(input, '', t);
          return applyEffectiveChange(
            'employment_history',
            id,
            input.validFrom,
            { ...employmentColumns(input), change_reason: input.reason },
            t,
            actorId,
          );
        },
        () => 'employment.changed',
        { from: input.validFrom, table: 'employment_history' },
      );
    },

    async changeStatus(actorId: string, id: string, input: StatusChangeInput, meta: RequestMeta) {
      return datedChange(
        actorId,
        id,
        meta,
        input.reason,
        (t) =>
          applyEffectiveChange(
            'employee_status_history',
            id,
            input.validFrom,
            { status: input.status, reason: input.reason },
            t,
            actorId,
          ),
        () => 'status.changed',
        { from: input.validFrom, table: 'employee_status_history' },
      );
    },

    async changeSalary(actorId: string, id: string, input: SalaryChangeInput, meta: RequestMeta) {
      return datedChange(
        actorId,
        id,
        meta,
        input.reason,
        async (t) =>
          applyEffectiveChange(
            'salary_history',
            id,
            input.validFrom,
            {
              salary_type: input.salaryType,
              base_rate: input.baseRate,
              // Omitted: carry the latest row's flag forward rather than resetting it.
              is_minimum_wage_earner:
                input.isMinimumWageEarner ?? (await repo.latestMinimumWageFlag(id, t)),
              reason: input.reason,
            },
            t,
            actorId,
          ),
        (kind) => (kind === 'corrected' ? 'salary.corrected' : 'salary.created'),
      );
    },

    async setGovIds(
      actorId: string,
      id: string,
      input: SetGovIdsInput,
      meta: RequestMeta,
    ): Promise<EmployeeRecord> {
      const { reason, ...ids } = input;
      await inTransaction(async (t) => {
        await lockActive(id, t);
        const before = await repo.govIds(id, t);
        const after = await repo.upsertGovIds(id, govIdColumns(ids), actorId, t);
        await record('gov_ids.changed', id, actorId, meta, t, {
          before: govIdSnapshot(before),
          after: govIdSnapshot(after),
          reason,
        });
      });
      return get(id);
    },

    async setBankAccount(actorId: string, id: string, input: BankAccountInput, meta: RequestMeta) {
      return datedChange(
        actorId,
        id,
        meta,
        input.reason,
        (t) =>
          applyDatedChange(
            PRIMARY_BANK_ACCOUNT,
            id,
            input.validFrom ?? today(),
            {
              bank_name: input.bankName,
              account_name: input.accountName,
              account_no_enc: encrypt(input.accountNo),
              account_no_last4: last4(input.accountNo),
              is_primary: true,
            },
            t,
            actorId,
          ),
        () => 'bank_account.changed',
      );
    },

    /** The full value of one field; audited with the field and reason, never the value. */
    async reveal(
      actorId: string,
      id: string,
      input: RevealInput,
      meta: RequestMeta,
    ): Promise<{ value: string }> {
      return sequelize.transaction(async (t) => {
        if (!(await repo.lock(id, t))) throw notFound();
        let enc: unknown;
        if (input.field === 'bankAccountNo') {
          enc = (await repo.primaryBankAccount(id, today(), t))?.account_no_enc;
        } else {
          enc = (await repo.govIds(id, t))?.[`${input.field satisfies GovIdType}_enc`];
        }
        if (!Buffer.isBuffer(enc)) {
          throw new AppError(404, 'NOT_FOUND', 'No value is on file for this field');
        }
        const value = decrypt(enc);
        await record('employee.sensitive_revealed', id, actorId, meta, t, {
          after: { field: input.field },
          reason: input.reason,
        });
        return { value };
      });
    },

    /** Timeline events; SALARY events only with `employee:read:sensitive`. */
    async history(id: string, perms: ReadonlySet<PermissionKey>): Promise<HistoryEvent[]> {
      const rec = await get(id);
      const includeSalary = perms.has('employee:read:sensitive');
      const [employment, statuses, salaries] = await Promise.all([
        repo.employmentHistory(id),
        repo.statusHistory(id),
        includeSalary ? repo.salaryHistory(id) : Promise.resolve([]),
      ]);
      return toHistoryEvents(
        rec.dateHired,
        employment,
        statuses,
        [...salaries].reverse(),
        includeSalary,
      );
    },

    /** Salary rows, newest first. */
    async salaryHistory(id: string): Promise<Row[]> {
      if (!(await repo.exists(id))) throw notFound();
      return repo.salaryHistory(id);
    },

    /** The employee linked to the signed-in user (no id parameter: never another's record). */
    async getOwnProfile(userId: string): Promise<EmployeeRecord> {
      const employeeId = await repo.employeeIdOfUser(userId);
      if (!employeeId) {
        throw new AppError(404, 'NOT_FOUND', 'No employee record is linked to your account');
      }
      return get(employeeId);
    },
  };
}
export type EmployeesService = ReturnType<typeof createEmployeesService>;
export const employeesService = createEmployeesService();
