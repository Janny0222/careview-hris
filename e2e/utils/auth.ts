import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { currentTotp } from './totp.ts';

export const HR_EMAIL = 'hr.admin@demo.careview.test';
export const PAYROLL_EMAIL = 'payroll@demo.careview.test';
export const BOOKKEEPING_EMAIL = 'bookkeeping@demo.careview.test';
export const EMPLOYEE_EMAIL = 'employee@demo.careview.test';

const password = process.env.DEMO_PASSWORD;
if (!password) throw new Error('DEMO_PASSWORD is required; run via `pnpm e2e`');

const secrets = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', '.demo-secrets.json'), 'utf8'),
) as Record<string, { totpSecret: string }>;

/**
 * Signs in through the login page. Privileged accounts complete the TOTP step. The login
 * endpoint allows 10 requests a minute per IP, so specs sign in once and reuse the page.
 */
export async function signIn(page: Page, email: string, mfa: boolean): Promise<void> {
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
  await expect(page).not.toHaveURL(/\/login/);
}

/** A fresh context signed in as `email`, for a `beforeAll` shared by a describe block. */
export async function signedInPage(
  browser: Browser,
  testInfo: TestInfo,
  email: string,
  mfa: boolean,
): Promise<Page> {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  const page = await context.newPage();
  await signIn(page, email, mfa);
  return page;
}
