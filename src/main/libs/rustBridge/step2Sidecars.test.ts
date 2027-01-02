import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { CompanionFileDragMonitor } from '../../desktopCompanion/fileDragMonitor';
import {
  RemoteNetworkFailure as Failure,
  RemoteSocketCloseReason,
} from '../../remote/remoteNetworkProtocol';
import { RemoteNetworkTransport } from '../../remote/remoteNetworkTransport';
import { perfBaseline, PerfTransferDirection } from '../perfBaseline';
import {
  isRustRemoteNetCircuitOpen,
  resetRustCompanionBridgeForTests,
  resetRustRemoteNetBridgeForTests,
  resolveRustSidecarBinary,
  RustBridgeFallbackReason,
  rustCompanionBridge,
  RustRolloutMode,
  RustSidecarBinaryName,
  setRustCompanionBinaryResolver,
  setRustCompanionFallbackObserver,
  setRustCompanionMode,
  setRustRemoteNetAllowInsecureLoopback,
  setRustRemoteNetBinaryResolver,
  setRustRemoteNetCaPemProvider,
  setRustRemoteNetExtraEnv,
  setRustRemoteNetFallbackObserver,
  setRustRemoteNetMode,
} from './index';

const PROJECT_ROOT = path.resolve(__dirname, '../../../..');
let remoteNetBin: string | null = null;
let companionBin: string | null = null;

function computeWsAccept(key: string): string {
  return crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x80 | opcode, len]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x80 | opcode;
  hdr[1] = 126;
  hdr.writeUInt16BE(len, 2);
  return Buffer.concat([hdr, payload]);
}

function decodeClientWsTextFrame(chunk: Buffer): string | null {
  if (chunk.length < 6) return null;
  const masked = (chunk[1] & 0x80) !== 0;
  let len = chunk[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = chunk.readUInt16BE(2);
    offset = 4;
  }
  if (!masked || chunk.length < offset + 4 + len) return null;
  const mask = chunk.subarray(offset, offset + 4);
  const data = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    data[i] = chunk[offset + 4 + i] ^ mask[i % 4];
  }
  return data.toString('utf8');
}

let certDir: string;
let caPemPath: string;
let httpsServer: https.Server;
let wsServer: http.Server;
let httpsBaseUrl: string;
let wsBaseUrl: string;
const openWsSockets = new Set<net.Socket>();
const downloadPayload = crypto.randomBytes(256 * 1024);
const downloadSha = crypto.createHash('sha256').update(downloadPayload).digest('hex');

