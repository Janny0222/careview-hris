import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { currentTotp } from './utils/totp.ts';

const password = process.env.DEMO_PASSWORD;
if (!password) throw new Error('DEMO_PASSWORD is required; run via `pnpm e2e`');

const secrets = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '.demo-secrets.json'), 'utf8'),
) as Record<string, { totpSecret: string }>;

const ROLES = [
  { email: 'hr.admin@demo.careview.test', landing: '/hr', heading: 'HR dashboard', mfa: true },
  {
    email: 'payroll@demo.careview.test',
    landing: '/payroll',
    heading: 'Payroll dashboard',
    mfa: true,
  },
  {
    email: 'bookkeeping@demo.careview.test',
    landing: '/bookkeeping',
    heading: 'Bookkeeping dashboard',
    mfa: true,
  },
  { email: 'employee@demo.careview.test', landing: '/me', heading: 'My home', mfa: false },
] as const;

async function signIn(page: Page, email: string, mfa: boolean): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (mfa) {
    await expect(page).toHaveURL(/\/login\/mfa$/);
    const secret = secrets[email]?.totpSecret;
    if (!secret) throw new Error(`no TOTP secret for ${email}; run the demo seed`);
    // The six-digit field auto-submits when complete.
    await page.getByLabel('Verification code').pressSequentially(await currentTotp(secret));
  }
}

const PRIVILEGED = ROLES.filter((r) => r.mfa);
const EMPLOYEE = ROLES[3];

for (const role of PRIVILEGED) {
  test(`${role.email} signs in with TOTP and lands on ${role.landing}`, async ({ page }) => {
    await signIn(page, role.email, true);
    await expect(page).toHaveURL(new RegExp(`${role.landing}$`));
    await expect(page.getByRole('heading', { level: 1, name: role.heading })).toBeVisible();
  });
}

// One employee login (the login endpoint allows 10/min per IP) covers landing, denial and logout.
test('employee lands on home, is denied users page and API, then signs out', async ({ page }) => {
  await signIn(page, EMPLOYEE.email, false);
  await expect(page).toHaveURL(/\/me$/);
  await expect(page.getByRole('heading', { level: 1, name: EMPLOYEE.heading })).toBeVisible();

  await page.goto('/hr/users');
  await expect(page.getByRole('heading', { name: "You don't have access" })).toBeVisible();

  // page.request shares the page's cookies.
  const response = await page.request.get('/api/v1/users');
  expect(response.status()).toBe(403);

  await page.goto('/me');
  await expect(page.getByRole('heading', { level: 1, name: EMPLOYEE.heading })).toBeVisible();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
});
