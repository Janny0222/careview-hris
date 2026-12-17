import { extname } from 'node:path';
import type { Readable } from 'node:stream';
import {
  EMPLOYEE_IMPORT_FIELDS,
  ORG_KINDS,
  type AuditAction,
  type ImportBatchStatus,
  type ImportCommitResult,
  type ImportFieldKey,
  type ImportStats,
  type OrgKind,
} from '@careview/shared';
import {
  columnMappingSchema,
  compileEmployeeNumberPattern,
  type CancelImportInput,
  type ConfirmImportInput,
  type ColumnMapping,
  type CreateMappingProfileInput,
  type ImportMappingInput,
  type ImportRowsQuery,
  type ListImportsQuery,
  type UpdateMappingProfileInput,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { env } from '../../config/env.ts';
import { sequelize } from '../../db/sequelize.ts';
import { storage as defaultStorage, type StorageDriver } from '../../integrations/storage/index.ts';
import { enqueue } from '../../jobs/progress.ts';
import { QUEUES } from '../../jobs/queues.ts';
import { AppError } from '../../utils/app-error.ts';
import { decrypt, encrypt } from '../../utils/crypto.ts';
import { todayInManila } from '../../utils/dates.ts';
import { sniffFile } from '../../utils/file-sniff.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { cleanFileName } from '../documents/documents.service.ts';
import { employeesRepository } from '../employees/employees.repository.ts';
import {
  employeesService as defaultEmployeesService,
  type EmployeesService,
} from '../employees/index.ts';
import { createFilesService, File, filesService, type FilesService } from '../files/index.ts';
import {
  organizationService as defaultOrganizationService,
  type OrganizationService,
  type OrgRefResult,
} from '../organization/organization.service.ts';
import { commitRows, emptyCommitResult } from './commit-rows.ts';
import {
  importsRepository,
  type BatchRow,
  type ImportsRepository,
  type ProfileRow,
  type StagedRow,
} from './imports.repository.ts';
import {
  buildErrorReport,
  cellToString,
  detectHeader,
  headerSignature,
  readCsv,
  readXlsx,
  type CellValue,
  type HeaderDetection,
} from '../../lib/spreadsheet/index.ts';
import { buildTemplate } from './parse/template.ts';
import { validateRows, type RowPayload, type SourceRow } from './validate-rows.ts';

export type SourceKind = 'xlsx' | 'csv';

const MIME: Record<SourceKind, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};
export const XLSX_MIME = MIME.xlsx;

/** Rows kept per sheet at upload: the 20 scanned for the header plus a few samples. */
const DETECT_ROWS = 30;
const SAMPLE_ROWS = 3;
const ROW_CHUNK = 500;
/**
 * Rows per commit transaction. Small, because a chunk holds the global audit-chain lock from its
 * first audited write until it commits, and every audited action in the system waits on it.
 */
const COMMIT_CHUNK = 50;
const MAPPABLE: readonly ImportBatchStatus[] = ['PARSED', 'MAPPED', 'VALIDATED'];
const CANCELLABLE: readonly ImportBatchStatus[] = [
  'UPLOADED',
  'PARSED',
  'MAPPED',
  'VALIDATING',
  'VALIDATED',
];

interface SheetRow {
  sheetName: string;
  /** 1-based sheet row. */
  rowNo: number;
  cells: CellValue[];
  numFmts: (string | undefined)[];
}

const batchNotFound = () => new AppError(404, 'NOT_FOUND', 'Import batch not found');
const profileNotFound = () => new AppError(404, 'NOT_FOUND', 'Mapping profile not found');
const invalidState = (message: string) => new AppError(409, 'INVALID_STATE', message);
const staleVersion = (what: string) =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    `The ${what} was changed by someone else; reload and try again`,
  );
const badRequest = (message: string, field?: string) =>
  new AppError(400, 'VALIDATION_FAILED', message, field ? { field } : undefined);

/** `.xlsx` or `.csv` by content; a `.csv` that is not UTF-8 gets the save-as hint (F19). */
export function sniffImportFile(buf: Buffer, name: string): SourceKind {
  const type = sniffFile(buf, name);
  if (type === 'xlsx' || type === 'csv') return type;
  if (extname(name).toLowerCase() === '.csv') {
    throw new AppError(422, 'FILE_REJECTED', 'Save the file as CSV UTF-8');
  }
  throw new AppError(
    422,
    'FILE_REJECTED',
    'Only .xlsx workbooks and .csv files whose content matches their extension are accepted.',
  );
}

