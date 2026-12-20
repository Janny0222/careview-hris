import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * Puts the demo attendance state back to "nothing imported" for the DTR fixture's range (see
 * `resetDemoAttendance` in apps/api/src/db/seeders/demo-attendance.ts), so the attendance journeys
 * start from the same place on every run. Dev/test databases only: the reset refuses production.
 */
export default function globalSetup(): void {
  const root = path.resolve(import.meta.dirname, '..');
  const result = spawnSync('pnpm --filter @careview/api db:reset:demo-attendance', {
    cwd: root,
    stdio: 'inherit',
    shell: true,
  });
  if (result.status !== 0) {
    throw new Error('the demo attendance reset failed; see the output above');
  }
}
