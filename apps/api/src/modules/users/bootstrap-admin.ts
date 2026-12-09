import { userEmailSchema } from '@careview/validation';
import { QueryTypes, type Sequelize } from 'sequelize';
import { createAuditService } from '../audit/audit.service.ts';
import { hashPassword } from '../auth/password.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { ACTIVATION_TTL_MS, activationLink } from './users.service.ts';

export interface BootstrapAdminInput {
  email: string;
  /** Public web origin the link points at. */
  baseUrl: string;
  now?: Date;
}

export interface BootstrapAdminResult {
  userId: string;
  email: string;
  activationLink: string;
}

export class BootstrapAdminError extends Error {}

/**
 * Creates a SUPER_ADMIN that is not yet activated (activated_at NULL, an unknowable password) plus
 * a one-time activation token, and audits `user.created` with no actor and reason "bootstrap".
 * Runs on the migrator connection, so it works before any user exists. Refuses an existing email.
 */
export async function bootstrapAdmin(
  db: Sequelize,
  input: BootstrapAdminInput,
): Promise<BootstrapAdminResult> {
  const parsed = userEmailSchema.safeParse(input.email);
  if (!parsed.success) throw new BootstrapAdminError(`Not a valid email: ${input.email}`);
  const email = parsed.data;
  const now = input.now ?? new Date();
  const token = randomToken();
  const passwordHash = await hashPassword(randomToken());
  const audit = createAuditService(db);

  const userId = await db.transaction(async (transaction) => {
    const existing = await db.query('SELECT 1 FROM users WHERE email = :email', {
      replacements: { email },
      type: QueryTypes.SELECT,
      transaction,
    });
    if (existing.length > 0) {
      throw new BootstrapAdminError(`A user with email ${email} already exists; nothing created`);
    }
    const [user] = await db.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, status, activated_at)
       VALUES (:email, :passwordHash, 'ACTIVE', NULL) RETURNING id`,
      { replacements: { email, passwordHash }, type: QueryTypes.SELECT, transaction },
    );
    const id = user!.id;
    const granted = await db.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT :id, id FROM roles WHERE code = 'SUPER_ADMIN' RETURNING user_id`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (granted.length !== 1) {
      throw new BootstrapAdminError('Role SUPER_ADMIN is missing; run db:migrate first');
    }
    await db.query(
      `INSERT INTO user_activation_tokens (user_id, token_hash, expires_at, created_by)
       VALUES (:id, :tokenHash, :expiresAt, NULL)`,
      {
        replacements: {
          id,
          tokenHash: hashToken(token),
          expiresAt: new Date(now.getTime() + ACTIVATION_TTL_MS),
        },
        transaction,
      },
    );
    await audit.record(
      {
        action: 'user.created',
        resourceType: 'user',
        resourceId: id,
        actorUserId: null,
        correlationId: `bootstrap-${id}`,
        reason: 'bootstrap',
        after: { email, roles: ['SUPER_ADMIN'], employeeId: null },
      },
      { transaction },
    );
    return id;
  });
  return { userId, email, activationLink: activationLink(input.baseUrl, token) };
}
