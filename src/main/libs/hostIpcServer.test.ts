import { net } from 'electron';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args) },
}));

import {
  DshHostIpcRoutePrefix,
  LOBSTER_HOST_IPC_LLM_BASE_URL,
  LOBSTER_HOST_IPC_ORIGIN,
} from '../../shared/dshEngine/hostConstants';
import {
  buildHostIpcSocketPath,
  fetchOverHostIpc,
  LobsterHostIpcServer,
  sweepStalePosixSockets,
} from './hostIpcServer';
import {
  configureModelGateway,
  dispatchModelGatewayRequest,
  handleModelGatewayHttpRequest,
  stopOpenClawTokenProxy,
} from './openclawTokenProxy';

const cleanupDirs: string[] = [];
const serversToStop: LobsterHostIpcServer[] = [];

afterEach(async () => {
  await Promise.all(serversToStop.splice(0).map(srv => srv.stop()));
  for (const dir of cleanupDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempRuntimeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lai-t-'));
  cleanupDirs.push(dir);
  return dir;
}

describe('buildHostIpcSocketPath', () => {
  test('produces a Windows named pipe on win32 and a short POSIX socket path elsewhere', () => {
    expect(buildHostIpcSocketPath({ platform: 'win32', pid: 4321, randomHex: 'abcdef012345' }))
      .toBe('\\\\.\\pipe\\lobsterai-host-4321-abcdef012345');

    const posix = buildHostIpcSocketPath({
      platform: 'darwin',
      pid: 4321,
      randomHex: 'abcdef012345',
      runtimeDir: '/tmp/lai-501',
    });
    expect(posix).toBe('/tmp/lai-501/lai-4321-abcdef012345.sock');
    expect(Buffer.byteLength(posix, 'utf8')).toBeLessThanOrEqual(96);
  });

  test('falls back to compact /tmp path when runtimeDir is too deep for POSIX sun_path', () => {
    const deepDir = `/tmp/${'a'.repeat(95)}`;
    const posix = buildHostIpcSocketPath({
      platform: 'darwin',
      pid: 1234,
      randomHex: '0123456789ab',
      runtimeDir: deepDir,
      uid: 501,
    });
    expect(Buffer.byteLength(posix, 'utf8')).toBeLessThanOrEqual(96);
    expect(posix).toContain('/tmp/lai-501/');
  });
});

describe('LobsterHostIpcServer', () => {
  test('serves authenticated JSON and SSE streams over OS IPC and rejects unauthorized or bad-host requests', async () => {
    const runtimeDir = createTempRuntimeDir();
    const server = new LobsterHostIpcServer({ runtimeDir });
    serversToStop.push(server);

    server.registerRoute(DshHostIpcRoutePrefix.DshBridge, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { ping?: string };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, echo: body.ping, path: req.url }));
      });
    });

    server.registerRoute(DshHostIpcRoutePrefix.Llm, (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"delta":"hello"}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const endpoint = await server.start();
    expect(endpoint.origin).toBe(LOBSTER_HOST_IPC_ORIGIN);
    expect(endpoint.secret.length).toBeGreaterThanOrEqual(64);
    if (process.platform !== 'win32') {
      expect(fs.existsSync(endpoint.socketPath)).toBe(true);
      expect(fs.statSync(endpoint.socketPath).mode & 0o777).toBe(0o600);
    }

    // 1) Authenticated JSON call
    const bridgeRes = await fetchOverHostIpc(endpoint.socketPath, '/dsh-bridge/tool-execute', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${endpoint.secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'pong' }),
    });
    expect(bridgeRes.status).toBe(200);
    expect(await bridgeRes.json()).toEqual({
      ok: true,
      echo: 'pong',
      path: '/dsh-bridge/tool-execute',
    });

    // 2) Authenticated SSE stream over IPC via x-api-key
    const sseRes = await fetchOverHostIpc(endpoint.socketPath, `${LOBSTER_HOST_IPC_ORIGIN}/llm/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'x-api-key': endpoint.secret,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ stream: true }),
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toBe('text/event-stream');
    expect(await sseRes.text()).toBe('data: {"delta":"hello"}\n\ndata: [DONE]\n\n');

    // 3) Unauthorized request -> 401
    const unauth = await fetchOverHostIpc(endpoint.socketPath, '/dsh-bridge/tool-execute', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-secret' },
      body: '{}',
    });
    expect(unauth.status).toBe(401);

    // 4) Disallowed Host header -> 403
    const badHost = await fetchOverHostIpc(endpoint.socketPath, '/dsh-bridge/tool-execute', {
      method: 'POST',
      headers: {
        host: 'evil.example.com',
        authorization: `Bearer ${endpoint.secret}`,
      },
      body: '{}',
    });
    expect(badHost.status).toBe(403);

    // 5) Unregistered prefix -> 404
    const notFound = await fetchOverHostIpc(endpoint.socketPath, '/unknown/route', {
      method: 'GET',
      headers: { authorization: `Bearer ${endpoint.secret}` },
    });
    expect(notFound.status).toBe(404);

    // 6) Stop unlinks POSIX socket
    await server.stop();
    if (process.platform !== 'win32') {
      expect(fs.existsSync(endpoint.socketPath)).toBe(false);
    }
  });

  test('propagates AbortSignal cancellation and ignores bad HTTP_PROXY env vars', async () => {
    const runtimeDir = createTempRuntimeDir();
    const server = new LobsterHostIpcServer({ runtimeDir });
    serversToStop.push(server);

    let serverClosedBeforeFinish = false;
    server.registerRoute(DshHostIpcRoutePrefix.Llm, (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"chunk":1}\n\n');
      res.once('close', () => {
        if (!res.writableFinished) serverClosedBeforeFinish = true;
      });
    });

    const endpoint = await server.start();
    const prevProxy = process.env.HTTP_PROXY;
    process.env.HTTP_PROXY = 'http://127.0.0.1:9';
    try {
      const ac = new AbortController();
      const res = await fetchOverHostIpc(endpoint.socketPath, '/llm/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${endpoint.secret}` },
        body: '{}',
        signal: ac.signal,
      });
      const reader = res.body!.getReader();
      const first = await reader.read();
      expect(Buffer.from(first.value!).toString('utf8')).toContain('"chunk":1');
      await reader.cancel();
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(serverClosedBeforeFinish).toBe(true);
    } finally {
      if (prevProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = prevProxy;
    }
  });

  test('sweeps stale POSIX socket files from dead PIDs while preserving current PID sockets', () => {
    if (process.platform === 'win32') return;
    const runtimeDir = createTempRuntimeDir();
    const deadSock = path.join(runtimeDir, 'lai-999999-deadbeef0123.sock');
    const liveSock = path.join(runtimeDir, `lai-${process.pid}-aabbccddeeff.sock`);
    fs.writeFileSync(deadSock, '');
    fs.writeFileSync(liveSock, '');

    const removed = sweepStalePosixSockets(runtimeDir);
    expect(removed).toBe(1);
    expect(fs.existsSync(deadSock)).toBe(false);
    expect(fs.existsSync(liveSock)).toBe(true);
  });
});

