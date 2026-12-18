import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { syntheticPdf } from '../apps/api/src/db/seeders/synthetic-pdf.ts';
import { DTR_A_STATS, DTR_FIXTURE_RANGE } from '../apps/api/tests/fixtures/dtr-contract.ts';
import { EMPLOYEE_EMAIL, HR_EMAIL, PAYROLL_EMAIL, signedInPage } from './utils/auth.ts';

/**
 * Phase 4 journeys, in the order the shared demo data needs (the global setup resets the demo
 * attendance state first): import, correction, access control, re-import, then approve and lock
 * last. Everything is synthetic: the Format A file is built from `dtr-contract.ts` by
 * `pnpm --filter @careview/api fixtures:dtr`, and the demo seed assigns the schedules it expects.
 * One login per role keeps under the 10 a minute sign-in rate limit.
 */
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'dtr-format-a-e2e.xlsx');
/** Seeded by apps/api/src/db/seeders/demo-attendance.ts (not imported: it loads the API env). */
const DEMO_PERIOD_CODE = 'DEMO-2026-12-A';
const LINKED_EMPLOYEE_NO = 'D0001';
const OTHER_EMPLOYEE_NO = 'D0002';
/** A Wednesday inside the range on D0001's day schedule (no punches in the fixture). */
const CORRECTION_DATE = '2026-12-02';
const OTHER_CORRECTION_DATE = '2026-12-03';
/** A Tuesday inside the range, used for the manual entry on the locked period. */
const LOCKED_DATE = '2026-12-08';

/** The validate and commit jobs run on the real worker. */
const JOB_TIMEOUT_MS = 60_000;
/** The real worker + clamd may take this long to mark an upload CLEAN. */
const SCAN_TIMEOUT_MS = 90_000;

test.describe.configure({ mode: 'serial' });

let po: Page;
let hr: Page;
let employee: Page;
let otherEmployeeId = '';

test.beforeAll(async ({ browser }, testInfo) => {
  po = await signedInPage(browser, testInfo, PAYROLL_EMAIL, true);
  hr = await signedInPage(browser, testInfo, HR_EMAIL, true);
  employee = await signedInPage(browser, testInfo, EMPLOYEE_EMAIL, false);
  const res = await hr.request.get(`/api/v1/employees?q=${OTHER_EMPLOYEE_NO}`);
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { data: { id: string; employeeNo: string }[] };
  otherEmployeeId = body.data.find((e) => e.employeeNo === OTHER_EMPLOYEE_NO)?.id ?? '';
  expect(otherEmployeeId, 'run the demo seed first').not.toBe('');
});

test.afterAll(async () => {
  await Promise.all([po, hr, employee].map((p) => p?.context().close()));
});

async function csrf(page: Page): Promise<Record<string, string>> {
  const cookie = (await page.context().cookies()).find((c) => c.name === 'cv_csrf');
  return cookie ? { 'X-CSRF-Token': cookie.value } : {};
}

/** Upload, map, validate, review and confirm: leaves the wizard on the Results step. */
async function importFixture(page: Page, overrideReason?: string): Promise<void> {
  await page.goto('/attendance/import');
  await page.getByLabel('Range start').fill(DTR_FIXTURE_RANGE.start);
  await page.getByLabel('Range end').fill(DTR_FIXTURE_RANGE.end);
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);

  if (overrideReason) {
    await expect(
      page.getByRole('heading', { name: 'This file was already imported' }),
    ).toBeVisible();
    await page.getByLabel('Override reason').fill(overrideReason);
    await page.getByRole('button', { name: 'Continue with this file' }).click();
  }

  await expect(page.getByRole('heading', { name: 'Map columns' })).toBeVisible();
  await page.getByRole('button', { name: 'Validate file' }).click();

  await expect(page.getByRole('heading', { name: 'Review', exact: true })).toBeVisible({
    timeout: JOB_TIMEOUT_MS,
  });
  await page.getByRole('button', { name: 'Continue to confirm' }).click();

  await expect(page.getByRole('heading', { name: 'Confirm import' })).toBeVisible();
  await page.getByRole('checkbox', { name: /^I reviewed/ }).check();
  await page.getByRole('button', { name: 'Confirm import' }).click();
  await expect(page.getByRole('heading', { name: 'Import complete' })).toBeVisible({
    timeout: JOB_TIMEOUT_MS,
  });
}

