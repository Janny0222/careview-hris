import argon2 from 'argon2';
import { env } from '../../config/env.ts';

const OPTIONS = {
  type: argon2.argon2id,
  memoryCost: env.ARGON2_MEMORY_COST,
  timeCost: env.ARGON2_TIME_COST,
  parallelism: env.ARGON2_PARALLELISM,
} as const;

export function hashPassword(pw: string): Promise<string> {
  return argon2.hash(pw, OPTIONS);
}

/** Returns false (never throws) for a wrong password or a malformed hash. */
export async function verifyPassword(hash: string, pw: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, pw);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Runs a verify against a constant dummy hash with the same parameters as real hashes, so a login
 * for an unknown email takes as long as one with a wrong password.
 */
export async function burnPasswordVerify(pw: string): Promise<void> {
  dummyHash ??= hashPassword('careview-dummy-password-for-timing');
  await verifyPassword(await dummyHash, pw);
}
