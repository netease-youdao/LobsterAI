import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { activateLegacyTestTarget } from '../../../tests/helpers/remoteLegacyRegistration';
import { REMOTE_PROTOCOL_VERSION, RemoteConnectionReason } from '../../shared/remote/constants';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { RemoteApiError, RemoteBridge } from './remoteBridge';
import { type RemoteSocket, type RemoteSocketCloseDiagnostic, RemoteSocketCloseReason, RemoteSocketStage } from './remoteNetworkProtocol';
import { RemoteStore } from './remoteStore';
import { REMOTE_SYNC_REQUEST_ID_HEADER, RemoteConnectionDiagnostic, remoteSyncRequestId } from './remoteSyncLog';
import { configureRemoteTelemetry, shutdownRemoteTelemetry } from './remoteTelemetry';
import { currentRemoteTelemetryRequest } from './remoteTelemetryTransport';

vi.mock('./remoteLogSink', () => ({ enqueueRemoteLog: (level: 'debug' | 'warn' | 'error' | 'info', message: string, fields: Record<string, unknown>) => console[level](message, fields) }));

const owner = { userId: '10001', scopeKey: 'personal' };
const privateText = 'private conversation /Users/test/private.txt Bearer secret-token';
const databases: Database.Database[] = [];
const bridges: RemoteBridge[] = [];

function fixture() {
  const db = new Database(':memory:'); databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db);
  const request = vi.fn(async (_owner, _pathname, _init): Promise<Response> => new Response(JSON.stringify({ code: 0, data: {} })));
  const bridge: any = new RemoteBridge({ store, identity: { installationId: 'instance', deviceKey: privateText, databaseId: 'db' },
    runSessionTransaction: <T>(operation: () => T) => store.transaction(operation),
    getOwner: () => owner, getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.com', request,
    metadata: { name: 'Desktop', hostName: 'host', platform: 'macos', appVersion: '1', instanceLabel: 'default' },
    prepare: vi.fn(), execute: vi.fn(), onAccountChange: vi.fn() });
  bridge.owner = owner; bridge.registration = { deviceId: 'desktop', ...owner, metadataVersion: '1' };
  bridge.generation = '1'; bridge.sameAccountAccess = true;
  bridges.push(bridge); store.setWake(() => {}); store.setEnabledOwner(owner);
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  return { bridge, store, request, debug, warning };
}

afterEach(async () => {
  await shutdownRemoteTelemetry();
  for (const bridge of bridges.splice(0)) bridge.stop();
  for (const db of databases.splice(0)) db.close();
  vi.restoreAllMocks();
});

const batchBody = () => ({ batchId: 'batch-1', deviceId: 'desktop', localSessionId: 'local', sessionId: 'session',
  mode: 'online', connectionGeneration: '1', events: [{ eventId: 'event-1', eventType: 'message.upsert', sourceSeq: '7',
    payload: { message: { messageId: 'message-1', revision: '2', content: privateText, input: privateText, path: privateText } } }] });

function syncing() {
  const value = fixture();
  const { bridge, store, request } = value;
  store.put(`settings:${owner.userId}:${owner.scopeKey}`, { enabled: true, name: 'Desktop', settingsVersion: '1', workspaces: [] });
  const target = activateLegacyTestTarget(store, bridge.targets, owner, 'desktop', bridge.deps.getApiBaseUrl());
  bridge.targetId = target.targetId;
  store.setProjectionIdentity(target.targetId, owner, 'desktop'); store.setFileEnvironment(target.targetId);
  store.transaction(() => {
    store.db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?)').run('sync-task', privateText, 'idle');
    store.assignNew('sync-task', owner, 'local_create');
    store.db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?, ?, 1, 1)').run('message-1', 'sync-task', 'user', privateText, '{}');
    store.db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?, ?, 2, 2)').run('message-2', 'sync-task', 'assistant', privateText, '{}');
    store.project('sync-task');
  });
  request.mockImplementation(async (_actor, pathname, init) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const saved = store.get<any>('import:sync-task');
    const receipt = saved ? { sessionId: saved.sessionId, importId: saved.importId, committedSourceSeq: saved.baseSourceSeq,
      committedSeq: '1', stateVersion: '1' } : {};
    let data: any;
    if (pathname.endsWith('/sync/imports')) data = { ...receipt, state: 'uploading' };
    else if (pathname.endsWith('/commit')) data = { ...receipt, state: 'committed' };
    else if (pathname.includes('/parts/')) data = {};
    else if (pathname.endsWith('/sync/batches')) data = { batchId: body.batchId, deviceId: body.deviceId,
      sessionId: body.sessionId, committedSourceSeq: body.events.at(-1).sourceSeq, committedSeq: String(1 + body.events.length) };
    else throw new Error('Unexpected test request');
    return new Response(JSON.stringify({ code: 0, data }));
  });
  return value;
}

