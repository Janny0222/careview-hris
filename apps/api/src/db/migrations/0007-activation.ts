import type { QueryInterface } from 'sequelize';

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // One-time activation links for new users. Only the SHA-256 of the token is stored.
  await qi.sequelize.query(`CREATE TABLE user_activation_tokens (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    used_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid NULL
  )`);
  await qi.sequelize.query(
    'CREATE INDEX user_activation_tokens_user_id_idx ON user_activation_tokens (user_id)',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('DROP TABLE IF EXISTS user_activation_tokens');
}
