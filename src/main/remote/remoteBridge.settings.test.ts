import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentId } from '../../shared/agent/constants';
import { RemoteAgentSettings } from '../../shared/remote/agentSettings';
import { REMOTE_PROTOCOL_VERSION, RemoteCapability, RemoteConnectionReason, RemoteConnectionStatus, RemoteHistoryRestore, RemoteSyncStatus } from '../../shared/remote/constants';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { RemoteReplyCapability, RemoteReplyModelLabelCapability } from '../../shared/remote/reply';
import { resumeMobileRemoteOnWake } from '../libs/mobileRemoteStartup';
import { remoteWorkspaceProbe, WorkspaceProbeError, WorkspaceProbeErrorCode } from './defaultWorkspace';
import { RemoteApiError, RemoteBridge } from './remoteBridge';
import { disableIntentKey, disableRemoteBeforeInitialization, readRemoteDisableIntent } from './remoteDisableIntent';
import { collectRemoteDisplayHealth, RemoteDisplayHealthStatus } from './remoteDisplayHealth';
import { RemotePublicationKind } from './remotePublicationOrigins';
import { RemoteSecurityJournalError } from './remoteSecurityJournal';
import { readRemoteStartupPreference } from './remoteStartupPreference';
import { RemoteStore } from './remoteStore';
import { RemoteSyncTargetStore } from './remoteSyncTargetStore';

const disposables: Array<() => void> = [];
const firstOwner = { userId: '10001', scopeKey: 'personal' };
function fixture(registered = true) {
  const directory = mkdtempSync(join(tmpdir(), 'remote-settings-'));
  disposables.push(() => rmSync(directory, { recursive: true, force: true }));
  const db = new Database(join(directory, 'core.sqlite'));
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db);
  let owner: typeof firstOwner | null = firstOwner;
  let supportsAutomaticAccess = true;
  let settingsVersion = 1;
  let metadataVersion = 1;
  const changed = vi.fn();
  const accountChanged = vi.fn();
  const request = vi.fn(async (_owner, pathname, init) => {
    let data: unknown;
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (pathname.endsWith('/capabilities')) data = { enabled: true, protocolVersions: [REMOTE_PROTOCOL_VERSION], capabilities: supportsAutomaticAccess ? [RemoteCapability.SameAccountAccess] : [] };
    else if (pathname.endsWith('/devices/register')) data = { deviceId: 'desktop', ...owner, metadataVersion: String(metadataVersion) };
    else if (pathname.endsWith('/settings')) data = { settingsVersion: String(init.method === 'PATCH' ? ++settingsVersion : settingsVersion) };
    else if (pathname.endsWith('/metadata')) {
      if (body.expectedMetadataVersion !== String(metadataVersion)) return new Response(JSON.stringify({ code: 47020, message: 'conflict', data: { currentMetadataVersion: String(metadataVersion) } }), { status: 409 });
      data = { metadataVersion: String(++metadataVersion) };
    } else if (pathname.endsWith('/connection-tickets')) data = { wsUrl: 'wss://example.com/api/remote/v1/ws?ticket=test' };
    else if (pathname.includes('/commands?')) data = { items: [], nextCursor: null };
    else if (pathname.endsWith('/commands/claim')) data = { items: [] };
    else throw new Error(`Unexpected request ${pathname}`);
    return new Response(JSON.stringify({ code: 0, data }));
  });
  const deps = { store, identity: { installationId: 'instance', deviceKey: 'key', databaseId: 'db' },
    runSessionTransaction: <T>(operation: () => T) => store.transaction(operation),
    getOwner: () => owner, getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.com', request,
    metadata: { name: 'host.local', hostName: 'host.local', instanceLabel: 'default', platform: 'macos', appVersion: '1' },
    getDefaultWorkspace: undefined as undefined | (() => { path: string; name: string; available?: boolean } | Promise<{ path: string; name: string; available?: boolean }>),
    onStateChange: changed, onAccountChange: accountChanged, prepare: vi.fn(), execute: vi.fn(),
  };
  const bridge: any = new RemoteBridge(deps);
  vi.spyOn(bridge.displaySnapshot, 'read').mockReturnValue(null);
  bridge.owner = owner;
  if (registered) { bridge.registration = { deviceId: 'desktop', ...owner, metadataVersion: '1' }; bridge.sameAccountAccess = true; }
  vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
  disposables.push(() => { bridge.stop(); db.close(); });
  return { bridge, store, request, deps, changed, accountChanged,
    switchOwner: (next: typeof owner) => { owner = next; bridge.accountChanged(); },
    legacyServer: () => { supportsAutomaticAccess = false; }, metadataConflict: () => { metadataVersion = 4; },
  };
}
// Sample explicitly at the worker boundary; state() must remain a memory-only read.
function refreshDisplay(bridge: any): void {
  const key = bridge.displayKey();
  expect(key).not.toBeNull();
  const snapshot = collectRemoteDisplayHealth(bridge.displayInput());
  expect(snapshot.status).toBe(RemoteDisplayHealthStatus.Known);
  vi.spyOn(bridge.displaySnapshot, 'read').mockImplementation(candidate => candidate === key ? snapshot : null);
}
const settingsPatches = (request: ReturnType<typeof vi.fn>) => request.mock.calls
  .filter(([, pathname, init]) => pathname.endsWith('/settings') && init.method === 'PATCH')
  .map(([, , init]) => JSON.parse(String(init.body)));