describe('remote sync request logging', () => {
  for (const echo of ['absent', 'valid', 'invalid'] as const) it(`correlates a successful sync without leaking request or response bodies (server echo: ${echo})`, async () => {
    const { bridge, request, debug, warning } = fixture();
    request.mockImplementation(async (_actor, _path, init) => {
      const id = init.headers[REMOTE_SYNC_REQUEST_ID_HEADER];
      expect(remoteSyncRequestId(id)).toBe(id);
      expect(init.headers['X-Remote-Device-Credential']).toBe(`desktop.${privateText}`);
      return new Response(JSON.stringify({ code: 0, data: { sessionId: 'session', committedSourceSeq: '7', committedSeq: '11',
        token: privateText, body: privateText } }), { headers: echo === 'absent' ? {} : { [REMOTE_SYNC_REQUEST_ID_HEADER]: echo === 'valid' ? id : privateText } });
    });
    const result = await bridge.api('/sync/batches', 'POST', batchBody());
    expect(result.committedSourceSeq).toBe('7');
    const id = request.mock.calls[0][2].headers[REMOTE_SYNC_REQUEST_ID_HEADER];
    const start = debug.mock.calls.find(([message]) => message === '[RemoteSync] Request started')![1];
    const success = debug.mock.calls.find(([message]) => message === '[RemoteSync] Request succeeded')![1];
    expect(start).toMatchObject({ requestId: id, operation: 'batch', firstSourceSeq: '7', lastSourceSeq: '7', deviceId: 'desktop' });
    expect(success).toMatchObject({ requestId: id, operation: 'batch', responseRequestId: echo === 'valid' ? id : null, httpStatus: 200,
      result: { sessionId: 'session', committedSourceSeq: '7', committedSeq: '11' } });
    expect(start.events[0]).toMatchObject({ sourceSeq: '7', revision: '2' });
    expect(Number.isFinite(Date.parse(start.requestStartedAt))).toBe(true);
    expect(Date.parse(start.transportRequestedAt)).toBeGreaterThanOrEqual(Date.parse(start.requestStartedAt));
    expect(success).toMatchObject({ requestStartedAt: start.requestStartedAt, transportRequestedAt: start.transportRequestedAt, elapsedMs: expect.any(Number) });
    expect(warning).not.toHaveBeenCalled();
    expect(JSON.stringify(debug.mock.calls)).not.toContain(privateText);
  });

  for (const failure of ['business', 'network', 'timeout', 'invalid-json'] as const) {
    it(`preserves request correlation and failure stage for ${failure} errors`, async () => {
      const { bridge, request, debug } = fixture();
      request.mockImplementation(async (_actor, _path, init) => {
        if (failure === 'network') throw new TypeError(privateText);
        if (failure === 'timeout') throw new DOMException(privateText, 'TimeoutError');
        if (failure === 'invalid-json') return new Response(`<html>${privateText}</html>`, { status: 502 });
        return new Response(JSON.stringify({ code: 47025, message: privateText,
          data: { reason: 'RESYNC_REQUIRED', currentSourceSeq: '6', currentServerSeq: '10', token: privateText } }),
        { status: 409, headers: { [REMOTE_SYNC_REQUEST_ID_HEADER]: init.headers[REMOTE_SYNC_REQUEST_ID_HEADER] } });
      });
      await expect(bridge.api('/sync/batches', 'POST', batchBody())).rejects.toBeInstanceOf(Error);
      const id = request.mock.calls[0][2].headers[REMOTE_SYNC_REQUEST_ID_HEADER];
      expect(remoteSyncRequestId(id)).toBe(id);
      expect(request.mock.calls[0][2].signal).toBeInstanceOf(AbortSignal);
      const start = debug.mock.calls.find(([message]) => message === '[RemoteSync] Request started')![1];
      const failed = debug.mock.calls.find(([message]) => message === '[RemoteSync] Request failed')![1];
      expect(start.requestId).toBe(id);
      expect(failed).toMatchObject({ requestStartedAt: start.requestStartedAt, transportRequestedAt: start.transportRequestedAt, elapsedMs: expect.any(Number) });
      expect(failed).toMatchObject({ requestId: id, operation: 'batch',
        stage: failure === 'network' || failure === 'timeout' ? 'transport' : 'response' });
      if (failure === 'business') expect(failed.error).toMatchObject({ code: 47025, httpStatus: 409, requestId: id,
        reason: 'RESYNC_REQUIRED', currentSourceSeq: '6', currentServerSeq: '10' });
      if (failure === 'invalid-json') expect(failed.error).toMatchObject({ httpStatus: 502, requestId: id, validation: 'Invalid remote response' });
      if (failure === 'timeout') expect(failed.error.errorType).toBe('TimeoutError');
      expect(debug.mock.calls.some(([message]) => message === '[RemoteSync] Request succeeded')).toBe(false);
      expect(JSON.stringify(debug.mock.calls)).not.toContain(privateText);
    });
  }

  it('identifies preparation failures without sending or logging an invalid request body', async () => {
    const { bridge, request, debug } = fixture();
    await expect(bridge.api('/sync/batches', 'POST', { ...batchBody(), invalidValue: undefined }))
      .rejects.toThrow('Remote payload must contain finite JSON values');
    expect(request).not.toHaveBeenCalled();
    const failed = debug.mock.calls.find(([message]) => message === '[RemoteSync] Request failed')![1];
    expect(remoteSyncRequestId(failed.requestId)).toBe(failed.requestId);
    expect(failed).toMatchObject({ operation: 'batch', stage: 'prepare', transportRequestedAt: null,
      error: { validation: 'Remote payload must contain finite JSON values' } });
    expect(JSON.stringify(debug.mock.calls)).not.toContain(privateText);
  });

  it('correlates other remote APIs without adding sync payload metadata', async () => {
    const { bridge, request, debug } = fixture();
    await bridge.api('/devices/desktop/settings', 'GET');
    expect(remoteSyncRequestId(request.mock.calls[0][2].headers[REMOTE_SYNC_REQUEST_ID_HEADER])).toBeTruthy();
    expect(debug.mock.calls.every(([message]) => message === '[RemoteDiagnostic]')).toBe(true);
  });
});

