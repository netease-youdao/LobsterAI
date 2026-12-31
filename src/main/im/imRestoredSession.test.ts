import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { AgentId } from '../../shared/agent/constants';
import { DesktopStopTiming } from '../../shared/cowork/desktopStop';
import { DshChannelState, RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { withWeixinLogin } from '../../shared/im/weixin';
import { OWNERSHIP_AUTO_CONTINUE_SOURCE, OWNERSHIP_BATCH_SOURCE, OWNERSHIP_MANUAL_SOURCE } from '../../shared/ownership/constants';
import { ImPeerKind } from '../../shared/platform';
import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import { CoworkStore } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkStartOptions } from '../libs/agentEngine/types';
import { detachRemoteHistory } from '../libs/dataMigration/remoteHistoryRestore';
import { preserveLegacyImBotIdentities } from '../migration/legacyImBotIdentities';
import { imAutomationSourceId } from '../remote/automationOwnership';
import { AUTOMATION_OWNERSHIP_SOURCE, cloudSyncExcludedSessionSql, isCloudSyncExcludedSession } from '../remote/remoteCloudSyncPolicy';
import { DshImAttachmentKind, type DshImInboundEvent, DshImInboundHandler, parseDshImInboundEvent } from './dshImInboundHandler';
import { createAndBindImSession, resolveImConversationRoute } from './imConversationRoute';
import { imInboundKey, ImInboundPhase } from './imInboundInbox';
import { ImInboundRecovery } from './imInboundRecovery';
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

function fixture(source: string = OWNERSHIP_BATCH_SOURCE, overrides: Partial<DshImInboundEvent> = {}, file = ':memory:') {
  const db = new Database(file);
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
    options?.beforeImDispatch?.('native', options.requestId!, 'user-message');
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
    receiptStore: imStore.getCommandReceiptStore(), mediaCoalesceMs: 0,
  });
  cleanup.push(() => { handler.dispose(); if (db.open) db.close(); });
  const send = (text = event.text, extra: Partial<DshImInboundEvent> = {}) => handler.enqueue({ ...event, text, ...extra });
  const count = () => db.prepare('SELECT count(*) FROM cowork_sessions').pluck().get();
  return { db, store, imStore, handler, event, sourceId, resolve, old, deps, send, count, runtime, sendReply, notifySessionsChanged, transcribeVoice,
    switchTo: (next: RemoteOwner | null) => { actor = next; } };
}

test.each(['event', 'cold', 'timeout'])('a bound IM session waits for the previous ledger entry to close (%s)', async mode => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const [id, , options] = f.runtime.startSession.mock.calls[0];
  f.store.remote.beginRun(id);
  vi.useFakeTimers();
  try {
    const next = f.send('next');
    f.runtime.emit('runTermination', id, 'stale', RemoteRunStatus.Succeeded);
    await vi.advanceTimersByTimeAsync(DesktopStopTiming.Delivery);
    expect(f.runtime.continueSession).not.toHaveBeenCalled();
    expect(f.sendReply).toHaveBeenCalledOnce();
    if (mode !== 'timeout') {
      f.store.remote.updateRun(id, RemoteRunStatus.Succeeded);
      if (mode === 'event') f.runtime.emit('runTermination', id, options?.requestId, RemoteRunStatus.Succeeded);
      else await vi.advanceTimersByTimeAsync(DesktopStopTiming.Delivery);
      await next;
      expect(f.runtime.continueSession).toHaveBeenCalledExactlyOnceWith(id, 'next', expect.anything());
    } else {
      await vi.advanceTimersByTimeAsync(DesktopStopTiming.Recovery - DesktopStopTiming.Delivery);
      await next;
      expect(f.runtime.continueSession).not.toHaveBeenCalled();
      expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: t('imReplyPreviousRunPending') }));
    }
  } finally {
    vi.useRealTimers();
  }
});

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
    if (source === AUTOMATION_OWNERSHIP_SOURCE) expect(() => f.send()).toThrow('IM source access denied');
    else await f.send();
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