beforeAll(async () => {
  remoteNetBin = resolveRustSidecarBinary(RustSidecarBinaryName.RemoteNet, { projectRoot: PROJECT_ROOT });
  companionBin = resolveRustSidecarBinary(RustSidecarBinaryName.CompanionNative, { projectRoot: PROJECT_ROOT });

  // Generate a proper ephemeral root CA + leaf TLS cert with IP SAN 127.0.0.1 for strict rustls-webpki TLS.
  certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-rust-tls-'));
  const caKeyPath = path.join(certDir, 'ca.key');
  caPemPath = path.join(certDir, 'ca.pem');
  const leafKeyPath = path.join(certDir, 'leaf.key');
  const leafCsrPath = path.join(certDir, 'leaf.csr');
  const leafCertPath = path.join(certDir, 'leaf.pem');
  const caExtPath = path.join(certDir, 'ca.cnf');
  const leafExtPath = path.join(certDir, 'leaf.cnf');
  fs.writeFileSync(
    caExtPath,
    '[req]\ndistinguished_name=dn\nx509_extensions=v3_ca\nprompt=no\n[dn]\nCN=LobsterTestCA\n'
    + '[v3_ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n',
  );
  fs.writeFileSync(
    leafExtPath,
    'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n'
    + 'extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n',
  );
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', caKeyPath, '-out', caPemPath,
    '-days', '1', '-config', caExtPath,
  ], { stdio: 'ignore' });
  execFileSync('openssl', [
    'req', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', leafKeyPath, '-out', leafCsrPath,
    '-subj', '/CN=127.0.0.1',
  ], { stdio: 'ignore' });
  execFileSync('openssl', [
    'x509', '-req', '-in', leafCsrPath, '-CA', caPemPath, '-CAkey', caKeyPath,
    '-CAcreateserial', '-out', leafCertPath, '-days', '1', '-extfile', leafExtPath,
  ], { stdio: 'ignore' });

  httpsServer = https.createServer(
    { key: fs.readFileSync(leafKeyPath), cert: fs.readFileSync(leafCertPath) },
    (req, res) => {
      const reqUrl = new URL(req.url || '/', 'https://127.0.0.1');
      if (reqUrl.pathname === '/api/remote/v1/devices/desktop/commands' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, method: req.method, path: reqUrl.pathname }));
        return;
      }
      if (reqUrl.pathname === '/api/remote/v4/devices/desktop-1/commands/unresolved' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: [], cursor: null }));
        return;
      }
      if (reqUrl.pathname === '/api/remote/v1/artifact-uploads/up-1/parts/1' && req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          const sha256 = crypto.createHash('sha256').update(body).digest('hex');
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ size: body.length, sha256 }));
        });
        return;
      }
      if (reqUrl.pathname === '/api/remote/v1/input-assets/asset-1/content' && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(downloadPayload.length),
        });
        res.end(downloadPayload);
        return;
      }
      if (reqUrl.pathname === '/api/remote/v1/deep-json' && req.method === 'GET') {
        let deep: unknown = 'leaf';
        for (let i = 0; i < 36; i++) deep = { nested: deep };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(deep));
        return;
      }
      if (reqUrl.pathname === '/api/remote/v1/large-json' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { blob: string };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ echoedLength: parsed.blob.length, blob: parsed.blob }));
        });
        return;
      }
      if (reqUrl.pathname === '/api/remote/v1/oversized-json' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ overflow: 'x'.repeat(2 * 1024 * 1024 + 1024) }));
        return;
      }
      if (reqUrl.pathname === '/api/remote/v1/slow' && req.method === 'GET') {
        const timer = setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ late: true }));
        }, 5_000);
        req.on('close', () => clearTimeout(timer));
        return;
      }
      res.writeHead(404);
      res.end();
    },
  );

  wsServer = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  wsServer.on('upgrade', (req, socket: net.Socket) => {
    openWsSockets.add(socket);
    socket.once('close', () => openWsSockets.delete(socket));
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const mode = reqUrl.searchParams.get('mode') || 'echo';
    if (mode === 'reject429') {
      socket.write(
        'HTTP/1.1 429 Too Many Requests\r\n'
        + 'Retry-After: 42\r\n'
        + 'X-Remote-Request-Id: 11111111-2222-4333-8444-555555555555\r\n'
        + 'Connection: close\r\n\r\n',
      );
      socket.end();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${computeWsAccept(key)}\r\n\r\n`,
    );

    if (mode === 'revoked') {
      const reason = Buffer.from('Device revoked', 'utf8');
      const payload = Buffer.alloc(2 + reason.length);
      payload.writeUInt16BE(4403, 0);
      reason.copy(payload, 2);
      socket.write(encodeWsFrame(0x8, payload));
      socket.end();
      return;
    }

    socket.write(encodeWsFrame(0x1, Buffer.from(JSON.stringify({ type: 'welcome', seq: 1 }))));
    socket.on('data', (chunk: Buffer) => {
      const text = decodeClientWsTextFrame(chunk);
      if (text) {
        socket.write(encodeWsFrame(0x1, Buffer.from(JSON.stringify({ type: 'echo', got: text }))));
      }
    });
  });

    // Also enable WSS upgrade on the TLS HTTPS server to test supervisor-delivered CA PEM on WebSocket!
  httpsServer.on('upgrade', (req, socket: net.Socket) => {
    openWsSockets.add(socket);
    socket.once('close', () => openWsSockets.delete(socket));
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${computeWsAccept(key)}\r\n\r\n`,
    );
    socket.write(encodeWsFrame(0x1, Buffer.from(JSON.stringify({ type: 'tls-welcome' }))));
  });

  await new Promise<void>(resolve => httpsServer.listen(0, '127.0.0.1', resolve));
  await new Promise<void>(resolve => wsServer.listen(0, '127.0.0.1', resolve));
  httpsBaseUrl = `https://127.0.0.1:${(httpsServer.address() as net.AddressInfo).port}`;
  wsBaseUrl = `ws://127.0.0.1:${(wsServer.address() as net.AddressInfo).port}`;
});

afterAll(async () => {
  for (const sock of openWsSockets) sock.destroy();
  openWsSockets.clear();
  httpsServer.closeAllConnections?.();
  wsServer.closeAllConnections?.();
  await Promise.all([
    new Promise<void>(resolve => httpsServer.close(() => resolve())),
    new Promise<void>(resolve => wsServer.close(() => resolve())),
  ]);
  fs.rmSync(certDir, { recursive: true, force: true });
});