describe('remote sync persistence logging', () => {
  it('records local acknowledgement only after durable snapshot and subsequent batch state are updated', async () => {
    const { bridge, store, request, debug } = syncing();
    const acknowledged: Array<{ message: string; ack: number; source: number; snapshot: number; pending: number; saved: unknown }> = [];
    debug.mockImplementation((message: unknown) => {
      if (message !== '[RemoteSync] Snapshot acknowledged locally' && message !== '[RemoteSync] Batch acknowledged locally') return;
      const row = store.sync('sync-task')!;
      acknowledged.push({ message, ack: row.ack_seq, source: row.source_seq, snapshot: row.needs_snapshot,
        pending: store.pending('sync-task').length, saved: store.get('import:sync-task') });
    });
    await bridge.syncSessions();
    const firstAck = store.sync('sync-task')!.ack_seq;
    store.transaction(() => {
      store.db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?, ?, 3, 3)').run('message-3', 'sync-task', 'user', privateText, '{}');
      store.db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?, ?, 4, 4)').run('message-4', 'sync-task', 'assistant', privateText, '{}');
      store.db.prepare('UPDATE cowork_sessions SET updated_at=4 WHERE id=?').run('sync-task');
      store.project('sync-task');
    });
    expect(store.pending('sync-task').length).toBeGreaterThan(0);
    await bridge.syncSessions();
    expect(acknowledged).toHaveLength(2);
    expect(acknowledged.map(item => item.message)).toEqual(['[RemoteSync] Snapshot acknowledged locally', '[RemoteSync] Batch acknowledged locally']);
    for (const item of acknowledged) {
      expect(item.ack).toBe(item.source); expect(item.snapshot).toBe(0); expect(item.pending).toBe(0); expect(item.saved).toBeNull();
    }
    expect(acknowledged[1].ack).toBeGreaterThan(firstAck);
    expect(request.mock.calls.filter(call => call[1].endsWith('/sync/batches'))).toHaveLength(1);
    const ids = request.mock.calls.map(call => call[2].headers[REMOTE_SYNC_REQUEST_ID_HEADER]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(id => remoteSyncRequestId(id) === id)).toBe(true);
    const batchRequest = request.mock.calls.find(call => call[1].endsWith('/sync/batches'))!;
    expect(debug.mock.calls.find(([message]) => message === '[RemoteSync] Batch acknowledged locally')![1])
      .toMatchObject({ requestId: batchRequest[2].headers[REMOTE_SYNC_REQUEST_ID_HEADER] });
    expect(JSON.stringify(debug.mock.calls)).not.toContain(privateText);
  });

  for (const failureAt of ['part', 'ack'] as const) it(`does not claim local snapshot success when ${failureAt} fails`, async () => {
    const { bridge, store, request, debug, warning } = syncing();
    const originalRequest = request.getMockImplementation()!;
    request.mockImplementation(async (actor, pathname, init) => {
      if (failureAt === 'part' && pathname.includes('/parts/')) return new Response(JSON.stringify({ code: 47019,
        message: privateText, data: { reason: 'EXECUTION_FAILED', privateText } }), { status: 409 });
      if (failureAt === 'ack' && pathname.endsWith('/commit')) return new Response(JSON.stringify({ code: 0,
        data: { committedSourceSeq: '999999', committedSeq: '1' } }));
      return originalRequest(actor, pathname, init);
    });
    const before = store.sync('sync-task')!;
    const pending = store.pending('sync-task');
    // A malformed import receipt pauses that session without failing the independent control lane.
    await bridge.syncSessions();
    expect(store.sync('sync-task')!.ack_seq).toBe(before.ack_seq);
    expect(store.sync('sync-task')!.needs_snapshot).toBe(1);
    expect(store.pending('sync-task')).toEqual(pending);
    expect(store.get('import:sync-task')).not.toBeNull();
    expect(debug.mock.calls.some(([message]) => message === '[RemoteSync] Snapshot acknowledged locally')).toBe(false);
    expect(warning.mock.calls.find(([message]) => message === '[RemoteSync] Session synchronization failed')![1])
      .toMatchObject({ localSessionId: 'sync-task', phase: 'snapshot', ...(failureAt === 'ack' ? { validation: 'Remote import receipt identity mismatch' } : {}) });
    if (failureAt === 'part') expect(request.mock.calls.some(call => call[1].endsWith('/commit'))).toBe(false);
    expect(JSON.stringify([...debug.mock.calls, ...warning.mock.calls])).not.toContain(privateText);
  });

  it('does not emit logs while synchronized tasks remain idle', async () => {
    const { bridge, request, debug, warning } = syncing();
    await bridge.syncSessions();
    request.mockClear(); debug.mockClear(); warning.mockClear();
    await bridge.syncSessions(); await bridge.syncSessions(); await bridge.syncSessions();
    expect(request).not.toHaveBeenCalled(); expect(debug).not.toHaveBeenCalled(); expect(warning).not.toHaveBeenCalled();
  });

  it('emits one retry deferral per unchanged deadline and logs a changed deadline again', async () => {
    const { bridge, store, request, debug, warning } = syncing();
    request.mockRejectedValue(new RemoteApiError(503, privateText, { reason: 'TEMPORARILY_UNAVAILABLE' }, 503));
    await bridge.syncSessions();
    const failure = store.get<any>('syncFailure:sync-task')!;
    await bridge.syncSessions(); await bridge.syncSessions(); await bridge.syncSessions();
    expect(request).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls.filter(([message]) => message === '[RemoteSync] Session synchronization failed')).toHaveLength(1);
    const deferred = () => debug.mock.calls.filter(([message]) => message === '[RemoteSync] Session synchronization deferred');
    expect(deferred()).toHaveLength(1);
    expect(deferred()[0][1]).toMatchObject({ reason: 'retry_backoff', retryAt: failure.retryAt, localSessionId: 'sync-task' });
    store.db.prepare("UPDATE remote_sync_task_state SET next_retry_at=next_retry_at+1000 WHERE local_session_id='sync-task'").run();
    await bridge.syncSessions();
    expect(deferred()).toHaveLength(2);
  });
});

