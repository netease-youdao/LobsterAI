import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { RemoteHistoryRestore, RemoteInitializationFailure as Failure, RemoteSecurityJournalFile } from '../../shared/remote/constants';
import { detachRemoteSidecars, hasUnrestoredRemoteSidecars, rollbackRemoteSidecarDetach } from '../libs/dataMigration/archiveWhitelist';
import { detachRemoteHistory } from '../libs/dataMigration/remoteHistoryRestore';
import { type IdentityCipher, identityDirectory, loadRemoteIdentity, parseIdentity, RemoteIdentityError, remoteIdentityRoot } from './installationIdentity';
import { profileCipher, saveRecoveredEnvelope } from './remoteProfileCipher';
import { type RemoteSecurityCommit, RemoteSecurityJournal, RemoteSecurityRecovery } from './remoteSecurityJournal';
import type { RemoteStore } from './remoteStore';

export function hasIdentityEvidence(store: RemoteStore): boolean {
  return Boolean(store.db.prepare(`SELECT 1 FROM remote_state WHERE key IN
    ('databaseInstance','databaseCheckpoint','securityJournalMigrated','securityJournalHead','securityJournalConflict')
    OR key LIKE 'ownershipProof:%' LIMIT 1`).get()
    || store.db.prepare('SELECT 1 FROM remote_ownership_pending WHERE database_id IS NOT NULL LIMIT 1').get());
}

function readBounded(filename: string): Buffer {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || !stat.size || stat.size > 65536) throw new RemoteIdentityError(Failure.IdentityInvalid);
  return fs.readFileSync(filename);
}

interface Options {
  appData: string;
  userData: string;
  store: RemoteStore;
  cipher: IdentityCipher;
  assertCurrent(): void;
  probe(userData: string, bytes: Buffer[]): Promise<string[] | null>;
}

