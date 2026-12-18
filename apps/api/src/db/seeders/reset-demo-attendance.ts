import { env, requireEnv } from '../../config/env.ts';
import { createSequelize } from '../sequelize.ts';
import { resetDemoAttendance } from './demo-attendance.ts';

/**
 * `pnpm --filter @careview/api db:reset:demo-attendance`: the e2e global setup runs this so every
 * run starts with nothing imported for the demo range. Dev/test only; refuses production.
 */
if (process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production') {
  throw new Error('Refusing to reset demo attendance when NODE_ENV=production');
}
const db = createSequelize(requireEnv(env, 'DATABASE_URL_MIGRATOR'));
try {
  await resetDemoAttendance(db);
  console.log('demo attendance reset (range 2026-12-01..15, period reopened)');
} finally {
  await db.close();
}
