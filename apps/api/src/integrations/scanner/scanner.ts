import type { Readable } from 'node:stream';

export type ScanVerdict = { status: 'CLEAN' } | { status: 'INFECTED'; signature: string };

/** Malware scanner. `scan` throws on any transport or protocol problem: never "clean by default". */
export interface FileScanner {
  scan(stream: Readable): Promise<ScanVerdict>;
}
