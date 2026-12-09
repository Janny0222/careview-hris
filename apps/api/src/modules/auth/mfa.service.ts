import { randomInt } from 'node:crypto';
import { PRIVILEGED_ROLES, type MeDto } from '@careview/shared';
import type { MfaDisableInput } from '@careview/validation';
import { generateSecret, generateURI, verify } from 'otplib';
import type { Transaction } from 'sequelize';
import { env } from '../../config/env.ts';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { decrypt, encrypt } from '../../utils/crypto.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import { User } from '../users/users.models.ts';
import { RecoveryCode } from './auth.models.ts';
import { authRepository, type AuthRepository } from './auth.repository.ts';
import { type AuthService, type IssuedSession, type RequestMeta } from './auth.service.ts';
import { hashPassword, verifyPassword } from './password.ts';
import { verifyMfaPendingToken } from './tokens.ts';

export const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** TOTP: 30 s step, accepting one step either side. */
const TOTP_TOLERANCE_SECONDS = 30;

export type MfaVerifyInput = { code: string } | { recoveryCode: string };

export interface MfaServiceOptions {
  auth: AuthService;
  /** Defaults to the auth service's clock. */
  now?: () => Date;
  audit?: AuditService;
  repo?: AuthRepository;
}

const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
const mfaInvalid = () => new AppError(401, 'MFA_INVALID', 'Invalid verification code');
const accountLocked = () => new AppError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked');

/** `XXXX-XXXX` over the base32 alphabet A-Z2-7. */
function newRecoveryCode(): string {
  const pick = () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]!;
  const chars = Array.from({ length: 8 }, pick).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** Uppercases, strips whitespace and inserts the dash if it is missing. */
