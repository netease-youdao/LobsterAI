import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  RemoteHistoryRestore,
  RemoteInitializationFailure,
  RemoteSecurityJournalFile,
  RemoteSettingsError,
} from '../../shared/remote/constants';
import { identityDirectory, loadRemoteIdentity, remoteIdentityRoot } from './installationIdentity';
import type { RemoteBridge } from './remoteBridge';
import { RemoteIdentityRecoveryOutcome } from './remoteIdentityRecovery';
import { RemoteIdentityRecoveryCoordinator } from './remoteIdentityRecoveryCoordinator';
import { syncOsCryptKeyRing } from './remoteOsCryptKeyBackup';
import { profileCipher } from './remoteProfileCipher';
import { RemoteSecurityJournal } from './remoteSecurityJournal';
import { RemoteStore } from './remoteStore';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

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

async function setup(options: { platform?: NodeJS.Platform; hasActiveWorkloads?: boolean } = {}) {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-recovery-coord-'));
  const userData = path.join(appData, 'LobsterAI');
  fs.mkdirSync(userData);
  const db = new Database(path.join(userData, 'lobsterai.sqlite'));
  cleanup.push(() => { db.close(); fs.rmSync(appData, { recursive: true, force: true }); });
  db.exec('CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,claude_session_id TEXT);');
  db.exec('CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);');
  const store = new RemoteStore(db);
  const oldCipher = protection('old:');
  const newCipher = protection('current:');
  const original = loadRemoteIdentity(appData, userData, oldCipher);
  const dir = identityDirectory(appData, userData);
  store.put('databaseInstance', original.databaseId);
  const journalDir = path.join(dir, 'security-v1');
  fs.mkdirSync(journalDir, { recursive: true });
  const journal = new RemoteSecurityJournal(original, {
    read: async () => ({ current: null, previous: null }),
    replace: async (_expected, content) => fs.writeFileSync(path.join(journalDir, RemoteSecurityJournalFile.Current), content),
    close: () => {},
  }, true);
  await journal.initialize({ restored: false, hasConflict: false, head: null, legacyCheckpointVerified: true });

  const bridge = {} as RemoteBridge;
  let failure: typeof RemoteInitializationFailure[keyof typeof RemoteInitializationFailure] | undefined =
    RemoteInitializationFailure.IdentityUnreadable;
  let activeWorkloads = options.hasActiveWorkloads ?? false;
  let epoch = 'epoch-1';
  const probe = vi.fn(async (_ud: string, _bytes: Buffer[]) => null as string[] | null);
  const retryRecovered = vi.fn(() => { failure = undefined; return bridge; });
  const notifyChanged = vi.fn();
  const onHistoryReset = vi.fn();
  const log = vi.fn();
  const coordinator = new RemoteIdentityRecoveryCoordinator({
    appData: () => appData,
    userData: () => userData,
    store: () => store,
    cipher: newCipher,
    probe,
    platform: options.platform ?? 'win32',
    getEpoch: () => epoch,
    getRouteEpoch: () => 1,
    getRecoveryGeneration: () => 1,
    canRun: () => true,
    hasActiveWorkloads: () => activeWorkloads,
    currentFailure: () => failure,
    retryRecovered,
    notifyChanged,
    onHistoryReset,
    log,
  });

  return {
    appData, userData, db, store, oldCipher, newCipher, original, dir, bridge,
    probe, retryRecovered, notifyChanged, onHistoryReset, log, coordinator,
    setFailure: (next: typeof failure) => { failure = next; },
    setActiveWorkloads: (next: boolean) => { activeWorkloads = next; },
    setEpoch: (next: string) => { epoch = next; },
  };
}

