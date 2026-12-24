import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { RemoteHistoryRestore, RemoteInitializationFailure, RemoteSecurityJournalFile } from '../../shared/remote/constants';
import { identityDirectory, loadRemoteIdentity, RemoteIdentityError, RemoteIdentityErrorReason, remoteIdentityRoot } from './installationIdentity';
import { disableIntentKey, readRemoteDisableIntent } from './remoteDisableIntent';
import { recoverRemoteIdentity, RemoteIdentityRecoveryMode, RemoteIdentityRecoveryOutcome } from './remoteIdentityRecovery';
import { profileCipher } from './remoteProfileCipher';
import { RemoteSecurityCoordinator } from './remoteSecurityCoordinator';
import { RemoteSecurityJournal } from './remoteSecurityJournal';
import { recoverStartupHistory } from './remoteStartupHistoryRecovery';
import { readCloudSyncStartupPreference, saveCloudSyncStartupPreference } from './remoteStartupPreference';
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

async function writeStartupJournal(f: ReturnType<typeof setup>, state: 'committed' | 'pending' | 'invalid' | 'empty') {
  const folder = path.join(f.directory, 'security-v1');
  fs.mkdirSync(folder);
  const current = path.join(folder, RemoteSecurityJournalFile.Current);
  const journal = new RemoteSecurityJournal(f.original, {
    read: async () => ({ current: null, previous: null }),
    replace: async (_expected, content) => {
      if (fs.existsSync(current)) fs.copyFileSync(current, path.join(folder, RemoteSecurityJournalFile.Previous));
      fs.writeFileSync(current, content);
    },
    close: () => {},
  }, true);
  await journal.initialize({ head: null, restored: false, hasConflict: false, legacyCheckpointVerified: true });
  if (state === 'empty') return;
  const commit = await journal.prepare({ operationId: 'old-command', operationDigest: 'a'.repeat(64) });
  if (state === 'pending') return;
  await journal.finalize(commit, () => ({ head: commit, restored: false, hasConflict: false }));
  if (state === 'invalid') {
    const envelope = JSON.parse(fs.readFileSync(current, 'utf8'));
    fs.writeFileSync(current, JSON.stringify({ ...envelope, mac: '0'.repeat(64) }));
  }
}

const startupOptions = (f: ReturnType<typeof setup>) => ({
  appData: f.appData, userData: f.userData, cipher: f.old, owner: () => f.owner, route: () => 'https://example.com',
});

test('startup archives a committed external history with missing DB evidence and resumes sync without a click', async () => {
  const f = setup();
  const options = startupOptions(f);
  saveCloudSyncStartupPreference(f.store, f.owner, options.route(), { cloudSyncEnabled: true, remoteControlEnabled: false });
  f.db.exec("INSERT INTO cowork_sessions VALUES ('old','task',1,1,'idle','dsh:old')");
  f.store.transaction(() => f.store.assignNew('old', f.owner, 'local_create'));
  f.store.put('ownershipProof:old', { operationId: 'old-command' });
  f.store.put('inbox:old', { accepted: true });
  await writeStartupJournal(f, 'committed');
  fs.writeFileSync(path.join(f.userData, 'remote-control.sqlite'), 'old sidecar');
  await recoverStartupHistory(f.db, options);
  const namespace = f.store.get<string>(RemoteHistoryRestore.NamespaceKey)!;
  expect(namespace).toBeTruthy();
  expect(f.store.get(RemoteHistoryRestore.NewTasksOnly)).toBe(true);
  expect(readCloudSyncStartupPreference(f.store, f.owner, options.route())).toEqual({ cloudSyncEnabled: true, remoteControlEnabled: false });
  expect(readCloudSyncStartupPreference(f.store, f.owner, 'https://other.example').cloudSyncEnabled).toBe(false);
  expect(f.store.assertHistoryReader('old', f.owner)).toBe(true);
  expect(() => f.store.assertActor('old', f.owner)).toThrow();
  expect(f.store.get('inbox:old')).toBeNull();
  expect(fs.readFileSync(path.join(f.userData, 'remote-restore-evidence', namespace, 'remote-control.sqlite'), 'utf8')).toBe('old sidecar');
  const backup = new Database(path.join(f.userData, 'remote-restore-evidence', namespace + '.sqlite'), { readonly: true });
  try { expect(backup.prepare("SELECT 1 FROM remote_state WHERE key='inbox:old'").pluck().get()).toBe(1); }
  finally { backup.close(); }

  const root = remoteIdentityRoot(f.appData, namespace);
  const fresh = loadRemoteIdentity(root, f.userData, f.old, false);
  expect(fresh.databaseId).not.toBe(f.original.databaseId);
  await recoverStartupHistory(f.db, options);
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBe(namespace);
  expect(f.store.get(RemoteHistoryRestore.PendingDetach)).toBeNull();
});