describe('extended request correlation isolation', () => {
  for (const pathname of ['/sync/live-projections', '/sync/recoveries', '/control/facts/batches', '/commands/cmd/reconcile', '/devices/desktop/commands?state=unresolved']) {
    it(`correlates ${pathname} without logging payloads`, async () => {
      const { bridge, request, debug } = fixture();
      await bridge.api(pathname, 'POST', { commandId: 'cmd', publicationId: 'publication', sessionId: 'session', content: privateText });
      expect(remoteSyncRequestId(request.mock.calls[0][2].headers[REMOTE_SYNC_REQUEST_ID_HEADER])).toBeTruthy();
      expect(JSON.stringify(debug.mock.calls)).not.toContain(privateText);
    });
  }
  it('adds a request ID to remote routes without detailed request metadata', async () => {
    const { bridge, request, debug } = fixture();
    await bridge.api('/devices/desktop/settings', 'POST', { settings: privateText });
    const requestId = request.mock.calls[0][2].headers[REMOTE_SYNC_REQUEST_ID_HEADER];
    expect(remoteSyncRequestId(requestId)).toBe(requestId);
    expect(debug.mock.calls).toContainEqual(['[RemoteDiagnostic]', expect.objectContaining({ event: 'remote.request.completed', requestId, result: 'success' })]);
    expect(JSON.stringify(debug.mock.calls)).not.toContain(privateText);
  });
  it('does not turn logger errors into HTTP or business failures', async () => {
    const { bridge, debug } = fixture(); debug.mockImplementation(() => { throw new Error('sink failed'); });
    await expect(bridge.api('/sync/batches', 'POST', batchBody())).resolves.toEqual({});
  });
});


