import type { Readable } from 'node:stream';
import type { JobResult, JobWithMetadata } from 'pg-boss';
import { sequelize } from '../../db/sequelize.ts';
import { createDefaultScanner, type FileScanner } from '../../integrations/scanner/index.ts';
import { storage as defaultStorage, type StorageDriver } from '../../integrations/storage/index.ts';
import { auditService } from '../../modules/audit/index.ts';
import { File, type ScanStatus } from '../../modules/files/files.models.ts';
import { runEachJob } from '../run-job.ts';

export interface FileScanData {
  fileId: string;
}

export interface FileScanDeps {
  storage: StorageDriver;
  scanner: FileScanner;
}

/**
 * Scans a stored file. CLEAN or INFECTED are recorded (and audited) in one transaction; an
 * infected blob is then deleted and the row kept. A scanner failure leaves the file PENDING
 * (quarantined) and rethrows so pg-boss retries; the last attempt marks it ERROR. A file is
 * never CLEAN unless the scanner said so.
 */
export function createFileScanHandler(deps?: Partial<FileScanDeps>) {
  const storage = deps?.storage ?? defaultStorage;
  let scanner = deps?.scanner;

  async function settle(
    job: JobWithMetadata<FileScanData>,
    fileId: string,
    status: Exclude<ScanStatus, 'PENDING' | 'NOT_REQUIRED'>,
    signature: string | null,
  ): Promise<boolean> {
    return sequelize.transaction(async (transaction) => {
      const [changed] = await File.update(
        { scanStatus: status, scanSignature: signature, scannedAt: new Date() },
        { where: { id: fileId, scanStatus: 'PENDING' }, transaction },
      );
      if (changed === 0) return false;
      await auditService.record(
        {
          action: 'file.scanned',
          resourceType: 'file',
          resourceId: fileId,
          after: { status, signature },
          actorUserId: null,
          correlationId: job.id,
        },
        { transaction },
      );
      return true;
    });
  }

  return function fileScan(jobs: JobWithMetadata<FileScanData>[]): Promise<JobResult[]> {
    return runEachJob(jobs, async (job) => {
      const { fileId } = job.data;
      const file = await File.findByPk(fileId);
      if (!file) return { skipped: 'file not found' };
      // A retry after the verdict was saved: only the blob removal may be left to do.
      if (file.scanStatus === 'INFECTED') {
        await storage.delete(file.storageKey);
        return { status: 'INFECTED' };
      }
      if (file.scanStatus !== 'PENDING') return { status: file.scanStatus };

      scanner ??= createDefaultScanner();
      let verdict;
      let stream: Readable | undefined;
      try {
        stream = await storage.getStream(file.storageKey);
        verdict = await scanner.scan(stream);
      } catch (err) {
        if (job.retryCount >= job.retryLimit) await settle(job, fileId, 'ERROR', null);
        throw err;
      } finally {
        // A scanner that fails before reading (unreachable, write error) leaves the fd open.
        stream?.destroy();
      }
      if (verdict.status === 'INFECTED') {
        await settle(job, fileId, 'INFECTED', verdict.signature);
        await storage.delete(file.storageKey);
        return { status: 'INFECTED', signature: verdict.signature };
      }
      await settle(job, fileId, 'CLEAN', null);
      return { status: 'CLEAN' };
    });
  };
}
