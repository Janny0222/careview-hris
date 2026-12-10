import { expect, test } from '@playwright/test';
import {
  BOOKKEEPING_EMAIL,
  EMPLOYEE_EMAIL,
  HR_EMAIL,
  PAYROLL_EMAIL,
  signIn,
} from './utils/auth.ts';

const ROLES = [
  { email: HR_EMAIL, landing: '/hr', heading: 'HR dashboard', mfa: true },
  { email: PAYROLL_EMAIL, landing: '/payroll', heading: 'Payroll dashboard', mfa: true },
  {
    email: BOOKKEEPING_EMAIL,
    landing: '/bookkeeping',
    heading: 'Bookkeeping dashboard',
    mfa: true,
  },
  { email: EMPLOYEE_EMAIL, landing: '/me', heading: 'My home', mfa: false },
] as const;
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
