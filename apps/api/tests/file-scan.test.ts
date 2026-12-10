import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobWithMetadata } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sequelize } from '../src/db/sequelize.ts';
import {
  createFakeScanner,
  FAKE_MALWARE_MARKER,
  type FileScanner,
} from '../src/integrations/scanner/index.ts';
import { createLocalStorage } from '../src/integrations/storage/local-storage.ts';
import { createBoss, setBoss } from '../src/jobs/boss.ts';
import { createFileScanHandler, type FileScanData } from '../src/jobs/handlers/file-scan.ts';
import { ensureQueues, QUEUES } from '../src/jobs/queues.ts';
import { File } from '../src/modules/files/files.models.ts';
import { createFilesService } from '../src/modules/files/files.service.ts';
import { createUser } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const boss = createBoss(process.env.DATABASE_URL_TEST as string);
const dir = await mkdtemp(join(tmpdir(), 'careview-scan-'));
const storage = createLocalStorage(dir);
const files = createFilesService(storage);
let uploaderId: string;

beforeAll(async () => {
  await resetDb();
  await boss.start();
  setBoss(boss);
  await ensureQueues(boss);
  await boss.deleteAllJobs(QUEUES.fileScan);
  uploaderId = (await createUser(['PAYROLL_OFFICER'])).id;
});

afterAll(async () => {
  await boss.offWork(QUEUES.fileScan).catch(() => undefined);
  await boss.deleteAllJobs(QUEUES.fileScan);
  setBoss(undefined);
  await boss.stop({ graceful: true, timeout: 5000 });
  await sequelize.close();
  await testSequelize.close();
  await rm(dir, { recursive: true, force: true });
});

function upload(content: string): Promise<File> {
  return sequelize.transaction((t) =>
    files.store(
      {
        buffer: Buffer.from(content),
        originalName: 'note.pdf',
        mime: 'application/pdf',
        prefix: 'documents',
        requiresScan: true,
        uploadedBy: uploaderId,
      },
      t,
    ),
  );
}

async function waitForSettled(id: string, timeoutMs = 20_000): Promise<File> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await File.findByPk(id);
    if (row && row.scanStatus !== 'PENDING') return row;
    if (Date.now() > deadline) throw new Error('timed out waiting for the scan');
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function scanAudits(fileId: string): Promise<{ action: string; after: unknown }[]> {
  const [rows] = await testSequelize.query(
    "SELECT action, after FROM audit.audit_logs WHERE resource_id = :id AND action = 'file.scanned'",
    { replacements: { id: fileId } },
  );
  return rows as { action: string; after: unknown }[];
}

async function lastProgressStatus(): Promise<string | undefined> {
  const [rows] = await testSequelize.query(
    "SELECT status FROM jobs_progress WHERE queue = 'file-scan' ORDER BY created_at DESC LIMIT 1",
  );
  return (rows as { status: string }[])[0]?.status;
}

/** Runs the handler once for the newest scan job, as pg-boss would on this attempt. */
async function runOnce(
  fileId: string,
  scanner: FileScanner,
  attempt: { retryCount: number; retryLimit: number },
) {
  const [rows] = await testSequelize.query(
    "SELECT job_id FROM jobs_progress WHERE queue = 'file-scan' ORDER BY created_at DESC LIMIT 1",
  );
  const job = {
    id: (rows as { job_id: string }[])[0]!.job_id,
    name: QUEUES.fileScan,
    data: { fileId },
    ...attempt,
  } as unknown as JobWithMetadata<FileScanData>;
  return createFileScanHandler({ storage, scanner })([job]);
}

const failing: FileScanner = { scan: () => Promise.reject(new Error('clamd unreachable')) };

