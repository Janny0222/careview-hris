import {
  GOV_ID_TYPES,
  IMPORT_MODES,
  type EmployeeStatus,
  type GovIdType,
  type ImportCommitResult,
  type ImportIssueCode,
  type ImportMode,
  type ImportRowAction,
  type ImportRowStatus,
  type ImportSensitiveGroup,
  type SalaryType,
} from '@careview/shared';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { decrypt } from '../../utils/crypto.ts';
import {
  mapEmployeeWriteError,
  type EmployeesService,
  type ImportPersonalField,
  type ImportUpdateChanges,
  type ImportWriteContext,
} from '../employees/index.ts';
import type { BatchRow, ImportIssue, ImportsRepository, StoredRow } from './imports.repository.ts';
import type { RowPayload, RowValues } from './validate-rows.ts';

export const emptyCommitResult = (): ImportCommitResult => ({
  created: 0,
  updated: 0,
  unchanged: 0,
  skipped: 0,
  failed: 0,
  salaryChangesApplied: 0,
});

const PERSONAL: readonly ImportPersonalField[] = [
  'lastName',
  'firstName',
  'middleName',
  'suffix',
  'birthDate',
  'companyEmail',
  'personalEmail',
  'mobile',
];

/** Import reference field -> assignment input key (the staged value is the record id). */
const ASSIGNMENT = {
  branch: 'branchId',
  department: 'departmentId',
  position: 'positionId',
  costCenter: 'costCenterId',
  employmentType: 'employmentTypeId',
} as const;

/** Assignment input key -> import reference field, for row failures. */
const REF_FIELD_OF: Record<string, keyof typeof ASSIGNMENT> = Object.fromEntries(
  Object.entries(ASSIGNMENT).map(([field, key]) => [key, field as keyof typeof ASSIGNMENT]),
);

const REF_LABELS: Record<keyof typeof ASSIGNMENT, string> = {
  branch: 'Branch',
  department: 'Department',
  position: 'Position',
  costCenter: 'Cost Center',
  employmentType: 'Employment Type',
};

const SENSITIVE_MESSAGES: Record<ImportSensitiveGroup, string> = {
  salary: 'Salary changes were not applied: the salary group was not selected',
  govIds: 'Government ID changes were not applied: the gov ID group was not selected',
  status: 'Employment status changes were not applied: the status group was not selected',
};

type Outcome =
  | { kind: 'created'; entityId: string }
  | {
      kind: 'updated' | 'unchanged';
      entityId: string;
      salaryApplied: boolean;
      sensitiveSkipped: ImportSensitiveGroup[];
    }
  | { kind: 'skipped'; issue: ImportIssue }
  | { kind: 'failed'; issue: ImportIssue };

const s = (v: string | boolean | undefined) => (v === undefined ? undefined : String(v));

function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function personalOf(v: RowValues): Partial<Record<ImportPersonalField, string>> {
  return defined(Object.fromEntries(PERSONAL.map((f) => [f, s(v[f])])));
}

function govIdsOf(v: RowValues): Partial<Record<GovIdType, string>> {
  return defined(Object.fromEntries(GOV_ID_TYPES.map((t) => [t, s(v[t])])));
}

function assignmentOf(v: RowValues) {
  return defined(
    Object.fromEntries(
      Object.entries(ASSIGNMENT).map(([field, key]) => [
        key,
        s(v[field as keyof typeof ASSIGNMENT]),
      ]),
    ),
  ) as Partial<Record<(typeof ASSIGNMENT)[keyof typeof ASSIGNMENT], string>>;
}

/** The non-empty cells of an update row, grouped as `updateFromImport` takes them. */
function updateChanges(v: RowValues, today: string): ImportUpdateChanges {
  const changes: ImportUpdateChanges = { personal: personalOf(v) };
  const effectiveDate = s(v.effectiveDate) ?? today;
  const assignment = assignmentOf(v);
  if (Object.keys(assignment).length > 0) {
    changes.employment = { validFrom: effectiveDate, values: assignment };
  }
  if (v.employmentStatus !== undefined) {
    changes.status = { validFrom: effectiveDate, status: v.employmentStatus as EmployeeStatus };
  }
  const salary = defined({
    salaryType: s(v.salaryType) as SalaryType | undefined,
    baseRate: s(v.salaryRate),
    isMinimumWageEarner: v.minimumWageEarner as boolean | undefined,
  });
  if (Object.keys(salary).length > 0) {
    changes.salary = { validFrom: s(v.salaryEffectiveDate) ?? null, values: salary };
  }
  const govIds = govIdsOf(v);
  if (Object.keys(govIds).length > 0) changes.govIds = govIds;
  return changes;
}

