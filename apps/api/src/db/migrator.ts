import { fileURLToPath, pathToFileURL } from 'node:url';
import { QueryInterface, type Sequelize } from 'sequelize';
import { SequelizeStorage, Umzug } from 'umzug';
import { createSequelize } from './sequelize.ts';

const migrationsDir = fileURLToPath(new URL('./migrations/', import.meta.url));

function buildMigrator(sequelize: Sequelize): Umzug<QueryInterface> {
  return new Umzug<QueryInterface>({
    migrations: {
      glob: ['*.ts', { cwd: migrationsDir }],
      resolve: ({ name, path, context }) => ({
        name,
        up: async () => (await import(pathToFileURL(path as string).href)).up({ context }),
        down: async () => (await import(pathToFileURL(path as string).href)).down({ context }),
      }),
    },
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize, tableName: 'schema_migrations' }),
    logger: undefined,
  });
}

/** Migrations run as `careview_migrator`; pass a migrator URL. */
export function createMigrator(url: string): Umzug<QueryInterface> {
  return buildMigrator(createSequelize(url));
}

export async function runMigrations(url: string): Promise<void> {
  const sequelize = createSequelize(url);
  try {
    await buildMigrator(sequelize).up();
  } finally {
    await sequelize.close();
  }
}