afterEach(() => { for (const dispose of disposables.splice(0).reverse()) dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('remote settings persistence', () => {
  it('invalidates the entire binding before classifying missing settings on a different target', async () => {
    const { bridge, deps } = fixture();
    const syncTarget = { version: 1, dataSpaceId: 'space-a', dataGeneration: '1' };
    bridge.registration.syncTarget = syncTarget;
    const base = { enabled: true, protocolVersions: [REMOTE_PROTOCOL_VERSION], syncTarget };
    await bridge.refreshCapabilities({ ...base, capabilities: [RemoteCapability.SameAccountAccess, RemoteAgentSettings.Capability] });
    await expect(bridge.refreshCapabilities({ ...base, syncTarget: { ...syncTarget, dataGeneration: '2' },
      capabilities: [] })).rejects.toThrow('Remote data identity changed');
    expect(bridge.registration).toBeNull();
    expect(bridge.capabilitySnapshot).toBeNull();
    expect(bridge.discoveredTarget).toBeNull();
    expect(deps.execute).not.toHaveBeenCalled();
  });

  it('coalesces capability discovery and allows a new request after failure', async () => {
    const { bridge, request } = fixture(false);
    request.mockRejectedValueOnce(new Error('unavailable'));
    const results = await Promise.allSettled([bridge.refreshCapabilities(), bridge.refreshCapabilities()]);
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(request).toHaveBeenCalledTimes(1);
    await bridge.refreshCapabilities();
    expect(request).toHaveBeenCalledTimes(2);
    expect(bridge.capabilitiesKnown).toBe(true);
  });

  it('discards a confirmed snapshot while availability is pending across an account switch', async () => {
    const { bridge, switchOwner, request } = fixture(false);
    await bridge.refreshCapabilities();
    const replay = bridge.refreshCapabilities(bridge.capabilitySnapshot);
    switchOwner({ userId: '20002', scopeKey: 'team:20' });
    expect(bridge.capabilitySnapshot).toBeNull();
    await expect(replay).rejects.toThrow(/account changed/i);
    expect(bridge.capabilitiesKnown).toBe(false);
    expect(bridge.sameAccountAccess).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('cannot replay an older declaration over a fresh response for the same account', async () => {
    const { bridge } = fixture(false);
    await bridge.refreshCapabilities();
    const old = bridge.capabilitySnapshot;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    bridge.agentSettings = { refreshAvailability: vi.fn().mockReturnValueOnce(pending),
      configure: vi.fn(), available: () => false, fence: vi.fn() };
    const replay = bridge.refreshCapabilities(old);
    const current = { ...old, capabilities: [...old.capabilities, RemoteAgentSettings.Capability] };
    vi.spyOn(bridge, 'api').mockResolvedValueOnce(current);
    await bridge.refreshCapabilities();
    release();
    await replay;
    expect(bridge.capabilitySnapshot).toBe(current);
  });

  it.each([false, true])('negotiates reply model labels without sending a server-only capability in device writes (registered: %s)', async registered => {
    const f = fixture(registered);
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (actor, pathname, init) => {
      if (pathname.endsWith('/capabilities')) return new Response(JSON.stringify({ code: 0, data: {
        enabled: true, protocolVersions: [REMOTE_PROTOCOL_VERSION], projectionVersions: [1, 4],
        capabilities: [RemoteCapability.SameAccountAccess, RemoteReplyCapability, RemoteReplyModelLabelCapability],
      } }));
      const body = init.body ? JSON.parse(String(init.body)) : null;
      // The device declaration contract intentionally excludes this optional reply-field capability.
      if ((pathname.endsWith('/devices/register') || pathname.endsWith('/settings'))
        && body?.capabilities?.includes(RemoteReplyModelLabelCapability)) {
        return new Response(JSON.stringify({ code: 47019, message: 'Invalid capability', data: { reason: 'INVALID_REMOTE_REQUEST' } }), { status: 400 });
      }
      return original(actor, pathname, init);
    });
    if (registered) await f.bridge.refreshCapabilities();
    await expect(f.bridge.ensureRegistration()).resolves.toBeUndefined();
    await f.bridge.configure({ enabled: true });
    await expect(f.bridge.writeSettings()).resolves.toBeUndefined();
    expect(f.bridge.replyModelLabelSupported).toBe(true);
    const writes = f.request.mock.calls.filter(([, pathname, init]) => pathname.endsWith('/devices/register')
      || pathname.endsWith('/settings') && init.method === 'PATCH');
    expect(writes).toHaveLength(registered ? 1 : 2);
    for (const [, , init] of writes) {
      const declared = JSON.parse(String(init.body)).capabilities;
      expect(declared).toContain(RemoteReplyCapability);
      expect(declared).not.toContain(RemoteReplyModelLabelCapability);
    }
    expect(f.bridge.controls()).toEqual([]);
  });

  it('consumes a matching enabled declaration without rotating auth but always delivers disable', async () => {
    const f = fixture();
    await f.bridge.configure({ enabled: true });
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (actor, pathname, init) => {
      if (pathname.endsWith('/settings') && init.method !== 'PATCH') {
        const next = f.bridge.controls()[0];
        return new Response(JSON.stringify({ code: 0, data: { remoteEnabled: next.enabled, settingsVersion: '7',
          protocolVersion: REMOTE_PROTOCOL_VERSION, workspaces: next.workspaces,
          capabilities: [...f.bridge.advertisedCapabilities(next.createSessionAvailable)].reverse() } }));
      }
      return original(actor, pathname, init);
    });
    f.bridge.generation = '9';
    await f.bridge.writeSettings();
    expect(f.bridge.controls()).toEqual([]);
    expect(f.bridge.settings().settingsVersion).toBe('7');
    expect(settingsPatches(f.request)).toEqual([]);
    expect(f.bridge.generation).toBe('9');
    await f.bridge.configure({ enabled: false });
    await f.bridge.writeSettings();
    expect(settingsPatches(f.request)).toMatchObject([{ expectedSettingsVersion: '7', remoteEnabled: false }]);
    expect(f.bridge.generation).toBeNull();
  });

  it('re-reads after a settings CAS conflict, retaining extensions and the existing socket when a peer already converged', async () => {
    const { bridge, request } = fixture();
    await bridge.configure({ enabled: true });
    bridge.generation = '5';
    const capabilities = [...bridge.advertisedCapabilities(), 'future_extension'];
    const read = (version: string, values: string[]) => new Response(JSON.stringify({ code: 0, data: {
      remoteEnabled: true, protocolVersion: REMOTE_PROTOCOL_VERSION, settingsVersion: version,
      workspaces: bridge.controls()[0].workspaces, capabilities: values,
    } }));
    request.mockResolvedValueOnce(read('2', ['future_extension']))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 47026, data: { currentSettingsVersion: '3' } }), { status: 409 }))
      .mockResolvedValueOnce(read('3', capabilities));
    await bridge.writeSettings();
    expect(settingsPatches(request)).toMatchObject([{ expectedSettingsVersion: '2', capabilities }]);
    expect(bridge.controls()).toEqual([]);
    expect(bridge.generation).toBe('5');
    expect(bridge.settings().settingsVersion).toBe('3');
  });
  it('keeps an unresolved settings intent on a second conflict without spinning', async () => {
    const { bridge, request } = fixture();
    await bridge.configure({ enabled: true });
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (actor, path, init) => init.method === 'PATCH'
      ? new Response(JSON.stringify({ code: 47026 }), { status: 409 }) : original(actor, path, init));
    await expect(bridge.writeSettings()).rejects.toMatchObject({ code: 47026 });
    expect(settingsPatches(request)).toHaveLength(2);
    expect(bridge.controls()).toHaveLength(1);
  });
  it('republishes the capability declaration when the service record drifted, then checks again only after the interval', async () => {
    const f = fixture(true);
    const original = f.request.getMockImplementation()!;
    let stored: string[] = [];
    f.request.mockImplementation(async (actor, pathname, init) => {
      if (pathname.endsWith('/settings') && init.method !== 'PATCH') return new Response(JSON.stringify({ code: 0, data: { settingsVersion: '1', capabilities: stored } }));
      if (pathname.endsWith('/settings')) stored = JSON.parse(String(init.body)).capabilities;
      return original(actor, pathname, init);
    });
    await f.bridge.refreshCapabilities();
    await f.bridge.writeSettings();
    const patches = settingsPatches(f.request);
    expect(patches).toHaveLength(1);
    expect(patches[0].capabilities).toContain('session.read');
    expect(patches[0]).not.toHaveProperty('remoteEnabled');
    expect(patches[0]).not.toHaveProperty('workspaces');
    expect(f.bridge.controls()).toEqual([]);
    const requests = f.request.mock.calls.length;
    await f.bridge.writeSettings();
    expect(f.request.mock.calls.length).toBe(requests);
    f.bridge.capabilityReconcileAt = 0;
    await f.bridge.writeSettings();
    expect(settingsPatches(f.request)).toHaveLength(1);
  });

  it.each([429, 500, 503])('makes only one early declaration recheck after HTTP %s, without dispatch or blind writes', async status => {
    const { bridge, request, deps } = fixture();
    await bridge.refreshCapabilities();
    const clock = vi.spyOn(Date, 'now');
    const start = Date.now();
    const reads = () => request.mock.calls.filter(([, path]) => path.endsWith('/settings')).length;
    const unavailable = () => new Response(JSON.stringify({ code: status === 429 ? 47011 : status,
      data: { retryable: true, retryAfterMs: 40_000 } }), { status, headers: { 'Retry-After': '60' } });
    request.mockImplementationOnce(async () => unavailable()).mockImplementationOnce(async () => unavailable());
    try {
      clock.mockReturnValue(start);
      await bridge.writeSettings();
      clock.mockReturnValue(start + 59_999);
      await bridge.writeSettings();
      expect(reads()).toBe(1);
      clock.mockReturnValue(start + 60_000);
      await Promise.all([bridge.writeSettings(), bridge.writeSettings()]);
      expect(reads()).toBe(2);
      clock.mockReturnValue(start + 120_000);
      await bridge.writeSettings();
      expect(reads()).toBe(2);
      clock.mockReturnValue(start + 360_000);
      await bridge.writeSettings();
      expect(reads()).toBe(3);
      expect(settingsPatches(request)).toEqual([]);
      expect(deps.execute).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });

  it('defaults to enabled without overriding an explicit disabled preference', () => {
    const { bridge, store, switchOwner } = fixture();
    expect(bridge.state()).toMatchObject({ enabled: true, name: 'host.local' });
    store.put('settings:10001:personal', { enabled: false, name: 'Custom', workspaces: [], settingsVersion: '1' });
    bridge.settings(); // The initialization/write path hydrates the local settings cache.
    expect(bridge.state()).toMatchObject({ enabled: false, name: 'Custom' });
    switchOwner(null);
    expect(bridge.state()).toMatchObject({ enabled: false, owner: null, connectionReason: RemoteConnectionReason.SignedOut, name: 'host.local' });
    switchOwner(firstOwner);
    refreshDisplay(bridge);
    expect(bridge.state()).toMatchObject({ enabled: false, name: 'Custom' });
  });
  it('stays disabled without login and only enables the default after an account is available', async () => {
    const { bridge, store, switchOwner, request } = fixture();
    switchOwner(null);
    await expect(bridge.configure({ enabled: true })).rejects.toThrow('Sign in');
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ enabled: false, connected: false, owner: null });
    expect(store.get('settings:undefined:undefined')).toBeNull();
    expect(request).not.toHaveBeenCalled();
    switchOwner(firstOwner);
    expect(bridge.state()).toMatchObject({ enabled: true, owner: firstOwner });
  });
  it('saves while offline and replays disable before a subsequent enable after restart', async () => {
    const { bridge, store, request, deps } = fixture();
    request.mockRejectedValueOnce(new Error('offline'));
    await expect(bridge.configure({ enabled: false })).resolves.toMatchObject({ enabled: false, settingsSyncStatus: RemoteSyncStatus.Pending });
    await expect(bridge.configure({ enabled: true })).resolves.toMatchObject({ enabled: true, settingsSyncStatus: RemoteSyncStatus.Pending });
    expect(request).not.toHaveBeenCalled();
    await expect(bridge.writeSettings()).rejects.toThrow('offline');
    const restarted: any = new RemoteBridge(deps);
    restarted.owner = firstOwner; restarted.registration = { deviceId: 'desktop', ...firstOwner, metadataVersion: '1' }; restarted.sameAccountAccess = true;
    vi.spyOn(restarted, 'schedule').mockImplementation(() => undefined);
    try {
      await restarted.writeSettings();
      expect(settingsPatches(request).map(body => body.remoteEnabled)).toEqual([false, true]);
      expect(store.get('controlQueue:10001:personal')).toEqual([]);
      refreshDisplay(restarted);
      expect(restarted.state().settingsSyncStatus).toBe(RemoteSyncStatus.Synced);
    } finally { restarted.stop(); }
  });
  it('flushes a saved disable even while the local feature is off', async () => {
    const { bridge, request } = fixture();
    await bridge.configure({ enabled: false });
    await bridge.tick();
    expect(settingsPatches(request).map(body => body.remoteEnabled)).toEqual([false]);
    refreshDisplay(bridge);
    expect(bridge.state()).toMatchObject({ enabled: false, connected: false, settingsSyncStatus: RemoteSyncStatus.Synced });
    expect(request.mock.calls.some(([, pathname]) => pathname.endsWith('/connection-tickets'))).toBe(false);
  });
  it('renames with metadata-only CAS and retries against the current version', async () => {
    const { bridge, request, metadataConflict } = fixture(); metadataConflict();
    await bridge.configure({ name: '  Work computer  ' });
    expect(bridge.state()).toMatchObject({ name: 'Work computer', nameSyncStatus: RemoteSyncStatus.Pending });
    await bridge.writeSettings();
    expect(settingsPatches(request)).toHaveLength(0);
    // The periodic capability check is a bodiless GET; only the metadata writes are under test here.
    const updates = request.mock.calls.filter(([, , init]) => init?.body !== undefined).map(([, , init]) => JSON.parse(String(init.body)));
    expect(updates).toEqual([{ name: 'Work computer', expectedMetadataVersion: '1' }, { name: 'Work computer', expectedMetadataVersion: '4' }]);
    refreshDisplay(bridge);
    expect(bridge.state().nameSyncStatus).toBe(RemoteSyncStatus.Synced);
  });
  it('rejects invalid names without changing the saved name', async () => {
    const { bridge } = fixture();
    for (const name of ['', '  ', 'x'.repeat(101), 'unsafe\nname', 'valid\n', '\tvalid', 'invalid\u0085name']) await expect(bridge.configure({ name })).rejects.toThrow('Invalid device name');
    expect(bridge.state().name).toBe('host.local');
  });
  it('does not lose a control change received while a synchronization tick is running', async () => {
    const { bridge } = fixture();
    bridge.schedule.mockRestore(); bridge.running = true;
    await bridge.configure({ enabled: false });
    expect(bridge.tickRequested).toBe(true);
    expect(bridge.timer).toBeNull();
    bridge.running = false;
    const schedule = vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
    await bridge.tick();
    expect(schedule).toHaveBeenLastCalledWith(0);
    expect(bridge.tickRequested).toBe(false);
  });
  it('does not spin its retry loop while signed out', async () => {
    const { bridge, switchOwner } = fixture(); switchOwner(null);
    bridge.schedule.mockClear(); await bridge.tick();
    expect(bridge.schedule).toHaveBeenCalledTimes(1);
    expect(bridge.schedule.mock.calls[0][0]).toBeGreaterThanOrEqual(5000);
  });
  it('isolates account settings and immediately clears stale status and pending requests', async () => {
    const { bridge, switchOwner, accountChanged, changed } = fixture();
    await bridge.configure({ name: 'Private computer', enabled: false });
    bridge.error = 'previous error'; bridge.errorCode = 47013; bridge.accesses = [{ requestId: 'private' }];
    switchOwner({ userId: '20002', scopeKey: 'team:20' });
    expect(bridge.state()).toMatchObject({ name: 'host.local', enabled: true, connected: false, error: undefined, errorCode: undefined, accessRequests: [], settingsSyncStatus: RemoteSyncStatus.Pending });
    expect(accountChanged).toHaveBeenCalledWith(firstOwner, { userId: '20002', scopeKey: 'team:20' });
    expect(changed).toHaveBeenCalled();
    switchOwner(firstOwner);
    refreshDisplay(bridge);
    expect(bridge.state()).toMatchObject({ name: 'Private computer', enabled: false, settingsSyncStatus: RemoteSyncStatus.Pending });
  });
});

