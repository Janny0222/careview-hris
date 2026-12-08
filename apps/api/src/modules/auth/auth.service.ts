import { randomUUID } from 'node:crypto';
import { PRIVILEGED_ROLES, type MeDto, type RoleCode } from '@careview/shared';
import { LRUCache } from 'lru-cache';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import { rbacService, type RbacService } from '../rbac/rbac.service.ts';
import type { User } from '../users/users.models.ts';
import type { Session, SessionScope } from './auth.models.ts';
import { authRepository, type AuthRepository } from './auth.repository.ts';
import { burnPasswordVerify, verifyPassword } from './password.ts';
import {
  hashToken,
  randomToken,
  signAccessToken,
  signMfaPendingToken,
  verifyAccessToken,
  type AccessClaims,
} from './tokens.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const LOCKOUT_MS = 15 * MINUTE;
export const PRIVILEGED_SESSION_MS = 8 * HOUR;
export const EMPLOYEE_SESSION_MS = 7 * 24 * HOUR;
export const IDLE_TIMEOUT_MS = 8 * HOUR;
export const REFRESH_GRACE_MS = 10 * 1000;
/** `last_used_at` is written at most this often by `authenticate`. */
const TOUCH_THROTTLE_MS = MINUTE;

export interface RequestMeta {
  ip?: string | undefined;
  userAgent?: string | undefined;
  correlationId: string;
}

export interface IssuedSession {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  /** Remaining absolute lifetime of the session. */
  sessionMaxAgeMs: number;
}

export type LoginResult =
  | { kind: 'session'; me: MeDto; session: IssuedSession }
  | { kind: 'mfa_enrollment_required'; session: IssuedSession }
  | { kind: 'mfa_required'; mfaPendingToken: string };

export interface AuthServiceOptions {
  now?: () => Date;
  audit?: AuditService;
  repo?: AuthRepository;
  /** Effective permissions for /auth/me. */
  rbac?: RbacService;
}

const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
const accountLocked = () => new AppError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked');
const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Authentication required');

function requiresMfa(roles: readonly RoleCode[]): boolean {
  return roles.some((r) => PRIVILEGED_ROLES.includes(r));
}

