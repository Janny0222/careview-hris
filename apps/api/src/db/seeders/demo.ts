import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROLE_CODES, PRIVILEGED_ROLES, type RoleCode } from '@careview/shared';
import { generateSecret } from 'otplib';
import { QueryTypes } from 'sequelize';
import { env, requireEnv } from '../../config/env.ts';
import { hashPassword } from '../../modules/auth/password.ts';
import { encrypt } from '../../utils/crypto.ts';
import { createSequelize, sequelize as appSequelize } from '../sequelize.ts';
import { seedDemoAttendance } from './demo-attendance.ts';
import { seedDemoEmployees } from './demo-employees.ts';

/** Synthetic demo accounts only. Passwords come from DEMO_PASSWORD and are never stored in the repo. */
const DEMO_USERS: ReadonlyArray<{ email: string; roles: RoleCode[] }> = [
  { email: 'hr.admin@demo.careview.test', roles: ['SUPER_ADMIN'] },
  { email: 'hr.admin2@demo.careview.test', roles: ['SUPER_ADMIN'] },
  { email: 'payroll@demo.careview.test', roles: ['PAYROLL_OFFICER'] },
  { email: 'bookkeeping@demo.careview.test', roles: ['BOOKKEEPER'] },
  { email: 'employee@demo.careview.test', roles: ['EMPLOYEE'] },
];

/** The account linked to demo employee D0001, and the actor of the seeded (audited) records. */
const EMPLOYEE_LINK = 'employee@demo.careview.test';
const HR_ACTOR = 'hr.admin@demo.careview.test';

const SECRETS_FILE = path.resolve(import.meta.dirname, '../../../../../e2e/.demo-secrets.json');
const MIN_PASSWORD_LENGTH = 12;

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo users when NODE_ENV=production');
  }
  const password = env.DEMO_PASSWORD;
  if (!password) throw new Error('DEMO_PASSWORD is required to seed demo users');
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`DEMO_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }

  // The migrator connection writes regardless of the app role's grants.
  const db = createSequelize(requireEnv(env, 'DATABASE_URL_MIGRATOR'));
  const secrets: Record<string, { totpSecret: string }> = {};
  let employeeCount: number;
  try {
    const roleRows = await db.query<{ id: string; code: string }>('SELECT id, code FROM roles', {
      type: QueryTypes.SELECT,
    });
    const roleIds = new Map(roleRows.map((r) => [r.code, r.id]));
    for (const code of ROLE_CODES) {
      if (!roleIds.has(code)) throw new Error(`Role ${code} is missing; run db:migrate first`);
    }

    for (const user of DEMO_USERS) {
      const privileged = user.roles.some((r) => PRIVILEGED_ROLES.includes(r));
      const totpSecret = privileged ? generateSecret() : null;
      if (totpSecret) secrets[user.email] = { totpSecret };
      const passwordHash = await hashPassword(password);

      await db.transaction(async (transaction) => {
        const rows = await db.query<{ id: string }>(
          `INSERT INTO users (email, password_hash, status, mfa_secret_enc, mfa_enabled,
                              failed_attempts, locked_until, activated_at)
           VALUES ($email, $hash, 'ACTIVE', $secret, $mfa, 0, NULL, now())
           ON CONFLICT (email) DO UPDATE SET
             password_hash = EXCLUDED.password_hash,
             status = 'ACTIVE',
             mfa_secret_enc = EXCLUDED.mfa_secret_enc,
             mfa_enabled = EXCLUDED.mfa_enabled,
             failed_attempts = 0,
             locked_until = NULL,
             activated_at = now(),
             updated_at = now()
           RETURNING id`,
          {
            bind: {
              email: user.email,
              hash: passwordHash,
              secret: totpSecret ? encrypt(totpSecret) : null,
              mfa: privileged,
            },
            type: QueryTypes.SELECT,
            transaction,
          },
        );
        const userId = rows[0]!.id;
        await db.query('DELETE FROM user_roles WHERE user_id = $1', {
          bind: [userId],
          transaction,
        });
        for (const code of user.roles) {
          await db.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', {
            bind: [userId, roleIds.get(code)!],
            transaction,
          });
        }
        // A fresh secret invalidates any earlier recovery codes and sessions.
        await db.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', {
          bind: [userId],
          transaction,
        });
        await db.query(
          `UPDATE sessions SET revoked_at = now(), revoke_reason = 'demo_reseed'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          { bind: [userId], transaction },
        );
      });
    }

    // Synthetic org, employees and a document, written through the (audited) services as the
    // demo HR admin, then the demo EMPLOYEE account is linked to D0001.
    const actor = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', {
      bind: [HR_ACTOR],
      type: QueryTypes.SELECT,
    });
    const demo = await seedDemoEmployees(actor[0]!.id);
    await db.query(
      'UPDATE users SET employee_id = $1, updated_at = now() WHERE email = $2 AND employee_id IS DISTINCT FROM $1',
      { bind: [demo.linkedEmployeeId, EMPLOYEE_LINK] },
    );
    employeeCount = demo.employees;
    await seedDemoAttendance(actor[0]!.id, demo.ids);
  } finally {
    await db.close();
    await appSequelize.close();
  }

  mkdirSync(path.dirname(SECRETS_FILE), { recursive: true });
  writeFileSync(SECRETS_FILE, `${JSON.stringify(secrets, null, 2)}\n`);
  console.log(
    `seeded ${DEMO_USERS.length} demo users and ${employeeCount} synthetic employees; ` +
      'TOTP secrets written to e2e/.demo-secrets.json',
  );
}

await main();