test.each(['empty', 'pending', 'invalid'] as const)('startup leaves %s external history in place', async state => {
  const f = setup();
  await writeStartupJournal(f, state);
  const work = recoverStartupHistory(f.db, startupOptions(f));
  if (state === 'invalid') await expect(work).rejects.toThrow('Invalid external security evidence');
  else await work;
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  expect(fs.existsSync(path.join(f.userData, 'remote-restore-evidence'))).toBe(false);
});

test('startup rolls back interrupted file moves and preserves the disabled account preference', async () => {
  const f = setup(), options = startupOptions(f);
  await writeStartupJournal(f, 'committed');
  saveCloudSyncStartupPreference(f.store, f.owner, options.route(), { cloudSyncEnabled: false, remoteControlEnabled: false });
  const namespace = randomUUID();
  const folder = path.join(f.userData, 'remote-restore-evidence', namespace);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'remote-control.sqlite'), 'old ledger');
  const identityHash = createHash('sha256').update(fs.readFileSync(path.join(f.directory, 'identity.bin'))).digest('hex');
  f.store.put(RemoteHistoryRestore.PendingDetach, { startupHistory: true, namespace, identityHash: 'different' });
  await expect(recoverStartupHistory(f.db, options)).rejects.toThrow('does not match the active identity');
  expect(fs.existsSync(path.join(folder, 'remote-control.sqlite'))).toBe(true);
  f.store.put(RemoteHistoryRestore.PendingDetach, { startupHistory: true, namespace, identityHash });
  await recoverStartupHistory(f.db, options);
  expect(f.store.get(RemoteHistoryRestore.PendingDetach)).toBeNull();
  const recovered = f.store.get<string>(RemoteHistoryRestore.NamespaceKey)!;
  expect(recovered).toBeTruthy();
  expect(readCloudSyncStartupPreference(f.store, f.owner, options.route()).cloudSyncEnabled).toBe(false);
  expect(fs.readFileSync(path.join(f.userData, 'remote-restore-evidence', recovered, 'remote-control.sqlite'), 'utf8')).toBe('old ledger');
});

test('startup preserves a legacy queued revocation for another account on its original device', async () => {
  const f = setup();
  await writeStartupJournal(f, 'committed');
  const key = 'controlQueue:old-target:other:personal';
  f.store.put(key, [{ id: 'disable', enabled: false }]);
  await recoverStartupHistory(f.db, startupOptions(f));
  expect(f.store.get(key)).toEqual([{ id: 'disable', enabled: false }]);
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
});

test('a failed database detach restores sidecars, consent and the previous identity before startup continues', async () => {
  const f = setup();
  await writeStartupJournal(f, 'committed');
  f.store.put('inbox:old', { accepted: true });
  fs.writeFileSync(path.join(f.userData, 'remote-control.sqlite'), 'old ledger');
  f.db.exec(`CREATE TRIGGER fail_recovery BEFORE INSERT ON remote_state
    WHEN NEW.key='${RemoteHistoryRestore.NewTasksOnly}' BEGIN SELECT RAISE(ABORT,'simulated failure'); END`);
  await expect(recoverStartupHistory(f.db, startupOptions(f))).rejects.toThrow('simulated failure');
  expect(fs.readFileSync(path.join(f.userData, 'remote-control.sqlite'), 'utf8')).toBe('old ledger');
  expect(f.store.get('inbox:old')).toEqual({ accepted: true });
  expect(f.store.get(RemoteHistoryRestore.PendingDetach)).toBeNull();
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  f.db.exec('DROP TRIGGER fail_recovery');
  await recoverStartupHistory(f.db, startupOptions(f));
  expect(f.store.get(RemoteHistoryRestore.StartupHistoryRecovered)).toBe(true);
});