describe('rollout and automatic workspace', () => {
  it.each([false, true])('fences registration delayed on local I/O across stop (immediate restart: %s)', async restart => {
    const { bridge, request, deps } = fixture(false);
    let entered!: () => void;
    let finish!: (directory: { path: string; name: string }) => void;
    const scanning = new Promise<void>(resolve => { entered = resolve; });
    const oldDirectory = new Promise<{ path: string; name: string }>(resolve => { finish = resolve; });
    deps.getDefaultWorkspace = vi.fn().mockImplementationOnce(() => { entered(); return oldDirectory; })
      .mockResolvedValue({ path: '/current', name: 'Current' });
    const first = bridge.ensureRegistration();
    await scanning;
    if (restart) {
      bridge.stop();
      bridge.start();
      await bridge.ensureRegistration();
    } else {
      // An unresponsive directory lookup cannot hold restore or app exit open.
      await bridge.dispose();
      bridge.start();
    }
    finish({ path: '/stale', name: 'Stale' });
    await expect(first).rejects.toThrow();
    expect(request.mock.calls.filter(([, url]) => url.endsWith('/devices/register'))).toHaveLength(restart ? 1 : 0);
    expect(bridge.state().workspaces.some((workspace: { name: string }) => workspace.name === 'Stale')).toBe(false);
  });

  it('does not activate a registration that returned before a cancelled projection drain', async () => {
    const { bridge, store } = fixture(false);
    let entered!: () => void, release!: () => void;
    const draining = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(store, 'pauseSyncTargetProjection').mockImplementationOnce(() => { entered(); return pending; });
    const first = bridge.ensureRegistration();
    await draining;
    bridge.stop();
    bridge.start();
    release();
    await expect(first).rejects.toThrow();
    expect(bridge.getSyncTargetId()).toBeNull();
    expect(bridge.targets.active(firstOwner)).toBeNull();
    await bridge.ensureRegistration();
    expect(bridge.targets.active(firstOwner)).not.toBeNull();
  });

  it('blocks access in memory and marks the disable unsaved until SQLite accepts the write', async () => {
    const { bridge, store } = fixture();
    const write = vi.spyOn(store, 'put').mockImplementationOnce(() => { throw new Error('DB busy'); });
    await expect(bridge.configure({ enabled: false })).rejects.toThrow('DB busy');
    expect(bridge.state()).toMatchObject({ enabled: false, connected: false, localDisableUnsaved: true });
    write.mockRestore();
    const saved = await bridge.configure({ enabled: false });
    expect(saved.enabled).toBe(false);
    expect(saved.localDisableUnsaved).toBeUndefined();
  });
  it('persists a local disable before secure storage opens without creating a device on a fresh profile', async () => {
    const { bridge, store, request, deps } = fixture(false);
    const route = deps.getApiBaseUrl();
    disableRemoteBeforeInitialization(store, firstOwner, route);
    expect(readRemoteStartupPreference(store, firstOwner, route)).toBe(false);
    expect(readRemoteDisableIntent(store, firstOwner, route)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    await bridge.configure({ enabled: true });
    await bridge.ensureRegistration();
    await bridge.writeSettings();
    disableRemoteBeforeInitialization(store, firstOwner, route);
    const key = disableIntentKey(firstOwner, route);
    const intent = store.get(key);
    disableRemoteBeforeInitialization(store, firstOwner, route);
    expect(store.get(key)).toEqual(intent);
    store.remove(key);
    expect(readRemoteDisableIntent(store, firstOwner, route)?.targetId).toBe(bridge.getSyncTargetId());
    expect(readRemoteDisableIntent(store, firstOwner, route + '/other')).toBeNull();
  });
  it('keeps a removed workspace unavailable while the directory remains accessible', async () => {
    const { bridge, deps } = fixture();
    const root = mkdtempSync(join(tmpdir(), 'remote-revoked-'));
    disposables.push(() => rmSync(root, { recursive: true }));
    deps.getDefaultWorkspace = () => ({ path: root, name: 'Revoked' });
    await bridge.ensureDefaultWorkspace();
    const [workspace] = bridge.state().workspaces;
    await bridge.configure({ removeWorkspaceId: workspace.workspaceId });
    await bridge.ensureDefaultWorkspace();
    expect(bridge.state().workspaces[0]).toEqual({ ...workspace, available: false });
    await bridge.configure({ workspace: { name: 'Revoked', path: root } });
    await bridge.ensureDefaultWorkspace();
    expect(bridge.state().workspaces[0]).toEqual({ ...workspace, available: true });
  });
  it('uses an old-server pending disable saved only under its verified target key', async () => {
    const { bridge, deps, store, legacyServer } = fixture(false);
    await bridge.ensureRegistration();
    await bridge.writeSettings();
    await bridge.configure({ enabled: false });
    expect(readRemoteDisableIntent(store, firstOwner, deps.getApiBaseUrl())?.targetId).toBe(bridge.getSyncTargetId());
    bridge.stop();
    legacyServer();
    deps.request.mockClear();
    const restarted = new RemoteBridge(deps);
    const runtime = restarted as unknown as { tick(): Promise<void>; schedule(): void };
    vi.spyOn(runtime, 'schedule').mockImplementation(() => undefined);
    try {
      restarted.start();
      await runtime.tick();
      expect(settingsPatches(deps.request).map(change => change.remoteEnabled)).toEqual([false]);
      expect(readRemoteDisableIntent(store, firstOwner, deps.getApiBaseUrl())).toBeNull();
    } finally { await restarted.dispose(); }
  });
  it('keeps explicit startup consent across target registration, ACK, restart and route changes', async () => {
    const { bridge, deps, store } = fixture(false);
    const route = deps.getApiBaseUrl();
    store.put(RemoteHistoryRestore.NamespaceKey, 'restored-installation');
    expect(readRemoteStartupPreference(store, firstOwner, route)).toBe(false);
    await bridge.configure({ enabled: true });
    await bridge.ensureRegistration();
    await bridge.writeSettings();
    expect(readRemoteStartupPreference(store, firstOwner, route)).toBe(true);
    expect(readRemoteStartupPreference(store, firstOwner, route + '/other')).toBe(false);
    expect(readRemoteStartupPreference(store, { ...firstOwner, scopeKey: 'another' }, route)).toBe(false);
    await bridge.configure({ enabled: false });
    await bridge.writeSettings();
    expect(readRemoteDisableIntent(store, firstOwner, route)).toBeNull();
    expect(readRemoteStartupPreference(store, firstOwner, route)).toBe(false);
    const restarted = new RemoteBridge(deps);
    const runtime = restarted as unknown as { schedule(): void; tick(): Promise<void> };
    vi.spyOn(runtime, 'schedule').mockImplementation(() => undefined);
    deps.request.mockClear();
    try {
      restarted.start();
      await runtime.tick();
      expect(deps.request).not.toHaveBeenCalled();
    } finally { await restarted.dispose(); }
  });

  it('reads an older preference only from an unambiguously bound target for this route', async () => {
    const { bridge, deps, store } = fixture(false);
    await bridge.ensureRegistration();
    const route = deps.getApiBaseUrl();
    const target = bridge.getSyncTargetId();
    expect(target).toBeTruthy();
    store.put('settings:10001:personal', { enabled: true });
    store.put(`settings:${target}:10001:personal`, { enabled: false });
    expect(readRemoteStartupPreference(store, firstOwner, route)).toBe(false);
    store.put(`settings:${target}:10001:personal`, { enabled: true });
    expect(readRemoteStartupPreference(store, firstOwner, route)).toBe(true);
    expect(readRemoteStartupPreference(store, firstOwner, route + '/other')).toBe(false);
  });
  it('probes support before registering automatic access', async () => {
    const { bridge, request } = fixture(false);
    await bridge.ensureRegistration();
    const paths = request.mock.calls.map(([, pathname]) => pathname);
    expect(paths[0]).toBe('/api/remote/v1/capabilities');
    const registration = request.mock.calls.find(([, pathname]) => pathname.endsWith('/devices/register'))!;
    expect(JSON.parse(registration[2].body).capabilities).toContain(RemoteCapability.SameAccountAccess);
  });
  it('shows upgrade-required and never claims automatic access against an old server', async () => {
    const { bridge, request, legacyServer } = fixture(false); legacyServer();
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ connected: false, connectionReason: RemoteConnectionReason.ServerUpgradeRequired, errorCode: 47000 });
    expect(request.mock.calls).toHaveLength(1);
    expect(bridge.suspended).toBe(false);
  });
  it('boots a pending disable only for its owner and route, without accepting commands or publishing data', async () => {
    const { bridge, store, request, deps, legacyServer } = fixture(false);
    legacyServer();
    store.put('settings:10001:personal', { enabled: true, name: 'Old device', workspaces: [], settingsVersion: '1' });
    await bridge.configure({ enabled: false });
    const route = deps.getApiBaseUrl();
    const intent = readRemoteDisableIntent(store, firstOwner, route);
    expect(intent).toEqual({ owner: firstOwner, route, targetId: null });
    expect(readRemoteDisableIntent(store, { ...firstOwner, scopeKey: 'other' }, route)).toBeNull();
    expect(readRemoteDisableIntent(store, firstOwner, route + '/other')).toBeNull();
    bridge.stop();
    const restarted = new RemoteBridge(deps);
    const runtime = restarted as unknown as { tick(): Promise<void>; schedule(delay: number): void };
    vi.spyOn(runtime, 'schedule').mockImplementation(() => undefined);
    try {
      restarted.start();
      await runtime.tick();
      expect(settingsPatches(request).map(body => body.remoteEnabled)).toEqual([false]);
      expect(request.mock.calls.some(([, pathname]) => /commands|deletions|projections|connections/.test(pathname))).toBe(false);
      expect(restarted.state().enabled).toBe(false);
      expect(readRemoteDisableIntent(store, firstOwner, route)).toBeNull();
    } finally { await restarted.dispose(); }
  });

  it('recognizes route-bound legacy pending changes and requires the disable to be the last durable control', async () => {
    const { bridge, store, deps } = fixture(false);
    store.put('settings:10001:personal', { enabled: true, name: 'Old device', workspaces: [], settingsVersion: '1' });
    await bridge.configure({ enabled: false });
    const route = deps.getApiBaseUrl();
    store.remove(disableIntentKey(firstOwner, route));
    expect(readRemoteDisableIntent(store, firstOwner, route)).toMatchObject({ owner: firstOwner, route });
    expect(readRemoteDisableIntent(store, firstOwner, route + '/other')).toBeNull();
    await bridge.configure({ enabled: true });
    expect(readRemoteDisableIntent(store, firstOwner, route)).toBeNull();
  });

  it('can still revoke old grants with a persisted disable on a legacy server', async () => {
    const { bridge, store, request, legacyServer } = fixture(false); legacyServer();
    store.put('settings:10001:personal', { enabled: true, name: 'Old device', workspaces: [], settingsVersion: '1' });
    await bridge.configure({ enabled: false });
    bridge.stop();
    const startEnabled = vi.fn();
    resumeMobileRemoteOnWake(true, bridge, startEnabled);
    expect(startEnabled).not.toHaveBeenCalled();
    await bridge.tick();
    expect(settingsPatches(request)).toHaveLength(1);
    expect(settingsPatches(request)[0]).toMatchObject({ remoteEnabled: false });
    for (const [, , init] of request.mock.calls) if (init.body) expect(JSON.parse(String(init.body)).capabilities || []).not.toContain(RemoteCapability.SameAccountAccess);
  });
  it('keeps old workspace IDs and paths while publishing the current default first', async () => {
    const { bridge, store, deps } = fixture();
    const one = mkdtempSync(join(tmpdir(), 'remote-workspace-a-')); const two = mkdtempSync(join(tmpdir(), 'remote-workspace-b-'));
    disposables.push(() => { rmSync(one, { recursive: true }); rmSync(two, { recursive: true }); });
    deps.getDefaultWorkspace = () => ({ path: one, name: 'One' });
    await bridge.ensureDefaultWorkspace();
    const original = store.get<any>('settings:10001:personal').workspaces[0];
    deps.getDefaultWorkspace = () => ({ path: two, name: 'Two' }); await bridge.ensureDefaultWorkspace();
    const changed = store.get<any>('settings:10001:personal').workspaces;
    expect(changed[0]).toMatchObject({ path: two, name: 'Two', available: true });
    expect(changed[1]).toEqual(original);
    deps.getDefaultWorkspace = () => ({ path: one, name: 'One renamed' }); await bridge.ensureDefaultWorkspace();
    const returned = store.get<any>('settings:10001:personal').workspaces;
    expect(returned).toHaveLength(2); expect(returned[0].workspaceId).toBe(original.workspaceId);
  });
  it('disables only new-session capability when a new default cannot fit without deleting old mappings', async () => {
    const { bridge, store, request, deps } = fixture();
    const workspaces = Array.from({ length: 50 }, (_, index) => ({ workspaceId: `old-${index}`, path: `/old-${index}`, name: `Old ${index}`, available: true }));
    store.put('settings:10001:personal', { enabled: true, name: 'host', workspaces, settingsVersion: '1' });
    deps.getDefaultWorkspace = () => ({ path: '/new', name: 'New' });
    await bridge.ensureDefaultWorkspace(); await bridge.writeSettings();
    expect(store.get<any>('settings:10001:personal').workspaces).toEqual(workspaces);
    const advertised = settingsPatches(request)[0].capabilities;
    expect(advertised).not.toContain(RemoteCapability.CreateSession);
    expect(advertised).toContain('session.read'); expect(advertised).toContain('session.continue');
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.WorkspaceUnavailable);
  });
  it('checks the saved workspace before registering a restarting desktop', async () => {
    const { bridge, store, deps, request } = fixture(false);
    const missing = join(tmpdir(), 'missing-workspace-' + Date.now());
    store.put('settings:10001:personal', { enabled: true, name: 'Desktop', settingsVersion: '1',
      workspaces: [{ workspaceId: 'old', path: missing, name: 'Old', available: true }] });
    deps.getDefaultWorkspace = () => ({ path: missing, name: 'Old', available: false });
    await bridge.ensureRegistration();
    const registered = request.mock.calls.find(([, url]) => url.endsWith('/devices/register'));
    expect(registered).toBeDefined();
    const capabilities = JSON.parse(String(registered![2].body)).capabilities;
    expect(capabilities).toContain('session.continue');
    expect(capabilities).not.toContain(RemoteCapability.CreateSession);
  });

  it('keeps usable historical mappings when the current default directory is unavailable', async () => {
    const { bridge, store, deps } = fixture();
    const old = mkdtempSync(join(tmpdir(), 'remote-workspace-old-'));
    disposables.push(() => rmSync(old, { recursive: true }));
    store.put('settings:10001:personal', { enabled: true, name: 'host', workspaces: [{ workspaceId: 'old', path: old, name: 'Old', available: true }], settingsVersion: '1' });
    deps.getDefaultWorkspace = () => ({ path: join(old, 'unavailable'), name: 'Unavailable', available: false });
    await bridge.ensureDefaultWorkspace();
    expect(bridge.state().workspaces[0]).toMatchObject({ name: 'Unavailable', available: false });
    expect(bridge.state().workspaces[1]).toEqual({ workspaceId: 'old', name: 'Old', available: true });
    expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.WorkspaceUnavailable);
    expect(store.get<any>('settings:10001:personal').workspaces[1].path).toBe(old);
  });

  it('preserves healthy workspace availability on transient probe timeouts/busy and degrades only after repeated timeouts', async () => {
    const { bridge, store, request, deps } = fixture();
    const root = mkdtempSync(join(tmpdir(), 'remote-workspace-hysteresis-'));
    disposables.push(() => rmSync(root, { recursive: true }));
    deps.getDefaultWorkspace = () => ({ path: root, name: 'Healthy' });
    await bridge.ensureDefaultWorkspace();
    await bridge.writeSettings();
    request.mockClear();

    const probeSpy = vi.spyOn(remoteWorkspaceProbe, 'check');
    try {
      // First two transient probe failures (timeout, busy) keep last-known-good state without patching settings.
      probeSpy.mockRejectedValueOnce(new WorkspaceProbeError(WorkspaceProbeErrorCode.Timeout, 'Workspace check timed out'));
      await bridge.ensureDefaultWorkspace();
      expect(bridge.state().connectionReason).not.toBe(RemoteConnectionReason.WorkspaceUnavailable);
      expect(store.get<any>('settings:10001:personal').createSessionAvailable).toBe(true);
      expect(bridge.controls()).toEqual([]);

      probeSpy.mockRejectedValueOnce(new WorkspaceProbeError(WorkspaceProbeErrorCode.Busy, 'Workspace check busy'));
      await bridge.ensureDefaultWorkspace();
      expect(bridge.state().connectionReason).not.toBe(RemoteConnectionReason.WorkspaceUnavailable);
      expect(store.get<any>('settings:10001:personal').createSessionAvailable).toBe(true);
      expect(bridge.controls()).toEqual([]);

      // A successful probe resets the consecutive failure counter.
      probeSpy.mockResolvedValueOnce({ path: root, name: 'Healthy', available: true });
      await bridge.ensureDefaultWorkspace();
      expect(bridge.state().connectionReason).not.toBe(RemoteConnectionReason.WorkspaceUnavailable);

      // Three consecutive transient timeouts eventually degrade cleanly.
      probeSpy.mockRejectedValueOnce(new WorkspaceProbeError(WorkspaceProbeErrorCode.Timeout, 'Workspace check timed out'));
      probeSpy.mockRejectedValueOnce(new WorkspaceProbeError(WorkspaceProbeErrorCode.Timeout, 'Workspace check timed out'));
      probeSpy.mockRejectedValueOnce(new WorkspaceProbeError(WorkspaceProbeErrorCode.Timeout, 'Workspace check timed out'));
      await bridge.ensureDefaultWorkspace();
      await bridge.ensureDefaultWorkspace();
      expect(bridge.controls()).toEqual([]);
      await bridge.ensureDefaultWorkspace();
      expect(bridge.state().connectionReason).toBe(RemoteConnectionReason.WorkspaceUnavailable);
      expect(store.get<any>('settings:10001:personal').createSessionAvailable).toBe(false);
      expect(bridge.controls()).toHaveLength(1);
    } finally {
      probeSpy.mockRestore();
    }
  });

  it('throttles routine workspace probes during tick while preserving healthy saved workspaces across transient probe errors', async () => {
    vi.useFakeTimers();
    const { bridge, store, deps } = fixture();
    const root = mkdtempSync(join(tmpdir(), 'remote-workspace-throttle-'));
    const secondary = mkdtempSync(join(tmpdir(), 'remote-workspace-secondary-'));
    disposables.push(() => { rmSync(root, { recursive: true }); rmSync(secondary, { recursive: true }); });
    store.put('settings:10001:personal', {
      enabled: true,
      name: 'host',
      settingsVersion: '1',
      createSessionAvailable: true,
      workspaces: [
        { workspaceId: 'w-root', path: root, name: 'Root', available: true },
        { workspaceId: 'w-sec', path: secondary, name: 'Secondary', available: true },
      ],
    });
    const probeSpy = vi.spyOn(remoteWorkspaceProbe, 'check');
    try {
      // Primary probe succeeds; secondary probe hits a transient timeout -> secondary stays available.
      deps.getDefaultWorkspace = () => ({ path: root, name: 'Root', available: true });
      probeSpy
        .mockResolvedValueOnce({ path: root, name: 'Root', available: true })
        .mockRejectedValueOnce(new WorkspaceProbeError(WorkspaceProbeErrorCode.Timeout, 'Workspace check timed out'));
      await bridge.ensureDefaultWorkspace();
      expect(bridge.state().workspaces).toEqual([
        { workspaceId: 'w-root', name: 'Root', available: true },
        { workspaceId: 'w-sec', name: 'Secondary', available: true },
      ]);
      expect(bridge.controls()).toEqual([]);

      // Routine tick within 30s skips re-probing when the workspace is healthy.
      const ensureSpy = vi.spyOn(bridge, 'ensureDefaultWorkspace').mockResolvedValue(undefined);
      bridge.lastCapabilityCheck = Date.now();
      bridge.writeSettings = vi.fn(async () => undefined);
      bridge.connect = vi.fn(async () => undefined);
      bridge.socket = { close: vi.fn() };
      bridge.generation = '1';
      await bridge.tick();
      expect(ensureSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(30001);
      await bridge.tick();
      expect(ensureSpy).toHaveBeenCalledTimes(1);
    } finally {
      probeSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 1;
  send = vi.fn();
  close = vi.fn();
  constructor(_url: string) { super(); FakeSocket.instances.push(this); }
  frame(data: unknown): void { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
}
describe('truthful remote connection state', () => {
  it('shows quota waiting and stops business synchronization while preserving the enabled preference', async () => {
    const { bridge, request } = fixture();
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (owner, pathname, init) => {
      if (pathname.endsWith('/connection-tickets')) throw new RemoteApiError(47022, 'Online desktop limit reached');
      return original(owner, pathname, init);
    });
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ connected: false, connectionReason: RemoteConnectionReason.QuotaBlocked, errorCode: 47022 });
    expect(request.mock.calls.some(([, pathname]) => pathname.includes('/commands?'))).toBe(false);
    expect(bridge.state().enabled).toBe(true);
    bridge.disconnect();
    expect(bridge.state()).toMatchObject({ connectionReason: RemoteConnectionReason.QuotaBlocked, errorCode: 47022 });
  });
  it('retains socket errors through cleanup and automatic retries until hello succeeds', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge } = fixture(); await bridge.connect();
    const failed = FakeSocket.instances.at(-1)!;
    failed.dispatchEvent(new Event('error'));
    expect(bridge.state()).toMatchObject({ connected: false, connectionReason: RemoteConnectionReason.ServerUnavailable, errorCode: 1006 });
    expect(failed.close).toHaveBeenCalledTimes(1);
    failed.dispatchEvent(Object.assign(new Event('close'), { code: 1000 }));
    await bridge.connect();
    expect(bridge.state()).toMatchObject({ connectionReason: RemoteConnectionReason.ServerUnavailable, errorCode: 1006 });
    FakeSocket.instances.at(-1)!.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '2' });
    expect(bridge.state()).toMatchObject({ connected: true, error: undefined, errorCode: undefined });
  });
  it('reports a handshake timeout as a failure instead of an endless reconnecting state', async () => {
    vi.useFakeTimers(); vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge } = fixture(); await bridge.connect();
    vi.advanceTimersByTime(15000);
    expect(bridge.state()).toMatchObject({ connected: false, connectionReason: RemoteConnectionReason.ServerUnavailable, errorCode: 1006 });
    expect(bridge.state().error).toContain('handshake timed out');
    expect(bridge.socket).toBeNull(); expect(bridge.handshake).toBeNull();
  });
  it('suspends invalid credentials without discarding durable work or retrying on an ordinary save', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, store, request, deps } = fixture(); await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    store.put('inbox:retained', { state: 'unknown', owner: firstOwner });
    await bridge.configure({ name: 'Renamed' });
    request.mockResolvedValueOnce(new Response(JSON.stringify({ code: 47013, message: 'Device credential is invalid', data: { reason: 'DEVICE_CREDENTIAL_INVALID' } }), { status: 403 }));
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ connected: false, connectionReason: RemoteConnectionReason.DeviceUnavailable, errorCode: 47013 });
    expect(socket.close).toHaveBeenCalled(); expect(bridge.suspended).toBe(true);
    const count = request.mock.calls.length;
    await bridge.configure({ name: 'Another name', enabled: true }); await bridge.tick();
    expect(request).toHaveBeenCalledTimes(count);
    expect(bridge.state().errorCode).toBe(47013);
    expect(store.get('inbox:retained')).toEqual({ state: 'unknown', owner: firstOwner });
    expect(deps.identity.deviceKey).toBe('key'); expect(bridge.registration.deviceId).toBe('desktop');
    await bridge.configure({ retry: true });
    expect(bridge.suspended).toBe(false);
    expect(bridge.state()).toMatchObject({ connected: false, connectionReason: RemoteConnectionReason.Reconnecting, error: undefined, errorCode: undefined });
  });
  it('manual retry replaces the old socket and ignores its late frames', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, request } = fixture(); await bridge.connect();
    const old = FakeSocket.instances.at(-1)!;
    old.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    const state = await bridge.configure({ retry: true });
    expect(state).toMatchObject({ connected: false, connectionReason: RemoteConnectionReason.Reconnecting });
    expect(old.close).toHaveBeenCalledTimes(1);
    await bridge.tick();
    expect(request.mock.calls.filter(([, pathname]) => pathname.endsWith('/connection-tickets'))).toHaveLength(2);
    const replacement = FakeSocket.instances.at(-1)!;
    expect(replacement).not.toBe(old);
    old.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    expect(bridge.state().connected).toBe(false);
    replacement.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '2' });
    expect(bridge.state().connected).toBe(true);
  });
  it('manual retry invalidates an in-flight ticket without changing the device identity', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, request, deps } = fixture();
    let release!: (value: Response) => void;
    request.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
    const connecting = bridge.connect();
    await bridge.configure({ retry: true });
    const count = FakeSocket.instances.length;
    release(new Response(JSON.stringify({ code: 0, data: { wsUrl: 'wss://example.com/api/remote/v1/ws?ticket=obsolete' } })));
    await connecting;
    expect(FakeSocket.instances).toHaveLength(count);
    await bridge.tick();
    expect(FakeSocket.instances).toHaveLength(count + 1);
    expect(deps.identity).toEqual({ installationId: 'instance', deviceKey: 'key', databaseId: 'db' });
  });
  it('goes online only after hello and goes offline when heartbeats expire', async () => {
    vi.useFakeTimers(); vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, changed } = fixture(); await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    expect(bridge.state().connectionStatus).toBe(RemoteConnectionStatus.Offline);
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1', heartbeatTimeoutSeconds: 20, heartbeatIntervalSeconds: 10 });
    expect(bridge.state().connectionStatus).toBe(RemoteConnectionStatus.Online);
    vi.advanceTimersByTime(15000); socket.frame({ type: 'pong' });
    vi.advanceTimersByTime(15000); expect(bridge.state().connected).toBe(true);
    vi.advanceTimersByTime(10000); expect(bridge.state().connected).toBe(false);
    expect(bridge.state()).toMatchObject({ connectionReason: RemoteConnectionReason.ServerUnavailable, errorCode: 4408 });
    expect(socket.close).toHaveBeenCalled(); expect(changed).toHaveBeenCalled();
  });
  it('keeps routine pongs silent and notifies only when a pong restores online state', async () => {
    vi.useFakeTimers(); vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, changed } = fixture(); await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1', heartbeatTimeoutSeconds: 20 });
    changed.mockClear();
    socket.frame({ type: 'pong' }); socket.frame({ type: 'pong' });
    expect(changed).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 20001);
    expect(bridge.state().connected).toBe(false);
    socket.frame({ type: 'pong' });
    expect(bridge.state().connected).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it('honors thirty-second heartbeats and ninety-second expiry even with other inbound activity', async () => {
    vi.useFakeTimers(); vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge } = fixture(); await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    expect(bridge.state().connectionStatus).toBe(RemoteConnectionStatus.Offline);
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1',
      heartbeatIntervalSeconds: 30, heartbeatTimeoutSeconds: 90 });
    expect(bridge.state().connectionStatus).toBe(RemoteConnectionStatus.Online);
    vi.advanceTimersByTime(29999); expect(socket.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(socket.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({ type: 'ping', id: expect.any(String) });
    socket.frame({ type: 'pong' });
    // Business frames rule out complete silence, but cannot renew the heartbeat lease.
    vi.advanceTimersByTime(30_100); socket.frame({ type: 'commands.available' });
    vi.advanceTimersByTime(30_000); socket.frame({ type: 'commands.available' });
    vi.advanceTimersByTime(29_899);
    expect(socket.send).toHaveBeenCalledTimes(3);
    expect(bridge.state().connected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(bridge.state()).toMatchObject({ connected: false, connectionStatus: RemoteConnectionStatus.Offline, errorCode: 4408 });
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
  it('preserves the legacy heartbeat defaults when hello omits timing fields', async () => {
    vi.useFakeTimers(); vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge } = fixture(); await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    vi.advanceTimersByTime(24999); expect(socket.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(socket.send).toHaveBeenCalledTimes(1);
    socket.frame({ type: 'commands.available' });
    vi.advanceTimersByTime(25_000); socket.frame({ type: 'commands.available' });
    vi.advanceTimersByTime(24_999); expect(bridge.state().connected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(bridge.state()).toMatchObject({ connected: false, errorCode: 4408 });
  });
  it('rejects malformed hello and ignores late frames from a previous account', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, switchOwner } = fixture(); await bridge.connect();
    const invalid = FakeSocket.instances.at(-1)!; invalid.frame({ type: 'hello' });
    expect(bridge.state().connected).toBe(false); expect(invalid.close).toHaveBeenCalled();
    await bridge.connect(); const stale = FakeSocket.instances.at(-1)!;
    switchOwner({ userId: '20002', scopeKey: 'personal' });
    stale.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '2' });
    expect(bridge.state()).toMatchObject({ connected: false, owner: { userId: '20002', scopeKey: 'personal' } });
  });
});

