import {
  GOV_ID_TYPES,
  type AuditAction,
  type GovIdType,
  type PermissionKey,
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
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import {
  applyDatedChange,
  applyEffectiveChange,
  mapEffectiveDateError,
  PRIMARY_BANK_ACCOUNT,
  type EffectiveChange,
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
  async function assertAssignment(a: AssignmentInput, prefix: string, t: Transaction) {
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
      }
      return result;
    });
    return { record: await get(id), kind: change.kind };
  }

  return {
    get,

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
