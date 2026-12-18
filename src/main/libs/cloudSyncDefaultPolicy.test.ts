import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import { AuthAccessPolicy, AuthAccessPolicyStoreKey } from '../../shared/auth/constants';
import {
  CloudSyncDefaultPolicy,
  CloudSyncDefaultPolicyStoreKey,
} from '../../shared/remote/constants';
import {
  type AuthAccessPolicyKvPort,
  resolveAndPersistAuthAccessPolicy,
} from './authAccessPolicy';
import {
  parseCloudSyncDefaultPolicy,
  resolveAndPersistCloudSyncDefaultPolicy,
} from './cloudSyncDefaultPolicy';

const tempDirs: string[] = [];
const dbs: Database.Database[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-cloud-sync-policy-'));
  tempDirs.push(dir);
  return dir;
}

function createSchemaDb(): { db: Database.Database; kv: AuthAccessPolicyKvPort } {
  const db = new Database(':memory:');
  dbs.push(db);
  db.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY);
    CREATE TABLE agents (id TEXT PRIMARY KEY);
    INSERT INTO agents (id) VALUES ('main');
  `);
  const kv: AuthAccessPolicyKvPort = {
    get<T = unknown>(key: string): T | undefined {
      const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
      if (!row) return undefined;
      return JSON.parse(row.value) as T;
    },
    set<T = unknown>(key: string, value: T): void {
      db.prepare(`
        INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(key, JSON.stringify(value), Date.now());
    },
  };
  return { db, kv };
}

afterEach(() => {
  for (const db of dbs.splice(0)) {
    try { db.close(); } catch { /* ignore */ }
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('cloudSyncDefaultPolicy', () => {
  test('parses valid policies and rejects unknown values', () => {
    expect(parseCloudSyncDefaultPolicy(CloudSyncDefaultPolicy.FreshDefaultOn)).toBe(CloudSyncDefaultPolicy.FreshDefaultOn);
    expect(parseCloudSyncDefaultPolicy(CloudSyncDefaultPolicy.LegacyDefaultOff)).toBe(CloudSyncDefaultPolicy.LegacyDefaultOff);
    expect(parseCloudSyncDefaultPolicy('unknown')).toBeNull();
    expect(parseCloudSyncDefaultPolicy(undefined)).toBeNull();
  });

  test('classifies a brand-new empty install as fresh_default_on and keeps it immutable across launches', () => {
    const { db, kv } = createSchemaDb();
    const userDataDir = makeTempDir();

    const authFirst = resolveAndPersistAuthAccessPolicy(db, kv, { userDataDir });
    const syncFirst = resolveAndPersistCloudSyncDefaultPolicy(db, kv, {
      userDataDir,
      authAccessPolicyResult: authFirst,
    });

    expect(syncFirst).toEqual({
      policy: CloudSyncDefaultPolicy.FreshDefaultOn,
      alreadyPersisted: false,
      detectedLegacy: false,
    });
    expect(kv.get(CloudSyncDefaultPolicyStoreKey.Policy)).toBe(CloudSyncDefaultPolicy.FreshDefaultOn);

    // Subsequent launches after user creates sessions and logs in retain fresh_default_on.
    kv.set('privacy_agreed', true);
    db.prepare('INSERT INTO cowork_sessions (id) VALUES (?)').run('sess-1');
    const authSecond = resolveAndPersistAuthAccessPolicy(db, kv, { userDataDir });
    const syncSecond = resolveAndPersistCloudSyncDefaultPolicy(db, kv, {
      userDataDir,
      authAccessPolicyResult: authSecond,
    });
    expect(syncSecond).toEqual({
      policy: CloudSyncDefaultPolicy.FreshDefaultOn,
      alreadyPersisted: true,
      detectedLegacy: false,
    });
  });

  test('classifies an upgrade from release/2026.11.30 (auth_access_policy already login_required) as legacy_default_off', () => {
    const { db, kv } = createSchemaDb();
    const userDataDir = makeTempDir();
    // Simulate a 2026.11.30 fresh install upgrading before cloud_sync_default_policy existed.
    kv.set(AuthAccessPolicyStoreKey.Policy, AuthAccessPolicy.LoginRequired);

    const authResult = resolveAndPersistAuthAccessPolicy(db, kv, { userDataDir });
    expect(authResult.alreadyPersisted).toBe(true);
    expect(authResult.policy).toBe(AuthAccessPolicy.LoginRequired);

    const syncResult = resolveAndPersistCloudSyncDefaultPolicy(db, kv, {
      userDataDir,
      authAccessPolicyResult: authResult,
    });
    expect(syncResult).toEqual({
      policy: CloudSyncDefaultPolicy.LegacyDefaultOff,
      alreadyPersisted: false,
      detectedLegacy: true,
    });
    expect(kv.get(CloudSyncDefaultPolicyStoreKey.Policy)).toBe(CloudSyncDefaultPolicy.LegacyDefaultOff);
  });

  test('classifies pre-2026.11.30 legacy upgrades and pre-decoupling remote_state DBs as legacy_default_off', () => {
    const legacy = createSchemaDb();
    legacy.db.prepare('INSERT INTO cowork_sessions (id) VALUES (?)').run('old-task');
    const authLegacy = resolveAndPersistAuthAccessPolicy(legacy.db, legacy.kv);
    const syncLegacy = resolveAndPersistCloudSyncDefaultPolicy(legacy.db, legacy.kv, {
      authAccessPolicyResult: authLegacy,
    });
    expect(syncLegacy.policy).toBe(CloudSyncDefaultPolicy.LegacyDefaultOff);

    const remoteBeta = createSchemaDb();
    remoteBeta.db.exec('CREATE TABLE remote_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    remoteBeta.db.prepare('INSERT INTO remote_state VALUES (?, ?)').run('settings:t1:u1:personal', '{"enabled":true}');
    const authRemote = resolveAndPersistAuthAccessPolicy(remoteBeta.db, remoteBeta.kv);
    const syncRemote = resolveAndPersistCloudSyncDefaultPolicy(remoteBeta.db, remoteBeta.kv, {
      authAccessPolicyResult: authRemote,
    });
    expect(syncRemote.policy).toBe(CloudSyncDefaultPolicy.LegacyDefaultOff);
  });
});
