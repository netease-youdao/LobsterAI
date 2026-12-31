import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';

import { PayloadKind, ScheduleKind, SessionTarget, TaskStatus, WakeMode } from '../../../scheduledTask/constants';
import { RemoteHistoryRestore } from '../../../shared/remote/constants';
import { sessionVisibilitySql } from '../../agentOwnership';
import { ImInboundInbox, imInboundKey, ImInboundPhase } from '../../im/imInboundInbox';
import { loadRemoteIdentity } from '../../remote/installationIdentity';
import { RemoteStore } from '../../remote/remoteStore';
import { LobsterScheduler } from '../../scheduledTask/lobsterScheduler';
import { LocalDshSessionBindingStore } from '../dsh/localDshSessionBindingStore';
import { LocalDshSessionDeletions } from '../dsh/localDshSessionDeletions';
import { detachRemoteSidecars, hasUnrestoredRemoteSidecars } from './archiveWhitelist';
import { detachRemoteHistory, prepareRestoredRemoteHistory } from './remoteHistoryRestore';

const roots: string[] = [];
const databases: Database.Database[] = [];
const owner = { userId: 'one', scopeKey: 'personal' };
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-restore-owner-'));
  roots.push(root);
  const filename = path.join(root, 'core.sqlite');
  const db = new Database(filename);
  databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,claude_session_id TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db);
  store.transaction(() => {
    db.exec("INSERT INTO cowork_sessions VALUES ('history','old history',1,1,'running','dsh:old'),('isolated','quarantined',1,1,'idle',null)");
    store.assignNew('history', owner, 'local_create');
    store.assignNew('isolated', owner, 'local_create');
    db.exec("UPDATE cowork_session_ownership SET ownership_status='quarantined' WHERE session_id='isolated'");
    store.put('inbox:old', { accepted: true });
    store.put('dshPendingModelBinding:history', { native: 'old' });
  });
  return { root, filename, db, store };
}
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test.each([true, false])('restore retires imported IM payloads and keeps duplicate receipts (cross-machine: %s)', crossMachine => {
  const { root, filename, db, store } = setup();
  const cipher = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
  store.put('databaseInstance', loadRemoteIdentity(root, root, cipher).databaseId);
  const inbox = new ImInboundInbox(db);
  const event = { platform: 'popo', instanceId: 'bot', chatId: 'group', messageId: 'old', text: 'queued prompt' };
  const key = imInboundKey(event, owner);
  const submitted = imInboundKey({ ...event, messageId: 'submitted' }, owner);
  const preparing = imInboundKey({ ...event, messageId: 'preparing' }, owner);
  const failed = imInboundKey({ ...event, messageId: 'failed' }, owner);
  const review = imInboundKey({ ...event, messageId: 'review' }, owner);
  const other = { ...owner, userId: 'other' };
  const otherKey = imInboundKey(event, other);
  inbox.accept(key, event, owner, Date.now());
  inbox.accept(otherKey, event, other, Date.now());
  inbox.accept(submitted, { ...event, messageId: 'submitted' }, owner, Date.now());
  inbox.accept(preparing, { ...event, messageId: 'preparing' }, owner, Date.now());
  inbox.accept(failed, { ...event, messageId: 'failed' }, owner, Date.now());
  inbox.accept(review, { ...event, messageId: 'review' }, owner, Date.now());
  const setPhase = db.prepare('UPDATE im_inbound_inbox SET phase=?,session_id=?,request_id=?,closed_at=? WHERE key=?');
  setPhase.run(ImInboundPhase.Preparing, 'history', 'preparing-request', null, preparing);
  setPhase.run(ImInboundPhase.Submitted, 'history', 'request', null, submitted);
  setPhase.run(ImInboundPhase.Review, 'history', 'needs-review', null, review);
  const failedAt = Date.now() - 1000;
  setPhase.run(ImInboundPhase.ReplyFailed, 'history', 'failed-request', failedAt, failed);
  // Normal restarts retain unsent messages. Importing even an identical backup does not.
  expect(new ImInboundInbox(db).pending(owner).some(item => item.key === key)).toBe(true);
  const result = prepareRestoredRemoteHistory(db, filename, crossMachine, root, cipher);
  if (crossMachine) expect(result).toBeTypeOf('string');
  else expect(result).toBeUndefined();
  const restored = new ImInboundInbox(db);
  expect(restored.pending(owner)).toEqual([]);
  expect(restored.pending(other)).toEqual([]);
  expect(restored.accept(key, event, owner, Date.now())).toBe(false);
  const receipt = db.prepare('SELECT phase,payload,closed_at,request_id FROM im_inbound_inbox WHERE key=?');
  for (const id of [key, otherKey, preparing]) {
    expect(receipt.get(id)).toMatchObject({ phase: ImInboundPhase.Declined, payload: null, closed_at: expect.any(Number) });
  }
  expect(receipt.get(submitted)).toMatchObject({ phase: ImInboundPhase.Submitted, payload: null, request_id: 'request' });
  expect(receipt.get(review)).toMatchObject({ phase: ImInboundPhase.Review, payload: null, request_id: 'needs-review' });
  expect(receipt.get(failed)).toMatchObject({ phase: ImInboundPhase.ReplyFailed, payload: null, request_id: 'failed-request', closed_at: failedAt });
});

