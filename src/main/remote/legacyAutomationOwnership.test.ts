import { EventEmitter } from 'node:events';

import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { PayloadKind, ScheduleKind, SessionTarget, TaskStatus, WakeMode } from '../../scheduledTask/constants';
import { AgentId } from '../../shared/agent/constants';
import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { OwnershipBatchScope } from '../../shared/ownership/constants';
import type { RemoteOwner } from '../../shared/remote/constants';
import { CoworkStore } from '../coworkStore';
import { DshImInboundHandler } from '../im/dshImInboundHandler';
import { IMStore } from '../im/imStore';
import type { CoworkContinueOptions, CoworkStartOptions } from '../libs/agentEngine/types';
import { executeDshScheduledTask } from '../libs/dsh/dshScheduledTurn';
import { OwnershipBatchAssociationService } from '../ownershipBatchAssociation';
import { OwnershipOperationGate } from '../ownershipOperationGate';
import { LobsterScheduler } from '../scheduledTask/lobsterScheduler';
import { imAutomationSourceId, scheduledAutomationSourceId } from './automationOwnership';

vi.mock('electron', () => ({ app: { getAppPath: () => '/mock', getPath: () => '/tmp' } }));

const alice = { userId: 'alice', scopeKey: 'personal' };
const bob = { ...alice, userId: 'bob' };
const enterprise = { ...alice, scopeKey: 'enterprise:42' };
const agentId = 'writer';
const platform = RetainedImPlatform.DingTalk;
const instance = 'bot-123456';
const bot = imAutomationSourceId(platform, instance);
const cron = scheduledAutomationSourceId('daily');
const dbs: Database.Database[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  vi.restoreAllMocks();
});

function fixture() {
  const db = new Database(':memory:');
  dbs.push(db);
  db.exec(`
    CREATE TABLE agents(id TEXT PRIMARY KEY,name TEXT,created_at INTEGER,updated_at INTEGER,subagent_allow_agent_ids TEXT);
    INSERT INTO agents VALUES ('main','Main',1,1,'[]'), ('writer','Writer',1,1,'[]');
    CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY, title TEXT,agent_id TEXT,parent_session_id TEXT,status TEXT,
      created_at INTEGER,updated_at INTEGER,cwd TEXT,scheduled_task_id TEXT,claude_session_id TEXT,pinned INTEGER,
      pin_order INTEGER,system_prompt TEXT,model_override TEXT,model_preset_id TEXT,context_window_override INTEGER,
      context_window_owner_key TEXT,thinking_level TEXT,execution_mode TEXT,active_skill_ids TEXT,goal_json TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
    CREATE TABLE subagent_runs(id TEXT PRIMARY KEY,parent_session_id TEXT,child_cowork_session_id TEXT,agent_id TEXT,status TEXT,
      session_key TEXT,task TEXT,label TEXT,created_at INTEGER,ended_at INTEGER,messages_persisted INTEGER DEFAULT 0);
  `);
  const store = new CoworkStore(db);
  let actor: RemoteOwner | null = alice;
  store.remoteCreationOwner = () => actor;
  const imStore = new IMStore(db);
  imStore.setDingTalkInstanceConfig(instance, { enabled: true });
  imStore.setIMSettings({ platformAgentBindings: { [`${platform}:bot-123`]: agentId } });
  const seed = new LobsterScheduler({ db });
  const job = {
    name: 'Daily', enabled: true, agentId, schedule: { kind: ScheduleKind.Every, everyMs: 60_000 },
    sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now, payload: { kind: PayloadKind.AgentTurn, message: 'check' },
  };
  seed.createTask(job, 'daily');
  seed.createTask({ ...job, agentId: AgentId.Main }, 'main-job');
  const scheduled = store.prepareScheduledTaskSession({ taskId: 'daily', agentId, title: job.name, cwd: '/tmp' });
  const im = store.createSession('IM', '/tmp', '', 'auto', [], agentId).id;
  imStore.createSessionMapping('direct:peer', `${platform}:${instance}`, im, agentId);
  const claim = async (requestId = 'claim-writer') => {
    const service = new OwnershipBatchAssociationService({
      store, gate: new OwnershipOperationGate(), kv: { get: () => undefined, set: vi.fn() },
      actor: () => ({ owner: alice, generation: 'one', label: 'Alice', scopeLabel: 'Personal', isEnterpriseScope: false }),
      isCloudSyncEnabled: () => true, isOwnershipClaimSupported: () => true,
    });
    const plan = await service.previewBatch({ scope: OwnershipBatchScope.AgentsOnly });
    const result = await service.commitBatch({ planId: plan.planId, planVersion: plan.planVersion,
      accountGeneration: plan.accountGeneration, requestId });
    expect(result.committedAgentIds).toEqual([agentId]);
    expect(result.committedSessionIds).toEqual([]);
  };
  return { db, store, imStore, im, scheduled, claim, switchTo: (next: RemoteOwner | null) => { actor = next; } };
}

