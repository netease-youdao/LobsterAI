import { type ChildProcess, fork } from 'child_process';
import { randomUUID } from 'crypto';
import { buildSync } from 'esbuild';
import { once } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

import { RemoteNetworkBodyEncoding, RemoteNetworkFailure as Failure, RemoteNetworkLimit as Limit, RemoteNetworkMessage as Message, RemoteSocketCloseReason } from './remoteNetworkProtocol';

let directory: string, bootstrap: string, child: ChildProcess;
const base = 'https://example.invalid/api/remote';
beforeAll(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-network-worker-'));
  const worker = path.join(directory, 'network.cjs'); bootstrap = path.join(directory, 'bootstrap.cjs');
  buildSync({ entryPoints: [path.join(__dirname, 'remoteNetworkWorker.ts')], outfile: worker, bundle: true, platform: 'node', format: 'cjs' });
  fs.writeFileSync(bootstrap, `
    const dc = require('diagnostics_channel');
    // On Windows the parent's wall clock can lag this child even after IPC delivery.
    const startedAt = Date.now();
    const send = process.send.bind(process);
    process.send = (message, ...args) => {
      if (message.sentAtEpochMs !== undefined) {
        message = { ...message, testClock: { startedAt, observedAt: Date.now() } };
      }
      return send(message, ...args);
    };
    global.fetch = async (url, init) => {
      if (String(url).endsWith('?fail=true')) throw new Error('private-fetch-error');
      if (String(url).includes('/input-assets/')) return new Response(new Uint8Array([1,2,3,4]));
      return new Response(JSON.stringify({ url: String(url), method: init.method, redirect: init.redirect, workerPid: process.pid }));
    };
    const RealWebSocket = global.WebSocket;
    global.WebSocket = class FakeWebSocket extends EventTarget {
      constructor(url) {
        super();
        const parsed = new URL(String(url));
        if (parsed.hostname !== 'mock-ws.invalid') return new RealWebSocket(url);
        this.readyState = 0;
        const mode = parsed.searchParams.get('mode') || 'clean';
        // Real Node and Electron publish request:create synchronously in the constructor.
        const req = { path: parsed.pathname + parsed.search, headers: ['sec-websocket-key', 'dGVzdA=='] };
        dc.channel('undici:request:create').publish({ request: req });
        queueMicrotask(() => {
          if (mode === 'upgrade502' || mode === 'upgrade429') {
            dc.channel('undici:request:headers').publish({
              request: req,
              response: {
                statusCode: mode === 'upgrade429' ? 429 : 502,
                headers: [Buffer.from('X-Remote-Request-Id'), Buffer.from('11111111-2222-4333-8444-555555555555'),
                  Buffer.from('Retry-After'), Buffer.from(mode === 'upgrade429' ? '95' : 'private-header')],
              },
            });
            this.dispatchEvent(new Event('error'));
            return;
          }
          if (mode === 'refused') {
            dc.channel('undici:request:error').publish({
              request: req,
              error: Object.assign(new Error('private-connect-error'), { code: 'ECONNREFUSED' }),
            });
            this.dispatchEvent(new Event('error'));
            return;
          }
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          if (mode === 'rst') {
            dc.channel('undici:websocket:socket_error').publish(Object.assign(new Error('private-rst'), { code: 'ECONNRESET' }));
            this.dispatchEvent(new Event('error'));
          } else {
            const close = new Event('close');
            close.code = mode === 'clean' ? 1001 : 4403; close.wasClean = true;
            close.reason = mode === 'revoked' ? 'Device revoked' : 'private-peer-reason';
            this.dispatchEvent(close);
          }
        });
      }
      close() { this.readyState = 3; }
      send() {}
    };
    require(${JSON.stringify(worker)});
  `);
});
beforeEach(() => { child = fork(bootstrap, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'json' }); });
afterEach(async () => {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
  }
});
afterAll(() => { fs.rmSync(directory, { recursive: true, force: true }); });
async function request(url: string, method = 'GET', extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  const started: unknown[] = [];
  const result = await new Promise<any>((resolve, reject) => {
    const receive = (value: any): void => {
      if (value.id !== id) return;
      if (value.type === Message.FetchStarted) started.push(value);
      if (value.type === Message.Result) { child.off('message', receive); resolve(value); }
    };
    child.on('message', receive);
    child.send({ type: Message.Fetch, id, url, method, headers: {}, ...extra }, error => { if (error) reject(error); });
  });
  return { result, started };
}
it.each([
  ['/v1/devices/desktop/commands?state=unresolved&limit=20', 'GET'],
  ['/v2/device-connections', 'GET'], ['/v3/sync/recoveries/recovery-1', 'GET'],
  ['/v1/commands/command-1/reconcile', 'POST'], ['/v3/sync/live-projections', 'POST'],
  ['/v4/devices/desktop-1/commands/unresolved?limit=20&cursor=opaque%2Fcursor', 'GET'],
  ['/v4/devices/desktop-1/sync-repair-candidates?kind=starts&limit=20', 'GET'],
])('allows the existing APIs and negotiated recovery through the real worker: %s', async (pathname, method) => {
  const { result, started } = await request(base + pathname, method);
  expect(result).toMatchObject({ type: Message.Result, status: 200, jsonValid: true,
    json: { url: base + pathname, method, redirect: 'error', workerPid: child.pid } });
  expect(started).toHaveLength(1); expect(child.pid).not.toBe(process.pid);
});
it.each([
  ['/v4/devices/desktop/sync-repair-candidates', 'POST'], ['/v4/devices/desktop/sync-repair-candidates/extra', 'GET'],
  ['/v4/capabilities', 'GET'], ['/v4/devices/desktop/commands', 'GET'],
  ['/v4/devices/desktop/commands/unresolved/extra', 'GET'], ['/v4/devices/desktop/commands/unresolved', 'POST'],
  ['/v4/devices/desktop/commands/unresolved', 'DELETE'], ['/v4/devices/desktop/commands/unresolved', 'HEAD'],
  ['/v4/devices/desktop%2Fother/commands/unresolved', 'GET'], ['/v4/devices/' + 'x'.repeat(65) + '/commands/unresolved', 'GET'],
  ['/v5/devices/desktop/commands/unresolved', 'GET'], ['/v3/capabilities', 'TRACE'],
])('rejects unrelated routes or methods in the real worker before fetch: %s %s', async (pathname, method) => {
  const { result, started } = await request(base + pathname, method);
  expect(result.error).toBe(Failure.RequestInvalid); expect(started).toHaveLength(0);
});
it.each(['http:', 'file:', 'ftp:'])('retains HTTPS-only admission for recovery: %s', async protocol => {
  const { result, started } = await request(base.replace('https:', protocol) + '/v4/devices/desktop/commands/unresolved');
  expect(result.error).toBe(Failure.RequestInvalid); expect(started).toHaveLength(0);
});
it('retains worker request body and header size budgets on the new route', async () => {
  const url = base + '/v4/devices/desktop/commands/unresolved';
  const body = await request(url, 'GET', { body: 'x'.repeat(Limit.BodyBytes + 1) });
  expect(body.result.error).toBe(Failure.RequestBudget); expect(body.started).toHaveLength(0);
  const headers = await request(url, 'GET', { headers: { test: 'x'.repeat(Limit.HeaderBytes) } });
  expect(headers.result.error).toBe(Failure.RequestInvalid); expect(headers.started).toHaveLength(0);
});

