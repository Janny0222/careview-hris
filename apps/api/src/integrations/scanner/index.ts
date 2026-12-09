import { env } from '../../config/env.ts';
import { createClamdScanner } from './clamd-scanner.ts';
import type { FileScanner } from './scanner.ts';

export { clamdPing, createClamdScanner } from './clamd-scanner.ts';
export { createFakeScanner, FAKE_MALWARE_MARKER } from './fake-scanner.ts';
export type { FileScanner, ScanVerdict } from './scanner.ts';

/** Without CLAMAV_HOST every scan fails, so files stay quarantined rather than passing unscanned. */
export function createDefaultScanner(): FileScanner {
  if (env.CLAMAV_HOST) return createClamdScanner({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT });
  return {
    scan() {
      return Promise.reject(new Error('scanner not configured (CLAMAV_HOST is not set)'));
    },
  };
}