test.each([true, false])('a restored one-shot never retries the original reservation (cross-machine: %s)', async crossMachine => {
  const { root, filename, db, store } = setup();
  const cipher = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
  store.put('databaseInstance', loadRemoteIdentity(root, root, cipher).databaseId);
  let clock = Date.now();
  const scheduler = new LobsterScheduler({
    db, now: () => clock, executor: async () => ({ blockedBeforeDispatch: true, error: 'previous run active' }),
  });
  const input = {
    name: 'one-shot', description: '', enabled: true, sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now,
    schedule: { kind: ScheduleKind.At, at: new Date(clock + 60_000).toISOString() },
    payload: { kind: PayloadKind.AgentTurn, message: 'execute' },
  };
  const task = scheduler.createTask(input);
  const historical = await scheduler.runNow(task.id);
  clock += 60_000;
  await scheduler.tick();
  const waiting = scheduler.getTask(task.id)?.state.waitingRun;
  expect(waiting).toBeDefined();
  const recurring = scheduler.createTask({ ...input, schedule: { kind: ScheduleKind.Every, everyMs: 120_000 } });
  const future = scheduler.createTask({ ...input, schedule: { kind: ScheduleKind.At, at: new Date(clock + 120_000).toISOString() } });
  const result = prepareRestoredRemoteHistory(db, filename, crossMachine, root, cipher);
  if (crossMachine) expect(result).toBeTypeOf('string');
  else expect(result).toBeUndefined();
  clock += 30_000;
  const restored = new LobsterScheduler({ db, now: () => clock });
  expect(await restored.tick()).toEqual([]);
  const retired = restored.getTask(task.id)!;
  expect(retired.enabled).toBe(false);
  expect(retired.state.waitingRun).toBeUndefined();
  expect(retired.state).toMatchObject({ lastStatus: TaskStatus.Stopped, lastError: null, nextRunAtMs: null });
  expect(restored.listRuns(task.id)).toEqual([
    expect.objectContaining({ id: waiting!.id, status: TaskStatus.Stopped, error: null }),
    historical,
  ]);
  expect(restored.getTask(recurring.id)).toEqual(recurring);
  expect(restored.getTask(future.id)).toEqual(future);
});

test('stale reservation references never change a running, successful or foreign run', () => {
  const { root, db } = setup();
  db.exec(`CREATE TABLE lobster_scheduled_tasks (id TEXT PRIMARY KEY, schedule_json TEXT, state_json TEXT, enabled INTEGER);
    CREATE TABLE lobster_scheduled_task_runs (id TEXT PRIMARY KEY, task_id TEXT, status TEXT, error TEXT);`);
  const task = db.prepare('INSERT INTO lobster_scheduled_tasks VALUES(?,?,?,1)');
  const run = db.prepare('INSERT INTO lobster_scheduled_task_runs VALUES(?,?,?,NULL)');
  const schedule = JSON.stringify({ kind: ScheduleKind.At });
  for (const status of [TaskStatus.Running, TaskStatus.Success, TaskStatus.Error]) {
    task.run(status, schedule, JSON.stringify({ lastStatus: TaskStatus.Error, waitingRun: { id: status } }));
    run.run(status, status === TaskStatus.Error ? 'other' : status, status);
  }
  task.run('bad-state', schedule, '{');
  task.run('bad-schedule', '{', '{}');
  const records = db.prepare('SELECT * FROM lobster_scheduled_task_runs ORDER BY id');
  const before = records.all();
  prepareRestoredRemoteHistory(db, path.join(root, 'empty.sqlite'), true);
  expect(records.all()).toEqual(before);
  expect(db.prepare('SELECT id FROM lobster_scheduled_tasks WHERE enabled=1 ORDER BY id').pluck().all())
    .toEqual(['bad-schedule', 'bad-state']);
});