describe('remote request upload contract', () => {
  it('counts preflight, rejected API and success once and never uploads request content', async () => {
    const { bridge, request } = fixture(); let now = 100000;
    request.mockImplementation(async () => { currentRemoteTelemetryRequest()?.transportStarted(); return new Response(JSON.stringify({ code: 0, data: {} })); });
    const upload = vi.fn(async () => ({ ok: true, status: 200 }));
    const reporter = configureRemoteTelemetry({ context: { epoch: 'a', enabled: true, installationId: 'installation',
      appVersion: '1', environment: 'test', remoteOwnerId: owner.userId, ownerScopeId: owner.scopeKey, deviceId: 'desktop' },
      fetch: upload, autoStart: false, now: () => now, monotonicNow: () => now })!;
    await expect(bridge.api('/sync/batches', 'POST', { ...batchBody(), invalidValue: undefined })).rejects.toBeInstanceOf(Error);
    request.mockImplementationOnce(async () => { currentRemoteTelemetryRequest()?.transportStarted(); return new Response(JSON.stringify({ code: 47025, message: privateText }), { status: 200 }); });
    await expect(bridge.api('/sync/batches', 'POST', batchBody())).rejects.toBeInstanceOf(Error);
    await bridge.api('/sync/batches', 'POST', batchBody());
    now += 60000; reporter.flushWindows();
    for (let i = 0; i < 8; i++) { await reporter.pump(); now += 3000; }
    const events = upload.mock.calls.map(call => new URL((call as unknown as [string])[0]).searchParams);
    const summary = events.find(event => event.get('summary_kind') === 'request_window')!;
    expect(summary.get('attempt_started')).toBe('3'); expect(summary.get('preflight_failed')).toBe('1');
    expect(summary.get('response_rejected')).toBe('1'); expect(summary.get('api_ok')).toBe('1');
    expect(summary.get('inflight_end')).toBe('0'); expect(summary.get('transport_started')).toBe('2');
    expect(events.some(event => event.get('event_name') === 'remote.request.completed' && event.get('result') === 'response_rejected'
      && event.get('http_status') === '200' && event.get('request_id'))).toBe(true);
    expect(JSON.stringify(upload.mock.calls)).not.toContain(privateText);
  });
});

