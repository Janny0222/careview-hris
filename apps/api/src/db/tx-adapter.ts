import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';

/** Adapts a Sequelize transaction to the pg-boss `{ db }` option. */
export function sequelizeTxAdapter(t: Transaction): {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
} {
  // Sequelize v6 keeps the owning instance on the transaction but does not type it.
  const owner = (t as Transaction & { sequelize: Sequelize }).sequelize;
  return {
    async executeSql(text, values) {
      const rows = await owner.query(text, {
        transaction: t,
        type: QueryTypes.SELECT,
        raw: true,
        ...(values ? { bind: values as never } : {}),
      });
      return { rows };
    },
  };
}