test('older scheduler schemas can be restored without missing-column errors', () => {
  const { root, db } = setup();
  db.exec('CREATE TABLE lobster_scheduled_tasks (id TEXT PRIMARY KEY, enabled INTEGER);');
  db.exec("INSERT INTO lobster_scheduled_tasks VALUES('old-task',1)");
  prepareRestoredRemoteHistory(db, path.join(root, 'empty.sqlite'), true);
  expect(db.prepare('SELECT enabled FROM lobster_scheduled_tasks').pluck().get()).toBe(1);
});

test('portable history is readable only in its original scope and carries no live remote execution or publication rows', () => {
  const { root, db, store } = setup();
  expect(prepareRestoredRemoteHistory(db, path.join(root, 'empty.sqlite'), true)).toBeTypeOf('string');
  expect(store.get(RemoteHistoryRestore.NamespaceKey)).toBeTruthy();
  expect(store.get('inbox:old')).toBeNull();
  expect(store.get('dshPendingModelBinding:history')).toBeNull();
  expect(store.sync('history')).toBeNull();
  expect(db.prepare("SELECT status,claude_session_id FROM cowork_sessions WHERE id='history'").get())
    .toEqual({ status: 'idle', claude_session_id: null });
  expect(new LocalDshSessionDeletions(db).has('old')).toBe(true);
  expect(db.prepare("SELECT files_pending FROM local_dsh_session_deletions WHERE dsh_session_id='old'").get())
    .toEqual({ files_pending: 0 });
  expect(store.controlBindings(owner)).toEqual([]);
  expect(store.assertHistoryReader('history', owner)).toBe(true);
  for (const denied of [null, { ...owner, scopeKey: 'enterprise:2' }, { ...owner, userId: 'two' }]) {
    expect(() => store.assertHistoryReader('history', denied)).toThrow();
    const filter = sessionVisibilitySql(denied, 's', true);
    expect(db.prepare('SELECT id FROM cowork_sessions s WHERE ' + filter.sql).all(...filter.parameters)).toEqual([]);
  }
  expect(() => store.assertActor('history', owner)).toThrow();
  expect(() => store.assertHistoryReader('isolated', owner)).toThrow();
  const list = sessionVisibilitySql(owner, 's', true);
  expect(db.prepare('SELECT id FROM cowork_sessions s WHERE ' + list.sql).pluck().all(...list.parameters)).toEqual(['history']);
});

test('same path alone cannot preserve remote authority, matching local identity and ledger keep it', () => {
  const { root, filename, db, store } = setup();
  const cipher = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
  store.put('databaseInstance', loadRemoteIdentity(root, root, cipher).databaseId);
  expect(prepareRestoredRemoteHistory(db, filename, false, root, cipher)).toBeUndefined();
  expect(store.get('inbox:old')).toEqual({ accepted: true });
  expect(store.assertHistoryReader('history', owner)).toBe(false);
  store.put('securityJournalMigrated', true);
  // A missing anchor after migration is never a valid legacy genesis.
  expect(prepareRestoredRemoteHistory(db, filename, false, root, cipher)).toBeTypeOf('string');
  expect(prepareRestoredRemoteHistory(db, filename, false, root, { ...cipher, isEncryptionAvailable: () => false })).toBeTypeOf('string');
});

test('displaced sidecars and upload caches remain recoverable with their original bytes', () => {
  const { root } = setup();
  const sidecar = path.join(root, 'remote-control.sqlite');
  fs.writeFileSync(sidecar, 'ledger');
  const restore = detachRemoteSidecars(root, 'restore');
  expect(fs.existsSync(sidecar)).toBe(false);
  expect(fs.readFileSync(path.join(root, 'remote-restore-evidence', 'restore', 'remote-control.sqlite'), 'utf8')).toBe('ledger');
  restore();
  expect(fs.readFileSync(sidecar, 'utf8')).toBe('ledger');
});

