import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthAccessPolicy } from '../../shared/auth/constants';
import {
  CloudSyncDefaultPolicy,
  REMOTE_PROTOCOL_VERSION,
  RemoteCapability,
  RemoteSettingsError,
} from '../../shared/remote/constants';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { RemoteBridge } from './remoteBridge';
import { RemoteStore } from './remoteStore';

const disposables: Array<() => void> = [];
const owner = { userId: 'u-sync', scopeKey: 'personal' };

function createBridgeFixture(options: {
  authAccessPolicy?: AuthAccessPolicy;
  cloudSyncDefaultPolicy?: CloudSyncDefaultPolicy;
  defaultRemoteControlEnabled?: boolean;
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'remote-sync-only-'));
  disposables.push(() => rmSync(directory, { recursive: true, force: true }));
  const db = new Database(join(directory, 'core.sqlite'));
  db.exec(`
    CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER);
  `);
  const store = new RemoteStore(db);
  let settingsVersion = 1;
  const request = vi.fn(async (_actor, pathname: string, init: RequestInit) => {
    let data: unknown;
    if (pathname.endsWith('/capabilities')) {
      data = {
        enabled: true,
        protocolVersions: [REMOTE_PROTOCOL_VERSION],
        capabilities: [RemoteCapability.SameAccountAccess],
      };
    } else if (pathname.endsWith('/devices/register')) {
      data = { deviceId: 'desktop-1', ...owner, metadataVersion: '1' };
    } else if (pathname.endsWith('/settings')) {
      data = { settingsVersion: String(init.method === 'PATCH' ? ++settingsVersion : settingsVersion) };
    } else if (pathname.endsWith('/commands/claim')) {
      data = { items: [] };
    } else {
      data = {};
    }
    return new Response(JSON.stringify({ code: 0, data }));
  });

  const bridge: any = new RemoteBridge({
    store,
    identity: { installationId: 'inst-1', deviceKey: 'key-1', databaseId: 'db-1' },
    runSessionTransaction: <T>(op: () => T) => store.transaction(op),
    getOwner: () => owner,
    getEnvironment: () => RemoteEnvironment.Test,
    getApiBaseUrl: () => 'https://example.com',
    getAuthAccessPolicy: () => options.authAccessPolicy ?? AuthAccessPolicy.LoginRequired,
    ...(options.cloudSyncDefaultPolicy ? { getCloudSyncDefaultPolicy: () => options.cloudSyncDefaultPolicy! } : {}),
    defaultRemoteControlEnabled: options.defaultRemoteControlEnabled ?? false,
    request,
    metadata: {
      name: 'host.local',
      hostName: 'host.local',
      instanceLabel: 'default',
      platform: 'macos',
      appVersion: '1.0.0',
    },
    onStateChange: vi.fn(),
    onAccountChange: vi.fn(),
    prepare: vi.fn(),
    execute: vi.fn(),
  });
  vi.spyOn(bridge.displaySnapshot, 'read').mockReturnValue(null);
  bridge.owner = owner;
  bridge.registration = { deviceId: 'desktop-1', ...owner, metadataVersion: '1' };
  bridge.sameAccountAccess = true;
  vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
  disposables.push(() => {
    bridge.stop();
    db.close();
  });
  return { bridge, store, request, directory };
}