test('startup leaves a bound database and its active sidecars untouched', async () => {
  const f = setup();
  await writeStartupJournal(f, 'committed');
  f.store.put('databaseInstance', f.original.databaseId);
  f.store.put('inbox:old', { accepted: true });
  const sidecar = path.join(f.userData, 'remote-control.sqlite');
  fs.writeFileSync(sidecar, 'active ledger');
  const options = startupOptions(f);
  const owner = vi.fn(options.owner);
  await recoverStartupHistory(f.db, { ...options, owner });
  expect(owner).not.toHaveBeenCalled();
  expect(f.store.get('inbox:old')).toEqual({ accepted: true });
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  expect(fs.readFileSync(sidecar, 'utf8')).toBe('active ledger');
  expect(fs.existsSync(path.join(f.userData, 'remote-restore-evidence'))).toBe(false);
});

test('lossless-only mode never detaches an unbound database when no key backup matches', async () => {
  const f = setup();
  await expect(recoverRemoteIdentity({ ...f, mode: RemoteIdentityRecoveryMode.LosslessOnly })).rejects.toThrow();
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  expect(fs.existsSync(path.join(f.userData, 'remote-restore-evidence'))).toBe(false);
});

test('explicit reset preserves clean current-owner sessions as local-only writable, freezes unsettled/foreign/foreign-route sessions, supports second reset, and handles missing/invalid identity', async () => {
  const f = setup();
  const route = 'https://example.com';
  const otherOwner = { userId: 'bob', scopeKey: 'personal' };
  f.store.publicationOrigins.setRouteProvider(() => route);
  f.store.put('databaseInstance', f.original.databaseId);
  f.db.exec(`
    INSERT INTO cowork_sessions VALUES
      ('bound-clean','clean task',1,1,'idle','dsh:clean'),
      ('bound-unsettled','unsettled task',1,1,'idle','dsh:unsettled'),
      ('bound-approval','approval task',1,1,'idle','dsh:approval'),
      ('bound-foreign-route','staging task',1,1,'idle','dsh:staging'),
      ('bound-other-owner','bob task',1,1,'idle','dsh:bob'),
      ('bound-quarantined','quarantined task',1,1,'idle','dsh:quarantined')
  `);
  f.store.transaction(() => {
    f.store.assignNew('bound-clean', f.owner, 'local_create');
    f.store.assignNew('bound-unsettled', f.owner, 'local_create');
    f.store.assignNew('bound-approval', f.owner, 'local_create');
    f.store.assignNew('bound-foreign-route', f.owner, 'local_create');
    f.store.assignNew('bound-other-owner', otherOwner, 'local_create');
    f.store.assignNew('bound-quarantined', f.owner, 'local_create');
  });
  f.db.prepare("UPDATE cowork_session_ownership SET ownership_status='quarantined' WHERE session_id='bound-quarantined'").run();
  f.db.prepare("UPDATE remote_publication_origins SET route='https://staging.example' WHERE kind='session' AND local_id='bound-foreign-route'").run();
  f.store.put('run:bound-unsettled', { runId: 'run-1', status: 'reconciling' });
  f.store.put('approval:bound-approval:req-1', { status: 'pending' });
  f.store.put('settings:target-1:alice:personal', { enabled: false, workspaces: [] });
  f.store.put('controlQueue:target-1:alice:personal', [{ id: 'disable-1', enabled: false }]);
  f.store.put(disableIntentKey(f.owner, route), { id: 'disable-1', targetId: 'target-1' });
  expect(readRemoteDisableIntent(f.store, f.owner, route)).not.toBeNull();
  const originalBytes = fs.readFileSync(path.join(f.directory, 'identity.bin'));
  const syncKeyRing = vi.fn();

  const firstOutcome = await recoverRemoteIdentity({
    ...f,
    mode: RemoteIdentityRecoveryMode.ExplicitReset,
    owner: f.owner,
    route,
    syncKeyRing,
  });
  expect(firstOutcome).toBe(RemoteIdentityRecoveryOutcome.ResetCompleted);
  const firstNs = f.store.get<string>(RemoteHistoryRestore.NamespaceKey)!;
  expect(firstNs).toBeTruthy();
  expect(f.store.get(RemoteHistoryRestore.NewTasksOnly)).toBe(true);
  expect(readRemoteDisableIntent(f.store, f.owner, route)).toBeNull();

  // Plan A1: clean terminal session owned by the resetting account stays writable (local-only until continued).
  expect(f.store.assertHistoryReader('bound-clean', f.owner)).toBe(false);
  expect(() => f.store.assertActor('bound-clean', f.owner)).not.toThrow();
  expect(f.store.isLocalOnlyOwned('bound-clean', f.owner)).toBe(true);
  expect(f.store.sync('bound-clean')).toBeNull();
  expect(f.db.prepare("SELECT claude_session_id FROM cowork_sessions WHERE id='bound-clean'").pluck().get()).toBe('dsh:clean');

  // Unsettled, foreign-route, and other-account sessions are preserved as read-only history; quarantined stays quarantined.
  expect(f.store.assertHistoryReader('bound-unsettled', f.owner)).toBe(true);
  expect(() => f.store.assertActor('bound-unsettled', f.owner)).toThrow();
  expect(f.store.assertHistoryReader('bound-approval', f.owner)).toBe(true);
  expect(f.store.assertHistoryReader('bound-foreign-route', f.owner)).toBe(true);
  expect(f.store.assertHistoryReader('bound-other-owner', otherOwner)).toBe(true);
  expect(() => f.store.assertActor('bound-other-owner', otherOwner)).toThrow();
  expect(f.store.ownershipRecord('bound-quarantined')?.ownership_status).toBe('quarantined');

  // Re-signing on the new namespace succeeds cleanly and lets the preserved session opt back into cloud sync.
  const firstIdentity = loadRemoteIdentity(remoteIdentityRoot(f.appData, firstNs), f.userData, f.cipher, false);
  let anchor: string | null = null;
  const journal = new RemoteSecurityJournal(firstIdentity, {
    read: async () => ({ current: anchor, previous: null }),
    replace: async (_expected, content) => { anchor = content; }, close: () => {},
  }, true);
  const coordinator = new RemoteSecurityCoordinator(f.store, journal, firstIdentity, 0);
  try {
    await coordinator.available();
    expect(f.store.get('ownershipProof:bound-clean')).toBeTruthy();
    expect(f.store.get('ownershipProof:bound-unsettled')).toBeNull();
    f.store.transaction(() => f.store.enableCloudSyncForOwned('bound-clean', f.owner));
    expect(f.store.sync('bound-clean')).not.toBeNull();
    const origin = f.db.prepare("SELECT route, owner_user_id, owner_scope_key FROM remote_publication_origins WHERE kind='session' AND local_id='bound-clean'")
      .get() as { route: string | null; owner_user_id: string | null; owner_scope_key: string | null };
    expect(origin).toEqual({ route, owner_user_id: f.owner.userId, owner_scope_key: f.owner.scopeKey });
  } finally {
    coordinator.close();
  }

  // Original ciphertext stays intact on disk; new namespace identity is synced to key ring.
  expect(fs.readFileSync(path.join(f.directory, 'identity.bin'))).toEqual(originalBytes);
  expect(syncKeyRing).toHaveBeenCalledWith(identityDirectory(remoteIdentityRoot(f.appData, firstNs), f.userData), f.userData);

  // Second explicit reset when already in a restored namespace and its identity.bin is corrupted/invalid.
  const firstDir = identityDirectory(remoteIdentityRoot(f.appData, firstNs), f.userData);
  fs.writeFileSync(path.join(firstDir, 'identity.bin'), f.cipher.encryptString('{"broken":true}'));
  const secondOutcome = await recoverRemoteIdentity({
    ...f,
    mode: RemoteIdentityRecoveryMode.ExplicitReset,
    owner: f.owner,
    route,
    syncKeyRing,
  });
  expect(secondOutcome).toBe(RemoteIdentityRecoveryOutcome.ResetCompleted);
  const secondNs = f.store.get<string>(RemoteHistoryRestore.NamespaceKey)!;
  expect(secondNs).toBeTruthy();
  expect(secondNs).not.toBe(firstNs);
  expect(loadRemoteIdentity(remoteIdentityRoot(f.appData, secondNs), f.userData, f.cipher, false).databaseId).toBeTruthy();
  expect(f.store.assertHistoryReader('bound-clean', f.owner)).toBe(false);
});

