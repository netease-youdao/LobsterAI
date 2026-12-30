import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthSessionStatus } from '../../shared/auth/constants';
import { REMOTE_CONNECTION_MANAGEMENT_CAPABILITY, RemoteConnectionReleaseState, RemoteDeviceAdmissionState, type RemoteDeviceConnection, RemoteDeviceConnectionState } from '../../shared/remote/connections';
import { REMOTE_PROTOCOL_VERSION, RemoteCapability, RemoteCommandKind, RemoteConnectionFailureStage, RemoteConnectionReason, type RemoteOwner, RemoteRead, RemoteRunStatus, RemoteSyncHealthStatus } from '../../shared/remote/constants';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { RemoteSyncTarget } from '../../shared/remote/syncTarget';
import { AuthSessionRequestError } from '../libs/authSessionManager';
import { resumeMobileRemoteOnWake } from '../libs/mobileRemoteStartup';
import { payloadHash } from './canonical';
import { RemoteCommandStatus } from './legacyRunEvidence';
import { type InboxEntry, RemoteApiError, RemoteBridge } from './remoteBridge';
import { HistoryProtocol } from './remoteHistoryProtocol';
import { RemoteNetworkFailure, RemoteSocketCloseCode, RemoteSocketCloseReason, remoteSocketPeerCloseReason } from './remoteNetworkProtocol';
import { RemoteSecurityJournalError } from './remoteSecurityJournal';
import { RemoteStore } from './remoteStore';

const owner: RemoteOwner = { userId: '10001', scopeKey: 'personal' };
const dispose: Array<() => void> = [];
function fixture(managed = true, identified = false, reads = false) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db);
  let currentOwner: RemoteOwner | null = owner;
  let connectionState: string = RemoteDeviceConnectionState.Allowed;
  let connectionVersion = '1';
  const syncTarget = identified ? { version: RemoteSyncTarget.Version, dataSpaceId: 'space', dataGeneration: '1' } : undefined;
  const currentDevice = () => ({ deviceId: 'desktop', name: 'Desktop', connectionVersion, connectionState,
    admissionState: connectionState === RemoteDeviceConnectionState.Removed ? RemoteDeviceAdmissionState.Removed : RemoteDeviceAdmissionState.QuotaBlocked,
    slotOccupied: false });
  const request = vi.fn(async (_owner: RemoteOwner, path: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    let data: unknown;
    if (path.endsWith('/capabilities')) data = { enabled: true, protocolVersions: [1],
      capabilities: [RemoteCapability.SameAccountAccess, ...(reads ? [RemoteRead.Capability] : []), ...(managed ? [REMOTE_CONNECTION_MANAGEMENT_CAPABILITY] : [])],
      syncTarget, deviceConnectionPolicy: managed ? { version: 2 } : undefined };
    else if (path.endsWith('/devices/register')) data = { deviceId: 'desktop', ...owner, metadataVersion: '1', syncTarget };
    else if (path.endsWith('/device-connections')) data = { observedAt: new Date().toISOString(), presenceAvailable: true,
      quota: { onlineSlotsUsed: 5, maxOnlineDesktops: 5, scope: 'account_scope' }, currentDevice: currentDevice(), connections: [] };
    else if (path.endsWith('/connection/resume') || path.endsWith('/connection/remove')) {
      const target = path.split('/')[5];
      if (target === 'desktop') { connectionState = path.endsWith('/resume') ? RemoteDeviceConnectionState.Allowed : RemoteDeviceConnectionState.Removed;
        connectionVersion = String(BigInt(connectionVersion) + 1n); }
      data = { requestId: body.requestId, deviceId: target, connectionState, connectionVersion,
        releaseState: RemoteConnectionReleaseState.Released, nextAction: 'connect' };
    } else if (path.endsWith('/settings')) data = { settingsVersion: '1' };
    else if (path.endsWith('/connection-tickets')) throw new RemoteApiError(47022, 'Online desktop limit reached');
    else if (path.endsWith('/reconcile')) data = { command: { status: 'unknown', statusVersion: '4' } };
    else throw new Error(`Unexpected request: ${path}`);
    return new Response(JSON.stringify({ code: 0, data }));
  });
  const execute = vi.fn();
  const deps = { store, identity: { installationId: 'installation', deviceKey: 'private-key', databaseId: 'database' },
    runSessionTransaction: <T>(action: () => T) => store.transaction(action),
    getOwner: () => currentOwner, getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.com', request,
    metadata: { name: 'Desktop', hostName: 'desktop.local', platform: 'macos', appVersion: '1', instanceLabel: 'default' },
    prepare: vi.fn(), execute, onAccountChange: vi.fn() };
  const bridge: any = new RemoteBridge(deps);
  vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
  bridge.accountChanged();
  dispose.push(() => { bridge.stop(); db.close(); });
  return { bridge, store, deps, request, execute,
    removeAtServer() { connectionState = RemoteDeviceConnectionState.Removed; connectionVersion = '2'; },
    switchAccount(next: RemoteOwner | null) { currentOwner = next; bridge.accountChanged(); } };
}
afterEach(() => { for (const clean of dispose.splice(0).reverse()) clean(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const policyPath = '/api/remote/v2/device-connections';
const ticketPath = '/api/remote/v1/connection-tickets';
const reply = (data: unknown) => Response.json({ code: 0, data });
const policy = (device: Partial<RemoteDeviceConnection> = {}, presenceAvailable = true) => reply({
  connections: [], quota: { onlineSlotsUsed: 0, maxOnlineDesktops: 5, scope: 'account_scope' }, presenceAvailable,
  currentDevice: { deviceId: 'desktop', isCurrent: true, connectionVersion: '1', connectionState: RemoteDeviceConnectionState.Allowed,
    admissionState: RemoteDeviceAdmissionState.Offline, slotOccupied: false, ...device },
});

class TestConnection extends EventTarget {
  readonly readyState = 1;
  close = vi.fn();
  send = vi.fn();
  hello(generation: number, timing = {}) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
      type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: String(generation), ...timing,
    }) }));
  }
  drop(code: number, reason = '') {
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason, wasClean: true }));
  }
}

async function onlineFixture(managed = true, automatic = false, timing = {}, reads = false) {
  vi.useFakeTimers(automatic ? {} : { toFake: ['Date'] });
  const f = fixture(managed, false, reads);
  const { bridge, request } = f;
  const original = request.getMockImplementation()!;
  const socket = (): TestConnection => bridge.socket;
  Object.assign(f.deps, { createSocket: () => new TestConnection() });
  request.mockImplementation(async (actor, path, init) => {
    if (path === ticketPath) return reply({ wsUrl: 'wss://example.com/api/remote/v1/ws?ticket=new' });
    if (path === policyPath) return policy();
    if (path.includes('/commands') || path.includes('/access-requests')) return reply({ items: [] });
    return original(actor, path, init);
  });
  await bridge.tick();
  socket().hello(1, timing);
  if (automatic) {
    bridge.schedule.mockRestore();
    bridge.start();
    await vi.advanceTimersByTimeAsync(5);
  }
  request.mockClear();
  const paths = () => request.mock.calls.map(([, path]) => path);
  const retry = async () => {
    vi.setSystemTime(Math.max(Date.now(), bridge.retryAfter, bridge.transportRetryAt) + 1);
    await bridge.tick();
  };
  return { ...f, paths, retry, socket };
}

