import { env, requireEnv, requireWorkerEnv } from './config/env.ts';
import { sequelize } from './db/sequelize.ts';
import { createBoss, setBoss } from './jobs/boss.ts';
import { registerHandlers } from './jobs/handlers/index.ts';
import { ensureQueues } from './jobs/queues.ts';
import { logger } from './utils/logger.ts';

requireWorkerEnv(env);

// The app role (DATABASE_URL), never the migrator.
const boss = createBoss(
  env.NODE_ENV === 'test' ? requireEnv(env, 'DATABASE_URL_TEST') : env.DATABASE_URL,
);
setBoss(boss);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'worker shutting down');
  try {
    await boss.stop({ graceful: true });
    await sequelize.close();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'worker shutdown failed');
    process.exit(1);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await boss.start();
await ensureQueues(boss);
await registerHandlers(boss);
logger.info('worker started');