export function normalizeRecoveryCode(input: string): string {
  const s = input.toUpperCase().replace(/\s+/g, '');
  return !s.includes('-') && s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

const RECOVERY_FORMAT = /^[A-Z2-7]{4}-[A-Z2-7]{4}$/;

export function createMfaService(opts: MfaServiceOptions) {
  const auth = opts.auth;
  const now = opts.now ?? auth.now;
  const audit = opts.audit ?? auditService;
  const repo = opts.repo ?? authRepository;

  async function checkTotp(secretEnc: Buffer, code: string): Promise<boolean> {
    const result = await verify({
      secret: decrypt(secretEnc),
      token: code,
      epoch: Math.floor(now().getTime() / 1000),
      epochTolerance: TOTP_TOLERANCE_SECONDS,
    });
    return result.valid;
  }

  /** Returns the id of the unused recovery code matching `input`, or null. */
  async function findRecoveryCode(userId: string, input: string): Promise<string | null> {
    const normalized = normalizeRecoveryCode(input);
    if (!RECOVERY_FORMAT.test(normalized)) return null;
    const unused = await RecoveryCode.findAll({ where: { userId, usedAt: null } });
    for (const row of unused) {
      if (await verifyPassword(row.codeHash, normalized)) return row.id;
    }
    return null;
  }

  async function failed(userId: string, reason: string, meta: RequestMeta): Promise<void> {
    await audit.record({
      action: 'auth.login_failed',
      resourceType: 'user',
      resourceId: userId,
      // Not authenticated yet: the targeted user is the resource, not the actor.
      actorUserId: null,
      actorIp: meta.ip,
      correlationId: meta.correlationId,
      after: { reason },
    });
  }

  async function activeUser(userId: string): Promise<User> {
    const user = await repo.findUserById(userId);
    if (!user || user.status !== 'ACTIVE') throw unauthenticated();
    return user;
  }

  return {
    /** Stores a new pending secret (replacing any earlier one); MFA stays disabled until confirmed. */
    async enrollStart(userId: string): Promise<{ otpauthUrl: string; secretBase32: string }> {
      const user = await activeUser(userId);
      if (user.mfaEnabled) throw new AppError(409, 'CONFLICT', 'MFA is already enabled');
      const secretBase32 = generateSecret();
      // Guarded so a concurrent confirm cannot be overwritten into a half-enabled state.
      const [count] = await User.update(
        { mfaSecretEnc: encrypt(secretBase32) },
        { where: { id: userId, mfaEnabled: false } },
      );
      if (count !== 1) throw new AppError(409, 'CONFLICT', 'MFA is already enabled');
      const otpauthUrl = generateURI({
        issuer: env.MFA_ISSUER,
        label: user.email,
        secret: secretBase32,
      });
      return { otpauthUrl, secretBase32 };
    },

    /**
     * Verifies the first code, enables MFA and replaces the recovery codes. A scoped enrollment
     * session is revoked and a full session issued in the same transaction; a full session is
     * left alone (`session` is then undefined).
     */
    async enrollConfirm(
      userId: string,
      sessionId: string,
      code: string,
      meta: RequestMeta,
    ): Promise<{ recoveryCodes: string[]; session?: IssuedSession }> {
      const user = await activeUser(userId);
      if (user.mfaEnabled) throw new AppError(409, 'CONFLICT', 'MFA is already enabled');
      const pending = user.mfaSecretEnc;
      if (!pending) throw new AppError(409, 'CONFLICT', 'MFA enrollment has not been started');
      // Not counted toward lockout: the caller is already authenticated.
      if (!(await checkTotp(pending, code))) throw mfaInvalid();

      const current = await repo.findSessionById(sessionId);
      if (!current || current.userId !== userId) throw unauthenticated();

      const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
      const hashes = await Promise.all(recoveryCodes.map((c) => hashPassword(c)));

      const persist = async (transaction: Transaction): Promise<void> => {
        // Only enable if the secret that was just verified is still the pending one.
        const [count] = await User.update(
          { mfaEnabled: true },
          { where: { id: userId, mfaEnabled: false, mfaSecretEnc: pending }, transaction },
        );
        if (count !== 1) throw new AppError(409, 'CONFLICT', 'MFA enrollment changed; start again');
        await RecoveryCode.destroy({ where: { userId }, transaction });
        await RecoveryCode.bulkCreate(
          hashes.map((codeHash) => ({ userId, codeHash })),
          { transaction },
        );
        if (current.scope === 'MFA_ENROLL') {
          await repo.revoke(current.id, 'mfa_enrolled', now(), transaction);
        }
        await audit.record(
          {
            action: 'auth.mfa_enrolled',
            resourceType: 'user',
            resourceId: userId,
            actorUserId: userId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
          },
          { transaction },
        );
      };

      if (current.scope === 'MFA_ENROLL') {
        const roles = await repo.roleCodes(userId);
        const session = await auth.startSession(userId, roles, 'FULL', meta, persist);
        return { recoveryCodes, session };
      }
      await sequelize.transaction(persist);
      return { recoveryCodes };
    },

    /** Second login step: the `cv_mfa` token plus a TOTP or recovery code. */
    async verifyLogin(
      mfaToken: string | undefined,
      input: MfaVerifyInput,
      meta: RequestMeta,
    ): Promise<{ me: MeDto; session: IssuedSession }> {
      if (!mfaToken) throw unauthenticated();
      let userId: string;
      try {
        ({ userId } = await verifyMfaPendingToken(mfaToken));
      } catch {
        throw unauthenticated();
      }
      const user = await activeUser(userId);
      const secret = user.mfaSecretEnc;
      if (!user.mfaEnabled || !secret) throw unauthenticated();

      // Same atomic reservation as the password step: counts as a failure until proven, refuses
      // locked accounts (even with a correct code) and bounds parallel guesses.
      const at = now();
      if ((await repo.reserveAttempt(userId, at)) === null) {
        await failed(userId, 'locked', meta);
        throw accountLocked();
      }

      // From here every failure (a wrong code, or an unexpected error in decrypt, checkTotp or
      // startSession) settles the reservation through lockIfExhausted in withReservation.
      return auth.withReservation(userId, at, async () => {
        const recoveryId =
          'code' in input ? null : await findRecoveryCode(userId, input.recoveryCode);
        const valid = 'code' in input ? await checkTotp(secret, input.code) : recoveryId !== null;
        const reject = async (): Promise<never> => {
          await failed(userId, 'bad_mfa', meta);
          throw mfaInvalid();
        };
        if (!valid) return reject();

        const roles = await repo.roleCodes(userId);
        const consumeRecovery = async (transaction: Transaction): Promise<void> => {
          if (recoveryId === null) return;
          // Single use: only the request that flips used_at wins a parallel race.
          const [count] = await RecoveryCode.update(
            { usedAt: at },
            { where: { id: recoveryId, usedAt: null }, transaction },
          );
          if (count !== 1) throw mfaInvalid();
        };
        let session: IssuedSession;
        try {
          session = await auth.startSession(userId, roles, 'FULL', meta, consumeRecovery);
        } catch (err) {
          if (err instanceof AppError && err.code === 'MFA_INVALID') return reject();
          if (err instanceof AppError && err.code === 'ACCOUNT_LOCKED') {
            await failed(userId, 'locked', meta);
          }
          throw err;
        }
        return { me: await auth.me(userId), session };
      });
    },

    /**
     * Admin reset of a user's MFA. A privileged user cannot disable their own. Revokes all of the
     * target's sessions.
     */
    async disable(actorId: string, input: MfaDisableInput, meta: RequestMeta): Promise<void> {
      const target = await repo.findUserById(input.userId);
      if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found');
      if (target.id === actorId) {
        const roles = await repo.roleCodes(actorId);
        if (roles.some((r) => PRIVILEGED_ROLES.includes(r))) {
          throw new AppError(
            422,
            'MFA_REQUIRED_FOR_ROLE',
            'MFA cannot be disabled for a user with a privileged role',
          );
        }
      }
      await sequelize.transaction(async (transaction) => {
        await User.update(
          { mfaEnabled: false, mfaSecretEnc: null },
          { where: { id: target.id }, transaction },
        );
        await RecoveryCode.destroy({ where: { userId: target.id }, transaction });
        const revokedSessionIds = await repo.revokeAllForUser(
          target.id,
          'mfa_disabled',
          now(),
          transaction,
        );
        await audit.record(
          {
            action: 'auth.mfa_disabled',
            resourceType: 'user',
            resourceId: target.id,
            actorUserId: actorId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
            reason: input.reason,
            before: { mfaEnabled: target.mfaEnabled },
            after: { mfaEnabled: false, revokedSessionIds },
          },
          { transaction },
        );
      });
    },
  };
}

export type MfaService = ReturnType<typeof createMfaService>;