/** Called exclusively for an explicit enable, while the bridge is offline and the app owns its profile lock. */
export async function recoverRemoteIdentity({ appData, userData, store, cipher, assertCurrent, probe }: Options): Promise<void> {
  assertCurrent();
  const namespace = store.get<string>(RemoteHistoryRestore.NamespaceKey);
  const root = remoteIdentityRoot(appData, namespace);
  const directory = identityDirectory(root, userData);
  const identityFile = path.join(directory, 'identity.bin');
  // Missing files, incomplete publications and a broken native key store require different handling.
  const original = readBounded(identityFile);
  const pending = store.get<{ namespace: string; identityHash: string }>(RemoteHistoryRestore.PendingDetach);
  const identityHash = createHash('sha256').update(original).digest('hex');
  if (pending) {
    if (namespace || hasIdentityEvidence(store) || pending.identityHash !== identityHash) throw new RemoteIdentityError(Failure.IdentityInvalid);
    remoteIdentityRoot(appData, pending.namespace); // Validate the local namespace before resolving any paths.
    rollbackRemoteSidecarDetach(userData, pending.namespace);
    store.remove(RemoteHistoryRestore.PendingDetach);
  }
  const currentCipher = profileCipher(directory, cipher);
  if (!cipher.isEncryptionAvailable()) throw new RemoteIdentityError(Failure.SecureStorageUnavailable);
  const challenge = randomUUID();
  if (cipher.decryptString(cipher.encryptString(challenge)) !== challenge) throw new RemoteIdentityError(Failure.SecureStorageUnavailable);
  try { loadRemoteIdentity(root, userData, currentCipher, false); return; }
  catch (error) { if (!(error instanceof RemoteIdentityError) || error.failure !== Failure.IdentityUnreadable) throw error; }

  const filenames = [identityFile];
  const checkpoint = path.join(directory, 'checkpoint.bin');
  if (fs.existsSync(checkpoint)) filenames.push(checkpoint);
  const registrations = path.join(directory, 'registrations');
  if (fs.existsSync(registrations)) {
    for (const name of fs.readdirSync(registrations)) {
      if (!/^[a-f0-9]{64}\.bin$/u.test(name)) throw new RemoteIdentityError(Failure.IdentityInvalid);
      filenames.push(path.join(registrations, name));
    }
  }
  const bytes = filenames.map(readBounded);
  const recovered = await probe(userData, bytes);
  assertCurrent();
  if (namespace !== store.get(RemoteHistoryRestore.NamespaceKey)
    || !bytes.every((value, i) => value.equals(readBounded(filenames[i])))) throw new RemoteIdentityError(Failure.IdentityInvalid);
  if (recovered && hasIdentityEvidence(store)) {
    const id = parseIdentity(recovered[0]);
    if (id.databaseId !== store.get('databaseInstance') || recovered.length !== bytes.length) throw new RemoteIdentityError(Failure.IdentityInvalid);
    for (let i = 1; i < recovered.length; i++) {
      if (filenames[i] === checkpoint) continue;
      const registration = parseIdentity(recovered[i]);
      if (registration.databaseId !== id.databaseId || registration.installationId !== JSON.parse(recovered[i]).registrationScope) {
        throw new RemoteIdentityError(Failure.IdentityInvalid);
      }
    }
    const count = store.get<number>('databaseCheckpoint') ?? 0;
    if (!Number.isSafeInteger(count) || count < 0 || (filenames.includes(checkpoint) ? recovered[1] : '0') !== String(count)) {
      throw new RemoteIdentityError(Failure.IdentityInvalid);
    }
    const journalFile = (name: string) => {
      const file = path.join(directory, 'security-v1', name);
      return fs.existsSync(file) ? readBounded(file).toString('utf8') : null;
    };
    const journal = new RemoteSecurityJournal(id, {
      read: async () => ({ current: journalFile(RemoteSecurityJournalFile.Current), previous: journalFile(RemoteSecurityJournalFile.Previous) }),
      replace: async () => { throw new RemoteIdentityError(Failure.IdentityInvalid); }, close: () => {},
    }, true);
    const result = await journal.initialize({ head: store.get<RemoteSecurityCommit>('securityJournalHead'), restored: false,
      hasConflict: store.get('securityJournalConflict') === true });
    assertCurrent();
    if (result.status !== RemoteSecurityRecovery.Ready) throw new RemoteIdentityError(Failure.IdentityInvalid);
    // Publish the identity envelope last; partial writes cannot activate the recovered identity.
    for (let i = recovered.length - 1; i >= 0; i--) saveRecoveredEnvelope(directory, cipher, bytes[i], recovered[i]);
    return;
  }
  if (hasIdentityEvidence(store) || namespace || hasUnrestoredRemoteSidecars(userData)) throw new RemoteIdentityError(Failure.IdentityUnreadable);

  const fresh = randomUUID();
  await store.waitRunRecovery();
  if (!await store.verifyExecutionDatabaseHealth()) throw new RemoteIdentityError(Failure.LocalStorageUnavailable);
  await store.pauseSyncTargetProjection();
  assertCurrent();
  const evidenceRoot = path.join(userData, 'remote-restore-evidence');
  fs.mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(evidenceRoot).isDirectory()) throw new RemoteIdentityError(Failure.LocalStorageUnavailable);
  await store.db.backup(path.join(evidenceRoot, fresh + '.sqlite'));
  assertCurrent();
  if (hasIdentityEvidence(store) || store.get(RemoteHistoryRestore.NamespaceKey) || !original.equals(readBounded(identityFile))) {
    throw new RemoteIdentityError(Failure.IdentityInvalid);
  }
  loadRemoteIdentity(remoteIdentityRoot(appData, fresh), userData, cipher);
  store.history.close();
  // SQLite rolls back an interrupted transaction. This durable intent lets the next explicit
  // enable also roll back the corresponding filesystem moves before attempting recovery again.
  store.put(RemoteHistoryRestore.PendingDetach, { namespace: fresh, identityHash });
  const rollback = detachRemoteSidecars(userData, fresh);
  try {
    store.db.transaction(() => {
      detachRemoteHistory(store.db, fresh, false);
      store.put(RemoteHistoryRestore.NewTasksOnly, true);
    })();
  } catch (error) { rollback(); store.remove(RemoteHistoryRestore.PendingDetach); throw error; }
}