test('a /new prompt survives a restart while the reset notification is still in flight', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const [id] = f.runtime.startSession.mock.calls[0];
  const reset = vi.fn(async () => {});
  Object.assign(f.runtime, { resetSessionContext: reset });
  const notification = Promise.withResolvers<object>();
  f.sendReply.mockImplementationOnce(() => notification.promise);
  const event = { ...f.event, text: '/new /stop', messageId: 'reset-prompt' };
  const delivery = f.handler.enqueue(event);
  await vi.waitFor(() => expect(f.sendReply).toHaveBeenCalledTimes(2));
  const inbox = f.imStore.getInboundInbox();
  const [row] = inbox.pending(alice);
  expect(row.key).toBe(imInboundKey(event, alice));
  expect(row.sessionId).toBe(id);
  expect(JSON.parse(row.payload)).toMatchObject({ text: '/stop', messageId: event.messageId });
  expect(f.handler.resumePending()).toBe(0);
  f.handler.dispose();
  notification.resolve({});
  await delivery;
  const handler = new DshImInboundHandler({
    ...f.deps, runtime: f.runtime, sendReply: f.sendReply, receiptStore: f.imStore.getCommandReceiptStore(),
  });
  cleanup.push(() => handler.dispose());
  expect(handler.resumePending()).toBe(1);
  await handler.enqueue(event);
  await vi.waitFor(() => expect(inbox.pending(alice)).toHaveLength(0));
  expect(reset).toHaveBeenCalledOnce();
  expect(f.runtime.continueSession).toHaveBeenCalledExactlyOnceWith(id, '/stop', expect.anything());
  expect(f.runtime.stopSession).not.toHaveBeenCalled();
});

test('a reset queued before startup runs once ahead of the next prompt and is retriable after a failed insert', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const reset = vi.fn(async () => {});
  Object.assign(f.runtime, { resetSessionContext: reset });
  let ready = false;
  const handler = new DshImInboundHandler({
    ...f.deps, runtime: f.runtime, sendReply: f.sendReply, receiptStore: f.imStore.getCommandReceiptStore(),
    canResumeInbound: () => ready,
  });
  cleanup.push(() => handler.dispose());
  const event = { ...f.event, text: '/reset first', messageId: 'boot-reset' };
  const inbox = f.imStore.getInboundInbox();
  vi.spyOn(inbox, 'accept').mockImplementationOnce(() => { throw new Error('busy'); });
  expect(() => handler.enqueue(event)).toThrow('busy');
  await handler.enqueue(event);
  await handler.enqueue({ ...f.event, text: 'second', messageId: 'boot-next' });
  expect(inbox.pending(alice)).toHaveLength(2);
  expect(reset).not.toHaveBeenCalled();
  ready = true;
  expect(handler.resumePending()).toBe(2);
  await handler.enqueue(event);
  await vi.waitFor(() => expect(f.runtime.continueSession).toHaveBeenCalledTimes(2));
  expect(f.runtime.continueSession.mock.calls.map(call => call[1])).toEqual(['first', 'second']);
  expect(reset).toHaveBeenCalledOnce();
  expect(inbox.pending(alice)).toHaveLength(0);
});

test('a reset with an uncertain outcome cannot replay the reset or submit its argument', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const reset = vi.fn(async () => { throw new Error('lost reset receipt'); });
  Object.assign(f.runtime, { resetSessionContext: reset });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const event = { ...f.event, text: '/new first', messageId: 'uncertain-reset' };
  await f.handler.enqueue(event);
  await f.handler.enqueue(event);
  expect(f.handler.resumePending()).toBe(0);
  expect(reset).toHaveBeenCalledOnce();
  expect(f.runtime.continueSession).not.toHaveBeenCalled();
  expect(f.db.prepare('SELECT phase FROM im_inbound_inbox WHERE key=?').pluck().get(imInboundKey(event, alice)))
    .toBe(ImInboundPhase.Review);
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

test('a restart reopens only never-submitted SQLite inputs for the current account and connected bot', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'im-inbox-'));
  const file = join(directory, 'store.sqlite');
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE, {}, file);
  const platform = f.event.platform;
  const instance = f.event.instanceId!;
  const submitted = { ...f.event, text: 'already sent', messageId: 'submitted' };
  const queued = { ...f.event, text: 'next', messageId: 'queued', replyContext: { contextToken: 'next' } };
  f.runtime.startSession.mockImplementationOnce(async (_id, _prompt, opts) => {
    opts?.beforeImDispatch?.('native', opts.requestId!, 'user-message');
  });
  const first = f.handler.enqueue(submitted);
  await vi.waitFor(() => expect(f.runtime.startSession).toHaveBeenCalledOnce());
  const [id, , options] = f.runtime.startSession.mock.calls[0];
  const second = f.handler.enqueue(queued);
  expect(f.db.prepare('SELECT phase, payload, session_id, request_id, user_message_id FROM im_inbound_inbox WHERE key=?')
    .get(imInboundKey(submitted, alice))).toEqual({
    phase: ImInboundPhase.Submitted, payload: JSON.stringify(submitted), session_id: id,
    request_id: options?.requestId, user_message_id: 'user-message',
  });
  expect(f.imStore.getInboundInbox().pending(alice)).toHaveLength(1);
  f.handler.dispose();
  await Promise.all([first, second]);
  f.db.close();

  const db = new Database(file);
  const coworkStore = new CoworkStore(db);
  const imStore = new IMStore(db);
  let owner = bob;
  coworkStore.remoteCreationOwner = () => owner;
  const canResumeInbound = vi.fn(() => false);
  f.runtime.continueSession.mockImplementationOnce(async (sessionId, _prompt, opts) => {
    opts?.checkAccount?.();
    opts?.beforeImDispatch?.('native', opts.requestId!, 'user-message-2');
    coworkStore.addMessage(sessionId, { type: 'assistant', content: 'recovered' });
    f.runtime.emit('complete', sessionId);
  });
  const handler = new DshImInboundHandler({
    ...f.deps, coworkStore, imStore, runtime: f.runtime, sendReply: f.sendReply, canResumeInbound,
  });
  cleanup.push(() => {
    handler.dispose();
    db.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  expect(handler.resumePending()).toBe(0);
  owner = alice;
  expect(handler.resumePending(platform, 'another-bot')).toBe(0);
  expect(handler.resumePending(platform, instance)).toBe(0);
  expect(canResumeInbound).toHaveBeenLastCalledWith(platform, instance, AgentId.Main);
  canResumeInbound.mockReturnValue(true);
  expect(handler.resumePending(platform, instance)).toBe(1);
  expect(handler.resumePending(platform, instance)).toBe(0);
  await Promise.all([handler.enqueue(submitted), handler.enqueue(queued)]);
  await vi.waitFor(() => expect(f.sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: 'recovered', replyContext: queued.replyContext,
  })));
  expect(f.runtime.startSession).toHaveBeenCalledOnce();
  expect(f.runtime.continueSession).toHaveBeenCalledExactlyOnceWith(id, queued.text, expect.anything());
  expect(db.prepare('SELECT phase, payload FROM im_inbound_inbox ORDER BY rowid').all()).toEqual([
    { phase: ImInboundPhase.Submitted, payload: JSON.stringify(submitted) }, { phase: ImInboundPhase.Settled, payload: null },
  ]);
});

