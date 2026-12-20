import type { Readable } from 'node:stream';
import { addDays, manilaToInstant } from '@careview/payroll-engine';
import {
  DTR_FIELDS_BY_FORMAT,
  DTR_SUMMARY_DEVICE_ID,
  DTR_PROFILE_KINDS,
  DTR_TEMPLATE_FILE_NAMES,
  type AuditAction,
  type DtrFormat,
  type DtrImportStats,
  type DtrPreviewDayStatus,
  type ImportBatchStatus,
} from '@careview/shared';
import {
  dtrColumnMappingSchema,
  type CancelImportInput,
  type ConfirmDtrImportInput,
  type CreateMappingProfileInput,
  type DtrColumnMapping,
  type DtrMappingInput,
  type DtrProfilesQuery,
  type DtrUploadInput,
  type ImportRowsQuery,
  type ListDtrImportsQuery,
  type RelinkLogsInput,
  type UnmatchedLogsQuery,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { env } from '../../config/env.ts';
import { sequelize } from '../../db/sequelize.ts';
import { storage as defaultStorage, type StorageDriver } from '../../integrations/storage/index.ts';
import { enqueue } from '../../jobs/progress.ts';
import { QUEUES } from '../../jobs/queues.ts';
import {
  buildErrorReport,
  cellToString,
  headerSignature,
  headerTexts,
  readSheetRows,
  sniffImportFile,
  SOURCE_MIME,
  type SheetRow,
  type SourceKind,
  plusYears,
  toBuffer,
} from '../../lib/spreadsheet/index.ts';
import { AppError } from '../../utils/app-error.ts';
import { todayInManila } from '../../utils/dates.ts';
import { attendanceRepository, PROCESSING_STATUSES } from '../attendance/attendance.repository.ts';
import { processService as defaultProcessService } from '../attendance/process.service.ts';
import type { PreviewDay, ProcessService } from '../attendance/process.service.ts';
import { enqueueProcessJobsAround } from '../attendance/recompute.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { cleanFileName } from '../documents/documents.service.ts';
import {
  importsRepository as profilesRepository,
  type ProfileKind,
  type ProfileRow,
} from '../employee-imports/imports.repository.ts';
import { createFilesService, File, filesService, type FilesService } from '../files/index.ts';
import { periodsService } from '../payroll-periods/index.ts';
import { resolveShifts, shiftKey } from '../schedules/index.ts';
import { commitDtrChunk } from './commit-rows.ts';
import {
  dtrImportsRepository,
  logKey,
  type DtrBatchRow,
  type DtrImportsRepository,
  type DtrIssue,
  type DtrRowPayload,
  type DtrStagedRow,
  type RelinkCandidate,
} from './imports.repository.ts';
import {
  buildDtrTemplate,
  detectDtrHeader,
  dtrRequiredKeys,
  type DtrHeaderDetection,
} from './parse/index.ts';
import { validateDtrRows, type DtrSourceRow, type ValidatedDtrRow } from './validate-rows.ts';

/** Rows kept per sheet at upload: the 20 scanned for the header plus a few samples. */
const DETECT_ROWS = 30;
const SAMPLE_ROWS = 3;
const ROW_CHUNK = 500;
const MAPPABLE: readonly ImportBatchStatus[] = ['PARSED', 'MAPPED', 'VALIDATED'];
const CANCELLABLE: readonly ImportBatchStatus[] = [
  'UPLOADED',
  'PARSED',
  'MAPPED',
  'VALIDATING',
  'VALIDATED',
];
const DTR_KINDS: readonly ProfileKind[] = [DTR_PROFILE_KINDS.A, DTR_PROFILE_KINDS.B];
/** Error code of an upload whose file was already imported for an overlapping range. */
export const DUPLICATE_FILE_CODE = 'DUPLICATE_FILE';

const batchNotFound = () => new AppError(404, 'NOT_FOUND', 'Import batch not found');
const profileNotFound = () => new AppError(404, 'NOT_FOUND', 'Mapping profile not found');
const invalidState = (message: string) => new AppError(409, 'INVALID_STATE', message);
const staleVersion = () =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    'The import batch was changed by someone else; reload and try again',
  );
const badRequest = (message: string, field?: string) =>
  new AppError(400, 'VALIDATION_FAILED', message, field ? { field } : undefined);

export interface DtrDetection extends DtrHeaderDetection {
  headers: string[];
  sampleRows: string[][];
}

/** Reads the whole file (enforcing every limit) and finds the DTR header row of `format`. */
export async function detectDtrFile(
  buf: Buffer,
  kind: SourceKind,
  maxRows: number,
  format: DtrFormat,
): Promise<DtrDetection> {
  const sheets = new Map<string, SheetRow[]>();
  for await (const row of readSheetRows(buf, kind, maxRows)) {
    const kept = sheets.get(row.sheetName) ?? [];
    if (kept.length < DETECT_ROWS) kept.push(row);
    sheets.set(row.sheetName, kept);
  }
  const grids = [...sheets].map(([name, rows]) => {
    const grid: string[][] = [];
    for (const r of rows) grid[r.rowNo - 1] = r.cells.map(cellToString);
    return { name, rows: Array.from(grid, (r) => r ?? []) };
  });
  const found = detectDtrHeader(grids, format);
  if (!found) {
    const example = format === 'A' ? 'Employee Number, Timestamp' : 'Employee Number, Date';
    throw new AppError(
      422,
      'FILE_REJECTED',
      `No header row was found. The first 20 rows of a sheet must name the columns (for example ${example}).`,
    );
  }
  const rows = sheets.get(found.sheetName)!;
  const header = rows.find((r) => r.rowNo === found.headerRow)!;
  return {
    ...found,
    headers: headerTexts(header.cells),
    sampleRows: rows
      .filter((r) => r.rowNo > found.headerRow)
      .slice(0, SAMPLE_ROWS)
      .map((r) => r.cells.map(cellToString)),
  };
}