describe('read notifications on the desktop transport', () => {
  it('ignores unsolicited read frames when an older server did not advertise support', async () => {
    const { bridge, deps, socket, request } = await onlineFixture(true, false, { hasAuthorizedMobile: true });
    const onReadEvent = vi.fn();
    Object.assign(deps, { onReadEvent });
    socket().dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: RemoteRead.Access, hasAuthorizedMobile: true }),
    }));
    bridge.sessionReads.handle({ kind: RemoteRead.Ready });
    expect(onReadEvent).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('renegotiates the socket ticket when read support changes without a projection change', async () => {
    const { bridge, socket, request, deps } = await onlineFixture();
    const legacy = socket();
    const onReadEvent = vi.fn();
    Object.assign(deps, { onReadEvent });
    const support = bridge.capabilitySnapshot;
    await bridge.refreshCapabilities({ ...support, capabilities: [...support.capabilities, RemoteRead.Capability] });
    expect(legacy.close).toHaveBeenCalledOnce();
    await bridge.connect();
    expect(request).toHaveBeenCalledWith(owner, ticketPath, expect.objectContaining({
      headers: expect.objectContaining({ [RemoteRead.Header]: '1' }),
    }));
    const upgraded = socket();
    upgraded.hello(2, { hasAuthorizedMobile: true });
    expect(onReadEvent).toHaveBeenCalledWith({ kind: RemoteRead.Ready, token: expect.any(String) });
    await bridge.refreshCapabilities(bridge.capabilitySnapshot);
    expect(upgraded.close).not.toHaveBeenCalled();
    await bridge.refreshCapabilities(support);
    expect(upgraded.close).toHaveBeenCalledOnce();
    expect(onReadEvent).toHaveBeenLastCalledWith({ kind: RemoteRead.Ready, token: null });
  });

  it('can reconcile by HTTP during a prolonged socket outage only with a prior mobile grant', async () => {
    const { bridge, deps, store, socket, request } = await onlineFixture(true, false, { hasAuthorizedMobile: true }, true);
    vi.useRealTimers();
    vi.useFakeTimers();
    const onReadEvent = vi.fn();
    Object.assign(deps, { onReadEvent });
    store.transaction(() => {
      store.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?)').run('local', 'test', 1, 2, 'completed');
      store.assignNew('local', owner, 'local_create');
      store.bindRemote('local', 'remote', 'desktop', bridge.targetId);
      store.beginRun('local', 'latest');
      store.updateRun('local', RemoteRunStatus.Succeeded);
    });
    socket().drop(1001);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onReadEvent).toHaveBeenCalledWith({ kind: RemoteRead.Ready, token: expect.any(String) });
    const token = onReadEvent.mock.calls[0][0].token;
    request.mockResolvedValueOnce(reply({ items: [{ sessionId: 'remote', runId: 'latest' }] }));
    bridge.sessionReads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local'] });
    await vi.advanceTimersByTimeAsync(1);
    expect(onReadEvent).toHaveBeenLastCalledWith({ kind: RemoteRead.Applied, token, sessionId: 'local', runId: 'latest' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('enables after a new grant and maps only the current remote completion through SQLite', async () => {
    const { bridge, deps, store, socket, request } = await onlineFixture(true, false, { hasAuthorizedMobile: false }, true);
    const onReadEvent = vi.fn();
    Object.assign(deps, { onReadEvent });
    const deliver = (frame: object) => socket().dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
    bridge.sessionReads.handle({ kind: RemoteRead.Ready });
    expect(onReadEvent).not.toHaveBeenCalled();
    store.transaction(() => {
      store.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?)').run('local', 'test', 1, 2, 'completed');
      store.assignNew('local', owner, 'local_create');
      store.bindRemote('local', 'remote', 'desktop', bridge.targetId);
      store.beginRun('local', 'latest');
      store.updateRun('local', RemoteRunStatus.Succeeded);
    });
    deliver({ type: RemoteRead.Access, hasAuthorizedMobile: true });
    expect(onReadEvent).toHaveBeenCalledWith({ kind: RemoteRead.Ready, token: expect.any(String) });
    const token = onReadEvent.mock.calls[0][0].token;
    deliver({ type: RemoteRead.Changed, deviceId: 'desktop', sessionId: 'remote', runId: 'old' });
    expect(onReadEvent).toHaveBeenCalledTimes(1);
    deliver({ type: RemoteRead.Changed, deviceId: 'desktop', sessionId: 'remote', runId: 'latest' });
    expect(onReadEvent).toHaveBeenLastCalledWith({ kind: RemoteRead.Applied, token, sessionId: 'local', runId: 'latest' });
    request.mockResolvedValueOnce(reply({ accepted: true }));
    bridge.sessionReads.handle({ kind: RemoteRead.Displayed, token, sessionId: 'local', runId: 'latest' });
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith(owner, '/api/remote/v1/sessions/remote/read',
      expect.objectContaining({ body: JSON.stringify({ runId: 'latest' }) })));
    deliver({ type: RemoteRead.Access, hasAuthorizedMobile: false });
    expect(onReadEvent).toHaveBeenLastCalledWith({ kind: RemoteRead.Ready, token: null });
  });
});

