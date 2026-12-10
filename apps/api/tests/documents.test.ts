import { readFile } from 'node:fs/promises';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { documentsRepository as repo } from '../src/modules/documents/documents.repository.ts';
import { createDocumentsService } from '../src/modules/documents/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';
import { PDF, PNG, startDocumentEnv, uploadDocument, type DocumentEnv } from './setup/documents.ts';
import {
  clearEmployees,
  createOrgFixture,
  insertEmployee,
  type OrgFixture,
} from './setup/employees.ts';

let env: DocumentEnv;
let app: Express;
let hr: Actor;
let payroll: Actor;
let fx: OrgFixture;
let employeeId: string;
let seq = 0;

interface DocJson extends Record<string, unknown> {
  id: string;
  scanStatus: string;
  version: number;
  file: { originalName: string; mime: string; sizeBytes: number };
}

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

async function fileIdOf(docId: string): Promise<string> {
  const [rows] = await testSequelize.query(
    'SELECT file_id FROM employee_documents WHERE id = :docId',
    { replacements: { docId } },
  );
  return (rows as { file_id: string }[])[0]!.file_id;
}

async function uploadOk(over: Parameters<typeof uploadDocument>[3] = {}): Promise<DocJson> {
  const res = await uploadDocument(app, hr, employeeId, over);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.document as DocJson;
}

const newEmployee = () => insertEmployee(fx, `DOC${(seq += 1)}`);

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  env = await startDocumentEnv();
  app = createApp({ storage: env.storage });
  hr = await actorWith(['SUPER_ADMIN']);
  payroll = await actorWith(['PAYROLL_OFFICER']);
  fx = await createOrgFixture();
});

beforeEach(async () => {
  await clearEmployees();
  await testSequelize.query('DELETE FROM files');
  for (const key of await env.blobs()) await env.storage.delete(key);
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
  employeeId = await newEmployee();
});

afterEach(async () => {
  expect(await auditService.verifyChain()).toMatchObject({ ok: true });
});

afterAll(async () => {
  await clearEmployees();
  await testSequelize.query('DELETE FROM files');
  await testSequelize.query('TRUNCATE branches, departments, positions RESTART IDENTITY CASCADE');
  await env.stop();
  await testSequelize.close();
});

describe('upload and download', () => {
  it('upload is quarantined, then downloads with safe headers once scanned', async () => {
    const doc = await uploadOk({ filename: 'Kontrata ñ.pdf' });
    expect(doc.scanStatus).toBe('PENDING');
    expect(doc.file).toMatchObject({ originalName: 'Kontrata ñ.pdf', mime: 'application/pdf' });

    const path = `/api/v1/employees/${employeeId}/documents/${doc.id}/download`;
    const blocked = await call(app, hr, 'GET', path);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('FILE_NOT_AVAILABLE');

    await env.scan(await fileIdOf(doc.id));
    const res = await call(app, hr, 'GET', path)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(Buffer.from(res.body as Buffer).equals(PDF)).toBe(true);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      "attachment; filename*=UTF-8''Kontrata%20%C3%B1.pdf",
    );
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');

    expect(await auditRows('document.uploaded')).toHaveLength(1);
    // Only the successful download is audited; the 409 above is not.
    const downloads = await auditRows('document.downloaded');
    expect(downloads).toHaveLength(1);
    expect(downloads[0]).toMatchObject({ resource_type: 'employee_document', resource_id: doc.id });
  });

  it('an infected file is never served', async () => {
    const doc = await uploadOk({ file: Buffer.concat([PDF, Buffer.from('FAKE-MALWARE')]) });
    await env.scan(await fileIdOf(doc.id));
    const res = await call(
      app,
      hr,
      'GET',
      `/api/v1/employees/${employeeId}/documents/${doc.id}/download`,
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('FILE_NOT_AVAILABLE');
  });

  it('a missing blob is a clean 409, not a 500', async () => {
    const doc = await uploadOk();
    await env.scan(await fileIdOf(doc.id));
    for (const key of await env.blobs()) await env.storage.delete(key);
    const res = await call(
      app,
      hr,
      'GET',
      `/api/v1/employees/${employeeId}/documents/${doc.id}/download`,
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('FILE_NOT_AVAILABLE');
  });

  it('an 11 MB upload is 413 and stores nothing', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024)]);
    const res = await uploadDocument(app, hr, employeeId, { file: big });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(await env.blobs()).toEqual([]);
  });

  it('a .png holding PDF bytes is 422 FILE_REJECTED', async () => {
    const res = await uploadDocument(app, hr, employeeId, { filename: 'scan.png' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('FILE_REJECTED');
    expect(await env.blobs()).toEqual([]);
  });

  it('accepts png, and rejects other types and bad fields', async () => {
    const png = await uploadOk({
      file: PNG,
      filename: 'id.png',
      fields: { category: 'IDENTIFICATION' },
    });
    expect(png.file.mime).toBe('image/png');
    const csv = await uploadDocument(app, hr, employeeId, {
      file: Buffer.from('a,b\n1,2\n'),
      filename: 'x.csv',
    });
    expect(csv.status).toBe(422);
    const badCategory = await uploadDocument(app, hr, employeeId, {
      fields: { category: 'NOPE' },
    });
    expect(badCategory.status).toBe(400);
    const noFile = await call(app, hr, 'POST', `/api/v1/employees/${employeeId}/documents`, {
      title: 'x',
      category: 'OTHER',
    });
    expect(noFile.status).toBe(400);
  });

  it('an unknown employee is 404 and stores nothing', async () => {
    const res = await uploadDocument(app, hr, '019b0000-0000-7000-8000-000000000000');
    expect(res.status).toBe(404);
    expect(await env.blobs()).toEqual([]);
  });

  it('a rolled-back upload removes its blob', async () => {
    const failing = createDocumentsService({
      storage: env.storage,
      audit: {
        ...auditService,
        record: () => Promise.reject(new Error('audit down')),
      } as unknown as typeof auditService,
    });
    await expect(
      failing.upload(
        hr.id,
        employeeId,
        { title: 'x', category: 'OTHER', employeeVisible: false },
        { buffer: PDF, originalName: 'a.pdf' },
        { correlationId: 'test' },
      ),
    ).rejects.toThrow('audit down');
    expect(await env.blobs()).toEqual([]);
    const [files] = await testSequelize.query('SELECT 1 FROM files');
    expect(files).toHaveLength(0);
    const [docs] = await testSequelize.query('SELECT 1 FROM employee_documents');
    expect(docs).toHaveLength(0);
  });

  it('a failure after the commit (the re-read) never deletes the committed blob', async () => {
    const failing = createDocumentsService({
      storage: env.storage,
      // Reads inside the transaction work; the post-commit re-read (no transaction) fails.
      repo: {
        ...repo,
        find: (id, t, lock) =>
          t ? repo.find(id, t, lock) : Promise.reject(new Error('pool timeout')),
      },
    });
    await expect(
      failing.upload(
        hr.id,
        employeeId,
        { title: 'x', category: 'OTHER', employeeVisible: false },
        { buffer: PDF, originalName: 'a.pdf' },
        { correlationId: 'test' },
      ),
    ).rejects.toThrow('pool timeout');
    // The document committed, so its blob stays and it downloads once scanned.
    const [docs] = await testSequelize.query('SELECT file_id FROM employee_documents');
    expect(docs).toHaveLength(1);
    const [key] = await env.blobs();
    expect(key).toBeDefined();
    expect((await readFile(`${env.dir}/${key}`)).equals(PDF)).toBe(true);
  });

  it('the stored blob is the uploaded bytes', async () => {
    await uploadOk();
    const [key] = await env.blobs();
    expect((await readFile(`${env.dir}/${key}`)).equals(PDF)).toBe(true);
  });
});