const failure = (code: ImportIssueCode, field: string, message: string): ImportIssue => ({
  code,
  field,
  message,
});

const CONFLICT_CODES: Record<string, ImportIssueCode> = {
  employeeNo: 'EXISTS',
  companyEmail: 'DUPLICATE_EMAIL',
};

/**
 * The row-level failure an error stands for, or null when the error must abort the chunk (and
 * the job retries). Data that changed between validation and commit lands here.
 */
function rowFailure(err: unknown): ImportIssue | null {
  const e = mapEmployeeWriteError(err);
  if (!(e instanceof AppError)) return null;
  const field = (e.details as { field?: string } | undefined)?.field;
  switch (e.code) {
    case 'EFFECTIVE_DATE_CONFLICT':
      return failure(
        'EFFECTIVE_DATE_CONFLICT',
        field ?? 'effectiveDate',
        `${field === 'salaryEffectiveDate' ? 'Salary Effective Date' : 'Effective Date'} is earlier than the latest recorded change`,
      );
    case 'CONFLICT':
      return failure(
        CONFLICT_CODES[field ?? ''] ?? 'DUPLICATE_GOV_ID',
        field ?? 'employeeNo',
        e.message,
      );
    case 'INVALID_STATE':
      return failure('EXISTS', 'employeeNo', 'Employee Number belongs to an archived employee');
    case 'NOT_FOUND':
      return failure('NOT_FOUND', 'employeeNo', 'Employee Number no longer exists');
    case 'VALIDATION_FAILED': {
      if (field === 'salaryEffectiveDate') {
        return failure('SALARY_EFFECTIVE_DATE_REQUIRED', field, e.message);
      }
      // An organization record archived (or deleted) between validation and commit.
      const refField = REF_FIELD_OF[field ?? ''];
      return refField
        ? failure(
            'UNKNOWN_REFERENCE',
            refField,
            `${REF_LABELS[refField]} was archived after validation; choose a live record and re-import`,
          )
        : failure('UNKNOWN_REFERENCE', field ?? 'employeeNo', e.message);
    }
    default:
      return null;
  }
}

export interface CommitRowsOptions {
  batch: BatchRow;
  repo: ImportsRepository;
  employees: EmployeesService;
  /** Rows per transaction (F10: injectable). */
  chunkSize: number;
  /** Asia/Manila date used when an update row has no Effective Date. */
  today: string;
  /** Called after each chunk has committed. */
  onChunk: (done: number, total: number) => Promise<void>;
}

/**
 * Commits the batch's unprocessed VALID and WARNING rows, `chunkSize` per transaction. Each row
 * runs in a savepoint, so a row that fails (an effective-date conflict, a value taken since
 * validation) is marked INVALID without aborting the chunk. Every processed row gets
 * `committed_at`, so a retry after a crash picks up where the last committed chunk ended.
 * Returns what this call did.
 */