test('a failed profile probe cannot turn an explicit reset into a new identity', async () => {
  const f = setup();
  f.store.put('databaseInstance', f.original.databaseId);
  f.db.exec("INSERT INTO cowork_sessions VALUES ('live','task',1,1,'idle','dsh:live')");
  f.store.transaction(() => f.store.assignNew('live', f.owner, 'local_create'));
  f.probe.mockRejectedValue(new Error('child timed out'));
  await expect(recoverRemoteIdentity({ ...f, mode: RemoteIdentityRecoveryMode.ExplicitReset }))
    .rejects.toMatchObject({ diagnosticReason: RemoteIdentityErrorReason.ProbeIncomplete });
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  expect(f.store.get(RemoteHistoryRestore.PendingDetach)).toBeNull();
  expect(fs.existsSync(path.join(f.userData, 'remote-restore-evidence'))).toBe(false);
  expect(loadRemoteIdentity(f.appData, f.userData, f.old, false)).toEqual(f.original);
  expect(() => f.store.assertActor('live', f.owner)).not.toThrow();
});

test.each([RemoteIdentityErrorReason.ProbeNoCandidate, RemoteIdentityErrorReason.ProbeNoMatch])(
  'a confirmed reset is still possible after %s', async reason => {
    const f = setup();
    f.store.put('databaseInstance', f.original.databaseId);
    f.probe.mockRejectedValue(new RemoteIdentityError(RemoteInitializationFailure.IdentityUnreadable, reason));
    await expect(recoverRemoteIdentity({ ...f, mode: RemoteIdentityRecoveryMode.ExplicitReset }))
      .resolves.toBe(RemoteIdentityRecoveryOutcome.ResetCompleted);
  },
);

