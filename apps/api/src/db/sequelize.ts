import { Sequelize } from 'sequelize';
import { env, requireEnv } from '../config/env.ts';

export function createSequelize(url: string): Sequelize {
  return new Sequelize(url, {
    dialect: 'postgres',
    logging: false,
    pool: { max: 10, min: 0, idle: 10_000 },
  });
}

/** The app instance connects as `careview_app`. Tests never touch the dev database. */
export const sequelize: Sequelize = createSequelize(
  env.NODE_ENV === 'test' ? requireEnv(env, 'DATABASE_URL_TEST') : env.DATABASE_URL,
);
