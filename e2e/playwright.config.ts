import { defineConfig, devices } from '@playwright/test';

const reuse = !process.env.CI;

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: '../test-results',
  globalSetup: './global-setup.ts',
  reporter: [['list'], ['html', { outputFolder: '../playwright-report', open: 'never' }]],
  // One shared database and a 10/min login rate limit per IP: run serially, never retry a login.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --filter @careview/api dev',
      url: 'http://localhost:4000/healthz',
      reuseExistingServer: reuse,
      timeout: 120_000,
      cwd: '..',
    },
    {
      // Imports validate and commit as jobs, and uploads are scanned by the real clamd
      // (compose-clamav-1 on 3310, started by `pnpm db:up`). No url: always a fresh worker.
      name: 'worker',
      command: 'pnpm --filter @careview/api worker',
      wait: { stdout: /worker started/ },
      env: { CLAMAV_HOST: process.env.CLAMAV_HOST ?? 'localhost' },
      timeout: 120_000,
      cwd: '..',
    },
    {
      command: 'pnpm --filter @careview/web dev',
      url: 'http://localhost:5173',
      reuseExistingServer: reuse,
      timeout: 120_000,
      cwd: '..',
    },
  ],
});
