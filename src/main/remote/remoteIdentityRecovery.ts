import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { RemoteHistoryRestore, RemoteInitializationFailure as Failure, type RemoteOwner, RemoteSecurityJournalFile } from '../../shared/remote/constants';
import { detachRemoteSidecars, hasUnrestoredRemoteSidecars, rollbackRemoteSidecarDetach } from '../libs/dataMigration/archiveWhitelist';
import { detachRemoteHistory } from '../libs/dataMigration/remoteHistoryRestore';
import {
  type IdentityCipher,
  identityDirectory,
  loadRemoteIdentity,
  parseIdentity,
  RemoteIdentityError,
  RemoteIdentityErrorReason,
  remoteIdentityRoot,
} from './installationIdentity';
import { syncOsCryptKeyRing } from './remoteOsCryptKeyBackup';
import { profileCipher, saveRecoveredEnvelope } from './remoteProfileCipher';
import { RemoteProfileProbeKind, type RemoteProfileProbeOptions } from './remoteProfileProbe';
import { type RemoteSecurityCommit, RemoteSecurityJournal, RemoteSecurityRecovery } from './remoteSecurityJournal';
import type { RemoteStore } from './remoteStore';

export const RemoteIdentityRecoveryMode = {
  LosslessOnly: 'lossless_only',
  Enable: 'enable',
  ExplicitReset: 'explicit_reset',
} as const;
export type RemoteIdentityRecoveryMode = typeof RemoteIdentityRecoveryMode[keyof typeof RemoteIdentityRecoveryMode];

export const RemoteIdentityRecoveryOutcome = {
  AlreadyReadable: 'already_readable',
  RecoveredLossless: 'recovered_lossless',
  ResetCompleted: 'reset_completed',
} as const;
export type RemoteIdentityRecoveryOutcome = typeof RemoteIdentityRecoveryOutcome[keyof typeof RemoteIdentityRecoveryOutcome];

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

interface PendingDetachRecord {
  namespace: string;
  previousNamespace?: string | null;
  identityHash: string | null;
}

interface Options {
  appData: string;
  userData: string;
  store: RemoteStore;
  cipher: IdentityCipher;
  assertCurrent(): void;
  probe(userData: string, bytes: Buffer[], options?: RemoteProfileProbeOptions): Promise<string[] | null>;
  mode?: RemoteIdentityRecoveryMode;
  owner?: RemoteOwner | null;
  route?: string | null;
  syncKeyRing?: (identityDir: string, userData: string) => void;
}

const defaultSyncKeyRing = (identityDir: string, userData: string): void => {
  if (process.platform === 'win32') syncOsCryptKeyRing(identityDir, userData);
};

/**
 * Recover unreadable or invalid remote credentials while the bridge is offline and the app owns its profile lock.
 * - `lossless_only`: only rewraps cryptographically verified original material; never detaches or resets.
 * - `enable`: lossless probe first; only detaches an unbound database with no prior identity evidence.
 * - `explicit_reset`: user-confirmed reset; tries lossless recovery first when possible, otherwise archives
 *   the current SQLite + sidecars and creates a fresh isolated identity namespace with `NewTasksOnly: true`.
 */
