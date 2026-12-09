// `pnpm e2e`: migrate, seed the demo users with a per-run password, then run Playwright.
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = { ...process.env };
// Generated for this run only and never printed. An explicit DEMO_PASSWORD is used as given.
env.DEMO_PASSWORD ||= randomBytes(18).toString('base64url');

function run(args) {
  const result = spawnSync(`pnpm ${args.join(' ')}`, {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: true,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(['db:migrate']);
run(['db:seed:demo']);
run([
  'exec',
  'playwright',
  'test',
  '--config',
  'e2e/playwright.config.ts',
  ...process.argv.slice(2),
]);
