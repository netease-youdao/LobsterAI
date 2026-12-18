import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { AuthAccessPolicy } from '../../shared/auth/constants';
import { CloudSyncDefaultPolicy, RemoteHistoryRestore } from '../../shared/remote/constants';
import {
  normalizeCloudSyncPreference,
  resolveCloudSyncStartupPreference,
} from '../libs/mobileRemoteStartup';
import {
  hasExplicitCloudSyncStartupPreference,
  readCloudSyncStartupPreference,
  saveCloudSyncStartupPreference,
} from './remoteStartupPreference';
import { RemoteStore } from './remoteStore';

const databases: Database.Database[] = [];
afterEach(() => {
  databases.splice(0).forEach(db => db.close());
});

const owner = { userId: 'u-1', scopeKey: 'personal' };
const route = 'https://api.example.com';

function createStore() {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`
    CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER);
  `);
  return new RemoteStore(db);
}

describe('cloud sync & mobile remote startup preference decoupling', () => {
  it('enforces the invariant that remoteControlEnabled implies cloudSyncEnabled', () => {
    expect(normalizeCloudSyncPreference(false, true)).toEqual({
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });
    expect(normalizeCloudSyncPreference(true, false)).toEqual({
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
    });
    expect(normalizeCloudSyncPreference(true, true)).toEqual({
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
    });
  });

  it('defaults new installs (LoginRequired) to cloudSync ON + remoteControl OFF', () => {
    expect(resolveCloudSyncStartupPreference(owner, null, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
    })).toEqual({
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
    });
  });

  it('defaults legacy installs (LegacyOptional) and backup-restored DBs to both OFF', () => {
    expect(resolveCloudSyncStartupPreference(owner, null, {
      authAccessPolicy: AuthAccessPolicy.LegacyOptional,
    })).toEqual({
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });

    expect(resolveCloudSyncStartupPreference(owner, null, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
      requiresExplicitEnable: true,
    })).toEqual({
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });
  });

  it('migrates legacy boolean enabled preferences cleanly', () => {
    expect(resolveCloudSyncStartupPreference(owner, { enabled: true }, {
      authAccessPolicy: AuthAccessPolicy.LegacyOptional,
    })).toEqual({
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
    });

    expect(resolveCloudSyncStartupPreference(owner, { enabled: false }, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
    })).toEqual({
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });
  });

  it('persists and reads dual switches per account and route while respecting backup restore gate', () => {
    const store = createStore();

    // Fresh install default (no saved preference)
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
    })).toEqual({ cloudSyncEnabled: true, remoteControlEnabled: false });

    // Legacy install default (no saved preference)
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LegacyOptional,
    })).toEqual({ cloudSyncEnabled: false, remoteControlEnabled: false });

    // Backup restore forces explicit grant even under LoginRequired
    store.put(RemoteHistoryRestore.NamespaceKey, { restoredAt: Date.now() });
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
    })).toEqual({ cloudSyncEnabled: false, remoteControlEnabled: false });

    // Saving explicit cloud-sync-only preference persists cleanly
    saveCloudSyncStartupPreference(store, owner, route, {
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
    });
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LegacyOptional,
    })).toEqual({ cloudSyncEnabled: true, remoteControlEnabled: false });

    // Saving both enabled persists both true
    saveCloudSyncStartupPreference(store, owner, route, {
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
    });
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LegacyOptional,
    })).toEqual({ cloudSyncEnabled: true, remoteControlEnabled: true });

    // Turning off cloudSync forces remoteControl off
    saveCloudSyncStartupPreference(store, owner, route, {
      cloudSyncEnabled: false,
      remoteControlEnabled: true,
    });
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
    })).toEqual({ cloudSyncEnabled: false, remoteControlEnabled: false });
  });

  it('defaults 2026.11.30 upgrades (LoginRequired + LegacyDefaultOff) to OFF and ignores auto-persisted legacy settings.enabled=true without desktopStartup consent', () => {
    const store = createStore();
    // Simulate a pre-decoupling remote build that auto-wrote settings:<target>:<suffix> with enabled: true
    // even though the user never explicitly toggled the switch (no desktopStartup entry).
    store.db.exec(`
      CREATE TABLE remote_sync_targets(target_id TEXT PRIMARY KEY, owner_user_id TEXT, owner_scope_key TEXT, device_id TEXT, sync_target_json TEXT);
      CREATE TABLE remote_sync_target_active(owner_user_id TEXT, owner_scope_key TEXT, target_id TEXT, epoch INTEGER, PRIMARY KEY(owner_user_id, owner_scope_key));
    `);
    store.db.prepare('INSERT INTO remote_publication_routes VALUES (?,?,?,?)')
      .run(owner.userId, owner.scopeKey, route, 'space-1');
    store.db.prepare('INSERT INTO remote_sync_targets VALUES (?,?,?,?,?)')
      .run('target-1', owner.userId, owner.scopeKey, 'dev-1', JSON.stringify({ dataSpaceId: 'space-1', dataGeneration: '1' }));
    store.db.prepare('INSERT INTO remote_sync_target_active VALUES (?,?,?,?)')
      .run(owner.userId, owner.scopeKey, 'target-1', 1);
    store.put(`settings:target-1:${owner.userId}:${owner.scopeKey}`, { enabled: true });

    expect(hasExplicitCloudSyncStartupPreference(store, owner, route)).toBe(false);
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
      cloudSyncDefaultPolicy: CloudSyncDefaultPolicy.LegacyDefaultOff,
    })).toEqual({ cloudSyncEnabled: false, remoteControlEnabled: false });
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LegacyOptional,
    })).toEqual({ cloudSyncEnabled: false, remoteControlEnabled: false });

    // Explicit user opt-in in desktopStartup is honored.
    saveCloudSyncStartupPreference(store, owner, route, {
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
    });
    expect(hasExplicitCloudSyncStartupPreference(store, owner, route)).toBe(true);
    expect(readCloudSyncStartupPreference(store, owner, route, {
      authAccessPolicy: AuthAccessPolicy.LoginRequired,
      cloudSyncDefaultPolicy: CloudSyncDefaultPolicy.LegacyDefaultOff,
    })).toEqual({ cloudSyncEnabled: true, remoteControlEnabled: false });
  });
});