test('restores independent sidecars after a conflict and permits an idempotent retry', () => {
  const { root } = setup();
  const control = path.join(root, 'remote-control.sqlite');
  const sync = path.join(root, 'remote-sync.sqlite');
  fs.writeFileSync(control, 'control');
  fs.writeFileSync(sync, 'sync');
  const restore = detachRemoteSidecars(root, 'conflict');
  fs.writeFileSync(sync, 'other');
  expect(restore).toThrow('Remote sidecar recovery is incomplete');
  expect(hasUnrestoredRemoteSidecars(root)).toBe(true);
  expect(fs.readFileSync(control, 'utf8')).toBe('control');
  expect(fs.readFileSync(sync, 'utf8')).toBe('other');
  fs.unlinkSync(sync);
  restore();
  restore();
  expect(hasUnrestoredRemoteSidecars(root)).toBe(false);
  expect(fs.readFileSync(sync, 'utf8')).toBe('sync');
});

test('detaching restored native sessions retains detached journals without blocking live unowned sessions', () => {
  const { root, db, store } = setup();
  const bindings = new LocalDshSessionBindingStore(db);
  store.transaction(() => {
    db.exec("INSERT INTO cowork_sessions VALUES ('unowned','local',1,1,'idle','dsh:live-local')");
    db.exec("INSERT INTO cowork_sessions VALUES ('bound-only','bound',1,1,'idle',null)");
    store.assignNew('bound-only', owner, 'local_create');
    db.exec("INSERT INTO cowork_sessions VALUES ('shared-owned','shared',1,1,'idle','dsh:shared-native')");
    store.assignNew('shared-owned', owner, 'local_create');
    db.exec("INSERT INTO cowork_sessions VALUES ('shared-unowned','shared2',1,1,'idle','dsh:shared-native')");
  });
  bindings.upsertBinding({ coworkSessionId: 'history', dshSessionId: 'old', syncedSeq: 4 });
  bindings.upsertBinding({ coworkSessionId: 'bound-only', dshSessionId: 'bound-detached', syncedSeq: 2 });
  bindings.upsertBinding({ coworkSessionId: 'unowned', dshSessionId: 'live-local', syncedSeq: 3 });

  expect(prepareRestoredRemoteHistory(db, path.join(root, 'empty.sqlite'), true)).toBeTypeOf('string');

  const deletions = new LocalDshSessionDeletions(db);
  expect(deletions.has('old')).toBe(true);
  expect(deletions.has('bound-detached')).toBe(true);
  // Shared and unowned live sessions must remain active and discoverable.
  expect(deletions.has('shared-native')).toBe(false);
  expect(deletions.has('live-local')).toBe(false);
  expect(bindings.getByCoworkSessionId('history')).toBeNull();
  expect(bindings.getByCoworkSessionId('bound-only')).toBeNull();
  expect(bindings.getByCoworkSessionId('unowned')?.dshSessionId).toBe('live-local');
});

test('in-place remote identity reset retains local IM and unsubmitted one-shot work', async () => {
  const { db } = setup();
  const inbox = new ImInboundInbox(db);
  const event = { platform: 'popo', instanceId: 'bot', chatId: 'group', messageId: 'queued', text: 'task' };
  const key = imInboundKey(event, owner);
  inbox.accept(key, event, owner, Date.now());
  let clock = Date.now();
  const scheduler = new LobsterScheduler({
    db, now: () => clock, executor: async () => ({ blockedBeforeDispatch: true, error: 'busy' }),
  });
  const task = scheduler.createTask({
    name: 'live', enabled: true, sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now,
    schedule: { kind: ScheduleKind.At, at: new Date(clock + 60_000).toISOString() },
    payload: { kind: PayloadKind.AgentTurn, message: 'execute' },
  });
  clock += 60_000;
  await scheduler.tick();
  const reservation = scheduler.getTask(task.id)?.state.waitingRun;
  expect(reservation).toBeDefined();

  detachRemoteHistory(db, 'identity-reset', false);
  expect(inbox.pending(owner)).toEqual([expect.objectContaining({ key, payload: JSON.stringify(event) })]);
  expect(inbox.accept(key, event, owner, clock)).toBe(false);
  expect(scheduler.getTask(task.id)).toMatchObject({ enabled: true, state: { waitingRun: reservation } });

  const executed: string[] = [];
  scheduler.setExecutor(async (_task, _signal, id) => {
    executed.push(id);
    return {};
  });
  clock += 30_000;
  await scheduler.tick();
  await scheduler.tick();
  expect(executed).toEqual([reservation!.id]);
});
