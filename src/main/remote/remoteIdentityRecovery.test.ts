import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { RemoteHistoryRestore, RemoteSecurityJournalFile } from '../../shared/remote/constants';
import { identityDirectory, loadRemoteIdentity, remoteIdentityRoot } from './installationIdentity';
import { recoverRemoteIdentity } from './remoteIdentityRecovery';
import { profileCipher } from './remoteProfileCipher';
import { RemoteSecurityCoordinator } from './remoteSecurityCoordinator';
import { RemoteSecurityJournal } from './remoteSecurityJournal';
import { RemoteStore } from './remoteStore';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function protection(prefix: string) {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(prefix + value),
    decryptString: (bytes: Buffer) => {
      const text = bytes.toString();
      if (!text.startsWith(prefix)) throw new Error('mismatch');
      return text.slice(prefix.length);
    },
  };
}

function setup() {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-recovery-'));
  const userData = path.join(appData, 'profile');
  fs.mkdirSync(userData);
  const db = new Database(path.join(userData, 'lobsterai.sqlite'));
  cleanup.push(() => { db.close(); fs.rmSync(appData, { recursive: true, force: true }); });
  db.exec('CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,claude_session_id TEXT);');
  db.exec('CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);');
  const store = new RemoteStore(db);
  const old = protection('old:');
  const cipher = protection('current:');
  const original = loadRemoteIdentity(appData, userData, old);
  const directory = identityDirectory(appData, userData);
  const owner = { userId: 'alice', scopeKey: 'personal' };
  const probe = vi.fn(async (_userData: string, _bytes: Buffer[]): Promise<string[] | null> => null);
  const args = { appData, userData, store, cipher, probe, assertCurrent: vi.fn() };
  return { ...args, db, old, owner, original, directory, recover: () => recoverRemoteIdentity(args) };
}

test('unbound database keeps history and old ciphertext, archives old work and accepts a new identity after restart', async () => {
  const f = setup();
  f.db.exec("INSERT INTO cowork_sessions VALUES ('old','task',1,1,'idle','dsh:old')");
  f.store.transaction(() => f.store.assignNew('old', f.owner, 'local_create'));
  f.store.put('inbox:old', { accepted: true });
  const original = fs.readFileSync(path.join(f.directory, 'identity.bin'));
  await f.recover();
  const namespace = f.store.get<string>(RemoteHistoryRestore.NamespaceKey)!;
  const next = loadRemoteIdentity(remoteIdentityRoot(f.appData, namespace), f.userData, f.cipher, false);
  expect(next.databaseId).not.toBe(f.original.databaseId);
  expect(f.store.get(RemoteHistoryRestore.NewTasksOnly)).toBe(true);
  expect(f.store.assertHistoryReader('old', f.owner)).toBe(true);
  expect(() => f.store.assertActor('old', f.owner)).toThrow();
  expect(f.store.get('inbox:old')).toBeNull();
  expect(f.db.prepare('SELECT claude_session_id FROM cowork_sessions').pluck().get()).toBe('dsh:old');
  expect(fs.readFileSync(path.join(f.directory, 'identity.bin'))).toEqual(original);
  const backup = new Database(path.join(f.userData, 'remote-restore-evidence', namespace + '.sqlite'), { readonly: true });
  try { expect(backup.prepare("SELECT 1 FROM remote_state WHERE key='inbox:old'").pluck().get()).toBe(1); }
  finally { backup.close(); }
  const reopened = new Database(f.db.name);
  const restarted = new RemoteStore(reopened);
  let anchor: string | null = null;
  const journal = new RemoteSecurityJournal(next, {
    read: async () => ({ current: anchor, previous: null }),
    replace: async (_expected, content) => { anchor = content; }, close: () => {},
  }, true);
  const coordinator = new RemoteSecurityCoordinator(restarted, journal, next, 0);
  try {
    await coordinator.available();
    restarted.transaction(() => {
      reopened.exec("INSERT INTO cowork_sessions VALUES ('new','task',2,2,'idle',null)");
      restarted.assignNew('new', f.owner, 'local_create');
    });
    expect(restarted.owner('new')).toEqual(f.owner);
    expect(restarted.get('ownershipProof:new')).toBeTruthy();
    expect(restarted.get('ownershipProof:old')).toBeNull();
    expect(restarted.get('inbox:old')).toBeNull();
  } finally { coordinator.close(); reopened.close(); }
  await f.recover();
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBe(namespace);
});

test('matched old profile rewraps the same bound identity only after checking the journal', async () => {
  const f = setup();
  f.store.put('databaseInstance', f.original.databaseId);
  const folder = path.join(f.directory, 'security-v1');
  fs.mkdirSync(folder);
  const journal = new RemoteSecurityJournal(f.original, {
    read: async () => ({ current: null, previous: null }),
    replace: async (_expected, content) => fs.writeFileSync(path.join(folder, RemoteSecurityJournalFile.Current), content),
    close: () => {},
  }, true);
  await journal.initialize({ restored: false, hasConflict: false, head: null, legacyCheckpointVerified: true });
  f.probe.mockImplementation(async (_profile, bytes) => bytes.map(f.old.decryptString));
  await f.recover();
  expect(loadRemoteIdentity(f.appData, f.userData, profileCipher(f.directory, f.cipher), false)).toEqual(f.original);
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
});

test.each(['unmatched', 'damaged journal', 'mismatched database'])('keeps existing binding on %s', async mode => {
  const f = setup();
  f.store.put('databaseInstance', mode === 'mismatched database' ? 'other' : f.original.databaseId);
  if (mode !== 'unmatched') f.probe.mockImplementation(async (_profile, bytes) => bytes.map(f.old.decryptString));
  await expect(f.recover()).rejects.toThrow();
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  expect(fs.existsSync(path.join(f.directory, 'recovered-envelopes'))).toBe(false);
});

test('an account change during the profile check leaves the active database alone', async () => {
  const f = setup();
  f.probe.mockImplementation(async () => {
    f.assertCurrent.mockImplementation(() => { throw new Error('Account changed'); });
    return null;
  });
  await expect(f.recover()).rejects.toThrow('Account changed');
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
});

test('a retry rolls back interrupted sidecar moves before checking the old profile again', async () => {
  const f = setup();
  const namespace = randomUUID();
  const saved = path.join(f.userData, 'remote-restore-evidence', namespace);
  fs.mkdirSync(saved, { recursive: true });
  fs.writeFileSync(path.join(saved, 'remote-control.sqlite'), 'original sidecar');
  fs.writeFileSync(path.join(saved, 'recovery-incomplete'), '');
  const identityHash = createHash('sha256').update(fs.readFileSync(path.join(f.directory, 'identity.bin'))).digest('hex');
  f.store.put(RemoteHistoryRestore.PendingDetach, { namespace, identityHash });
  f.probe.mockRejectedValue(new Error('candidate temporarily unavailable'));
  await expect(f.recover()).rejects.toThrow('temporarily unavailable');
  expect(fs.readFileSync(path.join(f.userData, 'remote-control.sqlite'), 'utf8')).toBe('original sidecar');
  expect(fs.existsSync(path.join(saved, 'recovery-incomplete'))).toBe(false);
  expect(f.store.get(RemoteHistoryRestore.PendingDetach)).toBeNull();
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
});
