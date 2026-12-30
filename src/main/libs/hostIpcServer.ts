/**
 * Unified Electron Main local IPC HTTP server over OS-native IPC sockets:
 * - Windows: Named Pipe (`\\.\pipe\lobsterai-host-<pid>-<rand>`)
 * - macOS / Linux: short-path Unix Domain Socket (`<tmpdir>/lai-<uid>/lai-<pid>-<rand>.sock`)
 *
 * Replaces legacy OpenClaw-era TCP loopback servers (TokenProxy, CopilotProxy,
 * McpBridge, DSH bridgeServer) so internal main<->DSH/child communication uses
 * zero TCP ports, is immune to WHATWG Fetch `bad port` blocking, Windows
 * loopback firewall rules, Hyper-V excluded port EACCES, and port collisions,
 * and never persists ports or secrets to disk.
 *
 * Pure Node.js (zero Electron imports) so tests run directly in Vitest.
 */

import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import {
  LOBSTER_HOST_IPC_HOSTNAME,
  LOBSTER_HOST_IPC_ORIGIN,
} from '../../shared/dshEngine/hostConstants';

const MAX_POSIX_SOCKET_PATH_BYTES = 96; // macOS sockaddr_un.sun_path limit is 104 bytes
const ALLOWED_IPC_HOSTNAMES = new Set([
  LOBSTER_HOST_IPC_HOSTNAME,
  '127.0.0.1',
  'localhost',
  '::1',
]);
const AUTH_HEADER_NAMES = [
  'x-lobsterai-ipc-secret',
  'x-mcp-bridge-secret',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
] as const;

export type HostIpcRouteHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
) => void | Promise<void>;

export interface HostIpcEndpoint {
  readonly socketPath: string;
  readonly secret: string;
  readonly origin: typeof LOBSTER_HOST_IPC_ORIGIN;
}

export interface BuildHostIpcSocketPathOptions {
  platform?: NodeJS.Platform;
  pid?: number;
  randomHex?: string;
  runtimeDir?: string;
  uid?: number;
}

function resolvePosixRuntimeDir(options?: BuildHostIpcSocketPathOptions): string {
  if (options?.runtimeDir) return options.runtimeDir;
  const uid = options?.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
  return path.posix.join(os.tmpdir(), `lai-${uid}`);
}

/**
 * Build a platform-native IPC socket address.
 * POSIX paths are kept well under macOS's 104-byte `sun_path` ceiling.
 */
export function buildHostIpcSocketPath(options?: BuildHostIpcSocketPathOptions): string {
  const platform = options?.platform ?? process.platform;
  const pid = options?.pid ?? process.pid;
  const randomHex = options?.randomHex ?? crypto.randomBytes(6).toString('hex');
  if (platform === 'win32') {
    return `\\\\.\\pipe\\lobsterai-host-${pid}-${randomHex}`;
  }
  const dir = resolvePosixRuntimeDir(options);
  const full = path.posix.join(dir, `lai-${pid}-${randomHex}.sock`);
  if (Buffer.byteLength(full, 'utf8') <= MAX_POSIX_SOCKET_PATH_BYTES) {
    return full;
  }
  // Fallback to a shorter filename under /tmp when TMPDIR itself is unusually deep.
  const uid = options?.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
  const compact = path.posix.join('/tmp', `lai-${uid}`, `${pid}-${randomHex}.sock`);
  if (Buffer.byteLength(compact, 'utf8') > MAX_POSIX_SOCKET_PATH_BYTES) {
    throw new Error(`Host IPC socket path exceeds POSIX sun_path budget: ${compact}`);
  }
  return compact;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

/**
 * Remove stale `.sock` files left behind by crashed LobsterAI processes in the
 * POSIX runtime socket directory. Live PIDs are left untouched.
 */
export function sweepStalePosixSockets(runtimeDir: string): number {
  let removed = 0;
  let entries: string[];
  try {
    entries = fs.readdirSync(runtimeDir);
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const match = /^(?:lai-)?(\d+)-[a-f0-9]+\.sock$/i.exec(entry);
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid === process.pid || isProcessAlive(pid)) continue;
    try {
      fs.rmSync(path.join(runtimeDir, entry), { force: true });
      removed += 1;
    } catch {
      // Best-effort stale socket cleanup.
    }
  }
  return removed;
}

function isAllowedHostHeader(host: string | undefined): boolean {
  if (!host) return true;
  const hostname = host.startsWith('[')
    ? host.slice(1, host.indexOf(']'))
    : host.split(':')[0];
  return ALLOWED_IPC_HOSTNAMES.has(hostname.toLowerCase());
}

