import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PgBoss } from 'pg-boss';
import { createApp } from './app.ts';
import { env as defaultEnv, requireEnv, type Env } from './config/env.ts';
import { sequelize } from './db/sequelize.ts';
import { createBoss, setBoss } from './jobs/boss.ts';
import { ensureQueues } from './jobs/queues.ts';
import { logger } from './utils/logger.ts';

export interface ApiHandle {
  server: http.Server;
  boss: PgBoss;
  close(): Promise<void>;
}

/**
 * Starts pg-boss (as a sender only: the worker process registers the handlers), makes it the
 * process-wide boss for `enqueue`, then listens. Without it a route that enqueues would throw.
 */
export async function bootstrapApi(opts: { env?: Env; port?: number } = {}): Promise<ApiHandle> {
  const env = opts.env ?? defaultEnv;
  // The app role (DATABASE_URL), never the migrator; tests use the test database.
  const boss = createBoss(
    env.NODE_ENV === 'test' ? requireEnv(env, 'DATABASE_URL_TEST') : env.DATABASE_URL,
  );
  await boss.start();
  let server: http.Server | undefined;
  try {
    await ensureQueues(boss);
    setBoss(boss);
    const app = createApp({});
    const listening = await new Promise<http.Server>((resolve, reject) => {
      const s = app.listen(opts.port ?? env.PORT, () => resolve(s));
      s.once('error', reject);
    });
    server = listening;
    return {
      server: listening,
      boss,
      async close() {
        setBoss(undefined);
        await new Promise<void>((resolve, reject) =>
          listening.close((err) => (err ? reject(err) : resolve())),
        );
        await boss.stop({ graceful: true });
      },
    };
  } catch (err) {
    setBoss(undefined);
    server?.close();
    await boss.stop({ graceful: false });
    throw err;
  }
}

function isEntrypoint(): boolean {
  const script = process.argv[1];
  return script !== undefined && path.resolve(script) === fileURLToPath(import.meta.url);
}

if (isEntrypoint()) {
  const api = await bootstrapApi({});
  const address = api.server.address();
  logger.info(
    { port: typeof address === 'object' && address ? address.port : defaultEnv.PORT },
    'api listening',
  );

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'api shutting down');
    try {
      await api.close();
      await sequelize.close();
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'api shutdown failed');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}