test('a historical Agent claim restores existing scheduled and DingTalk turns only for its account and space', async () => {
  const f = fixture();
  const { db, store, imStore, im, scheduled } = f;
  await f.claim();
  expect(store.remote.sourceOwner(cron)).toEqual(alice);
  expect(store.remote.sourceOwner(bot)).toEqual(alice);
  expect(store.remote.sourceOwner(scheduledAutomationSourceId('main-job'))).toBeNull();
  for (const id of [scheduled, im]) {
    expect(store.remote.owner(id)).toEqual(alice);
    expect(store.remote.sync(id)).toBeNull();
  }
  const sendReply = vi.fn(async () => ({}));
  const emitter = new EventEmitter();
  const runtime = Object.assign(emitter, {
    stopSession: vi.fn(),
    startSession: vi.fn(async (id: string, _prompt: string, options?: CoworkStartOptions) => {
      options?.checkAccount?.();
      emitter.emit('complete', id);
    }),
    continueSession: vi.fn(async (id: string, _prompt: string, options?: CoworkContinueOptions) => {
      options?.checkAccount?.();
      store.addMessage(id, { type: 'assistant', content: 'reply' });
      emitter.emit('complete', id);
    }),
  });
  const scheduler = new LobsterScheduler({ db, ownership: store, executor: (task, signal, runId) => executeDshScheduledTask({
    hostManager: { isReady: () => true, start: vi.fn() }, runtimeAdapter: runtime, coworkStore: store, getDefaultCwd: () => '/tmp',
  }, task, signal, runId) });
  const handler = new DshImInboundHandler({ coworkStore: store, imStore, runtime, sendReply, getDefaultCwd: () => '/tmp' });
  const event = { platform, instanceId: instance, agentId, chatId: 'peer', text: 'check' };
  try {
    expect(await scheduler.runNow('daily')).toMatchObject({ status: TaskStatus.Success, sessionId: scheduled });
    await handler.enqueue(event);
    expect(runtime.continueSession).toHaveBeenCalledWith(im, event.text, expect.anything());
    expect(sendReply).toHaveBeenCalledTimes(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const other of [bob, enterprise, null]) {
      f.switchTo(other);
      expect(() => runtime.startSession.mock.calls[0][2]?.checkAccount?.()).toThrow();
      expect(scheduler.getTask('daily')).toBeNull();
      expect(scheduler.listAllRuns()).toEqual([]);
      await expect(scheduler.runNow('daily')).rejects.toThrow();
      await handler.enqueue(event);
      expect(store.canReadSession(im, other)).toBe(false);
      expect(store.canReadSession(scheduled, other)).toBe(false);
    }
    expect(warn).toHaveBeenCalledWith(`[DshImInbound] Source access denied platform=${platform} agent=${agentId}`);
    expect(runtime.startSession).toHaveBeenCalledTimes(1);
    expect(runtime.continueSession).toHaveBeenCalledTimes(1);
    expect(sendReply).toHaveBeenCalledTimes(1);
    f.switchTo(alice);
    runtime.continueSession.mockImplementationOnce(async (id, _prompt, options) => {
      f.switchTo(enterprise);
      expect(() => options?.checkAccount?.()).toThrow();
      store.addMessage(id, { type: 'assistant', content: 'private' });
      emitter.emit('complete', id);
    });
    await handler.enqueue(event);
    expect(runtime.continueSession).toHaveBeenCalledTimes(2);
    expect(sendReply).toHaveBeenCalledTimes(1);
  } finally { handler.dispose(); }
});