/** Every row of every sheet (blank rows are not emitted, so `rowNo` places them). */
async function* readSheetRows(
  buf: Buffer,
  kind: SourceKind,
  maxRows: number,
  onWorkbook?: (info: { date1904: boolean }) => void,
): AsyncGenerator<SheetRow> {
  if (kind === 'xlsx') {
    yield* readXlsx(buf, { maxRows, ...(onWorkbook && { onWorkbook }) });
    return;
  }
  onWorkbook?.({ date1904: false });
  const rows = readCsv(buf, maxRows);
  for (const [i, cells] of rows.entries()) {
    yield { sheetName: 'CSV', rowNo: i + 1, cells, numFmts: [] };
  }
}

/** Header cells as text, without trailing empty cells. */
function headerTexts(cells: CellValue[]): string[] {
  const texts = cells.map(cellToString);
  while (texts.length > 0 && texts[texts.length - 1] === '') texts.pop();
  return texts;
}

/** Alias matches a row needs to count as the employee import header. */
const EMPLOYEE_MIN_HEADER_MATCHES = 3;

export interface Detection extends HeaderDetection<ImportFieldKey> {
  headers: string[];
  sampleRows: string[][];
}

const noHeader = () =>
  new AppError(
    422,
    'FILE_REJECTED',
    'No header row was found. The first 20 rows of a sheet must name the columns (for example Employee Number, Last Name, First Name).',
  );

/** Reads the whole file (enforcing every limit) and finds the header row. */
export async function detectFile(
  buf: Buffer,
  kind: SourceKind,
  maxRows: number,
): Promise<Detection> {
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
  const found = detectHeader(grids, EMPLOYEE_IMPORT_FIELDS, EMPLOYEE_MIN_HEADER_MATCHES);
  if (!found) throw noHeader();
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

async function toBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

function plusYears(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y + years, m - 1, d)).toISOString().slice(0, 10);
}