describe('unattended desktop recovery with the real bridge scheduler', () => {
  const serverTiming = { heartbeatIntervalSeconds: 30, heartbeatTimeoutSeconds: 90 };

  it.each([serverTiming, {}])('confirms silence and reclaims commands once without any network event (%j)', async timing => {
    const { bridge, socket, paths, request } = await onlineFixture(true, true, timing);
    const first = socket();
    const interval = 'heartbeatIntervalSeconds' in timing ? 30_000 : 25_000;
    await vi.advanceTimersByTimeAsync(interval - 50);
    expect(first.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5200);
    expect(first.send).toHaveBeenCalledTimes(2);
    expect(first.close).not.toHaveBeenCalled();
    expect(paths()).not.toContain(ticketPath);
    first.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong', id: 'stale' }) }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first.close).toHaveBeenCalledOnce();
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
    expect(bridge.transportBackoff).toBe(10_000);
    socket().hello(2, timing);
    await vi.advanceTimersByTimeAsync(100);
    expect(bridge.state().connected).toBe(true);
    const claims = request.mock.calls.filter(([, path, init]) => path.endsWith('/commands/claim')
      && JSON.parse(String(init.body)).connectionGeneration === '2');
    expect(claims).toHaveLength(1);
    first.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong' }) }));
    socket().drop(1006);
    expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(20_000);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
  });

  it('does not replace a live connection after a single lost pong or move the next regular heartbeat', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true, serverTiming);
    const first = socket();
    first.send.mockImplementationOnce(() => undefined).mockImplementation((data: string) => {
      first.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong', id: JSON.parse(data).id }) }));
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(first.send).toHaveBeenCalledTimes(3);
    expect(first.close).not.toHaveBeenCalled();
    expect(paths()).not.toContain(ticketPath);
    expect(bridge.state().connected).toBe(true);
  });

  it('respects a throttled replacement ticket after confirmed silence even across network events', async () => {
    const { bridge, request, paths } = await onlineFixture(true, true, serverTiming);
    const original = request.getMockImplementation()!;
    request.mockImplementation((actor, path, init) => path === ticketPath
      ? Promise.resolve(Response.json({ code: 47011 }, { status: 429, headers: { 'Retry-After': '90' } }))
      : original(actor, path, init));
    await vi.advanceTimersByTimeAsync(46_000);
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
    bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(80_000);
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
  });

  it('recovers a 4403 while the settings page stays closed and polls commands on the new generation', async () => {
    const { bridge, socket, paths, request } = await onlineFixture(true, true);
    const previous = socket();
    previous.drop(RemoteSocketCloseCode.AuthorizationChanged);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(paths()).toEqual([policyPath, ticketPath]);
    expect(socket()).not.toBe(previous);
    socket().hello(2);
    await vi.advanceTimersByTimeAsync(100);
    const claims = request.mock.calls.filter(([, path]) => path.endsWith('/commands/claim'));
    expect(claims).toHaveLength(1);
    expect(JSON.parse(String(claims[0][2].body))).toMatchObject({ connectionGeneration: '2' });
    expect(bridge.state().connected).toBe(true);
  });

  it('coalesces online notifications, wakes from a local outage and ignores late frames', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    const previous = socket();
    previous.drop(1006);
    for (let i = 0; i < 20; i++) bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(1000);
    expect(paths()).toEqual([ticketPath]);
    previous.hello(7);
    expect(bridge.state().connected).toBe(false);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('executes a mobile command once when it is redelivered after a second disconnection', async () => {
    const { bridge, socket, request, store, deps, execute } = await onlineFixture(true, true);
    const original = request.getMockImplementation()!;
    const input = { commandId: 'mobile-1', type: RemoteCommandKind.SendMessage, payload: { text: 'Continue' } };
    const deliveries: string[] = [], receipts: string[] = [];
    deps.prepare.mockImplementation(() => {
      store.db.exec("INSERT INTO cowork_sessions VALUES ('local', 'Task', 1, 1, 'idle')");
      store.assignNew('local', owner, 'local_create');
      return { localSessionId: 'local', remoteSessionId: 'session', runId: 'run' };
    });
    execute.mockResolvedValue({ outcome: 'accepted' });
    request.mockImplementation(async (actor, path, init) => {
      if (path.endsWith('/commands/claim')) {
        deliveries.push(JSON.parse(String(init.body)).connectionGeneration);
        const until = new Date(Date.now() + 60_000).toISOString();
        return reply({ items: [{ commandId: input.commandId, type: input.type, request: input, requestHash: payloadHash(input),
          sessionId: 'session', runId: 'run', status: RemoteCommandStatus.Accepted, statusVersion: '2',
          claimId: 'claim', claimToken: 'test', claimUntil: until, expiresAt: until }] });
      }
      if (path.endsWith('/ack')) {
        const { status } = JSON.parse(String(init.body));
        receipts.push(status);
        return reply({ status, statusVersion: status === RemoteCommandStatus.Received ? '3' : '4' });
      }
      return original(actor, path, init);
    });
    for (const generation of [2, 3]) {
      socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
      await vi.advanceTimersByTimeAsync(12_000);
      socket().hello(generation);
      socket().dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong' }) }));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(bridge.state().connected).toBe(true);
    expect(deliveries).toEqual(['2', '3']);
    expect(receipts).toEqual([RemoteCommandStatus.Received, RemoteCommandStatus.Applied]);
    expect(deps.prepare).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
  });

  it('checks a surviving socket on network change and keeps it if it answers', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    const original = socket();
    bridge.networkRestored();
    bridge.networkRestored();
    expect(original.send).toHaveBeenCalledTimes(1);
    original.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong' }) }));
    await vi.advanceTimersByTimeAsync(12_000);
    expect(original.close).not.toHaveBeenCalled();
    expect(paths()).not.toContain(ticketPath);
    expect(bridge.state().connected).toBe(true);
  });

  it('replaces a silently dead socket after going online without waiting for the normal 90s timeout', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    const original = socket();
    bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(original.close).toHaveBeenCalledOnce();
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('checks a socket on resume without suspend and rejects a delayed echo of an old ping', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    const old = socket();
    resumeMobileRemoteOnWake(true, bridge, vi.fn());
    bridge.networkRestored();
    expect(old.send).toHaveBeenCalledOnce();
    old.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong', id: 'old' }) }));
    await vi.advanceTimersByTimeAsync(22_000);
    expect(old.close).toHaveBeenCalledOnce();
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('repairs a lost retry timer and preserves the authorization check', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    clearTimeout(bridge.timer);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(paths()).toEqual([policyPath, ticketPath]);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it.each([false, true])('bounds a stuck eligibility read (body=%s) and ignores its late completion', async body => {
    const { bridge, request, socket, paths } = await onlineFixture(true, true);
    const pending = Promise.withResolvers<Response>();
    const abort = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(abort.signal);
    try {
      request.mockImplementationOnce(async () => {
        if (!body) return pending.promise;
        const response = policy();
        response.text = () => pending.promise.then(value => value.text());
        return response;
      });
      socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(paths()).toEqual([policyPath]);
      expect(timeout).toHaveBeenCalledWith(20_000);
      abort.abort(new DOMException('Timed out', 'TimeoutError'));
      await vi.advanceTimersByTimeAsync(23_000);
      expect(paths()).toEqual([policyPath, policyPath, ticketPath]);
      socket().hello(2);
      pending.resolve(policy({ connectionState: RemoteDeviceConnectionState.Removed, connectionVersion: '3' }));
      await vi.advanceTimersByTimeAsync(100);
      expect(bridge.state().connected).toBe(true);
      expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
    } finally {
      timeout.mockRestore();
    }
  });

  it('recovers the same installation after each of three overnight outages without using settings', async () => {
    const { bridge, request, paths, socket } = await onlineFixture(true, true);
    for (let generation = 2; generation <= 4; generation++) {
      socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
      request.mockResolvedValueOnce(Response.json({ code: 47011 }, { status: 429, headers: { 'Retry-After': '120' } }));
      await vi.advanceTimersByTimeAsync(12_000);
      expect(paths()).toEqual([policyPath]);
      bridge.stop();
      vi.setSystemTime(Date.now() + 4 * 3_600_000);
      bridge.start();
      await vi.advanceTimersByTimeAsync(1000);
      expect(paths()).toEqual([policyPath, policyPath, ticketPath]);
      socket().hello(generation);
      await vi.advanceTimersByTimeAsync(100);
      expect(bridge.state().connected).toBe(true);
      expect(paths().filter(path => path.endsWith('/commands/claim'))).toHaveLength(1);
      // Only a pong resets transport backoff, a hello by itself is insufficient.
      bridge.networkRestored();
      socket().dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong' }) }));
      request.mockClear();
    }
  });

  it('rechecks once after suspend, ignores old timers and does not bypass a long Retry-After', async () => {
    const { bridge, request, socket, paths } = await onlineFixture(true, true);
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    request.mockResolvedValueOnce(Response.json({ code: 47011 }, { status: 429, headers: { 'Retry-After': '110' } }));
    await vi.advanceTimersByTimeAsync(12_000);
    const deadline = bridge.transportRetryAt;
    expect(deadline - Date.now()).toBeGreaterThan(100_000);
    bridge.stop();
    bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(30_000);
    bridge.start();
    bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(deadline - Date.now() - 1);
    expect(paths()).toEqual([policyPath]);
    await vi.advanceTimersByTimeAsync(100);
    expect(paths()).toEqual([policyPath, policyPath, ticketPath]);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('expedites a local failure on OS resume even if the renderer reports no network change', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    socket().drop(1006);
    bridge.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(paths()).toEqual([]);
    bridge.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(paths()).toEqual([ticketPath]);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('waits for quota without taking over another connection, then succeeds with no external wake', async () => {
    const { bridge, socket, request, paths } = await onlineFixture(true, true);
    request.mockResolvedValueOnce(policy({ admissionState: RemoteDeviceAdmissionState.QuotaBlocked, retryAfterMs: 90_000 }))
      .mockResolvedValueOnce(policy({ admissionState: RemoteDeviceAdmissionState.Online, slotOccupied: true }));
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    await vi.advanceTimersByTimeAsync(12_000);
    bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(85_000);
    expect(paths()).toEqual([policyPath]);
    await vi.advanceTimersByTimeAsync(22_000);
    expect(paths()).toEqual([policyPath, policyPath]);
    await vi.advanceTimersByTimeAsync(bridge.transportRetryAt - Date.now() + 1200);
    expect(paths()).toEqual([policyPath, policyPath, policyPath, ticketPath]);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('stays offline after an explicit disable during recovery, including across wake and reconnect', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    await bridge.configure({ enabled: false });
    bridge.stop();
    bridge.start(true);
    bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(bridge.state()).toMatchObject({ connected: false, enabled: false });
    expect(paths()).not.toContain(ticketPath);
    expect(paths().some(path => path.endsWith('/commands/claim'))).toBe(false);
  });

  it('honors a planned rotation delay even across a network transition and local writes', async () => {
    const { bridge, socket, paths } = await onlineFixture(true, true);
    socket().dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'reconnect.required', retryAfterMs: 40_000 }) }));
    bridge.networkRestored();
    bridge.agentCatalogChanged();
    await vi.advanceTimersByTimeAsync(39_999);
    expect(paths()).toEqual([]);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it.each([RemoteSocketCloseCode.AuthorizationChanged, RemoteSocketCloseCode.Replaced, RemoteSocketCloseCode.PolicyViolation])(
    'never promotes explicit close %i to a live connection on resume, network restoration or timer expiry', async code => {
      const { bridge, socket, paths } = await onlineFixture(true, true);
      socket().drop(code, 'Device revoked');
      await vi.advanceTimersByTimeAsync(15_000);
      bridge.stop();
      bridge.start();
      bridge.networkRestored();
      await vi.advanceTimersByTimeAsync(125_000);
      expect(paths()).toEqual(code === RemoteSocketCloseCode.AuthorizationChanged ? [policyPath] : []);
      expect(bridge.state().connected).toBe(false);
    },
  );

  it('does not multiply outstanding probes or apply a response from before logout', async () => {
    const { bridge, socket, paths, switchAccount, request } = await onlineFixture(true, true);
    const pending = Promise.withResolvers<Response>();
    request.mockImplementationOnce(() => pending.promise);
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    await vi.advanceTimersByTimeAsync(12_000);
    bridge.networkRestored();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(paths()).toEqual([policyPath]);
    switchAccount(null);
    pending.resolve(policy());
    await vi.advanceTimersByTimeAsync(5000);
    expect(paths()).toEqual([policyPath]);
    expect(bridge.state().connected).toBe(false);
  });
});

describe('recovering an interrupted desktop connection', () => {
  it.each(Object.values(RemoteConnectionFailureStage))
  ('runs only one recovery chain after a transient %s failure and keeps execution blocked until hello', async stage => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { bridge, request, deps, execute } = fixture(true);
    const original = request.getMockImplementation()!;
    const createSocket = vi.fn(() => new TestConnection());
    Object.assign(deps, { createSocket });
    const failurePath = stage === RemoteConnectionFailureStage.Registration ? '/devices/register' : stage === RemoteConnectionFailureStage.Ticket ? '/connection-tickets' : '/capabilities';
    let injected = false;
    request.mockImplementation(async (actor, path, init) => {
      if (stage !== RemoteConnectionFailureStage.Socket && !injected && path.endsWith(failurePath)) {
        injected = true;
        if (stage === RemoteConnectionFailureStage.Authentication) throw new AuthSessionRequestError(AuthSessionStatus.TemporarilyUnavailable, 'temporarily unavailable');
        return Response.json({ code: 47003, data: { retryAfterMs: 35_000, limitKind: 'database_admission' } }, { status: 503 });
      }
      if (path === ticketPath) return reply({ wsUrl: 'wss://example.com/api/remote/v1/ws?ticket=fresh' });
      if (path === policyPath) return policy();
      if (path.includes('/commands') || path.includes('/access-requests')) return reply({ items: [] });
      return original(actor, path, init);
    });
    await bridge.tick();
    if (stage === RemoteConnectionFailureStage.Socket) bridge.socket.drop(1013);
    else {
      expect(injected).toBe(true);
      expect(bridge.errorRequestKey).toContain(failurePath);
      if (stage !== RemoteConnectionFailureStage.Authentication) expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(35_000);
    }
    expect(bridge.state().connected).toBe(false);
    expect(request.mock.calls.some(([, path]) => path.includes('/commands/claim'))).toBe(false);
    expect(bridge.state().connectionFailureStage).toBe(stage);
    if (stage === RemoteConnectionFailureStage.Ticket) {
      bridge.recordConnectionFailure(new AuthSessionRequestError(AuthSessionStatus.TemporarilyUnavailable, 'temporarily unavailable'));
      expect(bridge.state().connectionFailureStage).toBe(RemoteConnectionFailureStage.Ticket);
    }
    const count = request.mock.calls.length;
    await Promise.all([bridge.tick(), bridge.tick()]);
    expect(request.mock.calls).toHaveLength(count);
    vi.setSystemTime(Math.max(bridge.retryAfter, bridge.transportRetryAt) + 1);
    await Promise.all([bridge.tick(), bridge.tick()]);
    expect(createSocket).toHaveBeenCalledTimes(stage === RemoteConnectionFailureStage.Socket ? 2 : 1);
    expect(execute).not.toHaveBeenCalled();
    bridge.socket.hello(2);
    expect(bridge.state().connected).toBe(true);
    expect(bridge.errorRequestKey).toBeUndefined();
    expect(bridge.state().connectionFailureStage).toBeUndefined();
  });

  it('recovers a legacy 4403 followed by 500 and 429 without relogin, settings writes or a manual retry', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    const claim = vi.spyOn(bridge, 'claim');
    const sync = vi.spyOn(bridge, 'syncSessions');
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged, 'Authorization changed');
    expect(bridge.state()).toMatchObject({ enabled: true, connected: false, connectionReason: RemoteConnectionReason.VerifyingDevice,
      syncHealth: { status: RemoteSyncHealthStatus.Recovering } });
    expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(10_000);
    await expect(bridge.api('/sync/batches', 'POST', {})).rejects.toMatchObject({ code: RemoteNetworkFailure.Cancelled });
    await bridge.tick();
    expect(paths()).toEqual([]);
    request.mockResolvedValueOnce(new Response('proxy unavailable', { status: 500 }));
    await retry();
    expect(paths()).toEqual([policyPath]);
    expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(20_000);
    request.mockResolvedValueOnce(Response.json({ code: 47011, data: { retryAfterMs: 95_000 } },
      { status: 429, headers: { 'Retry-After': '80' } }));
    await retry();
    expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(95_000);
    vi.setSystemTime(Date.now() + 94_999);
    await bridge.tick();
    expect(paths()).toEqual([policyPath, policyPath]);
    await retry();
    expect(paths()).toEqual([policyPath, policyPath, policyPath, ticketPath]);
    expect(bridge.state().connected).toBe(false);
    expect(bridge.syncPaused()).toBe(true);
    await bridge.tick();
    expect(paths()).toHaveLength(4);
    expect(claim).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    socket().hello(2);
    expect(bridge.state()).toMatchObject({ connected: true, errorCode: undefined });
    expect(bridge.syncPaused()).toBe(false);
    expect(bridge.suspended).toBe(false);
  });

  it('rechecks after a rejected ticket and honors the longest supported service wait', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    request.mockResolvedValueOnce(policy()).mockResolvedValueOnce(Response.json({ code: 47011,
      data: { retryAfterMs: 'invalid', syncDiagnostic: { version: 1, retryAfterMs: 100_000 } } },
    { status: 429, headers: { 'Retry-After': '80' } }));
    await retry();
    expect(paths()).toEqual([policyPath, ticketPath]);
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.VerifyingDevice);
    await bridge.configure({ retry: true });
    vi.setSystemTime(Date.now() + 99_999);
    await bridge.tick();
    expect(paths()).toHaveLength(2);
    await retry();
    expect(paths()).toEqual([policyPath, ticketPath, policyPath, ticketPath]);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('does not mask an authoritative disable behind an earlier full quota', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    request.mockResolvedValueOnce(policy({ admissionState: RemoteDeviceAdmissionState.QuotaBlocked }))
      .mockResolvedValueOnce(policy({ remoteEnabled: false, connectionVersion: '2' }));
    await retry();
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.QuotaBlocked);
    await retry();
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.DeviceDisabled);
    expect(bridge.suspended).toBe(true);
    expect(paths()).toEqual([policyPath, policyPath]);
  });

  it('keeps backing off through short-lived hellos until a heartbeat succeeds', async () => {
    const { bridge, socket, retry } = await onlineFixture();
    let generation = 1;
    for (const minimum of [10_000, 20_000, 40_000, 60_000, 60_000]) {
      socket().drop(RemoteSocketCloseCode.TryAgainLater);
      expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(minimum);
      expect(bridge.transportRetryAt - Date.now()).toBeLessThan(minimum + 10_000);
      await retry();
      socket().hello(++generation);
      await bridge.tick();
    }
    socket().dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong' }) }));
    socket().drop(RemoteSocketCloseCode.TryAgainLater);
    expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(10_000);
    expect(bridge.transportRetryAt - Date.now()).toBeLessThan(20_000);
  });

  it.each([RemoteSocketCloseCode.TryAgainLater, RemoteSocketCloseCode.ServiceRestart])(
    'spreads reconnects after a shared %i outage and a subsequent ticket throttle', async code => {
      const { bridge, socket, retry, paths, request } = await onlineFixture();
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.75);
      try {
        socket().drop(code);
        expect(bridge.transportRetryAt - Date.now()).toBe(17_500);
        expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.Reconnecting);
        vi.setSystemTime(Date.now() + 17_499);
        await bridge.tick();
        expect(paths()).toEqual([]);
        request.mockResolvedValueOnce(Response.json({ code: 47011 }, { status: 429, headers: { 'Retry-After': '35' } }));
        await retry();
        expect(paths()).toEqual([ticketPath]);
        expect(bridge.transportRetryAt - Date.now()).toBe(42_500);
      } finally { random.mockRestore(); }
    },
  );

  it('does not add the shared outage delay to an ordinary local socket failure', async () => {
    const { bridge, socket } = await onlineFixture();
    socket().drop(1006);
    expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(10_000);
    expect(bridge.transportRetryAt - Date.now()).toBeLessThan(11_000);
  });

  it('runs the optional capability read after hello without delaying an explicit disable', async () => {
    const { bridge, socket, paths, retry, request } = await onlineFixture();
    const settingsPath = '/api/remote/v1/devices/desktop/settings';
    bridge.capabilityReconcileAt = 0;
    socket().drop(RemoteSocketCloseCode.TryAgainLater);
    await retry();
    expect(paths()).toEqual([ticketPath]);
    socket().hello(2);
    await bridge.writeSettings();
    expect(paths()).toEqual([ticketPath, settingsPath]);
    socket().drop(RemoteSocketCloseCode.TryAgainLater);
    await bridge.configure({ enabled: false });
    await bridge.writeSettings();
    expect(paths().slice(-2)).toEqual([settingsPath, settingsPath]);
    expect(request.mock.calls.at(-1)?.[2].method).toBe('PATCH');
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[2].body))).toMatchObject({ remoteEnabled: false });
    expect(bridge.settings().enabled).toBe(false);
  });

  it.each([RemoteDeviceAdmissionState.Offline, RemoteDeviceAdmissionState.Reconnecting])(
    'accepts a fresh %s decision including versions without remoteEnabled', async admissionState => {
      const { bridge, request, paths, socket, retry } = await onlineFixture();
      socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
      request.mockResolvedValueOnce(policy({ admissionState, connectionVersion: '2' }));
      await retry();
      expect(paths()).toEqual([policyPath, ticketPath]);
      socket().hello(2);
      expect(bridge.state().connected).toBe(true);
      expect(bridge.connectionVersion).toBe('2');
    });

  it('rejects stale, missing, mismatched, already online and inconclusive authority reads', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    bridge.connectionVersion = '4';
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    for (const response of [
      policy({ connectionVersion: '3' }), policy({ deviceId: 'other', connectionVersion: '6' }),
      reply({ connections: [], quota: {}, currentDevice: null, presenceAvailable: true }),
      policy({ isCurrent: false, connectionVersion: '4' }), policy({ connectionVersion: '4' }, false),
      policy({ connectionVersion: '4', admissionState: RemoteDeviceAdmissionState.Unknown }),
      policy({ connectionVersion: '4', admissionState: RemoteDeviceAdmissionState.Online }),
    ]) {
      request.mockResolvedValueOnce(response);
      await retry();
      expect(bridge.connectionVersion).toBe('4');
      expect(paths()).not.toContain(ticketPath);
      expect(bridge.syncPaused()).toBe(true);
    }
    request.mockResolvedValueOnce(policy({ connectionVersion: '5', remoteEnabled: true }));
    await retry();
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
  });

  it('keeps a contradictory occupied offline slot paused until one fresh authority read allows reconnect', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    request.mockResolvedValueOnce(policy({ connectionVersion: '2', slotOccupied: true, admissionState: RemoteDeviceAdmissionState.Offline }));
    await retry();
    expect(paths()).toEqual([policyPath]);
    expect(bridge.syncPaused()).toBe(true);
    request.mockResolvedValueOnce(policy({ connectionVersion: '3', slotOccupied: true, admissionState: RemoteDeviceAdmissionState.Reconnecting }));
    await retry();
    expect(paths()).toEqual([policyPath, policyPath, ticketPath]);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('persists a removed connection, even if the control read also reports unavailable presence', async () => {
    const { bridge, request, paths, socket, retry, store } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged, 'Device revoked');
    request.mockResolvedValueOnce(policy({ connectionState: RemoteDeviceConnectionState.Removed, connectionVersion: '2',
      admissionState: RemoteDeviceAdmissionState.Removed }, false));
    await retry();
    await retry();
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.Removed);
    expect(store.get(bridge.connectionStateKey())).toEqual({ state: RemoteDeviceConnectionState.Removed, version: '2' });
    expect(paths()).not.toContain(ticketPath);
    expect(paths().some(path => path.endsWith('/connection/resume'))).toBe(false);
  });

  it.each([
    () => policy({ remoteEnabled: false }), () => policy({ admissionState: RemoteDeviceAdmissionState.Disabled }),
    () => Response.json({ code: 47013 }, { status: 403 }), () => Response.json({ code: 47023 }, { status: 403 }),
    () => Response.json({ code: 40100 }, { status: 401 }), () => Response.json({ code: 47002 }, { status: 403 }),
    () => Response.json({ code: 47121, data: { connectionVersion: '7' } }, { status: 409 }),
  ])('leaves disabled, removed, retired and unauthorized devices stopped (%#)', async response => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    request.mockResolvedValueOnce(response());
    await retry();
    vi.setSystemTime(Date.now() + 3600_000);
    await bridge.tick();
    expect(bridge.state().connected).toBe(false);
    expect(bridge.suspended || bridge.connectionRemoved).toBe(true);
    expect(paths()[0]).toBe(policyPath);
    expect(paths()).not.toContain(ticketPath);
    expect(request.mock.calls.every(([, , init]) => init.method === 'GET')).toBe(true);
  });

  it.each(['Device revoked', 'Authorization denied'])('cannot revive an explicit %s close with an allowed read', async reason => {
    const { bridge, paths, socket, retry } = await onlineFixture();
    expect(remoteSocketPeerCloseReason(4403, reason)).toBe(RemoteSocketCloseReason.AuthorizationDenied);
    expect(remoteSocketPeerCloseReason(4403, 'private details')).toBe(RemoteSocketCloseReason.Closed);
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged, reason);
    await retry();
    await retry();
    expect(bridge.suspended).toBe(true);
    expect(paths()).toEqual([policyPath]);
  });

  it('can verify a previously unadvertised policy after a server upgrade, without writing settings', async () => {
    const { bridge, paths, socket, request, retry } = await onlineFixture(false);
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    await retry();
    expect(paths()).toEqual([policyPath, ticketPath]);
    expect(request.mock.calls[0][2].method).toBe('GET');
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it.each([() => Response.json({ code: 404 }, { status: 404 }), () => reply({
    supported: false, presenceAvailable: false, quota: {}, connections: [], currentDevice: null,
  })])('requires explicit recovery if the server cannot prove eligibility (%#)', async unsupported => {
    const { bridge, paths, socket, request, retry } = await onlineFixture(false);
    request.mockResolvedValueOnce(unsupported());
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    await retry();
    await retry();
    expect(paths()).toEqual([policyPath]);
    expect(bridge.suspended).toBe(true);
    await bridge.configure({ retry: true });
    await retry();
    expect(paths()).toContain(ticketPath);
  });

  it.each([RemoteSocketCloseCode.Replaced, RemoteSocketCloseCode.PolicyViolation])('keeps manual recovery for code=%s', async code => {
    const { bridge, paths, socket, retry } = await onlineFixture();
    socket().drop(code);
    await retry();
    expect(bridge.suspended).toBe(true);
    expect(paths()).toEqual([]);
    await bridge.configure({ retry: true });
    await retry();
    expect(paths()).toContain(ticketPath);
  });

  it('does not bypass desktop quota or server hints via an automatic or explicit retry', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    request.mockResolvedValueOnce(policy({ admissionState: RemoteDeviceAdmissionState.QuotaBlocked, retryAfterMs: 75_000 }));
    await retry();
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.QuotaBlocked);
    await bridge.configure({ retry: true });
    vi.setSystemTime(Date.now() + 74_999);
    await bridge.tick();
    expect(paths()).toEqual([policyPath]);
    await retry();
    expect(paths()).toEqual([policyPath, policyPath, ticketPath]);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('a stale tick cannot create a socket after suspension or poison the next ordinary reconnect', async () => {
    const { bridge, paths, socket, retry } = await onlineFixture();
    let release!: () => void, started!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { started = resolve; });
    vi.spyOn(bridge, 'writeSettings').mockImplementationOnce(async () => { started(); await barrier; });
    const old = socket();
    const stale = bridge.tick();
    await ready;
    old.drop(RemoteSocketCloseCode.AuthorizationChanged);
    release();
    await stale;
    expect(socket()).toBeNull();
    expect(paths()).not.toContain(ticketPath);
    await retry();
    socket().hello(2);
    old.drop(RemoteSocketCloseCode.Replaced);
    expect(bridge.state().connected).toBe(true);
    socket().drop(1006);
    await retry();
    socket().hello(3);
    expect(bridge.state().connected).toBe(true);
    expect(paths().filter(path => path === ticketPath)).toHaveLength(2);
  });

  it('a close during a pending tick cannot bypass the service cooldown', async () => {
    const { bridge, paths, socket, retry } = await onlineFixture();
    vi.spyOn(bridge, 'writeSettings').mockImplementationOnce(async () => {
      socket().drop(RemoteSocketCloseCode.TryAgainLater);
    });
    await bridge.tick();
    expect(paths()).toEqual([]);
    await retry();
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
  });

  it.each(['stop', 'disable', 'switch', 'retry', 'remove'])('discards an in-flight policy read on %s', async action => {
    const { bridge, request, paths, socket, retry, switchAccount } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    let finish!: (result: Response) => void, started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    request.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; started(); }));
    const pending = retry();
    await ready;
    await bridge.tick();
    expect(paths()).toEqual([policyPath]);
    if (action === 'stop') bridge.stop();
    if (action === 'switch') switchAccount(null);
    if (action === 'disable') await bridge.configure({ enabled: false });
    if (action === 'retry') await bridge.configure({ retry: true });
    if (action === 'remove') bridge.observeConnection({ deviceId: 'desktop', connectionVersion: '2', connectionState: RemoteDeviceConnectionState.Removed });
    finish(policy({ connectionVersion: '3' }));
    await pending;
    expect(paths()).not.toContain(ticketPath);
    expect(bridge.connectionVersion).not.toBe('3');
    expect(socket()).toBeNull();
  });

  it('backs off 1013 and honors a rate-limited fresh ticket even with a malformed Retry-After', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    bridge.capabilityReconcileAt = Date.now();
    socket().drop(RemoteSocketCloseCode.TryAgainLater);
    expect(bridge.suspended).toBe(false);
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.Reconnecting);
    expect(bridge.deviceCheck).toBeNull();
    request.mockResolvedValueOnce(Response.json({ code: 47011, data: { retryAfterMs: 90_000 } },
      { status: 429, headers: { 'Retry-After': 'bogus' } }));
    await retry();
    expect(paths()).toEqual([ticketPath]);
    expect(bridge.transportRetryAt - Date.now()).toBeGreaterThanOrEqual(90_000);
    vi.setSystemTime(Date.now() + 89_999);
    await bridge.tick();
    expect(paths()).toEqual([ticketPath]);
    await retry();
    expect(paths().filter(path => path === ticketPath)).toHaveLength(2);
    socket().hello(2);
    expect(bridge.state().connected).toBe(true);
  });

  it('respects a rejected WebSocket upgrade deadline even after local writes and manual retry', async () => {
    const { bridge, request, paths, socket, retry } = await onlineFixture();
    socket().drop(RemoteSocketCloseCode.TryAgainLater);
    await retry();
    Object.assign(socket(), { closeDiagnostic: { httpStatus: 429, retryAfterMs: 120_000, reason: RemoteSocketCloseReason.UpgradeRejected } });
    socket().drop(1006);
    request.mockClear();
    await bridge.configure({ retry: true });
    vi.setSystemTime(Date.now() + 119_999);
    await bridge.tick();
    expect(paths()).toEqual([]);
    await retry();
    expect(paths().filter(path => path === ticketPath)).toHaveLength(1);
  });

  it('stops a settings write between its version read and PATCH when authorization is invalidated', async () => {
    const { bridge, request, paths, socket } = await onlineFixture();
    bridge.queueControl(bridge.settings());
    let finish!: (result: Response) => void, started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    request.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; started(); }));
    const pending = bridge.tick();
    await ready;
    expect(paths()[0]).toMatch(/\/settings$/u);
    socket().drop(RemoteSocketCloseCode.AuthorizationChanged);
    finish(reply({ settingsVersion: '2' }));
    await pending;
    expect(request.mock.calls.map(([, , init]) => init.method)).toEqual(['GET']);
    expect(bridge.controls()).toHaveLength(1);
  });
});

