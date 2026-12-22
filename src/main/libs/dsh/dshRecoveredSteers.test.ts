import { createHash } from 'node:crypto';

import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { DshImageMediaType, StagedAttachmentKind } from '../../../shared/attachments/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import { RemoteStore } from '../../remote/remoteStore';
import { DshDesktopStop } from './dshDesktopStop';
import {
  deleteRecoveredSteer,
  ensureRecoveredSteersTable,
  listRecoveredSteers,
  prepareRecoveredSteer,
  recoverDesktopSteers,
  recoveredSteerMetadata,
  type SteerAttachmentDeps,
} from './dshRecoveredSteers';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from './dshRemoteTurnEvidence';
import type { DshTypertClient } from './dshTypertClient';

const buffers = [Buffer.from('first'), Buffer.from('second')];
const images = buffers.map(bytes => ({ type: 'image' as const, attachment: {
  mediaType: DshImageMediaType.Png, name: 'image.png', width: 1, height: 1, bytes: bytes.length,
  attachmentId: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
} }));
const steer = { id: 'message', rpcId: 'linked', content: [{ type: 'text' as const, text: 'unread' }, ...images] };
const binding = { gatewayBootId: DSH_REMOTE_BINDING_VERSION, runId: 'desktop-id', sessionKey: 'session-native',
  localSteerIds: [steer.rpcId], remoteRunId: 'original' };
const failed = { accepted: true, status: DshRemoteTurnStatus.Failed, hasActiveRun: true, stranded: [steer], records: [] };
const disposed = { ...failed, hasActiveRun: false, stranded: undefined, discardedSteers: [steer] };
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