describe('ModelGateway over Host IPC and in-process dispatch', () => {
  afterEach(() => {
    stopOpenClawTokenProxy();
  });

  test.each(['lobsterai-server', 'github-copilot'])('distinguishes a local reset from a real 502 for %s', async provider => {
    const ipcServer = new LobsterHostIpcServer({ runtimeDir: createTempRuntimeDir() });
    serversToStop.push(ipcServer);
    ipcServer.registerRoute(DshHostIpcRoutePrefix.Llm, handleModelGatewayHttpRequest);
    const endpoint = await ipcServer.start();
    configureModelGateway({
      getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
      refreshToken: vi.fn(),
      getServerBaseUrl: () => 'https://server.example',
      getClientVersion: () => 'test',
      getInboundAuthToken: () => endpoint.secret,
      resolveOAuthProviderUpstream: () => ({ baseUrl: 'https://oauth.example', headers: {} }),
    });
    const { createHostIpcFetch } = await import('../../../dsh-bundles/lobsterai-host/plugins/host-ipc-client.mjs');
    const client = createHostIpcFetch(endpoint.socketPath);
    const upstream = vi.spyOn(net, 'fetch')
      .mockRejectedValueOnce(new Error('net::ERR_CONNECTION_RESET private-detail'))
      .mockResolvedValueOnce(new Response('Bad Gateway', {
        status: 502,
        headers: { 'X-LobsterAI-Proxy-Error': 'upstream_network_error' },
      }));
    const send = () => client.fetch(LOBSTER_HOST_IPC_LLM_BASE_URL + '/v1/' + provider + '/chat/completions', {
      method: 'POST', headers: { authorization: 'Bearer ' + endpoint.secret }, body: '{}',
    });
    try {
      await expect(send()).rejects.toThrow(/^LobsterAI proxy network request failed$/);
      expect(upstream).toHaveBeenCalledOnce();
      const response = await send();
      expect(response.status).toBe(502);
      expect(response.headers.has('x-lobsterai-proxy-error')).toBe(false);
      expect(await response.text()).toBe('Bad Gateway');
    } finally {
      upstream.mockRestore();
      client.close();
    }
  });

  test('streams SSE and refreshes OAuth token on 401 via DSH host-ipc-client.mjs', async () => {
    let upstreamAttempts = 0;
    const seenAuthHeaders: string[] = [];
    const upstream = http.createServer((req, res) => {
      upstreamAttempts += 1;
      seenAuthHeaders.push(String(req.headers.authorization ?? ''));
      if (upstreamAttempts === 1) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'expired' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"ipc-ok"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const runtimeDir = createTempRuntimeDir();
    const ipcServer = new LobsterHostIpcServer({ runtimeDir });
    serversToStop.push(ipcServer);
    ipcServer.registerRoute(DshHostIpcRoutePrefix.Llm, (req, res) => handleModelGatewayHttpRequest(req, res));

    try {
      const endpoint = await ipcServer.start();
      let tokenVersion = 1;
      configureModelGateway({
        token: endpoint.secret,
        getUpstreamBaseUrl: () => `http://127.0.0.1:${upstreamPort}`,
        getAccessToken: () => 'unused-server-token',
        resolveOAuthProviderUpstream: async (segment) => {
          if (segment !== 'github-copilot') return null;
          return {
            baseUrl: `http://127.0.0.1:${upstreamPort}`,
            headers: {
              authorization: `Bearer copilot-token-v${tokenVersion}`,
              'copilot-integration-id': 'vscode-chat',
            },
            refreshOnAuthFailure: async () => {
              tokenVersion += 1;
              return {
                baseUrl: `http://127.0.0.1:${upstreamPort}`,
                headers: {
                  authorization: `Bearer copilot-token-v${tokenVersion}`,
                  'copilot-integration-id': 'vscode-chat',
                },
              };
            },
          };
        },
      });

      const clientModule = await import('../../../dsh-bundles/lobsterai-host/plugins/host-ipc-client.mjs') as {
        createHostIpcFetch: (socketPath: string) => { fetch: typeof fetch; close: () => void };
      };
      const client = clientModule.createHostIpcFetch(endpoint.socketPath);
      try {
        const res = await client.fetch(`${LOBSTER_HOST_IPC_LLM_BASE_URL}/v1/github-copilot/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${endpoint.secret}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ model: 'gpt-4o', stream: true }),
        });
        expect(res.status).toBe(200);
        expect(await res.text()).toContain('ipc-ok');
        expect(seenAuthHeaders).toEqual(['Bearer copilot-token-v1', 'Bearer copilot-token-v2']);
      } finally {
        client.close();
      }

      // Same gateway executes pure in-process without opening any local IPC socket.
      const inProcessRes = await dispatchModelGatewayRequest(
        `${LOBSTER_HOST_IPC_LLM_BASE_URL}/v1/github-copilot/chat/completions`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${endpoint.secret}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ model: 'gpt-4o', stream: true }),
        },
      );
      expect(inProcessRes.status).toBe(200);
      expect(await inProcessRes.text()).toContain('ipc-ok');
    } finally {
      await new Promise<void>(resolve => upstream.close(() => resolve()));
    }
  });
});
