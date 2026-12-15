import { EventEmitter } from 'node:events';

import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { AgentId } from '../../shared/agent/constants';
import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { withWeixinLogin } from '../../shared/im/weixin';
import { OWNERSHIP_AUTO_CONTINUE_SOURCE, OWNERSHIP_BATCH_SOURCE, OWNERSHIP_MANUAL_SOURCE } from '../../shared/ownership/constants';
import { ImPeerKind } from '../../shared/platform';
import type { RemoteOwner } from '../../shared/remote/constants';
import { CoworkStore } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkStartOptions } from '../libs/agentEngine/types';
import { detachRemoteHistory } from '../libs/dataMigration/remoteHistoryRestore';
import { preserveLegacyImBotIdentities } from '../migration/legacyImBotIdentities';
import { imAutomationSourceId } from '../remote/automationOwnership';
import { AUTOMATION_OWNERSHIP_SOURCE, cloudSyncExcludedSessionSql, isCloudSyncExcludedSession } from '../remote/remoteCloudSyncPolicy';
import { DshImAttachmentKind, type DshImInboundEvent, DshImInboundHandler } from './dshImInboundHandler';
import { createAndBindImSession, resolveImConversationRoute } from './imConversationRoute';
import { IMStore } from './imStore';

vi.mock('electron', () => ({ app: { getAppPath: () => '/mock', getPath: () => '/tmp' } }));

const alice = { userId: 'alice', scopeKey: 'personal' };
const bob = { ...alice, userId: 'bob' };
const enterprise = { ...alice, scopeKey: 'enterprise:42' };
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
  vi.restoreAllMocks();
});

function fixture(source: string = OWNERSHIP_BATCH_SOURCE, overrides: Partial<DshImInboundEvent> = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);
    CREATE TABLE agents(id TEXT PRIMARY KEY,name TEXT,created_at INTEGER,updated_at INTEGER,subagent_allow_agent_ids TEXT);
    INSERT INTO agents VALUES ('main','Main',1,1,'[]'), ('writer','Writer',1,1,'[]');
    CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,agent_id TEXT,parent_session_id TEXT,status TEXT,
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
  const event: DshImInboundEvent = {
    platform: RetainedImPlatform.Weixin, instanceId: 'default', chatType: ImPeerKind.Direct,
    chatId: 'example-peer', senderId: 'example-peer', agentId: AgentId.Main, text: '你好，请只回复数字 123',
    ...overrides,
  };
  imStore.setWeixinConfig({ enabled: true, accountId: 'old@im.bot', userId: event.senderId, allowFrom: [event.chatId] });
  const sourceId = imAutomationSourceId(event.platform, event.instanceId);
  if (source === AUTOMATION_OWNERSHIP_SOURCE) store.remote.bindSource(sourceId, alice);
  const deps = { coworkStore: store, imStore, getDefaultCwd: () => '/tmp', getWeixinOwnerUserId: () => event.senderId };
  const resolve = () => resolveImConversationRoute(event, deps);
  const old = createAndBindImSession(resolve()!, deps);
  store.addMessage(old.id, { type: 'assistant', content: 'private history' });
  if (source !== AUTOMATION_OWNERSHIP_SOURCE) {
    store.remote.transaction(() => store.remote.associateHistorical(old.id, alice, Date.now(), source));
  }
  detachRemoteHistory(db, 'restored', true);

  const emitter = new EventEmitter();
  const run = async (id: string, _prompt: string, options?: CoworkStartOptions) => {
    options?.checkAccount?.();
    store.addMessage(id, { type: 'assistant', content: '123' });
    emitter.emit('complete', id);
  };
  const runtime = Object.assign(emitter, {
    startSession: vi.fn(run), continueSession: vi.fn(run), stopSession: vi.fn(), stopAllSessions: vi.fn(),
    respondToPermission: vi.fn(), isSessionActive: () => false, getSessionConfirmationMode: (): null => null,
  });
  const sendReply = vi.fn(async (_params: { text: string }) => ({}));
  const notifySessionsChanged = vi.fn();
  const transcribeVoice = vi.fn(async () => 'hello');
  const handler = new DshImInboundHandler({
    ...deps, runtime, sendReply, notifySessionsChanged, transcribeVoice,
    receiptStore: imStore.getCommandReceiptStore(), mediaCoalesceMs: 0, turnTimeoutMs: 500,
  });
  cleanup.push(() => { handler.dispose(); db.close(); });
  const send = (text = event.text, extra: Partial<DshImInboundEvent> = {}) => handler.enqueue({ ...event, text, ...extra });
  const count = () => db.prepare('SELECT count(*) FROM cowork_sessions').pluck().get();
  return { db, store, imStore, sourceId, resolve, old, deps, send, count, runtime, sendReply, notifySessionsChanged, transcribeVoice,
    switchTo: (next: RemoteOwner | null) => { actor = next; } };
}

