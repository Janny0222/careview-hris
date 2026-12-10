import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { syntheticPdf } from '../apps/api/src/db/seeders/synthetic-pdf.ts';
import { EMPLOYEE_EMAIL, HR_EMAIL, PAYROLL_EMAIL, signIn, signedInPage } from './utils/auth.ts';

// Seeded by `pnpm db:seed:demo` (apps/api/src/db/seeders/demo-employees.ts). All synthetic.
const LINKED_EMPLOYEE_NO = 'D0001';
const OTHER_EMPLOYEE_NO = 'D0002';
const SCAN_EMPLOYEE_NO = 'D0003';
const SEEDED_DOCUMENT = 'Employment contract (sample)';
const DRAWER_TABS = ['Overview', 'Employment', 'Compensation', "Gov't IDs", 'Documents', 'History'];

/** How long the real worker + clamd may take to mark an upload CLEAN. */
const SCAN_TIMEOUT_MS = 90_000;

// Later tests use the id the HR block looks up; one login per role keeps under the rate limit.
test.describe.configure({ mode: 'serial' });

async function employeeId(page: Page, employeeNo: string): Promise<string> {
  const res = await page.request.get(`/api/v1/employees?q=${encodeURIComponent(employeeNo)}`);
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { data: { id: string; employeeNo: string }[] };
  const row = body.data.find((e) => e.employeeNo === employeeNo);
  if (!row) throw new Error(`${employeeNo} is missing; run the demo seed`);
  return row.id;
}

let otherEmployeeId = '';

test.describe('HR', () => {
  let page: Page;
  test.beforeAll(async ({ browser }, testInfo) => {
    page = await signedInPage(browser, testInfo, HR_EMAIL, true);
    otherEmployeeId = await employeeId(page, OTHER_EMPLOYEE_NO);
  });
  test.afterAll(async () => {
    await page.context().close();
  });

  test('searches the directory and opens the profile drawer with every tab', async () => {
    await page.goto('/employees');
    await page.getByLabel('Search', { exact: true }).fill(LINKED_EMPLOYEE_NO);
    const row = page.getByRole('row').filter({ hasText: LINKED_EMPLOYEE_NO });
    await expect(row).toHaveCount(1);
    await row.click();

    const drawer = page.getByRole('dialog');
    await expect(drawer.getByText(LINKED_EMPLOYEE_NO, { exact: true }).first()).toBeVisible();
    await expect(drawer.getByRole('tab')).toHaveText(DRAWER_TABS);
    await expect(drawer.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  });

  test('an uploaded PDF is scanned by ClamAV and downloads unchanged', async () => {
    test.setTimeout(SCAN_TIMEOUT_MS + 60_000);
    const id = await employeeId(page, SCAN_EMPLOYEE_NO);
    const title = `E2E scan check ${Date.now()}`;
    const pdf = syntheticPdf(['Careview HRIS e2e upload', title, 'Synthetic test file.']);

    await page.goto(`/employees/${SCAN_EMPLOYEE_NO}?tab=documents`);
    const drawer = page.getByRole('dialog');
    await drawer.getByLabel('Title', { exact: true }).fill(title);
    await drawer
      .getByLabel('File', { exact: true })
      .setInputFiles({ name: 'e2e-scan.pdf', mimeType: 'application/pdf', buffer: pdf });
    await drawer.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(drawer.getByText(title)).toBeVisible();

    // The real worker hands the blob to the real clamd; nothing else marks it CLEAN.
    await expect
      .poll(
        async () => {
          const res = await page.request.get(`/api/v1/employees/${id}/documents`);
          const docs = (await res.json()) as { data: { title: string; scanStatus: string }[] };
          return docs.data.find((d) => d.title === title)?.scanStatus;
        },
        {
          message:
            `the upload did not reach CLEAN within ${SCAN_TIMEOUT_MS / 1000}s. Check that the ` +
            'e2e worker started (CLAMAV_HOST) and that compose-clamav-1 is healthy (pnpm db:up).',
          timeout: SCAN_TIMEOUT_MS,
          intervals: [1_000, 2_000],
        },
      )
      .toBe('CLEAN');

    const item = drawer.getByRole('listitem').filter({ hasText: title });
    await expect(item.getByText('Ready')).toBeVisible();
    const downloading = page.waitForEvent('download');
    await item.getByRole('link', { name: `Download ${title}` }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('e2e-scan.pdf');
    expect((await readFile(await download.path())).equals(pdf)).toBe(true);
  });
});

test('payroll sees the Compensation tab and no Edit button', async ({ page }) => {
  await signIn(page, PAYROLL_EMAIL, true);
  await page.goto(`/employees/${LINKED_EMPLOYEE_NO}`);
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText(LINKED_EMPLOYEE_NO, { exact: true }).first()).toBeVisible();
  await expect(drawer.getByRole('tab', { name: 'Compensation' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
});

test('the employee sees their own record and document, never another employee', async ({
  page,
}) => {
  expect(otherEmployeeId, 'the HR block looks up the other employee first').not.toBe('');
  await signIn(page, EMPLOYEE_EMAIL, false);
  await expect(page).toHaveURL(/\/me$/);
  const profile = page.getByRole('region', { name: 'My profile' });
  await expect(profile.getByText(LINKED_EMPLOYEE_NO, { exact: true })).toBeVisible();
  const documents = page.getByRole('region', { name: 'My documents' });
  await expect(documents.getByText(SEEDED_DOCUMENT)).toBeVisible();
  await expect(documents.getByText('Ready')).toBeVisible();

  // IDOR: a direct request for someone else's record, documents or history is refused.
  const record = await page.request.get(`/api/v1/employees/${otherEmployeeId}`);
  expect(record.status()).toBe(403);
  for (const sub of ['documents', 'history', 'salary-history']) {
    const res = await page.request.get(`/api/v1/employees/${otherEmployeeId}/${sub}`);
    expect([403, 404], `GET …/${sub}`).toContain(res.status());
  }
});
