import { defineConfig } from 'tsup';

// Production bundle: entrypoints only. Workspace packages (TS source) are inlined; npm
// dependencies stay external and come from the deployed node_modules.
export default defineConfig({
  entry: {
    server: 'src/server.ts',
    worker: 'src/worker.ts',
    'migrate-cli': 'src/db/migrate-cli.ts',
    'audit-verify': 'src/modules/audit/verify-cli.ts',
    'create-admin': 'src/cli/create-admin.ts',
  },
  outDir: 'dist',
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  noExternal: [/^@careview\//],
  splitting: true,
  sourcemap: true,
  clean: true,
});