test.each([OWNERSHIP_BATCH_SOURCE, OWNERSHIP_MANUAL_SOURCE, OWNERSHIP_AUTO_CONTINUE_SOURCE, AUTOMATION_OWNERSHIP_SOURCE])(
  'restored Weixin %s opens one writable conversation on the first message and preserves the old history',
  async source => {
    const f = fixture(source);
    const { remote } = f.store;
    // imPlatform is derived from the active route. Verify the stored history independently.
    const snapshot = () => ({
      row: f.db.prepare('SELECT * FROM cowork_sessions WHERE id=?').get(f.old.id),
      messages: f.store.getSession(f.old.id)?.messages,
      ownership: remote.ownershipRecord(f.old.id),
    });
    const before = snapshot();
    await f.send('/help');
    await f.send('/status');
    expect(f.sendReply).toHaveBeenCalledTimes(2);
    expect(f.sendReply.mock.calls[1][0].text).toContain(t('imCommandStatusRestored'));
    expect(f.count()).toBe(1);
    expect(f.resolve()?.existingMapping?.coworkSessionId).toBe(f.old.id);

    await f.send();
    expect(f.runtime.startSession).toHaveBeenCalledTimes(1);
    const [id, , options] = f.runtime.startSession.mock.calls[0];
    expect(id).not.toBe(f.old.id);
    expect(options?.checkAccount).toBeTypeOf('function');
    expect(f.sendReply.mock.calls.at(-1)?.[0].text).toBe('123');
    expect(f.resolve()?.existingSession?.id).toBe(id);
    expect(remote.owner(id)).toEqual(alice);
    expect(remote.sourceOwner(f.sourceId)).toEqual(source === AUTOMATION_OWNERSHIP_SOURCE ? alice : null);
    expect(remote.sync(id)).toBeNull();
    expect(remote.assertHistoryReader(f.old.id, alice)).toBe(true);
    expect(() => remote.assertActor(f.old.id, alice)).toThrow();
    expect(snapshot()).toEqual(before);
    expect(f.store.getSession(id)?.imPlatform).toBe(RetainedImPlatform.Weixin);
    expect(f.store.getSession(id)?.messages.map(m => m.content)).toEqual(['123']);
    await f.send('second');
    expect(f.runtime.continueSession).toHaveBeenCalledWith(id, 'second', expect.anything());
    expect(f.count()).toBe(2);
    f.switchTo(bob);
    expect(() => options?.checkAccount?.()).toThrow();
    await f.send();
    expect(f.runtime.continueSession).toHaveBeenCalledTimes(1);
    expect(f.count()).toBe(2);
  },
);

test('denied claims hide the session and log no private identifiers', async () => {
  const f = fixture();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const actor of [bob, enterprise, null]) {
    f.switchTo(actor);
    await f.send();
    await f.send('/status');
  }
  expect(f.sendReply.mock.calls.map(([reply]) => reply.text)).toEqual(Array(3).fill(t('imCommandRouteUnavailable')));
  expect(f.runtime.startSession).not.toHaveBeenCalled();
  expect(f.count()).toBe(1);
  expect(warn).toHaveBeenCalled();
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/example-peer|alice|bob|private history|enterprise/);
});