export interface DtrBatchDto {
  id: string;
  format: DtrFormat;
  rangeStart: string;
  rangeEnd: string;
  originalName: string;
  fileSha256: string;
  status: ImportBatchStatus;
  sheetName: string | null;
  headerRow: number | null;
  headers: string[] | null;
  mapping: DtrColumnMapping | null;
  dateFormat: string;
  mappingProfileId: string | null;
  overrideReason: string | null;
  stats: DtrImportStats | null;
  hasErrorReport: boolean;
  validateJobId: string | null;
  commitJobId: string | null;
  uploadedBy: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  completedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

export function toDtrBatchDto(b: DtrBatchRow): DtrBatchDto {
  return {
    id: b.id,
    format: b.format,
    rangeStart: b.rangeStart,
    rangeEnd: b.rangeEnd,
    originalName: b.originalName,
    fileSha256: b.fileSha256,
    status: b.status,
    sheetName: b.sheetName,
    headerRow: b.headerRow,
    headers: b.headers,
    mapping: b.columnMapping,
    dateFormat: b.dateFormat,
    mappingProfileId: b.mappingProfileId,
    overrideReason: b.overrideReason,
    stats: b.stats,
    hasErrorReport: b.errorReportFileId !== null,
    validateJobId: b.validateJobId,
    commitJobId: b.commitJobId,
    uploadedBy: b.uploadedBy,
    confirmedBy: b.confirmedBy,
    confirmedAt: iso(b.confirmedAt),
    completedAt: iso(b.completedAt),
    version: b.version,
    createdAt: iso(b.createdAt)!,
    updatedAt: iso(b.updatedAt)!,
  };
}

function toProfileDto(p: ProfileRow<unknown>) {
  return {
    id: p.id,
    name: p.name,
    format: (p.kind === DTR_PROFILE_KINDS.A ? 'A' : 'B') as DtrFormat,
    headerSignature: p.headerSignature,
    mapping: p.mapping as DtrColumnMapping,
    dateFormat: p.dateFormat,
    version: p.version,
    createdAt: iso(p.createdAt)!,
    updatedAt: iso(p.updatedAt)!,
  };
}

/** A batch whose file was already imported for an overlapping range (doc 08 §6). */
export type DuplicateFile = { batchId: string; code: typeof DUPLICATE_FILE_CODE } | null;

export interface PreviewEmployee {
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  days: { date: string; status: DtrPreviewDayStatus; flags: string[] }[];
}

export interface DtrPreview {
  rangeStart: string;
  rangeEnd: string;
  lockedDates: string[];
  employees: PreviewEmployee[];
  ambiguousDays: {
    employeeId: string;
    employeeNo: string;
    workDate: string;
    /** The engine's record status, or null for a day that gets no record (`reason` says why). */
    status: string | null;
    flags: string[];
    /** Set for a day processing cannot settle: NO_ACTIVE_POLICY or SCHEDULE_INVALID. */
    reason?: string;
  }[];
}

/**
 * The calendar strip status of a previewed day: `rest`/`holiday`/`missing` without logs (a day
 * that gets no record at all is unscheduled, shown as rest); with logs, `complete` when the engine
 * says OK and `incomplete` when it needs review. A day processing cannot settle (no policy, a
 * broken schedule) is `incomplete`.
 */
export function stripStatus(day: PreviewDay): DtrPreviewDayStatus {
  if (day.problem) return 'incomplete';
  const r = day.record;
  if (r === null) return 'rest';
  if (!day.hasLogs) {
    if (r.rest_day) return 'rest';
    if (r.flags.includes('HOLIDAY')) return 'holiday';
    return 'missing';
  }
  return r.status === 'OK' ? 'complete' : 'incomplete';
}

/**
 * A day processing cannot settle (no policy, a broken schedule), or a day with logs the engine
 * could not settle or settled by guessing the log types.
 */
const isAmbiguous = (day: PreviewDay) =>
  day.problem !== undefined ||
  (day.hasLogs &&
    day.record !== null &&
    (day.record.status === 'PENDING_REVIEW' || day.record.flags.includes('INFERRED_TYPES')));

export interface UploadedDtrFile {
  buffer: Buffer;
  originalName: string;
}

export interface DtrImportsDeps {
  repo?: DtrImportsRepository;
  storage?: StorageDriver;
  files?: FilesService;
  audit?: AuditService;
  process?: Pick<ProcessService, 'previewRange'>;
  today?: () => string;
  maxRows?: number;
  /** Rows per commit transaction (tests use a small one). */
  commitChunkSize?: number;
}

const mappingSnapshot = (b: DtrBatchRow) => ({
  sheetName: b.sheetName,
  headerRow: b.headerRow,
  mapping: b.columnMapping,
  dateFormat: b.dateFormat,
});

/**
 * The mapping fits the batch's format: only that format's fields, every required one mapped.
 * Returns the problem, or null.
 */
function mappingProblem(
  format: DtrFormat,
  mapping: Partial<Record<string, number>>,
): { message: string; field: string } | null {
  const allowed = new Set<string>(DTR_FIELDS_BY_FORMAT[format].map((f) => f.key));
  const foreign = Object.keys(mapping).find((k) => !allowed.has(k));
  if (foreign) return { message: `Format ${format} has no ${foreign} column`, field: foreign };
  const missing = dtrRequiredKeys(format).find((k) => mapping[k] === undefined);
  if (missing) {
    const label = DTR_FIELDS_BY_FORMAT[format].find((f) => f.key === missing)!.label;
    return { message: `${label} must be mapped`, field: missing };
  }
  return null;
}

function statsOf(rows: ValidatedDtrRow[]): DtrImportStats {
  const s: DtrImportStats = {
    total: rows.length,
    valid: 0,
    warning: 0,
    invalid: 0,
    duplicate: 0,
    unknownEmployee: 0,
    alreadyImported: 0,
  };
  for (const r of rows) {
    if (r.status === 'VALID') s.valid += 1;
    else if (r.status === 'WARNING') s.warning += 1;
    else if (r.status === 'INVALID') s.invalid += 1;
    else if (r.status === 'DUPLICATE') s.duplicate += 1;
    if (r.issues.some((i) => i.code === 'UNKNOWN_EMPLOYEE')) s.unknownEmployee += 1;
    if (r.issues.some((i) => i.code === 'ALREADY_IMPORTED')) s.alreadyImported += 1;
  }
  return s;
}

/** Manila midnight of `date` as an instant. */
const midnight = (date: string) => manilaToInstant(`${date}T00:00:00`);

/**
 * DTR imports: upload, mapping, the validate job, the error report and the preview (Task 8);
 * confirm, the commit job and relinking unmatched logs (Task 9, the commit in commit-rows.ts).
 *
 * Contract for the commit (Task 9), per usable row (VALID or WARNING, matched, not
 * ALREADY_IMPORTED), all in the batch's commit transaction:
 * - insert `payload.logs` into raw_attendance_logs with batch_id, ON CONFLICT DO NOTHING on the
 *   idempotency key (a stored key is never inserted twice);
 * - void every id in `payload.supersedes` (attendance_log_voids, reason
 *   `supersededReason(batchId)`, voided_by the confirming user);
 * - for every id in `payload.restores` (a SUMMARY log an earlier batch voided as superseded, now
 *   imported again): delete its attendance_log_voids row, write an attendance_adjustments row and
 *   an audit entry `dtr.log_restored` (log id, the void reason removed, this batch id). Only voids
 *   whose reason starts with SUPERSEDED_VOID_PREFIX are ever restored: a person's void stands;
 * - Format B: upsert the declared break of the work date.
 */
export function createDtrImportsService(deps: DtrImportsDeps = {}) {
  const repo = deps.repo ?? dtrImportsRepository;
  const storage = deps.storage ?? defaultStorage;
  const files = deps.files ?? (deps.storage ? createFilesService(storage) : filesService);
  const audit = deps.audit ?? auditService;
  const processor = deps.process ?? defaultProcessService;
  const today = deps.today ?? (() => todayInManila());
  const maxRows = deps.maxRows ?? env.IMPORT_MAX_ROWS;
  const commitChunkSize = deps.commitChunkSize ?? ROW_CHUNK;

  function record(
    action: AuditAction,
    resourceType: 'attendance_import_batch' | 'import_mapping_profile' | 'employee',
    resourceId: string,
    actorId: string | null,
    meta: RequestMeta,
    t: Transaction,
    change: { before?: unknown; after: unknown; reason?: string | undefined },
  ) {
    return audit.record(
      {
        action,
        resourceType,
        resourceId,
        actorUserId: actorId,
        ...(meta.ip !== undefined && { actorIp: meta.ip }),
        correlationId: meta.correlationId,
        ...(change.before != null && { before: change.before }),
        after: change.after,
        ...(change.reason !== undefined && { reason: change.reason }),
      },
      { transaction: t },
    );
  }

  async function loadSource(batch: DtrBatchRow): Promise<{ buf: Buffer; kind: SourceKind }> {
    const file = await File.findByPk(batch.fileId);
    if (!file) throw new AppError(404, 'NOT_FOUND', 'The import file is missing');
    const buf = await toBuffer(await storage.getStream(file.storageKey));
    return { buf, kind: file.mime === SOURCE_MIME.csv ? 'csv' : 'xlsx' };
  }

  /** The data rows of the mapped sheet (below the header row), numbered from 1. */
  async function dataRows(
    batch: DtrBatchRow,
  ): Promise<{ rows: DtrSourceRow[]; date1904: boolean }> {
    const headerRow = batch.headerRow ?? 1;
    const { buf, kind } = await loadSource(batch);
    let date1904 = false;
    const rows: DtrSourceRow[] = [];
    for await (const row of readSheetRows(buf, kind, maxRows, (i) => (date1904 = i.date1904))) {
      if (row.sheetName !== batch.sheetName || row.rowNo <= headerRow) continue;
      rows.push({ rowNo: row.rowNo - headerRow, cells: row.cells, numFmts: row.numFmts });
    }
    return { rows, date1904 };
  }

  async function getBatch(id: string, t?: Transaction, lock = false): Promise<DtrBatchRow> {
    const batch = await repo.findBatch(id, t, lock);
    if (!batch) throw batchNotFound();
    return batch;
  }

  /** The header row of one sheet, or 400 when the sheet or row is missing. */
  async function headersAt(batch: DtrBatchRow, sheetName: string, headerRow: number) {
    const { buf, kind } = await loadSource(batch);
    let found: string[] | null = null;
    let sheetSeen = false;
    for await (const row of readSheetRows(buf, kind, maxRows)) {
      if (row.sheetName !== sheetName) continue;
      sheetSeen = true;
      if (row.rowNo === headerRow) found = headerTexts(row.cells);
    }
    if (!sheetSeen) throw badRequest('The workbook has no sheet with that name', 'sheetName');
    if (!found || found.length === 0) throw badRequest('The header row is empty', 'headerRow');
    return found;
  }

  async function padLength(): Promise<number> {
    const pad = Number(await profilesRepository.setting('import.employeeNoPadLength'));
    return Number.isInteger(pad) && pad > 0 ? pad : 0;
  }

  async function duplicateFileOf(b: DtrBatchRow, t?: Transaction): Promise<DuplicateFile> {
    const other = await repo.duplicateFileBatch(b.fileSha256, b.rangeStart, b.rangeEnd, b.id, t);
    return other ? { batchId: other.id, code: DUPLICATE_FILE_CODE } : null;
  }

  /**
   * F15 / Decision 11: processing of every employee active for processing (F24) over the
   * batch range (and every employee of its committed rows), never-processed dates included, sent
   * in `t` (jobs of 50 employees; a range is
   * at most 31 days).
   */
  async function enqueueBatchProcessing(
    b: DtrBatchRow,
    reason: AuditAction,
    actorId: string | null,
    t: Transaction,
  ): Promise<string[]> {
    const active = await attendanceRepository.employeesForRange(b.rangeStart, b.rangeEnd, t);
    // Plus every employee the batch wrote or linked logs for.
    const matched = await repo.committedEmployees(b.id, t);
    const ids = [...new Set([...active, ...matched])];
    return enqueueProcessJobsAround(ids, b.rangeStart, b.rangeEnd, reason, actorId, t);
  }

  /**
   * Whether an employee was employed on a date as DTR validation rules it: active for processing
   * (F24) that day, or, for a raw (Format A) log, the morning after an active day whose resolved
   * shift is a workday crossing midnight (its OUT).
   */
  async function employmentCheck(ids: string[], from: string, to: string, t: Transaction) {
    const status = await attendanceRepository.statusRows(ids, from, to, t);
    const shifts = await resolveShifts(ids, from, to, t);
    const active = new Set<string>(PROCESSING_STATUSES);
    const activeOn = (id: string, d: string) =>
      status.some(
        (r) =>
          r.employeeId === id &&
          active.has(r.status) &&
          r.validFrom <= d &&
          (r.validTo === null || r.validTo >= d),
      );
    return (id: string, d: string, rawLog: boolean): boolean => {
      if (activeOn(id, d)) return true;
      if (!rawLog) return false;
      const prev = addDays(d, -1);
      const day = shifts.get(shiftKey(id, prev))?.day;
      return activeOn(id, prev) && day?.isRestDay === false && day.crossesMidnight;
    };
  }

  return {
    async template(format: DtrFormat): Promise<{ body: Buffer; fileName: string }> {
      return { body: await buildDtrTemplate(format), fileName: DTR_TEMPLATE_FILE_NAMES[format] };
    },

    /**
     * Stores the file (no scan, kept 2 years), detects the header of the chosen format and
     * applies a saved profile of that format whose header signature matches (status MAPPED),
     * else PARSED. `duplicateFile` names an earlier confirmed batch of the same file (sha256)
     * whose range overlaps; confirming then needs an override reason. Audited with the sha256
     * only, never the contents.
     */
    async upload(actorId: string, input: DtrUploadInput, file: UploadedDtrFile, meta: RequestMeta) {
      const originalName = cleanFileName(file.originalName);
      const kind = sniffImportFile(file.buffer, originalName);
      const detection = await detectDtrFile(file.buffer, kind, maxRows, input.format);
      const profile = await profilesRepository.profileForSignature(
        headerSignature(detection.headers),
        undefined,
        DTR_PROFILE_KINDS[input.format],
      );
      let storageKey: string | undefined;
      try {
        const { batch, duplicateFile } = await sequelize.transaction(async (t) => {
          const stored = await files.store(
            {
              buffer: file.buffer,
              originalName,
              mime: SOURCE_MIME[kind],
              prefix: 'imports',
              requiresScan: false,
              uploadedBy: actorId,
              retentionUntil: plusYears(today(), 2),
            },
            t,
          );
          storageKey = stored.storageKey;
          const row = await repo.insertBatch(
            {
              format: input.format,
              rangeStart: input.rangeStart,
              rangeEnd: input.rangeEnd,
              fileId: stored.id,
              fileSha256: stored.sha256,
              originalName,
              status: profile ? 'MAPPED' : 'PARSED',
              sheetName: detection.sheetName,
              headerRow: detection.headerRow,
              headers: detection.headers,
              columnMapping: profile ? profile.mapping : detection.mapping,
              dateFormat: profile ? profile.dateFormat : 'ISO',
              mappingProfileId: profile?.id ?? null,
              actorId,
            },
            t,
          );
          const dup = await duplicateFileOf(row, t);
          await record('dtr.uploaded', 'attendance_import_batch', row.id, actorId, meta, t, {
            after: {
              fileId: stored.id,
              sha256: stored.sha256,
              originalName,
              sizeBytes: file.buffer.length,
              format: row.format,
              rangeStart: row.rangeStart,
              rangeEnd: row.rangeEnd,
              status: row.status,
              sheetName: row.sheetName,
              headerRow: row.headerRow,
              mappingProfileId: row.mappingProfileId,
              duplicateOf: dup?.batchId ?? null,
            },
          });
          return { batch: row, duplicateFile: dup };
        });
        const { headers, sampleRows, ...found } = detection;
        return {
          batch: toDtrBatchDto(batch),
          detection: { ...found, headers },
          sampleRows,
          profileApplied: profile !== null,
          duplicateFile,
        };
      } catch (err) {
        if (storageKey) await storage.delete(storageKey).catch(() => undefined);
        throw err;
      }
    },

    async list(query: ListDtrImportsQuery) {
      const { rows, total } = await repo.listBatches(query);
      return {
        data: rows.map(toDtrBatchDto),
        meta: { page: query.page, pageSize: query.pageSize, total },
      };
    },

    async get(id: string): Promise<{ batch: DtrBatchDto; duplicateFile: DuplicateFile }> {
      const batch = await getBatch(id);
      return { batch: toDtrBatchDto(batch), duplicateFile: await duplicateFileOf(batch) };
    },

    /** Sets the mapping (from PARSED, MAPPED or VALIDATED) and discards any staged rows. */
    async setMapping(actorId: string, id: string, input: DtrMappingInput, meta: RequestMeta) {
      const current = await getBatch(id);
      if (!MAPPABLE.includes(current.status)) {
        throw invalidState(`A batch that is ${current.status} cannot be re-mapped`);
      }
      const problem = mappingProblem(current.format, input.mapping);
      if (problem) throw badRequest(problem.message, problem.field);
      const headers = await headersAt(current, input.sheetName, input.headerRow);
      const tooFar = Object.entries(input.mapping).find(([, col]) => col >= headers.length);
      if (tooFar) throw badRequest('A mapped column is outside the header row', tooFar[0]);
      const updated = await sequelize.transaction(async (t) => {
        const before = await getBatch(id, t, true);
        if (!MAPPABLE.includes(before.status)) {
          throw invalidState(`A batch that is ${before.status} cannot be re-mapped`);
        }
        if (before.version !== input.version) throw staleVersion();
        await repo.deleteRows(id, t);
        const after = await repo.updateBatch(
          id,
          {
            status: 'MAPPED',
            sheetName: input.sheetName,
            headerRow: input.headerRow,
            headers,
            columnMapping: input.mapping,
            dateFormat: input.dateFormat,
            mappingProfileId: null,
            stats: null,
            errorReportFileId: null,
          },
          actorId,
          t,
        );
        await record('dtr.mapped', 'attendance_import_batch', id, actorId, meta, t, {
          before: { status: before.status, ...mappingSnapshot(before) },
          after: { status: after.status, ...mappingSnapshot(after) },
        });
        return after;
      });
      return toDtrBatchDto(updated);
    },

    /** MAPPED -> VALIDATING and the validate job, in one transaction. */
    async requestValidation(actorId: string, id: string): Promise<{ jobId: string }> {
      return sequelize.transaction(async (t) => {
        const batch = await getBatch(id, t, true);
        if (batch.status !== 'MAPPED') {
          throw invalidState(`Only a MAPPED batch can be validated; this one is ${batch.status}`);
        }
        const problem = mappingProblem(batch.format, batch.columnMapping ?? {});
        if (problem) throw invalidState(`Map the batch first: ${problem.message}`);
        const jobId = await enqueue(
          QUEUES.dtrImport,
          { batchId: id, step: 'validate' },
          { transaction: t, singletonKey: id, createdBy: actorId },
        );
        await repo.updateBatch(id, { status: 'VALIDATING', validateJobId: jobId }, actorId, t);
        return { jobId };
      });
    },

    /**
     * The validate job: re-reads the file, validates every mapped row ({@link validateDtrRows}),
     * stages the rows in chunks, writes the stats and the error report (INVALID and DUPLICATE
     * rows) and sets VALIDATED. Idempotent: a retry replaces the staged rows. Returns null when
     * the batch is no longer VALIDATING (cancelled meanwhile).
     */
    async validateBatch(
      batchId: string,
      onProgress: (pct: number) => Promise<void> = async () => undefined,
    ): Promise<DtrImportStats | null> {
      const batch = await repo.findBatch(batchId);
      if (!batch) return null;
      if (batch.status === 'VALIDATED') return batch.stats;
      if (batch.status !== 'VALIDATING') return null;

      const { rows, date1904 } = await dataRows(batch);
      const validated = await validateDtrRows(rows, {
        format: batch.format,
        mapping: batch.columnMapping ?? {},
        dateFormat: batch.dateFormat,
        date1904,
        padLength: await padLength(),
        rangeStart: batch.rangeStart,
        rangeEnd: batch.rangeEnd,
        lookups: {
          employeesByNo: (nos) => profilesRepository.employeesByNo(nos),
          statusRows: (ids, from, to) => attendanceRepository.statusRows(ids, from, to),
          lockedDates: (from, to) => periodsService.lockedDates(from, to),
          shifts: (ids, from, to) => resolveShifts(ids, from, to),
          existingLogKeys: (nos, from, to) =>
            repo.existingLogKeys(nos, midnight(from), midnight(addDays(to, 1))),
          summaryLogs: (nos, from, to) =>
            repo.summaryLogs(nos, midnight(from), midnight(addDays(to, 1))),
          declaredBreaks: (ids, from, to) => attendanceRepository.declaredBreaks(ids, from, to),
        },
      });
      await onProgress(60);

      const stats = statsOf(validated);
      const errorRows = validated.filter((r) => r.status === 'INVALID' || r.status === 'DUPLICATE');
      const report =
        errorRows.length > 0
          ? await buildErrorReport(
              batch.headers ?? [],
              errorRows.map((r) => ({
                rowNo: r.rowNo,
                cells: r.cells,
                status: r.status,
                codes: r.issues.map((i) => i.code),
                messages: r.issues.map((i) => i.message),
              })),
            )
          : null;
      const actorId = batch.updatedBy ?? batch.uploadedBy;
      const meta: RequestMeta = { correlationId: batch.validateJobId ?? batchId };

      let reportKey: string | undefined;
      try {
        await sequelize.transaction(async (t) => {
          const locked = await getBatch(batchId, t, true);
          if (locked.status !== 'VALIDATING') return;
          let reportId: string | null = null;
          if (report) {
            const stored = await files.store(
              {
                buffer: report,
                originalName: `dtr-import-errors-${batchId}.xlsx`,
                mime: SOURCE_MIME.xlsx,
                prefix: 'import-reports',
                requiresScan: false,
                uploadedBy: actorId!,
                retentionUntil: plusYears(today(), 2),
              },
              t,
            );
            reportKey = stored.storageKey;
            reportId = stored.id;
          }
          await repo.deleteRows(batchId, t);
          for (let i = 0; i < validated.length; i += ROW_CHUNK) {
            const chunk: DtrStagedRow[] = validated.slice(i, i + ROW_CHUNK).map((r) => ({
              rowNo: r.rowNo,
              employeeNo: r.employeeNo,
              employeeId: r.employeeId,
              payload: r.payload,
              status: r.status,
              issues: r.issues,
            }));
            await repo.insertRows(batchId, chunk, t);
            await onProgress(60 + ((i + chunk.length) / validated.length) * 39);
          }
          await repo.updateBatch(
            batchId,
            { status: 'VALIDATED', stats, errorReportFileId: reportId },
            null,
            t,
          );
          await record('dtr.validated', 'attendance_import_batch', batchId, actorId, meta, t, {
            after: { status: 'VALIDATED', stats, errorReport: reportId !== null },
          });
        });
      } catch (err) {
        if (reportKey) await storage.delete(reportKey).catch(() => undefined);
        throw err;
      }
      return stats;
    },

    /** The last attempt of a validate job failed: back to MAPPED so it can be retried. */
    async markValidationFailed(batchId: string, err: unknown, jobId: string): Promise<void> {
      await sequelize.transaction(async (t) => {
        const batch = await repo.findBatch(batchId, t, true);
        if (!batch || batch.status !== 'VALIDATING') return;
        await repo.updateBatch(batchId, { status: 'MAPPED' }, null, t);
        await record(
          'dtr.failed',
          'attendance_import_batch',
          batchId,
          batch.updatedBy,
          { correlationId: jobId },
          t,
          {
            before: { status: batch.status },
            after: {
              status: 'MAPPED',
              step: 'validate',
              message: err instanceof AppError ? err.message : 'The validation job failed',
            },
          },
        );
      });
    },

    /** Staged rows with their issues and normalized payload. */
    async rows(id: string, query: ImportRowsQuery) {
      await getBatch(id);
      const { rows, total } = await repo.listRows(id, query);
      const data = rows.map((r) => ({
        rowNo: r.rowNo,
        employeeNo: r.employeeNo,
        employeeId: r.employeeId,
        status: r.status,
        issues: r.issues as DtrIssue[],
        payload: r.payload as DtrRowPayload,
        committed: r.committedAt !== null,
      }));
      return { data, meta: { page: query.page, pageSize: query.pageSize, total } };
    },

    /** Any state before CONFIRMED; the staged rows are dropped. */
    async cancel(actorId: string, id: string, input: CancelImportInput, meta: RequestMeta) {
      const after = await sequelize.transaction(async (t) => {
        const before = await getBatch(id, t, true);
        if (!CANCELLABLE.includes(before.status)) {
          throw invalidState(`A batch that is ${before.status} cannot be cancelled`);
        }
        await repo.deleteRows(id, t);
        const row = await repo.updateBatch(id, { status: 'CANCELLED' }, actorId, t);
        await record('dtr.cancelled', 'attendance_import_batch', id, actorId, meta, t, {
          before: { status: before.status },
          after: { status: row.status },
          reason: input.reason,
        });
        return row;
      });
      return toDtrBatchDto(after);
    },

    /** Opens the batch's error report and audits the download (Phase 3 B3 rule). */
    async errorReport(id: string, actorId: string, meta: RequestMeta): Promise<Readable> {
      const batch = await getBatch(id);
      const fileId = batch.errorReportFileId;
      if (!fileId) throw new AppError(404, 'NOT_FOUND', 'This batch has no error report');
      let opened;
      try {
        opened = await files.openForDownload(fileId);
      } catch (err) {
        if ((err as { code?: string } | null)?.code === 'ENOENT') {
          throw new AppError(409, 'FILE_NOT_AVAILABLE', 'This file is not available for download.');
        }
        throw err;
      }
      try {
        await sequelize.transaction((t) =>
          record('dtr.error_report.downloaded', 'attendance_import_batch', id, actorId, meta, t, {
            after: { fileId },
          }),
        );
      } catch (err) {
        opened.stream.destroy();
        throw err;
      }
      return opened.stream;
    },

    /**
     * The calendar strip of a VALIDATED batch (doc 08 §8): for each employee matched by a row the
     * commit would not reject (VALID, WARNING, DUPLICATE; an employee whose rows are all
     * ALREADY_IMPORTED or DUPLICATE is shown on their stored logs) and each date of the range on
     * which they are active, the engine's verdict on stored logs plus this batch's usable logs,
     * computed in memory by the attendance processing code. As the commit would: a log whose key
     * is already stored is not added again, a SUMMARY_CHANGED row's `supersedes` are voided and
     * its `restores` live, Format B breaks are as declared. Nothing is written. `ambiguousDays`
     * lists days processing cannot settle (with a `reason`) and days with logs that need review
     * or whose log types were inferred.
     */
    async preview(id: string): Promise<DtrPreview> {
      const batch = await getBatch(id);
      if (batch.status !== 'VALIDATED') {
        throw invalidState(`Only a VALIDATED batch can be previewed; this one is ${batch.status}`);
      }
      const matched = await repo.matchedRows(id);
      const rows = matched.filter(
        (r) =>
          (r.status === 'VALID' || r.status === 'WARNING') &&
          !r.issues.some((i) => i.code === 'ALREADY_IMPORTED'),
      );
      const employeeIds = [...new Set(matched.map((r) => r.employeeId!))];
      const payloadOf = (r: { payload: unknown }) => r.payload as DtrRowPayload;
      // Logs reach the day after the range end (Decision 16; a Format B overnight OUT).
      const stored = await repo.existingLogKeys(
        [...new Set(rows.map((r) => r.employeeNo!))],
        midnight(batch.rangeStart),
        midnight(addDays(batch.rangeEnd, 2)),
      );
      const extraLogs = rows.flatMap((r) =>
        payloadOf(r).logs.flatMap((l, i) =>
          stored.has(logKey(r.employeeNo!, l.at, l.type, l.deviceId))
            ? []
            : [
                {
                  id: `import-row-${r.rowNo}-${i}`,
                  employeeId: r.employeeId!,
                  at: l.at,
                  type: l.type,
                  source: 'IMPORT' as const,
                  voided: false,
                },
              ],
        ),
      );
      const voidLogIds = rows.flatMap((r) => payloadOf(r).supersedes ?? []);
      const unvoidLogIds = rows.flatMap((r) => payloadOf(r).restores ?? []);
      const declaredBreaks =
        batch.format === 'B'
          ? rows.map((r) => ({
              employeeId: r.employeeId!,
              workDate: payloadOf(r).workDate!,
              minutes: payloadOf(r).breakMinutes,
            }))
          : [];
      const days = await processor.previewRange({
        employeeIds,
        from: batch.rangeStart,
        to: batch.rangeEnd,
        extraLogs,
        voidLogIds,
        unvoidLogIds,
        declaredBreaks,
      });
      const labels = await repo.employeeLabels(employeeIds);
      const byEmployee = new Map<string, PreviewDay[]>();
      for (const d of days)
        byEmployee.set(d.employeeId, [...(byEmployee.get(d.employeeId) ?? []), d]);
      const locked = await periodsService.lockedDates(batch.rangeStart, batch.rangeEnd);
      const sortDays = (list: PreviewDay[]) =>
        [...list].sort((a, b) => (a.workDate < b.workDate ? -1 : a.workDate > b.workDate ? 1 : 0));
      return {
        rangeStart: batch.rangeStart,
        rangeEnd: batch.rangeEnd,
        lockedDates: [...locked].sort(),
        employees: labels.map((e) => ({
          employeeId: e.id,
          employeeNo: e.employeeNo,
          employeeName: e.name,
          days: sortDays(byEmployee.get(e.id) ?? []).map((d) => ({
            date: d.workDate,
            status: stripStatus(d),
            flags: d.record?.flags ?? [],
          })),
        })),
        ambiguousDays: labels.flatMap((e) =>
          sortDays(byEmployee.get(e.id) ?? [])
            .filter(isAmbiguous)
            .map((d) => ({
              employeeId: e.id,
              employeeNo: e.employeeNo,
              workDate: d.workDate,
              status: d.record?.status ?? null,
              flags: d.record?.flags ?? [],
              ...(d.problem && { reason: d.problem }),
            })),
        ),
      };
    },

    /**
     * VALIDATED -> CONFIRMED with the commit job, in one transaction under the batch row lock. A
     * second confirm finds the batch CONFIRMED: 409 INVALID_STATE. The duplicate-file rule is
     * checked again here (under a per-file lock, so two batches of one file cannot both slip
     * through): a batch of the same file confirmed for an overlapping range since validation
     * means `overrideReason` is required (409 DUPLICATE_FILE).
     */
    async confirm(
      actorId: string,
      id: string,
      input: ConfirmDtrImportInput,
      meta: RequestMeta,
    ): Promise<{ jobId: string }> {
      return sequelize.transaction(async (t) => {
        const before = await getBatch(id, t, true);
        if (before.status !== 'VALIDATED') {
          throw invalidState(
            `Only a VALIDATED batch can be confirmed; this one is ${before.status}`,
          );
        }
        if (before.version !== input.version) throw staleVersion();
        await repo.lockFile(before.fileSha256, t);
        const duplicate = await duplicateFileOf(before, t);
        if (duplicate && input.overrideReason === undefined) {
          throw new AppError(
            409,
            DUPLICATE_FILE_CODE,
            'This file was already imported for an overlapping range; give an override reason to import it again',
            { batchId: duplicate.batchId, field: 'overrideReason' },
          );
        }
        // Not the validate job's key: that job may still be listed as created or retrying.
        const jobId = await enqueue(
          QUEUES.dtrImport,
          { batchId: id, step: 'commit' },
          { transaction: t, singletonKey: `${id}:commit`, createdBy: actorId },
        );
        const after = await repo.updateBatch(
          id,
          {
            status: 'CONFIRMED',
            overrideReason: input.overrideReason ?? null,
            confirmedBy: actorId,
            confirmedAt: new Date(),
            commitJobId: jobId,
          },
          actorId,
          t,
        );
        await record('dtr.confirmed', 'attendance_import_batch', id, actorId, meta, t, {
          before: { status: before.status },
          after: {
            status: after.status,
            stats: after.stats,
            duplicateOf: duplicate?.batchId ?? null,
            commitJobId: jobId,
          },
          reason: input.overrideReason,
        });
        return { jobId };
      });
    },

    /**
     * The commit job: CONFIRMED -> PROCESSING, then {@link commitDtrChunk} in transactions of
     * `commitChunkSize` rows (a retry resumes after the last committed chunk: committed rows are
     * marked, and a log already stored is never inserted again), then in one transaction the
     * final stats (counted from the database, so exact after a retry), COMPLETED, the
     * `dtr.imported` audit entry and the processing jobs (F15). Returns the final stats, or null
     * when the batch is not CONFIRMED or PROCESSING (cancelled, or already completed).
     */
    async commitBatch(
      batchId: string,
      onProgress: (pct: number) => Promise<void> = async () => undefined,
    ): Promise<DtrImportStats | null> {
      const batch = await sequelize.transaction(async (t) => {
        const b = await repo.findBatch(batchId, t, true);
        if (b?.status === 'CONFIRMED') {
          return repo.updateBatch(batchId, { status: 'PROCESSING' }, null, t);
        }
        return b?.status === 'PROCESSING' ? b : null;
      });
      if (!batch) return null;
      const actorId = (batch.confirmedBy ?? batch.updatedBy)!;
      const correlationId = batch.commitJobId ?? batchId;
      const ctx = {
        batch,
        actorId,
        correlationId,
        repo,
        audit,
        lockedDates: (from: string, to: string, t: Transaction) =>
          periodsService.lockedDates(from, to, t),
        chunkSize: commitChunkSize,
      };
      const total = await repo.countPendingCommitRows(batchId);
      let done = 0;
      for (;;) {
        const n = await sequelize.transaction((t) => commitDtrChunk(ctx, t));
        if (n === 0) break;
        done += n;
        await onProgress((done / Math.max(total, 1)) * 95);
      }

      const stats = await sequelize.transaction(async (t) => {
        const locked = await getBatch(batchId, t, true);
        if (locked.status !== 'PROCESSING') return null;
        const final = await repo.commitStats(batchId, t);
        await repo.updateBatch(
          batchId,
          { status: 'COMPLETED', completedAt: new Date(), stats: final },
          null,
          t,
        );
        const jobIds = await enqueueBatchProcessing(locked, 'dtr.imported', actorId, t);
        await record(
          'dtr.imported',
          'attendance_import_batch',
          batchId,
          actorId,
          { correlationId },
          t,
          {
            before: { status: 'PROCESSING' },
            after: { status: 'COMPLETED', ...final, processJobs: jobIds.length },
          },
        );
        return final;
      });
      await onProgress(100);
      return stats;
    },

    /**
     * The last attempt of a commit job failed: FAILED with the stats of what was committed, and
     * processing of the range enqueued (the committed chunks' logs are stored). Audited as
     * dtr.failed.
     */
    async markCommitFailed(batchId: string, err: unknown, jobId: string): Promise<void> {
      await sequelize.transaction(async (t) => {
        const batch = await repo.findBatch(batchId, t, true);
        if (!batch || !['CONFIRMED', 'PROCESSING'].includes(batch.status)) return;
        const stats = await repo.commitStats(batchId, t);
        await repo.updateBatch(batchId, { status: 'FAILED', stats }, null, t);
        const actorId = batch.confirmedBy ?? batch.updatedBy;
        await enqueueBatchProcessing(batch, 'dtr.failed', actorId, t);
        await record(
          'dtr.failed',
          'attendance_import_batch',
          batchId,
          actorId,
          { correlationId: jobId },
          t,
          {
            before: { status: batch.status },
            after: {
              status: 'FAILED',
              step: 'commit',
              stats,
              message: err instanceof AppError ? err.message : 'The commit job failed',
            },
          },
        );
      });
    },

    /** Imported logs stored without an employee (doc 08 §5), grouped by employee number. */
    async unmatchedLogs(query: UnmatchedLogsQuery) {
      const { rows, total } = await repo.listUnmatched(query);
      return { data: rows, meta: { page: query.page, pageSize: query.pageSize, total } };
    },

    /**
     * Links unmatched logs (every number, or `employeeNoRaw`) to the live employee whose number
     * now matches: the only UPDATE raw logs allow, under the employees' advisory locks. A log on a
     * locked date (its Format B work date, else its own date) stays unmatched (`skippedLocked`),
     * and so does one dated before the hire or after the separation (`skippedNotEmployed`);
     * both stay listed. A relinked summary day gets
     * its declared break when it has none. One `dtr.relinked` audit entry per employee; then
     * processing of those employees over the range of each batch their logs came from, as the
     * import would have done had they existed (F15), sent in the same transaction.
     */
    async relink(actorId: string, input: RelinkLogsInput, meta: RequestMeta) {
      return sequelize.transaction(async (t) => {
        const no = input.employeeNoRaw ?? null;
        // Employee advisory locks before the log row locks, the order a commit chunk takes them
        // (it links logs too); an employee who appears in between is left for the next relink.
        const seen = await repo.relinkCandidates(no, t, false);
        const employeeIds = [...new Set(seen.map((c) => c.employeeId))].sort();
        await attendanceRepository.lockEmployees(employeeIds, t);
        const lockedIds = new Set(employeeIds);
        const candidates = (await repo.relinkCandidates(no, t)).filter((c) =>
          lockedIds.has(c.employeeId),
        );
        const dateOf = (c: RelinkCandidate) => c.raw?.workDate ?? c.date;
        const dates = candidates.map(dateOf).sort();
        const locked =
          dates.length > 0
            ? await periodsService.lockedDates(dates[0]!, dates.at(-1)!, t)
            : new Set<string>();
        const unlocked = candidates.filter((c) => !locked.has(dateOf(c)));
        const employed =
          dates.length > 0
            ? await employmentCheck(employeeIds, addDays(dates[0]!, -1), dates.at(-1)!, t)
            : () => false;
        // A date before the hire or after the separation (as validation rules it): not linked.
        const open = unlocked.filter((c) =>
          employed(c.employeeId, dateOf(c), c.deviceId !== DTR_SUMMARY_DEVICE_ID),
        );
        const linked = await repo.linkLogs(
          open.map((c) => ({ id: c.id, employeeId: c.employeeId })),
          t,
        );
        const breaks = new Map<
          string,
          { employeeId: string; workDate: string; minutes: number; batchId: string | null }
        >();
        for (const c of open) {
          const minutes = c.raw?.breakMinutes;
          if (c.raw?.workDate && typeof minutes === 'number') {
            breaks.set(`${c.employeeId}|${c.raw.workDate}`, {
              employeeId: c.employeeId,
              workDate: c.raw.workDate,
              minutes,
              batchId: c.batchId,
            });
          }
        }
        const declared = await repo.insertMissingBreaks([...breaks.values()], t);

        const byEmployee = new Map<string, RelinkCandidate[]>();
        for (const c of open)
          byEmployee.set(c.employeeId, [...(byEmployee.get(c.employeeId) ?? []), c]);
        for (const [employeeId, logs] of byEmployee) {
          const days = logs.map((l) => l.date).sort();
          await record('dtr.relinked', 'employee', employeeId, actorId, meta, t, {
            after: {
              employeeNo: logs[0]!.employeeNo,
              logCount: logs.length,
              from: days[0],
              to: days.at(-1),
              batchIds: [...new Set(logs.flatMap((l) => (l.batchId ? [l.batchId] : [])))].sort(),
              breaksDeclared: declared
                .filter((b) => b.employeeId === employeeId)
                .map((b) => ({ workDate: b.workDate, minutes: b.minutes })),
            },
          });
        }

        const jobIds: string[] = [];
        const batchIds = [...new Set(open.flatMap((c) => (c.batchId ? [c.batchId] : [])))];
        for (const b of await repo.batchRanges(batchIds)) {
          const ids = [...new Set(open.filter((c) => c.batchId === b.id).map((c) => c.employeeId))];
          jobIds.push(
            ...(await enqueueProcessJobsAround(
              ids,
              b.rangeStart,
              b.rangeEnd,
              'dtr.relinked',
              actorId,
              t,
            )),
          );
        }
        // Not expected (only imports store unmatched logs): each such log's own dates.
        for (const c of open.filter((l) => l.batchId === null)) {
          jobIds.push(
            ...(await enqueueProcessJobsAround(
              [c.employeeId],
              dateOf(c),
              dateOf(c),
              'dtr.relinked',
              actorId,
              t,
            )),
          );
        }
        return {
          linked,
          skippedLocked: candidates.length - unlocked.length,
          skippedNotEmployed: unlocked.length - open.length,
          employees: [...byEmployee].map(([employeeId, logs]) => ({
            employeeId,
            employeeNo: logs[0]!.employeeNo,
            logCount: logs.length,
          })),
          jobIds: [...new Set(jobIds)],
        };
      });
    },

    async listProfiles(query: DtrProfilesQuery) {
      const kinds = query.format ? [DTR_PROFILE_KINDS[query.format]] : DTR_KINDS;
      return (await profilesRepository.listProfiles(kinds)).map(toProfileDto);
    },

    /** Saves the batch's mapping under a name, for its format, keyed by its header signature. */
    async createProfile(actorId: string, input: CreateMappingProfileInput, meta: RequestMeta) {
      const batch = await getBatch(input.batchId);
      const mapping = dtrColumnMappingSchema.safeParse(batch.columnMapping);
      if (
        !batch.headers ||
        !mapping.success ||
        mappingProblem(batch.format, mapping.data) !== null
      ) {
        throw invalidState(
          'Map the batch (every required column, one field per column) before saving a profile',
        );
      }
      try {
        const profile = await sequelize.transaction(async (t) => {
          const row = await profilesRepository.insertProfile(
            {
              name: input.name,
              kind: DTR_PROFILE_KINDS[batch.format],
              headerSignature: headerSignature(batch.headers!),
              mapping: mapping.data,
              dateFormat: batch.dateFormat,
            },
            actorId,
            t,
          );
          await record(
            'mapping_profile.created',
            'import_mapping_profile',
            row.id,
            actorId,
            meta,
            t,
            { after: { ...toProfileDto(row), batchId: batch.id } },
          );
          return row;
        });
        return toProfileDto(profile);
      } catch (err) {
        const code = (err as { parent?: { code?: string } } | null)?.parent?.code;
        if (code === '23505') {
          throw new AppError(409, 'CONFLICT', 'A mapping profile with that name already exists', {
            field: 'name',
          });
        }
        throw err;
      }
    },

    async deleteProfile(actorId: string, id: string, meta: RequestMeta): Promise<void> {
      await sequelize.transaction(async (t) => {
        const before = await profilesRepository.findProfile(id, t, true, DTR_KINDS);
        if (!before) throw profileNotFound();
        await profilesRepository.deleteProfile(id, t, DTR_KINDS);
        await record('mapping_profile.deleted', 'import_mapping_profile', id, actorId, meta, t, {
          before: toProfileDto(before),
          after: { deleted: true },
        });
      });
    },
  };
}

export type DtrImportsService = ReturnType<typeof createDtrImportsService>;
export const dtrImportsService = createDtrImportsService();