function setup() {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,agent_id TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
    INSERT INTO cowork_sessions VALUES ('s','title',1,1,'error','main');`);
  ensureRecoveredSteersTable(db);
  const original = new RemoteStore(db);
  original.assignNew('s', null, 'local_create');
  original.beginRun('s', binding.remoteRunId);
  original.prepareLocalDispatch('s');
  original.markExecutionDispatch('s', binding.remoteRunId);
  original.put('gatewayRun:s', binding);
  const remote = new RemoteStore(db);
  const callOps = vi.fn();
  const client = { callOps } as unknown as DshTypertClient;
  const runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);
  const evidence = new DshRemoteTurnEvidence(() => ({ remote, runSessionTransaction,
    getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + binding.sessionKey }) }), () => client);
  const query = () => evidence.query('s', binding.runId, () => {}, true);
  const recover = () => recoverDesktopSteers(remote, client, 's', binding, failed, () => {});
  return { remote, client, db, callOps, query, recover, evidence, runSessionTransaction };
}

test('a lost discard reply keeps the draft hidden, then restart confirms the same ID once', async () => {
  const f = setup();
  f.callOps.mockResolvedValueOnce(failed).mockRejectedValueOnce(new Error('ACK lost'));
  await expect(f.query()).rejects.toThrow('ACK lost');
  expect(listRecoveredSteers(f.remote, 's')).toEqual([]);
  const row = f.db.prepare('SELECT id FROM cowork_recovered_steers').get() as { id: string };
  f.callOps.mockResolvedValueOnce(disposed).mockResolvedValueOnce(true).mockResolvedValueOnce(disposed);
  expect(await f.query()).toMatchObject({ status: DshRemoteTurnStatus.Failed, hasActiveRun: false });
  expect(listRecoveredSteers(f.remote, 's')).toEqual([{ id: row.id, text: 'unread', attachments: images.map(part => ({
    name: 'image.png', image: part.attachment,
  })) }]);
  expect(listRecoveredSteers(f.remote, 'other')).toEqual([]);
  const metadata = recoveredSteerMetadata(f.remote, 's', row.id);
  expect(metadata?.imageAttachmentPreviews.map(p => p.dshAttachmentRef)).toEqual(images.map(p => p.attachment));
  const transfer = () => f.db.prepare("INSERT INTO cowork_messages(id,session_id,type) VALUES(?,'s','user')").run(row.id);
  expect(() => f.db.transaction(() => { transfer(); throw new Error('rollback'); })()).toThrow('rollback');
  expect(listRecoveredSteers(f.remote, 's')).toHaveLength(1);
  transfer();
  f.callOps.mockResolvedValueOnce(disposed);
  await f.query();
  expect(listRecoveredSteers(f.remote, 's')).toEqual([]);
  expect(f.db.prepare('SELECT payload FROM cowork_recovered_steers').get()).toEqual({ payload: '' });
});

test('previously disposed failed input is restored once and cannot reappear after manual deletion', async () => {
  const f = setup();
  f.callOps.mockResolvedValueOnce(disposed).mockResolvedValueOnce(true).mockResolvedValue(disposed);
  await f.query();
  const [draft] = listRecoveredSteers(f.remote, 's');
  deleteRecoveredSteer(f.remote, 'other', draft.id);
  expect(listRecoveredSteers(f.remote, 's')).toHaveLength(1);
  deleteRecoveredSteer(f.remote, 's', draft.id);
  await f.query();
  expect(listRecoveredSteers(f.remote, 's')).toEqual([]);
  expect(f.callOps.mock.calls.filter(([action]) => action === DshOpsAction.RecoverDesktopSteers)).toHaveLength(1);
});

test('attachments are verified in order and incomplete staging never sends a partial draft', async () => {
  const f = setup();
  f.callOps.mockResolvedValue(true);
  await f.recover();
  const [draft] = listRecoveredSteers(f.remote, 's');
  const discard = vi.fn();
  let index = 0;
  const deps: SteerAttachmentDeps = {
    readDurableImage: async () => ({ data: buffers[index++]?.toString('base64') }),
    stageRestoredBytes: vi.fn(async ({ fileName }) => ({ stageId: String(index), name: fileName, kind: StagedAttachmentKind.Image })),
    discard,
  };
  const prepare = () => prepareRecoveredSteer(f.remote, 's', draft.id, deps, () => {});
  expect((await prepare()).map(s => s.stageId)).toEqual(['1', '2']);
  index = 0;
  deps.readDurableImage = async () => ({ data: index++ ? Buffer.from('forged').toString('base64') : buffers[0].toString('base64') });
  await expect(prepare()).rejects.toThrow('attachment');
  expect(discard).toHaveBeenCalledWith(['1']);
  expect(listRecoveredSteers(f.remote, 's')).toEqual([draft]);
  await expect(prepareRecoveredSteer(f.remote, 'other', draft.id, deps, () => {})).rejects.toThrow('pending');
});

test('a mobile owner, input fence, pending stop or changed binding cannot authorize automatic recovery', async () => {
  for (const key of ['runCommand:s', 'inputFence:s', 'desktopStop:s', 'gatewayRun:s']) {
    const f = setup();
    f.callOps.mockImplementationOnce(async () => {
      f.remote.put(key, { changed: true });
      return failed;
    });
    await f.query().catch(() => null);
    expect(f.callOps).toHaveBeenCalledTimes(1);
    expect(listRecoveredSteers(f.remote, 's')).toEqual([]);
  }
});

test('a pending desktop stop after restart uses the exact exclusive discard and requires a fresh terminal proof', async () => {
  const { remote, runSessionTransaction, client, evidence, callOps } = setup();
  const stops = new DshDesktopStop({
    store: () => remote, runSessionTransaction, evidence, owner: () => null, route: () => 'test',
    client: () => client, settle: (id, _, status) => remote.updateRun(id, status),
  });
  remote.put('desktopStop:s', { owner: null, route: 'test', runId: binding.remoteRunId, nativeId: binding.sessionKey, requestId: binding.runId });
  callOps.mockResolvedValueOnce(failed).mockResolvedValueOnce(true).mockResolvedValueOnce(disposed);
  expect(await stops.resumePending('s', binding.runId, () => {})).toBe(true);
  expect(callOps.mock.calls.map(([action]) => action)).toEqual([
    DshOpsAction.CancelDesktopTurn, DshOpsAction.RecoverDesktopSteers, DshOpsAction.InspectDesktopTurn,
  ]);
  expect(remote.run('s')?.status).toBe(RemoteRunStatus.Failed);
  expect(listRecoveredSteers(remote, 's')).toEqual([]);
});
