/**
 * Pure Node.js HTTP/1.1 + SSE client over OS-native IPC sockets:
 * - Windows: Named Pipe (`\\.\pipe\...`)
 * - macOS / Linux: Unix Domain Socket (`*.sock`)
 *
 * Uses only `node:http` (zero external dependencies) so both
 * `@lobsterai/dsh-bundle` and `@lobsterai/dsh-channels` can talk to Electron
 * Main's `LobsterHostIpcServer` under strict pnpm isolation, immune to:
 * - WHATWG Fetch / undici `badPorts` blocking
 * - Global `HTTP_PROXY` / `HTTPS_PROXY` / `@deepseek-ai/dsh-http-proxy` dispatchers
 * - Default 5-minute undici headers/body timeouts during long reasoning streams
 */

import http from 'node:http';

export const LOBSTER_HOST_IPC_HOSTNAME = 'lobsterai.ipc';
export const LOBSTER_HOST_IPC_ORIGIN = `http://${LOBSTER_HOST_IPC_HOSTNAME}`;
export const LOBSTER_HOST_IPC_LLM_BASE_URL = `${LOBSTER_HOST_IPC_ORIGIN}/llm`;

export function isHostIpcUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' && parsed.hostname.toLowerCase() === LOBSTER_HOST_IPC_HOSTNAME;
  } catch {
    return false;
  }
}

async function normalizeFetchBody(rawBody) {
  if (rawBody === undefined || rawBody === null) return null;
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8');
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (rawBody instanceof Uint8Array) {
    return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  }
  if (rawBody instanceof ArrayBuffer) return Buffer.from(rawBody);
  if (ArrayBuffer.isView(rawBody)) {
    return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  }
  return Buffer.from(await new Response(rawBody).arrayBuffer());
}

/**
 * Create a stable WHATWG `fetch`-compatible function bound to one IPC socket.
 * Keep a single instance per Cordis root so `pi-ai` SDK client caches keyed by
 * `fetch` reference stay warm across turns.
 *
 * @param {string} socketPath
 * @returns {{ fetch: typeof fetch, close: () => void }}
 */
export function createHostIpcFetch(socketPath) {
  const agent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 30_000,
    maxSockets: 32,
  });

  /**
   * @param {string | URL | Request} input
   * @param {RequestInit | undefined} init
   * @returns {Promise<Response>}
   */
  const ipcFetch = async (input, init = {}) => {
    let urlString;
    let method;
    let signal = init?.signal;
    const mergedHeaders = new Headers();
    let rawBody = init?.body;

    if (typeof Request !== 'undefined' && input instanceof Request) {
      urlString = input.url;
      method = (init?.method ?? input.method ?? 'GET').toUpperCase();
      signal = init?.signal ?? input.signal;
      input.headers.forEach((value, key) => mergedHeaders.append(key, value));
      if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => mergedHeaders.set(key, value));
      }
      if (rawBody === undefined && input.body !== null) {
        rawBody = await input.arrayBuffer();
      }
    } else {
      urlString = input instanceof URL ? input.href : String(input);
      method = (init?.method ?? 'GET').toUpperCase();
      if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => mergedHeaders.set(key, value));
      }
    }

    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
    }

    const parsed = urlString.startsWith('http://') || urlString.startsWith('https://')
      ? new URL(urlString)
      : new URL(urlString.startsWith('/') ? urlString : `/${urlString}`, LOBSTER_HOST_IPC_ORIGIN);

    const requestHeaders = { host: LOBSTER_HOST_IPC_HOSTNAME };
    mergedHeaders.forEach((value, key) => {
      requestHeaders[key] = value;
    });

    const bodyBuffer = await normalizeFetchBody(rawBody);
    if (bodyBuffer && !('content-length' in requestHeaders)) {
      requestHeaders['content-length'] = String(bodyBuffer.byteLength);
    }

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }

      const req = http.request({
        socketPath,
        agent,
        method,
        path: `${parsed.pathname}${parsed.search}`,
        headers: requestHeaders,
        signal,
      }, (res) => {
        // A local net.fetch failure has no upstream HTTP status. Restore fetch's
        // rejection semantics before the SDK can turn the proxy's 502 into SERVER.
        if (parsed.pathname.startsWith('/llm/') && res.statusCode === 502
          && res.headers['x-lobsterai-proxy-error'] === 'upstream_network_error') {
          res.resume();
          reject(new TypeError('LobsterAI proxy network request failed'));
          return;
        }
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
        const isNullBody = status === 101 || status === 204 || status === 205 || status === 304;
        let closed = false;
        const body = isNullBody
          ? null
          : new ReadableStream({
              start(controller) {
                const finish = () => {
                  if (closed) return;
                  closed = true;
                  controller.close();
                };
                const fail = (error) => {
                  if (closed) return;
                  closed = true;
                  controller.error(error);
                };
                res.on('data', (chunk) => {
                  if (closed) return;
                  const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                  controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
                  if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                    res.pause();
                  }
                });
                res.on('end', finish);
                res.on('error', fail);
                res.on('close', () => {
                  if (!res.complete && !closed) {
                    fail(new Error('LobsterAI host IPC response closed prematurely'));
                  }
                });
              },
              pull() {
                if (!closed) res.resume();
              },
              cancel() {
                // The SDK can cancel at [DONE] while Node still has data or end queued.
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
      if (bodyBuffer && bodyBuffer.byteLength > 0) {
        req.end(bodyBuffer);
      } else {
        req.end();
      }
    });
  };

  return {
    fetch: ipcFetch,
    close: () => {
      agent.destroy();
    },
  };
}