export interface BatchDto {
  id: string;
  originalName: string;
  fileSha256: string;
  status: ImportBatchStatus;
  sheetName: string | null;
  headerRow: number | null;
  headers: string[] | null;
  mapping: ColumnMapping | null;
  dateFormat: string;
  mappingProfileId: string | null;
  mode: string | null;
  sensitiveGroups: string[];
  stats: ImportStats | null;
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

export function toBatchDto(b: BatchRow): BatchDto {
  return {
    id: b.id,
    originalName: b.originalName,
    fileSha256: b.fileSha256,
    status: b.status,
    sheetName: b.sheetName,
    headerRow: b.headerRow,
    headers: b.headers,
    mapping: b.columnMapping,
    dateFormat: b.dateFormat,
    mappingProfileId: b.mappingProfileId,
    mode: b.mode,
    sensitiveGroups: b.sensitiveGroups,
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

export function toProfileDto(p: ProfileRow) {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    headerSignature: p.headerSignature,
    mapping: p.mapping,
    dateFormat: p.dateFormat,
    version: p.version,
    createdAt: iso(p.createdAt)!,
    updatedAt: iso(p.updatedAt)!,
  };
}

export interface UploadedImportFile {
  buffer: Buffer;
  originalName: string;
}

export interface ImportDownload {
  stream: Readable;
  mime: string;
  originalName: string;
}

export interface ImportsDeps {
  repo?: ImportsRepository;
  storage?: StorageDriver;
  files?: FilesService;
  audit?: AuditService;
  organization?: OrganizationService;
  today?: () => string;
  maxRows?: number;
  employees?: EmployeesService;
  /** Rows per commit transaction (F10: tests use a small one). */
  commitChunkSize?: number;
}

const mappingSnapshot = (b: BatchRow) => ({
  sheetName: b.sheetName,
  headerRow: b.headerRow,
  mapping: b.columnMapping,
  dateFormat: b.dateFormat,
});

export function createImportsService(deps: ImportsDeps = {}) {
  const repo = deps.repo ?? importsRepository;
  const storage = deps.storage ?? defaultStorage;
  const files = deps.files ?? (deps.storage ? createFilesService(storage) : filesService);
  const audit = deps.audit ?? auditService;
  const organization = deps.organization ?? defaultOrganizationService;
  const today = deps.today ?? (() => todayInManila());
  const maxRows = deps.maxRows ?? env.IMPORT_MAX_ROWS;
  const employees = deps.employees ?? defaultEmployeesService;
  const commitChunkSize = deps.commitChunkSize ?? COMMIT_CHUNK;

  function record(
    action: AuditAction,
    resourceType: 'employee_import_batch' | 'import_mapping_profile',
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

  async function loadSource(batch: BatchRow): Promise<{ buf: Buffer; kind: SourceKind }> {
    const file = await File.findByPk(batch.fileId);
    if (!file) throw new AppError(404, 'NOT_FOUND', 'The import file is missing');
    const buf = await toBuffer(await storage.getStream(file.storageKey));
    return { buf, kind: file.mime === MIME.csv ? 'csv' : 'xlsx' };
  }

  /** The data rows of the mapped sheet (below the header row), numbered from 1. */
  async function dataRows(batch: BatchRow): Promise<{ rows: SourceRow[]; date1904: boolean }> {
    const headerRow = batch.headerRow ?? 1;
    const { buf, kind } = await loadSource(batch);
    let date1904 = false;
    const rows: SourceRow[] = [];
    for await (const row of readSheetRows(buf, kind, maxRows, (i) => (date1904 = i.date1904))) {
      if (row.sheetName !== batch.sheetName || row.rowNo <= headerRow) continue;
      rows.push({ rowNo: row.rowNo - headerRow, cells: row.cells, numFmts: row.numFmts });
    }
    return { rows, date1904 };
  }

  /** Stores an error-report workbook (kept 2 years); the caller deletes the blob on rollback. */
  function storeReport(batchId: string, report: Buffer, actorId: string, t: Transaction) {
    return files.store(
      {
        buffer: report,
        originalName: `import-errors-${batchId}.xlsx`,
        mime: MIME.xlsx,
        prefix: 'import-reports',
        requiresScan: false,
        uploadedBy: actorId,
        retentionUntil: plusYears(today(), 2),
      },
      t,
    );
  }

  async function getBatch(id: string, t?: Transaction, lock = false): Promise<BatchRow> {
    const batch = await repo.findBatch(id, t, lock);
    if (!batch) throw batchNotFound();
    return batch;
  }

  /** The header row of one sheet, or 400 when the sheet or row is missing. */
  async function headersAt(batch: BatchRow, sheetName: string, headerRow: number) {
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

  async function settings() {
    const pad = Number(await repo.setting('import.employeeNoPadLength'));
    let numberPattern: RegExp | null;
    try {
      numberPattern = compileEmployeeNumberPattern(await employeesRepository.numberPattern());
    } catch {
      throw new AppError(
        422,
        'INVALID_STATE',
        'The employee number pattern setting is not a valid pattern; correct it in Settings',
      );
    }
    return { padLength: Number.isInteger(pad) && pad > 0 ? pad : 0, numberPattern };
  }

  function statsOf(rows: { status: string; action: string }[]): ImportStats {
    const s: ImportStats = {
      total: rows.length,
      valid: 0,
      warning: 0,
      invalid: 0,
      duplicate: 0,
      new: 0,
      update: 0,
    };
    for (const r of rows) {
      if (r.status === 'VALID') s.valid += 1;
      else if (r.status === 'WARNING') s.warning += 1;
      else if (r.status === 'INVALID') s.invalid += 1;
      else if (r.status === 'DUPLICATE') s.duplicate += 1;
      if (r.status === 'VALID' || r.status === 'WARNING') {
        if (r.action === 'CREATE') s.new += 1;
        if (r.action === 'UPDATE') s.update += 1;
      }
    }
    return s;
  }

  return {
    /** The blank template with drop-downs of the live organization codes. */
    async template(): Promise<Buffer> {
      const codes = async (kind: OrgKind) =>
        (await organization.listActive(kind)).map((r) => r.code);
      const [branch, department, position, costCenter, employmentType] = await Promise.all(
        ORG_KINDS.map(codes),
      );
      return buildTemplate({
        branch: branch!,
        department: department!,
        position: position!,
        costCenter: costCenter!,
        employmentType: employmentType!,
      });
    },

    /**
     * Stores the file (no scan: Decision 10; kept 2 years), detects the header and applies a saved
     * profile whose header signature matches (status MAPPED), else PARSED. Audited with the
     * sha256 only, never the contents.
     */
    async upload(actorId: string, file: UploadedImportFile, meta: RequestMeta) {
      const originalName = cleanFileName(file.originalName);
      const kind = sniffImportFile(file.buffer, originalName);
      const detection = await detectFile(file.buffer, kind, maxRows);
      const profile = await repo.profileForSignature(headerSignature(detection.headers));
      let storageKey: string | undefined;
      try {
        const batch = await sequelize.transaction(async (t) => {
          const stored = await files.store(
            {
              buffer: file.buffer,
              originalName,
              mime: MIME[kind],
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
          await record('import.uploaded', 'employee_import_batch', row.id, actorId, meta, t, {
            after: {
              fileId: stored.id,
              sha256: stored.sha256,
              originalName,
              sizeBytes: file.buffer.length,
              status: row.status,
              sheetName: row.sheetName,
              headerRow: row.headerRow,
              mappingProfileId: row.mappingProfileId,
            },
          });
          return row;
        });
        const { headers, sampleRows, ...found } = detection;
        return {
          batch: toBatchDto(batch),
          detection: { ...found, headers },
          sampleRows,
          profileApplied: profile !== null,
        };
      } catch (err) {
        if (storageKey) await storage.delete(storageKey).catch(() => undefined);
        throw err;
      }
    },

    async list(query: ListImportsQuery) {
      const { rows, total } = await repo.listBatches(query);
      return {
        data: rows.map(toBatchDto),
        meta: { page: query.page, pageSize: query.pageSize, total },
      };
    },

    async get(id: string): Promise<BatchDto> {
      return toBatchDto(await getBatch(id));
    },

    /** Sets the mapping (from PARSED, MAPPED or VALIDATED) and discards any staged rows. */
    async setMapping(actorId: string, id: string, input: ImportMappingInput, meta: RequestMeta) {
      const current = await getBatch(id);
      if (!MAPPABLE.includes(current.status)) {
        throw invalidState(`A batch that is ${current.status} cannot be re-mapped`);
      }
      const headers = await headersAt(current, input.sheetName, input.headerRow);
      const tooFar = Object.entries(input.mapping).find(([, col]) => col >= headers.length);
      if (tooFar) throw badRequest('A mapped column is outside the header row', tooFar[0]);
      const updated = await sequelize.transaction(async (t) => {
        const before = await getBatch(id, t, true);
        if (!MAPPABLE.includes(before.status)) {
          throw invalidState(`A batch that is ${before.status} cannot be re-mapped`);
        }
        if (before.version !== input.version) throw staleVersion('import batch');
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
        await record('import.mapped', 'employee_import_batch', id, actorId, meta, t, {
          before: { status: before.status, ...mappingSnapshot(before) },
          after: { status: after.status, ...mappingSnapshot(after) },
        });
        return after;
      });
      return toBatchDto(updated);
    },

    /** MAPPED -> VALIDATING and the validate job, in one transaction. */
    async requestValidation(actorId: string, id: string): Promise<{ jobId: string }> {
      return sequelize.transaction(async (t) => {
        const batch = await getBatch(id, t, true);
        if (batch.status !== 'MAPPED') {
          throw invalidState(`Only a MAPPED batch can be validated; this one is ${batch.status}`);
        }
        const jobId = await enqueue(
          QUEUES.employeeImport,
          { batchId: id, step: 'validate' },
          { transaction: t, singletonKey: id, createdBy: actorId },
        );
        await repo.updateBatch(id, { status: 'VALIDATING', validateJobId: jobId }, actorId, t);
        return { jobId };
      });
    },

    /**
     * The validate job: re-reads the file, validates every mapped row, stages the rows (payload
     * encrypted) in chunks, writes the stats and the error report (INVALID and DUPLICATE rows)
     * and sets VALIDATED. Idempotent: a retry replaces the staged rows. Returns null when the
     * batch is no longer VALIDATING (cancelled meanwhile).
     */
    async validateBatch(
      batchId: string,
      onProgress: (pct: number) => Promise<void> = async () => undefined,
    ): Promise<ImportStats | null> {
      const batch = await repo.findBatch(batchId);
      if (!batch) return null;
      if (batch.status === 'VALIDATED') return batch.stats;
      if (batch.status !== 'VALIDATING') return null;
      const mapping = batch.columnMapping ?? {};

      const { rows, date1904 } = await dataRows(batch);

      const refCache = new Map<string, Promise<OrgRefResult>>();
      const validated = await validateRows(
        rows,
        {
          mapping,
          dateFormat: batch.dateFormat,
          date1904,
          ...(await settings()),
          today: today(),
          resolveRef(orgKind, value) {
            const key = `${orgKind}:${value.toUpperCase()}`;
            if (!refCache.has(key))
              refCache.set(key, organization.resolveRefStrict(orgKind, value));
            return refCache.get(key)!;
          },
          employeesByNo: (nos) => repo.employeesByNo(nos),
          employeesByGovHash: (type, hashes) => repo.employeesByGovHash(type, hashes),
          employeesByCompanyEmail: (emails) => repo.employeesByCompanyEmail(emails),
          findRecord: (employeeId) => employeesRepository.findRecord(employeeId, today()),
          async govIdHashes(employeeId) {
            const row = await employeesRepository.govIds(employeeId);
            return {
              sss: (row?.sss_hash as string | null) ?? null,
              philhealth: (row?.philhealth_hash as string | null) ?? null,
              pagibig: (row?.pagibig_hash as string | null) ?? null,
              tin: (row?.tin_hash as string | null) ?? null,
            };
          },
          latestHistory: (employeeId) => repo.latestHistory(employeeId),
        },
        (pct) => onProgress(pct * 0.8),
      );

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
            const stored = await storeReport(batchId, report, actorId!, t);
            reportKey = stored.storageKey;
            reportId = stored.id;
          }
          await repo.deleteRows(batchId, t);
          for (let i = 0; i < validated.length; i += ROW_CHUNK) {
            const chunk: StagedRow[] = validated.slice(i, i + ROW_CHUNK).map((r) => ({
              rowNo: r.rowNo,
              employeeNo: r.employeeNo,
              payloadEnc: encrypt(JSON.stringify(r.payload)),
              status: r.status,
              action: r.action,
              issues: r.issues,
            }));
            await repo.insertRows(batchId, chunk, t);
            await onProgress(80 + ((i + chunk.length) / validated.length) * 19);
          }
          await repo.updateBatch(
            batchId,
            { status: 'VALIDATED', stats, errorReportFileId: reportId },
            null,
            t,
          );
          await record('import.validated', 'employee_import_batch', batchId, actorId, meta, t, {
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
          'import.failed',
          'employee_import_batch',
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

    /**
     * VALIDATED -> CONFIRMED (under the batch row lock) with the commit job enqueued in the same
     * transaction. A second confirm finds the batch CONFIRMED: 409 INVALID_STATE, no second job.
     */
    async confirm(
      actorId: string,
      id: string,
      input: ConfirmImportInput,
      meta: RequestMeta,
    ): Promise<{ jobId: string }> {
      return sequelize.transaction(async (t) => {
        const before = await getBatch(id, t, true);
        if (before.status !== 'VALIDATED') {
          throw invalidState(
            `Only a VALIDATED batch can be confirmed; this one is ${before.status}`,
          );
        }
        if (before.version !== input.version) throw staleVersion('import batch');
        const sensitiveGroups = [...new Set(input.sensitiveGroups)];
        const jobId = await enqueue(
          QUEUES.employeeImport,
          { batchId: id, step: 'commit' },
          // Not the validate job's key: that job may still be listed as created or retrying.
          { transaction: t, singletonKey: `${id}:commit`, createdBy: actorId },
        );
        const after = await repo.updateBatch(
          id,
          {
            status: 'CONFIRMED',
            mode: input.mode,
            sensitiveGroups,
            reason: input.reason ?? null,
            confirmedBy: actorId,
            confirmedAt: new Date(),
            commitJobId: jobId,
          },
          actorId,
          t,
        );
        await record(
          'import.confirmed',
          'employee_import_batch',
          id,
          actorId,
          { ...meta, correlationId: id },
          t,
          {
            before: { status: before.status },
            after: { status: after.status, mode: after.mode, sensitiveGroups, stats: after.stats },
            reason: input.reason,
          },
        );
        return { jobId };
      });
    },

    /**
     * The commit job: CONFIRMED -> PROCESSING, then {@link commitRows} in chunks (resuming after
     * the last committed chunk on a retry), then the error report (invalid, duplicate, skipped
     * and failed rows), the batch totals in `stats.committed`, COMPLETED and import.completed.
     * Returns what this call did: all zeros for a batch that is already completed.
     */
    async commitBatch(
      batchId: string,
      onProgress: (pct: number) => Promise<void> = async () => undefined,
    ): Promise<ImportCommitResult> {
      const batch = await sequelize.transaction(async (t) => {
        const b = await repo.findBatch(batchId, t, true);
        if (b?.status === 'CONFIRMED') {
          return repo.updateBatch(batchId, { status: 'PROCESSING' }, null, t);
        }
        return b?.status === 'PROCESSING' ? b : null;
      });
      if (!batch) return emptyCommitResult();
      const actorId = (batch.confirmedBy ?? batch.updatedBy)!;

      const result = await commitRows({
        batch,
        repo,
        employees,
        chunkSize: commitChunkSize,
        today: today(),
        onChunk: (done, total) => onProgress((done / Math.max(total, 1)) * 90),
      });

      const failedRows = await repo.reportRows(batchId);
      let report: Buffer | null = null;
      if (failedRows.length > 0) {
        const cells = new Map((await dataRows(batch)).rows.map((r) => [r.rowNo, r.cells]));
        report = await buildErrorReport(
          batch.headers ?? [],
          failedRows.map((r) => ({
            rowNo: r.rowNo,
            cells: (cells.get(r.rowNo) ?? []).map(cellToString),
            status: r.status,
            codes: r.issues.map((i) => i.code),
            messages: r.issues.map((i) => i.message),
          })),
        );
      }

      let reportKey: string | undefined;
      try {
        await sequelize.transaction(async (t) => {
          const locked = await getBatch(batchId, t, true);
          if (locked.status !== 'PROCESSING') return;
          const totals = await repo.commitTotals(batchId, t);
          const stored = report ? await storeReport(batchId, report, actorId, t) : null;
          reportKey = stored?.storageKey;
          await repo.updateBatch(
            batchId,
            {
              status: 'COMPLETED',
              completedAt: new Date(),
              stats: { ...locked.stats!, committed: totals },
              errorReportFileId: stored?.id ?? null,
            },
            null,
            t,
          );
          await record(
            'import.completed',
            'employee_import_batch',
            batchId,
            actorId,
            { correlationId: batchId },
            t,
            { before: { status: 'PROCESSING' }, after: { status: 'COMPLETED', ...totals } },
          );
        });
      } catch (err) {
        if (reportKey) await storage.delete(reportKey).catch(() => undefined);
        throw err;
      }
      await onProgress(100);
      return result;
    },

    /** The last attempt of a commit job failed: FAILED, audited as import.failed. */
    async markCommitFailed(batchId: string, err: unknown): Promise<void> {
      await sequelize.transaction(async (t) => {
        const batch = await repo.findBatch(batchId, t, true);
        if (!batch || !['CONFIRMED', 'PROCESSING'].includes(batch.status)) return;
        await repo.updateBatch(batchId, { status: 'FAILED' }, null, t);
        await record(
          'import.failed',
          'employee_import_batch',
          batchId,
          batch.confirmedBy ?? batch.updatedBy,
          { correlationId: batchId },
          t,
          {
            before: { status: batch.status },
            after: {
              status: 'FAILED',
              step: 'commit',
              message: err instanceof AppError ? err.message : 'The commit job failed',
            },
          },
        );
      });
    },

    /** Staged rows with their issues; an UPDATE row carries its diff (gov IDs as last 4 only). */
    async rows(id: string, query: ImportRowsQuery) {
      await getBatch(id);
      const { rows, total } = await repo.listRows(id, query);
      const data = rows.map((r) => {
        const payload = JSON.parse(decrypt(r.payloadEnc)) as RowPayload;
        return {
          rowNo: r.rowNo,
          employeeNo: r.employeeNo,
          status: r.status,
          action: r.action,
          issues: r.issues,
          lastName: (payload.values.lastName as string | undefined) ?? null,
          firstName: (payload.values.firstName as string | undefined) ?? null,
          ...(r.action === 'UPDATE' && { diff: payload.diff }),
        };
      });
      return { data, meta: { page: query.page, pageSize: query.pageSize, total } };
    },

    /** Any state before CONFIRMED; the staged rows (with their encrypted payloads) are dropped. */
    async cancel(actorId: string, id: string, input: CancelImportInput, meta: RequestMeta) {
      const after = await sequelize.transaction(async (t) => {
        const before = await getBatch(id, t, true);
        if (!CANCELLABLE.includes(before.status)) {
          throw invalidState(`A batch that is ${before.status} cannot be cancelled`);
        }
        await repo.deleteRows(id, t);
        const row = await repo.updateBatch(id, { status: 'CANCELLED' }, actorId, t);
        await record('import.cancelled', 'employee_import_batch', id, actorId, meta, t, {
          before: { status: before.status },
          after: { status: row.status },
          reason: input.reason,
        });
        return row;
      });
      return toBatchDto(after);
    },

    /**
     * Opens the batch's error report (it holds the raw cells of the failed rows, gov IDs
     * included) and audits the download, like a document download (doc 10 §5).
     */
    async errorReport(id: string, actorId: string, meta: RequestMeta): Promise<ImportDownload> {
      const batch = await getBatch(id);
      const fileId = batch.errorReportFileId;
      if (!fileId) {
        throw new AppError(404, 'NOT_FOUND', 'This batch has no error report');
      }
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
          record('import.error_report_downloaded', 'employee_import_batch', id, actorId, meta, t, {
            after: { fileId },
          }),
        );
      } catch (err) {
        opened.stream.destroy();
        throw err;
      }
      return {
        stream: opened.stream,
        mime: opened.row.mime,
        originalName: opened.row.originalName,
      };
    },

    async listProfiles() {
      return (await repo.listProfiles()).map(toProfileDto);
    },

    /** Saves the batch's mapping under a name, keyed by its header signature. */
    async createProfile(actorId: string, input: CreateMappingProfileInput, meta: RequestMeta) {
      const batch = await getBatch(input.batchId);
      if (!batch.headers || !columnMappingSchema.safeParse(batch.columnMapping).success) {
        throw invalidState(
          'Map the batch (Employee Number included, one field per column) before saving a profile',
        );
      }
      try {
        const profile = await sequelize.transaction(async (t) => {
          const row = await repo.insertProfile(
            {
              name: input.name,
              headerSignature: headerSignature(batch.headers!),
              mapping: batch.columnMapping!,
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
            {
              after: { ...toProfileDto(row), batchId: batch.id },
            },
          );
          return row;
        });
        return toProfileDto(profile);
      } catch (err) {
        throw mapProfileError(err);
      }
    },

    async updateProfile(
      actorId: string,
      id: string,
      input: UpdateMappingProfileInput,
      meta: RequestMeta,
    ) {
      const { version, ...changes } = input;
      try {
        const profile = await sequelize.transaction(async (t) => {
          const before = await repo.findProfile(id, t, true);
          if (!before) throw profileNotFound();
          const after = await repo.updateProfile(id, version, changes, actorId, t);
          if (!after) throw staleVersion('mapping profile');
          await record('mapping_profile.updated', 'import_mapping_profile', id, actorId, meta, t, {
            before: toProfileDto(before),
            after: toProfileDto(after),
          });
          return after;
        });
        return toProfileDto(profile);
      } catch (err) {
        throw mapProfileError(err);
      }
    },

    async deleteProfile(actorId: string, id: string, meta: RequestMeta): Promise<void> {
      await sequelize.transaction(async (t) => {
        const before = await repo.findProfile(id, t, true);
        if (!before) throw profileNotFound();
        await repo.deleteProfile(id, t);
        await record('mapping_profile.deleted', 'import_mapping_profile', id, actorId, meta, t, {
          before: toProfileDto(before),
          after: { deleted: true },
        });
      });
    },
  };
}

function mapProfileError(err: unknown): unknown {
  const code = (err as { parent?: { code?: string } } | null)?.parent?.code;
  if (code === '23505') {
    return new AppError(409, 'CONFLICT', 'A mapping profile with that name already exists', {
      field: 'name',
    });
  }
  return err;
}

export type ImportsService = ReturnType<typeof createImportsService>;
export const importsService = createImportsService();