test('PO imports the Format A fixture and the records page shows a day that needs review', async () => {
  test.setTimeout(4 * JOB_TIMEOUT_MS);
  await importFixture(po);

  // Row counts match the fixture contract.
  const s = DTR_A_STATS;
  for (const name of [
    `${s.total} rows in file`,
    `${s.valid} valid rows`,
    `${s.warning} warning rows`,
    `${s.invalid} invalid rows`,
    `${s.duplicate} duplicate rows`,
    `${s.unknownEmployee} unknown employee rows`,
    `${s.alreadyImported} already imported rows`,
  ]) {
    await expect(po.getByRole('group', { name, exact: true })).toBeVisible();
  }
  const written = await po
    .getByRole('group', { name: /^\d+ logs inserted$/ })
    .getAttribute('aria-label');
  expect(Number(written!.split(' ')[0])).toBeGreaterThan(0);

  // The commit processes the days on the worker: 0901 on 4 Dec has a missing punch (golden G4).
  await po.getByRole('link', { name: 'View attendance records' }).click();
  const url = po.url();
  await expect(async () => {
    await po.goto(url);
    await po.getByLabel('Status').selectOption('PENDING_REVIEW');
    await po.getByLabel('Flag').selectOption('INCOMPLETE');
    const row = po.getByRole('row').filter({ hasText: '0901' });
    await expect(row.getByText('Needs review')).toBeVisible({ timeout: 3_000 });
    await expect(row.getByText('Missing punch')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: JOB_TIMEOUT_MS });
});

test('the employee files a correction with a PDF proof, HR approves it and the day is OK', async () => {
  test.setTimeout(3 * SCAN_TIMEOUT_MS);
  await employee.goto(`/me/attendance?month=2026-12&day=${CORRECTION_DATE}`);
  await employee.getByRole('button', { name: 'Request correction' }).click();
  const dialog = employee.getByRole('dialog');
  await dialog.getByLabel('Log 1 time').fill('08:00');
  await dialog.getByLabel('Log 2 time').fill('17:00');
  await dialog.getByLabel('Reason').fill('Forgot to punch in and out; I worked the full shift.');
  await dialog.getByLabel('Proof (optional)').setInputFiles({
    name: 'dtr-proof.pdf',
    mimeType: 'application/pdf',
    buffer: syntheticPdf(['Careview HRIS demo proof', 'Synthetic proof of attendance. Not real.']),
  });
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(employee.getByText('Request sent to HR')).toBeVisible();

  // HR (not the requester's account) reviews it. The proof opens only after the real clamd
  // scan says CLEAN, so reopen the review until the download link appears.
  await hr.goto('/attendance/corrections');
  const row = hr.getByRole('row').filter({ hasText: LINKED_EMPLOYEE_NO });
  await expect(row).toHaveCount(1);
  const review = hr.getByRole('dialog');
  await expect(async () => {
    await row.getByRole('button', { name: /^Review / }).click();
    await expect(review.getByRole('link', { name: 'Download dtr-proof.pdf' })).toBeVisible({
      timeout: 3_000,
    });
  }).toPass({
    timeout: SCAN_TIMEOUT_MS,
    intervals: [1_000, 3_000, 5_000],
  });
  const [download] = await Promise.all([
    hr.waitForEvent('download'),
    review.getByRole('link', { name: 'Download dtr-proof.pdf' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('dtr-proof.pdf');

  await review.getByLabel('Note').fill('Checked against the proof.');
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(hr.getByText('Correction approved')).toBeVisible();

  // The employee sees the day as OK.
  await employee.reload();
  const details = employee.getByRole('region', { name: 'Day details' });
  await expect(details.getByText('OK', { exact: true })).toBeVisible();
});

test('the employee cannot open another employee’s attendance or correction', async () => {
  // The correction the demo reset filed for D0002 (not the employee's).
  const list = await hr.request.get('/api/v1/attendance/corrections?status=PENDING');
  expect(list.status()).toBe(200);
  const found = ((await list.json()) as { data: { id: string; employeeNo: string }[] }).data.find(
    (c) => c.employeeNo === OTHER_EMPLOYEE_NO,
  );
  expect(found, 'the demo reset files a pending request for D0002').toBeDefined();
  const otherCorrectionId = found!.id;

  // By URL: the app shows the no-access page.
  for (const url of [`/attendance/calendar/${otherEmployeeId}`, '/attendance/corrections']) {
    await employee.goto(url);
    await expect(employee.getByRole('heading', { name: "You don't have access" })).toBeVisible();
  }

  // By API: refused or not found, never the data.
  const api = employee.request;
  const refused = [
    `/api/v1/attendance/records/${otherEmployeeId}/${OTHER_CORRECTION_DATE}`,
    `/api/v1/attendance/records?from=${DTR_FIXTURE_RANGE.start}&to=${DTR_FIXTURE_RANGE.end}`,
    `/api/v1/attendance/corrections/${otherCorrectionId}`,
    `/api/v1/attendance/corrections/${otherCorrectionId}/proof`,
  ];
  for (const url of refused) {
    expect((await api.get(url)).status(), `GET ${url}`).toBe(403);
  }
  const own = `/api/v1/me/attendance/corrections/${otherCorrectionId}`;
  expect((await api.get(`${own}/proof`)).status()).toBe(404);
  expect((await api.post(`${own}/cancel`, { headers: await csrf(employee) })).status()).toBe(404);
  const mine = await api.get('/api/v1/me/attendance/corrections');
  expect(mine.status()).toBe(200);
  const rows = ((await mine.json()) as { data: { employeeNo: string }[] }).data;
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((r) => r.employeeNo === LINKED_EMPLOYEE_NO)).toBe(true);

  // Still pending for its own employee: nothing above changed it.
  const after = await hr.request.get(`/api/v1/attendance/corrections/${otherCorrectionId}`);
  expect(((await after.json()) as { request: { status: string } }).request.status).toBe('PENDING');
});

test('re-importing the same file with an override reason writes no new logs', async () => {
  test.setTimeout(4 * JOB_TIMEOUT_MS);
  await importFixture(po, 'Re-import check from the e2e run');
  await expect(po.getByRole('group', { name: '0 logs inserted', exact: true })).toBeVisible();
  const stored = await po
    .getByRole('group', { name: /^\d+ logs already stored$/ })
    .getAttribute('aria-label');
  expect(Number(stored!.split(' ')[0])).toBeGreaterThan(0);
});

test('PO resolves the discrepancies, approves the period and a manual entry on it is refused', async () => {
  test.setTimeout(6 * JOB_TIMEOUT_MS);
  await po.goto('/attendance/discrepancies');
  const select = po.getByLabel('Payroll period');
  const value = await select.locator('option', { hasText: DEMO_PERIOD_CODE }).getAttribute('value');
  expect(value, `${DEMO_PERIOD_CODE} is seeded by the demo seed`).not.toBeNull();
  await select.selectOption(value!);
  const periodId = value!;

  // With days still open, approval is blocked (and the period stays open).
  await po.getByRole('button', { name: 'Approve attendance' }).click();
  const dialog = po.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Approve attendance' }).click();
  await expect(
    dialog.getByRole('heading', { name: 'Approval blocked by open discrepancies' }),
  ).toBeVisible({ timeout: JOB_TIMEOUT_MS });
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();

  // One day through the Resolve dialog ...
  await po.reload();
  await po.getByLabel('Payroll period').selectOption(periodId);
  await po
    .getByRole('button', { name: /^Resolve / })
    .first()
    .click();
  const resolve = po.getByRole('dialog');
  await resolve.getByRole('radio', { name: /^Accept as is/ }).check();
  await resolve.getByLabel('Reason').fill('Accepted during the e2e review (synthetic data).');
  await resolve.getByRole('button', { name: 'Resolve day' }).click();
  await expect(resolve).toBeHidden();

  // ... and the rest through the API (about a hundred and thirty days with no punches).
  const headers = await csrf(po);
  for (let pass = 0; pass < 10; pass += 1) {
    const res = await po.request.get(
      `/api/v1/attendance/discrepancies?periodId=${periodId}&pageSize=100`,
    );
    expect(res.status()).toBe(200);
    const open = (
      (await res.json()) as {
        data: { employeeId: string; workDate: string; resolution: unknown }[];
      }
    ).data.filter((d) => d.resolution === null);
    if (open.length === 0) break;
    for (const d of open) {
      const made = await po.request.post('/api/v1/attendance/resolutions', {
        headers,
        data: {
          employeeId: d.employeeId,
          workDate: d.workDate,
          kind: 'ACCEPT_AS_IS',
          reason: 'Accepted during the e2e review (synthetic data).',
        },
      });
      expect(made.status(), `resolve ${d.workDate}`).toBe(201);
    }
  }

  // Approve; the four unknown-employee logs are accepted with a reason.
  await po.reload();
  await po.getByLabel('Payroll period').selectOption(periodId);
  await po.getByRole('button', { name: 'Approve attendance' }).click();
  const approve = po.getByRole('dialog');
  await approve.getByRole('checkbox', { name: /Accept unmatched logs/ }).check();
  await approve
    .getByLabel('Reason for accepting unmatched logs')
    .fill('Unknown employee numbers in the synthetic fixture.');
  await approve.getByRole('button', { name: 'Approve attendance' }).click();
  await expect(approve.getByRole('heading', { name: 'Attendance approved' })).toBeVisible({
    timeout: 2 * JOB_TIMEOUT_MS,
  });
  await approve.getByRole('button', { name: 'Close', exact: true }).first().click();

  // A manual entry on a date in the period is refused as locked.
  await po.goto(`/attendance/records?from=${DTR_FIXTURE_RANGE.start}&to=${DTR_FIXTURE_RANGE.end}`);
  await expect(po.getByText('Locked period').first()).toBeVisible();
  await po.getByRole('button', { name: 'Manual entry' }).click();
  const manual = po.getByRole('dialog');
  await manual.getByLabel('Search employees').fill(LINKED_EMPLOYEE_NO);
  const option = manual.locator('#manual-employee option', { hasText: LINKED_EMPLOYEE_NO });
  await expect(option).toHaveCount(1);
  await manual.locator('#manual-employee').selectOption((await option.getAttribute('value'))!);
  await manual.getByLabel('Work date').fill(LOCKED_DATE);
  await manual.getByLabel('Time 1').fill('09:00');
  await manual.getByLabel('Reason').fill('Added by hand during the e2e run.');
  await manual.getByRole('button', { name: 'Save entry' }).click();
  await expect(manual.getByText(/payroll period whose attendance is approved/)).toBeVisible();
});
