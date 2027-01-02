import Database from 'better-sqlite3';
import { EventEmitter } from 'events';
import { describe, expect, test, vi } from 'vitest';

import { AgentId } from '../../../shared/agent/constants';
import {
  CoworkSessionSource,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../../../shared/cowork/constants';
import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkMessage } from '../../coworkStore';
import {
  ensureLocalDshSessionBindingsTable,
  LocalDshExcludedReason,
  LocalDshSessionBindingStore,
} from '../dsh/localDshSessionBindingStore';
import { SessionTitleGenerator } from '../sessionTitleGenerator';
import { deriveExternalTurnTraceId, DshDurableEventType, DshSessionOrigin } from './dshExternalEventTranslator';
import {
  DshExternalSessionSync,
  type DshExternalSyncClient,
  type DshExternalSyncCoworkStorePort,
  type DshExternalSyncRuntimeBridge,
} from './dshExternalSessionSync';

interface InMemorySession {
  id: string;
  title: string;
  claudeSessionId: string | null;
  status: CoworkSessionStatus;
  cwd: string;
  agentId: string;
  permissionPreset?: DshPermissionPreset;
  source: CoworkSessionSource | null;
  parentSessionId?: string | null;
  forkedAt?: number | null;
  updatedAt: number;
  messages: CoworkMessage[];
}

