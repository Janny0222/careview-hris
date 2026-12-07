import { createApp } from './app.ts';
import { env } from './config/env.ts';
import { logger } from './utils/logger.ts';

const app = createApp({});
app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'api listening');
});