export async function recoverRemoteIdentity({
  appData,
  userData,
  store,
  cipher,
  assertCurrent,
  probe,
  mode = RemoteIdentityRecoveryMode.Enable,
  owner = null,
  route = null,
  syncKeyRing = defaultSyncKeyRing,
}: Options): Promise<RemoteIdentityRecoveryOutcome> {
  assertCurrent();
  const explicitReset = mode === RemoteIdentityRecoveryMode.ExplicitReset;
  const losslessOnly = mode === RemoteIdentityRecoveryMode.LosslessOnly;
  const namespace = store.get<string>(RemoteHistoryRestore.NamespaceKey);
  const root = remoteIdentityRoot(appData, namespace);
  const directory = identityDirectory(root, userData);
  const identityFile = path.join(directory, 'identity.bin');

  // Missing files, incomplete publications and a broken native key store require different handling.
  let original: Buffer | null = null;
  if (explicitReset) {
    try { original = readBounded(identityFile); } catch { original = null; }
  } else {
    original = readBounded(identityFile);
  }
  const pending = store.get<PendingDetachRecord>(RemoteHistoryRestore.PendingDetach);
  const identityHash = original ? createHash('sha256').update(original).digest('hex') : null;
  if (pending) {
    const expectedPreviousNamespace = pending.previousNamespace ?? null;
    if (!explicitReset) {
      if (namespace || hasIdentityEvidence(store) || pending.identityHash !== identityHash) {
        throw new RemoteIdentityError(Failure.IdentityInvalid);
      }
    } else if (namespace !== expectedPreviousNamespace || pending.identityHash !== identityHash) {
      throw new RemoteIdentityError(Failure.IdentityInvalid);
    }
    remoteIdentityRoot(appData, pending.namespace); // Validate the local namespace before resolving any paths.
    rollbackRemoteSidecarDetach(userData, pending.namespace);
    store.remove(RemoteHistoryRestore.PendingDetach);
  }

  const currentCipher = profileCipher(directory, cipher);
  if (!cipher.isEncryptionAvailable()) throw new RemoteIdentityError(Failure.SecureStorageUnavailable);
  const challenge = randomUUID();
  if (cipher.decryptString(cipher.encryptString(challenge)) !== challenge) {
    throw new RemoteIdentityError(Failure.SecureStorageUnavailable);
  }

  let needsLosslessProbe = false;
  try {
    loadRemoteIdentity(root, userData, currentCipher, false);
    syncKeyRing(directory, userData);
    return RemoteIdentityRecoveryOutcome.AlreadyReadable;
  } catch (error) {
    if (error instanceof RemoteIdentityError && error.failure === Failure.IdentityUnreadable) {
      needsLosslessProbe = original !== null;
    } else if (explicitReset && error instanceof RemoteIdentityError && error.failure === Failure.IdentityInvalid) {
      needsLosslessProbe = false;
    } else {
      throw error;
    }
  }

  if (needsLosslessProbe && original !== null) {
    let filenames: string[] = [identityFile];
    let kinds: RemoteProfileProbeKind[] = [RemoteProfileProbeKind.Identity];
    let canProbe = true;
    const checkpoint = path.join(directory, 'checkpoint.bin');
    if (fs.existsSync(checkpoint)) {
      filenames.push(checkpoint);
      kinds.push(RemoteProfileProbeKind.Checkpoint);
    }
    const registrations = path.join(directory, 'registrations');
    if (fs.existsSync(registrations)) {
      for (const name of fs.readdirSync(registrations)) {
        if (!/^[a-f0-9]{64}\.bin$/u.test(name)) {
          if (explicitReset) { canProbe = false; break; }
          throw new RemoteIdentityError(Failure.IdentityInvalid);
        }
        filenames.push(path.join(registrations, name));
        kinds.push(RemoteProfileProbeKind.Registration);
      }
    }

    if (canProbe) {
      let bytes: Buffer[] | null = null;
      try {
        bytes = filenames.map(readBounded);
      } catch (error) {
        if (!explicitReset) throw error;
        filenames = [];
        kinds = [];
      }

      if (bytes && bytes.length) {
        const preDecrypted: Array<string | null> = bytes.map(buffer => {
          try { return currentCipher.decryptString(buffer); } catch { return null; }
        });
        const pendingIndices = preDecrypted.map((value, index) => (value === null ? index : -1)).filter(index => index >= 0);
        const pendingBytes = pendingIndices.map(index => bytes![index]);
        const pendingKinds = pendingIndices.map(index => kinds[index]);

        let probedValues: string[] | null = null;
        if (pendingBytes.length) {
          try {
            probedValues = await probe(userData, pendingBytes, { identityDir: directory, kinds: pendingKinds });
          } catch (error) {
            if (!explicitReset) throw error;
            // A timeout, failed child or rejected positive match is not evidence
            // that the original identity is lost. Keep its history writable.
            if (!(error instanceof RemoteIdentityError && (
              error.diagnosticReason === RemoteIdentityErrorReason.ProbeNoCandidate
              || error.diagnosticReason === RemoteIdentityErrorReason.ProbeNoMatch
            ))) {
              throw new RemoteIdentityError(Failure.IdentityUnreadable, RemoteIdentityErrorReason.ProbeIncomplete);
            }
          }
        } else {
          probedValues = [];
        }
        assertCurrent();

        if (probedValues && probedValues.length === pendingIndices.length) {
          const recovered = [...preDecrypted];
          for (let i = 0; i < pendingIndices.length; i++) recovered[pendingIndices[i]] = probedValues[i];
          const allRecovered = recovered.every((value): value is string => typeof value === 'string');
          const filesUnchanged = namespace === store.get(RemoteHistoryRestore.NamespaceKey)
            && bytes.every((value, i) => {
              try { return value.equals(readBounded(filenames[i])); } catch { return false; }
            });
          if (!filesUnchanged) throw new RemoteIdentityError(Failure.IdentityInvalid);

          if (allRecovered && hasIdentityEvidence(store)) {
            let losslessValid = true;
            try {
              const id = parseIdentity(recovered[0]);
              if (id.databaseId !== store.get('databaseInstance') || recovered.length !== bytes.length) {
                throw new RemoteIdentityError(Failure.IdentityInvalid);
              }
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
              const result = await journal.initialize({
                head: store.get<RemoteSecurityCommit>('securityJournalHead'),
                restored: false,
                hasConflict: store.get('securityJournalConflict') === true,
              });
              assertCurrent();
              if (result.status !== RemoteSecurityRecovery.Ready) throw new RemoteIdentityError(Failure.IdentityInvalid);
            } catch (error) {
              if (!explicitReset) throw error;
              losslessValid = false;
            }
            if (losslessValid) {
              // Publish the identity envelope last; partial writes cannot activate the recovered identity.
              for (let i = recovered.length - 1; i >= 0; i--) saveRecoveredEnvelope(directory, cipher, bytes[i], recovered[i]);
              syncKeyRing(directory, userData);
              return RemoteIdentityRecoveryOutcome.RecoveredLossless;
            }
          }
        } else if (!explicitReset) {
          if (namespace !== store.get(RemoteHistoryRestore.NamespaceKey)
            || !bytes.every((value, i) => value.equals(readBounded(filenames[i])))) {
            throw new RemoteIdentityError(Failure.IdentityInvalid);
          }
        }
      }
    }
  }

  if (losslessOnly) {
    throw new RemoteIdentityError(Failure.IdentityUnreadable, RemoteIdentityErrorReason.ProbeNoMatch);
  }
  if (!explicitReset && (hasIdentityEvidence(store) || namespace || hasUnrestoredRemoteSidecars(userData))) {
    throw new RemoteIdentityError(Failure.IdentityUnreadable, RemoteIdentityErrorReason.BlockedByEvidence);
  }
  if (explicitReset && hasUnrestoredRemoteSidecars(userData)) {
    throw new RemoteIdentityError(Failure.LocalStorageUnavailable);
  }

  const fresh = randomUUID();
  await store.waitRunRecovery();
  if (!await store.verifyExecutionDatabaseHealth()) throw new RemoteIdentityError(Failure.LocalStorageUnavailable);
  await store.pauseSyncTargetProjection();
  assertCurrent();
  const evidenceRoot = path.join(userData, 'remote-restore-evidence');
  fs.mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(evidenceRoot).isDirectory()) throw new RemoteIdentityError(Failure.LocalStorageUnavailable);
  await store.db.backup(path.join(evidenceRoot, `${fresh}.sqlite`));
  assertCurrent();
  if (!explicitReset) {
    if (hasIdentityEvidence(store) || store.get(RemoteHistoryRestore.NamespaceKey) || !original || !original.equals(readBounded(identityFile))) {
      throw new RemoteIdentityError(Failure.IdentityInvalid);
    }
  } else {
    const currentHash = (() => {
      try { return createHash('sha256').update(readBounded(identityFile)).digest('hex'); } catch { return null; }
    })();
    if (store.get(RemoteHistoryRestore.NamespaceKey) !== namespace || currentHash !== identityHash) {
      throw new RemoteIdentityError(Failure.IdentityInvalid);
    }
  }

  const freshRoot = remoteIdentityRoot(appData, fresh);
  loadRemoteIdentity(freshRoot, userData, cipher);
  syncKeyRing(identityDirectory(freshRoot, userData), userData);
  store.history.close();
  // SQLite rolls back an interrupted transaction. This durable intent lets the next explicit
  // enable/reset also roll back the corresponding filesystem moves before attempting recovery again.
  store.put(RemoteHistoryRestore.PendingDetach, { namespace: fresh, previousNamespace: namespace, identityHash });
  const rollback = detachRemoteSidecars(userData, fresh);
  try {
    store.db.transaction(() => {
      detachRemoteHistory(
        store.db,
        fresh,
        false,
        explicitReset && owner
          ? { preserveWritableForOwner: owner, currentRoute: route }
          : undefined,
      );
      store.put(RemoteHistoryRestore.NewTasksOnly, true);
    })();
  } catch (error) { rollback(); store.remove(RemoteHistoryRestore.PendingDetach); throw error; }
  return RemoteIdentityRecoveryOutcome.ResetCompleted;
}