describe('device connection management bridge', () => {
  it.each([false, true])('opts the socket into history hints only when negotiated (%s)', async (supported) => {
    const { bridge, store, deps } = fixture();
    store.put('settings:10001:personal', { enabled: true, name: 'Desktop', workspaces: [], settingsVersion: '1' });
    bridge.capabilitySnapshot = { capabilities: supported ? [HistoryProtocol.Capability] : [] };
    const createSocket = vi.fn((_url: string) => ({ addEventListener: vi.fn(), close: vi.fn() }));
    Object.assign(deps, { createSocket });
    vi.spyOn(bridge, 'api').mockResolvedValue({ wsUrl: 'wss://example.com/api/remote/v1/socket?ticket=abc' });
    await bridge.connect();
    expect(createSocket).toHaveBeenCalledOnce();
    const url = new URL(createSocket.mock.calls[0][0]);
    expect(url.searchParams.get('ticket')).toBe('abc');
    expect(url.searchParams.get(HistoryProtocol.CoverageParam)).toBe(supported ? HistoryProtocol.Version : null);
  });

  it('discovers v2 and lists other connections with the local switch off, without opening a socket', async () => {
    const { bridge, store, request } = fixture();
    store.put('settings:10001:personal', { enabled: false, name: 'Desktop', workspaces: [], settingsVersion: '1' });
    const result = await bridge.queryConnections();
    expect(result.supported).toBe(true);
    expect(request.mock.calls.map(([, path]) => path)).toEqual([
      '/api/remote/v1/capabilities', '/api/remote/v2/devices/register', '/api/remote/v2/device-connections',
    ]);
    expect(request.mock.calls[0][2].headers).toMatchObject({ [HistoryProtocol.Header]: HistoryProtocol.Capability });
    expect(request.mock.calls[1][2].headers).not.toHaveProperty(HistoryProtocol.Header);
    expect(request.mock.calls[2][2].headers).toMatchObject({ 'X-Remote-Device-Credential': 'desktop.private-key' });
    expect(bridge.state()).toMatchObject({ enabled: false, connected: false, deviceConnectionManagementSupported: true });
    expect(JSON.stringify(result)).not.toContain('private-key');
  });

  it('uses v1 registration and an explicit unsupported result against old servers', async () => {
    const { bridge, request } = fixture(false);
    expect(await bridge.queryConnections()).toMatchObject({ supported: false, presenceAvailable: false, quota: { onlineSlotsUsed: null } });
    expect(request.mock.calls.map(([, path]) => path)).toEqual(['/api/remote/v1/capabilities', '/api/remote/v1/devices/register']);
  });

  it('keeps GET and explicit resume usable when new connection management admission is disabled', async () => {
    const { bridge, request, removeAtServer } = fixture(false);
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (actor, path, init) => path.endsWith('/capabilities')
      ? new Response(JSON.stringify({ code: 0, data: { enabled: true, protocolVersions: [1], capabilities: [RemoteCapability.SameAccountAccess],
        deviceConnectionPolicy: { version: 2, enabled: false, clusterReady: true } } }))
      : original(actor, path, init));
    removeAtServer(); await bridge.queryConnections();
    expect(bridge.state()).toMatchObject({ deviceConnectionManagementSupported: true, deviceConnectionManagementEnabled: false,
      deviceConnectionManagementClusterReady: true, connectionReason: RemoteConnectionReason.Removed });
    expect(request.mock.calls.some(([, path]) => path === '/api/remote/v1/devices/register')).toBe(true);
    await bridge.resumeCurrentConnection({ requestId: 'resume-disabled', expectedConnectionVersion: '2' });
    expect(bridge.connectionRemoved).toBe(false);
  });

  it('leaves the local preference enabled at quota and never calls business synchronization or command claiming', async () => {
    const { bridge, request } = fixture();
    const sync = vi.spyOn(bridge, 'syncSessions');
    const claim = vi.spyOn(bridge, 'claim');
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ enabled: true, connected: false, connectionReason: RemoteConnectionReason.QuotaBlocked });
    expect(sync).not.toHaveBeenCalled(); expect(claim).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([, path]) => path.endsWith('/connection-tickets'))).toBe(true);
    request.mockClear(); await bridge.tick();
    expect(request).not.toHaveBeenCalled();
  });

  it('persists removal across restart, prevents automatic ticket requests and resumes only through the explicit action', async () => {
    const { bridge, request, deps, removeAtServer } = fixture();
    removeAtServer(); await bridge.queryConnections();
    expect(bridge.state()).toMatchObject({ enabled: true, connectionReason: RemoteConnectionReason.Removed });
    const restarted: any = new RemoteBridge(deps);
    vi.spyOn(restarted, 'schedule').mockImplementation(() => undefined);
    try {
      restarted.accountChanged(); request.mockClear(); await restarted.tick();
      expect(restarted.state().connectionReason).toBe(RemoteConnectionReason.Removed);
      expect(request.mock.calls.some(([, path]) => path.endsWith('/connection-tickets'))).toBe(false);
      await restarted.configure({ retry: true }); await restarted.tick();
      expect(request.mock.calls.some(([, path]) => path.endsWith('/connection/resume'))).toBe(false);
      const result = await restarted.resumeCurrentConnection({ requestId: 'resume-1', expectedConnectionVersion: '2' });
      expect(result.connectionState).toBe(RemoteDeviceConnectionState.Allowed);
      expect(restarted.connectionRemoved).toBe(false);
      expect(request.mock.calls.some(([, path]) => path === '/api/remote/v2/devices/desktop/connection/resume')).toBe(true);
      expect(restarted.state().connected).toBe(false);
    } finally { restarted.stop(); }
  });

  it('keeps the removal version from a rejected write so a delayed allowed snapshot cannot re-enable it', async () => {
    const { bridge, request } = fixture(); await bridge.queryConnections();
    bridge.quotaBlocked = false;
    request.mockRejectedValueOnce(new RemoteApiError(47121, 'Removed', { connectionVersion: '2' }));
    await expect(bridge.api('/connection-tickets', 'POST', {})).rejects.toThrow('Removed');
    bridge.observeConnection({ deviceId: 'desktop', connectionVersion: '1', connectionState: RemoteDeviceConnectionState.Allowed });
    expect(bridge.connectionRemoved).toBe(true); expect(bridge.connectionVersion).toBe('2');
    bridge.observeConnection({ deviceId: 'desktop', connectionVersion: '2', connectionState: RemoteDeviceConnectionState.Allowed });
    expect(bridge.connectionRemoved).toBe(true);
  });

  it('rejects stale list data after switching accounts and clears the previous removal state', async () => {
    const { bridge, request, removeAtServer, switchAccount } = fixture();
    removeAtServer(); await bridge.queryConnections();
    const original = request.getMockImplementation()!;
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    request.mockImplementation(async (actor, path, init) => {
      const response = await original(actor, path, init);
      if (path.endsWith('/device-connections')) await blocked;
      return response;
    });
    const pending = bridge.queryConnections();
    await vi.waitFor(() => expect(request.mock.calls.filter(([, path]) => path.endsWith('/device-connections')).length).toBe(2));
    switchAccount({ userId: '20002', scopeKey: 'personal' }); release();
    await expect(pending).rejects.toThrow('Account changed');
    expect(bridge.state()).toMatchObject({ owner: { userId: '20002' }, name: 'desktop.local', error: undefined });
    expect(bridge.connectionRemoved).toBe(false);
  });

  it('uses only bounded existing-claim receipts while removed, never granting execution permission', async () => {
    const { bridge, store, request, execute, removeAtServer } = fixture();
    removeAtServer(); await bridge.queryConnections(); request.mockClear();
    for (let i = 0; i < 25; i++) store.put(`inbox:${String(i).padStart(2, '0')}`, { owner, targetId: bridge.getSyncTargetId(), command: { commandId: `c${i}`, claimId: 'claim', claimToken: 'claim-token', statusVersion: '2', status: 'received' },
      localSessionId: 'local', remoteSessionId: 'remote', runId: 'run', state: 'unknown', result: null } as InboxEntry);
    await bridge.reconcilePaused();
    expect(request).toHaveBeenCalledTimes(20);
    for (const [, path, init] of request.mock.calls) {
      expect(path).toMatch(/\/commands\/c\d+\/reconcile$/u);
      expect(JSON.parse(String(init.body))).toMatchObject({ mode: 'recovery', requestExecutionPermit: false, claimId: 'claim' });
    }
    expect(execute).not.toHaveBeenCalled();
    request.mockClear(); await bridge.reconcilePaused(); expect(request).toHaveBeenCalledTimes(5);
  });

  it('refreshes a stale receipt version from a scoped conflict without requesting an execution permit', async () => {
    const { bridge, store, request, removeAtServer } = fixture();
    removeAtServer(); await bridge.queryConnections();
    store.put('inbox:receipt', { owner, targetId: bridge.getSyncTargetId(), command: { commandId: 'receipt', claimId: 'claim', claimToken: 'claim-token', statusVersion: '2', status: 'received' },
      localSessionId: 'local', remoteSessionId: 'remote', runId: 'run', state: 'unknown', result: null } as InboxEntry);
    request.mockRejectedValueOnce(new RemoteApiError(47024, 'Conflict', { currentCommand: {
      commandId: 'receipt', sessionId: 'remote', runId: 'run', status: 'reconciling', statusVersion: '3' } }));
    await bridge.reconcilePaused();
    expect(store.get<InboxEntry>('inbox:receipt')?.command.statusVersion).toBe('3');
    request.mockClear(); await bridge.reconcilePaused();
    expect(JSON.parse(String(request.mock.calls[0][2].body))).toMatchObject({ expectedStatusVersion: '3', requestExecutionPermit: false });
  });

  it('does not disconnect a healthy socket when management listing is temporarily unavailable', async () => {
    const { bridge, request } = fixture();
    await bridge.queryConnections(); bridge.generation = '1'; bridge.quotaBlocked = false;
    request.mockRejectedValueOnce(new Error('offline'));
    await expect(bridge.queryConnections()).rejects.toThrow('offline');
    expect(bridge.generation).toBe('1');
  });

  it('blocks a dispatch if removal arrives while its received ACK is in flight', async () => {
    const { bridge, request, execute } = fixture();
    await bridge.queryConnections(); bridge.generation = '1'; bridge.quotaBlocked = false;
    const entry = { owner, targetId: bridge.getSyncTargetId(), command: { commandId: 'command', claimId: 'claim', claimToken: 'token', claimUntil: new Date(Date.now() + 20000).toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(), statusVersion: '2', status: 'claimed' },
      localSessionId: 'local', remoteSessionId: 'remote', runId: 'run', state: 'prepared', result: null } as InboxEntry;
    request.mockImplementationOnce(async () => {
      bridge.observeConnection({ deviceId: 'desktop', connectionVersion: '2', connectionState: RemoteDeviceConnectionState.Removed });
      return new Response(JSON.stringify({ code: 0, data: { status: 'received', statusVersion: '3' } }));
    });
    await bridge.applyEntry(entry, '1'); expect(execute).not.toHaveBeenCalled();
  });
});