test('the inbox commits before acknowledgement, rolls back a partial claim, and isolates duplicate keys', async () => {
  const f = fixture();
  const inbox = f.imStore.getInboundInbox();
  const event = { ...f.event, messageId: 'shared' };
  const key = imInboundKey(event, alice);
  const other = { ...event, instanceId: 'another-bot' };
  const otherKey = imInboundKey(other, alice);
  expect(inbox.accept(key, event, alice, Date.now())).toBe(true);
  expect(inbox.accept(otherKey, other, alice, Date.now())).toBe(true);
  expect(inbox.accept(imInboundKey(event, bob), event, bob, Date.now())).toBe(true);
  expect(inbox.pending(bob)).toHaveLength(1);
  expect(inbox.pending(alice)).toHaveLength(2);
  inbox.prepare([otherKey], 'other-session', 'other-request');
  inbox.submit([otherKey], 'other-session', 'other-request');
  expect(() => inbox.prepare([key, otherKey], 'session', 'request')).toThrow();
  expect(inbox.pending(alice).map(row => row.key)).toEqual([key]);
  expect(inbox.accept(key, event, alice, Date.now())).toBe(false);
  f.db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON im_inbound_inbox BEGIN SELECT RAISE(FAIL,'unavailable'); END");
  expect(() => f.send('not accepted', { messageId: 'failed' })).toThrow('unavailable');
  expect(inbox.has(imInboundKey({ ...event, messageId: 'failed' }, alice))).toBe(false);
  f.db.exec('DROP TRIGGER fail_insert');
  await f.send('retry', { messageId: 'failed' });
  expect(inbox.has(imInboundKey({ ...event, messageId: 'failed' }, alice))).toBe(true);
});

test('a failed outbound reply is recorded separately and never causes another execution', async () => {
  const f = fixture();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  f.sendReply.mockRejectedValueOnce(new Error('offline'));
  const event = { ...f.event, messageId: 'unsent' };
  await f.handler.enqueue(event);
  const [id, , options] = f.runtime.startSession.mock.calls[0];
  expect(f.db.prepare('SELECT phase, session_id, request_id, payload FROM im_inbound_inbox').get()).toEqual({
    phase: ImInboundPhase.ReplyFailed, session_id: id, request_id: options?.requestId, payload: null,
  });
  expect(f.handler.resumePending()).toBe(0);
  await f.handler.enqueue(event);
  expect(f.runtime.startSession).toHaveBeenCalledOnce();
  expect(f.runtime.continueSession).not.toHaveBeenCalled();
  expect(f.sendReply).toHaveBeenCalledOnce();
});