function expectWorkerTiming(value: any): void {
  expect(Number.isFinite(value.transportMs)).toBe(true); expect(value.transportMs).toBeGreaterThanOrEqual(0);
  expect(value.transportMs).toBeLessThan(24 * 60 * 60 * 1000);
  expect(Number.isSafeInteger(value.sentAtEpochMs)).toBe(true); expect(value.sentAtEpochMs).toBeGreaterThan(0);
  expect(value.sentAtEpochMs).toBeGreaterThanOrEqual(value.testClock.startedAt);
  expect(value.sentAtEpochMs).toBeLessThanOrEqual(value.testClock.observedAt);
}
it('adds finite child timings to success and fetch errors without changing their response fields', async () => {
  const successful = await request(base + '/v1/capabilities'); expectWorkerTiming(successful.result);
  expect(successful.result.json.workerPid).toBe(child.pid); expect(successful.started).toHaveLength(1);
  const failed = await request(base + '/v1/capabilities?fail=true'); expectWorkerTiming(failed.result);
  expect(failed.result.error).toBe(Failure.Failed); expect(failed.started).toHaveLength(1);
  expect(JSON.stringify(failed.result)).not.toContain('private-fetch-error');
  const rejected = await request(base + '/v5/capabilities'); expectWorkerTiming(rejected.result);
  expect(rejected.result.transportMs).toBe(0); expect(rejected.started).toHaveLength(0);
});
it('includes child timings on the final streamed response after all bytes are consumed', async () => {
  const id = randomUUID(), chunks: string[] = [];
  const end = await new Promise<any>((resolve, reject) => {
    const receive = (message: any): void => {
      if (message.id !== id) return;
      if (message.type === Message.StreamStart) child.send({ type: Message.StreamPull, id, seq: 0 });
      if (message.type === Message.StreamChunk) { chunks.push(message.body); child.send({ type: Message.StreamPull, id, seq: message.seq + 1 }); }
      if (message.type === Message.StreamEnd || message.type === Message.Result) { child.off('message', receive); resolve(message); }
    };
    child.on('message', receive);
    child.send({ type: Message.Fetch, id, url: base + '/v1/input-assets/asset/content', method: 'GET', headers: {} }, error => { if (error) reject(error); });
  });
  expect(end).toMatchObject({ type: Message.StreamEnd, bytes: 4 }); expectWorkerTiming(end);
  expect(Buffer.concat(chunks.map(chunk => Buffer.from(chunk, 'base64')))).toEqual(Buffer.from([1,2,3,4]));
});

