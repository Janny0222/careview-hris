/**
 * Bootstrap CLI: creates the first (or an extra) SUPER_ADMIN and prints its one-time activation
 * link to stdout, once. Uses the migrator connection.
 *
 *   pnpm --filter @careview/api create-admin --email hr@example.com      (dev)
 *   node dist/create-admin.js --email hr@example.com                     (prod image)
 *
 * The link's origin is PUBLIC_BASE_URL (required in production, http://localhost:5173 otherwise).
 */
import { parseArgs } from 'node:util';
import { env, requireEnv } from '../config/env.ts';
import { createSequelize } from '../db/sequelize.ts';
import { BootstrapAdminError, bootstrapAdmin } from '../modules/users/bootstrap-admin.ts';

const { values } = parseArgs({ options: { email: { type: 'string' } }, strict: true });
if (!values.email) {
  console.error('usage: create-admin --email <address>');
  process.exit(2);
}

const db = createSequelize(requireEnv(env, 'DATABASE_URL_MIGRATOR'));
try {
  const result = await bootstrapAdmin(db, { email: values.email, baseUrl: env.PUBLIC_BASE_URL });
  console.log(`Created SUPER_ADMIN ${result.email} (${result.userId}).`);
  console.log('One-time activation link (valid 72 h, shown only now):');
  console.log(result.activationLink);
} catch (err) {
  if (!(err instanceof BootstrapAdminError)) throw err;
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