test.each([true, false])('/stop while waiting on the preceding ledger reports the real stop outcome (%s)', async confirmed => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const [id] = f.runtime.startSession.mock.calls[0];
  f.store.remote.beginRun(id);
  const stopDesktopSession = vi.fn(async () => confirmed);
  Object.assign(f.runtime, { isSessionActive: () => true, stopDesktopSession });
  vi.useFakeTimers();
  try {
    const next = f.send('waiting', { messageId: 'next' });
    await vi.advanceTimersByTimeAsync(1);
    await f.send('/stop', { messageId: 'stop' });
    await next;
    expect(stopDesktopSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.runtime.stopSession).not.toHaveBeenCalled();
    expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({
      text: t(confirmed ? 'imCommandStopRequested' : 'imCommandStopUnavailable'),
    }));
    expect(f.imStore.getInboundInbox().pending(alice)).toEqual([]);
    expect(f.runtime.continueSession).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('/new cannot rotate a native session while its prior stop still needs confirmation', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const [id] = f.runtime.startSession.mock.calls[0];
  const remote = f.store.remote;
  f.store.updateSession(id, { claudeSessionId: 'dsh:session-old', status: 'running' });
  remote.beginRun(id, 'run-old');
  remote.markExecutionDispatch(id, 'run-old');
  remote.markRunDispatched(id);
  remote.put('desktopStop:' + id, { nativeId: 'session-old', runId: 'run-old', requestId: 'req-old', owner: alice });
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  const resetSessionContext = vi.fn(async () => {});
  Object.assign(f.runtime, { resetSessionContext });
  await f.send('/new rejected', { messageId: 'new-cold' });
  expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: t('imReplyPreviousRunPending') }));
  vi.useFakeTimers();
  try {
    const waiting = f.send('waiting', { messageId: 'waiting' });
    await vi.advanceTimersByTimeAsync(1);
    const command = f.send('/new', { messageId: 'new' });
    await vi.advanceTimersByTimeAsync(DesktopStopTiming.Recovery);
    await Promise.all([waiting, command]);
    expect(resetSessionContext).not.toHaveBeenCalled();
    expect(f.runtime.continueSession).not.toHaveBeenCalled();
    expect(f.store.getSession(id)?.claudeSessionId).toBe('dsh:session-old');
    expect(remote.get('desktopStop:' + id)).toMatchObject({ nativeId: 'session-old' });
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: t('imReplyPreviousRunPending') }));
  } finally {
    vi.useRealTimers();
  }
});

test('a later private message cannot extend the first wait or resurrect a refusal in flight', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const [id] = f.runtime.startSession.mock.calls[0];
  f.store.remote.beginRun(id);
  vi.useFakeTimers();
  try {
    const gate = Promise.withResolvers<object>();
    f.sendReply.mockImplementationOnce(() => gate.promise);
    const first = f.send('declined', { messageId: 'A', replyContext: { contextToken: 'A' } });
    await vi.advanceTimersByTimeAsync(DesktopStopTiming.Recovery - 1);
    const second = f.send('followup', { messageId: 'B' });
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({
      text: t('imReplyPreviousRunPending'), replyContext: { contextToken: 'A' },
    }));
    expect(f.imStore.getInboundInbox().pending(alice)).toHaveLength(1);
    const retry = f.send('declined', { messageId: 'retry' });
    f.store.remote.updateRun(id, RemoteRunStatus.Succeeded);
    gate.resolve({});
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([first, second, retry]);
    expect(f.runtime.continueSession).toHaveBeenCalledExactlyOnceWith(id, 'followup\ndeclined', expect.anything());
    expect(f.imStore.getInboundInbox().pending(alice)).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test('a long group queue retains every message ID and /stop closes all undelivered inputs', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE, {
    platform: RetainedImPlatform.Popo, instanceId: 'bot', chatId: 'room', chatType: ImPeerKind.Group, senderId: 'alert',
  });
  f.runtime.startSession.mockImplementationOnce(async (_id, _prompt, opts) => {
    opts?.beforeImDispatch?.('native', opts.requestId!, 'user-message');
  });
  Object.assign(f.runtime, { stopDesktopSession: vi.fn(async () => true) });
  const active = f.send('active', { messageId: 'active' });
  await vi.waitFor(() => expect(f.runtime.startSession).toHaveBeenCalledOnce());
  const work = Array.from({ length: 1025 }, (_, i) => f.send('request', { messageId: String(i) }));
  await f.send('request', { messageId: '0' });
  const inbox = f.imStore.getInboundInbox();
  expect(inbox.pending(alice)).toHaveLength(1025);
  await f.send('/stop', { messageId: 'stop' });
  await Promise.all([active, ...work]);
  expect(inbox.pending(alice)).toHaveLength(0);
  await f.send('request', { messageId: '0' });
  expect(f.runtime.continueSession).not.toHaveBeenCalled();
  expect(f.handler.resumePending()).toBe(0);
});