it('requires explicit retirement recovery, uses the persisted replacement and preserves local preferences', async () => {
  const f = fixture(); await f.bridge.queryConnections();
  const original = { ...f.deps.identity };
  let identity = original;
  const replace = vi.fn(() => { identity = { ...original, installationId: 'replacement-install', deviceKey: 'replacement-key', registrationScope: 'replacement-install' } as typeof original; return identity; });
  f.bridge.deps.registrationIdentities = { get: () => identity, replace };
  await expect(f.bridge.configure({ reregister: true })).rejects.toThrow('unavailable');
  expect(replace).not.toHaveBeenCalled();
  f.bridge.recordConnectionFailure(new RemoteApiError(47023, 'retired'));
  await f.bridge.configure({ retry: true });
  expect(replace).not.toHaveBeenCalled();
  const previousTarget = f.bridge.targetId;
  f.store.put(`settings:${previousTarget}:10001:personal`, { name: 'My computer', enabled: true,
    workspaces: [{ workspaceId: 'work', name: 'Work', path: '/private/tmp', available: true }], settingsVersion: '9' });
  f.bridge.recordConnectionFailure(new RemoteApiError(47023, 'retired'));
  const originalRequest = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (actor, path, init) => path.endsWith('/devices/register')
    ? new Response(JSON.stringify({ code: 0, data: { deviceId: 'replacement', ...owner, metadataVersion: '1' } }))
    : originalRequest(actor, path, init));
  await f.bridge.configure({ reregister: true });
  await expect(f.bridge.configure({ reregister: true })).rejects.toThrow('unavailable');
  await f.bridge.ensureRegistration();
  expect(replace).toHaveBeenCalledTimes(1);
  expect(f.deps.identity).toEqual(original);
  expect(f.bridge.state()).toMatchObject({ deviceId: 'replacement', name: 'My computer', enabled: true,
    workspaces: [{ workspaceId: 'work', name: 'Work', available: true }] });
  const registration = f.request.mock.calls.filter(([, path]) => path.endsWith('/devices/register')).at(-1)!;
  expect(JSON.parse(String(registration[2].body))).toMatchObject({ installationId: 'replacement-install', deviceKey: 'replacement-key' });
  expect(f.bridge.targetId).not.toBe(previousTarget);
  expect(f.bridge.isEntryCurrent({ targetId: previousTarget, owner, command: { commandId: 'old' } })).toBe(false);
  f.request.mockClear(); await f.bridge.api('/settings', 'GET');
  expect(f.request.mock.calls[0][2].headers).toMatchObject({ 'X-Remote-Device-Credential': 'replacement.replacement-key' });
});


