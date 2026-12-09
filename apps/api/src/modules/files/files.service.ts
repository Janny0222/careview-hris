import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Transaction } from 'sequelize';
import { newStorageKey, storage as defaultStorage } from '../../integrations/storage/index.ts';
import type { StorageDriver, StoragePrefix } from '../../integrations/storage/index.ts';
import { enqueue } from '../../jobs/progress.ts';
import { QUEUES } from '../../jobs/queues.ts';
import { AppError } from '../../utils/app-error.ts';
import { File, type FileRow } from './files.models.ts';

export interface StoreInput {
  buffer: Buffer;
  originalName: string;
  mime: string;
  prefix: StoragePrefix;
  requiresScan: boolean;
  uploadedBy: string;
  retentionUntil?: string;
}

const DOWNLOADABLE = new Set(['CLEAN', 'NOT_REQUIRED']);

export function createFilesService(storage: StorageDriver = defaultStorage) {
  return {
    /**
     * Writes the blob and creates the file row (`PENDING`, or `NOT_REQUIRED`). When a scan is
     * required the scan job is enqueued in `t`, so a rolled-back caller leaves no job. If the
     * row or job cannot be created the blob is removed, so no orphan stays behind.
     */
    async store(input: StoreInput, t: Transaction): Promise<FileRow> {
      const key = newStorageKey(input.prefix, new Date());
      await storage.put(key, input.buffer);
      try {
        const row = await File.create(
          {
            storageKey: key,
            originalName: input.originalName,
            mime: input.mime,
            sizeBytes: input.buffer.length,
            sha256: createHash('sha256').update(input.buffer).digest('hex'),
            scanStatus: input.requiresScan ? 'PENDING' : 'NOT_REQUIRED',
            retentionUntil: input.retentionUntil ?? null,
            uploadedBy: input.uploadedBy,
            createdBy: input.uploadedBy,
            updatedBy: input.uploadedBy,
          },
          { transaction: t },
        );
        if (input.requiresScan) {
          await enqueue(
            QUEUES.fileScan,
            { fileId: row.id },
            { transaction: t, singletonKey: row.id, createdBy: input.uploadedBy },
          );
        }
        return row;
      } catch (err) {
        await storage.delete(key).catch(() => undefined);
        throw err;
      }
    },

    /** Only a CLEAN (or scan-exempt) file is served; anything else is `409 FILE_NOT_AVAILABLE`. */
    async openForDownload(fileId: string): Promise<{ row: FileRow; stream: Readable }> {
      const row = await File.findByPk(fileId);
      if (!row) throw new AppError(404, 'NOT_FOUND', 'File not found');
      if (!DOWNLOADABLE.has(row.scanStatus)) {
        throw new AppError(409, 'FILE_NOT_AVAILABLE', 'This file is not available for download.');
      }
      return { row, stream: await storage.getStream(row.storageKey) };
    },
  };
}

export type FilesService = ReturnType<typeof createFilesService>;
export const filesService = createFilesService();
