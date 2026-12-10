import { basename } from 'node:path';
import type { Readable } from 'node:stream';
import type { AuditAction } from '@careview/shared';
import type {
  ArchiveDocumentInput,
  CreateDocumentInput,
  UpdateDocumentInput,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { storage as defaultStorage, type StorageDriver } from '../../integrations/storage/index.ts';
import { AppError } from '../../utils/app-error.ts';
import { sniffFile } from '../../utils/file-sniff.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { employeesRepository } from '../employees/employees.repository.ts';
import { createFilesService, filesService, type FilesService } from '../files/index.ts';
import {
  documentsRepository,
  type DocumentRow,
  type DocumentsRepository,
} from './documents.repository.ts';

export interface DocumentDto {
  id: string;
  employeeId: string;
  category: string;
  title: string;
  employeeVisible: boolean;
  version: number;
  scanStatus: string;
  createdAt: string;
  file: { originalName: string; mime: string; sizeBytes: number };
}

export function toDocumentDto(d: DocumentRow): DocumentDto {
  return {
    id: d.id,
    employeeId: d.employeeId,
    category: d.category,
    title: d.title,
    employeeVisible: d.employeeVisible,
    version: d.version,
    scanStatus: d.scanStatus,
    createdAt: new Date(d.createdAt).toISOString(),
    file: { originalName: d.originalName, mime: d.mime, sizeBytes: Number(d.sizeBytes) },
  };
}

/** What the upload route hands over: the buffered part. */
export interface UploadedFile {
  buffer: Buffer;
  originalName: string;
}

export interface DocumentDownload {
  stream: Readable;
  mime: string;
  originalName: string;
}

const MIME = { pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg' } as const;

const notFound = () => new AppError(404, 'NOT_FOUND', 'Document not found');

/** A client-supplied file name reduced to a plain, printable base name. */
export function cleanFileName(raw: string): string {
  const base = basename(raw.replace(/\\/g, '/'))
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return (base || 'document').slice(0, 200);
}

const isMissingBlob = (err: unknown) => (err as { code?: string } | null)?.code === 'ENOENT';

export interface DocumentsDeps {
  repo?: DocumentsRepository;
  files?: FilesService;
  storage?: StorageDriver;
  audit?: AuditService;
  employeeExists?: (id: string) => Promise<boolean>;
  employeeIdOfUser?: (userId: string) => Promise<string | null>;
}

export function createDocumentsService(deps: DocumentsDeps = {}) {
  const repo = deps.repo ?? documentsRepository;
  const storage = deps.storage ?? defaultStorage;
  const files = deps.files ?? (deps.storage ? createFilesService(storage) : filesService);
  const audit = deps.audit ?? auditService;
  const employeeExists = deps.employeeExists ?? ((id) => employeesRepository.exists(id));
  const employeeIdOfUser =
    deps.employeeIdOfUser ?? ((id) => employeesRepository.employeeIdOfUser(id));

  function record(
    action: AuditAction,
    docId: string,
    actorId: string,
    meta: RequestMeta,
    t: Transaction,
    change: { before?: unknown; after: unknown; reason?: string },
  ) {
    return audit.record(
      {
        action,
        resourceType: 'employee_document',
        resourceId: docId,
        actorUserId: actorId,
        actorIp: meta.ip,
        correlationId: meta.correlationId,
        ...(change.before != null && { before: change.before }),
        after: change.after,
        ...(change.reason !== undefined && { reason: change.reason }),
      },
      { transaction: t },
    );
  }

  const snapshot = (d: DocumentRow) => ({
    employeeId: d.employeeId,
    title: d.title,
    category: d.category,
    employeeVisible: d.employeeVisible,
    version: d.version,
    fileId: d.fileId,
  });

  /** A live document of exactly this employee, or 404 (a mismatched path never leaks another's). */
  async function ownedBy(employeeId: string, docId: string, t?: Transaction, lock = false) {
    const doc = await repo.find(docId, t, lock);
    if (!doc || doc.employeeId !== employeeId || doc.archivedAt) throw notFound();
    return doc;
  }

  async function requireEmployee(id: string): Promise<void> {
    if (!(await employeeExists(id))) throw new AppError(404, 'NOT_FOUND', 'Employee not found');
  }

  /** Opens the blob (409 when it is quarantined or gone) and audits the download. */
  async function open(
    doc: DocumentRow,
    actorId: string,
    via: 'employee' | 'self',
    meta: RequestMeta,
  ): Promise<DocumentDownload> {
    let opened;
    try {
      opened = await files.openForDownload(doc.fileId);
    } catch (err) {
      if (isMissingBlob(err)) {
        throw new AppError(409, 'FILE_NOT_AVAILABLE', 'This file is not available for download.');
      }
      throw err;
    }
    try {
      await sequelize.transaction((t) =>
        record('document.downloaded', doc.id, actorId, meta, t, {
          after: { employeeId: doc.employeeId, fileId: doc.fileId, via },
        }),
      );
    } catch (err) {
      opened.stream.destroy();
      throw err;
    }
    return { stream: opened.stream, mime: opened.row.mime, originalName: opened.row.originalName };
  }

  /** The employee behind a session, or 404 when the account is not linked to one. */
  async function ownEmployeeId(userId: string): Promise<string> {
    const id = await employeeIdOfUser(userId);
    if (!id) throw new AppError(404, 'NOT_FOUND', 'No employee record is linked to your account');
    return id;
  }

  return {
    async list(employeeId: string): Promise<DocumentRow[]> {
      await requireEmployee(employeeId);
      return repo.list(employeeId);
    },

    /**
     * Stores the blob, the file row, the scan job, the document row and the audit row. The blob is
     * written before the transaction can fail, so any failure up to the commit removes it; after
     * the commit the blob belongs to a live document and is never removed.
     */
    async upload(
      actorId: string,
      employeeId: string,
      input: CreateDocumentInput,
      file: UploadedFile,
      meta: RequestMeta,
    ): Promise<DocumentRow> {
      const originalName = cleanFileName(file.originalName);
      const type = sniffFile(file.buffer, originalName);
      if (type !== 'pdf' && type !== 'png' && type !== 'jpeg') {
        throw new AppError(
          422,
          'FILE_REJECTED',
          'Only PDF, PNG and JPEG files whose content matches their extension are accepted.',
        );
      }
      await requireEmployee(employeeId);
      let storageKey: string | undefined;
      let id: string;
      try {
        id = await sequelize.transaction(async (t) => {
          const stored = await files.store(
            {
              buffer: file.buffer,
              originalName,
              mime: MIME[type],
              prefix: 'documents',
              requiresScan: true,
              uploadedBy: actorId,
            },
            t,
          );
          storageKey = stored.storageKey;
          const docId = await repo.insert(
            {
              employeeId,
              category: input.category,
              fileId: stored.id,
              title: input.title,
              employeeVisible: input.employeeVisible,
              actorId,
            },
            t,
          );
          const doc = (await repo.find(docId, t))!;
          await record('document.uploaded', docId, actorId, meta, t, { after: snapshot(doc) });
          return docId;
        });
      } catch (err) {
        if (storageKey) await storage.delete(storageKey).catch(() => undefined);
        throw err;
      }
      // Outside the try: the document is committed, so a failed re-read must not delete its blob.
      return (await repo.find(id))!;
    },

    async update(
      actorId: string,
      employeeId: string,
      docId: string,
      input: UpdateDocumentInput,
      meta: RequestMeta,
    ): Promise<DocumentRow> {
      await sequelize.transaction(async (t) => {
        const before = await ownedBy(employeeId, docId, t, true);
        if (before.version !== input.version) {
          throw new AppError(
            409,
            'VERSION_CONFLICT',
            'The document was changed by someone else; reload and try again',
          );
        }
        await repo.update(docId, input, actorId, t);
        const after = (await repo.find(docId, t))!;
        await record('document.updated', docId, actorId, meta, t, {
          before: snapshot(before),
          after: snapshot(after),
        });
      });
      return (await repo.find(docId))!;
    },

    async archive(
      actorId: string,
      employeeId: string,
      docId: string,
      input: ArchiveDocumentInput,
      meta: RequestMeta,
    ): Promise<void> {
      await sequelize.transaction(async (t) => {
        const before = await ownedBy(employeeId, docId, t, true);
        await repo.archive(docId, actorId, t);
        await record('document.archived', docId, actorId, meta, t, {
          before: snapshot(before),
          after: { ...snapshot(before), version: before.version + 1, archived: true },
          reason: input.reason,
        });
      });
    },

    async download(
      actorId: string,
      employeeId: string,
      docId: string,
      meta: RequestMeta,
    ): Promise<DocumentDownload> {
      return open(await ownedBy(employeeId, docId), actorId, 'employee', meta);
    },

    /** The session employee's own documents: employee-visible and live only. */
    async listOwn(userId: string): Promise<DocumentRow[]> {
      return repo.list(await ownEmployeeId(userId), { onlyVisible: true });
    },

    async downloadOwn(userId: string, docId: string, meta: RequestMeta): Promise<DocumentDownload> {
      const doc = await ownedBy(await ownEmployeeId(userId), docId);
      if (!doc.employeeVisible) throw notFound();
      return open(doc, userId, 'self', meta);
    },
  };
}
export type DocumentsService = ReturnType<typeof createDocumentsService>;