it('does not mark this desktop retired when removing another retired desktop fails', async () => {
  const f = fixture(); await f.bridge.queryConnections();
  f.request.mockRejectedValueOnce(new RemoteApiError(47023, 'other desktop retired'));
  await expect(f.bridge.api('/devices/other/connection/remove', 'POST', {}, true, 2)).rejects.toThrow('other desktop retired');
  expect(f.bridge.state().errorCode).not.toBe(47023);
});

it('recognizes retirement during management reads with the local connection disabled', async () => {
  const f = fixture(); await f.bridge.queryConnections();
  await f.bridge.configure({ enabled: false });
  f.request.mockRejectedValueOnce(new RemoteApiError(47023, 'retired'));
  await expect(f.bridge.queryConnections()).rejects.toThrow('retired');
  expect(f.bridge.state()).toMatchObject({ enabled: false, errorCode: 47023 });
});


it('reuses recovery credentials across restart and service aliases after a lost registration response', async () => {
  const f = fixture(true, true); await f.bridge.queryConnections();
  const identities = new Map<string, typeof f.deps.identity>();
  const get = vi.fn((_actor: RemoteOwner, scope: string) => identities.get(scope) ?? f.deps.identity);
  const replace = vi.fn((_actor: RemoteOwner, scope: string) => {
    const value = { ...f.deps.identity, installationId: 'new-install', deviceKey: 'new-key', registrationScope: 'new-install' };
    identities.set(scope, value); return value;
  });
  f.bridge.deps.registrationIdentities = { get, replace };
  f.bridge.recordConnectionFailure(new RemoteApiError(47023, 'retired'));
  await f.bridge.configure({ reregister: true });
  const request = f.request.getMockImplementation()!;
  let loseResponse = true;
  f.request.mockImplementation(async (actor, path, init) => {
    if (!path.endsWith('/devices/register')) return request(actor, path, init);
    if (loseResponse) { loseResponse = false; throw new Error('Response lost'); }
    return new Response(JSON.stringify({ code: 0, data: { deviceId: 'new-desktop', ...owner, metadataVersion: '1',
      syncTarget: { version: RemoteSyncTarget.Version, dataSpaceId: 'space', dataGeneration: '1' } } }));
  });
  await expect(f.bridge.ensureRegistration()).rejects.toThrow('Response lost');
  const restarted: any = new RemoteBridge(f.bridge.deps);
  vi.spyOn(restarted, 'schedule').mockImplementation(() => undefined);
  try {
    restarted.accountChanged(); await restarted.ensureRegistration();
    expect(restarted.state().deviceId).toBe('new-desktop');
    const target = restarted.targetId;
    f.deps.getApiBaseUrl = () => 'https://alias.example.com';
    restarted.accountChanged(); await restarted.ensureRegistration();
    expect(restarted.targetId).toBe(target);
    expect(replace).toHaveBeenCalledTimes(1);
    const requests = f.request.mock.calls.filter(([, path]) => path.endsWith('/devices/register')).slice(1);
    expect(requests).toHaveLength(3);
    for (const [, , init] of requests) expect(JSON.parse(String(init.body))).toMatchObject({ installationId: 'new-install', deviceKey: 'new-key' });
  } finally { restarted.stop(); }
});


