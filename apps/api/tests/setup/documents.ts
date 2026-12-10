import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import type { Actor } from './actors.ts';
import type { JobWithMetadata } from 'pg-boss';
import { sequelize } from '../../src/db/sequelize.ts';
import { createFakeScanner } from '../../src/integrations/scanner/index.ts';
import { createLocalStorage } from '../../src/integrations/storage/local-storage.ts';
import type { StorageDriver } from '../../src/integrations/storage/index.ts';
import { createBoss, setBoss } from '../../src/jobs/boss.ts';
import { createFileScanHandler, type FileScanData } from '../../src/jobs/handlers/file-scan.ts';
import { ensureQueues, QUEUES } from '../../src/jobs/queues.ts';
import { testSequelize } from './db.ts';

/** Synthetic file bodies whose bytes match their type. */
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF\n');
export const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic png body'),
]);

export interface DocumentEnv {
  dir: string;
  storage: StorageDriver;
  /** Every blob key currently on disk (relative, `/`-separated). */
  blobs(): Promise<string[]>;
  /** Runs the scan job once for a file, with the fake scanner, as the worker would. */
  scan(fileId: string): Promise<void>;
  stop(): Promise<void>;
}

/** A temp-dir file store plus a started pg-boss, so uploads can enqueue their scan job. */
export async function startDocumentEnv(): Promise<DocumentEnv> {
  const dir = await mkdtemp(join(tmpdir(), 'careview-docs-'));
  const storage = createLocalStorage(dir);
  const boss = createBoss(process.env.DATABASE_URL_TEST as string);
  await boss.start();
  setBoss(boss);
  await ensureQueues(boss);
  await boss.deleteAllJobs(QUEUES.fileScan);

  async function walk(rel: string): Promise<string[]> {
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(() => []);
    const out: string[] = [];
    for (const e of entries) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...(await walk(next)));
      else out.push(next);
    }
    return out;
  }

  return {
    dir,
    storage,
    blobs: () => walk(''),
    async scan(fileId) {
      const [rows] = await testSequelize.query(
        "SELECT job_id FROM jobs_progress WHERE queue = 'file-scan' ORDER BY created_at DESC LIMIT 1",
      );
      const job = {
        id: (rows as { job_id: string }[])[0]!.job_id,
        name: QUEUES.fileScan,
        data: { fileId },
        retryCount: 0,
        retryLimit: 5,
      } as unknown as JobWithMetadata<FileScanData>;
      await createFileScanHandler({ storage, scanner: createFakeScanner() })([job]);
    },
    async stop() {
      await boss.deleteAllJobs(QUEUES.fileScan);
      setBoss(undefined);
      await boss.stop({ graceful: true, timeout: 5000 });
      await sequelize.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Multipart `POST /employees/:id/documents` as `actor` (same CSRF pair as `call`). */
export function uploadDocument(
  app: Express,
  actor: Actor,
  employeeId: string,
  opts: {
    file?: Buffer;
    filename?: string;
    fields?: Record<string, string>;
  } = {},
) {
  let req = request(app)
    .post(`/api/v1/employees/${employeeId}/documents`)
    .set('X-CSRF-Token', 'test-csrf-token')
    .set('Cookie', actor.cookie);
  const fields = { title: 'Signed contract', category: 'CONTRACT', ...opts.fields };
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req.attach('file', opts.file ?? PDF, { filename: opts.filename ?? 'contract.pdf' });
}
