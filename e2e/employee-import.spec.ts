import path from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E_EMPLOYEE_NOS } from '../apps/api/tests/fixtures/employee-import-contract.ts';
import { HR_EMAIL, signIn } from './utils/auth.ts';

// Five valid synthetic rows (apps/api/tests/fixtures/generate-employee-import.ts) whose org codes
// the demo seed creates. A rerun matches them as existing employees (updated or unchanged).
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'employee-import-e2e.xlsx');

/** The validate and commit jobs run on the real worker. */
const JOB_TIMEOUT_MS = 60_000;

test('HR imports the e2e workbook through the six-step wizard', async ({ page }) => {
  test.setTimeout(3 * JOB_TIMEOUT_MS);
  await signIn(page, HR_EMAIL, true);
  await page.goto('/employees/import');

  // 1. Upload
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);

  // 2. Map columns: the template headings are recognised without any manual mapping.
  await expect(page.getByRole('heading', { name: 'Map columns' })).toBeVisible();
  await expect(page.getByText('Auto-detected').first()).toBeVisible();
  await page.getByRole('button', { name: 'Validate file' }).click();

  // 3-4. Validate (a job), then Review
  await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible({
    timeout: JOB_TIMEOUT_MS,
  });
  await expect(page.getByRole('group', { name: '5 valid' })).toBeVisible();
  await expect(page.getByRole('group', { name: '0 errors' })).toBeVisible();
  await expect(page.getByRole('group', { name: '0 duplicates' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue to confirm' }).click();

  // 5. Confirm
  await expect(page.getByRole('heading', { name: 'Confirm import' })).toBeVisible();
  await page.getByRole('radio', { name: /^Create \+ update/ }).check();
  await page.getByRole('checkbox', { name: /^I reviewed/ }).check();
  await page.getByRole('button', { name: 'Start import' }).click();

  // 6. Results: every row is written (created on the first run, updated/unchanged after).
  await expect(page.getByRole('heading', { name: 'Import complete' })).toBeVisible({
    timeout: JOB_TIMEOUT_MS,
  });
  await expect(page.getByRole('group', { name: '0 skipped' })).toBeVisible();
  await expect(page.getByRole('group', { name: '0 failed' })).toBeVisible();
  const counts = await Promise.all(
    ['created', 'updated', 'unchanged'].map(async (label) => {
      const name = await page
        .getByRole('group', { name: new RegExp(`^\\d+ ${label}$`) })
        .getAttribute('aria-label');
      return Number(name!.split(' ')[0]);
    }),
  );
  expect(counts.reduce((a, b) => a + b, 0)).toBe(E2E_EMPLOYEE_NOS.length);

  // The directory keeps the leading zeros of every imported employee number.
  await page.getByRole('link', { name: 'Go to employees' }).click();
  await expect(page).toHaveURL(/\/employees$/);
  for (const employeeNo of E2E_EMPLOYEE_NOS) {
    await page.getByLabel('Search', { exact: true }).fill(employeeNo);
    await expect(page.getByRole('cell', { name: employeeNo, exact: true })).toBeVisible();
  }
});