test('explicit reset prefers lossless recovery when the original key backup matches', async () => {
  const f = setup();
  f.store.put('databaseInstance', f.original.databaseId);
  f.db.exec("INSERT INTO cowork_sessions VALUES ('bound-live','task',1,1,'idle','dsh:live')");
  f.store.transaction(() => f.store.assignNew('bound-live', f.owner, 'local_create'));
  const folder = path.join(f.directory, 'security-v1');
  fs.mkdirSync(folder);
  const journal = new RemoteSecurityJournal(f.original, {
    read: async () => ({ current: null, previous: null }),
    replace: async (_expected, content) => fs.writeFileSync(path.join(folder, RemoteSecurityJournalFile.Current), content),
    close: () => {},
  }, true);
  await journal.initialize({ restored: false, hasConflict: false, head: null, legacyCheckpointVerified: true });
  f.probe.mockImplementation(async (_profile, bytes) => bytes.map(f.old.decryptString));

  const outcome = await recoverRemoteIdentity({
    ...f,
    mode: RemoteIdentityRecoveryMode.ExplicitReset,
    syncKeyRing: vi.fn(),
  });
  expect(outcome).toBe(RemoteIdentityRecoveryOutcome.RecoveredLossless);
  expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  // Session stays writable (not downgraded to restored_readonly).
  expect(() => f.store.assertActor('bound-live', f.owner)).not.toThrow();
});