test.each([true, false])('a pre-dispatch restart resumes the prepared input once (user row written: %s)', async persisted => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const [id] = f.runtime.startSession.mock.calls[0];
  const event = { ...f.event, messageId: 'new', text: 'action' };
  const key = imInboundKey(event, alice);
  const inbox = f.imStore.getInboundInbox();
  inbox.accept(key, event, alice, Date.now());
  inbox.prepare([key], id, 'pre-dispatch');
  if (persisted) f.store.addMessage(id, { type: 'user', content: event.text, metadata: { requestId: 'pre-dispatch' } });
  f.runtime.continueSession.mockImplementationOnce(async (sessionId, prompt, options) => {
    const dispatch = options?.beforeImDispatch;
    expect(dispatch).toBeDefined();
    expect(Boolean(options?.skipInitialUserMessage)).toBe(persisted);
    if (!options?.skipInitialUserMessage) f.store.addMessage(sessionId, { type: 'user', content: prompt });
    expect(() => dispatch?.('native', 'different', 'input')).toThrow();
    dispatch?.('native', options!.requestId!, 'input');
    // A transport retry is valid only for the exact same request and user input.
    dispatch?.('native', options!.requestId!, 'input');
    expect(() => dispatch?.('native', options!.requestId!, 'different')).toThrow();
    expect(() => dispatch?.('other', options!.requestId!, 'input')).toThrow();
    f.store.addMessage(sessionId, { type: 'assistant', content: 'sent' });
    f.runtime.emit('complete', sessionId);
  });
  expect(f.handler.resumePending()).toBe(1);
  await vi.waitFor(() => expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'sent' })));
  expect(f.handler.resumePending()).toBe(0);
  await f.handler.enqueue(event);
  expect(f.runtime.continueSession).toHaveBeenCalledOnce();
  expect(f.store.getSession(id)?.messages.filter(message => message.type === 'user')).toHaveLength(1);
  expect(f.db.prepare('SELECT phase, payload FROM im_inbound_inbox WHERE key=?').get(key))
    .toEqual({ phase: ImInboundPhase.Settled, payload: null });
});

test('stop before prompt admission prevents a late dispatch or replay of the prepared input', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  f.runtime.startSession.mockImplementationOnce(async () => {});
  const stopDesktopSession = vi.fn(async () => true);
  Object.assign(f.runtime, { stopDesktopSession });
  const turn = f.send('work', { messageId: 'work' });
  await vi.waitFor(() => expect(f.runtime.startSession).toHaveBeenCalledOnce());
  const [id, , options] = f.runtime.startSession.mock.calls[0];
  await f.send('/stop', { messageId: 'stop' });
  await turn;
  expect(stopDesktopSession).toHaveBeenCalledExactlyOnceWith(id);
  expect(() => options!.beforeImDispatch!('native', options!.requestId!, 'input')).toThrow();
  expect(f.handler.resumePending()).toBe(0);
  expect(f.db.prepare('SELECT phase, payload FROM im_inbound_inbox').get())
    .toEqual({ phase: ImInboundPhase.Declined, payload: null });
});

test('a cold /stop cancels only its own bot in a shared group without waking any prompt', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE, {
    platform: RetainedImPlatform.Popo, instanceId: 'bot-a', chatId: 'room', chatType: ImPeerKind.Group, senderId: 'owner',
  });
  const inbox = f.imStore.getInboundInbox();
  const first = { ...f.event, messageId: 'same-id' };
  const other = { ...first, instanceId: 'bot-b' };
  inbox.accept(imInboundKey(first, alice), first, alice, Date.now());
  inbox.accept(imInboundKey(other, alice), other, alice, Date.now());
  await f.send('/stop', { messageId: 'stop' });
  expect(f.runtime.startSession).not.toHaveBeenCalled();
  expect(f.runtime.continueSession).not.toHaveBeenCalled();
  expect(inbox.pending(alice).map(row => row.instanceId)).toEqual(['bot-b']);
  expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: t('imReplyStopped') }));
  f.imStore.deletePopoInstance('bot-b');
  expect(inbox.pending(alice)).toHaveLength(0);
});

test('a deleted session loses the unresolved request body but keeps its duplicate receipt', async () => {
  const f = fixture();
  await f.send();
  const [id] = f.runtime.startSession.mock.calls[0];
  const inbox = f.imStore.getInboundInbox();
  const event = { ...f.event, messageId: 'pending' };
  const key = imInboundKey(event, alice);
  inbox.accept(key, event, alice, Date.now());
  inbox.prepare([key], id, 'request');
  inbox.submit([key], id, 'request', 'native', 'input');
  f.store.runSessionTransaction(() => f.db.prepare('DELETE FROM cowork_sessions WHERE id=?').run(id));
  expect(inbox.has(key)).toBe(true);
  expect(f.db.prepare('SELECT payload FROM im_inbound_inbox WHERE key=?').pluck().get(key)).toBeNull();
});