test('same-owner QR login finds the original Weixin bot and only moves that verified peer', async () => {
  const f = fixture();
  const platform = RetainedImPlatform.Weixin;
  const peer = 'example-peer';
  const legacy = 'old-im-bot:direct:' + peer;
  const unrelated = 'another-im-bot:direct:' + peer;
  f.imStore.deleteSessionMapping(peer, platform, AgentId.Main);
  f.imStore.createSessionMapping(legacy, platform, f.old.id, AgentId.Main);
  f.imStore.createSessionMapping(unrelated, platform, f.old.id, AgentId.Main);
  preserveLegacyImBotIdentities(f.db);
  f.imStore.setWeixinConfig(withWeixinLogin(f.imStore.getWeixinConfig(), {
    accountId: 'new@im.bot', userId: peer,
  }));
  expect(f.resolve()?.legacyDirect?.coworkSessionId).toBe(f.old.id);
  const changed = vi.fn(() => f.imStore.getSessionMapping(legacy, platform, AgentId.Main)?.coworkSessionId);
  f.store.onSessionProjectionChanges(changed);
  await f.send('/status', { messageId: 'status-1' });
  await f.send();
  const newId = f.runtime.startSession.mock.calls[0][0];
  expect(changed.mock.results[0].value).toBe(newId);
  expect(f.imStore.getSessionMapping(unrelated, platform, AgentId.Main)?.coworkSessionId).toBe(f.old.id);
  await f.send('next');
  expect(f.runtime.continueSession.mock.calls[0][0]).toBe(newId);
  expect(f.count()).toBe(2);
});

test('failed mapping changes roll back session creation and do not notify the desktop', () => {
  const f = fixture();
  const route = f.resolve()!;
  const changed = vi.fn();
  f.store.onSessionProjectionChanges(changed);
  vi.spyOn(f.imStore, 'updateSessionMappingTarget').mockImplementationOnce(() => { throw new Error('write failed'); });
  expect(() => createAndBindImSession(route, { ...f.deps, notifySessionsChanged: f.notifySessionsChanged })).toThrow('write failed');
  expect(f.notifySessionsChanged).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  expect(f.count()).toBe(1);
  expect(f.resolve()?.existingMapping?.coworkSessionId).toBe(f.old.id);
});

test('an authorized sender can retry after a failed rebind without an orphan session', async () => {
  const f = fixture();
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(f.imStore, 'updateSessionMappingTarget').mockImplementationOnce(() => { throw new Error('sensitive details'); });
  await f.send();
  expect(f.count()).toBe(1);
  expect(f.sendReply.mock.calls[0][0].text).toBe(t('imRestoredSessionCreateFailed'));
  expect(JSON.stringify(error.mock.calls)).not.toMatch(/sensitive details|example-peer/);
  await f.send();
  expect(f.count()).toBe(2);
  expect(f.sendReply.mock.calls.at(-1)?.[0].text).toBe('123');
});

test('a restored claim stays local across another restore, without binding the bot or another peer', async () => {
  const f = fixture();
  await f.send();
  const first = f.resolve()!.existingSession!.id;
  await f.send('hello', { chatId: 'other', senderId: 'other' });
  const other = f.runtime.startSession.mock.calls[1][0];
  expect(f.store.remote.owner(other)).toBeNull();
  detachRemoteHistory(f.db, 'again', true);
  await f.send();
  const second = f.resolve()!.existingSession!.id;
  expect(second).not.toBe(first);
  expect(f.store.remote.owner(second)).toEqual(alice);
  expect(f.store.remote.sourceOwner(f.sourceId)).toBeNull();
  expect(isCloudSyncExcludedSession(f.db, first)).toBe(true);
  const excluded = cloudSyncExcludedSessionSql(f.db, 's.id');
  expect(f.db.prepare(`SELECT ${excluded} FROM cowork_sessions s WHERE s.id=?`).pluck().get(first)).toBe(1);
});

