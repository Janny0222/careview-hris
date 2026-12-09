import { env, requireEnv } from '../config/env.ts';
import { runMigrations } from './migrator.ts';

await runMigrations(requireEnv(env, 'DATABASE_URL_MIGRATOR'));
console.log('migrations up to date');