test.each([
  [ImInboundPhase.Preparing, ImInboundPhase.Queued],
  [ImInboundPhase.Submitted, ImInboundPhase.Preparing],
  [ImInboundPhase.Settled, ImInboundPhase.Review],
] as const)('a SQLite fault writing %s releases callers and retains only proven recoverable work', async (fault, phase) => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE, {
    platform: RetainedImPlatform.Popo, instanceId: 'bot', chatId: 'room', chatType: ImPeerKind.Group, senderId: 'alert',
  });
  const inbox = f.imStore.getInboundInbox();
  const input = { ...f.event, text: 'first', messageId: 'first', replyContext: { messageId: 'first' } };
  const key = imInboundKey(input, alice);
  f.db.exec(`CREATE TRIGGER fail_transition BEFORE UPDATE ON im_inbound_inbox
    WHEN OLD.key='${key}' AND NEW.phase='${fault}' BEGIN SELECT RAISE(FAIL, 'private sqlite detail'); END`);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await Promise.all([f.handler.enqueue(input), f.send('next', { messageId: 'next' })]);
  expect(f.sendReply).toHaveBeenCalledTimes(2);
  expect(f.sendReply).toHaveBeenNthCalledWith(1, expect.objectContaining({
    text: fault === ImInboundPhase.Settled ? '123' : t('imReplyDeliveryUnconfirmed'), replyContext: input.replyContext,
  }));
  expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: '123' }));
  expect(f.db.prepare('SELECT phase, payload FROM im_inbound_inbox WHERE key=?').get(key))
    .toEqual({ phase, payload: JSON.stringify(input) });
  f.db.exec('DROP TRIGGER fail_transition');
  const canRecover = fault !== ImInboundPhase.Settled;
  expect(inbox.pending(alice)).toHaveLength(canRecover ? 1 : 0);
  expect(f.handler.resumePending()).toBe(canRecover ? 1 : 0);
  if (canRecover) await vi.waitFor(() => expect(f.sendReply).toHaveBeenCalledTimes(3));
  expect(f.handler.resumePending()).toBe(0);
  await f.handler.enqueue(input);
  const [id] = f.runtime.continueSession.mock.calls[0];
  expect(f.store.getSession(id)?.messages.filter(message => message.type === 'assistant')).toHaveLength(2);
});

test('a failure while recording a refusal never resurrects the rejected request', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  await f.send();
  const [id] = f.runtime.startSession.mock.calls[0];
  f.store.remote.beginRun(id);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  f.db.exec(`CREATE TRIGGER fail_decline BEFORE UPDATE ON im_inbound_inbox
    WHEN NEW.phase='${ImInboundPhase.Declined}' BEGIN SELECT RAISE(FAIL, 'busy'); END`);
  vi.useFakeTimers();
  try {
    const waiting = f.send('do not repeat', { messageId: 'first' });
    await vi.advanceTimersByTimeAsync(DesktopStopTiming.Recovery);
    await waiting;
    expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: t('imReplyDeliveryUnconfirmed') }));
    f.store.remote.updateRun(id, RemoteRunStatus.Succeeded);
    expect(f.handler.resumePending()).toBe(0);
    await f.send('next');
    expect(f.runtime.continueSession).toHaveBeenCalledExactlyOnceWith(id, 'next', expect.anything());
  } finally {
    vi.useRealTimers();
  }
});

test.each(['', '/new hello', '/stop', 'caption'])('an oversized attachment batch with text "%s" is rejected even on restart', async text => {
  const f = fixture();
  const inbox = f.imStore.getInboundInbox();
  const event = parseDshImInboundEvent({
    ...f.event, attachmentLimitExceeded: true, text, messageId: 'oversized', replyContext: { contextToken: 'large' },
  })!;
  expect(event?.attachmentLimitExceeded).toBe(true);
  const key = imInboundKey(event, alice);
  inbox.accept(key, event, alice, Date.now());
  expect(f.handler.resumePending()).toBe(1);
  await vi.waitFor(() => expect(f.db.prepare('SELECT phase FROM im_inbound_inbox WHERE key=?').pluck().get(key))
    .toBe(ImInboundPhase.Declined));
  await f.handler.enqueue(event);
  expect(f.sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: t('imAttachmentBatchTooLarge'), replyContext: event.replyContext,
  }));
  expect(f.runtime.startSession).not.toHaveBeenCalled();
  expect(f.runtime.stopSession).not.toHaveBeenCalled();
  expect(f.count()).toBe(1);
});

