import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type Database from 'better-sqlite3';

import { RemoteHistoryRestore, type RemoteOwner, RemoteSecurityJournalFile } from '../../shared/remote/constants';
import { detachRemoteSidecars, hasUnrestoredRemoteSidecars, rollbackRemoteSidecarDetach } from '../libs/dataMigration/archiveWhitelist';
import { detachRemoteHistory } from '../libs/dataMigration/remoteHistoryRestore';
import { type IdentityCipher, identityDirectory, loadRemoteIdentity, remoteIdentityRoot } from './installationIdentity';
import { profileCipher } from './remoteProfileCipher';
import { RemoteSecurityHistoryMismatch, RemoteSecurityJournal } from './remoteSecurityJournal';
import { type ReadCloudSyncPreferenceOptions, readCloudSyncStartupPreference, saveCloudSyncStartupPreference } from './remoteStartupPreference';

interface Options extends ReadCloudSyncPreferenceOptions {
  appData: string;
  userData: string;
  cipher: IdentityCipher;
  owner(): RemoteOwner | null;
  route(): string;
}

function identityFileHash(folder: string): string {
  const file = path.join(folder, 'identity.bin');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || !stat.size || stat.size > 65536) throw new Error('Invalid startup recovery identity');
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Runs once before execution stores, sidecars and the bridge open. An interrupted
 * detach must restore its own files before any of those services recreate them. */
export async function recoverStartupHistory(db: Database.Database, options: Options): Promise<void> {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_state'").get()) return;
  const read = db.prepare('SELECT value FROM remote_state WHERE key=?').pluck();
  const write = db.prepare('INSERT OR REPLACE INTO remote_state(key,value) VALUES (?,?)');
  const store = {
    db,
    get<T>(key: string): T | null {
      const value = read.get(key) as string | undefined;
      return value === undefined ? null : JSON.parse(value) as T;
    },
    put(key: string, value: unknown) { write.run(key, JSON.stringify(value)); },
  };
  const { appData, userData, cipher } = options;
  const pending = store.get<{ namespace: string; startupHistory?: boolean; identityHash?: string }>(RemoteHistoryRestore.PendingDetach);
  if (pending?.startupHistory === true) {
    if (typeof pending.namespace !== 'string') throw new Error('Invalid startup history recovery namespace');
    remoteIdentityRoot(appData, pending.namespace);
    if (store.get(RemoteHistoryRestore.NamespaceKey) || pending.identityHash !== identityFileHash(identityDirectory(appData, userData))) {
      throw new Error('Startup recovery intent does not match the active identity');
    }
    rollbackRemoteSidecarDetach(userData, pending.namespace);
    db.prepare('DELETE FROM remote_state WHERE key=?').run(RemoteHistoryRestore.PendingDetach);
  } else if (pending) return;

  if (store.get(RemoteHistoryRestore.NamespaceKey) || db.prepare(`SELECT 1 FROM remote_state WHERE
    key IN ('securityJournalHead','databaseInstance','databaseCheckpoint','securityJournalMigrated','securityJournalConflict')
    OR key GLOB 'pendingDisable:*' LIMIT 1`).get()) return;
  const folder = identityDirectory(appData, userData);
  const filename = path.join(folder, 'security-v1', RemoteSecurityJournalFile.Current);
  if (!fs.existsSync(filename) || fs.existsSync(path.join(folder, 'checkpoint.bin')) || hasUnrestoredRemoteSidecars(userData)) return;
  const current = fs.lstatSync(filename);
  if (!current.isFile() || current.size > 65536) return;
  const identity = loadRemoteIdentity(appData, userData, profileCipher(folder, cipher), false);
  const journal = new RemoteSecurityJournal(identity, {
    read: async () => ({ current: fs.readFileSync(filename, 'utf8'), previous: null }),
    replace: async () => { throw new Error('Read-only security journal inspection'); },
    close: () => {},
  }, true);
  try {
    await journal.initialize({ restored: false, hasConflict: false, head: null });
    return;
  } catch (error) {
    if (!(error instanceof RemoteSecurityHistoryMismatch)) throw error;
  }
  // Older clients could persist a revocation solely as the last control in a queue.
  // It still belongs to the original registration and must not be archived before delivery.
  if (db.prepare(`SELECT 1 FROM remote_state WHERE key GLOB 'controlQueue:*' AND
    CASE WHEN json_valid(value) THEN json_type(value,'$[#-1].enabled')='false' ELSE 1 END LIMIT 1`).get()) return;
  if (db.pragma('quick_check', { simple: true }) !== 'ok') return;

  const namespace = randomUUID();
  const root = path.join(userData, 'remote-restore-evidence');
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Invalid security recovery backup directory');
  await db.backup(path.join(root, namespace + '.sqlite'));
  loadRemoteIdentity(remoteIdentityRoot(appData, namespace), userData, cipher);
  store.put(RemoteHistoryRestore.PendingDetach, { startupHistory: true, namespace, identityHash: identityFileHash(folder) });
  const undo = detachRemoteSidecars(userData, namespace);
  try {
    db.transaction(() => {
      const owner = options.owner();
      const route = options.route();
      const preference = readCloudSyncStartupPreference(store, owner, route, options);
      const preferences = db.prepare("SELECT key,value FROM remote_state WHERE key GLOB 'desktopStartup:*'").all() as { key: string; value: string }[];
      detachRemoteHistory(db, namespace, false);
      for (const entry of preferences) write.run(entry.key, entry.value);
      if (owner && preference.cloudSyncEnabled) saveCloudSyncStartupPreference(store, owner, route, preference);
      store.put(RemoteHistoryRestore.NewTasksOnly, true);
      store.put(RemoteHistoryRestore.StartupHistoryRecovered, true);
    })();
  } catch (error) {
    undo();
    db.prepare('DELETE FROM remote_state WHERE key=?').run(RemoteHistoryRestore.PendingDetach);
    throw error;
  }
  console.info('[RemoteSecurity] Archived conflicting history and initialized a new sync identity');
}