function extractPresentedSecrets(headers: http.IncomingHttpHeaders): string[] {
  const tokens: string[] = [];
  const auth = headers.authorization;
  if (typeof auth === 'string') {
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(auth);
    if (bearer) tokens.push(bearer[1]);
  }
  for (const name of AUTH_HEADER_NAMES) {
    const value = headers[name];
    if (typeof value === 'string' && value.trim()) {
      tokens.push(value.trim());
    }
  }
  return tokens;
}

function isSecretAuthorized(headers: http.IncomingHttpHeaders, expectedSecret: string): boolean {
  const expected = Buffer.from(expectedSecret, 'utf8');
  return extractPresentedSecrets(headers).some((candidate) => {
    const actual = Buffer.from(candidate, 'utf8');
    return actual.byteLength === expected.byteLength && crypto.timingSafeEqual(actual, expected);
  });
}

function writeJsonError(
  res: http.ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  const payload = JSON.stringify({ error: { code, message } });
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function normalizeRoutePrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (!trimmed.startsWith('/')) {
    throw new Error(`Host IPC route prefix must start with "/": ${prefix}`);
  }
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;
}

export interface LobsterHostIpcServerOptions {
  /** Override secret (tests only); defaults to ephemeral 256-bit random hex. */
  secret?: string;
  /** Override runtime directory for POSIX sockets (tests only). */
  runtimeDir?: string;
  /** Override exact socket path (tests only). */
  socketPath?: string;
}

export class LobsterHostIpcServer {
  private server: http.Server | null = null;
  private socketPath: string | null = null;
  private secret: string | null = null;
  private readonly routes = new Map<string, HostIpcRouteHandler>();
  private startPromise: Promise<HostIpcEndpoint> | null = null;

  constructor(private readonly options: LobsterHostIpcServerOptions = {}) {}

  registerRoute(prefix: string, handler: HostIpcRouteHandler): void {
    this.routes.set(normalizeRoutePrefix(prefix), handler);
  }

  unregisterRoute(prefix: string): void {
    this.routes.delete(normalizeRoutePrefix(prefix));
  }

  getEndpoint(): HostIpcEndpoint | null {
    if (!this.server || !this.socketPath || !this.secret) return null;
    return {
      socketPath: this.socketPath,
      secret: this.secret,
      origin: LOBSTER_HOST_IPC_ORIGIN,
    };
  }

  async start(): Promise<HostIpcEndpoint> {
    const existing = this.getEndpoint();
    if (existing) return existing;
    if (this.startPromise) return this.startPromise;

    this.startPromise = (async () => {
      const secret = this.options.secret ?? crypto.randomBytes(32).toString('hex');
      const socketPath = this.options.socketPath ?? buildHostIpcSocketPath({
        runtimeDir: this.options.runtimeDir,
      });

      if (process.platform !== 'win32') {
        const dir = path.dirname(socketPath);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try {
          fs.chmodSync(dir, 0o700);
        } catch {
          // Best-effort directory permission tightening.
        }
        sweepStalePosixSockets(dir);
        fs.rmSync(socketPath, { force: true });
      }

      const server = http.createServer((req, res) => {
        void this.dispatch(req, res).catch((error) => {
          console.error('[HostIpcServer] unhandled route error:', error);
          if (!res.headersSent) {
            writeJsonError(
              res,
              500,
              'internal_error',
              error instanceof Error ? error.message : 'Internal host IPC error',
            );
          } else if (!res.destroyed && !res.writableEnded) {
            res.destroy();
          }
        });
      });
      // Disable Node's default 5-minute requestTimeout so long-running LLM SSE
      // streams and AskUser prompts are governed by caller AbortSignals instead.
      server.requestTimeout = 0;

      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(socketPath);
      });

      if (process.platform !== 'win32') {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch {
          // Best-effort socket permission tightening.
        }
      }

      server.on('error', (error) => {
        console.error('[HostIpcServer] server error:', error);
      });

      this.server = server;
      this.socketPath = socketPath;
      this.secret = secret;
      console.log(`[HostIpcServer] listening on ${process.platform === 'win32' ? 'named-pipe' : 'unix-socket'} (${socketPath})`);
      return { socketPath, secret, origin: LOBSTER_HOST_IPC_ORIGIN };
    })().finally(() => {
      this.startPromise = null;
    });

    return this.startPromise;
  }

  async stop(): Promise<void> {
    const server = this.server;
    const socketPath = this.socketPath;
    this.server = null;
    this.socketPath = null;
    this.secret = null;
    if (!server) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(drainTimer);
        clearTimeout(deadlineTimer);
        resolve();
      };
      const drainTimer = setTimeout(() => {
        server.closeAllConnections?.();
      }, 500);
      const deadlineTimer = setTimeout(done, 2_000);
      server.close(() => done());
      server.closeAllConnections?.();
    });

    if (process.platform !== 'win32' && socketPath) {
      try {
        fs.rmSync(socketPath, { force: true });
      } catch {
        // Best-effort socket unlink.
      }
    }
    console.log('[HostIpcServer] stopped');
  }

  private async dispatch(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!isAllowedHostHeader(req.headers.host)) {
      writeJsonError(res, 403, 'invalid_host', 'Requests must target the local host IPC endpoint.');
      return;
    }
    if (!this.secret || !isSecretAuthorized(req.headers, this.secret)) {
      writeJsonError(res, 401, 'unauthorized', 'Unauthorized: invalid or missing host IPC secret.');
      return;
    }

    const rawUrl = req.url ?? '/';
    const pathname = rawUrl.split('?')[0] || '/';
    let matchedPrefix: string | null = null;
    let matchedHandler: HostIpcRouteHandler | null = null;
    for (const [prefix, handler] of this.routes) {
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        if (!matchedPrefix || prefix.length > matchedPrefix.length) {
          matchedPrefix = prefix;
          matchedHandler = handler;
        }
      }
    }

    if (!matchedHandler) {
      writeJsonError(res, 404, 'not_found', `No host IPC route registered for ${pathname}`);
      return;
    }

    await matchedHandler(req, res);
  }
}