afterEach(() => {
  for (const dispose of disposables.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});

describe('RemoteBridge sync-only mode and dual-switch invariants', () => {
  it('updates approval admission immediately on control changes while keeping the verified projection', async () => {
    const { bridge, store } = createBridgeFixture();
    const configure = vi.fn();
    const writes = vi.spyOn(store, 'put');
    bridge.deps.configureDualApproval = configure;
    bridge.deps.supportsDualApproval = () => true;
    await bridge.configure({ cloudSyncEnabled: true, remoteControlEnabled: false });
    await bridge.refreshCapabilities({
      enabled: true, protocolVersions: [REMOTE_PROTOCOL_VERSION],
      capabilities: [RemoteCapability.SameAccountAccess, RemoteCapability.DualApproval],
      limits: { maxApprovalSummaryBytes: 24576, maxApprovalBytes: 32768 },
    });
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({
      enabled: false, projectionSupported: false, syncOnlyApprovals: true,
    }));
    expect(bridge.advertisedCapabilities()).not.toContain(RemoteCapability.DualApproval);
    await bridge.configure({ remoteControlEnabled: true });
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({
      enabled: true, projectionSupported: true, extendedApprovals: true,
    }));
    expect(bridge.advertisedCapabilities()).toContain(RemoteCapability.DualApproval);
    // A question capability from the previous poll must not outlive the off switch.
    bridge.questionsSupported = true;
    await bridge.configure({ remoteControlEnabled: false });
    expect(configure).toHaveBeenLastCalledWith({
      enabled: false, projectionSupported: true, questionsEnabled: false, syncOnlyApprovals: true, extendedApprovals: true,
    });
    bridge.deps.supportsDualApproval = () => false;
    await bridge.configure({ remoteControlEnabled: true });
    expect(bridge.advertisedCapabilities()).not.toContain(RemoteCapability.DualApproval);
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
    expect(writes.mock.calls.filter(([key]) => key.startsWith('dualApprovalCapability:'))).toHaveLength(1);
  });

  it('never uses a previous account snapshot to admit approvals before capability discovery', async () => {
    const { bridge } = createBridgeFixture();
    bridge.deps.supportsDualApproval = () => true;
    const configure = vi.fn();
    bridge.deps.configureDualApproval = configure;
    await bridge.configure({ cloudSyncEnabled: true, remoteControlEnabled: false });
    bridge.capabilitySnapshot = { capabilities: [RemoteCapability.DualApproval] };
    expect(bridge.capabilitiesKnown).toBe(false);
    await bridge.configure({ remoteControlEnabled: true });
    expect(bridge.advertisedCapabilities()).not.toContain(RemoteCapability.DualApproval);
    expect(configure).not.toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  it('keeps approvals local on a failed capability write and retries after the settings commit', async () => {
    const { bridge, store } = createBridgeFixture();
    const configure = vi.fn();
    bridge.deps.configureDualApproval = configure;
    bridge.deps.supportsDualApproval = () => true;
    await bridge.configure({ cloudSyncEnabled: true, remoteControlEnabled: false });
    const support = { enabled: true, protocolVersions: [REMOTE_PROTOCOL_VERSION],
      capabilities: [RemoteCapability.SameAccountAccess, RemoteCapability.DualApproval] };
    await bridge.refreshCapabilities(support);
    const put = store.put.bind(store);
    const spy = vi.spyOn(store, 'put').mockImplementation((key, value) => {
      if (key.startsWith('dualApprovalCapability:')) throw new Error('storage unavailable');
      put(key, value);
    });
    await bridge.configure({ remoteControlEnabled: true });
    expect(bridge.state().remoteControlEnabled).toBe(true);
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false, projectionSupported: false }));
    expect(bridge.lastCapabilityCheck).toBe(0);
    spy.mockRestore();
    await bridge.refreshCapabilities(support);
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, projectionSupported: true }));
  });

  it('advertises only session.read + sync capabilities and never calls /commands/claim when cloudSync is ON and remoteControl is OFF', async () => {
    const { bridge, request } = createBridgeFixture({
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
      defaultRemoteControlEnabled: false,
    });

    await bridge.configure({ cloudSyncEnabled: true, remoteControlEnabled: false });
    bridge.inputCapabilities = ['input_schema_v2', 'model_selection_v1', 'input_attachments_v1'];
    const state = bridge.state();
    expect(state).toMatchObject({
      enabled: true,
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
    });

    const advertised: string[] = bridge.advertisedCapabilities();
    expect(advertised).toContain('session.read');
    expect(advertised).toContain('input_schema_v2');
    expect(advertised).not.toContain('session.create');
    expect(advertised).not.toContain('session.continue');
    expect(advertised).not.toContain('run.cancel');
    expect(advertised).not.toContain('approval.respond');
    expect(advertised).not.toContain('question.respond');
    expect(advertised).not.toContain('agent_selection_v1');
    expect(advertised).not.toContain('agent_settings_v1');

    // claim() short-circuits with zero HTTP requests
    await bridge.claim();
    const claimCalls = request.mock.calls.filter(([, pathname]) => pathname.endsWith('/commands/claim'));
    expect(claimCalls).toHaveLength(0);
  });

  it('rejects enabling remoteControlEnabled when cloudSyncEnabled is false, and enforces atomic cascading disable', async () => {
    const { bridge, directory } = createBridgeFixture({
      authAccessPolicy: AuthAccessPolicy.LegacyOptional,
      defaultRemoteControlEnabled: false,
    });

    await bridge.configure({ cloudSyncEnabled: false, remoteControlEnabled: false });
    expect(bridge.state()).toMatchObject({
      enabled: false,
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });

    await expect(bridge.configure({ remoteControlEnabled: true }))
      .rejects.toThrow(RemoteSettingsError.CloudSyncRequired);

    // Enabling both together succeeds and advertises command capabilities
    await bridge.configure({
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
      workspace: { path: directory, name: 'Workspace' },
    });
    expect(bridge.state()).toMatchObject({
      enabled: true,
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
    });
    const fullCaps: string[] = bridge.advertisedCapabilities();
    expect(fullCaps).toContain('session.read');
    expect(fullCaps).toContain('session.create');
    expect(fullCaps).toContain('session.continue');
    expect(fullCaps).toContain('run.cancel');
    expect(fullCaps).toContain('approval.respond');

    // Turning off remoteControl keeps cloudSync ON
    await bridge.configure({ remoteControlEnabled: false });
    expect(bridge.state()).toMatchObject({
      enabled: true,
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
    });
    expect(bridge.advertisedCapabilities()).not.toContain('session.create');

    // Re-enable both then turn off cloudSync -> remoteControl cascades to false
    await bridge.configure({ remoteControlEnabled: true });
    expect(bridge.state().remoteControlEnabled).toBe(true);
    await bridge.configure({ cloudSyncEnabled: false });
    expect(bridge.state()).toMatchObject({
      enabled: false,
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });
  });

  it('keeps legacy installations disabled even if an older target settings entry has enabled=true without explicit desktopStartup consent', async () => {
    const { bridge, store } = createBridgeFixture({
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
      cloudSyncDefaultPolicy: CloudSyncDefaultPolicy.LegacyDefaultOff,
      defaultRemoteControlEnabled: false,
    });
    bridge.targetId = 'target-legacy';
    store.put(`settings:target-legacy:${owner.userId}:${owner.scopeKey}`, {
      enabled: true,
      name: 'host.local',
      workspaces: [],
      settingsVersion: '1',
    });
    bridge.owner = null;
    bridge.ensureAccount();
    bridge.targetId = 'target-legacy';

    expect(bridge.state()).toMatchObject({
      enabled: false,
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });

    await bridge.configure({ cloudSyncEnabled: true });
    expect(bridge.state()).toMatchObject({
      enabled: true,
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
    });
  });
});