export async function commitRows(opts: CommitRowsOptions): Promise<ImportCommitResult> {
  const { batch, repo, employees } = opts;
  const mode = (batch.mode ?? 'UPSERT') as ImportMode;
  if (!IMPORT_MODES.includes(mode)) throw new Error(`Unknown import mode ${mode}`);
  const ctx: ImportWriteContext = {
    actorId: (batch.confirmedBy ?? batch.updatedBy)!,
    batchId: batch.id,
    reason: batch.reason,
    sensitiveGroups: new Set(batch.sensitiveGroups as ImportSensitiveGroup[]),
  };

  async function commitRow(row: StoredRow, t: Transaction): Promise<Outcome> {
    const { values: v } = JSON.parse(decrypt(row.payloadEnc)) as RowPayload;
    const existing = row.action !== 'CREATE';
    if (existing && mode === 'CREATE_ONLY') {
      return {
        kind: 'skipped',
        issue: failure('EXISTS', 'employeeNo', 'Skipped: the employee exists (create-only import)'),
      };
    }
    if (!existing && mode === 'UPDATE_ONLY') {
      return {
        kind: 'skipped',
        issue: failure('NOT_FOUND', 'employeeNo', 'Skipped: no such employee (update-only import)'),
      };
    }
    try {
      // A savepoint per row: a failed row rolls back alone.
      return await sequelize.transaction({ transaction: t }, async (sp) => {
        if (!existing) {
          const dateHired = s(v.dateHired)!;
          const entityId = await employees.createFromImport(
            {
              employeeNo: row.employeeNo!,
              personal: personalOf(v),
              dateHired,
              employment: {
                branchId: s(v.branch)!,
                departmentId: s(v.department)!,
                positionId: s(v.position)!,
                costCenterId: s(v.costCenter) ?? null,
                employmentTypeId: s(v.employmentType)!,
              },
              status: v.employmentStatus as EmployeeStatus,
              salary: {
                salaryType: v.salaryType as SalaryType,
                baseRate: s(v.salaryRate)!,
                isMinimumWageEarner: v.minimumWageEarner === true,
                validFrom: s(v.salaryEffectiveDate) ?? dateHired,
              },
              govIds: govIdsOf(v),
            },
            ctx,
            sp,
          );
          return { kind: 'created', entityId } as const;
        }
        const entityId = await repo.liveEmployeeId(row.employeeNo!, sp);
        if (!entityId) throw new AppError(404, 'NOT_FOUND', 'Employee not found');
        // The preview showed NONE: nothing is written, even if the record changed since.
        if (row.action === 'NONE') {
          return { kind: 'unchanged', entityId, salaryApplied: false, sensitiveSkipped: [] };
        }
        const r = await employees.updateFromImport(entityId, updateChanges(v, opts.today), ctx, sp);
        return {
          kind: r.changed ? 'updated' : 'unchanged',
          entityId,
          salaryApplied: r.salary !== null,
          sensitiveSkipped: r.sensitiveSkipped,
        } as const;
      });
    } catch (err) {
      const issue = rowFailure(err);
      if (!issue) throw err;
      return { kind: 'failed', issue };
    }
  }

  /** The row as stored after the commit: an update that wrote nothing becomes NONE. */
  function processed(
    row: StoredRow,
    o: Outcome,
  ): {
    status: ImportRowStatus;
    action: ImportRowAction;
    issues: ImportIssue[];
    entityId: string | null;
  } {
    switch (o.kind) {
      case 'skipped':
        return {
          status: 'SKIPPED',
          action: row.action,
          issues: [...row.issues, o.issue],
          entityId: null,
        };
      case 'failed':
        return {
          status: 'INVALID',
          action: row.action,
          issues: [...row.issues, o.issue],
          entityId: null,
        };
      case 'created':
        return { status: row.status, action: 'CREATE', issues: row.issues, entityId: o.entityId };
      default: {
        const warnings = o.sensitiveSkipped.map((g): ImportIssue => ({
          code: 'SENSITIVE_SKIPPED',
          message: SENSITIVE_MESSAGES[g],
        }));
        return {
          status: warnings.length > 0 ? 'WARNING' : row.status,
          action: o.kind === 'updated' ? 'UPDATE' : 'NONE',
          issues: [...row.issues, ...warnings],
          entityId: o.entityId,
        };
      }
    }
  }

  const total = await repo.countPendingRows(batch.id);
  const result = emptyCommitResult();
  let done = 0;
  for (;;) {
    const chunk = emptyCommitResult();
    const count = await sequelize.transaction(async (t) => {
      const locked = await repo.findBatch(batch.id, t, true);
      if (locked?.status !== 'PROCESSING') return 0;
      const rows = await repo.pendingRows(batch.id, opts.chunkSize, t);
      // Lock order: the chunk's existing employees (id order) before the audit-chain lock that
      // the first audited write takes. See ImportsRepository.lockEmployees.
      await repo.lockEmployees(
        rows.flatMap((r) => (r.action !== 'CREATE' && r.employeeNo ? [r.employeeNo] : [])),
        t,
      );
      for (const row of rows) {
        const outcome = await commitRow(row, t);
        chunk[outcome.kind] += 1;
        if (outcome.kind === 'updated' && outcome.salaryApplied) chunk.salaryChangesApplied += 1;
        await repo.markRowProcessed(batch.id, row.rowNo, processed(row, outcome), t);
      }
      return rows.length;
    });
    if (count === 0) break;
    for (const k of Object.keys(result) as (keyof ImportCommitResult)[]) result[k] += chunk[k];
    done += count;
    await opts.onChunk(done, total);
  }
  return result;
}