describe('RemoteIdentityRecoveryCoordinator', () => {
  test('schedules one-shot automatic lossless recovery on Windows when a key ring backup exists', async () => {
    const f = await setup({ platform: 'win32' });
    fs.writeFileSync(path.join(f.userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'K1' } }));
    syncOsCryptKeyRing(f.dir, f.userData);
    fs.writeFileSync(path.join(f.userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'K2' } }));
    f.probe.mockImplementation(async (_ud, bytes) => bytes.map(f.oldCipher.decryptString));

    f.coordinator.maybeScheduleAutoLosslessRecovery();
    f.coordinator.maybeScheduleAutoLosslessRecovery(); // Single-flight & once per epoch.
    await vi.waitFor(() => { expect(f.retryRecovered).toHaveBeenCalledOnce(); });

    expect(loadRemoteIdentity(f.appData, f.userData, profileCipher(f.dir, f.newCipher), false)).toEqual(f.original);
    expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
    expect(f.notifyChanged).toHaveBeenCalledOnce();
    expect(f.log).toHaveBeenCalledWith('info', expect.objectContaining({
      event: 'desktop.identity_auto_recovery',
      result: RemoteIdentityRecoveryOutcome.RecoveredLossless,
    }));
  });

  test('automatic lossless recovery never detaches a bound database when probe finds no match', async () => {
    const f = await setup({ platform: 'win32' });
    fs.writeFileSync(path.join(f.userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'K1' } }));
    syncOsCryptKeyRing(f.dir, f.userData);
    fs.writeFileSync(path.join(f.userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'K2' } }));
    f.probe.mockResolvedValue(null);

    f.coordinator.maybeScheduleAutoLosslessRecovery();
    await vi.waitFor(() => { expect(f.log).toHaveBeenCalled(); });

    expect(f.retryRecovered).not.toHaveBeenCalled();
    expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
  });

  test('an interrupted reset reports an incomplete check and can retry with the original identity', async () => {
    const f = await setup();
    f.probe.mockRejectedValueOnce(new Error('unavailable'));
    await expect(f.coordinator.resetIdentity()).rejects.toThrow(RemoteSettingsError.IdentityProbeIncomplete);
    expect(f.retryRecovered).not.toHaveBeenCalled();
    expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();
    f.probe.mockImplementation(async (_ud, bytes) => bytes.map(f.oldCipher.decryptString));
    const retry = await f.coordinator.resetIdentity();
    expect(retry.outcome).toBe(RemoteIdentityRecoveryOutcome.RecoveredLossless);
    expect(f.onHistoryReset).not.toHaveBeenCalled();
    expect(loadRemoteIdentity(f.appData, f.userData, profileCipher(f.dir, f.newCipher), false)).toEqual(f.original);
  });

  test('explicit reset rejects active workloads and non-identity failures, then safely resets bound databases', async () => {
    const f = await setup({ platform: 'win32', hasActiveWorkloads: true });
    await expect(f.coordinator.resetIdentity()).rejects.toThrow(RemoteSettingsError.ActiveWorkloads);
    expect(f.store.get(RemoteHistoryRestore.NamespaceKey)).toBeNull();

    f.setActiveWorkloads(false);
    f.setFailure(RemoteInitializationFailure.SecureStorageUnavailable);
    await expect(f.coordinator.resetIdentity()).rejects.toThrow(RemoteInitializationFailure.DependencyUnavailable);

    f.setFailure(RemoteInitializationFailure.IdentityUnreadable);
    const result = await f.coordinator.resetIdentity();
    expect(result.outcome).toBe(RemoteIdentityRecoveryOutcome.ResetCompleted);
    expect(f.onHistoryReset).toHaveBeenCalledOnce();
    expect(result.bridge).toBe(f.bridge);
    expect(f.retryRecovered).toHaveBeenCalledOnce();
    const namespace = f.store.get<string>(RemoteHistoryRestore.NamespaceKey)!;
    expect(namespace).toBeTruthy();
    expect(f.store.get(RemoteHistoryRestore.NewTasksOnly)).toBe(true);
    const next = loadRemoteIdentity(remoteIdentityRoot(f.appData, namespace), f.userData, f.newCipher, false);
    expect(next.databaseId).not.toBe(f.original.databaseId);
  });
});