async function previouslyClaimedFixture() {
  const f = fixture();
  const { db } = f;
  // Model a database claimed by the earlier build, with both sources still anonymous.
  db.exec('ALTER TABLE lobster_scheduled_tasks RENAME TO saved_jobs; ALTER TABLE im_config RENAME TO saved_config');
  await f.claim();
  db.exec(`ALTER TABLE saved_jobs RENAME TO lobster_scheduled_tasks; ALTER TABLE saved_config RENAME TO im_config;
    UPDATE lobster_scheduled_tasks SET updated_at='2099-01-01T00:00:00Z';
    UPDATE im_config SET updated_at=4102444800000;`);
  return f;
}

test('reopening an already claimed database repairs pre-claim sources once without acquiring a new publication route', async () => {
  const f = await previouslyClaimedFixture();
  const { db } = f;
  f.switchTo(bob);
  const reopened = new CoworkStore(db, { deferRemoteSynchronization: true });
  for (const id of [cron, bot]) {
    expect(reopened.remote.sourceOwner(id)).toEqual(alice);
    expect(db.prepare("SELECT route,data_space_id FROM remote_publication_origins WHERE kind='source' AND local_id=?").get(id))
      .toEqual({ route: '', data_space_id: null });
  }
  const again = new CoworkStore(db);
  expect(again.remote.owner(f.im)).toEqual(alice);
  expect(again.remote.owner(f.scheduled)).toEqual(alice);
  expect(again.remote.sync(f.scheduled)).toBeNull();
});

test('foreign bindings and orphaned origin evidence are never overwritten', async () => {
  const { db, store, claim } = fixture();
  store.remote.bindSource(cron, bob);
  store.remote.bindSource(bot, enterprise);
  db.prepare('DELETE FROM remote_source_owner WHERE source_id=?').run(bot);
  await claim();
  expect(store.remote.sourceOwner(cron)).toEqual(bob);
  expect(store.remote.sourceOwner(bot)).toBeNull();
  expect(store.remote.canUseSource(bot, alice)).toBe(false);
});

test('a conflicting conversation or a source created after the claim is not adopted', async () => {
  const { db, store, claim, im, scheduled } = fixture();
  db.exec("ALTER TABLE im_config RENAME TO saved_config; UPDATE lobster_scheduled_tasks SET created_at='2099-01-01T00:00:00Z'");
  await claim();
  db.exec('ALTER TABLE saved_config RENAME TO im_config');
  store.runSessionTransaction(() => store.remote.associateHistorical(im, bob, Date.now()));
  new CoworkStore(db);
  expect(store.remote.sourceOwner(cron)).toBeNull();
  expect(store.remote.sourceOwner(bot)).toBeNull();
  expect(store.remote.owner(im)).toEqual(bob);
  expect(store.remote.owner(scheduled)).toBeNull();
});

test('matches the legacy DingTalk short account key after settings were saved again, but rejects prefix collisions', async () => {
  for (const collision of [false, true]) {
    const { db, store, claim, imStore, im } = fixture();
    db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT)');
    imStore.deleteSessionMapping('direct:peer', `${platform}:${instance}`, agentId);
    imStore.createSessionMapping(`${instance.slice(0, 8)}:direct:peer`, platform, im, agentId);
    if (collision) {
      imStore.setDingTalkInstanceConfig(instance + '2', { enabled: false });
      imStore.setIMSettings({ platformAgentBindings: { [`${platform}:${instance}`]: agentId } });
    }
    db.exec('UPDATE im_config SET updated_at=4102444800000');
    await claim();
    expect(store.remote.sourceOwner(bot)).toEqual(collision ? null : alice);
    expect(store.remote.owner(im)).toEqual(collision ? null : alice);
  }
});