/**
 * Pure Node.js HTTP-over-IPC client returning a standard Web `Response`
 * backed by a `ReadableStream`. Works identically on Windows Named Pipes and
 * POSIX Unix Domain Sockets without external dependencies, bypassing global
 * `HTTP_PROXY` / `undici` dispatchers and WHATWG `badPorts`.
 */
export function fetchOverHostIpc(
  socketPath: string,
  urlOrPath: string,
  init: RequestInit = {},
): Promise<Response> {
  const parsed = urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')
    ? new URL(urlOrPath)
    : new URL(urlOrPath.startsWith('/') ? urlOrPath : `/${urlOrPath}`, LOBSTER_HOST_IPC_ORIGIN);
  const requestPath = `${parsed.pathname}${parsed.search}`;
  const method = (init.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = { host: LOBSTER_HOST_IPC_HOSTNAME };
  if (init.headers) {
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
  }

  return new Promise<Response>((resolve, reject) => {
    const signal = init.signal ?? undefined;
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }

    const req = http.request({
      socketPath,
      method,
      path: requestPath,
      headers,
      signal,
    }, (res) => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) responseHeaders.append(key, item);
        } else {
          responseHeaders.set(key, value);
        }
      }

      const status = res.statusCode ?? 200;
      const isNullBodyStatus = status === 101 || status === 204 || status === 205 || status === 304;
      let closed = false;
      const body = isNullBodyStatus
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              const finish = () => {
                if (closed) return;
                closed = true;
                controller.close();
              };
              const fail = (error: unknown) => {
                if (closed) return;
                closed = true;
                controller.error(error);
              };
              res.on('data', (chunk: Buffer | string) => {
                if (closed) return;
                const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
              });
              res.on('end', finish);
              res.on('error', fail);
              res.on('close', () => {
                if (!res.complete && !closed) {
                  fail(new Error('Host IPC response stream closed prematurely'));
                }
              });
            },
            cancel() {
              // Node can still deliver queued data or end after the reader cancels.
              if (closed) return;
              closed = true;
              res.destroy();
            },
          });

      resolve(new Response(body, {
        status,
        statusText: res.statusMessage ?? '',
        headers: responseHeaders,
      }));
    });

    req.on('error', reject);

    const writeBody = async () => {
      const rawBody = init.body;
      if (rawBody === undefined || rawBody === null) {
        req.end();
        return;
      }
      if (typeof rawBody === 'string') {
        req.end(rawBody, 'utf8');
        return;
      }
      if (rawBody instanceof Uint8Array) {
        req.end(Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength));
        return;
      }
      if (rawBody instanceof ArrayBuffer) {
        req.end(Buffer.from(rawBody));
        return;
      }
      if (ArrayBuffer.isView(rawBody)) {
        req.end(Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength));
        return;
      }
      const normalized = new Response(rawBody);
      const buf = Buffer.from(await normalized.arrayBuffer());
      req.end(buf);
    };

    void writeBody().catch((error) => {
      req.destroy(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

let activeHostIpcServer: LobsterHostIpcServer | null = null;

export function getHostIpcServer(): LobsterHostIpcServer {
  if (!activeHostIpcServer) {
    activeHostIpcServer = new LobsterHostIpcServer();
  }
  return activeHostIpcServer;
}

export function getActiveHostIpcEndpoint(): HostIpcEndpoint | null {
  return activeHostIpcServer?.getEndpoint() ?? null;
}

export async function stopActiveHostIpcServer(): Promise<void> {
  if (!activeHostIpcServer) return;
  const current = activeHostIpcServer;
  activeHostIpcServer = null;
  await current.stop();
}