async function openSocket(url: string) {
  const id = randomUUID();
  return new Promise<any>((resolve, reject) => {
    const receive = (message: any): void => {
      if (message.id !== id) return;
      if (message.type === Message.SocketClosed) { child.off('message', receive); resolve(message); }
    };
    child.on('message', receive);
    child.send({ type: Message.Socket, id, url }, error => { if (error) reject(error); });
  });
}

it('reports sanitized websocket close diagnostics for invalid URL, upgrade rejection, transport error, live reset and clean close', async () => {
  const invalid = await openSocket('ws://example.invalid/api/remote/v1/ws?token=private-ticket');
  expect(invalid).toMatchObject({ type: Message.SocketClosed, code: 1002,
    diagnostic: { opened: false, wasClean: false, reason: RemoteSocketCloseReason.InvalidUrl } });

  const upgrade = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=upgrade502&token=private-ticket');
  expect(upgrade).toMatchObject({ type: Message.SocketClosed, code: 1006,
    diagnostic: { opened: false, wasClean: false, reason: RemoteSocketCloseReason.UpgradeRejected,
      httpStatus: 502, requestId: '11111111-2222-4333-8444-555555555555' } });

  const refused = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=refused&token=private-ticket');
  expect(refused).toMatchObject({ type: Message.SocketClosed, code: 1006,
    diagnostic: { opened: false, wasClean: false, reason: RemoteSocketCloseReason.TransportError, systemCode: 'ECONNREFUSED' } });

  const rst = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=rst&token=private-ticket');
  expect(rst).toMatchObject({ type: Message.SocketClosed, code: 1006,
    diagnostic: { opened: true, wasClean: false, reason: RemoteSocketCloseReason.TransportError, systemCode: 'ECONNRESET' } });

  const clean = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=clean&token=private-ticket');
  expect(clean).toMatchObject({ type: Message.SocketClosed, code: 1001,
    diagnostic: { opened: true, wasClean: true, reason: RemoteSocketCloseReason.Closed } });

  expect(JSON.stringify([invalid, upgrade, refused, rst, clean])).not.toMatch(/private-ticket|private-connect-error|private-rst/);
});

it('forwards only a valid upgrade cooldown and finite denial classifications', async () => {
  const upgrade = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=upgrade429');
  expect(upgrade.diagnostic).toMatchObject({ httpStatus: 429, retryAfterMs: 95_000 });
  const invalid = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=upgrade502');
  expect(invalid.diagnostic).not.toHaveProperty('retryAfterMs');
  const revoked = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=revoked');
  const legacy = await openSocket('wss://mock-ws.invalid/api/remote/v1/ws?mode=legacy');
  expect(revoked).toMatchObject({ code: 4403, diagnostic: { reason: RemoteSocketCloseReason.AuthorizationDenied } });
  expect(legacy).toMatchObject({ code: 4403, diagnostic: { reason: RemoteSocketCloseReason.Closed } });
  expect(JSON.stringify([upgrade, invalid, revoked, legacy])).not.toMatch(/private-header|private-peer-reason|Device revoked/);
});

it('validates canonical base64 upload bodies without re-encoding allocations and preserves budget errors', async () => {
  const url = base + '/v1/artifact-uploads/asset1/parts/1';
  const validPayloads = [
    Buffer.from('a').toString('base64'),
    Buffer.from('ab').toString('base64'),
    Buffer.from('abc').toString('base64'),
    Buffer.from([0, 1, 254, 255]).toString('base64'),
  ];
  for (const body of validPayloads) {
    const { result, started } = await request(url, 'PUT', { body, bodyEncoding: RemoteNetworkBodyEncoding.Base64 });
    expect(result).toMatchObject({ type: Message.Result, status: 200 });
    expect(started).toHaveLength(1);
  }
  // Non-canonical trailing bits ('AB==', 'AAA=' is canonical; 'AAB=' has non-zero low 2 bits; 'AB==' has non-zero low 4 bits)
  for (const body of ['AB==', 'AAB=', 'ABC', 'A=AA', 'YWJj\n', 'YWJj!===', '====']) {
    const { result, started } = await request(url, 'PUT', { body, bodyEncoding: RemoteNetworkBodyEncoding.Base64 });
    expect(result.error).toBe(Failure.RequestInvalid);
    expect(started).toHaveLength(0);
  }
  const oversized = Buffer.alloc(Limit.ArtifactPartBytes + 1, 1).toString('base64');
  const budget = await request(url, 'PUT', { body: oversized, bodyEncoding: RemoteNetworkBodyEncoding.Base64 });
  expect(budget.result.error).toBe(Failure.RequestBudget);
  expect(budget.started).toHaveLength(0);
});
