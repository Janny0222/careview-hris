import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import { env } from '../../config/env.ts';

const SECRET = new TextEncoder().encode(env.JWT_SECRET);
const ALG = 'HS256';

/** Header `typ` values keep the two token kinds from being accepted in place of each other. */
const ACCESS_TYP = 'at+jwt';
const MFA_PENDING = 'mfa-pending';

export const ACCESS_TOKEN_TTL_SECONDS = 10 * 60;
export const MFA_PENDING_TTL_SECONDS = 5 * 60;

export interface AccessClaims {
  userId: string;
  sessionId: string;
}

/** Claims are only sub, sid, iat and exp. Permissions are never in the token. */
export function signAccessToken({ userId, sessionId }: AccessClaims): Promise<string> {
  return new SignJWT({ sid: sessionId })
    .setProtectedHeader({ alg: ALG, typ: ACCESS_TYP })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(SECRET);
}

export async function verifyAccessToken(token: string): Promise<AccessClaims> {
  const { payload } = await jwtVerify(token, SECRET, { algorithms: [ALG], typ: ACCESS_TYP });
  if (payload.aud !== undefined) throw new Error('unexpected audience on access token');
  if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
    throw new Error('malformed access token');
  }
  return { userId: payload.sub, sessionId: payload.sid };
}

/** Short-lived token proving the password step passed; consumed by `/auth/mfa/verify-login`. */
export function signMfaPendingToken(userId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: ALG, typ: MFA_PENDING })
    .setAudience(MFA_PENDING)
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${MFA_PENDING_TTL_SECONDS}s`)
    .sign(SECRET);
}

export async function verifyMfaPendingToken(token: string): Promise<{ userId: string }> {
  const { payload } = await jwtVerify(token, SECRET, {
    algorithms: [ALG],
    typ: MFA_PENDING,
    audience: MFA_PENDING,
  });
  if (typeof payload.sub !== 'string') throw new Error('malformed mfa-pending token');
  return { userId: payload.sub };
}

/** 32 random bytes, base64url. Used for refresh and CSRF tokens. */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Only this SHA-256 (hex) of a refresh token is stored. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
