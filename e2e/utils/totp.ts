import { generate } from 'otplib';

const STEP_SECONDS = 30;
const MIN_REMAINING_MS = 3000;

/**
 * Current TOTP code for `secret`. Waits for the next step first if fewer than 3 s remain in the
 * current one, so the code cannot expire between generation and verification.
 */
export async function currentTotp(secret: string): Promise<string> {
  const stepMs = STEP_SECONDS * 1000;
  const remaining = stepMs - (Date.now() % stepMs);
  if (remaining < MIN_REMAINING_MS) {
    await new Promise((resolve) => setTimeout(resolve, remaining + 100));
  }
  return generate({ secret });
}
