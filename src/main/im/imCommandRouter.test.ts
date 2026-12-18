import Database from 'better-sqlite3';
import { describe, expect, test, vi } from 'vitest';

import { CoworkSystemMessageKind } from '../../common/coworkSystemMessages';
import { DshPermissionPreset, RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import {
  ImCommandAllowPolicy,
  ImCommandReceiptStatus,
  ImSlashCommand,
} from '../../shared/im/commands';
import { ModelPresetId } from '../../shared/modelPresets/constants';
import type { CoworkSession, CreateCoworkSessionOptions } from '../coworkStore';
import { t } from '../i18n';
import { parseImSlashCommand } from './imCommandParser';
import { buildImCommandReceiptKey, ImCommandReceiptStore } from './imCommandReceiptStore';
import {
  ImCommandRouter,
  type ImCommandRouterDeps,
  type ImQueueControlPort,
  type ImQueueSnapshot,
  ImStopOutcome,
} from './imCommandRouter';
import {
  buildImModelCatalogEntries,
  ImModelSourceKind,
} from './imModelCatalog';
import { IMStore } from './imStore';
import type { IMSettings } from './types';

function createRouterHarness(overrides?: {
  commandPolicy?: IMSettings['commandPolicy'];
  queueSnapshot?: Partial<ImQueueSnapshot>;
  stopOutcome?: ImStopOutcome;
  runtime?: ImCommandRouterDeps['runtime'];
  useSqliteReceiptStore?: boolean;
}) {
  const db = new Database(':memory:');
  db.prepare(`
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `).run();
  db.prepare(`
    CREATE TABLE IF NOT EXISTS cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'main'
    );
  `).run();
  const imStore = new IMStore(db);
  if (overrides?.commandPolicy) {
    imStore.setIMSettings({ commandPolicy: overrides.commandPolicy });
  }

  const sessions = new Map<string, CoworkSession>();
  let nextIdx = 1;
  let nowMs = 1_700_000_000_000;

  const coworkStore = {
    getSession: vi.fn((id: string) => sessions.get(id) ?? null),
    updateSession: vi.fn((id: string, updates: Partial<CoworkSession>) => {
      const existing = sessions.get(id);
      if (existing) Object.assign(existing, updates);
    }),
    addMessage: vi.fn((
      sessionId: string,
      message: { type: CoworkSession['messages'][number]['type']; content: string; metadata?: Record<string, unknown> },
    ) => {
      const msg = {
        id: `msg-${Math.random().toString(36).slice(2)}`,
        timestamp: nowMs,
        ...message,
      };
      sessions.get(sessionId)?.messages.push(msg);
      return msg;
    }),
    createSession: vi.fn((
      title: string,
      cwd: string,
      systemPrompt = '',
      executionMode: 'auto' | 'local' | 'sandbox' = 'auto',
      _activeSkillIds?: string[],
      agentId = 'main',
      modelOverride = '',
      options?: CreateCoworkSessionOptions,
    ): CoworkSession => {
      const id = `sess-${nextIdx++}`;
      const session: CoworkSession = {
        id,
        title,
        claudeSessionId: null,
        status: 'idle',
        pinned: false,
        cwd,
        systemPrompt,
        executionMode,
        activeSkillIds: [],
        agentId,
        modelOverride,
        thinkingLevel: options?.thinkingLevel,
        permissionPreset: options?.permissionPreset,
        messages: [],
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      sessions.set(id, session);
      db.prepare('INSERT INTO cowork_sessions (id, title, agent_id) VALUES (?, ?, ?)').run(id, title, agentId);
      return session;
    }),
  };

  const replies: Array<{ platform: string; instanceId: string; chatId: string; text: string }> = [];
  const sendReply = vi.fn(async (params: { platform: string; instanceId: string; chatId: string; text: string }) => {
    replies.push(params);
    return true;
  });

  const catalog = buildImModelCatalogEntries({
    presets: [
      { presetId: ModelPresetId.Balanced, accessible: true },
      { presetId: ModelPresetId.Ultimate, accessible: true },
    ],
    serverModels: [
      { modelId: 'deepseek-v3.2', modelName: 'DeepSeek V3.2', accessible: true },
    ],
    customProviders: [
      {
        providerKey: 'deepseek',
        enabled: true,
        apiKey: 'sk-key',
        models: [
          { id: 'deepseek-chat', name: 'DeepSeek Chat' },
          { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
        ],
      },
    ],
  });

  const applyModelSelection = vi.fn(async (sessionId: string, entry: { ref: string; presetId?: ModelPresetId; label: string }) => {
    const s = sessions.get(sessionId)!;
    s.modelOverride = entry.ref;
    s.modelPresetId = entry.presetId ?? null;
    return { displayLabel: entry.label };
  });

  const resetModelToDefault = vi.fn(async (sessionId: string) => {
    const s = sessions.get(sessionId)!;
    s.modelOverride = '';
    s.modelPresetId = null;
  });

  const setPermissionPreset = vi.fn(async (preset: DshPermissionPreset, sessionId: string) => {
    const s = sessions.get(sessionId);
    if (s) s.permissionPreset = preset;
  });

  const getPermissionPreset = vi.fn((sessionId?: string) => {
    const s = sessionId ? sessions.get(sessionId) : null;
    return s?.permissionPreset ?? DshPermissionPreset.WorkspaceWrite;
  });

  const notifySessionsChanged = vi.fn();
  const receiptStore = overrides?.useSqliteReceiptStore === false
    ? undefined
    : new ImCommandReceiptStore(db);

  const resetSessionContext = vi.fn(async (sessionId: string) => {
    const s = sessions.get(sessionId);
    const previousDshSessionId = s?.claudeSessionId ?? null;
    const nextDshSessionId = `dsh-reset-${nextIdx++}`;
    if (s) {
      s.claudeSessionId = `dsh:${nextDshSessionId}`;
      s.goal = null;
      s.messages.push({
        id: `reset-${nextIdx}`,
        type: 'system',
        content: '',
        timestamp: nowMs,
        metadata: { kind: CoworkSystemMessageKind.SessionReset, dshSessionId: nextDshSessionId },
      });
    }
    return { previousDshSessionId, nextDshSessionId };
  });

  const runtime: ImCommandRouterDeps['runtime'] = {
    isSessionActive: vi.fn(() => false),
    resetSessionContext,
    compactContext: vi.fn(async () => ({
      compacted: true,
      usage: { sessionId: 'sess-1', status: 'normal' as const, percent: 24, updatedAt: nowMs },
    })),
    getContextUsage: vi.fn(async () => ({
      sessionId: 'sess-1',
      status: 'normal' as const,
      usedTokens: 12_500,
      contextTokens: 128_000,
      percent: 10,
      updatedAt: nowMs,
    })),
    ...overrides?.runtime,
  };

  const queueControl: ImQueueControlPort = {
    getQueueSnapshot: vi.fn(() => ({
      hasActiveRun: false,
      activeSessionId: null,
      pendingCount: 0,
      hasPendingApproval: false,
      ...overrides?.queueSnapshot,
    })),
    stopQueue: vi.fn(async () => overrides?.stopOutcome ?? ImStopOutcome.NothingToStop),
  };

  const router = new ImCommandRouter({
    coworkStore,
    imStore,
    runtime,
    sendReply,
    getDefaultCwd: () => '/tmp/workspace',
    notifySessionsChanged,
    receiptStore,
    getAgentName: (id) => (id === 'main' ? 'Lobster' : id),
    listAvailableModels: async () => catalog,
    resolveEffectiveModel: (session) => {
      if (session?.modelOverride) {
        return {
          ref: session.modelOverride,
          label: session.modelOverride,
          source: ImModelSourceKind.Session,
          ...(session.thinkingLevel ? { thinkingLevel: session.thinkingLevel } : {}),
        };
      }
      return {
        ref: 'lobsterai-server/deepseek-v3.2',
        label: 'DeepSeek V3.2',
        source: ImModelSourceKind.Default,
      };
    },
    applyModelSelection,
    resetModelToDefault,
    getPermissionPreset,
    setPermissionPreset,
    now: () => nowMs,
  });

  return {
    db,
    router,
    imStore,
    coworkStore,
    sessions,
    replies,
    sendReply,
    applyModelSelection,
    resetModelToDefault,
    setPermissionPreset,
    getPermissionPreset,
    notifySessionsChanged,
    receiptStore,
    runtime,
    resetSessionContext,
    queueControl,
    advanceTime: (deltaMs: number) => {
      nowMs += deltaMs;
    },
    cleanup: () => db.close(),
  };
}

describe('ImCommandRouter', () => {
  test('enforces admins policy, perInstance overrides, read-only bypass, and requester /stop', async () => {
    const h = createRouterHarness({
      commandPolicy: {
        allow: ImCommandAllowPolicy.Admins,
        admins: ['feishu|ou_admin', 'telegram:tg-1|42'],
        perInstance: {
          'feishu:bot-open': { allow: ImCommandAllowPolicy.All },
        },
      },
      queueSnapshot: {
        hasActiveRun: true,
        activeSessionId: 'sess-1',
        activeRequesterSenderId: 'ou_requester',
      },
      stopOutcome: ImStopOutcome.StopRequested,
    });
    try {
      const baseEvent = {
        platform: RetainedImPlatform.Feishu,
        instanceId: 'bot-strict',
        chatId: 'oc_group',
        chatType: 'group' as const,
        senderId: 'ou_guest',
        text: '/help',
      };

      // Read-only commands remain allowed for non-admins.
      await h.router.handleImmediate(baseEvent, parseImSlashCommand({ text: '/help' })!, 'q1', h.queueControl);
      expect(h.replies.at(-1)?.text).toContain('/stop');

      await h.router.handleImmediate({ ...baseEvent, text: '/model' }, parseImSlashCommand({ text: '/model' })!, 'q1', h.queueControl);
      expect(h.replies.at(-1)?.text).toContain('DeepSeek V3.2');

      // Mutating command denied for non-admin.
      await h.router.handleImmediate({ ...baseEvent, text: '/model 1' }, parseImSlashCommand({ text: '/model 1' })!, 'q1', h.queueControl);
      expect(h.replies.at(-1)?.text).toBe(t('imCommandPermissionDenied'));
      expect(h.applyModelSelection).not.toHaveBeenCalled();

      // Non-admin cannot stop someone else's active run.
      await h.router.handleImmediate({ ...baseEvent, text: '/stop' }, parseImSlashCommand({ text: '/stop' })!, 'q1', h.queueControl);
      expect(h.replies.at(-1)?.text).toBe(t('imCommandPermissionDenied'));

      // The active run's requester CAN stop their own turn even when not an admin.
      await h.router.handleImmediate(
        { ...baseEvent, senderId: 'ou_requester', text: '/stop' },
        parseImSlashCommand({ text: '/stop' })!,
        'q1',
        h.queueControl,
      );
      expect(h.replies.at(-1)?.text).toBe(t('imCommandStopRequested'));

      // Admin matched via `platform|senderId` is allowed to switch model.
      await h.router.handleImmediate(
        { ...baseEvent, senderId: 'ou_admin', text: '/model 1' },
        parseImSlashCommand({ text: '/model 1' })!,
        'q1',
        h.queueControl,
      );
      expect(h.applyModelSelection).toHaveBeenCalledTimes(1);

      // Instance override `allow: all` permits guest on `feishu:bot-open`.
      await h.router.handleImmediate(
        { ...baseEvent, instanceId: 'bot-open', text: '/permission 只读' },
        parseImSlashCommand({ text: '/permission 只读' })!,
        'q2',
        h.queueControl,
      );
      expect(h.setPermissionPreset).toHaveBeenCalledWith(
        DshPermissionPreset.ReadOnly,
        expect.any(String),
        expect.objectContaining({ sourceId: expect.stringContaining('feishu') }),
      );
    } finally {
      h.cleanup();
    }
  });

  test('/new resets underlying DSH context in place without duplicating sidebar session, preserves settings, and supports /new <prompt>', async () => {
    const h = createRouterHarness();
    try {
      const existingSession = h.coworkStore.createSession(
        '[飞书] ou_alice',
        '/tmp/custom-cwd',
        '',
        'auto',
        undefined,
        'main',
        'deepseek/deepseek-reasoner',
        {
          thinkingLevel: 'high',
          permissionPreset: DshPermissionPreset.ReadOnly,
        },
      );
      existingSession.claudeSessionId = 'dsh:old-dsh-thread';
      existingSession.modelPresetId = ModelPresetId.Ultimate;
      existingSession.contextWindowOverride = 200_000;
      existingSession.contextWindowOwnerKey = 'owner-1';
      h.imStore.createSessionMapping('direct:chat-1', 'feishu:bot-1' as never, existingSession.id, 'main');

      const event = {
        platform: RetainedImPlatform.Feishu,
        instanceId: 'bot-1',
        chatId: 'chat-1',
        senderId: 'ou_alice',
        chatType: 'direct' as const,
        text: '/new 帮我重构这部分',
        messageId: 'feishu-new-1',
      };
      const parsed = parseImSlashCommand({ text: event.text })!;
      const result = await h.router.executeNewSession(event, parsed);

      // Keeps the EXACT same CoworkSession (no duplicate sidebar entry created).
      expect(result.sessionId).toBe(existingSession.id);
      expect(h.sessions.size).toBe(1);
      expect(h.resetSessionContext).toHaveBeenCalledExactlyOnceWith(existingSession.id);
      expect(existingSession.claudeSessionId).not.toBe('dsh:old-dsh-thread');
      expect(existingSession.cwd).toBe('/tmp/custom-cwd');
      expect(existingSession.modelOverride).toBe('deepseek/deepseek-reasoner');
      expect(existingSession.modelPresetId).toBe(ModelPresetId.Ultimate);
      expect(existingSession.thinkingLevel).toBe('high');
      expect(existingSession.contextWindowOverride).toBe(200_000);
      expect(existingSession.contextWindowOwnerKey).toBe('owner-1');
      expect(existingSession.permissionPreset).toBe(DshPermissionPreset.ReadOnly);
      expect(existingSession.messages.at(-1)?.metadata?.kind).toBe(CoworkSystemMessageKind.SessionReset);

      // Mapping remains bound to the single session.
      expect(h.imStore.getSessionMapping('direct:chat-1', 'feishu:bot-1' as never, 'main')?.coworkSessionId).toBe(existingSession.id);

      // Reply informs user about kept model.
      expect(h.replies.at(-1)?.text).toBe(
        t('imCommandNewSessionCreatedWithModel', { model: 'deepseek/deepseek-reasoner' }),
      );
      // Follow-up prompt carries stripped text and cleared messageId.
      expect(result.followupEvent).toMatchObject({
        text: '帮我重构这部分',
        messageId: undefined,
      });

      // Replaying the exact same messageId returns the cached receipt without resetting again!
      const replay = await h.router.executeNewSession(event, parsed);
      expect(replay.sessionId).toBeNull();
      expect(replay.followupEvent).toBeUndefined();
      expect(h.resetSessionContext).toHaveBeenCalledTimes(1);

      // Bare /new on a brand-new chat with no existing session does NOT create an empty shell session.
      const freshResult = await h.router.executeNewSession(
        {
          platform: RetainedImPlatform.Feishu,
          instanceId: 'bot-1',
          chatId: 'brand-new-chat',
          senderId: 'ou_bob',
          chatType: 'direct',
          text: '/new',
        },
        parseImSlashCommand({ text: '/new' })!,
      );
      expect(freshResult.sessionId).toBeNull();
      expect(h.sessions.size).toBe(1);
    } finally {
      h.cleanup();
    }
  });

  test('two-phase receipt blocks duplicate execution after simulated mid-flight crash', async () => {
    const h = createRouterHarness();
    try {
      const event = {
        platform: RetainedImPlatform.Telegram,
        instanceId: 'tg-1',
        chatId: '100',
        senderId: 'u1',
        chatType: 'direct' as const,
        text: '/new',
        messageId: 'tg-crash-1',
      };
      const key = buildImCommandReceiptKey('telegram', 'tg-1', 'tg-crash-1');
      h.receiptStore!.markPending(key, ImSlashCommand.New, null, 1_000);

      const parsed = parseImSlashCommand({ text: '/new' })!;
      const syncReplay = h.router.consumeSyncReplayReceipt(event, parsed);
      expect(syncReplay).toEqual({ replyText: t('imCommandInterrupted') });
      expect(h.receiptStore!.get(key)?.status).toBe(ImCommandReceiptStatus.Done);
      expect(h.coworkStore.createSession).not.toHaveBeenCalled();
    } finally {
      h.cleanup();
    }
  });

  test('/model handles listing, numbered cache, ambiguous disambiguation, and default reset', async () => {
    const h = createRouterHarness();
    try {
      const event = {
        platform: RetainedImPlatform.DingTalk,
        instanceId: 'dt-1',
        chatId: 'cid-1',
        senderId: 'staff-1',
        chatType: 'direct' as const,
        text: '/model',
      };

      // 1. Bare /model lists entries and populates cache.
      await h.router.handleImmediate(event, parseImSlashCommand({ text: '/model' })!, 'q-dt', h.queueControl);
      expect(h.replies.at(-1)?.text).toContain('1. ');
      expect(h.replies.at(-1)?.text).toContain('deepseek/deepseek-chat');

      // 2. Ambiguous query lists candidates and updates cache.
      await h.router.handleImmediate(
        { ...event, text: '/model deepseek' },
        parseImSlashCommand({ text: '/model deepseek' })!,
        'q-dt',
        h.queueControl,
      );
      expect(h.replies.at(-1)?.text).toContain('1. DeepSeek V3.2');
      expect(h.replies.at(-1)?.text).toContain('2. DeepSeek Chat');
      expect(h.applyModelSelection).not.toHaveBeenCalled();

      // 3. Picking index 2 now selects from the ambiguous candidate list!
      await h.router.handleImmediate(
        { ...event, text: '/model 2' },
        parseImSlashCommand({ text: '/model 2' })!,
        'q-dt',
        h.queueControl,
      );
      expect(h.applyModelSelection).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ ref: 'deepseek/deepseek-chat' }),
        expect.any(Object),
      );

      // 4. Reset to default clears the session override.
      await h.router.handleImmediate(
        { ...event, text: '/model default' },
        parseImSlashCommand({ text: '/model default' })!,
        'q-dt',
        h.queueControl,
      );
      expect(h.resetModelToDefault).toHaveBeenCalledTimes(1);
      expect(h.replies.at(-1)?.text).toContain('DeepSeek V3.2');
    } finally {
      h.cleanup();
    }
  });

  test('/status, /compact, and /permission cover idle, busy, and no-session paths', async () => {
    const h = createRouterHarness();
    try {
      const event = {
        platform: RetainedImPlatform.QQ,
        instanceId: 'qq-1',
        chatId: 'u-qq',
        senderId: 'u-qq',
        chatType: 'direct' as const,
        text: '/status',
      };

      // Before any session exists: /status shows "Not created yet", /compact reports no session.
      await h.router.handleImmediate(event, parseImSlashCommand({ text: '/status' })!, 'q-qq', h.queueControl);
      expect(h.replies.at(-1)?.text).toContain(t('imCommandStatusNoSessionValue'));

      await h.router.handleImmediate({ ...event, text: '/compact' }, parseImSlashCommand({ text: '/compact' })!, 'q-qq', h.queueControl);
      expect(h.replies.at(-1)?.text).toBe(t('imCommandNoSession'));

      // /permission with valid arg creates & binds a session and never passes undefined sessionId.
      await h.router.handleImmediate(
        { ...event, text: '/permission full-access' },
        parseImSlashCommand({ text: '/permission full-access' })!,
        'q-qq',
        h.queueControl,
      );
      expect(h.setPermissionPreset).toHaveBeenCalledWith(
        DshPermissionPreset.FullAccess,
        'sess-1',
        expect.any(Object),
      );
      expect(h.replies.at(-1)?.text).toContain('danger-full-access');

      // Now /status includes session, context usage, permission, and age; /compact runs cleanly.
      h.advanceTime(120_000);
      await h.router.handleImmediate(event, parseImSlashCommand({ text: '/status' })!, 'q-qq', h.queueControl);
      const statusText = h.replies.at(-1)!.text;
      expect(statusText).toContain('sess-1');
      expect(statusText).toContain('12.5k / 128k (10%)');
      expect(statusText).toContain('danger-full-access');

      await h.router.handleImmediate({ ...event, text: '/compact' }, parseImSlashCommand({ text: '/compact' })!, 'q-qq', h.queueControl);
      expect(h.replies.at(-1)?.text).toBe(t('imCommandCompactDoneWithUsage', { percent: 24 }));

      // Invalid permission arg returns usage hint.
      await h.router.handleImmediate({ ...event, text: '/permission bogus' }, parseImSlashCommand({ text: '/permission bogus' })!, 'q-qq', h.queueControl);
      expect(h.replies.at(-1)?.text).toBe(t('imCommandPermissionInvalid', { value: 'bogus' }));
    } finally {
      h.cleanup();
    }
  });

  test('shared multi-bot group /new resets the shared session in place without creating duplicate entries', async () => {
    const h = createRouterHarness();
    try {
      const sharedSession = h.coworkStore.createSession('[飞书] group:oc_shared', '/tmp/workspace', '', 'auto', undefined, 'main');
      sharedSession.claudeSessionId = 'dsh:shared-old';
      h.imStore.recordGroupSessionRoute('group:oc_shared', 'feishu:bot-a' as never, sharedSession.id, 'main');
      h.imStore.recordGroupSessionRoute('group:oc_shared', 'feishu:bot-b' as never, sharedSession.id, 'main');

      const eventBotB = {
        platform: RetainedImPlatform.Feishu,
        instanceId: 'bot-b',
        chatId: 'oc_shared',
        senderId: 'ou_alice',
        chatType: 'group' as const,
        text: '/new',
        messageId: 'group-new-1',
      };
      const rotated = await h.router.executeNewSession(eventBotB, parseImSlashCommand({ text: '/new' })!);
      expect(rotated.sessionId).toBe(sharedSession.id);
      expect(h.sessions.size).toBe(1);
      expect(h.resetSessionContext).toHaveBeenCalledExactlyOnceWith(sharedSession.id);
      expect(sharedSession.claudeSessionId).not.toBe('dsh:shared-old');

      // Both bots remain bound to the same shared CoworkSession.
      expect(h.imStore.getSessionMapping('group:oc_shared', 'feishu:bot-a' as never, 'main')?.coworkSessionId).toBe(sharedSession.id);
      expect(h.imStore.getSessionMapping('group:oc_shared', 'feishu:bot-b' as never, 'main')?.coworkSessionId).toBe(sharedSession.id);
      expect(
        h.imStore.findSharedGroupMapping(RetainedImPlatform.Feishu as never, 'group:oc_shared', 'oc_shared', 'main', '[飞书] group:oc_shared', 'feishu:bot-a' as never)?.coworkSessionId,
      ).toBe(sharedSession.id);
    } finally {
      h.cleanup();
    }
  });
});