class FakeDiagnosticSocket implements RemoteSocket {
  readyState = 0;
  closeDiagnostic?: RemoteSocketCloseDiagnostic;
  private readonly listeners = new Map<string, Array<(event: any) => void>>();
  addEventListener(type: string, listener: (event: any) => void): void {
    const items = this.listeners.get(type) || []; items.push(listener); this.listeners.set(type, items);
  }
  send(): void {}
  close(): void { this.readyState = 3; }
  emit(type: string, event: any = {}): void {
    if (type === 'open') this.readyState = 1;
    if (type === 'close') this.readyState = 3;
    for (const listener of this.listeners.get(type) || []) listener(event);
  }
}

describe('remote websocket connection diagnostic logging', () => {
  it('logs handshake success, server reconnect requests, graceful restarts, upgrade rejections, live resets and timeouts without leaking ticket URLs', async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeDiagnosticSocket[] = [];
      const db = new Database(':memory:'); databases.push(db);
      db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
        CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
      const store = new RemoteStore(db);
      const request = vi.fn(async (_owner, pathname): Promise<Response> => {
        if (pathname.endsWith('/connection-tickets')) {
          return new Response(JSON.stringify({ code: 0, data: { wsUrl: `wss://example.com/api/remote/v1/ws?ticket=${encodeURIComponent(privateText)}` } }));
        }
        return new Response(JSON.stringify({ code: 0, data: {} }));
      });
      const bridge: any = new RemoteBridge({
        store, identity: { installationId: 'instance', deviceKey: privateText, databaseId: 'db' },
        runSessionTransaction: <T>(operation: () => T) => store.transaction(operation),
        getOwner: () => owner, getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.com', request,
        createSocket: () => { const s = new FakeDiagnosticSocket(); sockets.push(s); return s; },
        metadata: { name: 'Desktop', hostName: 'host', platform: 'macos', appVersion: '1', instanceLabel: 'default' },
        prepare: vi.fn(), execute: vi.fn(), onAccountChange: vi.fn(),
      });
      bridge.owner = owner; bridge.registration = { deviceId: 'desktop-ws-log', ...owner, metadataVersion: '1' };
      bridge.targetId = 'target-ws-log'; bridge.sameAccountAccess = true;
      store.put(`settings:target-ws-log:${owner.userId}:${owner.scopeKey}`, { enabled: true, name: 'Desktop', settingsVersion: '1', workspaces: [] });
      bridges.push(bridge); store.setWake(() => {}); store.setEnabledOwner(owner);
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      // 1. Upgrade rejection before open
      await bridge.connect();
      const s1 = sockets.at(-1)!;
      const upgradeRequestId = '22222222-3333-4444-8555-666666666666';
      s1.closeDiagnostic = { opened: false, wasClean: false, reason: RemoteSocketCloseReason.UpgradeRejected, httpStatus: 502, requestId: upgradeRequestId };
      s1.emit('close', { code: 1006, wasClean: false });
      expect(warning.mock.calls.at(-1)).toEqual(['[RemoteDiagnostic]', expect.objectContaining({
        event: RemoteConnectionDiagnostic.Event, lane: 'transport', deviceId: 'desktop-ws-log', targetId: 'target-ws-log',
        stage: RemoteSocketStage.Connect, result: 'failed', reason: RemoteSocketCloseReason.UpgradeRejected,
        closeCode: 1006, opened: false, wasClean: false, httpStatus: 502, requestId: upgradeRequestId,
        connectionReason: RemoteConnectionReason.ServerUnavailable,
      })]);

      // 2. Handshake timeout after open (before hello)
      await bridge.connect();
      const s2 = sockets.at(-1)!;
      s2.emit('open');
      await vi.advanceTimersByTimeAsync(15000);
      expect(warning.mock.calls.at(-1)).toEqual(['[RemoteDiagnostic]', expect.objectContaining({
        event: RemoteConnectionDiagnostic.Event, stage: RemoteSocketStage.Handshake, result: 'failed',
        reason: RemoteSocketCloseReason.HandshakeTimeout, closeCode: 1006,
        connectionReason: RemoteConnectionReason.ServerUnavailable,
      })]);

      // 3. Connected (hello) -> live TCP reset -> graceful restart -> reconnect.required -> heartbeat timeout
      await bridge.connect();
      const s3 = sockets.at(-1)!;
      s3.emit('open');
      s3.emit('message', { data: JSON.stringify({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '42', heartbeatIntervalSeconds: 20, heartbeatTimeoutSeconds: 20 }) });
      expect(info.mock.calls.at(-1)).toEqual(['[RemoteDiagnostic]', expect.objectContaining({
        event: RemoteConnectionDiagnostic.Event, stage: RemoteSocketStage.Online, status: 'active', result: 'success',
        connectionGeneration: '42',
      })]);

      s3.closeDiagnostic = { opened: true, wasClean: false, reason: RemoteSocketCloseReason.TransportError, systemCode: 'ECONNRESET' };
      s3.emit('close', { code: 1006, wasClean: false });
      expect(warning.mock.calls.at(-1)).toEqual(['[RemoteDiagnostic]', expect.objectContaining({
        event: RemoteConnectionDiagnostic.Event, stage: RemoteSocketStage.Online, result: 'failed',
        connectionGeneration: '42', reason: RemoteSocketCloseReason.TransportError, closeCode: 1006,
        opened: true, wasClean: false, transportSystemCode: 'ECONNRESET',
        connectionReason: RemoteConnectionReason.ServerUnavailable,
      })]);

      await bridge.connect();
      const s4 = sockets.at(-1)!;
      s4.emit('open');
      s4.emit('message', { data: JSON.stringify({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '43', heartbeatIntervalSeconds: 20, heartbeatTimeoutSeconds: 20 }) });
      s4.closeDiagnostic = { opened: true, wasClean: true, reason: RemoteSocketCloseReason.Closed };
      s4.emit('close', { code: 1001, wasClean: true });
      expect(info.mock.calls.at(-1)).toEqual(['[RemoteDiagnostic]', expect.objectContaining({
        event: RemoteConnectionDiagnostic.Event, stage: RemoteSocketStage.Online, result: 'deferred',
        connectionGeneration: '43', reason: RemoteSocketCloseReason.Closed, closeCode: 1001,
        opened: true, wasClean: true, connectionReason: RemoteConnectionReason.Reconnecting,
      })]);

      await bridge.connect();
      const s5 = sockets.at(-1)!;
      s5.emit('open');
      s5.emit('message', { data: JSON.stringify({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '44', heartbeatIntervalSeconds: 20, heartbeatTimeoutSeconds: 20 }) });
      s5.emit('message', { data: JSON.stringify({ type: 'reconnect.required' }) });
      expect(info.mock.calls.at(-1)).toEqual(['[RemoteDiagnostic]', expect.objectContaining({
        event: RemoteConnectionDiagnostic.Event, stage: RemoteSocketStage.Online, result: 'deferred',
        connectionGeneration: '44', reason: RemoteSocketCloseReason.ReconnectRequired,
      })]);

      await bridge.connect();
      const s6 = sockets.at(-1)!;
      s6.emit('open');
      s6.emit('message', { data: JSON.stringify({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '45', heartbeatIntervalSeconds: 20, heartbeatTimeoutSeconds: 20 }) });
      await vi.advanceTimersByTimeAsync(20000);
      expect(warning.mock.calls.at(-1)).toEqual(['[RemoteDiagnostic]', expect.objectContaining({
        event: RemoteConnectionDiagnostic.Event, stage: RemoteSocketStage.Online, result: 'failed',
        connectionGeneration: '45', reason: RemoteSocketCloseReason.HeartbeatTimeout, closeCode: 4408,
      })]);

      expect(JSON.stringify([...info.mock.calls, ...warning.mock.calls])).not.toContain(privateText);
      expect(JSON.stringify([...info.mock.calls, ...warning.mock.calls])).not.toContain(encodeURIComponent(privateText));
    } finally {
      vi.useRealTimers();
    }
  });
});
