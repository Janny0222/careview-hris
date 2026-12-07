import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@careview/api',
    environment: 'node',
    // Test files share one database, so they must not run in parallel.
    fileParallelism: false,
    globalSetup: ['./tests/setup/global-setup.ts'],
    // Dev/test-only values so `pnpm test` works without a real .env.
    env: {
      NODE_ENV: 'test',
      PORT: '4000',
      DATABASE_URL: 'postgres://careview_app:app_dev_only@localhost:5434/careview',
      DATABASE_URL_MIGRATOR: 'postgres://careview_migrator:migrator_dev_only@localhost:5434/careview',
      DATABASE_URL_TEST: 'postgres://careview_app:app_dev_only@localhost:5434/careview_test',
      DATABASE_URL_TEST_MIGRATOR:
        'postgres://careview_migrator:migrator_dev_only@localhost:5434/careview_test',
      JWT_SECRET: 'test-only-jwt-secret-at-least-32-chars-long',
      DATA_ENCRYPTION_KEY: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
      CORS_ORIGIN: 'http://localhost:5173',
      ARGON2_MEMORY_COST: '1024',
    },
  },
});