test('a configured bot accepts new messages during bootstrap and reconnect without overtaking its backlog', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  f.handler.dispose();
  const platform = RetainedImPlatform.Weixin;
  const instanceId = 'default';
  let ready = false;
  let handler: DshImInboundHandler;
  const recovery = new ImInboundRecovery(() => ready,
    () => [{ platform, instanceId, enabled: true, agentId: AgentId.Main, config: {} }], vi.fn(), () => handler);
  handler = new DshImInboundHandler({
    ...f.deps, runtime: f.runtime, sendReply: f.sendReply,
    isInboundConfigured: recovery.isConfigured.bind(recovery), canResumeInbound: recovery.canResume.bind(recovery),
  });
  cleanup.unshift(() => handler.dispose());
  const event = (text: string) => ({ ...f.event, text, messageId: text, replyContext: { contextToken: text } });
  const inbox = f.imStore.getInboundInbox();
  inbox.accept(imInboundKey(event('A'), alice), event('A'), alice, Date.now());
  recovery.status(platform, instanceId, { state: DshChannelState.Connected });
  await handler.enqueue(event('B'));
  await handler.enqueue(event('B'));
  expect(() => handler.enqueue({ ...event('unconfigured'), instanceId: 'removed' })).toThrow();
  expect(() => handler.enqueue({ ...event('wrong'), agentId: 'writer' })).toThrow();
  expect(inbox.pending(alice)).toHaveLength(2);
  expect(f.runtime.startSession).not.toHaveBeenCalled();
  expect(f.sendReply).not.toHaveBeenCalled();
  ready = true;
  recovery.resume();
  await vi.waitFor(() => expect(f.sendReply).toHaveBeenCalledTimes(2));
  recovery.status(platform, instanceId, { state: DshChannelState.Reconnecting });
  await handler.enqueue(event('C'));
  expect(inbox.pending(alice)).toHaveLength(1);
  expect(f.sendReply).toHaveBeenCalledTimes(2);
  recovery.status(platform, instanceId, { state: DshChannelState.Connected });
  await vi.waitFor(() => expect(f.sendReply).toHaveBeenCalledTimes(3));
  expect(f.runtime.startSession.mock.calls.map(call => call[1])).toEqual(['A']);
  expect(f.runtime.continueSession.mock.calls.map(call => call[1])).toEqual(['B', 'C']);
  for (const [i, id] of ['A', 'B', 'C'].entries()) {
    expect(f.sendReply).toHaveBeenNthCalledWith(i + 1, expect.objectContaining({ replyContext: event(id).replyContext }));
  }
  expect(inbox.pending(alice)).toHaveLength(0);
});

test('replacing a POPO bot fences both the queued and preparing inputs, including a late adapter callback', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE, {
    platform: RetainedImPlatform.Popo, instanceId: 'bot', chatId: 'room', chatType: ImPeerKind.Group, senderId: 'alert',
  });
  f.imStore.setPopoInstanceConfig('bot', { appKey: 'old' });
  const gate = Promise.withResolvers<void>();
  const submitted = vi.fn();
  f.runtime.startSession.mockImplementationOnce(async (_id, _prompt, opts) => {
    await gate.promise;
    opts?.beforeImDispatch?.('native', opts.requestId!, 'input');
    submitted();
  });
  const active = f.send('active', { messageId: 'active' });
  await vi.waitFor(() => expect(f.runtime.startSession).toHaveBeenCalledOnce());
  const waiting = f.send('waiting', { messageId: 'waiting' });
  f.imStore.setPopoInstanceConfig('bot', { instanceName: 'renamed' });
  expect(f.imStore.getInboundInbox().pending(alice)).toHaveLength(2);
  f.imStore.setPopoInstanceConfig('bot', { appKey: 'replacement' });
  gate.resolve();
  await Promise.all([active, waiting]);
  expect(submitted).not.toHaveBeenCalled();
  expect(f.runtime.continueSession).not.toHaveBeenCalled();
  expect(f.sendReply).not.toHaveBeenCalled();
  expect(f.handler.resumePending()).toBe(0);
  expect(f.db.prepare('SELECT phase FROM im_inbound_inbox').pluck().all())
    .toEqual([ImInboundPhase.Review, ImInboundPhase.Review]);
  await f.send('new', { messageId: 'new' });
  expect(f.runtime.continueSession).toHaveBeenCalledExactlyOnceWith(expect.anything(), '[alert] new', expect.anything());
});