describe('manage', () => {
  it('update checks the version and is audited; archive hides the document', async () => {
    const doc = await uploadOk();
    const base = `/api/v1/employees/${employeeId}/documents`;

    const updated = await call(app, hr, 'PATCH', `${base}/${doc.id}`, {
      title: 'Renamed',
      employeeVisible: true,
      version: doc.version,
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.document).toMatchObject({ title: 'Renamed', employeeVisible: true });
    const stale = await call(app, hr, 'PATCH', `${base}/${doc.id}`, {
      title: 'Again',
      version: doc.version,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    expect(await auditRows('document.updated')).toHaveLength(1);

    expect(((await call(app, hr, 'GET', base)).body.data as DocJson[]).map((d) => d.id)).toEqual([
      doc.id,
    ]);
    const archived = await call(app, hr, 'POST', `${base}/${doc.id}/archive`, {
      reason: 'Replaced by a newer copy',
    });
    expect(archived.status).toBe(204);
    expect((await call(app, hr, 'GET', base)).body.data).toEqual([]);
    expect((await auditRows('document.archived'))[0]).toMatchObject({
      resource_id: doc.id,
      reason: 'Replaced by a newer copy',
    });
    // An archived document is gone for download and further edits too.
    expect((await call(app, hr, 'GET', `${base}/${doc.id}/download`)).status).toBe(404);
    const again = await call(app, hr, 'POST', `${base}/${doc.id}/archive`, { reason: 'again' });
    expect(again.status).toBe(404);
  });

  it('a document under another employee path is 404', async () => {
    const doc = await uploadOk();
    const other = await newEmployee();
    const base = `/api/v1/employees/${other}/documents/${doc.id}`;
    expect((await call(app, hr, 'GET', `${base}/download`)).status).toBe(404);
    expect((await call(app, hr, 'PATCH', base, { title: 'x', version: 1 })).status).toBe(404);
    expect((await call(app, hr, 'POST', `${base}/archive`, { reason: 'x' })).status).toBe(404);
  });

  it('PAYROLL_OFFICER cannot list, upload or download', async () => {
    const doc = await uploadOk();
    const base = `/api/v1/employees/${employeeId}/documents`;
    expect((await call(app, payroll, 'GET', base)).status).toBe(403);
    expect((await uploadDocument(app, payroll, employeeId)).status).toBe(403);
    expect((await call(app, payroll, 'GET', `${base}/${doc.id}/download`)).status).toBe(403);
  });
});