describe('file-scan job', () => {
  it('a new upload is quarantined and not downloadable', async () => {
    const row = await upload('hello');
    expect(row.scanStatus).toBe('PENDING');
    await expect(files.openForDownload(row.id)).rejects.toMatchObject({
      status: 409,
      code: 'FILE_NOT_AVAILABLE',
    });
    await boss.deleteAllJobs(QUEUES.fileScan);
  });

  it('scanner error keeps file quarantined', async () => {
    // Retries left: stays PENDING, and the job is reported failed so pg-boss retries it.
    const retrying = await upload('a');
    const r1 = await runOnce(retrying.id, failing, { retryCount: 0, retryLimit: 5 });
    expect(r1[0]?.status).toBe('failed');
    expect((await File.findByPk(retrying.id))!.scanStatus).toBe('PENDING');
    await expect(files.openForDownload(retrying.id)).rejects.toMatchObject({ status: 409 });
    expect(await lastProgressStatus()).toBe('QUEUED');

    // Last attempt: ERROR, still not downloadable, blob kept for investigation.
    const last = await upload('b');
    await runOnce(last.id, failing, { retryCount: 0, retryLimit: 0 });
    const errored = (await File.findByPk(last.id))!;
    expect(errored.scanStatus).toBe('ERROR');
    expect(await storage.exists(errored.storageKey)).toBe(true);
    await expect(files.openForDownload(last.id)).rejects.toMatchObject({
      status: 409,
      code: 'FILE_NOT_AVAILABLE',
    });
    expect(await scanAudits(last.id)).toEqual([
      { action: 'file.scanned', after: { status: 'ERROR', signature: null } },
    ]);
    expect(await lastProgressStatus()).toBe('FAILED');
    await boss.deleteAllJobs(QUEUES.fileScan);
  });

  it('a scanner that fails without reading still closes the blob stream', async () => {
    let seen: { destroyed: boolean } | undefined;
    const rejecting: FileScanner = {
      scan: (stream) => {
        seen = stream;
        return Promise.reject(new Error('clamd unreachable'));
      },
    };
    const row = await upload('d');
    await runOnce(row.id, rejecting, { retryCount: 0, retryLimit: 5 });
    expect(seen?.destroyed).toBe(true);
    await boss.deleteAllJobs(QUEUES.fileScan);
  });

  it('a retry after an infected verdict only finishes deleting the blob', async () => {
    const row = await upload('c');
    await File.update({ scanStatus: 'INFECTED' }, { where: { id: row.id } });
    const results = await runOnce(row.id, failing, { retryCount: 1, retryLimit: 5 });
    expect(results[0]?.status).toBe('completed');
    expect(await storage.exists(row.storageKey)).toBe(false);
    await boss.deleteAllJobs(QUEUES.fileScan);
  });

  it('clean file becomes downloadable', async () => {
    await boss.work(
      QUEUES.fileScan,
      { includeMetadata: true, perJobResults: true, pollingIntervalSeconds: 0.5 },
      createFileScanHandler({ storage, scanner: createFakeScanner() }),
    );
    const row = await upload('plain synthetic content');
    const done = await waitForSettled(row.id);
    expect(done.scanStatus).toBe('CLEAN');
    expect(done.scannedAt).not.toBeNull();
    const opened = await files.openForDownload(row.id);
    const chunks: Buffer[] = [];
    for await (const c of opened.stream as AsyncIterable<Buffer>) chunks.push(c);
    expect(Buffer.concat(chunks).toString()).toBe('plain synthetic content');
    expect(await scanAudits(row.id)).toEqual([
      { action: 'file.scanned', after: { status: 'CLEAN', signature: null } },
    ]);
  }, 30_000);

  it('infected file is deleted and never downloadable', async () => {
    const row = await upload(`prefix ${FAKE_MALWARE_MARKER} suffix`);
    const done = await waitForSettled(row.id);
    expect(done.scanStatus).toBe('INFECTED');
    expect(done.scanSignature).toBe('Fake.Malware.Test');
    // The verdict commits first and the blob is deleted right after: wait for the delete.
    await expect.poll(() => storage.exists(done.storageKey), { timeout: 10_000 }).toBe(false);
    await expect(files.openForDownload(row.id)).rejects.toMatchObject({
      status: 409,
      code: 'FILE_NOT_AVAILABLE',
    });
    expect(await scanAudits(row.id)).toEqual([
      { action: 'file.scanned', after: { status: 'INFECTED', signature: 'Fake.Malware.Test' } },
    ]);
  }, 30_000);
});
