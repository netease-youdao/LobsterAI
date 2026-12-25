import crypto from 'crypto';
import net, { type Server } from 'net';

const MIN_PREFERRED_PORT = 1024;
const SAFE_EPHEMERAL_MIN_PORT = 10_081;
const MAX_PORT = 65_535;
const MAX_SAFE_PORT_ATTEMPTS = 32;
const FALLBACK_ERROR_CODES = new Set(['EADDRINUSE', 'EACCES', 'EADDRNOTAVAIL']);

/**
 * WHATWG Fetch Standard (§2.9 Port blocking) & Chromium `kRestrictedPorts`
 * entries >= 1024. Node.js native `fetch` / `WebSocket` (undici) and Chromium
 * reject HTTP(S)/WS requests targeting these ports even on 127.0.0.1.
 */
export const RESTRICTED_HTTP_PORTS: ReadonlySet<number> = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190,
  5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697,
  10080,
]);

export function isRestrictedHttpPort(port: number): boolean {
  return RESTRICTED_HTTP_PORTS.has(port);
}

export function isUsableLoopbackPort(port: unknown): port is number {
  return (
    typeof port === 'number'
    && Number.isInteger(port)
    && port >= MIN_PREFERRED_PORT
    && port <= MAX_PORT
    && !RESTRICTED_HTTP_PORTS.has(port)
  );
}

function listenOnce(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      if (address && typeof address === 'object') {
        resolve(address.port);
      } else {
        reject(new Error(`Loopback server on ${host} has no bound port`));
      }
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

export interface LoopbackListenInternals {
  listen?: (server: Server, host: string, port: number) => Promise<number>;
  close?: (server: Server) => Promise<void>;
  pickSafePort?: () => number;
  maxSafeAttempts?: number;
}

/**
 * Bind a loopback server on a safe non-restricted HTTP port.
 *
 * If an optional `preferredPort` is provided and passes `isUsableLoopbackPort`,
 * it is tried first before falling back to an ephemeral port. When the OS
 * ephemeral allocator returns a WHATWG/Chromium restricted port (e.g. 5061 on
 * Windows systems with low dynamic port ranges), the binding is closed and
 * retried with random ports above 10080 (zero restricted ports).
 */
export async function listenOnLoopback(
  server: Server,
  host: string,
  preferredPort?: number | null,
  internals?: LoopbackListenInternals,
): Promise<{ port: number; reused: boolean }> {
  const bind = internals?.listen ?? listenOnce;
  const release = internals?.close ?? closeServer;
  const pickSafePort = internals?.pickSafePort
    ?? (() => crypto.randomInt(SAFE_EPHEMERAL_MIN_PORT, MAX_PORT + 1));
  const maxSafeAttempts = internals?.maxSafeAttempts ?? MAX_SAFE_PORT_ATTEMPTS;

  if (isUsableLoopbackPort(preferredPort)) {
    try {
      return { port: await bind(server, host, preferredPort), reused: true };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !FALLBACK_ERROR_CODES.has(code)) throw error;
      console.warn(`[Loopback] preferred port ${preferredPort} on ${host} is unavailable (${code}); using an ephemeral port`);
    }
  }

  const ephemeralPort = await bind(server, host, 0);
  if (isUsableLoopbackPort(ephemeralPort)) {
    return { port: ephemeralPort, reused: false };
  }

  console.warn(`[Loopback] OS assigned restricted HTTP port ${ephemeralPort} on ${host}; rebinding in safe range ${SAFE_EPHEMERAL_MIN_PORT}-${MAX_PORT}`);
  await release(server);

  const tried = new Set<number>([ephemeralPort]);
  let lastError: unknown;
  for (let attempt = 0; attempt < maxSafeAttempts; attempt += 1) {
    let candidate = pickSafePort();
    if (!isUsableLoopbackPort(candidate) || tried.has(candidate)) {
      candidate = crypto.randomInt(SAFE_EPHEMERAL_MIN_PORT, MAX_PORT + 1);
    }
    tried.add(candidate);
    try {
      const boundPort = await bind(server, host, candidate);
      if (isUsableLoopbackPort(boundPort)) {
        return { port: boundPort, reused: false };
      }
      await release(server);
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !FALLBACK_ERROR_CODES.has(code)) throw error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to bind a non-restricted loopback port on ${host} after ${maxSafeAttempts} attempts`);
}

/**
 * Probe an available non-restricted loopback port in the safe range above 10080.
 * Intended only for child processes (such as `dsh web`) that accept `--port <n>`
 * when an earlier `--port 0` launch landed on a restricted HTTP port.
 */
export async function probeSafeLoopbackPort(host = '127.0.0.1'): Promise<number> {
  const probe = net.createServer();
  try {
    const candidate = crypto.randomInt(SAFE_EPHEMERAL_MIN_PORT, MAX_PORT + 1);
    const { port } = await listenOnLoopback(probe, host, candidate);
    return port;
  } finally {
    await closeServer(probe);
  }
}