test('a failed source migration rolls back all ownership changes and leaves the database retryable', async () => {
  const { db, store, im, scheduled, claim } = fixture();
  db.exec(`CREATE TRIGGER fail_legacy_repair BEFORE INSERT ON remote_source_owner WHEN NEW.source_id='${bot}'
    BEGIN SELECT RAISE(ABORT, 'migration write failed'); END`);
  await expect(claim()).rejects.toThrow();
  expect(store.remote.sourceOwner(cron)).toBeNull();
  expect(store.remote.owner(scheduled)).toBeNull();
  expect(store.remote.owner(im)).toBeNull();
  expect(store.agentOwnership.get(agentId)?.owner).toBeNull();
  db.exec('DROP TRIGGER fail_legacy_repair');
  await claim('retry');
  expect(store.remote.sourceOwner(cron)).toEqual(alice);
  expect(store.remote.sourceOwner(bot)).toEqual(alice);
});

test('an owned Agent without a matching historical claim cannot take over an anonymous source', () => {
  const { db, store } = fixture();
  store.runSessionTransaction(() => store.agentOwnership.transaction(() => {
    store.agentOwnership.associateHistorical(agentId, alice, Date.now());
  }));
  const reopened = new CoworkStore(db, { deferRemoteSynchronization: true });
  reopened.remoteCreationOwner = () => alice;
  expect(reopened.remote.sourceOwner(cron)).toBeNull();
  expect(reopened.remote.sourceOwner(bot)).toBeNull();
});

test('preserves an anonymous source route and never assigns the service active during association', async () => {
  const { db, store, claim, scheduled } = fixture();
  const original = 'https://original.example';
  store.remote.publicationOrigins.setRouteProvider(() => original);
  store.remote.bindSource(cron, null);
  db.prepare("UPDATE remote_publication_origins SET route=? WHERE kind='session' AND local_id=?").run(original, scheduled);
  store.remote.publicationOrigins.setRouteProvider(() => 'https://other.example');
  await claim();
  expect(store.remote.sourceOwner(cron)).toEqual(alice);
  const records = db.prepare('SELECT route,owner_user_id,data_space_id FROM remote_publication_origins WHERE local_id IN (?,?)')
    .all(cron, scheduled);
  expect(records).toEqual(Array(2).fill({ route: original, owner_user_id: alice.userId, data_space_id: null }));
  expect(store.remote.sync(scheduled)).toBeNull();
});

test('a short settings key matching multiple bot IDs does not grant either instance to the Agent owner', async () => {
  const { store, imStore, claim } = fixture();
  imStore.setDingTalkInstanceConfig(instance + '2', { enabled: false });
  await claim();
  expect(store.remote.sourceOwner(bot)).toBeNull();
  expect(store.remote.sourceOwner(imAutomationSourceId(platform, instance + '2'))).toBeNull();
});

test('startup before IM schema migration still repairs the schedule and leaves unverified IM data alone', async () => {
  const { db, im } = await previouslyClaimedFixture();
  db.exec('ALTER TABLE im_session_mappings RENAME COLUMN agent_id TO legacy_agent_id');
  const reopened = new CoworkStore(db, { deferRemoteSynchronization: true });
  expect(reopened.remote.sourceOwner(cron)).toEqual(alice);
  expect(reopened.remote.sourceOwner(bot)).toBeNull();
  expect(reopened.remote.owner(im)).toBeNull();
});

test('a failed startup repair leaves the existing claim usable and all sources retryable', async () => {
  const { db, scheduled } = await previouslyClaimedFixture();
  db.exec(`CREATE TRIGGER fail_legacy_repair BEFORE INSERT ON remote_source_owner WHEN NEW.source_id='${bot}'
    BEGIN SELECT RAISE(ABORT, 'migration write failed'); END`);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const reopened = new CoworkStore(db, { deferRemoteSynchronization: true });
  expect(warn).toHaveBeenCalled();
  expect(reopened.agentOwnership.get(agentId)?.owner).toEqual(alice);
  expect(reopened.remote.sourceOwner(cron)).toBeNull();
  expect(reopened.remote.owner(scheduled)).toBeNull();
  expect(reopened.remote.sourceOwner(bot)).toBeNull();
  db.exec('DROP TRIGGER fail_legacy_repair');
  const retry = new CoworkStore(db, { deferRemoteSynchronization: true });
  expect(retry.remote.sourceOwner(cron)).toEqual(alice);
  expect(retry.remote.sourceOwner(bot)).toEqual(alice);
});

