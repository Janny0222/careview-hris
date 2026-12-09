import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, routeRegistry } from '../src/app.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, createUser, sessionFor, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';
import { startDocumentEnv, uploadDocument, type DocumentEnv } from './setup/documents.ts';
import { clearEmployees, createOrgFixture, insertEmployee } from './setup/employees.ts';

/**
 * Roadmap acceptance: an EMPLOYEE can never read another employee's record, documents,
 * downloads or history, whatever route they try.
 */
let env: DocumentEnv;
let app: Express;
let hr: Actor;
let userA: Actor;
let empA: string;
let empB: string;
let docBVisible: string;
let docBHidden: string;
let docAVisible: string;
let docAHidden: string;

async function fileIdOf(docId: string): Promise<string> {
  const [rows] = await testSequelize.query(
    'SELECT file_id FROM employee_documents WHERE id = :docId',
    { replacements: { docId } },
  );
  return (rows as { file_id: string }[])[0]!.file_id;
}

/** Uploads a document for `employeeId` as HR and scans it clean. */
async function cleanDocument(employeeId: string, visible: boolean): Promise<string> {
  const res = await uploadDocument(app, hr, employeeId, {
    fields: { employeeVisible: String(visible) },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = res.body.document.id as string;
  await env.scan(await fileIdOf(id));
  return id;
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  env = await startDocumentEnv();
  app = createApp({ storage: env.storage });
  hr = await actorWith(['SUPER_ADMIN']);
  const fx = await createOrgFixture();
  empA = await insertEmployee(fx, 'IDOR-A');
  empB = await insertEmployee(fx, 'IDOR-B');
  const a = await createUser(['EMPLOYEE']);
  const b = await createUser(['EMPLOYEE']);
  for (const [user, emp] of [
    [a, empA],
    [b, empB],
  ] as const) {
    await testSequelize.query('UPDATE users SET employee_id = :emp WHERE id = :id', {
      replacements: { emp, id: user.id },
    });
  }
  userA = await sessionFor(a);
  docBVisible = await cleanDocument(empB, true);
  docBHidden = await cleanDocument(empB, false);
  docAVisible = await cleanDocument(empA, true);
  docAHidden = await cleanDocument(empA, false);
});

afterAll(async () => {
  await clearEmployees();
  await testSequelize.query('DELETE FROM files');
  await testSequelize.query('TRUNCATE branches, departments, positions RESTART IDENTITY CASCADE');
  await env.stop();
  await testSequelize.close();
});

const denied = (status: number) => [403, 404].includes(status);

describe("an EMPLOYEE against another employee's data", () => {
  it.each([
    ['record', () => `/api/v1/employees/${empB}`],
    ['history', () => `/api/v1/employees/${empB}/history`],
    ['salary history', () => `/api/v1/employees/${empB}/salary-history`],
    ['documents', () => `/api/v1/employees/${empB}/documents`],
    [
      'visible document download',
      () => `/api/v1/employees/${empB}/documents/${docBVisible}/download`,
    ],
    [
      'hidden document download',
      () => `/api/v1/employees/${empB}/documents/${docBHidden}/download`,
    ],
  ])('GET %s is 403', async (_name, path) => {
    const res = await call(app, userA, 'GET', path());
    expect(res.status).toBe(403);
  });

  it("GET /me/documents/{B's doc}/download is 404", async () => {
    for (const id of [docBVisible, docBHidden]) {
      expect((await call(app, userA, 'GET', `/api/v1/me/documents/${id}/download`)).status).toBe(
        404,
      );
    }
  });

  it('GET /me/documents lists only the own, employee-visible documents', async () => {
    const res = await call(app, userA, 'GET', '/api/v1/me/documents');
    expect(res.status).toBe(200);
    expect((res.body.data as { id: string }[]).map((d) => d.id)).toEqual([docAVisible]);
  });

  it('own visible document downloads; own hidden one is 404', async () => {
    const ok = await call(app, userA, 'GET', `/api/v1/me/documents/${docAVisible}/download`);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(
      (await call(app, userA, 'GET', `/api/v1/me/documents/${docAHidden}/download`)).status,
    ).toBe(404);
  });

  it('an archived own document disappears from /me', async () => {
    const id = await cleanDocument(empA, true);
    const archive = await call(
      app,
      hr,
      'POST',
      `/api/v1/employees/${empA}/documents/${id}/archive`,
      {
        reason: 'Superseded',
      },
    );
    expect(archive.status).toBe(204);
    expect((await call(app, userA, 'GET', `/api/v1/me/documents/${id}/download`)).status).toBe(404);
    const list = await call(app, userA, 'GET', '/api/v1/me/documents');
    expect((list.body.data as { id: string }[]).map((d) => d.id)).toEqual([docAVisible]);
  });

  it('GET /me/profile returns A, not B', async () => {
    const res = await call(app, userA, 'GET', '/api/v1/me/profile');
    expect(res.status).toBe(200);
    expect(res.body.employee).toMatchObject({ id: empA, employeeNo: 'IDOR-A' });
  });

  it('an unlinked EMPLOYEE gets 404 on /me/documents, never a list', async () => {
    const stray = await sessionFor(await createUser(['EMPLOYEE']));
    expect((await call(app, stray, 'GET', '/api/v1/me/documents')).status).toBe(404);
    expect(
      (await call(app, stray, 'GET', `/api/v1/me/documents/${docBVisible}/download`)).status,
    ).toBe(404);
  });

  // Every employee route in the registry, as A, against B (and A's own id, which also needs
  // employee permissions an EMPLOYEE does not hold).
  const employeeRoutes = routeRegistry.filter((r) => r.path.startsWith('/api/v1/employees'));

  it('the sweep covers every employee route', () => {
    expect(employeeRoutes.length).toBeGreaterThanOrEqual(18);
  });

  it.each(employeeRoutes.map((r) => [`${r.method} ${r.path}`, r] as const))(
    '%s is 403 or 404 for an EMPLOYEE, and writes nothing',
    async (_key, route) => {
      for (const target of [empB, empA]) {
        const path = route.path
          .replace(':id', target)
          .replace(':docId', target === empB ? docBVisible : docAVisible);
        const res = await call(app, userA, route.method, path, {});
        expect(denied(res.status), `${route.method} ${path} -> ${res.status}`).toBe(true);
        expect(res.body.data).toBeUndefined();
        expect(res.body.employee).toBeUndefined();
      }
    },
  );

  it("HR cannot reach B's document through A's path", async () => {
    const res = await call(
      app,
      hr,
      'GET',
      `/api/v1/employees/${empA}/documents/${docBVisible}/download`,
    );
    expect(res.status).toBe(404);
  });
});