test('a quarantined mapping, mismatched agent, or missing channel binding never authorizes a replacement', async () => {
  const quarantined = fixture();
  quarantined.db.prepare("UPDATE cowork_session_ownership SET ownership_status='quarantined'").run();
  const mismatch = fixture();
  mismatch.store.runSessionTransaction(() => mismatch.db.prepare("UPDATE cowork_sessions SET agent_id='writer'").run());
  const unbound = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  unbound.db.exec("DELETE FROM remote_source_owner; DELETE FROM remote_publication_origins WHERE kind='source'");
  for (const f of [quarantined, mismatch, unbound]) {
    await f.send();
    expect(f.resolve()).toBeNull();
    expect(f.count()).toBe(1);
    expect(f.runtime.startSession).not.toHaveBeenCalled();
    expect(f.sendReply).not.toHaveBeenCalled();
  }
});

test('restored Feishu thread and root still converge on one new session', async () => {
  const f = fixture(OWNERSHIP_MANUAL_SOURCE, {
    platform: RetainedImPlatform.Feishu, instanceId: 'bot', chatType: ImPeerKind.Group,
    replyContext: { threadId: 'thread', rootMessageId: 'root' },
  });
  await f.send();
  const id = f.resolve()!.existingSession!.id;
  await f.send('next', { replyContext: { threadId: 'root', rootMessageId: 'root' } });
  expect(f.runtime.startSession).toHaveBeenCalledTimes(1);
  expect(f.runtime.continueSession.mock.calls[0][0]).toBe(id);
  expect(f.count()).toBe(2);
});

test('commands do not write to restored history and /new with text uses a fresh session', async () => {
  const f = fixture();
  for (const command of ['/model default', '/permission read-only', '/compact', '/new']) {
    await f.send(command);
    expect(f.sendReply.mock.calls.at(-1)?.[0].text).toBe(t('imCommandStatusRestored'));
  }
  expect(f.count()).toBe(1);
  await f.send('/new hello');
  expect(f.runtime.startSession).toHaveBeenCalledTimes(1);
  expect(f.runtime.startSession.mock.calls[0][1]).toBe('hello');
  expect(f.count()).toBe(2);
});

test('a stale recovery cannot replace a newer mapping or act after an account switch', () => {
  const f = fixture();
  const route = f.resolve()!;
  f.switchTo(enterprise);
  expect(() => createAndBindImSession(route, f.deps)).toThrow();
  expect(f.count()).toBe(1);
  f.switchTo(alice);
  const fresh = createAndBindImSession(f.resolve()!, f.deps);
  expect(() => createAndBindImSession(route, f.deps)).toThrow();
  expect(f.count()).toBe(2);
  expect(f.resolve()?.existingSession?.id).toBe(fresh.id);
});

test('an account change during voice transcription leaves the restored mapping intact', async () => {
  const f = fixture();
  f.transcribeVoice.mockImplementationOnce(async () => {
    f.switchTo(bob);
    return 'transcribed';
  });
  await f.send('', { attachments: [{ kind: DshImAttachmentKind.Voice, dataBase64: 'YQ==' }] });
  expect(f.transcribeVoice).toHaveBeenCalledTimes(1);
  expect(f.count()).toBe(1);
  expect(f.runtime.startSession).not.toHaveBeenCalled();
  expect(f.sendReply).not.toHaveBeenCalled();
  f.switchTo(alice);
  expect(f.resolve()?.existingMapping?.coworkSessionId).toBe(f.old.id);
});

test.each([OWNERSHIP_BATCH_SOURCE, AUTOMATION_OWNERSHIP_SOURCE])(
  'switching space during the first turn on a restored %s suppresses the reply',
  async source => {
    const f = fixture(source);
    f.runtime.startSession.mockImplementationOnce(async (id) => {
      f.store.addMessage(id, { type: 'assistant', content: 'private reply' });
      f.switchTo(enterprise);
      f.runtime.emit('complete', id);
    });
    await f.send();
    expect(f.runtime.startSession).toHaveBeenCalledTimes(1);
    expect(f.sendReply).not.toHaveBeenCalled();
    f.switchTo(alice);
    await f.send();
    expect(f.runtime.continueSession.mock.calls[0][0]).toBe(f.runtime.startSession.mock.calls[0][0]);
    expect(f.sendReply.mock.calls[0][0].text).toBe('123');
  },
);