it('retains settings when the old registration is rejected before the target is restored on restart', async () => {
  const f = fixture(); await f.bridge.queryConnections();
  const settings = { enabled: false, name: 'Saved before restart', workspaces: [
    { workspaceId: 'work', name: 'Workspace', path: '/private/tmp', available: true }], settingsVersion: '8' };
  f.store.put(`settings:${f.bridge.targetId}:10001:personal`, settings);
  let identity = f.deps.identity;
  f.bridge.deps.registrationIdentities = { get: () => identity, replace: () => {
    identity = { ...identity, installationId: 'new-install', deviceKey: 'new-key', registrationScope: 'new-install' } as typeof identity;
    return identity;
  } };
  const request = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (actor, path, init) => {
    if (!path.endsWith('/devices/register')) return request(actor, path, init);
    if (identity.installationId === 'installation') throw new RemoteApiError(47023, 'retired');
    return new Response(JSON.stringify({ code: 0, data: { deviceId: 'new-desktop', ...owner, metadataVersion: '1' } }));
  });
  const restarted: any = new RemoteBridge(f.bridge.deps);
  vi.spyOn(restarted, 'schedule').mockImplementation(() => undefined);
  try {
    restarted.accountChanged(); await expect(restarted.queryConnections()).rejects.toThrow('retired');
    expect(restarted.targetId).toBeNull();
    await restarted.configure({ reregister: true }); await restarted.ensureRegistration();
    expect(restarted.state()).toMatchObject({ name: settings.name, enabled: false, workspaces: [{ workspaceId: 'work' }] });
  } finally { restarted.stop(); }
});

it('does not register or activate a target from queryConnections before local security evidence is available', async () => {
  const f = fixture();
  (f.deps as any).security = {
    available: vi.fn().mockRejectedValue(new RemoteSecurityJournalError('Core database health is unknown')),
    commit: vi.fn(),
  };
  await expect(f.bridge.queryConnections()).rejects.toThrow('Core database health is unknown');
  expect(f.request).not.toHaveBeenCalled();
  expect(f.bridge.targetId).toBeNull();
});