afterEach(async () => {
  resetRustRemoteNetBridgeForTests();
  await resetRustCompanionBridgeForTests();
});

describe('Step 2A: lobster-remote-net unprivileged Rust sidecar', () => {
  test('handles real TLS HTTPS allowlist, zero-Base64 binary upload/download, JSON depth cap, and AbortSignal cancel', async () => {
    expect(remoteNetBin, 'Expected compiled lobster-remote-net binary').toBeTruthy();
    setRustRemoteNetBinaryResolver(() => remoteNetBin);
    setRustRemoteNetExtraEnv(() => ({ LOBSTERAI_RUST_NET_EXTRA_CA_PEM: caPemPath }));
    setRustRemoteNetMode(RustRolloutMode.Forced);

    const transport = new RemoteNetworkTransport();
    try {
      // 1. Standard JSON GET + negotiated v4 recovery route over real TLS
      const res1 = await transport.fetch(`${httpsBaseUrl}/api/remote/v1/devices/desktop/commands`);
      expect(res1.status).toBe(200);
      expect(await res1.json()).toEqual({ ok: true, method: 'GET', path: '/api/remote/v1/devices/desktop/commands' });

      const resV4 = await transport.fetch(`${httpsBaseUrl}/api/remote/v4/devices/desktop-1/commands/unresolved`);
      expect(resV4.status).toBe(200);
      expect(await resV4.json()).toEqual({ items: [], cursor: null });

      // 2. Denied v4 route rejected inside Rust sidecar
      await expect(transport.fetch(`${httpsBaseUrl}/api/remote/v4/capabilities`)).rejects.toMatchObject({
        code: Failure.RequestInvalid,
      });

      // 3. Raw binary PUT upload (zero Base64 IPC overhead!)
      perfBaseline.resetWindow();
      const uploadBuf = crypto.randomBytes(512 * 1024);
      const expectedUploadSha = crypto.createHash('sha256').update(uploadBuf).digest('hex');
      const uploadRes = await transport.fetch(`${httpsBaseUrl}/api/remote/v1/artifact-uploads/up-1/parts/1`, {
        method: 'PUT',
        body: uploadBuf,
      });
      expect(uploadRes.status).toBe(200);
      expect(await uploadRes.json()).toEqual({ size: uploadBuf.length, sha256: expectedUploadSha });
      const snap = perfBaseline.snapshot();
      expect(snap.remote.transfers[PerfTransferDirection.Upload]?.overheadBytes).toBe(0);

      // 4. Raw binary streaming download with StreamPull backpressure (zero Base64!)
      const dlRes = await transport.fetch(`${httpsBaseUrl}/api/remote/v1/input-assets/asset-1/content`);
      expect(dlRes.status).toBe(200);
      const downloaded = Buffer.from(await dlRes.arrayBuffer());
      expect(downloaded.length).toBe(downloadPayload.length);
      expect(crypto.createHash('sha256').update(downloaded).digest('hex')).toBe(downloadSha);

      // 5. JSON depth > 32 rejected
      await expect(transport.fetch(`${httpsBaseUrl}/api/remote/v1/deep-json`)).rejects.toMatchObject({
        code: Failure.ResponseBudget,
      });

      // 6. Cooperative AbortSignal cancellation
      const ac = new AbortController();
      const slowPromise = transport.fetch(`${httpsBaseUrl}/api/remote/v1/slow`, { signal: ac.signal });
      setTimeout(() => ac.abort(), 50);
      await expect(slowPromise).rejects.toMatchObject({ code: Failure.Cancelled });
    } finally {
      transport.dispose();
    }
  });

  test('supports WebSocket frames, 4403 authorization denial, and 429 upgrade diagnostics', async () => {
    expect(remoteNetBin, 'Expected compiled lobster-remote-net binary').toBeTruthy();
    setRustRemoteNetBinaryResolver(() => remoteNetBin);
    setRustRemoteNetAllowInsecureLoopback(true);
    setRustRemoteNetMode(RustRolloutMode.Forced);

    const transport = new RemoteNetworkTransport();
    try {
      const ws = transport.socket(`${wsBaseUrl}/api/remote/v1/connect?mode=echo`);
      const received: unknown[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS echo timeout')), 5_000);
        ws.addEventListener('open', () => ws.send('ping-rust'));
        ws.addEventListener('message', (ev: { parsedFrame?: unknown }) => {
          received.push(ev.parsedFrame);
          if (received.length >= 2) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      expect(received).toEqual([
        { type: 'welcome', seq: 1 },
        { type: 'echo', got: 'ping-rust' },
      ]);
      ws.close();

      const revoked = transport.socket(`${wsBaseUrl}/api/remote/v1/connect?mode=revoked`);
      await new Promise<void>((resolve) => {
        revoked.addEventListener('close', () => resolve());
      });
      expect(revoked.closeDiagnostic?.reason).toBe(RemoteSocketCloseReason.AuthorizationDenied);

      const rejected = transport.socket(`${wsBaseUrl}/api/remote/v1/connect?mode=reject429`);
      await new Promise<void>((resolve) => {
        rejected.addEventListener('close', () => resolve());
      });
      expect(rejected.closeDiagnostic).toMatchObject({
        opened: false,
        reason: RemoteSocketCloseReason.UpgradeRejected,
        httpStatus: 429,
        retryAfterMs: 42_000,
        requestId: '11111111-2222-4333-8444-555555555555',
      });
    } finally {
      transport.dispose();
    }
  });

  test('handles 1.5 MiB JSON request/response via binary payload slot without WORKER_EXIT and ignores stale proxy env', async () => {
    expect(remoteNetBin, 'Expected compiled lobster-remote-net binary').toBeTruthy();
    const caPem = fs.readFileSync(caPemPath, 'utf8');
    setRustRemoteNetBinaryResolver(() => remoteNetBin);
    setRustRemoteNetCaPemProvider(() => caPem);
    setRustRemoteNetMode(RustRolloutMode.Forced);

    const prevHttpProxy = process.env.HTTP_PROXY;
    const prevHttpsProxy = process.env.HTTPS_PROXY;
    process.env.HTTP_PROXY = 'http://127.0.0.1:1';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:1';

    const transport = new RemoteNetworkTransport();
    try {
      // 1.5 MiB JSON request + 1.5 MiB JSON response (previously crashed at 600 KiB / 1,200 KiB).
      const bigBlob = 'a'.repeat(1_500 * 1024);
      const res = await transport.fetch(`${httpsBaseUrl}/api/remote/v1/large-json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ blob: bigBlob }),
      });
      const pidAfterLarge = (transport as any).child?.pid;
      expect(res.status).toBe(200);
      const parsed = await res.json();
      expect(parsed.echoedLength).toBe(bigBlob.length);
      expect(parsed.blob.length).toBe(bigBlob.length);

      // Oversized (>2 MiB) response returns clean ResponseBudget error without killing the process.
      await expect(transport.fetch(`${httpsBaseUrl}/api/remote/v1/oversized-json`)).rejects.toMatchObject({
        code: Failure.ResponseBudget,
      });

      // Same sidecar PID stays alive and handles subsequent request.
      const next = await transport.fetch(`${httpsBaseUrl}/api/remote/v1/devices/desktop/commands`);
      expect(next.status).toBe(200);
      expect((transport as any).child?.pid).toBe(pidAfterLarge);

      // WSS over TLS using the supervisor-delivered CA PEM (zero sidecar disk reads, ignores bad proxy env).
      const wssUrl = `${httpsBaseUrl.replace(/^https:/, 'wss:')}/api/remote/v1/tls-ws`;
      const wss = transport.socket(wssUrl);
      const frame = await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WSS TLS timeout')), 5_000);
        wss.addEventListener('message', (ev: { parsedFrame?: unknown }) => {
          clearTimeout(timer);
          resolve(ev.parsedFrame);
        });
      });
      expect(frame).toEqual({ type: 'tls-welcome' });
      wss.close();
    } finally {
      transport.dispose();
      if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = prevHttpProxy;
      if (prevHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = prevHttpsProxy;
    }
  });

  test('preserves undispatched queue on worker crash, shares circuit breaker across restarts, and fences dispose() during startup', async () => {
    expect(remoteNetBin, 'Expected compiled lobster-remote-net binary').toBeTruthy();
    const caPem = fs.readFileSync(caPemPath, 'utf8');
    setRustRemoteNetBinaryResolver(() => remoteNetBin);
    setRustRemoteNetCaPemProvider(() => caPem);
    setRustRemoteNetMode(RustRolloutMode.Forced);

    // 1. Dispose during async startup must never resurrect the child or watchdog.
    const racing = new RemoteNetworkTransport();
    const racingReq = racing.fetch(`${httpsBaseUrl}/api/remote/v1/devices/desktop/commands`);
    racing.dispose();
    await expect(racingReq).rejects.toMatchObject({ code: Failure.Cancelled });
    await new Promise(resolve => setTimeout(resolve, 150));
    expect((racing as any).child).toBeNull();
    expect((racing as any).watchdog).toBeNull();

    // 2. Preserves undispatched queued requests when active sidecar is force-killed mid-flight.
    const waitForPid = async (t: RemoteNetworkTransport, previousPid?: number): Promise<number> => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const pid = (t as any).child?.pid;
        if (typeof pid === 'number' && pid > 0 && pid !== previousPid) return pid;
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      throw new Error('Timed out waiting for Rust sidecar PID');
    };

    const transport = new RemoteNetworkTransport();
    try {
      const first = transport.queuedFetch(`${httpsBaseUrl}/api/remote/v1/slow`);
      const queuedA = transport.queuedFetch(`${httpsBaseUrl}/api/remote/v1/artifact-uploads/up-1/parts/1`, {
        method: 'PUT',
        body: crypto.randomBytes(64 * 1024),
      });
      const queuedB = transport.queuedFetch(`${httpsBaseUrl}/api/remote/v1/artifact-uploads/up-1/parts/1`, {
        method: 'PUT',
        body: crypto.randomBytes(64 * 1024),
      });
      // Prevent unhandled rejection noise if an earlier assertion fails before await.
      void first.catch(() => {});
      void queuedA.catch(() => {});
      void queuedB.catch(() => {});

      const pid1 = await waitForPid(transport);
      process.kill(pid1, 'SIGKILL');

      await expect(first).rejects.toMatchObject({ code: Failure.WorkerExit });
      // Both undispatched queued requests must NOT be cancelled; replacement sidecar drains them!
      const [resA, resB] = await Promise.all([queuedA, queuedB]);
      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);

      // 3. Shared circuit breaker opens after 3 failures across fresh RustRemoteNetProcess instances.
      let lastPid = (transport as any).child?.pid as number | undefined;
      for (let i = 0; i < 2; i++) {
        const s = transport.fetch(`${httpsBaseUrl}/api/remote/v1/slow`);
        void s.catch(() => {});
        const livePid = await waitForPid(transport, i === 0 ? undefined : lastPid);
        lastPid = livePid;
        process.kill(livePid, 'SIGKILL');
        await expect(s).rejects.toMatchObject({ code: Failure.WorkerExit });
      }
      expect(isRustRemoteNetCircuitOpen()).toBe(true);
    } finally {
      transport.dispose();
    }
  });

  test('records fallback diagnostic when remote-net binary is missing in Auto mode', async () => {
    const fallbacks: Array<{ reason: RustBridgeFallbackReason }> = [];
    setRustRemoteNetFallbackObserver(ev => fallbacks.push(ev));
    setRustRemoteNetBinaryResolver(() => null);
    setRustRemoteNetMode(RustRolloutMode.Auto);

    const transport = new RemoteNetworkTransport(undefined, '/nonexistent/remoteNetworkWorker.js');
    try {
      await expect(transport.fetch(`${httpsBaseUrl}/api/remote/v1/devices/desktop/commands`)).rejects.toBeInstanceOf(Error);
      expect(fallbacks.some(f => f.reason === RustBridgeFallbackReason.BinaryMissing)).toBe(true);
    } finally {
      transport.dispose();
    }
  });
});

describe('Step 2B: lobster-companion-native Rust sidecar', () => {
  test('connects, queries OS state, manages drag subscriptions cleanly, and tears down on stop', async () => {
    expect(companionBin, 'Expected compiled lobster-companion-native binary').toBeTruthy();
    setRustCompanionBinaryResolver(() => companionBin);
    setRustCompanionMode(RustRolloutMode.Forced);

    const state = await rustCompanionBridge.queryState();
    expect(state).not.toBeNull();
    expect(typeof state?.userBusy).toBe('boolean');

    if (process.platform === 'darwin') {
      const monitor = new CompanionFileDragMonitor();
      monitor.start();
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(rustCompanionBridge.isRunning()).toBe(true);
      expect(rustCompanionBridge.pid).toBeGreaterThan(0);

      monitor.stop();
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(rustCompanionBridge.isRunning()).toBe(false);
    }
  });

  test('falls back cleanly when companion-native binary is missing in Auto mode', async () => {
    const fallbacks: Array<{ reason: RustBridgeFallbackReason }> = [];
    setRustCompanionFallbackObserver(ev => fallbacks.push(ev));
    setRustCompanionBinaryResolver(() => null);
    setRustCompanionMode(RustRolloutMode.Auto);

    const ok = await rustCompanionBridge.subscribe('drag');
    expect(ok).toBe(false);
    expect(fallbacks.some(f => f.reason === RustBridgeFallbackReason.BinaryMissing)).toBe(true);
  });
});