function createHarness(options: {
  agents?: Array<{ id: string; workingDirectory?: string | null; enabled?: boolean }>;
  localActiveSessionIds?: Set<string>;
  internalDshSessionIds?: Set<string>;
  deleteSessionFiles?: (dshSessionId: string) => Promise<Record<string, unknown> | void>;
  cleanDeletedSessionFiles?: () => Promise<void>;
} = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      claude_session_id TEXT,
      source TEXT,
      agent_id TEXT,
      permission_preset TEXT,
      status TEXT,
      scheduled_task_id TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `);
  ensureLocalDshSessionBindingsTable(db);
  const bindingStore = new LocalDshSessionBindingStore(db);

  const sessions = new Map<string, InMemorySession>();
  let nextSessionNum = 1;
  let nextMsgNum = 1;

  const insertDbSession = (id: string, claudeSessionId: string | null = null) => {
    db.prepare(
      'INSERT OR REPLACE INTO cowork_sessions (id, claude_session_id, updated_at) VALUES (?, ?, ?)',
    ).run(id, claudeSessionId, Date.now());
  };

  const seedSession = (session: Partial<InMemorySession> & { id: string; cwd?: string }): InMemorySession => {
    const full: InMemorySession = {
      id: session.id,
      title: session.title ?? 'Existing Session',
      claudeSessionId: session.claudeSessionId ?? null,
      status: session.status ?? CoworkSessionStatusValue.Idle,
      cwd: session.cwd ?? '/work',
      agentId: session.agentId ?? 'main',
      source: session.source ?? CoworkSessionSource.Desktop,
      parentSessionId: session.parentSessionId ?? null,
      forkedAt: session.forkedAt ?? null,
      updatedAt: session.updatedAt ?? Date.now(),
      messages: session.messages ? [...session.messages] : [],
    };
    sessions.set(full.id, full);
    insertDbSession(full.id, full.claudeSessionId);
    return full;
  };

  const coworkStore: DshExternalSyncCoworkStorePort = {
    assertSessionAccess: vi.fn(),
    getLatestUserMessage: id => sessions.get(id)?.messages.findLast(message => message.type === 'user') ?? null,
    getSession: (sessionId) => sessions.get(sessionId) ?? null,
    getSessionIdByClaudeSessionId: (claudeSessionId) => {
      for (const s of sessions.values()) {
        if (s.claudeSessionId === claudeSessionId) return s.id;
      }
      return null;
    },
    createSession: (title, cwd, _sp, _mode, _skills, agentId, _model, opts) => {
      const id = `cw-ext-${nextSessionNum++}`;
      const created = seedSession({
        id,
        title,
        cwd,
        agentId: agentId ?? 'main',
        source: opts?.source ?? CoworkSessionSource.Desktop,
      });
      created.permissionPreset = opts?.permissionPreset;
      return { id: created.id, title: created.title, cwd: created.cwd, agentId: created.agentId };
    },
    addMessage: (sessionId, message, timestamp, opts) => {
      const s = sessions.get(sessionId);
      if (!s) throw new Error(`Session ${sessionId} not found`);
      const id = opts?.id ?? `msg-${nextMsgNum++}`;
      const existing = s.messages.find((m) => m.id === id);
      if (existing) return existing;
      const created: CoworkMessage = {
        id,
        type: message.type,
        content: message.content,
        timestamp: timestamp ?? Date.now(),
        metadata: message.metadata,
      };
      s.messages.push(created);
      if (message.type === 'user') {
        s.updatedAt = created.timestamp;
      }
      return created;
    },
    updateMessageContent: (sessionId, messageId, content, metadata) => {
      const s = sessions.get(sessionId);
      const target = s?.messages.find((m) => m.id === messageId);
      if (target) {
        target.content = content;
        if (metadata) target.metadata = { ...(target.metadata ?? {}), ...metadata };
      }
    },
    updateSession: (sessionId, updates, updateOptions) => {
      const s = sessions.get(sessionId);
      if (!s) return;
      const shouldTouch =
        updateOptions?.touchUpdatedAt !== undefined
          ? updateOptions.touchUpdatedAt
          : updates.status !== undefined && updates.status !== s.status;
      if (shouldTouch) {
        s.updatedAt = Date.now();
      }
      if (updates.title !== undefined) s.title = updates.title;
      if (updates.claudeSessionId !== undefined) {
        s.claudeSessionId = updates.claudeSessionId;
        insertDbSession(sessionId, updates.claudeSessionId);
      }
      if (updates.status !== undefined) {
        s.status = updates.status;
        db.prepare('UPDATE cowork_sessions SET status=? WHERE id=?').run(s.status, sessionId);
      }
    },
    hasStoredMessage: (messageId) => [...sessions.values()].some(s => s.messages.some(message => message.id === messageId)),
    findExternalAssistant: (id, dshId, seq, thinking) => sessions.get(id)?.messages.find(message =>
      message.type === 'assistant' && message.metadata?.externalSource === CoworkSessionSource.DshExternal
      && message.metadata.dshSessionId === dshId && message.metadata.seq === seq
      && (message.metadata.isThinking === true) === thinking),
    readExternalStreamRows: (id, dshId) => (sessions.get(id)?.messages ?? []).flatMap(({ type, id, metadata }) =>
      type === 'assistant' && metadata?.externalSource === CoworkSessionSource.DshExternal
      && metadata.dshSessionId === dshId && metadata.seq === undefined && typeof metadata.dshStreamAfterSeq === 'number'
        ? [{
          id, afterSeq: metadata.dshStreamAfterSeq, thinking: metadata.isThinking === true,
          turnStep: typeof metadata.dshStreamTurnStep === 'string' ? metadata.dshStreamTurnStep : null,
        }] : []),
    deleteMessage: (id, messageId) => {
      const messages = sessions.get(id)?.messages;
      const index = messages?.findIndex(message => message.id === messageId) ?? -1;
      if (!messages || index === -1) return false;
      messages.splice(index, 1);
      return true;
    },
    runSessionTransaction: operation => db.transaction(operation)(),
    getMaxMessageTimestamp: (sessionId) => {
      const msgs = sessions.get(sessionId)?.messages ?? [];
      if (msgs.length === 0) return null;
      return Math.max(...msgs.map((m) => m.timestamp));
    },
    listAgents: () => options.agents ?? [{ id: 'main', workingDirectory: '/work', enabled: true }],
  };

  const emitted = {
    messages: [] as Array<{ sessionId: string; message: CoworkMessage }>,
    messageUpdates: [] as Array<{ sessionId: string; messageId: string; content: string; metadata?: Record<string, unknown> }>,
    statuses: [] as Array<{ sessionId: string; status: CoworkSessionStatus }>,
    completes: [] as Array<{ sessionId: string; claudeSessionId: string }>,
    errors: [] as Array<{ sessionId: string; error: string }>,
    externalRunTerminations: [] as Array<{ sessionId: string; status: string }>,
    sessionsChanged: [] as string[][],
    mappedDshToCowork: new Map<string, string>(),
    registeredTurnUsages: [] as Array<{ traceId: string; coworkSessionId: string; userMessage: string; title?: string }>,
    settledTurnUsageSessionIds: [] as string[],
  };

  const localActive = options.localActiveSessionIds ?? new Set<string>();
  const internalDsh = options.internalDshSessionIds ?? new Set<string>();

  const runtimeBridge: DshExternalSyncRuntimeBridge = {
    isLocallyActiveTurn: (coworkSessionId) => localActive.has(coworkSessionId),
    isInternalDshSession: (dshSessionId) => internalDsh.has(dshSessionId),
    registerDshSessionMapping: (dshSessionId, coworkSessionId) => {
      emitted.mappedDshToCowork.set(dshSessionId, coworkSessionId);
    },
    emitMessage: (sessionId, message) => emitted.messages.push({ sessionId, message }),
    emitMessageUpdate: (sessionId, messageId, content, metadata) =>
      emitted.messageUpdates.push({ sessionId, messageId, content, metadata }),
    emitSessionStatus: (sessionId, status) => emitted.statuses.push({ sessionId, status }),
    emitComplete: (sessionId, claudeSessionId) => emitted.completes.push({ sessionId, claudeSessionId }),
    emitError: (sessionId, error) => emitted.errors.push({ sessionId, error }),
    emitExternalRunTerminated: (sessionId, status) =>
      emitted.externalRunTerminations.push({ sessionId, status }),
    notifySessionsChanged: (sessionIds) => emitted.sessionsChanged.push(sessionIds),
    registerExternalTurnUsageContext: (params) => emitted.registeredTurnUsages.push(params),
    settleExternalTurnUsage: (coworkSessionId) => { emitted.settledTurnUsageSessionIds.push(coworkSessionId); },
    ...(options.deleteSessionFiles ? { deleteSessionFiles: options.deleteSessionFiles } : {}),
  };

  const createSync = () => new DshExternalSessionSync({
    coworkStore,
    bindingStore,
    runtimeBridge,
    ...(options.cleanDeletedSessionFiles ? { cleanDeletedSessionFiles: options.cleanDeletedSessionFiles } : {}),
    getDefaultCwd: () => '/default-work',
    getDefaultTitle: () => 'DSH Session',
  });

  return { db, bindingStore, sessions, seedSession, coworkStore, emitted, localActive, internalDsh, sync: createSync(), createSync };
}

class FakeDshClient extends EventEmitter {
  listSessions = vi.fn(async () => ({ items: [] as Array<Record<string, unknown>> }));
  getSessionEvents = vi.fn(async () => ({ records: [] as Array<Record<string, unknown>>, hasMore: false }));
  followSession = vi.fn(async function* (
    _params: { address: { sessionId: string } }, _signal?: AbortSignal,
  ): AsyncGenerator<Record<string, unknown>> {
    // default empty
  });
  readSessionAttachment = vi.fn(async () => ({
    attachment: { mediaType: 'image/png', name: 'mobile.png' },
    data: Buffer.from('fake-png-bytes').toString('base64'),
  }));
  isConnected = vi.fn(() => true);
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe('DshExternalSessionSync', () => {
  const replayCases = ['history', 'snapshot', 'live'].flatMap(path => [true, false].map(committed => ({ path, committed })));
  test.each(replayCases)('reuses both stream rows after restart via $path (committed=$committed)', async ({ path, committed }) => {
    const h = createHarness();
    const session = h.seedSession({ id: 'cw-1', claudeSessionId: 'dsh:dsh-1' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'dsh-1', syncedSeq: 7 });
    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* () {
      yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'thought' } } };
      yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'partial' } } };
      if (committed) yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', seq: 8 } } };
      // Lost the connection before the durable event could advance synced_seq.
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'dsh-1', true);
    await vi.waitFor(() => {
      expect(session.messages).toHaveLength(2);
      expect(h.sync.hasActivePassiveFollow('dsh-1')).toBe(false);
    });
    const ids = session.messages.map(message => message.id);
    if (!committed) {
      for (const message of session.messages) {
        expect(message.metadata).toMatchObject({ isStreaming: false, dshStreamAfterSeq: 7 });
        expect(message.metadata?.seq).toBeUndefined();
      }
    }
    expect(h.bindingStore.getByDshSessionId('dsh-1')?.syncedSeq).toBe(7);
    h.sync.dispose();

    const restarted = h.createSync();
    const replay = new FakeDshClient();
    const answer = {
      seq: 8, type: DshDurableEventType.AssistantMessage, time: 1002,
      data: { message: { content: [{ type: 'reasoning', text: 'thought' }, { type: 'text', text: 'full answer' }] } },
    };
    const end = { seq: 9, type: DshDurableEventType.TurnEnd, time: 1003, data: { reason: { kind: 'completed' } } };
    replay.getSessionEvents.mockResolvedValue({ records: [{ event: answer }, { event: end }], hasMore: false });
    replay.followSession.mockImplementation(async function* () {
      if (path === 'snapshot') yield { type: 'snapshot', records: [{ event: answer }] };
      else yield { type: 'event', event: answer };
      yield { type: 'event', event: end };
    });
    restarted.attachClient(replay as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    if (path === 'history') await restarted.reconcileByCoworkSessionId(session.id);
    else replay.emit('remote:api-session/status', 'dsh-1', true);
    await vi.waitFor(() => expect(session.status).toBe(CoworkSessionStatusValue.Completed));
    await restarted.reconcileByCoworkSessionId(session.id);
    expect(session.messages.map(message => message.id)).toEqual(ids);
    expect(session.messages.map(message => message.content)).toEqual(['thought', 'full answer']);
    for (const message of session.messages) {
      expect(message.metadata).toMatchObject({ seq: 8, isStreaming: false });
      expect(message.metadata?.dshStreamAfterSeq).toBeUndefined();
    }
    expect(h.emitted.messages).toHaveLength(2);
    expect(h.emitted.externalRunTerminations).toHaveLength(1);
    expect(h.bindingStore.getByDshSessionId('dsh-1')?.syncedSeq).toBe(9);
    restarted.dispose();
  });

  test('ignores a late terminal frame from before the active turn', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 6 });
    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* () {
      yield { type: 'event', event: { seq: 7, type: DshDurableEventType.TurnStart, data: {} } };
      yield { type: 'event', event: { seq: 6, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'aborted' } } } };
      yield { type: 'event', event: {
        seq: 8, type: DshDurableEventType.AssistantMessage, data: { message: { content: [{ type: 'text', text: 'next' }] } },
      } };
      yield { type: 'event', event: { seq: 9, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => expect(h.emitted.externalRunTerminations).toHaveLength(1));
    expect(h.emitted.externalRunTerminations[0].status).toBe(RemoteRunStatus.Succeeded);
    expect(session.messages.map(message => message.content)).toEqual(['next']);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(9);
  });

  test('does not skip a missing history page when a previous page has already loaded', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 1 });
    const client = new FakeDshClient();
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    const row = (seq: number) => ({ event: {
      seq, type: DshDurableEventType.AssistantMessage, data: { message: { content: [{ type: 'text', text: 'same' }] } },
    } });
    const last = { records: [row(4)], cursor: 4, hasMore: true };
    const middle = { records: [row(3), row(4)], cursor: 4, hasMore: true };
    client.getSessionEvents.mockResolvedValueOnce(last).mockResolvedValueOnce(middle).mockRejectedValueOnce(new Error('offline'));
    await h.sync.reconcileByCoworkSessionId(session.id);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(1);
    expect(session.messages).toHaveLength(0);
    client.getSessionEvents.mockResolvedValueOnce(last).mockResolvedValueOnce(middle).mockResolvedValueOnce(middle);
    await h.sync.reconcileByCoworkSessionId(session.id);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(1);
    expect(session.messages).toHaveLength(0);
    client.getSessionEvents.mockResolvedValueOnce(last).mockResolvedValueOnce(middle)
      .mockResolvedValueOnce({ records: [row(2)], hasMore: false });
    await h.sync.reconcileByCoworkSessionId(session.id);
    expect(session.messages.map(message => message.metadata?.seq)).toEqual([2, 3, 4]);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(4);
  });

  test.each([true, false])('fills a truncated follow snapshot before accepting live events (online=%s)', async online => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 1 });
    const client = new FakeDshClient();
    const row = (seq: number) => ({ event: {
      seq, type: DshDurableEventType.AssistantMessage, data: { content: 'answer ' + seq },
    } });
    if (online) client.getSessionEvents.mockResolvedValue({ records: [row(2), row(3)], hasMore: true });
    else client.getSessionEvents.mockRejectedValue(new Error('offline'));
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', records: [row(4)], cursor: 4, hasMore: true };
      yield { type: 'event', ...row(5) };
      yield { type: 'event', event: { seq: 6, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => expect(h.sync.hasActivePassiveFollow('host')).toBe(false));
    expect(session.messages.map(m => m.metadata?.seq)).toEqual(online ? [2, 3, 4, 5] : []);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(online ? 6 : 1);
    expect(h.emitted.externalRunTerminations).toHaveLength(online ? 1 : 0);
    expect(client.getSessionEvents).toHaveBeenCalledWith(
      { kind: 'session', sessionId: 'host' }, { throughSeq: 3, maxMessages: 100 },
    );
  });

  test('imports a gap larger than ten native pages in order without terminating the wrong turn', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 0 });
    const client = new FakeDshClient();
    const log = Array.from({ length: 1021 }, (_, seq) => ({ event: seq === 1000 || seq === 1020
      ? { seq, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } }
      : { seq, type: DshDurableEventType.AssistantMessage, data: { content: 'answer' } } }));
    client.getSessionEvents.mockImplementation(async (...args: unknown[]) => {
      const { throughSeq = 1020, beforeSeq = throughSeq + 1, maxMessages } = args[1] as {
        throughSeq?: number; beforeSeq?: number; maxMessages: number;
      };
      const start = Math.max(0, beforeSeq - maxMessages);
      return { cursor: throughSeq, records: log.slice(start, beforeSeq), hasMore: start > 0 };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    await h.sync.reconcileByCoworkSessionId(session.id);
    expect(session.messages.map(m => m.metadata?.seq)).toEqual(log.slice(1, -1).map(row => row.event.seq).filter(seq => seq !== 1000));
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(1020);
    expect(h.emitted.externalRunTerminations).toHaveLength(1);
  });

  test.each([
    { endSeq: 999, title: true, disconnect: false },
    { endSeq: 1000, title: true, disconnect: false },
    { endSeq: 1001, title: false, disconnect: false },
    { endSeq: 1000, title: true, disconnect: true },
    { endSeq: 1001, title: false, disconnect: true },
  ])('recovers a terminal and exact prompt across page cuts $endSeq (disconnect=$disconnect)', async ({ endSeq, title, disconnect }) => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host', status: CoworkSessionStatusValue.Running });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 0 });
    const client = new FakeDshClient();
    const log = Array.from({ length: endSeq + (title ? 2 : 1) }, (_, seq) => {
      if (seq > endSeq) return { event: { seq, type: DshDurableEventType.SessionTitle, data: { title: 'Finished' } } };
      if (seq === endSeq) return { event: { seq, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } };
      if (seq === 1) return { event: { seq, type: DshDurableEventType.UserMessage,
        data: { content: 'please continue', source: { kind: 'user' } } } };
      return { event: { seq, type: DshDurableEventType.AssistantMessage, data: { content: String(seq) } } };
    });
    let offline = disconnect;
    client.getSessionEvents.mockImplementation(async (...args: unknown[]) => {
      if (offline && (h.bindingStore.getByDshSessionId('host')?.syncedSeq ?? 0) > 0) throw new Error('offline');
      const { throughSeq = log.length - 1, beforeSeq = throughSeq + 1, maxMessages } = args[1] as {
        throughSeq?: number; beforeSeq?: number; maxMessages: number;
      };
      const start = Math.max(0, beforeSeq - maxMessages);
      return { cursor: throughSeq, records: log.slice(start, beforeSeq), hasMore: start > 0 };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await h.sync.reconcileByCoworkSessionId(session.id);
    if (disconnect) {
      expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(endSeq - 1);
      expect(h.emitted.externalRunTerminations).toHaveLength(0);
    }
    h.sync.dispose();
    offline = false;
    const reopened = h.createSync();
    reopened.attachClient(client as unknown as DshExternalSyncClient);
    await reopened.reconcileByCoworkSessionId(session.id);
    expect(session.status).toBe(CoworkSessionStatusValue.Completed);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(log.length - 1);
    expect(session.messages).toHaveLength(endSeq - 1);
    expect(h.emitted.externalRunTerminations).toHaveLength(1);
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([session.id]);
    expect(session.messages[0].metadata?.externalUsagePending).toMatchObject({
      sessionId: session.id, userMessageId: session.messages[0].id, traceId: deriveExternalTurnTraceId('host', 1), endSeq,
    });
    reopened.dispose();
    h.db.close();
  });

  test.each(['aborted', 'interrupted', 'completed'])('settles a live %s exactly once', async kind => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 0 });
    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* () {
      yield { type: 'event', event: { seq: 1, type: DshDurableEventType.UserMessage,
        data: { content: 'test', source: { kind: 'user' } } } };
      yield { type: 'event', event: { seq: 2, type: DshDurableEventType.TurnEnd, data: { reason: { kind } } } };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => expect(h.emitted.externalRunTerminations).toHaveLength(1));
    expect(session.messages[0].metadata?.externalUsagePending?.stopped).toBe(kind !== 'completed');
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([session.id]);
    expect(h.emitted.completes).toHaveLength(kind === 'completed' ? 1 : 0);
    h.sync.dispose();
    h.db.close();
  });

  test.each([false, true])('closes a snapshot only if no later turn started (next=%s)', async next => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 0 });
    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({ records: [
      { event: { seq: 1, type: DshDurableEventType.UserMessage, data: { content: 'test', source: { kind: 'user' } } } },
      { event: { seq: 2, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } },
    ], hasMore: false });
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', hasMore: true, records: [
        { event: { seq: 3, type: next ? DshDurableEventType.TurnStart : DshDurableEventType.SessionTitle, data: { title: 'Title' } } },
      ] };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(3));
    expect(session.status).toBe(next ? CoworkSessionStatusValue.Running : CoworkSessionStatusValue.Completed);
    expect(h.emitted.externalRunTerminations).toHaveLength(next ? 0 : 1);
    h.sync.dispose();
    h.db.close();
  });

  test('recovers the original prompt when only its terminal arrives after restart, then resumes the marked work', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host', status: CoworkSessionStatusValue.Running });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 0 });
    const client = new FakeDshClient();
    const port = client as unknown as DshExternalSyncClient;
    client.getSessionEvents.mockResolvedValueOnce({ records: [
      { event: { seq: 1, type: DshDurableEventType.UserMessage, data: { content: 'prompt', source: { kind: 'user' } } } },
      { event: { seq: 2, type: DshDurableEventType.AssistantMessage, data: { content: 'text' } } },
    ], hasMore: false });
    h.sync.attachClient(port);
    await h.sync.reconcileByCoworkSessionId(session.id);
    h.sync.dispose();
    expect(h.emitted.settledTurnUsageSessionIds).toHaveLength(0);
    const restarted = h.createSync();
    client.getSessionEvents.mockResolvedValue({ records: [
      { event: { seq: 3, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } },
    ], hasMore: false });
    restarted.attachClient(port);
    await restarted.reconcileByCoworkSessionId(session.id);
    const pending = session.messages[0].metadata?.externalUsagePending;
    expect(pending?.traceId).toBe(deriveExternalTurnTraceId('host', 1));
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([session.id]);
    restarted.dispose();
    h.coworkStore.pendingExternalUsage = () => [pending!];
    const recovery = h.createSync();
    recovery.attachClient(port);
    await flushMicrotasks();
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([session.id, session.id]);
    expect(h.emitted.externalRunTerminations).toHaveLength(1);
    recovery.dispose();
    h.db.close();
  });

  test('re-arms a previously settled prompt when a manual retry arrives before the next end', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 0 });
    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValueOnce({ records: [
      { event: { seq: 1, time: 2000, type: DshDurableEventType.UserMessage,
        data: { content: 'prompt', source: { kind: 'user', rpcId: 'prompt' } } } },
      { event: { seq: 2, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } },
    ], hasMore: false });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await h.sync.reconcileByCoworkSessionId(session.id);
    const user = session.messages[0];
    expect(user.metadata?.externalUsageAttempt).toBe(deriveExternalTurnTraceId('host', 1));
    delete user.metadata!.externalUsagePending;
    client.getSessionEvents.mockResolvedValueOnce({ records: [
      { event: { seq: 3, time: 2001, type: DshDurableEventType.UserMessage,
        data: { content: [], source: { kind: 'retry', rpcId: 'retry' } } } },
    ], hasMore: false });
    await h.sync.reconcileByCoworkSessionId(session.id);
    const attemptId = deriveExternalTurnTraceId('host', 3);
    expect(user.metadata?.externalUsagePending).toMatchObject({ attemptId, endSeq: 3 });
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([session.id]);
    client.getSessionEvents.mockResolvedValueOnce({ records: [
      { event: { seq: 4, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'aborted' } } } },
    ], hasMore: false });
    await h.sync.reconcileByCoworkSessionId(session.id);
    expect(user.metadata?.externalUsagePending).toMatchObject({ attemptId, endSeq: 4, stopped: true });
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([session.id, session.id]);
    h.sync.dispose();
    h.db.close();
  });

  test('retries a failed terminal write before publishing the status or acknowledging the event', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host', status: CoworkSessionStatusValue.Running });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 4 });
    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [{ event: { seq: 5, type: DshDurableEventType.TurnEnd,
        data: { reason: { kind: 'error', error: { message: 'Upstream timeout' } } } } }], hasMore: false,
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    vi.spyOn(h.coworkStore, 'addMessage').mockImplementationOnce(() => { throw new Error('write failed'); });
    await h.sync.reconcileByCoworkSessionId(session.id);
    expect(h.emitted.externalRunTerminations).toEqual([]);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(4);
    await h.sync.reconcileByCoworkSessionId(session.id);
    expect(session.messages).toHaveLength(1);
    expect(session.messages[0].metadata?.error).toBe('Upstream timeout');
    expect(h.emitted.externalRunTerminations).toEqual([{ sessionId: session.id, status: RemoteRunStatus.Failed }]);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(5);
  });

  test('only accepts a settled, current desktop binding as a local history snapshot', async () => {
    const h = createHarness();
    const client = new FakeDshClient();
    const local = () => h.sync.hasLocalHistory('local', 'dsh:host');
    h.seedSession({ id: 'local', claudeSessionId: 'dsh:host', status: CoworkSessionStatusValue.Completed });
    h.bindingStore.upsertBinding({ coworkSessionId: 'local', dshSessionId: 'host' });
    expect(local()).toBe(false);
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    expect(local()).toBe(false);
    h.bindingStore.advanceSyncedSeq('host', 5);
    expect(local()).toBe(true);
    expect(h.sync.hasLocalHistory('local', 'dsh:old')).toBe(false);
    h.localActive.add('local');
    expect(local()).toBe(false);
    h.localActive.clear();
    h.internalDsh.add('host');
    expect(local()).toBe(false);
    h.internalDsh.clear();
    const finish = h.sync.beginRollbackBinding('host');
    expect(local()).toBe(false);
    finish();
    await flushMicrotasks();
    expect(local()).toBe(true);
    client.listSessions.mockResolvedValue({ items: [
      { sessionId: 'host', blank: false, running: false, projections: { asOfSeq: 8, values: {} } },
    ] });
    await h.sync.reconcileAllSessions(client as unknown as DshExternalSyncClient);
    expect(local()).toBe(false);
    h.bindingStore.advanceSyncedSeq('host', 8);
    expect(local()).toBe(true);
    h.sync.detachClient();
    expect(local()).toBe(false);
  });

  test('skips only a matching live sequence for the selected desktop binding', async () => {
    const h = createHarness();
    const client = new FakeDshClient();
    h.seedSession({ id: 'local', claudeSessionId: 'dsh:host', status: CoworkSessionStatusValue.Completed });
    h.bindingStore.upsertBinding({ coworkSessionId: 'local', dshSessionId: 'host', syncedSeq: 10 });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    const opening = vi.fn().mockResolvedValue(10);
    await h.sync.reconcileByCoworkSessionId('local', opening);
    expect(opening).toHaveBeenCalledExactlyOnceWith('host');
    expect(client.getSessionEvents).not.toHaveBeenCalled();
    for (const value of [9, 11, undefined]) {
      await h.sync.reconcileByCoworkSessionId('local', async () => value);
    }
    await h.sync.reconcileByCoworkSessionId('local', async () => { throw new Error('offline'); });
    expect(client.getSessionEvents).toHaveBeenCalledTimes(4);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(10);
  });

  test.each(['deleted', 'reassigned', 'detached', 'active'])('drops a late sequence when the task is %s', async change => {
    const h = createHarness();
    const client = new FakeDshClient();
    h.seedSession({ id: 'local', claudeSessionId: 'dsh:host', status: CoworkSessionStatusValue.Completed });
    h.bindingStore.upsertBinding({ coworkSessionId: 'local', dshSessionId: 'host', syncedSeq: 10 });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    const next = Promise.withResolvers<number>();
    const done = h.sync.reconcileByCoworkSessionId('local', () => next.promise);
    if (change === 'detached') h.sync.detachClient();
    if (change === 'active') h.localActive.add('local');
    if (change === 'deleted' || change === 'reassigned') h.bindingStore.deleteByCoworkSessionId('local');
    if (change === 'reassigned') h.bindingStore.upsertBinding({ coworkSessionId: 'local', dshSessionId: 'next' });
    next.resolve(11);
    await done;
    expect(client.getSessionEvents).not.toHaveBeenCalled();
    expect(h.emitted.messages).toHaveLength(0);
  });

  test('checks a synchronized log with a one-message page and fetches a gap at the same cursor', async () => {
    const h = createHarness();
    const client = new FakeDshClient();
    h.seedSession({ id: 'local', claudeSessionId: 'dsh:host', status: CoworkSessionStatusValue.Completed });
    h.bindingStore.upsertBinding({ coworkSessionId: 'local', dshSessionId: 'host', syncedSeq: 10 });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    const record = (seq: number) => ({
      event: {
        seq, type: DshDurableEventType.AssistantMessage, time: 1000 + seq,
        data: { message: { content: [{ type: 'text', text: 'Remote answer ' + seq }] } },
      },
    });
    client.getSessionEvents.mockResolvedValueOnce({ records: [record(10)], hasMore: true });
    await h.sync.reconcileByCoworkSessionId('local');
    expect(client.getSessionEvents).toHaveBeenCalledExactlyOnceWith(
      { kind: 'session', sessionId: 'host' }, { maxMessages: 1 },
    );
    expect(h.emitted.messages).toHaveLength(0);
    const tail = { records: [record(13)], hasMore: true, cursor: 13 };
    client.getSessionEvents.mockResolvedValueOnce(tail).mockRejectedValueOnce(new Error('offline'));
    await h.sync.reconcileByCoworkSessionId('local');
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(10);
    expect(h.emitted.messages).toHaveLength(0);
    client.getSessionEvents.mockResolvedValueOnce(tail).mockResolvedValueOnce({
      records: [record(10), record(11), record(12), record(13)], hasMore: true,
    });
    await h.sync.reconcileByCoworkSessionId('local');
    expect(client.getSessionEvents).toHaveBeenLastCalledWith(
      { kind: 'session', sessionId: 'host' }, { maxMessages: 100, throughSeq: 13 },
    );
    expect(h.emitted.messages.map(item => item.message.content)).toEqual(['Remote answer 11', 'Remote answer 12', 'Remote answer 13']);
    expect(h.emitted.sessionsChanged).toContainEqual(['local']);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(13);
  });
  test.each([false, true])('resolves a rollback fork before importing new journals (running=%s)', async (running) => {
    const h = createHarness();
    h.seedSession({ id: 'desktop', claudeSessionId: 'dsh:source', title: 'Existing conversation' });
    h.seedSession({ id: 'other', claudeSessionId: 'dsh:other', title: 'Independent conversation' });
    const client = new FakeDshClient();
    const event = {
      seq: 1,
      type: DshDurableEventType.UserMessage,
      time: 1000,
      data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'History' }] } },
    };
    client.getSessionEvents.mockResolvedValue({ records: [{ event }], hasMore: false });
    client.followSession.mockImplementation(async function* () { yield { type: 'event', event }; });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    const finishRollback = h.sync.beginRollbackBinding('source');

    for (const sessionId of ['source', 'fork', 'external', 'other']) {
      client.emit('remote:api-session/added', { sessionId, blank: false, running });
    }
    await vi.waitFor(() => expect(h.sessions.get('other')?.messages).toHaveLength(1));
    expect(h.sessions.size).toBe(2);

    h.coworkStore.updateSession('desktop', { claudeSessionId: 'dsh:fork' });
    h.sync.recordLocalBinding('desktop', 'fork');
    h.sync.recordCommittedSeq('fork', event.seq);
    h.internalDsh.add('source');
    finishRollback();

    await vi.waitFor(() => expect(h.bindingStore.getByDshSessionId('external')).not.toBeNull());
    expect(h.sessions.size).toBe(3);
    expect(h.bindingStore.getByDshSessionId('fork')?.coworkSessionId).toBe('desktop');
    expect(h.sessions.get('desktop')?.messages).toHaveLength(0);
    h.sync.dispose();
  });

  test('distinguishes replayed browser tools from live external calls without changing persisted metadata', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'cw-1', claudeSessionId: 'dsh:dsh-1' });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-1', dshSessionId: 'dsh-1', syncedSeq: 5 });
    const client = new FakeDshClient();
    const tool = (seq: number) => ({ seq, type: DshDurableEventType.ToolCall, time: 1000 + seq,
      data: { name: 'mcp__lobster-browser__list_pages', callId: String(seq) } });
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', header: { cwd: '/work' }, records: [{ event: tool(6) }] };
      yield { type: 'event', event: tool(7) };
      yield { type: 'event', event: { seq: 8, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'dsh-1', true);
    await vi.waitFor(() => expect(h.emitted.messages).toHaveLength(2));
    expect(h.emitted.messages.map(row => row.message.metadata?.isDshReplay)).toEqual([true, undefined]);
    expect(session.messages.map(row => row.metadata?.isDshReplay)).toEqual([undefined, undefined]);
    h.sync.dispose();
  });

  test('streams an external turn on an existing desktop session and advances synced_seq idempotently', async () => {
    const h = createHarness();
    h.seedSession({ id: 'cw-1', claudeSessionId: 'dsh:dsh-1', title: 'My Desktop Task' });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-1', dshSessionId: 'dsh-1', syncedSeq: 5 });

    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', header: { cwd: '/work' }, records: [] };
      yield {
        type: 'event',
        event: {
          seq: 6,
          type: DshDurableEventType.UserMessage,
          time: 1000,
          data: { source: { kind: 'user', rpcId: 'pocket-rpc-1' }, message: { content: [{ type: 'text', text: 'From phone!' }] } },
        },
      };
      yield { type: 'event', event: { seq: 7, type: DshDurableEventType.TurnStart, time: 1001, data: {} } };
      yield {
        type: 'assistant-stream',
        frame: { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'Thinking...' } },
      };
      yield {
        type: 'assistant-stream',
        frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'Hello ' } },
      };
      yield {
        type: 'assistant-stream',
        frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'from DSH!' } },
      };
      yield {
        type: 'assistant-stream',
        frame: { type: 'end', outcome: { kind: 'committed', seq: 8 } },
      };
      yield {
        type: 'event',
        event: {
          seq: 8,
          type: DshDurableEventType.AssistantMessage,
          time: 1002,
          data: {
            message: {
              content: [
                { type: 'reasoning', text: 'Thinking...' },
                { type: 'text', text: 'Hello from DSH!' },
              ],
            },
          },
        },
      };
      yield {
        type: 'event',
        event: { seq: 9, type: DshDurableEventType.TurnEnd, time: 1003, data: { reason: { kind: 'completed' } } },
      };
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    client.emit('remote:api-session/status', 'dsh-1', true);
    await vi.waitFor(() => {
      expect(h.sessions.get('cw-1')!.status).toBe(CoworkSessionStatusValue.Completed);
    });

    const session = h.sessions.get('cw-1')!;
    expect(session.messages.map((m) => ({ type: m.type, content: m.content, isThinking: m.metadata?.isThinking }))).toEqual([
      { type: 'user', content: 'From phone!', isThinking: undefined },
      { type: 'assistant', content: 'Thinking...', isThinking: true },
      { type: 'assistant', content: 'Hello from DSH!', isThinking: undefined },
    ]);
    expect(h.bindingStore.getByDshSessionId('dsh-1')?.syncedSeq).toBe(9);
    expect(h.emitted.completes).toEqual([{ sessionId: 'cw-1', claudeSessionId: 'dsh:dsh-1' }]);
    expect(h.emitted.registeredTurnUsages).toContainEqual({
      traceId: deriveExternalTurnTraceId('dsh-1', 6),
      coworkSessionId: 'cw-1',
      userMessage: 'From phone!',
      title: 'My Desktop Task',
    });
    expect(h.emitted.sessionsChanged.length).toBeGreaterThan(0);
    expect(h.sync.hasActivePassiveFollow('dsh-1')).toBe(false);
  });

  test('ingests externally created DSH sessions, skips blank/subagent/internal sessions, and routes agent by cwd', async () => {
    const h = createHarness({
      agents: [
        { id: 'main', workingDirectory: '/work', enabled: true },
        { id: 'research', workingDirectory: '/work/research', enabled: true },
      ],
      internalDshSessionIds: new Set(['dsh-sidechat']),
    });

    const createSession = vi.spyOn(h.coworkStore, 'createSession');
    const updateSession = vi.spyOn(h.coworkStore, 'updateSession');
    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({
      items: [
        { sessionId: 'dsh-blank', blank: true, running: false, cwd: '/work' },
        { sessionId: 'dsh-sub', blank: false, running: false, origin: 'subagent', parentSessionId: 'dsh-ext-1' },
        { sessionId: 'dsh-sidechat', blank: false, running: false, cwd: '/work' },
        {
          sessionId: 'dsh-ext-1',
          blank: false,
          running: false,
          cwd: '/work/research/paper',
          projections: { asOfSeq: 3, values: { title: 'Mobile Research' } },
        },
      ],
    });
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 2000,
            data: {
              source: { kind: 'user', rpcId: 'ext-rpc-1' },
              message: {
                content: [
                  { type: 'text', text: 'Analyze this chart' },
                  { type: 'image', attachmentId: 'att-img-1', mediaType: 'image/png', name: 'chart.png' },
                ],
              },
            },
          },
        },
        {
          event: {
            seq: 2,
            type: DshDurableEventType.AssistantMessage,
            time: 2005,
            data: { message: { content: [{ type: 'text', text: 'Chart shows upward growth.' }] } },
          },
        },
        {
          event: { seq: 3, type: DshDurableEventType.TurnEnd, time: 2010, data: { reason: { kind: 'completed' } } },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await vi.waitFor(() => {
      expect(h.sessions.size).toBe(1);
      expect(h.bindingStore.getByDshSessionId('dsh-ext-1')?.syncedSeq).toBe(3);
    });

    const created = [...h.sessions.values()][0];
    expect(createSession.mock.calls[0][7]?.updatedAt).toBe(2000);
    expect(updateSession).toHaveBeenCalledWith(created.id, { status: CoworkSessionStatusValue.Completed }, { touchUpdatedAt: false });
    expect(created.title).toBe('Mobile Research');
    expect(created.agentId).toBe('research');
    expect(created.cwd).toBe('/work/research/paper');
    expect(created.source).toBe(CoworkSessionSource.DshExternal);
    expect(created.claudeSessionId).toBe('dsh:dsh-ext-1');
    expect(created.messages).toHaveLength(2);
    expect(created.messages[0].content).toBe('Analyze this chart');
    expect(created.messages[0].metadata?.imageAttachmentPreviews).toHaveLength(1);
    expect(client.readSessionAttachment).toHaveBeenCalledTimes(1);
    expect(h.bindingStore.getByDshSessionId('dsh-ext-1')?.syncedSeq).toBe(3);
    expect(h.emitted.registeredTurnUsages).toContainEqual({
      traceId: deriveExternalTurnTraceId('dsh-ext-1', 1),
      coworkSessionId: created.id,
      userMessage: 'Analyze this chart',
      title: 'Mobile Research',
    });
    expect(h.emitted.settledTurnUsageSessionIds).toContain(created.id);

    // Repeating reconcileAllSessions skips getSessionEvents when projection asOfSeq <= syncedSeq.
    client.getSessionEvents.mockClear();
    await h.sync.reconcileAllSessions(client as unknown as DshExternalSyncClient);
    expect(client.getSessionEvents).not.toHaveBeenCalled();
  });

  test('links only external manual retries to the same visible turn across replay', async () => {
    const h = createHarness();
    const client = new FakeDshClient();
    const sessionId = 'retry-case';
    h.sync.recordLocalRequestId(sessionId, 'desktop');
    client.listSessions.mockResolvedValue({ items: [{ sessionId, cwd: '/work', blank: false, running: false }] });
    const records = ['first', 'desktop', 'second', 'third'].map((rpcId, i) => ({
      event: {
        seq: i + 1, time: 2000 + i, type: DshDurableEventType.UserMessage,
        data: { source: { kind: i ? 'retry' : 'user', rpcId }, content: i ? [] : [{ type: 'text', text: 'report' }] },
      },
    }));
    client.getSessionEvents.mockResolvedValue({ records, hasMore: false });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await vi.waitFor(() => expect(h.bindingStore.getByDshSessionId(sessionId)?.syncedSeq).toBe(4));
    await h.sync.reconcileAllSessions(client as unknown as DshExternalSyncClient);
    const [session] = h.sessions.values();
    expect(session.messages).toHaveLength(1);
    const traces = [1, 3, 4].map(seq => deriveExternalTurnTraceId(sessionId, seq));
    expect(session.messages[0].metadata?.llmTrace).toMatchObject({ traceId: traces[0], relatedTraceIds: traces.slice(1) });
    expect(h.emitted.registeredTurnUsages.map(turn => turn.traceId)).toEqual(traces);
    h.sync.dispose();
  });

  test('suppresses local rpcId echo and skips pre-migration historical messages on first catch-up', async () => {
    const h = createHarness();
    h.seedSession({
      id: 'cw-pre',
      claudeSessionId: 'dsh:dsh-pre',
      messages: [
        { id: 'old-u', type: 'user', content: 'Old desktop question', timestamp: 5000 },
        { id: 'old-a', type: 'assistant', content: 'Old desktop answer', timestamp: 5100 },
      ],
    });
    // Backfilled session without $.seq metadata has synced_seq = -1.
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-pre', dshSessionId: 'dsh-pre', syncedSeq: -1 });
    h.sync.recordLocalRequestId('dsh-pre', 'local-rpc-99');

    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        // Historical message older than pre-migration max timestamp (5100 + 1000 grace).
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 5005,
            data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'Old desktop question' }] } },
          },
        },
        // Local LobsterAI prompt with known rpcId should be suppressed even with newer timestamp.
        {
          event: {
            seq: 2,
            type: DshDurableEventType.UserMessage,
            time: 9000,
            data: { source: { kind: 'user', rpcId: 'local-rpc-99' }, message: { content: [{ type: 'text', text: 'Local echo' }] } },
          },
        },
        // Genuine new external turn after pre-migration cutoff.
        {
          event: {
            seq: 3,
            type: DshDurableEventType.UserMessage,
            time: 10000,
            data: { source: { kind: 'user', rpcId: 'pocket-rpc-7' }, message: { content: [{ type: 'text', text: 'New pocket prompt' }] } },
          },
        },
        {
          event: {
            seq: 4,
            type: DshDurableEventType.AssistantMessage,
            time: 10005,
            data: { message: { content: [{ type: 'text', text: 'New pocket answer' }] } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    await h.sync.reconcileByCoworkSessionId('cw-pre');

    const msgs = h.sessions.get('cw-pre')!.messages;
    expect(msgs.map((m) => m.content)).toEqual([
      'Old desktop question',
      'Old desktop answer',
      'New pocket prompt',
      'New pocket answer',
    ]);
    expect(h.bindingStore.getByDshSessionId('dsh-pre')?.syncedSeq).toBe(4);
  });

  test('handleTitleProjection preserves desktop user title on baseline and applies live updates', () => {
    const h = createHarness();
    h.seedSession({
      id: 'cw-desk',
      claudeSessionId: 'dsh:dsh-desk',
      title: 'Custom Desktop Name',
      source: CoworkSessionSource.Desktop,
    });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-desk', dshSessionId: 'dsh-desk', syncedSeq: 2 });

    // Baseline should NOT overwrite custom desktop title.
    h.sync.handleTitleProjection('dsh-desk', 'DSH Auto Title', { isBaseline: true });
    expect(h.sessions.get('cw-desk')!.title).toBe('Custom Desktop Name');

    // Live incremental title projection DOES update title and notifies sidebar.
    h.sync.handleTitleProjection('dsh-desk', 'Updated Live Title', { isBaseline: false });
    expect(h.sessions.get('cw-desk')!.title).toBe('Updated Live Title');
    expect(h.emitted.sessionsChanged).toContainEqual(['cw-desk']);
  });

  test.each([false, true])('preserves full manual rename across delayed echoes (newer external edit=%s)', async externalEdit => {
    const h = createHarness();
    const nativeId = 'native';
    const original = '甲'.repeat(40);
    const renamed = '乙'.repeat(40);
    h.seedSession({ id: 'cw', claudeSessionId: 'dsh:native', title: original });
    const receipt = Promise.withResolvers<{ seq: number }>();
    h.coworkStore.updateSession('cw', { title: renamed });
    const write = h.sync.syncLocalTitle('cw', nativeId, () => receipt.promise);
    const project = (seq: number, title: string) => h.sync.handleTitleProjection(nativeId, title, { seq, isBaseline: false });
    project(6, '甲'.repeat(26));
    project(8, '乙'.repeat(26));
    if (externalEdit) project(9, 'External rename');
    expect(h.sessions.get('cw')?.title).toBe(renamed);
    receipt.resolve({ seq: 8 });
    await write;
    project(6, '甲'.repeat(26));
    project(8, '乙'.repeat(26));
    expect(h.sessions.get('cw')?.title).toBe(externalEdit ? 'External rename' : renamed);
    project(10, 'Next rename');
    expect(h.sessions.get('cw')?.title).toBe('Next rename');
    expect(h.bindingStore.getByDshSessionId(nativeId)?.syncedSeq).toBe(-1);
    h.sync.dispose();
  });

  test.each([8, 9])('reconciles a deferred title at seq %i after a failed local rename', async seq => {
    const h = createHarness();
    h.seedSession({ id: 'cw', claudeSessionId: 'dsh:native', title: 'Original desktop title' });
    await h.sync.syncLocalTitle('cw', 'native', async () => ({ seq: 8 }));
    h.coworkStore.updateSession('cw', { title: 'Local edit' });
    const receipt = Promise.withResolvers<{ seq: number }>();
    const write = h.sync.syncLocalTitle('cw', 'native', () => receipt.promise);
    h.sync.handleTitleProjection('native', 'Native title', { seq, isBaseline: false });
    expect(h.sessions.get('cw')?.title).toBe('Local edit');
    receipt.reject(new Error('rename rejected'));
    await expect(write).rejects.toThrow('rename rejected');
    expect(h.sessions.get('cw')?.title).toBe(seq > 8 ? 'Native title' : 'Local edit');
    h.sync.dispose();
  });

  test('serializes rapid local renames and releases the title queue after an RPC failure', async () => {
    const h = createHarness();
    h.seedSession({ id: 'cw', claudeSessionId: 'dsh:native', title: 'Latest desktop title' });
    const receipt = Promise.withResolvers<{ seq: number }>();
    const first = h.sync.syncLocalTitle('cw', 'native', () => receipt.promise);
    const rename = vi.fn(async () => ({ seq: 5 }));
    const second = h.sync.syncLocalTitle('cw', 'native', rename);
    await flushMicrotasks();
    expect(rename).not.toHaveBeenCalled();
    receipt.reject(new Error('offline'));
    await expect(first).rejects.toThrow('offline');
    await second;
    expect(rename).toHaveBeenCalledOnce();
    await expect(h.sync.syncLocalTitle('cw', 'native', async () => { throw new Error('offline'); })).rejects.toThrow();
    h.sync.handleTitleProjection('native', 'Remote rename', { isBaseline: false, seq: 6 });
    expect(h.sessions.get('cw')?.title).toBe('Remote rename');
    h.sync.dispose();
  });

  test('a native title echo preserves the full desktop title and its pending generated replacement', async () => {
    const h = createHarness();
    const expectedTitle = '测'.repeat(40);
    h.seedSession({ id: 'cw', claudeSessionId: 'dsh:native', title: expectedTitle });
    const response = Promise.withResolvers<Response>();
    const generator = new SessionTitleGenerator({
      getAuth: () => ({ sessionKey: 'owner', accessToken: 'token', headers: {} }),
      getBaseUrl: () => 'https://example.test',
      fetch: () => response.promise,
      getSession: id => h.sessions.get(id) ?? null,
      setTitle: (id, title) => h.coworkStore.updateSession(id, { title }),
    });
    const pending = generator.generate({ sessionId: 'cw', text: expectedTitle, expectedTitle });
    h.sync.handleTitleProjection('native', '测'.repeat(26), { isBaseline: false });
    expect(h.sessions.get('cw')?.title).toBe(expectedTitle);
    expect(h.emitted.sessionsChanged).toHaveLength(0);
    response.resolve(Response.json({ code: 0, data: { title: '生成的标题' } }));
    await expect(pending).resolves.toBe('生成的标题');
    expect(h.sessions.get('cw')?.title).toBe('生成的标题');
    h.sync.dispose();
  });

  test.each([CoworkSessionSource.Im, CoworkSessionSource.Scheduled, CoworkSessionSource.DshExternal])(
    'applies native title changes on %s sessions even when they match a shortened desktop title',
    source => {
      const h = createHarness();
      h.seedSession({ id: 'cw', claudeSessionId: 'dsh:native', title: '测'.repeat(40), source });
      h.sync.handleTitleProjection('native', '测'.repeat(26), { isBaseline: false });
      expect(h.sessions.get('cw')?.title).toBe('测'.repeat(26));
      h.sync.dispose();
    },
  );

  test.each([false, true])('keeps the full desktop title when replaying native titles (running=%s)', async running => {
    const h = createHarness();
    const expectedTitle = '😀'.repeat(25);
    h.seedSession({ id: 'cw', claudeSessionId: 'dsh:native', title: expectedTitle });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw', dshSessionId: 'native', syncedSeq: 0 });
    const client = new FakeDshClient();
    const records = ['old title', '😀'.repeat(20)].map((title, i) => ({
      event: { seq: i + 1, type: DshDurableEventType.SessionTitle, data: { title } },
    }));
    client.getSessionEvents.mockResolvedValue({ records, hasMore: false });
    client.followSession.mockImplementation(async function* () { yield { type: 'snapshot', records }; });
    client.listSessions.mockResolvedValue({ items: [{ sessionId: 'native', cwd: '/work', blank: false, running }] });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await vi.waitFor(() => expect(h.bindingStore.getByDshSessionId('native')?.syncedSeq).toBe(2));
    expect(h.sessions.get('cw')?.title).toBe(expectedTitle);
    h.sync.handleTitleProjection('native', '😀'.repeat(19), { isBaseline: false });
    expect(h.sessions.get('cw')?.title).toBe('😀'.repeat(19));
    h.sync.dispose();
  });

  test('aborts passive follow cleanly on local takeover or session deletion', async () => {
    const h = createHarness();
    h.seedSession({ id: 'cw-takeover', claudeSessionId: 'dsh:dsh-takeover' });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-takeover', dshSessionId: 'dsh-takeover', syncedSeq: 0 });

    let capturedSignal: AbortSignal | undefined;
    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* (_req: unknown, signal?: AbortSignal) {
      capturedSignal = signal;
      yield { type: 'snapshot', header: { cwd: '/work' }, records: [] };
      await new Promise<void>((resolve) => {
        if (signal?.aborted) {
          resolve();
          return;
        }
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    client.emit('remote:api-session/status', 'dsh-takeover', true);
    await flushMicrotasks();

    expect(h.sync.hasActivePassiveFollow('dsh-takeover')).toBe(true);
    expect(h.sync.hasActivePassiveFollowForCoworkSession('cw-takeover')).toBe(true);

    h.sync.stopPassiveFollow('dsh-takeover');
    expect(capturedSignal?.aborted).toBe(true);
    expect(h.sync.hasActivePassiveFollow('dsh-takeover')).toBe(false);

    // Re-enter passive follow and verify handleCoworkSessionDeleted aborts + deletes binding.
    client.emit('remote:api-session/status', 'dsh-takeover', true);
    await flushMicrotasks();
    expect(h.sync.hasActivePassiveFollow('dsh-takeover')).toBe(true);

    h.sync.handleCoworkSessionDeleted('cw-takeover');
    expect(h.sync.hasActivePassiveFollow('dsh-takeover')).toBe(false);
    expect(h.bindingStore.getByCoworkSessionId('cw-takeover')).toBeNull();
  });

  test('reconcileByCoworkSessionId does not emit sessionStatus or touch status for migrated sessions with no new messages', async () => {
    const h = createHarness();
    h.seedSession({
      id: 'cw-migrated',
      claudeSessionId: 'dsh:dsh-migrated',
      status: CoworkSessionStatusValue.Completed,
      messages: [
        { id: 'old-u', type: 'user', content: 'Migrated question', timestamp: 5000 },
        { id: 'old-a', type: 'assistant', content: 'Migrated answer', timestamp: 5100 },
      ],
    });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-migrated', dshSessionId: 'dsh-migrated', syncedSeq: -1 });
    const updateSpy = vi.spyOn(h.coworkStore, 'updateSession');

    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 5000,
            data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'Migrated question' }] } },
          },
        },
        {
          event: {
            seq: 2,
            type: DshDurableEventType.AssistantMessage,
            time: 5100,
            data: { message: { content: [{ type: 'text', text: 'Migrated answer' }] } },
          },
        },
        {
          event: {
            seq: 3,
            type: DshDurableEventType.TurnEnd,
            time: 5105,
            data: { reason: { kind: 'completed' } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    await h.sync.reconcileByCoworkSessionId('cw-migrated');

    expect(h.bindingStore.getByDshSessionId('dsh-migrated')?.syncedSeq).toBe(3);
    expect(h.emitted.statuses).toEqual([]);
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([]);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  test('reconcileByCoworkSessionId does not emit sessionStatus when only a title event arrives without new messages', async () => {
    const h = createHarness();
    h.seedSession({
      id: 'cw-title-only',
      claudeSessionId: 'dsh:dsh-title-only',
      title: 'Old Title',
      status: CoworkSessionStatusValue.Completed,
      messages: [
        { id: 'old-u', type: 'user', content: 'Migrated question', timestamp: 5000 },
      ],
    });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-title-only', dshSessionId: 'dsh-title-only', syncedSeq: -1 });

    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.SessionTitle,
            time: 5005,
            data: { title: 'Projected Title' },
          },
        },
        {
          event: {
            seq: 2,
            type: DshDurableEventType.TurnEnd,
            time: 5010,
            data: { reason: { kind: 'completed' } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    await h.sync.reconcileByCoworkSessionId('cw-title-only');

    expect(h.sessions.get('cw-title-only')!.title).toBe('Projected Title');
    expect(h.emitted.statuses).toEqual([]);
    expect(h.emitted.settledTurnUsageSessionIds).toEqual([]);
  });

  test('reconcileByCoworkSessionId preserves a forked desktop title when replaying inherited parent title events', async () => {
    const h = createHarness();
    h.seedSession({
      id: 'cw-fork',
      claudeSessionId: 'dsh:dsh-fork',
      title: '周报整理 (1)',
      parentSessionId: 'cw-parent',
      forkedAt: 6000,
      status: CoworkSessionStatusValue.Idle,
      messages: [
        { id: 'copied-u', type: 'user', content: '整理周报', timestamp: 5000 },
      ],
    });
    h.sync.recordLocalBinding('cw-fork', 'dsh-fork');

    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.SessionTitle,
            time: 5005,
            data: { title: '周报整理' },
          },
        },
        {
          event: {
            seq: 2,
            type: DshDurableEventType.SessionEndSeed,
            time: 5005,
            data: { inherited: true },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    await h.sync.reconcileByCoworkSessionId('cw-fork');
    expect(h.sessions.get('cw-fork')!.title).toBe('周报整理 (1)');

    // A later external rename AFTER session/end-seed still updates the forked session title.
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 3,
            type: DshDurableEventType.SessionTitle,
            time: 7000,
            data: { title: '周报整理 - 方案B' },
          },
        },
      ],
      hasMore: false,
    });

    await h.sync.reconcileByCoworkSessionId('cw-fork');
    expect(h.sessions.get('cw-fork')!.title).toBe('周报整理 - 方案B');
  });

  test('reconcileByCoworkSessionId still settles a running session on turnEnd without new messages', async () => {
    const h = createHarness();
    h.seedSession({
      id: 'cw-running',
      claudeSessionId: 'dsh:dsh-running',
      status: CoworkSessionStatusValue.Running,
      messages: [
        { id: 'm-1', type: 'user', content: 'Hello', timestamp: 5000 },
      ],
    });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-running', dshSessionId: 'dsh-running', syncedSeq: 1 });

    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 2,
            type: DshDurableEventType.TurnEnd,
            time: 6000,
            data: { reason: { kind: 'completed' } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    await h.sync.reconcileByCoworkSessionId('cw-running');

    expect(h.sessions.get('cw-running')!.status).toBe(CoworkSessionStatusValue.Completed);
    expect(h.emitted.statuses).toEqual([
      { sessionId: 'cw-running', status: CoworkSessionStatusValue.Completed },
    ]);
  });

  test('reconcileByCoworkSessionId emits completed status and settles turn usage when new messages are ingested', async () => {
    const h = createHarness();
    h.seedSession({
      id: 'cw-new-turn',
      claudeSessionId: 'dsh:dsh-new-turn',
      status: CoworkSessionStatusValue.Completed,
      messages: [
        { id: 'old-u', type: 'user', content: 'Earlier prompt', timestamp: 5000 },
      ],
    });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-new-turn', dshSessionId: 'dsh-new-turn', syncedSeq: -1 });

    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 3,
            type: DshDurableEventType.UserMessage,
            time: 10000,
            data: { source: { kind: 'user', rpcId: 'ext-1' }, message: { content: [{ type: 'text', text: 'Follow up' }] } },
          },
        },
        {
          event: {
            seq: 4,
            type: DshDurableEventType.AssistantMessage,
            time: 10005,
            data: { message: { content: [{ type: 'text', text: 'Follow up answer' }] } },
          },
        },
        {
          event: {
            seq: 5,
            type: DshDurableEventType.TurnEnd,
            time: 10010,
            data: { reason: { kind: 'completed' } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    await h.sync.reconcileByCoworkSessionId('cw-new-turn');

    expect(h.emitted.messages).toHaveLength(2);
    expect(h.emitted.statuses).toEqual([
      { sessionId: 'cw-new-turn', status: CoworkSessionStatusValue.Completed },
    ]);
    expect(h.emitted.settledTurnUsageSessionIds).toEqual(['cw-new-turn']);
  });

  test('routes external session in main workspace to main even when another agent shares that cwd', async () => {
    const h = createHarness({
      agents: [
        { id: AgentId.Main, workingDirectory: '', enabled: true },
        { id: 'app', workingDirectory: '/default-work', enabled: true },
      ],
    });
    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({
      items: [
        {
          sessionId: 'dsh-main-tie',
          cwd: '/default-work',
          running: false,
          blank: false,
          updatedAt: 5000,
        },
      ],
    });
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 5000,
            data: { content: '怎么这么慢', source: { kind: 'user', rpcId: 'ext-rpc' } },
          },
        },
        {
          event: {
            seq: 2,
            type: DshDurableEventType.TurnEnd,
            time: 5100,
            data: { reason: { kind: 'completed' } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks(12);

    const created = [...h.sessions.values()].find((s) => s.claudeSessionId === 'dsh:dsh-main-tie');
    expect(created).toBeDefined();
    expect(created?.agentId).toBe(AgentId.Main);
    expect(h.bindingStore.pendingAgentIds(created!.id)).toEqual([AgentId.Main, 'app']);
    expect(h.emitted.externalRunTerminations).toContainEqual({
      sessionId: created!.id,
      status: RemoteRunStatus.Succeeded,
    });
  });

  test('a live plugin room keeps its identity across a late session/added', async () => {
    const h = createHarness({ agents: [
      { id: AgentId.Main, workingDirectory: '/work' }, { id: 'research', workingDirectory: '/work' },
    ] });
    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', header: { id: 'room', cwd: '/work', origin: DshSessionOrigin.Side, isSeeded: false }, records: [] };
      client.emit('remote:api-session/added', { sessionId: 'room', cwd: '/work', origin: DshSessionOrigin.Side, running: true });
      yield { type: 'event', event: { seq: 1, type: DshDurableEventType.AssistantMessage, time: 1001,
        data: { message: { content: [{ type: 'text', text: 'Quiz ready' }] } } } };
      yield { type: 'event', event: { seq: 2, type: DshDurableEventType.TurnEnd, data: {} } };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'room', true);
    await vi.waitFor(() => expect(h.emitted.completes).toHaveLength(1));
    const [room] = h.sessions.values();
    expect(room).toMatchObject({ agentId: AgentId.Main, source: CoworkSessionSource.DshExternal,
      permissionPreset: DshPermissionPreset.ReadOnly });
    expect(h.bindingStore.pendingAgentIds(room.id)).toBeNull();
    h.sync.dispose();
  });

  test('cold plugin rooms ignore a specialist directory, while side chats and forks stay separate', async () => {
    const h = createHarness({ agents: [
      { id: AgentId.Main, workingDirectory: '/work' }, { id: 'research', workingDirectory: '/work/sub' },
    ] });
    const client = new FakeDshClient();
    const room = { sessionId: 'room', cwd: '/work/sub', origin: DshSessionOrigin.Side, running: false };
    client.listSessions.mockResolvedValue({ items: [
      room, { ...room, sessionId: 'child', parentSessionId: 'parent' }, { ...room, sessionId: 'fork' },
    ] });
    const event = { seq: 0, time: 10, type: DshDurableEventType.UserMessage, data: { content: 'Test', source: { kind: 'user' } } };
    client.getSessionEvents.mockResolvedValueOnce({ records: [{ event }], hasMore: false })
      .mockResolvedValueOnce({ records: [{ event }, { event: { seq: 1, type: DshDurableEventType.SessionEndSeed, data: { inherited: true } } }], hasMore: false });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await vi.waitFor(() => expect(h.sessions.size).toBe(2));
    const [created, fork] = h.sessions.values();
    expect(created).toMatchObject({ agentId: AgentId.Main, permissionPreset: DshPermissionPreset.ReadOnly });
    expect(fork).toMatchObject({ claudeSessionId: 'dsh:fork', agentId: 'research' });
    expect(h.bindingStore.getByDshSessionId('child')).toBeNull();
    h.sync.dispose();
  });

  test('repairs only an accessible, unconfirmed plugin room even with a current watermark', async () => {
    const h = createHarness({ agents: [
      { id: AgentId.Main, workingDirectory: '/work' }, { id: 'research', workingDirectory: '/work' },
    ] });
    const client = new FakeDshClient();
    const origin = CoworkSessionSource.DshExternal;
    const pending = [AgentId.Main, 'research'];
    const items = ['room', 'other-account', 'confirmed', 'seeded', 'regular'].map(id => {
      const agentId = id === 'confirmed' ? 'research' : AgentId.Main;
      h.seedSession({ id, claudeSessionId: 'dsh:' + id, agentId, source: origin });
      h.db.prepare('UPDATE cowork_sessions SET agent_id=?, source=?, status=? WHERE id=?')
        .run(agentId, origin, CoworkSessionStatusValue.Completed, id);
      h.bindingStore.upsertBinding({ coworkSessionId: id, dshSessionId: id, origin, syncedSeq: 15,
        pendingAgentIds: id === 'confirmed' ? undefined : pending });
      return { sessionId: id, origin: id === 'regular' ? undefined : DshSessionOrigin.Side,
        running: false, cwd: '/work', projections: { asOfSeq: 15 } };
    });
    h.coworkStore.assertSessionAccess = id => { if (id === 'other-account') throw new Error('Access denied'); };
    client.listSessions.mockResolvedValue({ items });
    client.followSession.mockImplementation(async function* ({ address: { sessionId: id } }) {
      yield { type: 'snapshot', header: { id, origin: DshSessionOrigin.Side, isSeeded: id === 'seeded' } };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await vi.waitFor(() => expect(client.followSession).toHaveBeenCalledTimes(2));
    expect(client.followSession.mock.calls.map(([params]) => params.address.sessionId)).toEqual(['room', 'seeded']);
    expect(h.emitted.sessionsChanged).toEqual([['room']]);
    expect(h.bindingStore.pendingAgentIds('room')).toBeNull();
    expect(h.db.prepare("SELECT agent_id, permission_preset FROM cowork_sessions WHERE id='room'").get())
      .toEqual({ agent_id: AgentId.Main, permission_preset: DshPermissionPreset.ReadOnly });
    for (const id of ['regular', 'other-account', 'seeded']) expect(h.bindingStore.pendingAgentIds(id)).toEqual(pending);
    expect(h.db.prepare("SELECT agent_id FROM cowork_sessions WHERE id='confirmed'").get()).toEqual({ agent_id: 'research' });
    expect(client.getSessionEvents).not.toHaveBeenCalled();
    h.sync.dispose();
  });

  test('a pending room running at startup is confirmed after its turn on the same stream', async () => {
    const h = createHarness({ agents: [
      { id: AgentId.Main, workingDirectory: '/work' }, { id: 'research', workingDirectory: '/work' },
    ] });
    const client = new FakeDshClient();
    const origin = CoworkSessionSource.DshExternal;
    const pending = [AgentId.Main, 'research'];
    h.seedSession({ id: 'room', claudeSessionId: 'dsh:room', agentId: AgentId.Main, source: origin });
    h.db.prepare('UPDATE cowork_sessions SET agent_id=?, source=? WHERE id=?').run(AgentId.Main, origin, 'room');
    h.bindingStore.upsertBinding({ coworkSessionId: 'room', dshSessionId: 'room', origin, syncedSeq: 1, pendingAgentIds: pending });
    client.listSessions.mockResolvedValue({ items: [{ sessionId: 'room', origin: DshSessionOrigin.Side, running: true }] });
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', header: { id: 'room', cwd: '/work', origin: DshSessionOrigin.Side, isSeeded: false }, records: [] };
      expect(h.bindingStore.pendingAgentIds('room')).toEqual(pending);
      yield { type: 'event', event: { seq: 2, type: DshDurableEventType.TurnEnd, data: {} } };
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await vi.waitFor(() => expect(h.emitted.completes).toHaveLength(1));
    expect(h.bindingStore.pendingAgentIds('room')).toBeNull();
    expect(client.followSession).toHaveBeenCalledTimes(1);
    h.sync.dispose();
  });

  test('emits external run termination when passive follow observes an aborted turn', async () => {
    const h = createHarness();
    h.seedSession({ id: 'cw-abort', claudeSessionId: 'dsh:dsh-abort' });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-abort', dshSessionId: 'dsh-abort', syncedSeq: 1 });

    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', header: { cwd: '/work' }, records: [] };
      yield { type: 'event', event: { seq: 2, type: DshDurableEventType.TurnStart, time: 1000, data: {} } };
      yield {
        type: 'event',
        event: {
          seq: 3,
          type: DshDurableEventType.TurnEnd,
          time: 1200,
          data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
        },
      };
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    client.emit('remote:api-session/status', 'dsh-abort', true);
    await flushMicrotasks(12);

    expect(h.sessions.get('cw-abort')?.status).toBe(CoworkSessionStatusValue.Idle);
    expect(h.emitted.completes).toEqual([]);
    expect(h.emitted.externalRunTerminations).toContainEqual({
      sessionId: 'cw-abort',
      status: RemoteRunStatus.Cancelled,
    });
  });
  test('does not apply an earlier terminal event when a newer turn has already started', async () => {
    const h = createHarness();
    h.seedSession({ id: 'cw-next', claudeSessionId: 'dsh:next', status: CoworkSessionStatusValue.Running });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-next', dshSessionId: 'next', syncedSeq: 1 });
    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        { event: { seq: 2, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } },
        { event: { seq: 3, type: DshDurableEventType.TurnStart, data: {} } },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await h.sync.reconcileByCoworkSessionId('cw-next');

    expect(h.sessions.get('cw-next')?.status).toBe(CoworkSessionStatusValue.Running);
    expect(h.emitted.externalRunTerminations).toEqual([]);
  });

  test('retries a missed terminal when idle arrived while the follow was repairing a gap', async () => {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 1 });
    const client = new FakeDshClient();
    const answer = { event: { seq: 2, type: DshDurableEventType.AssistantMessage, data: { content: 'restored' } } };
    const end = { event: { seq: 3, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'completed' } } } };
    client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', records: [end], cursor: 3, hasMore: true };
    });
    client.getSessionEvents.mockImplementationOnce(async () => {
      client.emit('remote:api-session/status', 'host', false);
      throw new Error('disconnected');
    }).mockResolvedValue({ records: [answer, end], hasMore: false });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => expect(session.status).toBe(CoworkSessionStatusValue.Completed));
    expect(session.messages.map(m => m.content)).toEqual(['restored']);
    expect(h.bindingStore.getByDshSessionId('host')?.syncedSeq).toBe(3);
    expect(h.emitted.externalRunTerminations).toHaveLength(1);
  });

  test('settles a missed cancellation when an idle status arrives after the follow stream closes', async () => {
    const h = createHarness();
    h.seedSession({ id: 'cw-gap', claudeSessionId: 'dsh:gap' });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-gap', dshSessionId: 'gap', syncedSeq: 1 });
    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({ items: [{ sessionId: 'gap', running: true }] });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    expect(h.sync.hasActivePassiveFollow('gap')).toBe(false);

    client.getSessionEvents.mockResolvedValue({
      records: [{ event: { seq: 2, type: DshDurableEventType.TurnEnd, data: { reason: { kind: 'aborted' } } } }],
      hasMore: false,
    });
    client.emit('remote:api-session/status', 'gap', false);
    await flushMicrotasks(12);

    expect(h.sessions.get('cw-gap')?.status).toBe(CoworkSessionStatusValue.Idle);
    expect(h.emitted.externalRunTerminations).toEqual([{ sessionId: 'cw-gap', status: RemoteRunStatus.Cancelled }]);
  });

  test('never re-imports excluded DSH sessions across restart and drains pending file cleanups on reconcile', async () => {
    const deleteSessionFiles = vi
      .fn<(id: string) => Promise<Record<string, unknown>>>()
      .mockResolvedValueOnce({ skipped: true })
      .mockResolvedValueOnce({ ok: true });
    const h = createHarness({ deleteSessionFiles });
    h.bindingStore.recordExcludedSession('dsh-rotated-sched', LocalDshExcludedReason.ScheduledRotation, {
      coworkSessionId: 'cw-sched',
    });

    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({
      items: [{ sessionId: 'dsh-rotated-sched', cwd: '/work', running: false, blank: false, updatedAt: 5000 }],
    });
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 5000,
            data: { content: 'Daily digest', source: { kind: 'user', rpcId: 'run-1' } },
          },
        },
      ],
      hasMore: false,
    });

    // First sweep: deleteSessionFiles reports skipped=true, so pending cleanup remains queued,
    // and the session is still excluded from import.
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks(12);
    expect(deleteSessionFiles).toHaveBeenCalledTimes(1);
    expect(deleteSessionFiles).toHaveBeenCalledWith('dsh-rotated-sched');
    expect(h.bindingStore.listPendingFileCleanupSessionIds()).toEqual(['dsh-rotated-sched']);
    expect(h.sessions.size).toBe(0);

    // Second sweep after reconnect: deleteSessionFiles succeeds and marks cleanup completed.
    client.emit('connected');
    await flushMicrotasks(12);
    expect(deleteSessionFiles).toHaveBeenCalledTimes(2);
    expect(h.bindingStore.listPendingFileCleanupSessionIds()).toEqual([]);
    expect(h.bindingStore.isExcludedSession('dsh-rotated-sched')).toBe(true);
    expect(h.sessions.size).toBe(0);

    // Live events for the excluded session are also ignored.
    client.emit('remote:api-session/added', { sessionId: 'dsh-rotated-sched', blank: false, running: false });
    client.emit('remote:api-session/activity', 'dsh-rotated-sched', 9000);
    await flushMicrotasks(12);
    expect(h.sessions.size).toBe(0);
  });

  test('excludes stale bindings whose Cowork session was deleted instead of resurrecting them as dsh-external', async () => {
    const h = createHarness();
    h.seedSession({ id: 'cw-deleted', claudeSessionId: 'dsh:dsh-deleted' });
    h.bindingStore.upsertBinding({ coworkSessionId: 'cw-deleted', dshSessionId: 'dsh-deleted', syncedSeq: 2 });
    // Simulate Cowork row removed without removing the binding first.
    h.sessions.delete('cw-deleted');

    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({
      items: [{ sessionId: 'dsh-deleted', cwd: '/work', running: false, blank: false, updatedAt: 5000 }],
    });
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 5000,
            data: { content: 'Old desktop task', source: { kind: 'user', rpcId: 'desktop-1' } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks(12);

    expect(h.sessions.size).toBe(0);
    expect(h.bindingStore.getByDshSessionId('dsh-deleted')).toBeNull();
    expect(h.bindingStore.isExcludedSession('dsh-deleted')).toBe(true);
  });

  test('historical reconcile preserves the message timestamp when a past external turn ended in error', async () => {
    const h = createHarness();
    const historicalTs = 1_700_000_000_000;
    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({
      items: [{ sessionId: 'dsh-old-err', cwd: '/work', running: false, blank: false, updatedAt: historicalTs }],
    });
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: historicalTs,
            data: { content: 'Past failed prompt', source: { kind: 'user', rpcId: 'ext-err-1' } },
          },
        },
        {
          event: {
            seq: 2,
            type: DshDurableEventType.TurnEnd,
            time: historicalTs + 1000,
            data: { reason: { kind: 'error', error: { message: 'Upstream timeout' } } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks(12);

    const created = [...h.sessions.values()].find((s) => s.claudeSessionId === 'dsh:dsh-old-err');
    expect(created).toBeDefined();
    expect(created?.status).toBe(CoworkSessionStatusValue.Error);
    expect(created?.updatedAt).toBe(historicalTs);
    expect(created?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'system',
        content: '',
        metadata: expect.objectContaining({
          error: 'Upstream timeout',
          seq: 2,
        }),
      }),
    ]));
  });

  test('beginPendingBinding blocks importing a newly forked internal session until binding finishes', async () => {
    const h = createHarness();
    const client = new FakeDshClient();
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 1000,
            data: { content: 'Parent inherited message', source: { kind: 'user' } },
          },
        },
      ],
      hasMore: false,
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();

    const finishBinding = h.sync.beginPendingBinding('dsh-parent');
    client.emit('remote:api-session/added', { sessionId: 'dsh-sidechat-fork', blank: false, running: false });
    await flushMicrotasks(12);
    expect(h.sessions.size).toBe(0);

    h.internalDsh.add('dsh-sidechat-fork');
    finishBinding();
    await flushMicrotasks(12);

    expect(h.sessions.size).toBe(0);
    expect(h.bindingStore.getByDshSessionId('dsh-sidechat-fork')).toBeNull();
  });

  test('runs deleted-session and excluded-session cleanups sequentially without starving live session owners', async () => {
    const events: string[] = [];
    let releaseDeletionCleanup!: () => void;
    const deletionCleanupGate = new Promise<void>((resolve) => {
      releaseDeletionCleanup = resolve;
    });
    const cleanDeletedSessionFiles = vi.fn(async () => {
      events.push('deleted:start');
      await deletionCleanupGate;
      events.push('deleted:end');
    });
    const deleteSessionFiles = vi.fn(async (sid: string) => {
      events.push(`excluded:${sid}`);
      return { ok: true };
    });

    const h = createHarness({ cleanDeletedSessionFiles, deleteSessionFiles });
    h.bindingStore.recordExcludedSession('dsh-side-1', LocalDshExcludedReason.SideChat);
    // Even if a stale exclusion row exists for a DSH ID currently owned by a live session,
    // external sync must still resolve the live owner and must not delete its files.
    h.seedSession({ id: 'cw-live-owner', claudeSessionId: 'dsh:dsh-shared-live', status: CoworkSessionStatusValue.Completed });
    h.bindingStore.recordExcludedSession('dsh-shared-live', LocalDshExcludedReason.SessionDeleted);

    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({
      items: [
        { sessionId: 'dsh-shared-live', cwd: '/work', running: false, blank: false, updatedAt: 5000 },
      ],
    });
    client.getSessionEvents.mockResolvedValue({
      records: [
        {
          event: {
            seq: 1,
            type: DshDurableEventType.UserMessage,
            time: 5000,
            data: { content: 'Live follow-up', source: { kind: 'user', rpcId: 'ext-live-1' } },
          },
        },
      ],
      hasMore: false,
    });

    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    // Excluded cleanup must wait for deleted-session cleanup rather than racing concurrently.
    expect(events).toEqual(['deleted:start']);
    expect(deleteSessionFiles).not.toHaveBeenCalled();

    releaseDeletionCleanup();
    await flushMicrotasks(12);

    expect(events).toEqual(['deleted:start', 'deleted:end', 'excluded:dsh-side-1']);
    expect(deleteSessionFiles).toHaveBeenCalledTimes(1);
    expect(deleteSessionFiles).not.toHaveBeenCalledWith('dsh-shared-live');
    expect(h.sessions.get('cw-live-owner')?.messages.map((m) => m.content)).toEqual(['Live follow-up']);
  });

  test('uses sessionExists fast path and yields cooperatively across large session reconciles', async () => {
    const h = createHarness();
    const getSessionSpy = vi.spyOn(h.coworkStore, 'getSession');
    const sessionExistsSpy = vi.fn((id: string) => h.sessions.has(id));
    h.coworkStore.sessionExists = sessionExistsSpy;

    const items: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 45; i++) {
      const coworkId = `cw-bulk-${i}`;
      const dshId = `dsh-bulk-${i}`;
      h.seedSession({ id: coworkId, claudeSessionId: `dsh:${dshId}` });
      h.bindingStore.upsertBinding({ coworkSessionId: coworkId, dshSessionId: dshId, syncedSeq: 10 });
      items.push({
        sessionId: dshId,
        cwd: '/work',
        blank: false,
        running: false,
        projections: { asOfSeq: 10 },
      });
    }

    const client = new FakeDshClient();
    client.listSessions.mockResolvedValue({ items });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await vi.waitFor(() => {
      expect(sessionExistsSpy).toHaveBeenCalledTimes(45);
    });

    expect(getSessionSpy).not.toHaveBeenCalled();
    expect(client.getSessionEvents).not.toHaveBeenCalled();
    h.sync.dispose();
  });
});

describe('pending external assistant streams', () => {
  const attempt = { attemptId: 'host:2', turn: 2, step: 1, startedAfterSeq: 7 };
  const chunk = (type: string, text: string) => ({
    type: 'assistant-stream', frame: { type: 'chunk', attemptId: attempt.attemptId, chunk: { type, text } },
  });
  const answer = (seq: number, turn = 2) => ({
    seq, type: DshDurableEventType.AssistantMessage, data: { turn, step: 1, content: 'same' },
  });
  const end = (seq: number, kind: string) => ({ seq, type: DshDurableEventType.TurnEnd, data: { reason: { kind } } });

  async function openStream(holdOpen?: Promise<void>) {
    const h = createHarness();
    const session = h.seedSession({ id: 'local', claudeSessionId: 'dsh:host' });
    h.bindingStore.upsertBinding({ coworkSessionId: session.id, dshSessionId: 'host', syncedSeq: 7 });
    const client = new FakeDshClient();
    client.followSession.mockImplementation(async function* () {
      yield { type: 'assistant-stream', frame: { type: 'start', ...attempt } };
      yield chunk('reasoning-delta', 'idea');
      yield chunk('text-delta', 'same');
      if (holdOpen) await holdOpen;
    });
    h.sync.attachClient(client as unknown as DshExternalSyncClient);
    await flushMicrotasks();
    client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => {
      expect(session.messages).toHaveLength(2);
      expect(h.sync.hasActivePassiveFollow('host')).toBe(Boolean(holdOpen));
    });
    return { ...h, session, client, ids: session.messages.map(message => message.id) };
  }

  test('closes an old follower immediately and ignores its late return after replacement', async () => {
    let release!: () => void;
    const h = await openStream(new Promise<void>(resolve => { release = resolve; }));
    h.sync.stopPassiveFollow('host');
    expect(h.session.messages[1].metadata?.isStreaming).toBe(false);
    h.client.followSession.mockImplementation(async function* () {
      yield { type: 'event', event: { ...answer(8), data: { ...answer(8).data, content: 'committed' } } };
    });
    h.client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => expect(h.session.messages.map(m => m.content)).toEqual(['committed']));
    release();
    await flushMicrotasks();
    expect(h.session.messages.map(m => m.id)).toEqual([h.ids[1]]);
    expect(h.session.messages[0].content).toBe('committed');
    h.sync.dispose();
  });

  test('reuses the active snapshot and appends live deltas once, ignoring an obsolete attempt end', async () => {
    const h = await openStream();
    h.client.followSession.mockImplementation(async function* () {
      yield { type: 'snapshot', records: [], assistantStream: { activeAttempt: {
        ...attempt, stream: [{ type: 'reasoning-chunks', texts: ['idea', '!'] }, { type: 'text-chunks', texts: ['same', ' '] }],
      } } };
      yield { type: 'assistant-stream', frame: { type: 'end', attemptId: 'host:1', outcome: { kind: 'abandoned' } } };
      yield chunk('text-delta', 'again');
    });
    h.client.emit('remote:api-session/status', 'host', true);
    await vi.waitFor(() => expect(h.session.messages.map(m => m.content)).toEqual(['idea!', 'same again']));
    expect(h.session.messages.map(m => m.id)).toEqual(h.ids);
    expect(h.emitted.messages).toHaveLength(2);
    h.sync.dispose();
  });

  test.each(['aborted', 'error'])('retires uncommitted rows on %s without adopting a later identical answer', async kind => {
    const h = await openStream();
    const events = [end(8, kind), { type: DshDurableEventType.TurnStart, seq: 9 }, answer(10, 3), end(11, 'completed')];
    h.client.getSessionEvents.mockResolvedValue({ records: events.map(event => ({ event })), hasMore: false });
    await h.sync.reconcileByCoworkSessionId(h.session.id);
    expect(h.session.messages.map(m => m.content)).toEqual(['same']);
    expect(h.ids).not.toContain(h.session.messages[0].id);
    h.sync.dispose();
  });

  test('retains only the visible prefix actually committed before an interruption', async () => {
    const h = await openStream();
    const event = answer(8);
    h.client.getSessionEvents.mockResolvedValue({ records: [
      { event: { ...event, data: { ...event.data, interrupted: true } } },
      { event: end(9, 'interrupted') },
    ], hasMore: false });
    await h.sync.reconcileByCoworkSessionId(h.session.id);
    expect(h.session.messages.map(m => m.id)).toEqual([h.ids[1]]);
    expect(h.session.messages[0].metadata).toMatchObject({ seq: 8, isStreaming: false });
    h.sync.dispose();
  });

  test.each([
    { seq: 8, type: DshDurableEventType.AssistantAttempt },
    { ...answer(8), data: { ...answer(8).data, step: 2 } },
    answer(8, 3),
  ])('does not reuse a failed attempt or mismatched turn or step ($type)', async event => {
    const h = await openStream();
    h.client.getSessionEvents.mockResolvedValue({ records: [{ event }, { event: end(9, 'completed') }], hasMore: false });
    await h.sync.reconcileByCoworkSessionId(h.session.id);
    expect(h.session.messages).toHaveLength(event.type === DshDurableEventType.AssistantAttempt ? 0 : 1);
    for (const message of h.session.messages) expect(h.ids).not.toContain(message.id);
    h.sync.dispose();
  });
});