test('redelivering a permission decision after restart cannot authorize the next request', async () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE);
  const ask = async (id: string, prompt: string, options?: CoworkStartOptions) => {
    options?.beforeImDispatch?.('native', options.requestId!, 'user-message');
    f.runtime.emit('permissionRequest', id, { requestId: 'approval-' + prompt, toolName: 'write', toolInput: {} });
  };
  f.runtime.startSession.mockImplementationOnce(ask);
  f.runtime.continueSession.mockImplementationOnce(ask);
  const first = f.send('first', { messageId: 'first' });
  const [id] = f.runtime.startSession.mock.calls[0];
  const approval = { ...f.event, messageId: 'ack-1', text: '1' };
  const inbox = f.imStore.getInboundInbox();
  const write = vi.spyOn(inbox, 'consumeApproval').mockImplementationOnce(() => { throw new Error('disk full'); });
  expect(() => f.handler.enqueue(approval)).toThrow('disk full');
  expect(f.runtime.respondToPermission).not.toHaveBeenCalled();
  write.mockRestore();
  await f.handler.enqueue(approval);
  expect(f.runtime.respondToPermission.mock.calls[0][0]).toBe('approval-first');
  f.runtime.emit('complete', id);
  await first;
  f.handler.dispose();
  const handler = new DshImInboundHandler({ ...f.deps, runtime: f.runtime, sendReply: f.sendReply });
  cleanup.unshift(() => handler.dispose());
  const second = handler.enqueue({ ...f.event, text: 'second', messageId: 'second' });
  await handler.enqueue(approval);
  expect(f.runtime.respondToPermission).toHaveBeenCalledOnce();
  await handler.enqueue({ ...approval, messageId: 'ack-2' });
  expect(f.runtime.respondToPermission.mock.calls[1][0]).toBe('approval-second');
  f.runtime.emit('complete', id);
  await second;
  expect(inbox.pending(alice)).toEqual([]);
});

test('changing a Feishu application quarantines its backlog in the same transaction as the config change', () => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE, {
    platform: RetainedImPlatform.Feishu, instanceId: 'bot', chatId: 'room', chatType: ImPeerKind.Group, senderId: 'alert',
  });
  const inbox = f.imStore.getInboundInbox();
  f.imStore.setFeishuInstanceConfig('bot', { appId: 'old', enabled: true });
  const event = { ...f.event, text: 'old', messageId: 'old' };
  const key = imInboundKey(event, alice);
  inbox.accept(key, event, alice, Date.now());
  f.imStore.setFeishuInstanceConfig('bot', { instanceName: 'new name' });
  f.db.exec("CREATE TRIGGER reject_config BEFORE UPDATE ON im_config BEGIN SELECT RAISE(ABORT, 'fault'); END");
  expect(() => f.imStore.setFeishuInstanceConfig('bot', { appId: 'new' })).toThrow('fault');
  expect(inbox.pending(alice)).toHaveLength(1);
  f.db.exec('DROP TRIGGER reject_config');
  f.imStore.setFeishuInstanceConfig('bot', { appId: 'new' });
  expect(f.handler.resumePending()).toBe(0);
  expect(f.runtime.startSession).not.toHaveBeenCalled();
  expect(f.db.prepare('SELECT phase FROM im_inbound_inbox WHERE key=?').pluck().get(key)).toBe(ImInboundPhase.Review);
});

test.each(['replace', 'remove'])('an in-flight approval and reply cannot follow a bot change (%s)', async change => {
  const f = fixture(AUTOMATION_OWNERSHIP_SOURCE, {
    platform: RetainedImPlatform.Feishu, instanceId: 'bot', chatId: 'room', chatType: ImPeerKind.Group, senderId: 'alert',
  });
  f.imStore.setFeishuInstanceConfig('bot', { appId: 'old', enabled: true });
  f.runtime.startSession.mockImplementationOnce(async (id, _prompt, options) => {
    options?.beforeImDispatch?.('native', options.requestId!, 'input');
    f.runtime.emit('permissionRequest', id, { requestId: 'old-approval', toolName: 'write', toolInput: {} });
  });
  const active = f.send('first', { messageId: 'first' });
  const [id] = f.runtime.startSession.mock.calls[0];
  expect(f.sendReply).toHaveBeenCalledOnce();
  expect(f.handler.resolveActiveImScheduleDelivery(id)).toBeDefined();
  if (change === 'remove') f.imStore.deleteFeishuInstance('bot');
  f.imStore.setFeishuInstanceConfig('bot', { appId: 'new', enabled: true });
  expect(f.handler.resolveActiveImScheduleDelivery(id)).toBeUndefined();
  await f.send('1', { messageId: 'from-new-bot' });
  expect(f.runtime.respondToPermission).not.toHaveBeenCalled();
  const fresh = f.send('new request', { messageId: 'new-bot-task' });
  expect(f.imStore.getInboundInbox().pending(alice)).toHaveLength(1);
  f.store.addMessage(id, { type: 'assistant', content: 'old result' });
  f.runtime.emit('complete', id);
  await Promise.all([active, fresh]);
  const deliveries = [...f.runtime.startSession.mock.calls.slice(1), ...f.runtime.continueSession.mock.calls];
  expect(deliveries).toEqual([[change === 'remove' ? expect.not.stringMatching(id) : id, '[alert] new request', expect.anything()]]);
  expect(f.sendReply).toHaveBeenCalledTimes(2);
  expect(f.sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: '123' }));
  expect(f.handler.resumePending()).toBe(0);
});