test('a mismatched mapping or missing session blocks the bot even when settings predate the claim', async () => {
  for (const sql of ["UPDATE im_session_mappings SET agent_id='main'", "UPDATE im_session_mappings SET cowork_session_id='absent'"]) {
    const { db, store, im, claim } = fixture();
    db.exec(sql);
    await claim();
    expect(store.remote.sourceOwner(bot)).toBeNull();
    expect(store.remote.owner(im)).toBeNull();
    expect(store.remote.sourceOwner(cron)).toEqual(alice);
  }
});

test('an unreadable instance still counts when checking a shortened binding for collisions', async () => {
  const { db, store, imStore, claim } = fixture();
  imStore.setDingTalkInstanceConfig(instance + '2', { enabled: false });
  db.prepare("UPDATE im_config SET value='{' WHERE key=?").run(`${platform}:${instance}2`);
  await claim();
  expect(store.remote.sourceOwner(bot)).toBeNull();
});

test('ordinary sessions and existing bindings are left unchanged by an Agent-only claim', async () => {
  const { store, claim, scheduled, im } = fixture();
  const ordinary = store.createSession('ordinary', '/tmp', '', 'auto', [], agentId).id;
  store.remote.bindSource(cron, alice);
  store.remote.bindSource(bot, alice);
  await claim();
  for (const id of [ordinary, scheduled, im]) {
    expect(store.remote.owner(id)).toBeNull();
    expect(store.remote.sync(id)).toBeNull();
  }
  expect(store.remote.sourceOwner(cron)).toEqual(alice);
  expect(store.remote.sourceOwner(bot)).toEqual(alice);
});

test('startup rejects mismatched receipt data even if the Agent is already owned', async () => {
  for (const sql of [
    "UPDATE ownership_association_operations SET owner_scope_key='enterprise:42'",
    "UPDATE ownership_association_operations SET owner_user_id='bob'",
    "UPDATE ownership_association_operations SET manifest_json=json_set(manifest_json,'$.targetId','other')",
    "UPDATE ownership_association_operations SET manifest_json='{'",
  ]) {
    const { db, im, scheduled } = await previouslyClaimedFixture();
    db.exec(sql);
    const reopened = new CoworkStore(db, { deferRemoteSynchronization: true });
    expect(reopened.remote.sourceOwner(cron)).toBeNull();
    expect(reopened.remote.sourceOwner(bot)).toBeNull();
    expect(reopened.remote.owner(im)).toBeNull();
    expect(reopened.remote.owner(scheduled)).toBeNull();
  }
});

test('a second bot with its own binding keeps its account and history during migration', async () => {
  const { store, imStore, claim, im } = fixture();
  const second = 'another-bot';
  const source = imAutomationSourceId(platform, second);
  imStore.setDingTalkInstanceConfig(second, { enabled: true });
  imStore.setIMSettings({ platformAgentBindings: { [`${platform}:${instance}`]: agentId, [`${platform}:${second}`]: AgentId.Main } });
  store.remote.bindSource(source, bob);
  const other = store.createSession('Other', '/tmp', '', 'auto', [], AgentId.Main).id;
  imStore.createSessionMapping('direct:peer', `${platform}:${second}`, other, AgentId.Main);
  store.runSessionTransaction(() => store.remote.associateHistorical(other, bob, Date.now()));
  await claim();
  expect(store.remote.sourceOwner(bot)).toEqual(alice);
  expect(store.remote.owner(im)).toEqual(alice);
  expect(store.remote.sourceOwner(source)).toEqual(bob);
  expect(store.remote.owner(other)).toEqual(bob);
  expect(store.remote.canUseSource(source, alice)).toBe(false);
  expect(store.canReadSession(other, alice)).toBe(false);
});

test('without a conversation both the bot and settings must have valid pre-claim timestamps', async () => {
  for (const updated of [1, 0, 4102444800000]) {
    const { db, store, claim } = fixture();
    db.exec('DELETE FROM im_session_mappings');
    db.prepare('UPDATE im_config SET updated_at=? WHERE key=?').run(updated, `${platform}:${instance}`);
    await claim();
    expect(store.remote.sourceOwner(bot)).toEqual(updated === 1 ? alice : null);
  }
});
