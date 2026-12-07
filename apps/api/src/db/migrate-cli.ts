import { env } from '../config/env.ts';
import { runMigrations } from './migrator.ts';

await runMigrations(env.DATABASE_URL_MIGRATOR);
console.log('migrations up to date');
