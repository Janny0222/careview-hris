import type { Readable } from 'node:stream';
import type { FileScanner, ScanVerdict } from './scanner.ts';

export const FAKE_MALWARE_MARKER = 'FAKE-MALWARE';

/** Test scanner: infected when the content holds `FAKE-MALWARE`; no network involved. */
export function createFakeScanner(): FileScanner {
  return {
    async scan(stream: Readable): Promise<ScanVerdict> {
      const chunks: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer | string>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks).includes(FAKE_MALWARE_MARKER)
        ? { status: 'INFECTED', signature: 'Fake.Malware.Test' }
        : { status: 'CLEAN' };
    },
  };
}
