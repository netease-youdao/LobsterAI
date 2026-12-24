import { createHash } from 'node:crypto';

import Database from 'better-sqlite3';
import type { WebContents } from 'electron';
import { expect, test, vi } from 'vitest';

import { DshPersistedAttachmentKind, StagedAttachmentKind } from '../../../shared/attachments/constants';
import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { ensureRecoveredSteersTable, onRecoveredSteersChanged } from '../../libs/dsh/dshRecoveredSteers';
import { registerRecoveredSteers } from './recoveredSteers';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock('electron', () => ({ ipcMain: { handle: handlers.set.bind(handlers) } }));
vi.mock(import('../../libs/dsh/dshRecoveredSteers'), async original => ({
  ...await original(), onRecoveredSteersChanged: vi.fn(),
}));

function fixture(onTestFinished: (cleanup: () => void) => void) {
  const db = new Database(':memory:');
  onTestFinished(() => { if (db.open) db.close(); });
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY, session_id TEXT, type TEXT);
    INSERT INTO cowork_sessions VALUES ('session');`);
  ensureRecoveredSteersTable(db);
  const bytes = Buffer.from('example');
  const attachment = { name: 'file.txt', bytes: bytes.length, attachmentId: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
  const content = [{ type: 'text', text: 'draft' }, { type: DshPersistedAttachmentKind.File, attachment }];
  db.prepare('INSERT INTO cowork_recovered_steers VALUES (?, ?, ?, ?, ?, 1)')
    .run('id', 'session', 'request', 'steer', JSON.stringify({ id: 'id', rpcId: 'rpc', content }));
  const assertActor = vi.fn();
  const store = { remote: { db, assertActor, assertNoDeletionEffect: vi.fn() }, getSession: () => ({}), assertAgentAccess: vi.fn() };
  const getStore = vi.fn(() => store as unknown as CoworkStore);
  const getOwner = vi.fn(() => null);
  const send = vi.fn();
  const sender = { send, isDestroyed: () => false } as unknown as WebContents;
  const discard = vi.fn();
  const state = { quitting: false, epoch: 'initial' };
  const stageRestoredBytes = vi.fn(async () => ({ stageId: 'stage', name: attachment.name, kind: StagedAttachmentKind.File }));
  registerRecoveredSteers(getStore, getOwner, () => state.epoch, () => sender, {
    canAccessStore: () => !state.quitting && db.open,
    readDurableFile: async () => bytes, stageRestoredBytes, discard,
  });
  const notify = () => vi.mocked(onRecoveredSteersChanged).mock.lastCall![0]('session', []);
  const call = (channel: string, caller = sender) => handlers.get(channel)!({ sender: caller }, 'session', 'id');
  return { db, state, getOwner, getStore, assertActor, call, notify, send, stageRestoredBytes, discard };
}

test('a live window can refresh drafts and still enforces sender and ownership checks', ({ onTestFinished }) => {
  const f = fixture(onTestFinished);
  f.notify();
  expect(f.send).toHaveBeenCalledExactlyOnceWith(CoworkIpcChannel.RecoveredSteersChanged, 'session', []);
  expect(f.call(CoworkIpcChannel.ListRecoveredSteers)).toMatchObject([{ id: 'id', text: 'draft' }]);
  expect(() => f.call(CoworkIpcChannel.ListRecoveredSteers, {} as WebContents)).toThrow(t('authAccountChanged'));
  f.assertActor.mockImplementationOnce(() => { throw new Error('wrong owner'); });
  expect(() => f.call(CoworkIpcChannel.ListRecoveredSteers)).toThrow('wrong owner');
});

test('committed quit and late IPC after close never resolve a store or account', ({ onTestFinished }) => {
  const f = fixture(onTestFinished);
  const verifyBlocked = () => {
    f.notify();
    expect(f.call(CoworkIpcChannel.ListRecoveredSteers)).toEqual([]);
    for (const channel of [CoworkIpcChannel.PrepareRecoveredSteer, CoworkIpcChannel.DeleteRecoveredSteer]) {
      expect(() => f.call(channel)).toThrow(t('coworkUnsentRetryUnavailable'));
    }
    expect(f.send).not.toHaveBeenCalled();
    expect(f.getStore).not.toHaveBeenCalled();
    expect(f.getOwner).not.toHaveBeenCalled();
  };
  f.state.quitting = true;
  verifyBlocked();
  expect(f.db.prepare('SELECT ready FROM cowork_recovered_steers').get()).toEqual({ ready: 1 });
  f.db.close();
  f.state.quitting = false;
  verifyBlocked();
});

test('closing SQLite during staging discards the temporary attachment without re-reading the owner', async ({ onTestFinished }) => {
  const f = fixture(onTestFinished);
  f.stageRestoredBytes.mockImplementationOnce(async () => {
    f.db.close();
    f.getOwner.mockClear();
    f.getStore.mockClear();
    return { stageId: 'stage', name: 'file.txt', kind: StagedAttachmentKind.File };
  });
  await expect(f.call(CoworkIpcChannel.PrepareRecoveredSteer)).rejects.toThrow(t('coworkUnsentRetryUnavailable'));
  expect(f.discard).toHaveBeenCalledExactlyOnceWith(['stage']);
  expect(f.getOwner).not.toHaveBeenCalled();
  expect(f.getStore).not.toHaveBeenCalled();
});