export function createAuthService(opts: AuthServiceOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const audit = opts.audit ?? auditService;
  const repo = opts.repo ?? authRepository;
  const rbac = opts.rbac ?? rbacService;

  /**
   * Grace cache for the refresh-token race (two tabs refreshing at once): session id -> the
   * plaintext of its latest refresh token, kept for 10 s so a request presenting the immediately
   * previous token gets the current pair instead of tripping reuse detection.
   *
   * Single-process limitation: this lives in this process's memory. With several API processes,
   * a grace request that lands on another process misses the cache and gets a 401 (without
   * revoking anything), so that client has to log in again.
   */
  const grace = new LRUCache<string, { refreshToken: string }>({
    max: 10_000,
    ttl: REFRESH_GRACE_MS,
    // Read the (injectable) clock on every check instead of caching it.
    ttlResolution: 0,
    perf: { now: () => now().getTime() },
  });

  function isActive(s: Session, at: Date): boolean {
    return (
      s.revokedAt === null &&
      s.expiresAt.getTime() > at.getTime() &&
      s.lastUsedAt.getTime() + IDLE_TIMEOUT_MS >= at.getTime()
    );
  }

  async function isUserActive(userId: string): Promise<boolean> {
    return (await repo.findUserById(userId))?.status === 'ACTIVE';
  }

  async function issue(s: Session, refreshToken: string, at: Date): Promise<IssuedSession> {
    return {
      sessionId: s.id,
      accessToken: await signAccessToken({ userId: s.userId, sessionId: s.id }),
      refreshToken,
      sessionMaxAgeMs: s.expiresAt.getTime() - at.getTime(),
    };
  }

  async function buildMe(user: User): Promise<MeDto> {
    const [roles, permissions] = await Promise.all([
      repo.roleCodes(user.id),
      rbac.getEffectivePermissions(user.id),
    ]);
    return {
      id: user.id,
      email: user.email,
      roles,
      permissions: [...permissions].sort(),
      mfaEnabled: user.mfaEnabled,
      mustEnrollMfa: requiresMfa(roles) && !user.mfaEnabled,
    };
  }

  /**
   * Audits a failed login. The actor is always null (nobody is authenticated yet); the targeted
   * user, when known, is the resource.
   */
  async function loginFailed(
    targetUserId: string | null,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    // Never include the password or the submitted email.
    await audit.record({
      action: 'auth.login_failed',
      resourceType: 'user',
      ...(targetUserId !== null && { resourceId: targetUserId }),
      actorUserId: null,
      actorIp: meta.ip,
      correlationId: meta.correlationId,
      after: { reason },
    });
  }

  /**
   * Runs the work that follows `reserveAttempt`. Any error, whether a rejection or an unexpected
   * failure, settles the reservation via `lockIfExhausted` before it propagates; otherwise five
   * leaked reservations leave failed_attempts = 5 with locked_until NULL, which refuses every
   * login forever. Success paths settle it themselves (startSession resets, or
   * releaseReservation).
   */
  async function withReservation<T>(userId: string, at: Date, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      await repo
        .lockIfExhausted(userId, new Date(at.getTime() + LOCKOUT_MS))
        .catch(() => undefined);
      throw err;
    }
  }

  /**
   * Creates a session (a new refresh family) and audits `auth.login`. Lifetime: 8 h if the user
   * holds any role other than EMPLOYEE, otherwise (including no roles) 7 days.
   */
  async function startSession(
    userId: string,
    roles: readonly RoleCode[],
    scope: SessionScope,
    meta: RequestMeta,
    /** Runs inside the session transaction, after the lock check and before the session insert. */
    inTransaction?: (transaction: Transaction) => Promise<void>,
  ): Promise<IssuedSession> {
    const at = now();
    const refreshToken = randomToken();
    const lifetime = roles.some((r) => r !== 'EMPLOYEE')
      ? PRIVILEGED_SESSION_MS
      : EMPLOYEE_SESSION_MS;
    const session = await sequelize.transaction(async (transaction) => {
      // A lock may have landed while the password was verified: refuse, and create no session.
      if (!(await repo.resetAttemptsUnlessLocked(userId, at, at, transaction)))
        throw accountLocked();
      await inTransaction?.(transaction);
      const s = await repo.createSession(
        {
          userId,
          refreshTokenHash: hashToken(refreshToken),
          familyId: randomUUID(),
          expiresAt: new Date(at.getTime() + lifetime),
          lastUsedAt: at,
          scope,
          ip: meta.ip ?? null,
          userAgent: meta.userAgent ?? null,
        },
        transaction,
      );
      await audit.record(
        {
          action: 'auth.login',
          resourceType: 'session',
          resourceId: s.id,
          actorUserId: userId,
          actorIp: meta.ip,
          correlationId: meta.correlationId,
          after: { scope },
        },
        { transaction },
      );
      return s;
    });
    return issue(session, refreshToken, at);
  }

  return {
    /** Exposed for the MFA service, which creates sessions after the second factor. */
    startSession,
    /** The injected clock, shared so the MFA service measures TOTP time the same way. */
    now,
    /** Shared with the MFA service, whose verify step also reserves an attempt. */
    withReservation,

    async login(email: string, password: string, meta: RequestMeta): Promise<LoginResult> {
      const at = now();
      const user = await repo.findUserByEmail(email);
      if (!user) {
        // Same work as a wrong password so response timing does not reveal unknown emails.
        await burnPasswordVerify(password);
        await loginFailed(null, 'unknown_user', meta);
        throw invalidCredentials();
      }
      // Reserve the attempt atomically before the slow verify. This refuses locked accounts and
      // bounds parallel guesses; the decision never relies on the row loaded above.
      if ((await repo.reserveAttempt(user.id, at)) === null) {
        await loginFailed(user.id, 'locked', meta);
        throw accountLocked();
      }
      // From here every failure (bad password, disabled user, or an unexpected error) settles the
      // reservation through lockIfExhausted in withReservation.
      return withReservation(user.id, at, async (): Promise<LoginResult> => {
        if (!(await verifyPassword(user.passwordHash, password))) {
          await loginFailed(user.id, 'bad_password', meta);
          throw invalidCredentials();
        }
        if (user.status !== 'ACTIVE') {
          await loginFailed(user.id, 'disabled', meta);
          throw invalidCredentials();
        }

        if (user.mfaEnabled) {
          // Password step passed; the session is created after the TOTP step. Only give back
          // this attempt's own reservation: resetting to 0 would let wrong TOTP guesses be
          // interleaved with fresh password logins and never reach the lock. startSession does
          // the full reset.
          if (!(await repo.releaseReservation(user.id, at))) {
            await loginFailed(user.id, 'locked', meta);
            throw accountLocked();
          }
          return { kind: 'mfa_required', mfaPendingToken: await signMfaPendingToken(user.id) };
        }
        const roles = await repo.roleCodes(user.id);
        const start = async (scope: SessionScope): Promise<IssuedSession> => {
          try {
            return await startSession(user.id, roles, scope, meta);
          } catch (err) {
            if (err instanceof AppError && err.code === 'ACCOUNT_LOCKED') {
              await loginFailed(user.id, 'locked', meta);
            }
            throw err;
          }
        };
        if (requiresMfa(roles)) {
          return { kind: 'mfa_enrollment_required', session: await start('MFA_ENROLL') };
        }
        const session = await start('FULL');
        return { kind: 'session', me: await buildMe(user), session };
      });
    },

    /** Rotates the refresh token (rotation algorithm from the Task 7 brief). */
    async refresh(token: string, meta: RequestMeta): Promise<IssuedSession> {
      const at = now();
      const hash = hashToken(token);

      const current = await repo.findSessionByTokenHash(hash);
      if (current) {
        if (!isActive(current, at) || !(await isUserActive(current.userId))) {
          throw unauthenticated();
        }
        const next = randomToken();
        if (await repo.rotate(current.id, hash, hashToken(next), at)) {
          grace.set(current.id, { refreshToken: next });
          return issue(current, next, at);
        }
        // Lost a concurrent rotation: the presented token is now the previous one.
      }

      const prev = await repo.findSessionByPreviousTokenHash(hash);
      if (!prev || prev.revokedAt !== null || prev.rotatedAt === null) throw unauthenticated();

      if (at.getTime() - prev.rotatedAt.getTime() <= REFRESH_GRACE_MS) {
        const cached = grace.get(prev.id);
        if (
          !cached ||
          hashToken(cached.refreshToken) !== prev.refreshTokenHash ||
          !isActive(prev, at) ||
          !(await isUserActive(prev.userId))
        ) {
          // Cannot prove this is the two-tab race; refuse without revoking.
          throw unauthenticated();
        }
        await repo.touch(prev.id, at);
        return issue(prev, cached.refreshToken, at);
      }

      // An old token came back after the grace window: assume theft and kill the family.
      const revokedSessionIds = await sequelize.transaction(async (transaction) => {
        const ids = await repo.revokeFamily(prev.familyId, 'refresh_reuse', at, transaction);
        await audit.record(
          {
            action: 'auth.refresh_reuse_detected',
            resourceType: 'session',
            resourceId: prev.id,
            actorUserId: null,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
            after: { userId: prev.userId, familyId: prev.familyId, revokedSessionIds: ids },
          },
          { transaction },
        );
        return ids;
      });
      for (const id of revokedSessionIds) grace.delete(id);
      throw unauthenticated();
    },

    /**
     * Validates the session behind an access token: it must exist, belong to the user, be neither
     * revoked nor expired (absolute or idle), and the user must be ACTIVE.
     */
    async authenticate(userId: string, sessionId: string): Promise<Session> {
      const at = now();
      const session = await repo.findSessionById(sessionId);
      if (!session || session.userId !== userId || !isActive(session, at)) {
        throw unauthenticated();
      }
      if (!(await isUserActive(userId))) throw unauthenticated();
      if (at.getTime() - session.lastUsedAt.getTime() >= TOUCH_THROTTLE_MS) {
        await repo.touch(session.id, at);
      }
      return session;
    },

    async me(userId: string): Promise<MeDto> {
      const user = await repo.findUserById(userId);
      if (!user) throw unauthenticated();
      return buildMe(user);
    },

    /**
     * Revokes the caller's session, identified by the access token or, when that is missing or
     * expired, by the refresh token. Does nothing if neither identifies a session.
     */
    async logout(
      tokens: { accessToken?: string | undefined; refreshToken?: string | undefined },
      meta: RequestMeta,
    ): Promise<void> {
      let target: AccessClaims | null = null;
      if (tokens.accessToken) {
        target = await verifyAccessToken(tokens.accessToken).catch(() => null);
      }
      if (!target && tokens.refreshToken) {
        const hash = hashToken(tokens.refreshToken);
        const s =
          (await repo.findSessionByTokenHash(hash)) ??
          (await repo.findSessionByPreviousTokenHash(hash));
        if (s) target = { userId: s.userId, sessionId: s.id };
      }
      if (!target) return;
      const { userId, sessionId } = target;
      await sequelize.transaction(async (transaction) => {
        if (!(await repo.revoke(sessionId, 'logout', now(), transaction))) return;
        await audit.record(
          {
            action: 'auth.logout',
            resourceType: 'session',
            resourceId: sessionId,
            actorUserId: userId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
          },
          { transaction },
        );
      });
      grace.delete(sessionId);
    },

    /** Revokes every other active session of the caller. Returns how many were revoked. */
    async revokeOtherSessions(
      userId: string,
      sessionId: string,
      meta: RequestMeta,
    ): Promise<number> {
      const ids = await sequelize.transaction(async (transaction) => {
        const revoked = await repo.revokeOthers(
          userId,
          sessionId,
          'revoke_all',
          now(),
          transaction,
        );
        if (revoked.length > 0) {
          await audit.record(
            {
              action: 'session.revoked',
              resourceType: 'user',
              resourceId: userId,
              actorUserId: userId,
              actorIp: meta.ip,
              correlationId: meta.correlationId,
              reason: 'revoke_all',
              after: { revokedSessionIds: revoked },
            },
            { transaction },
          );
        }
        return revoked;
      });
      for (const id of ids) grace.delete(id);
      return ids.length;
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;

export const authService: AuthService = createAuthService();