describe('remote error recovery', () => {
  it('clears a transient REST error only after the failed endpoint recovers, without reconnecting WS', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, request } = fixture();
    await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    request.mockResolvedValueOnce(new Response('<html>Bad Gateway</html>', { status: 502 }));
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ connected: true, errorCode: 502, connectionReason: RemoteConnectionReason.ServerUnavailable });
    socket.frame({ type: 'pong' });
    await bridge.api('/devices/desktop/settings');
    expect(bridge.state().errorCode).toBe(502);
    vi.setSystemTime(bridge.retryAfter);
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ connected: true, error: undefined, errorCode: undefined, connectionReason: RemoteConnectionReason.Connecting });
    expect(socket.close).not.toHaveBeenCalled();
  });

  it('does not mistake a successful GET for recovery of a failed mutation', async () => {
    const { bridge, request } = fixture();
    request.mockRejectedValueOnce(new TypeError('temporary network failure'));
    try { await bridge.api('/devices/desktop/settings', 'PATCH', { remoteEnabled: true }); }
    catch (error) { bridge.recordConnectionFailure(error); }
    expect(bridge.state().error).toBeDefined();
    await bridge.api('/devices/desktop/settings');
    expect(bridge.state().error).toBeDefined();
    await bridge.api('/devices/desktop/settings', 'PATCH', { remoteEnabled: true });
    expect(bridge.state()).toMatchObject({ error: undefined, errorCode: undefined });
  });

  it('defers command polling without marking the remote service unavailable when local database health fails', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, store, request } = fixture();
    await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    bridge.lastCapabilityCheck = Date.now();
    request.mockClear();

    const healthSpy = vi.spyOn(store, 'verifyExecutionDatabaseHealth')
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);

    await bridge.tick();
    expect(healthSpy).toHaveBeenCalledTimes(1);
    expect(bridge.state()).toMatchObject({
      connected: true,
      error: undefined,
      errorCode: undefined,
      connectionReason: RemoteConnectionReason.Connecting,
    });
    expect(request.mock.calls.some(([, pathname]) => pathname.includes('/commands'))).toBe(false);
    expect(socket.close).not.toHaveBeenCalled();

    vi.setSystemTime(Math.max(bridge.commandPollAt, bridge.commandRetryAt));
    await bridge.tick();
    expect(healthSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(request.mock.calls.some(([, pathname]) => pathname.endsWith('/commands/claim'))).toBe(true);
    expect(bridge.state()).toMatchObject({
      connected: true,
      error: undefined,
      errorCode: undefined,
      connectionReason: RemoteConnectionReason.Connecting,
    });
  });

  it('clears a non-request-scoped bridge cycle error once a live tick succeeds without reconnecting WS', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, deps } = fixture();
    await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    bridge.lastCapabilityCheck = Date.now();
    (deps as any).security = {
      available: vi.fn()
        .mockRejectedValueOnce(new Error('transient local recovery'))
        .mockResolvedValue(undefined),
    };

    await bridge.tick();
    expect(bridge.state()).toMatchObject({
      connected: true,
      error: 'Remote connection is temporarily unavailable',
      errorCode: undefined,
      connectionReason: RemoteConnectionReason.ServerUnavailable,
    });

    vi.setSystemTime(bridge.retryAfter);
    await bridge.tick();
    expect(bridge.state()).toMatchObject({
      connected: true,
      error: undefined,
      errorCode: undefined,
      connectionReason: RemoteConnectionReason.Connecting,
    });
    expect(socket.close).not.toHaveBeenCalled();
  });

  it('keeps Agent synchronization failure separate from WS health until catalog publication succeeds', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge, store } = fixture();
    await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    bridge.lastCapabilityCheck = Date.now();
    bridge.agentCapabilities = [RemoteCapability.AgentCatalog];
    const publish = vi.fn().mockRejectedValueOnce(new RemoteApiError(47029, 'Agent version conflict')).mockResolvedValue(undefined);
    bridge.agentCatalog = { publish };
    await bridge.tick();
    refreshDisplay(bridge);
    expect(bridge.state()).toMatchObject({ connected: true, error: undefined, errorCode: undefined,
      agentCatalogSyncStatus: RemoteSyncStatus.Error });
    expect(store.get(bridge.catalogFailureKey())).toEqual({ code: 47029 });
    socket.frame({ type: 'pong' });
    await bridge.tick();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(bridge.state().agentCatalogSyncStatus).toBe(RemoteSyncStatus.Error);
    bridge.agentCatalogRetryAt = 0;
    await bridge.tick();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(store.get(bridge.catalogFailureKey())).toBeNull();
    refreshDisplay(bridge);
    expect(bridge.state()).toMatchObject({ connected: true, error: undefined, errorCode: undefined,
      agentCatalogSyncStatus: RemoteSyncStatus.Synced });
  });

  it('does not downgrade catalog authentication failures to a retryable sync warning', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const { bridge } = fixture();
    await bridge.connect();
    const socket = FakeSocket.instances.at(-1)!;
    socket.frame({ type: 'hello', protocolVersion: REMOTE_PROTOCOL_VERSION, connectionGeneration: '1' });
    bridge.lastCapabilityCheck = Date.now();
    bridge.agentCapabilities = [RemoteCapability.AgentCatalog];
    bridge.agentCatalog = { publish: vi.fn().mockRejectedValue(new RemoteApiError(47013, 'Invalid credential')) };
    await bridge.tick();
    expect(bridge.state()).toMatchObject({ connected: false, errorCode: 47013, connectionReason: RemoteConnectionReason.DeviceUnavailable });
    expect(bridge.suspended).toBe(true);
    expect(socket.close).toHaveBeenCalled();
  });

  it('withholds settings on missing, deferred or stale targets and fences unsuccessful readiness probes', async () => {
    const { store, deps } = fixture();
    const agentSettings = {
      service: { read: vi.fn(), prepare: vi.fn(), apply: vi.fn(), recover: vi.fn() },
      store: { get: vi.fn(() => undefined), set: vi.fn(), delete: vi.fn() },
      available: () => true, refreshAvailability: vi.fn(async () => true),
      conversationReady: () => true, listAgents: () => [],
    };
    const bridge: any = new RemoteBridge({ ...deps, agentSettings: agentSettings as any });
    disposables.push(() => bridge.stop());
    bridge.accountChanged();
    vi.spyOn(bridge, 'isRemoteControlActive').mockReturnValue(true);
    const protocol = bridge.agentSettings;
    protocol.configure(true);
    await protocol.refreshAvailability();
    bridge.syncAgentSettingsCapability();
    expect(bridge.agentSettingsCapability).toBe(false);
    const target = { version: 1, dataSpaceId: 'space-a', dataGeneration: '1' } as const;
    bridge.discoveredTarget = target;
    bridge.syncAgentSettingsCapability();
    expect(bridge.agentSettingsCapability).toBe(true);
    const active = new RemoteSyncTargetStore(store).activate({
      owner: firstOwner, deviceId: 'desktop', syncTarget: target, bootstrap: true, allowPartialLegacy: true,
    });
    bridge.targetId = active.targetId;
    bridge.registration = { deviceId: 'desktop', ...firstOwner, metadataVersion: '1', syncTarget: target };
    bridge.generation = '1';
    expect(bridge.agentSettingsConnection()?.active).toBe(true);
    bridge.admissionDeferred = true;
    expect(bridge.agentSettingsConnection()).toBeNull();
    bridge.admissionDeferred = false;
    bridge.discoveredTarget = { ...target, dataGeneration: '2' };
    expect(bridge.agentSettingsConnection()).toBeNull();
    bridge.discoveredTarget = target;
    bridge.targetId = 'stale';
    expect(bridge.agentSettingsConnection()).toBeNull();
    bridge.targetId = active.targetId;
    agentSettings.refreshAvailability.mockRejectedValueOnce(new Error('temporarily unavailable'));
    expect(await protocol.refreshAvailability()).toBe(false);
    expect(protocol.available()).toBe(false);
    await protocol.refreshAvailability();
    expect(protocol.available()).toBe(true);
    const stale = protocol.refreshAvailability();
    protocol.fence();
    expect(await stale).toBe(false);
    expect(protocol.available()).toBe(false);
    expect(agentSettings.service.read).not.toHaveBeenCalled();
    expect(agentSettings.service.apply).not.toHaveBeenCalled();
  });

  it('filters agentSettings.listAgents to current-space publishable and synced catalog agents', () => {
    const { store, deps } = fixture();
    const rawAgents = [
      { agentId: AgentId.Main, name: 'Main' },
      { agentId: 'synced-custom', name: 'Synced Custom' },
      { agentId: 'unsynced-custom', name: 'Unsynced Custom' },
      { agentId: 'foreign-custom', name: 'Foreign Custom' },
    ];
    const agentSettingsDeps = {
      service: { read: vi.fn(), prepare: vi.fn(), apply: vi.fn(), recover: vi.fn() },
      store: { get: vi.fn(() => undefined), set: vi.fn(), delete: vi.fn() },
      available: () => true,
      conversationReady: () => true,
      listAgents: () => rawAgents,
    };
    const bridge: any = new RemoteBridge({ ...deps, agentSettings: agentSettingsDeps as any });
    disposables.push(() => bridge.stop());

    const targetStore = new RemoteSyncTargetStore(store);
    const activeTarget = targetStore.activate({
      owner: firstOwner,
      deviceId: 'desktop',
      syncTarget: { version: 1, dataSpaceId: 'space-a', dataGeneration: '1' },
      bootstrap: true,
      allowPartialLegacy: true,
    });
    store.publicationOrigins.confirm(firstOwner, 'https://example.com', { version: 1, dataSpaceId: 'space-a', dataGeneration: '1' }, activeTarget.targetId);
    store.db.prepare('INSERT INTO remote_publication_origins VALUES (?,?,?,?,?,?)')
      .run(RemotePublicationKind.Agent, 'synced-custom', 'https://example.com', 'space-a', firstOwner.userId, firstOwner.scopeKey);
    store.db.prepare('INSERT INTO remote_publication_origins VALUES (?,?,?,?,?,?)')
      .run(RemotePublicationKind.Agent, 'unsynced-custom', 'https://example.com', 'space-a', firstOwner.userId, firstOwner.scopeKey);
    store.db.prepare('INSERT INTO remote_publication_origins VALUES (?,?,?,?,?,?)')
      .run(RemotePublicationKind.Agent, 'foreign-custom', 'https://other.example', 'space-b', firstOwner.userId, firstOwner.scopeKey);

    bridge.owner = firstOwner;
    bridge.targetId = activeTarget.targetId;
    bridge.registration = { deviceId: 'desktop', ...firstOwner, metadataVersion: '1' };
    bridge.agentCapabilities = [RemoteCapability.AgentCatalog];
    bridge.agentCatalog = {
      isSynced: (_owner: unknown, _deviceId: string, agentId: string) => agentId === 'synced-custom',
    };

    const filtered = bridge.listPublishableSettingsAgents(() => rawAgents);
    expect(filtered.map((item: { agentId: string }) => item.agentId)).toEqual([AgentId.Main, 'synced-custom']);
  });

  it('reports local recovery instead of server unavailable on RemoteSecurityJournalError and retries security recovery on reconnect', async () => {
    const { bridge, store, deps } = fixture();
    store.setSecurityRecoveryRequired(true);
    let recovered = false;
    const recover = vi.fn(async () => {
      recovered = true;
      store.setSecurityRecoveryRequired(false);
    });
    (deps as any).security = {
      available: vi.fn(async () => {
        if (!recovered) throw new RemoteSecurityJournalError('Missing current security anchor');
      }),
      recover,
      commit: vi.fn(),
    };

    await bridge.tick();
    expect(bridge.state()).toMatchObject({
      connected: false,
      error: undefined,
      errorCode: undefined,
      connectionReason: RemoteConnectionReason.LocalRecovery,
    });

    await bridge.configure({ retry: true });
    expect(recover).toHaveBeenCalledTimes(1);
    await bridge.tick();
    expect(bridge.state().connectionReason).not.toBe(RemoteConnectionReason.LocalRecovery);
    expect(bridge.state().connectionReason).not.toBe(RemoteConnectionReason.ServerUnavailable);
  });

  it('disables optional agentSettings fail-closed instead of failing RemoteBridge construction when access store init throws', () => {
    const { deps } = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const brokenStoreError = Object.assign(new Error('C:/Users/Administrator/secret.sealed'), {
        name: 'AgentSettingsError',
        reason: 'LOCAL_ACTION_REQUIRED',
      });
      const agentSettingsDeps = {
        service: { read: vi.fn(), prepare: vi.fn(), apply: vi.fn(), recover: vi.fn() },
        store: {
          get: vi.fn(() => { throw brokenStoreError; }),
          set: vi.fn(),
        },
        available: () => true,
        conversationReady: () => true,
        listAgents: () => [],
      };
      const bridge = new RemoteBridge({ ...deps, agentSettings: agentSettingsDeps as any });
      disposables.push(() => bridge.stop());
      expect(bridge.agentSettingsProtocol()).toBeNull();
      const warning = warn.mock.calls.find(([message]) =>
        typeof message === 'string' && message.includes('[RemoteAgentSettings]'));
      expect(warning?.[1]).toEqual({
        event: 'desktop.remote_agent_settings_disabled',
        stage: 'agent_settings_access',
        errorType: 'AgentSettingsError',
        errorCode: 'LOCAL_ACTION_REQUIRED',
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Administrator');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('device-wide remote load shedding', () => {
  it('shares device backpressure but keeps control calls and session-specific limits independent', async () => {
    const { bridge, request } = fixture();
    const busy = (kind: string) => new Response(JSON.stringify({ code: 47011, data: { limitKind: kind,
      syncDiagnostic: { version: 1, retryAfterMs: 45000 } } }), { status: 429, headers: { 'Retry-After': '20' } });
    request.mockResolvedValueOnce(busy('history_recovery')).mockResolvedValueOnce(busy('database_admission'));
    await expect(bridge.api('/sync/recoveries')).rejects.toMatchObject({ code: 47011 });
    expect(bridge.backgroundBusyUntil).toBe(0);
    const before = Date.now();
    await expect(bridge.api('/sync/live-projections')).rejects.toMatchObject({ code: 47011 });
    expect(bridge.backgroundBusyUntil).toBeGreaterThanOrEqual(before + 45000);
    expect(bridge.commandBusyUntil).toBe(0);
    const sync = vi.spyOn(bridge, 'syncSessions');
    bridge.startHistorySync();
    expect(sync).not.toHaveBeenCalled();
    await expect(bridge.api('/devices/desktop/commands/claim', 'POST', {})).resolves.toEqual({ items: [] });
    expect(request).toHaveBeenCalledTimes(3);
  });
});
