import { QueryInterface, type Sequelize } from 'sequelize';
import { SequelizeStorage, Umzug } from 'umzug';
import { migrations } from './migrations/index.ts';
import { createSequelize } from './sequelize.ts';

function buildMigrator(sequelize: Sequelize): Umzug<QueryInterface> {
  return new Umzug<QueryInterface>({
    // An explicit list (not a glob) so the same migrations run from source and from the bundle.
    migrations: migrations.map(({ name, up, down }) => ({
      name,
      up: ({ context }) => up({ context }),
      down: ({ context }) => down({ context }),
    })),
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
