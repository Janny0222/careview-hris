import { connect, type Socket } from 'node:net';
import type { Readable } from 'node:stream';
import type { FileScanner, ScanVerdict } from './scanner.ts';

export interface ClamdOptions {
  host: string;
  port: number;
  timeoutMs?: number;
}

const CHUNK_BYTES = 64 * 1024;

function openSocket(host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error(`clamd timed out after ${timeoutMs} ms`)));
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

/** Collects the reply up to the terminating NUL (z-commands) or the end of the connection. */
function readReply(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    const finish = () => resolve(Buffer.concat(parts).toString('utf8').replace(/\0+$/, '').trim());
    socket.on('data', (d: Buffer) => {
      parts.push(d);
      if (d.includes(0)) socket.end();
    });
    socket.once('end', finish);
    socket.once('close', finish);
    socket.once('error', reject);
  });
}

function write(socket: Socket, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(data, (err) => (err ? reject(err) : resolve()));
  });
}

/** Parses a clamd INSTREAM reply; anything but OK or FOUND is an error (so the file stays quarantined). */
export function parseClamdReply(reply: string): ScanVerdict {
  if (reply === 'stream: OK') return { status: 'CLEAN' };
  const found = /^stream: (.+) FOUND$/.exec(reply);
  if (found?.[1]) return { status: 'INFECTED', signature: found[1] };
  throw new Error(`unexpected clamd reply: ${reply.slice(0, 200)}`);
}

/** clamd over TCP using `zINSTREAM`: 4-byte big-endian length-prefixed chunks, then a zero length. */
export function createClamdScanner({ host, port, timeoutMs = 30_000 }: ClamdOptions): FileScanner {
  return {
    async scan(stream: Readable): Promise<ScanVerdict> {
      const socket = await openSocket(host, port, timeoutMs).catch((err: unknown) => {
        stream.destroy();
        throw err;
      });
      try {
        const reply = readReply(socket);
        reply.catch(() => undefined); // surfaced below; avoids an unhandled rejection meanwhile
        await write(socket, Buffer.from('zINSTREAM\0'));
        for await (const chunk of stream as AsyncIterable<Buffer | string>) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          for (let i = 0; i < buf.length; i += CHUNK_BYTES) {
            const part = buf.subarray(i, i + CHUNK_BYTES);
            const header = Buffer.alloc(4);
            header.writeUInt32BE(part.length);
            await write(socket, Buffer.concat([header, part]));
          }
        }
        await write(socket, Buffer.alloc(4)); // zero-length terminator
        return parseClamdReply(await reply);
      } finally {
        socket.destroy();
      }
    },
  };
}

/** True when clamd answers `PONG` to `zPING` within the timeout. Never throws. */
export async function clamdPing(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  let socket: Socket | undefined;
  try {
    socket = await openSocket(host, port, timeoutMs);
    const reply = readReply(socket);
    reply.catch(() => undefined);
    await write(socket, Buffer.from('zPING\0'));
    return (await reply) === 'PONG';
  } catch {
    return false;
  } finally {
    socket?.destroy();
  }
}
