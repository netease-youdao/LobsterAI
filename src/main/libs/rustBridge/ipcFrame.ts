import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  RUST_IPC_MAX_HEADER_BYTES,
  RUST_IPC_MAX_PAYLOAD_BYTES,
  type RustIpcMessageKind,
  type RustSidecarRole,
} from './constants';

const MAX_POSIX_SOCKET_PATH_BYTES = 96; // macOS sockaddr_un.sun_path limit is 104 bytes

export interface RustIpcEnvelope {
  protocolVersion: number;
  kind: RustIpcMessageKind;
  epoch: number;
  requestId?: string;
  op?: string;
  timeoutMs?: number;
  errorCode?: string;
  errorMessage?: string;
  transient?: boolean;
  capabilities?: string[];
  body?: unknown;
}

export interface DecodedRustIpcFrame {
  envelope: RustIpcEnvelope;
  payload: Buffer;
}

export function encodeIpcFrame(
  envelope: RustIpcEnvelope,
  payload: Buffer = Buffer.alloc(0),
): Buffer {
  const headerBuf = Buffer.from(JSON.stringify(envelope), 'utf8');
  if (headerBuf.length === 0 || headerBuf.length > RUST_IPC_MAX_HEADER_BYTES) {
    throw new Error(`RUST_IPC_HEADER_TOO_LARGE:${headerBuf.length}`);
  }
  if (payload.length > RUST_IPC_MAX_PAYLOAD_BYTES) {
    throw new Error(`RUST_IPC_PAYLOAD_TOO_LARGE:${payload.length}`);
  }
  const prefix = Buffer.allocUnsafe(8);
  prefix.writeUInt32BE(headerBuf.length, 0);
  prefix.writeUInt32BE(payload.length, 4);
  return payload.length > 0
    ? Buffer.concat([prefix, headerBuf, payload])
    : Buffer.concat([prefix, headerBuf]);
}

/**
 * Chunk-queued O(N) binary frame decoder.
 * Avoids quadratic `Buffer.concat` reallocations when multi-MiB frames arrive
 * across many small socket chunks, copying each byte at most once.
 */
export class IpcFrameDecoder {
  private readonly chunks: Buffer[] = [];
  private headOffset = 0;
  private bufferedBytes = 0;

  push(chunk: Buffer): DecodedRustIpcFrame[] {
    if (chunk.length === 0) return [];
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
    const frames: DecodedRustIpcFrame[] = [];

    while (this.bufferedBytes >= 8) {
      const [headerLen, payloadLen] = this.peekPrefix();
      if (headerLen === 0 || headerLen > RUST_IPC_MAX_HEADER_BYTES) {
        throw new Error(`RUST_IPC_HEADER_TOO_LARGE:${headerLen}`);
      }
      if (payloadLen > RUST_IPC_MAX_PAYLOAD_BYTES) {
        throw new Error(`RUST_IPC_PAYLOAD_TOO_LARGE:${payloadLen}`);
      }
      const totalLen = 8 + headerLen + payloadLen;
      if (this.bufferedBytes < totalLen) break;

      this.consumeBytes(8);
      const headerBuf = this.readExact(headerLen);
      const payload = payloadLen > 0 ? this.readExact(payloadLen) : Buffer.alloc(0);
      const envelope = JSON.parse(headerBuf.toString('utf8')) as RustIpcEnvelope;
      frames.push({ envelope, payload });
    }

    return frames;
  }

  private peekPrefix(): [number, number] {
    const head = this.chunks[0];
    if (head.length - this.headOffset >= 8) {
      return [head.readUInt32BE(this.headOffset), head.readUInt32BE(this.headOffset + 4)];
    }
    const prefix = Buffer.allocUnsafe(8);
    let copied = 0;
    let idx = 0;
    let offset = this.headOffset;
    while (copied < 8) {
      const buf = this.chunks[idx];
      const avail = buf.length - offset;
      const take = Math.min(8 - copied, avail);
      buf.copy(prefix, copied, offset, offset + take);
      copied += take;
      idx += 1;
      offset = 0;
    }
    return [prefix.readUInt32BE(0), prefix.readUInt32BE(4)];
  }

  private consumeBytes(count: number): void {
    let remaining = count;
    while (remaining > 0) {
      const head = this.chunks[0];
      const avail = head.length - this.headOffset;
      if (remaining < avail) {
        this.headOffset += remaining;
        this.bufferedBytes -= remaining;
        return;
      }
      remaining -= avail;
      this.bufferedBytes -= avail;
      this.chunks.shift();
      this.headOffset = 0;
    }
  }

  private readExact(count: number): Buffer {
    const head = this.chunks[0];
    const avail = head.length - this.headOffset;
    if (avail >= count) {
      const out = Buffer.allocUnsafe(count);
      head.copy(out, 0, this.headOffset, this.headOffset + count);
      if (avail === count) {
        this.chunks.shift();
        this.headOffset = 0;
      } else {
        this.headOffset += count;
      }
      this.bufferedBytes -= count;
      return out;
    }

    const out = Buffer.allocUnsafe(count);
    let written = 0;
    while (written < count) {
      const current = this.chunks[0];
      const currentAvail = current.length - this.headOffset;
      const take = Math.min(count - written, currentAvail);
      current.copy(out, written, this.headOffset, this.headOffset + take);
      written += take;
      this.bufferedBytes -= take;
      if (take === currentAvail) {
        this.chunks.shift();
        this.headOffset = 0;
      } else {
        this.headOffset += take;
      }
    }
    return out;
  }

  reset(): void {
    this.chunks.length = 0;
    this.headOffset = 0;
    this.bufferedBytes = 0;
  }
}

export interface BuildRustSocketPathOptions {
  platform?: NodeJS.Platform;
  pid?: number;
  randomHex?: string;
  runtimeDir?: string;
  uid?: number;
}

export function buildRustSidecarSocketPath(
  role: RustSidecarRole,
  options: BuildRustSocketPathOptions = {},
): string {
  const platform = options.platform ?? process.platform;
  const pid = options.pid ?? process.pid;
  const randomHex = options.randomHex ?? crypto.randomBytes(6).toString('hex');
  const shortRole = role.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'sc';
  if (platform === 'win32') {
    return `\\\\.\\pipe\\lobsterai-rs-${shortRole}-${pid}-${randomHex}`;
  }
  const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
  const dir = options.runtimeDir ?? path.posix.join(os.tmpdir(), `lai-${uid}`);
  const full = path.posix.join(dir, `rs-${shortRole}-${pid}-${randomHex}.sock`);
  if (Buffer.byteLength(full, 'utf8') <= MAX_POSIX_SOCKET_PATH_BYTES) {
    return full;
  }
  const fallbackDir = `/tmp/lai-${uid}`;
  return path.posix.join(fallbackDir, `rs-${pid}-${randomHex}.sock`);
}

export function preparePosixSocketDir(socketPath: string): void {
  if (process.platform === 'win32') return;
  const dir = path.dirname(socketPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* Best-effort permission hardening. */ }
  try { fs.unlinkSync(socketPath); } catch { /* Stale path cleanup. */ }
}

export function cleanupPosixSocket(socketPath: string | null): void {
  if (!socketPath || process.platform === 'win32') return;
  try { fs.unlinkSync(socketPath); } catch { /* Already cleaned up. */ }
}
