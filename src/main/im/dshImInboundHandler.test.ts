import { pathToFileURL } from 'node:url';

import { EventEmitter } from 'events';
import { describe, expect, test, vi } from 'vitest';

import { CoworkErrorI18nKey } from '../../common/coworkErrorClassify';
import { CoworkSystemMessageKind } from '../../common/coworkSystemMessages';
import { DeliveryMode } from '../../scheduledTask/constants';
import { DesktopStopTiming } from '../../shared/cowork/desktopStop';
import { DSH_APPROVAL_REQUEST_ID_PREFIX, DshPermissionPreset, RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { ImReplyFeedbackPhase } from '../../shared/im/replyFeedback';
import { ImPeerKind, PlatformRegistry } from '../../shared/platform';
import { ProviderName } from '../../shared/providers/constants';
import type { CoworkMessage, CoworkSession, CreateCoworkSessionOptions } from '../coworkStore';
import { getLanguage, setLanguage, t } from '../i18n';
import { type CoworkLocalMediaAttachment, type CoworkRuntime, CoworkRuntimeDiagnosticEvent, type PermissionResult } from '../libs/agentEngine/types';
import { DshRemoteTurnStatus } from '../libs/dsh/dshRemoteTurnEvidence';
import {
  DshImAttachmentKind,
  type DshImInboundEvent,
  DshImInboundHandler,
  type DshImInboundHandlerDeps,
  formatImTurnErrorReply,
  parseDshImInboundEvent,
} from './dshImInboundHandler';
import { ImModelEntryKind, ImModelSourceKind } from './imModelCatalog';
import { ImReplyMessageType } from './imReplyGuard';
import { readPopoScheduleDelivery } from './popoScheduledDelivery';
import type { IMSessionMapping, Platform } from './types';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), getPath: () => '/private/tmp' } }));

const deliveryOptions = { requestId: expect.any(String), imPlatform: expect.any(String), imDeliveryInstruction: expect.stringContaining('MEDIA:./') };

class FakeRuntime extends EventEmitter {
  startSession = vi.fn<CoworkRuntime['startSession']>(async () => {});
  continueSession = vi.fn(async () => {});
  stopSession = vi.fn((sessionId: string) => {
    this.emit('sessionStopped', sessionId);
  });
  respondToPermission = vi.fn(async (requestId: string, _result: PermissionResult) => {
    this.emit('permissionResolved', 'cowork-session-1', requestId);
  });
}

function createFixture(options?: {
  prepareMediaTurn?: DshImInboundHandlerDeps['prepareMediaTurn'];
  replyFeedback?: DshImInboundHandlerDeps['replyFeedback'];
  getWeixinOwnerUserId?: () => string | undefined;
  approvalTimeoutMs?: number;
  transcribeVoice?: (attachment: {
    dataBase64: string;
    encodeType?: number;
    sampleRate?: number;
  }) => Promise<string>;
  persistInboundImage?: (
    sessionId: string,
    attachment: { mimeType: string; base64Data: string; localPath?: string; name?: string },
  ) => string | null;
  mediaCoalesceMs?: number;
  maxCoalesceWaitMs?: number;
  commandDeps?: Partial<Pick<
    DshImInboundHandlerDeps,
    | 'listAvailableModels'
    | 'resolveEffectiveModel'
    | 'applyModelSelection'
    | 'resetModelToDefault'
    | 'getPermissionPreset'
    | 'setPermissionPreset'
  >>;
}) {
  const sessions = new Map<string, CoworkSession>();
  const mappings = new Map<string, IMSessionMapping>();
  let nextSessionIdx = 1;

  const coworkStore = {
    getSession: vi.fn((id: string) => sessions.get(id) ?? null),
    updateSession: vi.fn((id: string, updates: Partial<CoworkSession>) => {
      Object.assign(sessions.get(id)!, updates);
    }),
    addMessage: vi.fn((
      sessionId: string,
      message: { type: CoworkMessage['type']; content: string; metadata?: Record<string, unknown> },
    ) => {
      const msg: CoworkMessage = {
        id: `msg-${Math.random().toString(36).slice(2)}`,
        timestamp: Date.now(),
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
      createOptions?: CreateCoworkSessionOptions,
    ): CoworkSession => {
      const id = `cowork-session-${nextSessionIdx++}`;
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
        thinkingLevel: createOptions?.thinkingLevel,
        permissionPreset: createOptions?.permissionPreset,
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      sessions.set(id, session);
      return session;
    }),
  };

  const imStore = {
    getFeishuInstanceConfig: vi.fn<(id: string) => { streaming: boolean; footer: { elapsed: boolean; status: boolean } } | null>(() => null),
    getWeixinQuotedFiles: vi.fn<(_session: string, _keys: string[]) => CoworkLocalMediaAttachment[]>(() => []),
    resolveQQGroupPeer: (_platform: Platform, groupPeer: string) => groupPeer,
    canReuseQQGroupSession: () => true,
    findSharedGroupMapping: vi.fn((platform: Platform, groupId: string, _chatId: string, agentId: string) =>
      [...mappings.values()].find(m => m.agentId === agentId && m.imConversationId === groupId
        && (m.platform === platform || m.platform.startsWith(platform + ':'))) ?? null,
    ),
    recordGroupSessionRoute: (groupId: string, platform: Platform, taskId: string, agentId: string) => {
      imStore.createSessionMapping(groupId, platform, taskId, agentId);
    },
    findLegacyDirectSessionMapping: vi.fn<() => IMSessionMapping | null>(() => null),
    findLegacyFeishuGroupSessionMapping: vi.fn<() => IMSessionMapping | null>(() => null),
    getConversationReplyRoute: vi.fn<() => { to: string } | null>(() => null),
    setConversationReplyRoute: vi.fn(),
    getSessionMapping: vi.fn((convId: string, platform: Platform, agentId = 'main') =>
      mappings.get(`${platform}:${convId}:${agentId}`) ?? null,
    ),
    createSessionMapping: vi.fn((convId: string, platform: Platform, coworkSessionId: string, agentId = 'main') => {
      const mapping: IMSessionMapping = {
        imConversationId: convId,
        platform,
        coworkSessionId,
        agentId,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
      };
      mappings.set(`${platform}:${convId}:${agentId}`, mapping);
      return mapping;
    }),
    updateSessionMappingTarget: vi.fn((
      convId: string,
      platform: Platform,
      coworkSessionId: string,
      agentId: string,
      _openClawSessionKey?: string,
      existingAgentId?: string,
    ) => {
      const existing = mappings.get(`${platform}:${convId}:${existingAgentId ?? agentId}`);
      if (existing) {
        existing.coworkSessionId = coworkSessionId;
        existing.agentId = agentId;
        existing.lastActiveAt = Date.now();
      }
    }),
    updateSessionLastActive: vi.fn((convId: string, platform: Platform, agentId = 'main') => {
      const existing = mappings.get(`${platform}:${convId}:${agentId}`);
      if (existing) existing.lastActiveAt = Date.now();
    }),
  };

  const runtime = new FakeRuntime();
  const sendReply = vi.fn(async () => ({ delivered: true }));
  const notifySessionsChanged = vi.fn();

  const handler = new DshImInboundHandler({
    coworkStore,
    imStore,
    runtime: runtime as never,
    prepareMediaTurn: options?.prepareMediaTurn,
    sendReply,
    replyFeedback: options?.replyFeedback,
    getDefaultCwd: () => '/tmp/workspace',
    getWeixinOwnerUserId: options?.getWeixinOwnerUserId,
    approvalTimeoutMs: options?.approvalTimeoutMs,
    notifySessionsChanged,
    transcribeVoice: options?.transcribeVoice,
    persistInboundImage: options?.persistInboundImage,
    mediaCoalesceMs: options?.mediaCoalesceMs ?? 0,
    ...(options?.maxCoalesceWaitMs !== undefined ? { maxCoalesceWaitMs: options.maxCoalesceWaitMs } : {}),
    ...(options?.commandDeps ?? {}),
  });

  const pushMessage = (sessionId: string, msg: Partial<CoworkMessage> & { id: string; type: CoworkMessage['type']; content: string }) => {
    const session = sessions.get(sessionId);
    if (!session) throw new Error(`Missing session ${sessionId}`);
    session.messages.push({
      timestamp: Date.now(),
      ...msg,
    });
  };

  return { handler, coworkStore, imStore, runtime, sendReply, notifySessionsChanged, sessions, pushMessage };
}

describe('DshImInboundHandler', () => {
  test.each([
    [RetainedImPlatform.Popo, 'deepseek/deepseek-chat'],
    [RetainedImPlatform.Popo, 'lobsterai-server/kimi-k2-inhouse'],
    [RetainedImPlatform.Feishu, 'deepseek/deepseek-v4.1-flash-inhouse'],
  ] as const)('%s keeps streaming and multi-part replies for %s', async (platform, ref) => {
    const replyFeedback = vi.fn().mockResolvedValue({ messageId: 'card' });
    const { handler, runtime, pushMessage } = createFixture({
      replyFeedback,
      commandDeps: { resolveEffectiveModel: () => ({ ref, label: ref, source: ImModelSourceKind.Default }) },
    });
    const { Assistant, ToolUse } = ImReplyMessageType;
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      const first = { id: 'first', type: Assistant, content: '第一段<think>hidden</think>' };
      pushMessage(id, first);
      vi.useFakeTimers();
      try {
        runtime.emit('message', id, first);
        await vi.advanceTimersByTimeAsync(2000);
      } finally {
        vi.useRealTimers();
      }
      pushMessage(id, { id: 'call', type: ToolUse, content: 'lookup' });
      pushMessage(id, { id: 'second', type: Assistant, content: '第二段' });
      runtime.emit('complete', id);
    });
    await handler.enqueue({ platform, chatId: 'room', text: '查询', replyContext: {} });
    expect(replyFeedback.mock.calls.slice(1).map(([r]) => [r.phase, r.text])).toEqual([
      [ImReplyFeedbackPhase.Update, '第一段'],
      [ImReplyFeedbackPhase.Finish, '第一段\n\n第二段'],
    ]);
    handler.dispose();
  });

  test.each([
    [undefined, t('taskThinkingOnly')],
    ['<think>MEDIA:./private.txt</think>MEDIA:./report.txt', 'MEDIA:./report.txt'],
  ])('POPO static delivery filters plans before delivering %s', async (answer, expected) => {
    const { handler, runtime, pushMessage, sendReply } = createFixture({
      commandDeps: {
        resolveEffectiveModel: () => ({ ref: 'ds-inhouse', label: 'DS', source: ImModelSourceKind.Default }),
      },
    });
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      pushMessage(id, { id: 'plan', type: ImReplyMessageType.Assistant, content: 'internal plan' });
      pushMessage(id, { id: 'call', type: ImReplyMessageType.ToolUse, content: 'lookup' });
      if (answer) pushMessage(id, { id: 'answer', type: ImReplyMessageType.Assistant, content: answer });
      runtime.emit('complete', id);
    });
    await handler.enqueue({ platform: RetainedImPlatform.Popo, chatId: 'room', text: '查询' });
    expect(sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text: expected, ...(answer ? { workspaceRoot: '/tmp/workspace' } : {}),
    }));
    handler.dispose();
  });

  test.each([true, false])('POPO only sends the answer after tools with in-house models (card=%s)', async card => {
    const replyFeedback = vi.fn().mockResolvedValue(card ? { messageId: 'card' } : {});
    const { handler, runtime, sendReply, pushMessage } = createFixture({
      replyFeedback,
      commandDeps: {
        resolveEffectiveModel: () => ({
          ref: 'deepseek/deepseek-v4.1-flash-inhouse', label: 'DS', source: ImModelSourceKind.Agent,
        }),
      },
    });
    const { Assistant, ToolUse, ToolResult } = ImReplyMessageType;
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      const plan = { id: 'plan', type: Assistant, content: 'internal plan', metadata: { isFinal: true } };
      pushMessage(id, plan);
      vi.useFakeTimers();
      try {
        runtime.emit('message', id, plan);
        await vi.advanceTimersByTimeAsync(800);
      } finally {
        vi.useRealTimers();
      }
      pushMessage(id, { id: 'call', type: ToolUse, content: 'lookup' });
      pushMessage(id, { id: 'output', type: ToolResult, content: 'raw data' });
      pushMessage(id, { id: 'thought', type: Assistant, content: 'private', metadata: { isThinking: true } });
      pushMessage(id, { id: 'first', type: Assistant, content: '<think>private</think>结论' });
      pushMessage(id, { id: 'second', type: Assistant, content: '详情<THINKING>unfinished' });
      runtime.emit('complete', id);
    });
    await handler.enqueue({ platform: RetainedImPlatform.Popo, chatId: 'room', text: '查询', replyContext: {} });
    expect(replyFeedback.mock.calls.map(([r]) => r.phase)).toEqual(card
      ? [ImReplyFeedbackPhase.Start, ImReplyFeedbackPhase.Finish] : [ImReplyFeedbackPhase.Start]);
    const delivery = card ? replyFeedback : sendReply;
    expect(delivery).toHaveBeenLastCalledWith(expect.objectContaining({ text: '结论\n\n详情' }));
    if (card) expect(sendReply).not.toHaveBeenCalled();
    handler.dispose();
  });

  test.each(Object.values(RetainedImPlatform))('%s prepares media for new and reset conversations', async platform => {
    const media = { bindMediaTurn: vi.fn() };
    const prepareMediaTurn = vi.fn(async () => media);
    const { handler, runtime } = createFixture({ prepareMediaTurn });
    const id = 'cowork-session-1';
    const event = { platform, chatId: 'peer', text: 'draw a picture' };
    runtime.startSession.mockImplementationOnce(async () => { runtime.emit('complete', id); });
    await handler.enqueue(event);
    await handler.enqueue({ ...event, text: '/new' });
    runtime.continueSession.mockImplementationOnce(async () => { runtime.emit('complete', id); });
    await handler.enqueue(event);
    expect(prepareMediaTurn.mock.calls).toEqual([[id], [id]]);
    expect(runtime.startSession).toHaveBeenCalledWith(id, expect.any(String), expect.objectContaining(media));
    expect(runtime.continueSession).toHaveBeenCalledWith(id, expect.any(String), expect.objectContaining(media));
    handler.dispose();
  });

  test.each([true, false])('waits for the desktop stop result (%s) before replying on Feishu', async confirmed => {
    const { handler, runtime, sendReply, pushMessage } = createFixture();
    const stop = Promise.withResolvers<boolean>();
    const stopDesktopSession = vi.fn(() => stop.promise);
    Object.assign(runtime, { stopDesktopSession });
    const event = { platform: RetainedImPlatform.Feishu, chatId: 'peer', text: 'start' };
    const turn = handler.enqueue(event);
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledOnce());
    const command = handler.enqueue({ ...event, text: '/stop' });
    await vi.waitFor(() => expect(stopDesktopSession).toHaveBeenCalledOnce());
    expect(sendReply).not.toHaveBeenCalled();
    const sessionId = 'cowork-session-1';
    if (confirmed) runtime.emit('sessionStopped', sessionId);
    stop.resolve(confirmed);
    await command;
    expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({
      text: t(confirmed ? 'imCommandStopRequested' : 'imCommandStopUnavailable'),
    }));
    if (!confirmed) {
      pushMessage(sessionId, { id: 'reply', type: 'assistant', content: 'done' });
      runtime.emit('complete', sessionId);
    }
    await turn;
    if (!confirmed) expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'done' }));
    handler.dispose();
  });

  test('delivers a natural completion that wins the race with a stop confirmation', async () => {
    const { handler, runtime, sendReply, pushMessage } = createFixture();
    const confirmation = Promise.withResolvers<boolean>();
    const stopDesktopSession = vi.fn(() => confirmation.promise);
    Object.assign(runtime, { stopDesktopSession });
    const event = { platform: RetainedImPlatform.Feishu, chatId: 'peer', text: 'start' };
    const turn = handler.enqueue(event);
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledOnce());
    const command = handler.enqueue({ ...event, text: '/stop' });
    await vi.waitFor(() => expect(stopDesktopSession).toHaveBeenCalledOnce());
    pushMessage('cowork-session-1', { id: 'reply', type: 'assistant', content: 'finished' });
    runtime.emit('complete', 'cowork-session-1');
    confirmation.resolve(true);
    await Promise.all([turn, command]);
    expect(sendReply).toHaveBeenCalledTimes(2);
    expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({ text: 'finished' }));
    expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({ text: t('imCommandNothingToStop') }));
    handler.dispose();
  });

  test('queues a private correction until completion when the previous input has only been accepted', async () => {
    const { handler, runtime, pushMessage, sendReply } = createFixture();
    const event = { platform: RetainedImPlatform.Popo, chatId: 'peer', text: 'first' };
    const first = handler.enqueue(event);
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledOnce());
    const [id, , options] = runtime.startSession.mock.calls[0];
    runtime.emit('message', id, { type: 'user', id: 'input', content: 'first' });
    runtime.emit('messageUpdate', id, 'input', 'first');
    runtime.emit(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, id, options?.requestId);
    runtime.emit('message', id, { type: ImReplyMessageType.Assistant, id: 'placeholder', content: '' });
    const second = handler.enqueue({ ...event, text: 'follow-up' });
    expect(runtime.stopSession).not.toHaveBeenCalled();
    expect(runtime.continueSession).not.toHaveBeenCalled();
    pushMessage(id, { id: 'first', type: ImReplyMessageType.Assistant, content: 'first result' });
    runtime.continueSession.mockImplementationOnce(async () => {
      pushMessage(id, { id: 'second', type: ImReplyMessageType.Assistant, content: 'second result' });
      runtime.emit('complete', id);
    });
    runtime.emit('complete', id);
    await Promise.all([first, second]);
    expect(runtime.continueSession).toHaveBeenCalledExactlyOnceWith(id, 'follow-up', expect.anything());
    expect(sendReply).toHaveBeenNthCalledWith(1, expect.objectContaining({ text: 'first result' }));
    expect(sendReply).toHaveBeenNthCalledWith(2, expect.objectContaining({ text: 'second result' }));
    handler.dispose();
  });

  test.each(['receipt', 'termination', 'timeout', 'hung'] as const)(
    'holds private follow-ups after sessionStopped until a matching stop result (%s)', async result => {
      vi.useFakeTimers();
      const { handler, runtime, sendReply } = createFixture();
      const stop = Promise.withResolvers<boolean>();
      const stopDesktopSession = vi.fn((id: string) => {
        if (result !== 'hung') runtime.emit('sessionStopped', id);
        return stop.promise;
      });
      Object.assign(runtime, { stopDesktopSession });
      const initialListeners = runtime.eventNames();
      const event = { platform: RetainedImPlatform.Weixin, chatId: 'peer', text: 'first' };
      try {
        const first = handler.enqueue(event);
        await vi.advanceTimersByTimeAsync(0);
        const [id, , options] = runtime.startSession.mock.calls[0];
        runtime.emit('message', id, { type: ImReplyMessageType.ToolUse, content: 'working' });
        const next = { ...event, messageId: 'follow-up', text: 'second', replyContext: { contextToken: 'second' } };
        const second = handler.enqueue(next);
        await vi.advanceTimersByTimeAsync(0);
        expect(stopDesktopSession).toHaveBeenCalledExactlyOnceWith(id);
        if (result === 'termination' || result === 'timeout') stop.resolve(false);
        runtime.emit('runTermination', id, 'stale', DshRemoteTurnStatus.Cancelled);
        await vi.advanceTimersByTimeAsync(DesktopStopTiming.Recovery - 1);
        expect(runtime.continueSession).not.toHaveBeenCalled();
        expect(sendReply).not.toHaveBeenCalled();
        if (result === 'receipt' || result === 'termination') {
          runtime.continueSession.mockImplementationOnce(async () => { runtime.emit('complete', id); });
          if (result === 'receipt') stop.resolve(true);
          else runtime.emit('runTermination', id, options?.requestId, DshRemoteTurnStatus.Cancelled);
          await Promise.all([first, second]);
          expect(runtime.continueSession).toHaveBeenCalledExactlyOnceWith(id, 'second', expect.anything());
        } else {
          await vi.advanceTimersByTimeAsync(1);
          await second;
          expect(sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            text: t('imReplyPreviousRunPending'), replyContext: next.replyContext,
          }));
          stop.resolve(true);
          runtime.emit('runTermination', id, options?.requestId, DshRemoteTurnStatus.Cancelled);
          await Promise.all([first, handler.enqueue(next)]);
          expect(runtime.continueSession).not.toHaveBeenCalled();
        }
        expect(runtime.eventNames()).toEqual(initialListeners);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        handler.dispose();
        vi.useRealTimers();
      }
    },
  );

  test('explicit /new waits for confirmation even when the previous input has not been consumed', async () => {
    const { handler, runtime } = createFixture();
    const stop = Promise.withResolvers<boolean>();
    const resetSessionContext = vi.fn(async () => {});
    const stopDesktopSession = vi.fn((id: string) => {
      runtime.emit('sessionStopped', id);
      return stop.promise;
    });
    Object.assign(runtime, { stopDesktopSession, resetSessionContext });
    const event = { platform: RetainedImPlatform.Popo, chatId: 'room', chatType: ImPeerKind.Group, senderId: 'alice' };
    const first = handler.enqueue({ ...event, text: 'first' });
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledOnce());
    const reset = handler.enqueue({ ...event, text: '/new' });
    await vi.waitFor(() => expect(stopDesktopSession).toHaveBeenCalledOnce());
    expect(resetSessionContext).not.toHaveBeenCalled();
    stop.resolve(true);
    await Promise.all([first, reset]);
    expect(resetSessionContext).toHaveBeenCalledExactlyOnceWith('cowork-session-1');
    handler.dispose();
  });

  test.each(Object.values(RetainedImPlatform))('%s delivers a two-hour silent task exactly once', async platform => {
    vi.useFakeTimers();
    const { handler, runtime, sendReply, pushMessage } = createFixture();
    const querySessionRecovery = vi.fn(async (_id: string, runId: string) => ({
      runId, status: DshRemoteTurnStatus.Running, hasActiveRun: true,
    }));
    const stopDesktopSession = vi.fn();
    Object.assign(runtime, { querySessionRecovery, stopDesktopSession });
    try {
      const done = handler.enqueue({ platform, chatId: 'peer', text: 'long task' });
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
      expect(querySessionRecovery).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(querySessionRecovery).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(110 * 60_000);
      expect(querySessionRecovery).toHaveBeenCalledTimes(23);
      expect(stopDesktopSession).not.toHaveBeenCalled();
      expect(runtime.stopSession).not.toHaveBeenCalled();
      expect(sendReply).not.toHaveBeenCalled();
      const [id, requestId] = querySessionRecovery.mock.calls[0];
      expect(runtime.startSession).toHaveBeenCalledWith(id, 'long task', expect.objectContaining({ requestId }));
      pushMessage(id, { id: 'reply', type: 'assistant', content: 'finished' });
      runtime.emit('complete', id);
      await done;
      expect(sendReply).toHaveBeenCalledOnce();
      expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({ text: 'finished' }));
      expect(runtime.listenerCount('runTermination')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      handler.dispose();
      vi.useRealTimers();
    }
  });

  test('releases the group queue on a matching recovered terminal event and ignores stale events', async () => {
    const { handler, runtime, sendReply, pushMessage } = createFixture();
    const event = { platform: RetainedImPlatform.Popo, chatId: '8054099', chatType: ImPeerKind.Group, text: 'first' };
    const first = handler.enqueue({ ...event, senderId: 'alice' });
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledOnce());
    const [id, , options] = runtime.startSession.mock.calls[0];
    const requestId = options?.requestId;
    expect(requestId).toBeTruthy();
    const second = handler.enqueue({ ...event, senderId: 'bob', text: 'second' });
    runtime.emit('runTermination', id, 'other', DshRemoteTurnStatus.Succeeded);
    expect(runtime.continueSession).not.toHaveBeenCalled();
    pushMessage(id, { id: 'answer', type: 'assistant', content: 'recovered' });
    runtime.emit('runTermination', id, requestId, DshRemoteTurnStatus.Succeeded);
    await vi.waitFor(() => expect(runtime.continueSession).toHaveBeenCalledOnce());
    runtime.emit('runTermination', id, requestId, DshRemoteTurnStatus.Failed);
    pushMessage(id, { id: 'next', type: 'assistant', content: 'second reply' });
    runtime.emit('complete', id);
    await Promise.all([first, second]);
    expect(sendReply).toHaveBeenCalledTimes(2);
    expect(sendReply).toHaveBeenNthCalledWith(1, expect.objectContaining({ text: 'recovered' }));
    expect(sendReply).toHaveBeenNthCalledWith(2, expect.objectContaining({ text: 'second reply' }));
    handler.dispose();
  });

  test('shares stream listeners across 32 chats and releases every timer and listener on disposal', async () => {
    vi.useFakeTimers();
    const feedback = vi.fn().mockResolvedValue({ messageId: 'card' });
    const { handler, runtime, sendReply } = createFixture({ replyFeedback: feedback });
    const querySessionRecovery = vi.fn().mockResolvedValue(null);
    Object.assign(runtime, { querySessionRecovery });
    try {
      const platform = RetainedImPlatform.Feishu;
      const turns = Array.from({ length: 32 }, (_, index) => handler.enqueue({
        platform, chatId: `peer-${index}`, text: 'work', replyContext: {},
      }));
      await vi.advanceTimersByTimeAsync(0);
      expect(runtime.startSession).toHaveBeenCalledTimes(32);
      expect(runtime.listenerCount('messageUpdate')).toBe(1);
      expect(runtime.listenerCount('runTermination')).toBe(1);
      expect(vi.getTimerCount()).toBe(32);
      const [id] = runtime.startSession.mock.calls[0];
      await vi.advanceTimersByTimeAsync(540_000);
      for (let i = 0; i < 1_000; i++) runtime.emit('messageUpdate', id, 'reply', String(i));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(querySessionRecovery).toHaveBeenCalledTimes(31);
      expect(vi.getTimerCount()).toBe(32);
      handler.dispose();
      await Promise.all(turns);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(runtime.eventNames()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      expect(querySessionRecovery).toHaveBeenCalledTimes(31);
      expect(sendReply).not.toHaveBeenCalled();
      expect(() => handler.enqueue({ platform, chatId: 'late', text: 'after shutdown' })).toThrow('IM inbound handler is closed');
      expect(runtime.startSession).toHaveBeenCalledTimes(32);
    } finally {
      handler.dispose();
      vi.useRealTimers();
    }
  });

  describe('IM turn recovery', () => {
    function start() {
      vi.useFakeTimers();
      const fixture = createFixture();
      const querySessionRecovery = vi.fn<NonNullable<CoworkRuntime['querySessionRecovery']>>().mockResolvedValue(null);
      const querySessionIdle = vi.fn<NonNullable<CoworkRuntime['querySessionIdle']>>().mockResolvedValue(null);
      const reconcileTerminalActiveTurn = vi.fn<NonNullable<CoworkRuntime['reconcileTerminalActiveTurn']>>();
      const isSessionActive = vi.fn(() => false);
      Object.assign(fixture.runtime, { querySessionRecovery, querySessionIdle, reconcileTerminalActiveTurn, isSessionActive });
      const event = { platform: RetainedImPlatform.Feishu, chatId: 'chat', text: 'long task' };
      const done = fixture.handler.enqueue(event);
      const [id, , options] = fixture.runtime.startSession.mock.calls[0];
      const snapshot = { sessionKey: 'native', gatewayBootId: 'host', runId: options?.requestId,
        status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false };
      return { ...fixture, done, id, event, snapshot, querySessionRecovery, querySessionIdle, reconcileTerminalActiveTurn, isSessionActive };
    }

    test('resets the idle check on progress, then backs off on missing or stale evidence', async () => {
      const { handler, runtime, id, snapshot, querySessionRecovery, sendReply, done } = start();
      try {
        querySessionRecovery.mockRejectedValueOnce(new Error('offline'))
          .mockResolvedValueOnce({ ...snapshot, runId: 'old' })
          .mockResolvedValueOnce({ ...snapshot, hasActiveRun: undefined })
          .mockResolvedValueOnce({ ...snapshot, status: DshRemoteTurnStatus.Unknown })
          .mockResolvedValueOnce({ ...snapshot, status: DshRemoteTurnStatus.Failed });
        await vi.advanceTimersByTimeAsync(540_000);
        runtime.emit('messageUpdate', id, 'reply', 'work');
        await vi.advanceTimersByTimeAsync(540_000);
        runtime.emit('message', 'other', {});
        for (const delay of [60_000, 30_000, 60_000, 120_000, 240_000]) {
          const count = querySessionRecovery.mock.calls.length;
          await vi.advanceTimersByTimeAsync(delay - 1);
          expect(querySessionRecovery).toHaveBeenCalledTimes(count);
          expect(sendReply).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(1);
          expect(querySessionRecovery).toHaveBeenCalledTimes(count + 1);
        }
        await done;
        expect(sendReply).toHaveBeenCalledOnce();
        expect(runtime.stopSession).not.toHaveBeenCalled();
      } finally {
        handler.dispose();
        vi.useRealTimers();
      }
    });

    test('waits for live transcript replay and delivers the completed result once', async () => {
      const { handler, done, id, snapshot, runtime, isSessionActive, pushMessage, querySessionRecovery,
        reconcileTerminalActiveTurn, sendReply } = start();
      try {
        isSessionActive.mockReturnValue(true);
        querySessionRecovery.mockResolvedValue(snapshot);
        reconcileTerminalActiveTurn.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
          pushMessage(id, { id: 'final', type: 'assistant', content: 'replayed' });
          runtime.emit('complete', id);
          return true;
        });
        runtime.emit('runTermination', id, snapshot.runId, DshRemoteTurnStatus.Succeeded);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(reconcileTerminalActiveTurn).toHaveBeenCalledWith(id, snapshot.runId, snapshot.status, expect.any(Function));
        expect(sendReply).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(30_000);
        await done;
        expect(sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'replayed' }));
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        handler.dispose();
        vi.useRealTimers();
      }
    });

    test('rechecks a detached stream before delivering its replayed messages', async () => {
      const { handler, done, id, snapshot, isSessionActive, pushMessage, querySessionRecovery, sendReply } = start();
      try {
        isSessionActive.mockReturnValue(true);
        querySessionRecovery.mockImplementationOnce(async () => {
          isSessionActive.mockReturnValue(false);
          return snapshot;
        }).mockImplementationOnce(async () => {
          pushMessage(id, { id: 'final', type: 'assistant', content: 'restored' });
          return snapshot;
        });
        await vi.advanceTimersByTimeAsync(600_000);
        expect(sendReply).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(30_000);
        await done;
        expect(sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'restored' }));
      } finally {
        handler.dispose();
        vi.useRealTimers();
      }
    });

    test.each(['complete', 'sessionStopped'])('ignores a pending probe after %s', async terminal => {
      const { handler, runtime, id, snapshot, querySessionRecovery, pushMessage, sendReply, done } = start();
      const pending = Promise.withResolvers<typeof snapshot>();
      try {
        querySessionRecovery.mockReturnValueOnce(pending.promise);
        await vi.advanceTimersByTimeAsync(600_000);
        runtime.emit('messageUpdate', id, 'answer', 'working');
        await vi.advanceTimersByTimeAsync(1_200_000);
        expect(querySessionRecovery).toHaveBeenCalledOnce();
        pushMessage(id, { id: 'answer', type: 'assistant', content: 'done' });
        runtime.emit(terminal, id);
        await done;
        pending.resolve(snapshot);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(sendReply).toHaveBeenCalledTimes(terminal === 'complete' ? 1 : 0);
        expect(querySessionRecovery).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        handler.dispose();
        vi.useRealTimers();
      }
    });

    test('requires a host idle proof before releasing an unbound silent session', async () => {
      const { handler, done, querySessionIdle, sendReply, runtime } = start();
      try {
        querySessionIdle.mockResolvedValueOnce(null).mockResolvedValueOnce({ idle: false }).mockResolvedValueOnce({ idle: true });
        await vi.advanceTimersByTimeAsync(689_999);
        expect(sendReply).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await done;
        expect(sendReply).toHaveBeenCalledOnce();
        expect(runtime.stopSession).not.toHaveBeenCalled();
      } finally {
        handler.dispose();
        vi.useRealTimers();
      }
    });

    test('drops a late result after the desktop account changes', async () => {
      const { handler, done, coworkStore, snapshot, querySessionRecovery, sendReply, runtime } = start();
      try {
        querySessionRecovery.mockImplementationOnce(async () => {
          Object.assign(coworkStore, { remoteCreationOwner: () => ({ userId: 'bob', scopeKey: 'personal' }) });
          return snapshot;
        });
        await vi.advanceTimersByTimeAsync(600_000);
        await done;
        expect(sendReply).not.toHaveBeenCalled();
        expect(runtime.stopSession).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        handler.dispose();
        vi.useRealTimers();
      }
    });
  });

  test('serializes an anonymous conversation across desktop account switches', async () => {
    const { handler, coworkStore, runtime } = createFixture();
    let userId = 'alice';
    Object.assign(coworkStore, { remoteCreationOwner: () => ({ userId, scopeKey: 'personal' }) });
    const event = { platform: RetainedImPlatform.Weixin, chatId: 'peer', text: 'first' };
    const first = handler.enqueue(event);
    const id = coworkStore.createSession.mock.results[0].value.id;
    userId = 'bob';
    await handler.enqueue({ ...event, text: '/stop' });
    const second = handler.enqueue({ ...event, text: 'second' });
    expect(runtime.stopSession).not.toHaveBeenCalled();
    expect(runtime.continueSession).not.toHaveBeenCalled();
    runtime.continueSession.mockImplementationOnce(async () => { runtime.emit('complete', id); });
    runtime.emit('complete', id);
    await Promise.all([first, second]);
    expect(runtime.continueSession).toHaveBeenCalledTimes(1);
    expect(coworkStore.createSession).toHaveBeenCalledTimes(1);
    handler.dispose();
  });

  test.each([
    [true, true, true, '已完成 · 耗时 11.0s'],
    [true, false, true, '耗时 11.0s'],
    [true, true, false, '已完成'],
    [true, false, false, ''],
    [false, true, true, ''],
  ] as const)('Feishu final footer for streaming=%s status=%s elapsed=%s', async (streaming, status, elapsed, footer) => {
    let now = 100;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const replyFeedback = vi.fn().mockResolvedValue({ messageId: 'reply' });
      const { handler, imStore, runtime, pushMessage } = createFixture({ replyFeedback });
      imStore.getFeishuInstanceConfig.mockReturnValue({ streaming, footer: { status, elapsed } });
      runtime.startSession.mockImplementationOnce(async (id: string) => {
        now += 11_000;
        pushMessage(id, { id: 'result', type: 'assistant', content: '正文' });
        runtime.emit('complete', id);
      });
      await handler.enqueue({ platform: RetainedImPlatform.Feishu, instanceId: 'bot', chatId: 'chat', text: '你好',
        replyContext: { replyToMessageId: 'source' } });
      expect(imStore.getFeishuInstanceConfig).toHaveBeenCalledWith('bot');
      expect(replyFeedback).toHaveBeenLastCalledWith(expect.objectContaining({
        phase: ImReplyFeedbackPhase.Finish, text: footer ? `正文\n\n${footer}` : '正文',
      }));
    } finally {
      clock.mockRestore();
    }
  });

  test.each(['error', 'sessionStopped'])('Feishu omits the completion footer on %s', async (event) => {
    const replyFeedback = vi.fn().mockResolvedValue({ messageId: 'reply' });
    const { handler, imStore, runtime, sendReply } = createFixture({ replyFeedback });
    imStore.getFeishuInstanceConfig.mockReturnValue({ streaming: true, footer: { status: true, elapsed: true } });
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      runtime.emit(event, id, 'Model unavailable');
    });
    await handler.enqueue({ platform: RetainedImPlatform.Feishu, chatId: 'chat', text: '你好',
      replyContext: { replyToMessageId: 'source' } });
    expect(replyFeedback).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: ImReplyFeedbackPhase.Finish, text: expect.not.stringMatching(/已完成|耗时/),
    }));
    expect(sendReply).not.toHaveBeenCalled();
  });

  test.each([RetainedImPlatform.Weixin, RetainedImPlatform.WeCom, RetainedImPlatform.Feishu, RetainedImPlatform.DingTalk])('%s sends a first-turn screenshot to the requesting chat', async platform => {
    const { handler, runtime, pushMessage, sendReply } = createFixture();
    const replyContext = { messageId: 'original' };
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      pushMessage(id, { id: 'result', type: 'assistant', content: '截图在 `/tmp/workspace/screen.png`。' });
      runtime.emit('complete', id);
    });
    await handler.enqueue({ platform, chatId: 'owner', text: '截一张图发给我', replyContext });
    expect(sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      platform, chatId: 'owner', replyContext, workspaceRoot: '/tmp/workspace', text: 'MEDIA:' + pathToFileURL('/tmp/workspace/screen.png').href,
    }));
  });

  test.each([RetainedImPlatform.Weixin, RetainedImPlatform.WeCom, RetainedImPlatform.Feishu, RetainedImPlatform.DingTalk])('%s clarification delivers the selected workspace file to the current chat', async platform => {
    const { handler, runtime, pushMessage, sendReply } = createFixture();
    const event = { platform, chatId: 'owner' };
    const request = '把桌面上的文件发给我';
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      pushMessage(id, { id: 'request', type: 'user', content: request });
      pushMessage(id, { id: 'table', type: 'assistant', content: '| 文件 | 说明 |\n| --- | --- |\n| `example.txt` | 测试 |' });
      runtime.emit('complete', id);
    });
    await handler.enqueue({ ...event, text: request });
    runtime.continueSession.mockImplementationOnce(async (id: string) => {
      pushMessage(id, { id: 'path', type: 'assistant', content: '文件在 `/tmp/workspace/example.txt`。' });
      runtime.emit('complete', id);
    });
    await handler.enqueue({ ...event, text: '就是你表格里的第一个文件' });
    expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({
      chatId: 'owner', workspaceRoot: '/tmp/workspace', text: 'MEDIA:' + pathToFileURL('/tmp/workspace/example.txt').href,
    }));
  });

  test('Weixin help and idle stop leave other conversations running', async () => {
    const { handler, runtime, sendReply, coworkStore } = createFixture();
    const event = { platform: RetainedImPlatform.Weixin, chatId: 'owner' };
    const turn = handler.enqueue({ ...event, text: 'hello' });
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledTimes(1));
    await handler.enqueue({ ...event, text: '/help' });
    expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({
      text: expect.stringContaining(t('imCommandHelpTitle')),
    }));
    await handler.enqueue({ ...event, chatId: 'someone-else', text: '/stop' });
    expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: t('imCommandNothingToStop') }));
    expect(runtime.stopSession).not.toHaveBeenCalled();
    await handler.enqueue({ ...event, text: '/stop' });
    await turn;
    expect(runtime.stopSession).toHaveBeenCalledExactlyOnceWith('cowork-session-1');
    expect(runtime.continueSession).not.toHaveBeenCalled();
    expect(coworkStore.createSession).toHaveBeenCalledTimes(1);
  });

  test.each([RetainedImPlatform.Weixin, RetainedImPlatform.Feishu, RetainedImPlatform.Telegram])('%s reports a native goal query that produced no assistant message', async (platform) => {
    const { handler, runtime, sendReply } = createFixture();
    runtime.startSession.mockImplementationOnce(async (id: string) => { runtime.emit('complete', id); });
    await handler.enqueue({ platform, chatId: 'owner', text: '/goal' });
    expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({ text: t('imCommandNoGoal') }));
  });

  test('Weixin stop cancels a buffered image before model dispatch', async () => {
    const { handler, runtime, sendReply } = createFixture({ mediaCoalesceMs: 500 });
    const event = { platform: RetainedImPlatform.Weixin, chatId: 'owner' };
    const buffered = handler.enqueue({ ...event, text: '', attachments: [{
      kind: DshImAttachmentKind.Image, mimeType: 'image/png', dataBase64: 'AAAA', sizeBytes: 3,
    }] });
    await handler.enqueue({ ...event, text: '/stop' });
    await buffered;
    expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({ text: t('imReplyStopped') }));
    expect(runtime.startSession).not.toHaveBeenCalled();
  });

  test.each(['/new', '/reset'])('Weixin %s resets context in place before the following queued turn without duplicating the sidebar session', async command => {
    const { handler, coworkStore, imStore, runtime, sendReply, sessions } = createFixture();
    const existing = coworkStore.createSession('original', '/tmp/workspace');
    existing.claudeSessionId = 'dsh:prior-thread';
    const event = { platform: RetainedImPlatform.Weixin, chatId: 'owner' };
    imStore.createSessionMapping('owner', RetainedImPlatform.Weixin, existing.id);
    const reset = handler.enqueue({ ...event, text: command, messageId: 'reset' });
    const followUp = handler.enqueue({ ...event, text: 'hello', messageId: 'next' });
    await vi.waitFor(() => expect(runtime.continueSession).toHaveBeenCalledTimes(1));
    const current = imStore.getSessionMapping('owner', RetainedImPlatform.Weixin)!.coworkSessionId;
    expect(current).toBe(existing.id);
    expect(sessions.size).toBe(1);
    expect(coworkStore.getSession(current)?.claudeSessionId).toBeNull();
    expect(coworkStore.getSession(current)?.messages.at(-1)?.metadata?.kind).toBe(CoworkSystemMessageKind.SessionReset);
    expect(runtime.continueSession).toHaveBeenCalledWith(current, 'hello', expect.objectContaining({
      imDeliveryInstruction: expect.stringContaining('MEDIA:./'),
    }));
    expect(runtime.startSession).not.toHaveBeenCalled();
    expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({ text: t('imCommandNewSessionCreated') }));
    runtime.emit('complete', current);
    await Promise.all([reset, followUp]);
  });

  test.each(['dingtalk', 'feishu', 'popo', 'wecom', 'qq', 'telegram', 'discord'])('%s shares ordinary groups across bots and preserves each reply route', async platform => {
    const { handler, runtime, pushMessage, sendReply, sessions } = createFixture();
    const group = { platform, chatId: 'room', chatType: 'group' as const, senderId: 'alice', agentId: 'expert' };
    const event = (bot: string, text: string) => ({
      ...group, instanceId: bot, text, replyContext: { message: text },
    });
    const first = handler.enqueue(event('a', 'first'));
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledTimes(1));
    const second = handler.enqueue(event('b', 'second'));
    const third = handler.enqueue(event('a', 'third'));
    const [task] = sessions.keys();
    const answer = async (id: string, text: string) => {
      pushMessage(id, { type: 'assistant', id: text, content: text });
      runtime.emit('complete', id);
    };
    runtime.continueSession.mockImplementation(answer);
    await answer(task, 'first answer');
    await Promise.all([first, second, third]);
    expect(runtime.stopSession).not.toHaveBeenCalled();
    const groupTitles: Record<string, string> = {
      [RetainedImPlatform.Feishu]: '[飞书] group:room',
      [RetainedImPlatform.WeCom]: '[企微] group:room',
      [RetainedImPlatform.DingTalk]: '[钉钉] group:room',
      [RetainedImPlatform.Popo]: '[POPO] group:room',
      [RetainedImPlatform.QQ]: '[QQ] group:room',
      [RetainedImPlatform.Telegram]: '[Telegram] group:room',
      [RetainedImPlatform.Discord]: '[Discord] ch:room',
    };
    const options = [{ ...deliveryOptions, imPlatform: platform, imSessionTitle: groupTitles[platform] }];
    expect(sessions.get(task)?.title).toBe(groupTitles[platform]);
    expect(runtime.startSession).toHaveBeenCalledWith(task, '[alice] first', expect.objectContaining(options[0]));
    expect(runtime.continueSession.mock.calls).toEqual([
      [task, '[alice] second', ...options], [task, '[alice] third', ...options],
    ]);
    expect(sendReply.mock.calls.map(([reply]) => reply)).toEqual([
      { platform, instanceId: 'a', chatId: 'room', text: 'first answer', replyContext: { message: 'first' } },
      { platform, instanceId: 'b', chatId: 'room', text: '[alice] second', replyContext: { message: 'second' } },
      { platform, instanceId: 'a', chatId: 'room', text: '[alice] third', replyContext: { message: 'third' } },
    ]);
    runtime.startSession.mockImplementation(answer);
    await handler.enqueue({ ...event('b', 'different agent'), agentId: 'other' });
    await handler.enqueue({ ...event('a', 'private a'), chatType: 'direct' });
    await handler.enqueue({ ...event('b', 'private b'), chatType: 'direct' });
    await handler.enqueue({ ...event('b', 'private first'), chatType: 'direct', chatId: 'second-room' });
    await handler.enqueue({ ...event('b', 'group second'), chatId: 'second-room' });
    expect(sessions.size).toBe(6);
  });

  test.each([
    [RetainedImPlatform.Popo, ImPeerKind.Direct, 'Alice@example.com', 'Alice@example.com'],
    [RetainedImPlatform.Popo, ImPeerKind.Direct, '12345', 'direct:12345'],
    [RetainedImPlatform.Feishu, ImPeerKind.Direct, 'oc_PrivateChat', 'oc_PrivateChat'],
    [RetainedImPlatform.DingTalk, ImPeerKind.Direct, 'cidPrivate', 'cidPrivate'],
    [RetainedImPlatform.Weixin, ImPeerKind.Direct, 'Mixed@im.wechat', 'Mixed@im.wechat'],
    [RetainedImPlatform.Feishu, ImPeerKind.Group, 'oc_Group', 'oc_Group'],
    [RetainedImPlatform.DingTalk, ImPeerKind.Group, 'cid+Group==', 'cid+Group=='],
  ] as const)('%s schedules replies to the active %s chat %s', async (platform, chatType, chatId, to) => {
    const { handler, runtime, sessions } = createFixture();
    const instanceId = 'bot-12345678-full';
    const pending = handler.enqueue({
      platform, instanceId, chatId, chatType, senderId: 'sender', text: 'daily weather',
    });
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledOnce());
    const [session] = sessions.values();
    const expectedText = chatType === ImPeerKind.Group ? '[sender] daily weather' : 'daily weather';
    expect(runtime.startSession).toHaveBeenCalledWith(session.id, expectedText, expect.objectContaining({
      imDeliveryInstruction: expect.stringContaining('automatically delivered back to this chat'),
    }));
    expect(handler.resolveActiveImScheduleDelivery('other-session')).toBeUndefined();
    expect(handler.resolveActiveImScheduleDelivery(session.id)?.delivery).toEqual({
      mode: DeliveryMode.Announce, channel: PlatformRegistry.channelOf(platform), accountId: instanceId, to,
    });
    runtime.emit('complete', session.id);
    await pending;
    expect(handler.resolveActiveImScheduleDelivery(session.id)).toBeUndefined();
  });

  test('isolates simultaneous private schedules and limits explicit POPO groups to the requesting bot', async () => {
    const { handler, runtime, imStore } = createFixture();
    const event = {
      platform: RetainedImPlatform.Popo, chatType: ImPeerKind.Direct, chatId: 'alice@example.com', text: 'remind me',
    };
    imStore.createSessionMapping('group:123', 'popo:bot-A' as Platform, 'group-session');
    const first = handler.enqueue({ ...event, instanceId: 'bot-A' });
    const second = handler.enqueue({ ...event, instanceId: 'bot-B' });
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledTimes(2));
    const sessionA = imStore.getSessionMapping('direct:alice@example.com', 'popo:bot-A' as Platform)!.coworkSessionId;
    const sessionB = imStore.getSessionMapping('direct:alice@example.com', 'popo:bot-B' as Platform)!.coworkSessionId;
    const resolveActiveA = () => handler.resolveActiveImScheduleDelivery(sessionA)?.delivery;
    const resolveActiveB = () => handler.resolveActiveImScheduleDelivery(sessionB)?.delivery;
    const resolveGroupA = handler.resolvePopoScheduleGroup.bind(handler, sessionA);
    const resolveGroupB = handler.resolvePopoScheduleGroup.bind(handler, sessionB);
    expect(resolveActiveA()).toMatchObject({ accountId: 'bot-A', to: event.chatId });
    expect(resolveActiveB()).toMatchObject({ accountId: 'bot-B', to: event.chatId });
    const groupArgs = { popoGroup: '123', popoAtUids: ['bob@example.com'] };
    expect(readPopoScheduleDelivery(groupArgs, resolveGroupA)).toMatchObject({
      accountId: 'bot-A', to: '123', popoAtUids: groupArgs.popoAtUids,
    });
    expect(() => readPopoScheduleDelivery(groupArgs, resolveGroupB)).toThrow();
    runtime.emit('complete', sessionA);
    await first;
    expect(resolveActiveA()).toBeUndefined();
    expect(resolveActiveB()).toMatchObject({ accountId: 'bot-B', to: event.chatId });
    runtime.emit('complete', sessionB);
    await second;
  });

  test('queues different group members in one task and routes other groups and DMs separately', async () => {
    const { handler, runtime, coworkStore, sessions } = createFixture();
    const group = { platform: 'popo', instanceId: 'bot', chatType: 'group' as const, chatId: '8054099', text: 'first' };
    const first = handler.enqueue({ ...group, senderId: 'alice' });
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledTimes(1));
    const second = handler.enqueue({ ...group, senderId: 'bob', text: 'second' });
    const third = handler.enqueue({ ...group, senderId: 'carol', text: 'third' });
    expect(runtime.stopSession).not.toHaveBeenCalled();
    const [session] = sessions.values();
    expect(session.title).toBe('[POPO] group:8054099');
    expect(handler.resolveActiveImScheduleDelivery(session.id)?.delivery).toMatchObject({ accountId: 'bot', to: '8054099' });
    expect(handler.resolvePopoScheduleGroup(session.id, 'current')).toMatchObject({ accountId: 'bot', to: '8054099' });
    expect(handler.resolvePopoScheduleGroup(session.id, '8072584')).toBeUndefined();
    expect(runtime.startSession).toHaveBeenCalledWith(session.id, '[alice] first', expect.anything());
    runtime.continueSession.mockImplementation(async () => { runtime.emit('complete', session.id); });
    runtime.emit('complete', session.id);
    await Promise.all([first, second, third]);
    const options = { requestId: expect.any(String), imPlatform: RetainedImPlatform.Popo, imDeliveryInstruction: expect.stringContaining('lobster_schedule'), imSessionTitle: '[POPO] group:8054099' };
    expect(runtime.continueSession.mock.calls).toEqual([[session.id, '[bob] second', options], [session.id, '[carol] third', options]]);
    expect(handler.resolveActiveImScheduleDelivery(session.id)).toBeUndefined();
    expect(handler.resolvePopoScheduleGroup(session.id, 'current')).toBeUndefined();

    runtime.startSession.mockImplementation(async (id: string) => { runtime.emit('complete', id); });
    await handler.enqueue({ ...group, senderId: 'bob', chatId: '8072584' });
    await handler.enqueue({ ...group, senderId: 'bob', chatId: 'bob', chatType: 'direct' });
    expect(coworkStore.createSession).toHaveBeenCalledTimes(3);
    expect([...sessions.values()].map(row => row.title)).toEqual([
      '[POPO] group:8054099', '[POPO] group:8072584', '[POPO] bob',
    ]);
  });

  test('processes same-sender group alerts independently in order with their original reply contexts', async () => {
    const { handler, runtime, pushMessage, sendReply } = createFixture();
    const alert = (text: string) => ({
      platform: RetainedImPlatform.Popo, chatId: 'room', chatType: ImPeerKind.Group, senderId: 'bot',
      text, messageId: text, replyContext: { messageId: text },
    });
    const first = handler.enqueue(alert('one'));
    await vi.waitFor(() => expect(runtime.startSession).toHaveBeenCalledOnce());
    const [id] = runtime.startSession.mock.calls[0];
    const second = handler.enqueue(alert('two'));
    runtime.emit('message', id, { type: ImReplyMessageType.Assistant, content: 'working' });
    const third = handler.enqueue(alert('three'));
    await handler.enqueue(alert('two'));
    expect(runtime.stopSession).not.toHaveBeenCalled();
    expect(runtime.continueSession).not.toHaveBeenCalled();
    const finish = (text: string) => {
      pushMessage(id, { id: text, type: ImReplyMessageType.Assistant, content: text });
      runtime.emit('complete', id);
    };
    runtime.continueSession.mockImplementationOnce(async () => finish('two')).mockImplementationOnce(async () => finish('three'));
    finish('one');
    await Promise.all([first, second, third]);
    expect(runtime.startSession).toHaveBeenCalledExactlyOnceWith(id, '[bot] one', expect.anything());
    expect(runtime.continueSession.mock.calls).toEqual([
      [id, '[bot] two', expect.anything()], [id, '[bot] three', expect.anything()],
    ]);
    for (const [i, text] of ['one', 'two', 'three'].entries()) {
      expect(sendReply).toHaveBeenNthCalledWith(i + 1, expect.objectContaining({ text, replyContext: alert(text).replyContext }));
    }
    handler.dispose();
  });

  test('groups separate image alerts with their own captions and reply targets', async () => {
    const { handler, runtime, pushMessage, sendReply } = createFixture({ mediaCoalesceMs: 20 });
    const alert = (id: string) => ({
      platform: RetainedImPlatform.Popo, chatId: 'room', chatType: ImPeerKind.Group, senderId: 'bot',
      messageId: id, replyContext: { replyToMessageId: id }, text: id,
      attachments: [{ kind: DshImAttachmentKind.Image, mimeType: 'image/png', dataBase64: 'YWJj' }],
    });
    const complete = (id: string) => {
      pushMessage('cowork-session-1', { id, type: ImReplyMessageType.Assistant, content: 'done ' + id });
      runtime.emit('complete', 'cowork-session-1');
    };
    runtime.startSession.mockImplementationOnce(async () => complete('one'));
    runtime.continueSession.mockImplementationOnce(async () => complete('two'));
    await Promise.all([handler.enqueue(alert('one')), handler.enqueue(alert('two'))]);
    const images = expect.objectContaining({ imageAttachments: [expect.anything()] });
    expect(runtime.startSession).toHaveBeenCalledExactlyOnceWith('cowork-session-1', '[bot] one', images);
    expect(runtime.continueSession).toHaveBeenCalledExactlyOnceWith('cowork-session-1', '[bot] two', images);
    for (const [i, id] of ['one', 'two'].entries()) {
      expect(sendReply).toHaveBeenNthCalledWith(i + 1, expect.objectContaining({
        text: 'done ' + id, replyContext: alert(id).replyContext,
      }));
    }
    handler.dispose();
  });

  test('a group image burst accepts one caption but keeps later text separate', async () => {
    const { handler, runtime } = createFixture({ mediaCoalesceMs: 20 });
    const group = { platform: RetainedImPlatform.Popo, chatId: 'room', chatType: ImPeerKind.Group, senderId: 'alice' };
    const image = { ...group, text: '', attachments: [{ kind: DshImAttachmentKind.Image, mimeType: 'image/png', dataBase64: 'YWJj' }] };
    runtime.startSession.mockImplementationOnce(async id => { runtime.emit('complete', id); });
    runtime.continueSession.mockImplementationOnce(async () => { runtime.emit('complete', 'cowork-session-1'); });
    await Promise.all([
      handler.enqueue(image), handler.enqueue(image), handler.enqueue({ ...group, text: 'caption' }),
      handler.enqueue({ ...group, text: 'unrelated' }),
    ]);
    expect(runtime.startSession).toHaveBeenCalledExactlyOnceWith('cowork-session-1', '[alice] caption',
      expect.objectContaining({ imageAttachments: [expect.anything(), expect.anything()] }));
    expect(runtime.continueSession).toHaveBeenCalledExactlyOnceWith('cowork-session-1', '[alice] unrelated', expect.anything());
    handler.dispose();
  });

  test.each([
    [RetainedImPlatform.WeCom, '[企微] user123'],
    [RetainedImPlatform.DingTalk, '[钉钉] user123'],
    [RetainedImPlatform.Feishu, '[飞书] user123'],
    [RetainedImPlatform.Popo, '[POPO] user123'],
    [RetainedImPlatform.QQ, '[QQ] user123'],
    [RetainedImPlatform.Telegram, '[Telegram] user123'],
    [RetainedImPlatform.Discord, '[Discord] user123'],
    [RetainedImPlatform.Weixin, '[微信] Display name'],
  ])('%s keeps its direct session title across turns', async (platform, title) => {
    const { handler, runtime, sessions } = createFixture();
    const complete = async (id: string) => { runtime.emit('complete', id); };
    runtime.startSession.mockImplementation(complete);
    runtime.continueSession.mockImplementation(complete);
    const event = { platform, chatType: ImPeerKind.Direct, chatId: 'cid_private', senderId: 'user123',
      senderName: 'Display name', text: '你好' };
    await handler.enqueue(event);
    const [session] = sessions.values();
    expect(session.title).toBe(title);
    expect(runtime.startSession).toHaveBeenCalledWith(session.id, event.text, expect.objectContaining({ imSessionTitle: title }));
    await handler.enqueue({ ...event, text: '第二条消息' });
    expect(runtime.continueSession).toHaveBeenCalledWith(session.id, '第二条消息', expect.objectContaining({ imSessionTitle: title }));
  });

  test.each([RetainedImPlatform.Discord, RetainedImPlatform.Feishu])(
    '%s preserves a DM title when only the channel address is known',
    async platform => {
      const { handler, runtime, sessions } = createFixture();
      const complete = async (id: string) => { runtime.emit('complete', id); };
      runtime.startSession.mockImplementation(complete);
      runtime.continueSession.mockImplementation(complete);
      const event = { platform, chatType: ImPeerKind.Direct, chatId: 'private-channel', senderName: 'Alice', text: 'hello' };
      await handler.enqueue(event);
      const [session] = sessions.values();
      const prefix = platform === RetainedImPlatform.Discord ? '[Discord]' : '[飞书]';
      expect(session.title).toBe(`${prefix} Alice`);
      await handler.enqueue({ ...event, senderId: 'alice-id' });
      expect(session.title).toBe(`${prefix} alice-id`);
    },
  );

  test('keeps the full QQ OpenID when the incoming DM has no nickname', async () => {
    const { handler, runtime, sessions } = createFixture();
    runtime.startSession.mockImplementation(async (id: string) => { runtime.emit('complete', id); });
    const senderId = 'a'.repeat(40);
    await handler.enqueue({ platform: RetainedImPlatform.QQ, chatType: ImPeerKind.Direct, chatId: senderId,
      senderId, text: 'hello' });
    expect([...sessions.values()][0].title).toBe(`[QQ] ${senderId}`);
  });

  test('uses the POPO account ID for a new bot and repairs its old nickname title on reuse', async () => {
    const { handler, runtime, sessions } = createFixture();
    const complete = async (id: string) => { runtime.emit('complete', id); };
    runtime.startSession.mockImplementation(complete);
    runtime.continueSession.mockImplementation(complete);
    const userId = 'alice@example.com';
    const event = { platform: RetainedImPlatform.Popo, instanceId: 'new-bot', chatType: ImPeerKind.Direct,
      chatId: userId, senderId: userId, senderName: 'Alice', text: '你好' };
    await handler.enqueue(event);
    const [session] = sessions.values();
    const title = `[POPO] ${userId}`;
    expect(session.title).toBe(title);
    session.title = '[POPO] Alice';
    await handler.enqueue({ ...event, text: '第二条消息' });
    expect(session.title).toBe(title);
    expect(runtime.continueSession).toHaveBeenCalledWith(session.id, '第二条消息', expect.objectContaining({ imSessionTitle: title }));
    session.title = 'My contact';
    await handler.enqueue(event);
    expect(session.title).toBe('My contact');
    expect(sessions.size).toBe(1);
  });

  test('uses the full Feishu allowlist identity for each DM and keeps the native reply address', async () => {
    const { handler, runtime, sessions, imStore } = createFixture();
    runtime.startSession.mockImplementation(async (id: string) => { runtime.emit('complete', id); });
    runtime.continueSession.mockImplementation(async (id: string) => { runtime.emit('complete', id); });
    const event = { platform: RetainedImPlatform.Feishu, chatType: ImPeerKind.Direct, senderName: 'Display name', text: '你好a' };
    const owner = { ...event, chatId: 'oc_owner', senderId: 'ou_' + 'a'.repeat(32) };
    const guest = { ...event, chatId: 'oc_guest', senderId: 'ou_' + 'b'.repeat(32) };
    await handler.enqueue(owner);
    await handler.enqueue(guest);
    const [first, second] = sessions.values();
    expect(first.title).toBe(`[飞书] ${owner.senderId}`);
    expect(second.title).toBe(`[飞书] ${guest.senderId}`);
    expect(imStore.getSessionMapping('direct:oc_guest', RetainedImPlatform.Feishu)?.coworkSessionId).toBe(second.id);

    first.title = '[飞书] oc_owner';
    await handler.enqueue({ ...owner, senderName: undefined });
    expect(first.title).toBe(`[飞书] ${owner.senderId}`);
    second.title = 'My contact';
    await handler.enqueue(guest);
    expect(second.title).toBe('My contact');

    await handler.enqueue({ ...event, chatId: 'oc_other', senderId: 'tenant-user' });
    expect([...sessions.values()].at(-1)?.title).toBe('[飞书] tenant-user');
  });

  test('only the addressed bot can consume a pending group approval', async () => {
    const { handler, runtime, sendReply } = createFixture();
    const group = { platform: 'dingtalk', chatType: 'group' as const, chatId: 'cidRoom', senderId: 'alice' };
    const requestId = DSH_APPROVAL_REQUEST_ID_PREFIX + 'group-request';
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      runtime.emit('permissionRequest', id, { requestId, toolName: 'read', toolInput: {} });
    });
    runtime.respondToPermission.mockImplementationOnce(async () => { runtime.emit('complete', 'cowork-session-1'); });
    runtime.continueSession.mockImplementationOnce(async (id: string) => { runtime.emit('complete', id); });
    const first = handler.enqueue({ ...group, instanceId: 'a', text: 'start' });
    await vi.waitFor(() => expect(sendReply).toHaveBeenCalled());
    const wrongBot = handler.enqueue({ ...group, instanceId: 'b', text: '1' });
    expect(runtime.respondToPermission).not.toHaveBeenCalled();
    await handler.enqueue({ ...group, instanceId: 'a', text: '1' });
    await Promise.all([first, wrongBot]);
    expect(runtime.stopSession).not.toHaveBeenCalled();
    expect(runtime.respondToPermission).toHaveBeenCalledExactlyOnceWith(requestId, { behavior: 'allow' });
    expect(runtime.continueSession).toHaveBeenCalledWith('cowork-session-1', '[alice] 1', {
      ...deliveryOptions, imSessionTitle: '[钉钉] group:cidRoom',
    });
  });

  test('repairs the generated group title on an existing DSH task and preserves a custom title', async () => {
    const { handler, runtime, imStore, coworkStore } = createFixture();
    const event = { platform: 'popo', instanceId: 'bot', chatType: 'group' as const, chatId: '8054099', senderName: 'Alice', text: 'hello' };
    const existing = coworkStore.createSession('[POPO] Alice', '/original');
    imStore.createSessionMapping(event.chatId, 'popo:bot' as Platform, existing.id);
    runtime.continueSession.mockImplementation(async () => { runtime.emit('complete', existing.id); });
    await handler.enqueue(event);
    expect(existing.title).toBe('[POPO] group:8054099');
    existing.title = 'Project chat';
    await handler.enqueue({ ...event, senderName: 'Bob' });
    expect(existing.title).toBe('Project chat');
    expect(coworkStore.createSession).toHaveBeenCalledTimes(1);
  });

  test('keeps separate Feishu threads on the same bot and resumes a thread from its root-only event', async () => {
    const { handler, runtime, imStore, coworkStore, pushMessage, sendReply } = createFixture();
    let count = 0;
    const respond = async (sessionId: string) => {
      pushMessage(sessionId, { id: String(++count), type: 'assistant', content: 'answer' });
      runtime.emit('complete', sessionId);
    };
    runtime.startSession.mockImplementation(respond);
    runtime.continueSession.mockImplementation(respond);
    const event = { platform: 'feishu', instanceId: 'bot', chatType: 'group' as const, chatId: 'oc_Group', agentId: 'expert', text: 'hello' };
    const topic = (threadId: string, rootMessageId: string) => ({
      threadId, rootMessageId, replyToMessageId: 'om_Message', replyInThread: true,
    });
    await handler.enqueue({ ...event, replyContext: topic('omt_X', 'om_One') });
    await handler.enqueue({ ...event, replyContext: topic('omt_x', 'om_Two') });
    await handler.enqueue({ ...event, replyContext: topic('om_One', 'om_One') });
    expect(runtime.continueSession).toHaveBeenLastCalledWith('cowork-session-1', 'hello', {
      ...deliveryOptions, imSessionTitle: '[飞书] group:oc_Group · omt_X',
    });
    coworkStore.updateSession('cowork-session-1', { title: 'Old automatic message title' });
    imStore.getConversationReplyRoute.mockReturnValue({ to: 'oc_Group#__feishu_reply_to=om_One&__feishu_thread_id=omt_X' });
    await handler.enqueue({ ...event, replyContext: topic('om_One', 'om_One') });
    expect(coworkStore.createSession).toHaveBeenCalledTimes(2);
    expect(runtime.continueSession).toHaveBeenLastCalledWith('cowork-session-1', 'hello', {
      ...deliveryOptions, imSessionTitle: '[飞书] group:oc_Group · omt_X',
    });
    expect(imStore.getSessionMapping('group:oc_Group:thread:omt_x', 'feishu:bot' as Platform, 'expert')?.coworkSessionId)
      .toBe('cowork-session-2');
    expect(imStore.setConversationReplyRoute).toHaveBeenCalledWith('feishu:bot', 'group:oc_Group:thread:omt_X', {
      channel: 'feishu', accountId: 'bot', to: 'oc_Group#__feishu_reply_to=om_One&__feishu_thread_id=omt_X',
    });
    expect(sendReply).toHaveBeenCalledTimes(4);
    expect(imStore.setConversationReplyRoute).toHaveBeenLastCalledWith('feishu:bot', 'group:oc_Group:thread:om_One', {
      channel: 'feishu', accountId: 'bot', to: 'oc_Group#__feishu_reply_to=om_One&__feishu_thread_id=omt_X',
    });
  });

  test('continues a recovered original session and replies to the native chat even when a DSH fork exists', async () => {
    const { handler, runtime, coworkStore, imStore, pushMessage, sendReply } = createFixture();
    const original = coworkStore.createSession('Original DM', '/original');
    const split = coworkStore.createSession('DSH fork', '/split');
    const legacy = imStore.createSessionMapping('12345678:direct:ou_A', 'feishu', original.id);
    imStore.createSessionMapping('oc_B', 'feishu:12345678-bot' as Platform, split.id);
    imStore.findLegacyDirectSessionMapping.mockReturnValue(legacy);
    runtime.continueSession.mockImplementationOnce(async (id: string) => {
      pushMessage(id, { id: 'answer', type: 'assistant', content: 'recalled' });
      runtime.emit('complete', id);
    });
    await handler.enqueue({
      platform: 'feishu', instanceId: '12345678-bot', chatType: 'direct', chatId: 'oc_B',
      senderId: 'ou_A', text: 'recall', replyContext: { messageId: 'wire-message' },
    });
    expect(runtime.continueSession).toHaveBeenCalledWith(original.id, 'recall', { ...deliveryOptions, imSessionTitle: '[飞书] ou_A' });
    expect(coworkStore.getSession(original.id)?.title).toBe('Original DM');
    expect(runtime.startSession).not.toHaveBeenCalled();
    expect(coworkStore.createSession).toHaveBeenCalledTimes(2);
    expect(coworkStore.getSession(split.id)?.messages).toEqual([]);
    expect(sendReply).toHaveBeenCalledWith({
      platform: 'feishu', instanceId: '12345678-bot', chatId: 'oc_B', text: 'recalled', replyContext: { messageId: 'wire-message' },
    });
  });

  test.each([RetainedImPlatform.WeCom, RetainedImPlatform.Feishu, RetainedImPlatform.DingTalk])('%s routes a first-turn image offer to native file delivery', async platform => {
    const { handler, runtime, pushMessage, sendReply } = createFixture();
    runtime.startSession.mockImplementationOnce(async (id: string) => {
      pushMessage(id, { type: 'assistant', id: 'answer', content: '截图已保存到 `./desktop-shot.png`。' });
      runtime.emit('complete', id);
    });
    await handler.enqueue({ platform, instanceId: 'bot', chatId: 'room', text: '截一张图发给我', chatType: 'direct' });
    expect(runtime.startSession).toHaveBeenCalledOnce();
    expect(runtime.continueSession).not.toHaveBeenCalled();
    expect(sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      platform, chatId: 'room', instanceId: 'bot', workspaceRoot: '/tmp/workspace',
      text: expect.stringContaining('MEDIA:file:'),
    }));
  });

  test('creates a mapped Cowork session on first Weixin message, filters thinking blocks, and replies with contextToken', async () => {
    const { handler, runtime, sendReply, notifySessionsChanged, pushMessage } = createFixture();

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'u1', type: 'user', content: '你好' });
      pushMessage(sessionId, { id: 't1', type: 'assistant', content: 'internal reasoning', metadata: { isThinking: true } });
      pushMessage(sessionId, { id: 'a1', type: 'assistant', content: '<think>hidden</think>你好！有什么可以帮你的？' });
      runtime.emit('complete', sessionId);
    });

    const parsed = parseDshImInboundEvent({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      senderId: 'wx_user@im.wechat',
      text: '你好',
      messageId: 'msg-1',
      replyContext: { contextToken: 'ctx-tok-1' },
      agentId: 'main',
    });
    expect(parsed).not.toBeNull();

    await handler.enqueue(parsed!);

    expect(runtime.startSession).toHaveBeenCalledWith('cowork-session-1', '你好', {
      ...deliveryOptions, imSessionTitle: '[微信] 我的微信',
      agentId: 'main',
      workspaceRoot: '/tmp/workspace',
    });
    expect(sendReply).toHaveBeenCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '你好！有什么可以帮你的？',
      replyContext: { contextToken: 'ctx-tok-1' },
    });
    expect(notifySessionsChanged).toHaveBeenCalledWith('cowork-session-1');

    // Duplicate messageId is ignored
    await handler.enqueue(parsed!);
    expect(runtime.startSession).toHaveBeenCalledTimes(1);
    expect(runtime.continueSession).not.toHaveBeenCalled();

    // Second message reuses the mapped session via continueSession
    runtime.continueSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'u2', type: 'user', content: '第二条' });
      pushMessage(sessionId, { id: 'a2', type: 'assistant', content: '收到第二条' });
      runtime.emit('complete', sessionId);
    });

    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '第二条',
      messageId: 'msg-2',
      replyContext: { contextToken: 'ctx-tok-2' },
      agentId: 'main',
    });

    expect(runtime.continueSession).toHaveBeenCalledWith('cowork-session-1', '第二条', {
      ...deliveryOptions, imSessionTitle: '[微信] 我的微信',
    });
    expect(sendReply).toHaveBeenLastCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '收到第二条',
      replyContext: { contextToken: 'ctx-tok-2' },
    });
  });

  test('sends a concise error notice back to the IM user when the agent turn fails', async () => {
    const { handler, runtime, sendReply } = createFixture();

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      runtime.emit('error', sessionId, 'Model unavailable');
    });

    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: 'hello',
      replyContext: { contextToken: 'ctx-err' },
      agentId: 'main',
    });

    expect(sendReply).toHaveBeenCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '⚠️ Model unavailable',
      replyContext: { contextToken: 'ctx-err' },
    });
  });

  test('localizes classified context-overflow and provider errors in IM error replies', async () => {
    const prevLang = getLanguage();
    try {
      setLanguage('zh');
      const { handler, runtime, sendReply } = createFixture();

      runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
        runtime.emit(
          'error',
          sessionId,
          '[CONTEXT_WINDOW_EXCEEDED] LobsterAI context preflight: estimated request (577050 input + 8192 reserved output tokens) exceeds context window (400000) for model "qwen4-max"',
        );
      });

      await handler.enqueue({
        platform: 'weixin',
        instanceId: 'default',
        chatId: 'wx_user@im.wechat',
        text: 'huge manifest',
        replyContext: { contextToken: 'ctx-ovf' },
        agentId: 'main',
      });

      expect(sendReply).toHaveBeenCalledWith({
        platform: 'weixin',
        instanceId: 'default',
        chatId: 'wx_user@im.wechat',
        text: `⚠️ ${t(CoworkErrorI18nKey.InputTooLong)}`,
        replyContext: { contextToken: 'ctx-ovf' },
      });

      expect(
        formatImTurnErrorReply(
          '[CONTEXT_WINDOW_EXCEEDED:compaction_failed] summarization failed',
        ),
      ).toBe(`⚠️ ${t(CoworkErrorI18nKey.ContextOverflowCompactionFailed)}`);
      expect(
        formatImTurnErrorReply(
          '[CONTEXT_WINDOW_EXCEEDED:still_too_large] Range of input length should be [1, 983616]',
        ),
      ).toBe(`⚠️ ${t(CoworkErrorI18nKey.ContextOverflowStillTooLarge)}`);
      expect(
        formatImTurnErrorReply('402 insufficient balance', ProviderName.LobsteraiServer),
      ).toBe(`⚠️ ${t(CoworkErrorI18nKey.ModelServiceUnavailable)}`);

      setLanguage('en');
      expect(
        formatImTurnErrorReply('[CONTEXT_WINDOW_EXCEEDED] Range of input length should be [1, 983616]'),
      ).toBe(`⚠️ ${t(CoworkErrorI18nKey.InputTooLong)}`);
    } finally {
      setLanguage(prevLang);
    }
  });

  test('transcribes Weixin voice-only inbound attachments and dispatches transcript to runtime', async () => {
    const transcribeVoice = vi.fn(async () => '帮我查一下明天的天气');
    const { handler, runtime, sendReply, pushMessage } = createFixture({ transcribeVoice });

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a1', type: 'assistant', content: '明天晴转多云，22度。' });
      runtime.emit('complete', sessionId);
    });

    const parsed = parseDshImInboundEvent({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Voice,
          dataBase64: Buffer.from('fake-silk').toString('base64'),
          encodeType: 6,
          sampleRate: 24_000,
          playtimeMs: 3200,
        },
      ],
      messageId: 'voice-1',
      replyContext: { contextToken: 'ctx-voice-1' },
    });
    expect(parsed).not.toBeNull();

    await handler.enqueue(parsed!);

    expect(transcribeVoice).toHaveBeenCalledWith({
      dataBase64: Buffer.from('fake-silk').toString('base64'),
      encodeType: 6,
      sampleRate: 24_000,
    });
    expect(runtime.startSession).toHaveBeenCalledWith('cowork-session-1', '帮我查一下明天的天气', {
      ...deliveryOptions, imSessionTitle: '[微信] 我的微信',
      agentId: 'main',
      workspaceRoot: '/tmp/workspace',
    });
    expect(sendReply).toHaveBeenCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '明天晴转多云，22度。',
      replyContext: { contextToken: 'ctx-voice-1' },
    });
  });

  test('replies with localized fallback notice when voice download or transcription fails', async () => {
    const transcribeVoice = vi.fn(async () => {
      throw new Error('ASR service unavailable');
    });
    const { handler, runtime, sendReply } = createFixture({ transcribeVoice });

    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [{ kind: DshImAttachmentKind.Voice, error: 'HTTP 403' }],
      messageId: 'voice-err-dl',
      replyContext: { contextToken: 'ctx-v-dl' },
    });

    expect(runtime.startSession).not.toHaveBeenCalled();
    expect(sendReply).toHaveBeenCalledTimes(1);
    expect(sendReply.mock.calls[0]?.[0]).toMatchObject({
      chatId: 'wx_user@im.wechat',
      replyContext: { contextToken: 'ctx-v-dl' },
    });
    expect(String((sendReply.mock.calls[0]?.[0] as { text?: string })?.text)).toMatch(/^⚠️ /);

    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Voice,
          dataBase64: Buffer.from('silk-bytes').toString('base64'),
          encodeType: 6,
        },
      ],
      messageId: 'voice-err-asr',
      replyContext: { contextToken: 'ctx-v-asr' },
    });

    expect(transcribeVoice).toHaveBeenCalledTimes(1);
    expect(runtime.startSession).not.toHaveBeenCalled();
    expect(sendReply).toHaveBeenCalledTimes(2);
    expect(String((sendReply.mock.calls[1]?.[0] as { text?: string })?.text)).toMatch(/^⚠️ /);
  });

  test('transcribes POPO voice attachments and dispatches transcript to runtime', async () => {
    const transcribeVoice = vi.fn(async () => '帮我整理今天的待办事项');
    const { handler, runtime, sendReply, pushMessage } = createFixture({ transcribeVoice });

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a1', type: 'assistant', content: '好的，已为你整理待办事项。' });
      runtime.emit('complete', sessionId);
    });

    const parsed = parseDshImInboundEvent({
      platform: 'popo',
      instanceId: 'popo-1',
      chatId: 'alice@corp.netease.com',
      senderId: 'alice@corp.netease.com',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Voice,
          dataBase64: Buffer.from('#!AMR\n\x04\x00\x00\x00', 'binary').toString('base64'),
        },
      ],
      messageId: 'popo-voice-1',
      replyContext: { replyToMessageId: 'popo-voice-1', senderId: 'alice@corp.netease.com', isGroup: false },
    });
    expect(parsed).not.toBeNull();

    await handler.enqueue(parsed!);

    expect(transcribeVoice).toHaveBeenCalledWith({
      dataBase64: Buffer.from('#!AMR\n\x04\x00\x00\x00', 'binary').toString('base64'),
      encodeType: undefined,
      sampleRate: undefined,
    });
    expect(runtime.startSession).toHaveBeenCalledWith(
      'cowork-session-1',
      '帮我整理今天的待办事项',
      expect.objectContaining({ imPlatform: 'popo' }),
    );
    expect(sendReply).toHaveBeenCalledWith(expect.objectContaining({
      platform: 'popo',
      instanceId: 'popo-1',
      chatId: 'alice@corp.netease.com',
      text: '好的，已为你整理待办事项。',
    }));
  });

  test('a Weixin ID-only quote includes the original local file in the prompt and desktop message', async () => {
    const { handler, imStore, runtime, pushMessage } = createFixture();
    const file = { localPath: '/workspace/notes.txt', name: 'notes.txt', mimeType: 'text/plain' };
    const key = 'a'.repeat(64);
    imStore.getWeixinQuotedFiles.mockReturnValue([file]);
    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a1', type: 'assistant', content: 'done' });
      runtime.emit('complete', sessionId);
    });
    const event = parseDshImInboundEvent({
      platform: 'weixin', chatId: 'peer', text: 'read this', quotedFileKeys: [key, 'invalid'],
    });
    expect(event).not.toBeNull();
    await handler.enqueue(event!);
    expect(imStore.getWeixinQuotedFiles).toHaveBeenCalledWith('cowork-session-1', [key]);
    expect(runtime.startSession).toHaveBeenCalledWith('cowork-session-1', expect.stringContaining(file.localPath),
      expect.objectContaining({ localMediaAttachments: [file] }));
  });

  test('forwards Weixin image-only attachments with persisted original localMediaAttachments and empty display text', async () => {
    const persistInboundImage = vi.fn(
      (sessionId: string, att: { name?: string }) =>
        `/Users/demo/Library/Application Support/LobsterAI/cowork-image-originals/${sessionId}/${att.name ?? 'img.png'}`,
    );
    const { handler, runtime, sendReply, pushMessage } = createFixture({ persistInboundImage });

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a1', type: 'assistant', content: '这是一张测试图片。' });
      runtime.emit('complete', sessionId);
    });

    const parsed = parseDshImInboundEvent({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Image,
          mimeType: 'image/png',
          dataBase64: 'iVBORw0KGgo=',
          sizeBytes: 8,
          name: 'weixin-image-1.png',
        },
      ],
      messageId: 'img-1',
      replyContext: { contextToken: 'ctx-img-1' },
    });
    expect(parsed).not.toBeNull();

    await handler.enqueue(parsed!);

    const expectedPath = '/Users/demo/Library/Application Support/LobsterAI/cowork-image-originals/cowork-session-1/weixin-image-1.png';
    expect(persistInboundImage).toHaveBeenCalledWith(
      'cowork-session-1',
      expect.objectContaining({
        name: 'weixin-image-1.png',
        mimeType: 'image/png',
        base64Data: 'iVBORw0KGgo=',
      }),
    );
    expect(runtime.startSession).toHaveBeenCalledWith(
      'cowork-session-1',
      expect.any(String),
      expect.objectContaining({
        agentId: 'main',
        workspaceRoot: '/tmp/workspace',
        userMessageContent: '',
        localMediaAttachments: [
          {
            localPath: expectedPath,
            mimeType: 'image/png',
            name: 'weixin-image-1.png',
          },
        ],
        imageAttachments: [
          {
            name: 'weixin-image-1.png',
            mimeType: 'image/png',
            base64Data: 'iVBORw0KGgo=',
            sizeBytes: 8,
            localPath: expectedPath,
          },
        ],
      }),
    );
    expect(sendReply).toHaveBeenCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '这是一张测试图片。',
      replyContext: { contextToken: 'ctx-img-1' },
    });

    // Follow-up text + quoted image reuses the session and preserves both user text and persisted image.
    runtime.continueSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a2', type: 'assistant', content: '图里是一只猫。' });
      runtime.emit('complete', sessionId);
    });

    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '这张图里有什么？',
      attachments: [
        {
          kind: DshImAttachmentKind.Image,
          mimeType: 'image/jpeg',
          dataBase64: '/9j/4AAQ',
          sizeBytes: 6,
          name: 'weixin-image-2.jpg',
        },
      ],
      messageId: 'img-2',
      replyContext: { contextToken: 'ctx-img-2' },
    });

    const expectedPath2 = '/Users/demo/Library/Application Support/LobsterAI/cowork-image-originals/cowork-session-1/weixin-image-2.jpg';
    expect(runtime.continueSession).toHaveBeenCalledWith(
      'cowork-session-1',
      '这张图里有什么？',
      expect.objectContaining({
        userMessageContent: '这张图里有什么？',
        localMediaAttachments: [
          {
            localPath: expectedPath2,
            mimeType: 'image/jpeg',
            name: 'weixin-image-2.jpg',
          },
        ],
      }),
    );
  });

  test('falls back to default prompt display text when image persistence fails for oversized image', async () => {
    const persistInboundImage = vi.fn(() => null);
    const { handler, runtime, pushMessage } = createFixture({ persistInboundImage });

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a1', type: 'assistant', content: '收到大图。' });
      runtime.emit('complete', sessionId);
    });

    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Image,
          mimeType: 'image/jpeg',
          dataBase64: 'A'.repeat(4),
          sizeBytes: 2 * 1024 * 1024,
          name: 'large.jpg',
        },
      ],
      messageId: 'img-large',
    });

    const callOptions = runtime.startSession.mock.calls[0]?.[2] as {
      userMessageContent?: string;
      localMediaAttachments?: unknown;
    };
    const modelPrompt = runtime.startSession.mock.calls[0]?.[1];
    expect(callOptions.localMediaAttachments).toBeUndefined();
    expect(callOptions.userMessageContent).toBe(modelPrompt);
  });

  test('coalesces two rapid Weixin images into a single turn with both original images', async () => {
    const persistInboundImage = vi.fn(
      (sessionId: string, att: { name?: string }) => `/tmp/originals/${sessionId}/${att.name ?? 'img.png'}`,
    );
    const { handler, runtime, sendReply, pushMessage } = createFixture({
      persistInboundImage,
      mediaCoalesceMs: 40,
    });

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a1', type: 'assistant', content: '这两张图分别是猫和狗。' });
      runtime.emit('complete', sessionId);
    });

    const p1 = handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Image,
          mimeType: 'image/png',
          dataBase64: 'iVBORw0KGgo=',
          sizeBytes: 8,
          name: 'weixin-image-1.png',
        },
      ],
      messageId: 'burst-img-1',
      replyContext: { contextToken: 'ctx-burst-1' },
    });

    const p2 = handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Image,
          mimeType: 'image/jpeg',
          dataBase64: '/9j/4AAQ',
          sizeBytes: 6,
          name: 'weixin-image-2.jpg',
        },
      ],
      messageId: 'burst-img-2',
      replyContext: { contextToken: 'ctx-burst-2' },
    });

    await Promise.all([p1, p2]);

    expect(runtime.startSession).toHaveBeenCalledTimes(1);
    expect(runtime.continueSession).not.toHaveBeenCalled();
    expect(runtime.startSession).toHaveBeenCalledWith(
      'cowork-session-1',
      expect.any(String),
      expect.objectContaining({
        userMessageContent: '',
        localMediaAttachments: [
          { localPath: '/tmp/originals/cowork-session-1/weixin-image-1.png', mimeType: 'image/png', name: 'weixin-image-1.png' },
          { localPath: '/tmp/originals/cowork-session-1/weixin-image-2.jpg', mimeType: 'image/jpeg', name: 'weixin-image-2.jpg' },
        ],
        imageAttachments: [
          expect.objectContaining({ name: 'weixin-image-1.png', mimeType: 'image/png' }),
          expect.objectContaining({ name: 'weixin-image-2.jpg', mimeType: 'image/jpeg' }),
        ],
      }),
    );
    expect(sendReply).toHaveBeenCalledTimes(1);
    expect(sendReply).toHaveBeenCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '这两张图分别是猫和狗。',
      replyContext: { contextToken: 'ctx-burst-2' },
    });
  });

  test('interrupts an in-flight turn immediately when a second image arrives mid-turn and suppresses the stale reply', async () => {
    const persistInboundImage = vi.fn(
      (sessionId: string, att: { name?: string }) => `/tmp/originals/${sessionId}/${att.name ?? 'img.png'}`,
    );
    const { handler, runtime, sendReply, pushMessage } = createFixture({
      persistInboundImage,
      mediaCoalesceMs: 0,
    });

    let turn1StartedResolve!: () => void;
    const turn1Started = new Promise<void>((resolve) => {
      turn1StartedResolve = resolve;
    });

    // Turn 1 stays in-flight (never emits complete on its own) until interrupted by stopSession.
    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a-stale', type: 'assistant', content: '第一张图的未完成回复' });
      runtime.emit('message', sessionId, { type: ImReplyMessageType.Assistant, content: '第一张图的未完成回复' });
      turn1StartedResolve();
    });

    runtime.continueSession.mockImplementationOnce(async (sessionId: string) => {
      pushMessage(sessionId, { id: 'a-final', type: 'assistant', content: '综合两张图的最终回复' });
      runtime.emit('complete', sessionId);
    });

    const p1 = handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Image,
          mimeType: 'image/png',
          dataBase64: 'iVBORw0KGgo=',
          sizeBytes: 8,
          name: 'weixin-image-1.png',
        },
      ],
      messageId: 'int-img-1',
      replyContext: { contextToken: 'ctx-int-1' },
    });

    await turn1Started;

    // Second image arrives while turn 1 is still running -> must interrupt turn 1 immediately.
    const p2 = handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '',
      attachments: [
        {
          kind: DshImAttachmentKind.Image,
          mimeType: 'image/jpeg',
          dataBase64: '/9j/4AAQ',
          sizeBytes: 6,
          name: 'weixin-image-2.jpg',
        },
      ],
      messageId: 'int-img-2',
      replyContext: { contextToken: 'ctx-int-2' },
    });

    await Promise.all([p1, p2]);

    expect(runtime.stopSession).toHaveBeenCalledTimes(1);
    expect(runtime.stopSession).toHaveBeenCalledWith('cowork-session-1');
    expect(runtime.startSession).toHaveBeenCalledTimes(1);
    expect(runtime.continueSession).toHaveBeenCalledTimes(1);
    expect(runtime.continueSession).toHaveBeenCalledWith(
      'cowork-session-1',
      expect.any(String),
      expect.objectContaining({
        userMessageContent: '',
        localMediaAttachments: [
          { localPath: '/tmp/originals/cowork-session-1/weixin-image-2.jpg', mimeType: 'image/jpeg', name: 'weixin-image-2.jpg' },
        ],
      }),
    );
    // Stale partial reply from turn 1 is suppressed; only turn 2's reply is sent.
    expect(sendReply).toHaveBeenCalledTimes(1);
    expect(sendReply).toHaveBeenCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'wx_user@im.wechat',
      text: '综合两张图的最终回复',
      replyContext: { contextToken: 'ctx-int-2' },
    });
  });

  test('names WeChat owner sessions "我的微信" and non-owner sessions with a short suffix', async () => {
    const ownerId = 'o9cq809ZEC25-4jLkdw3AHTKPE9c@im.wechat';
    const guestId = 'o9cq809ZEC25-otherUser99AB@im.wechat';
    const { handler, runtime, coworkStore, pushMessage } = createFixture({
      getWeixinOwnerUserId: () => ownerId,
    });

    runtime.startSession.mockImplementation(async (sessionId: string) => {
      pushMessage(sessionId, { id: `reply-${sessionId}`, type: 'assistant', content: 'ok' });
      runtime.emit('complete', sessionId);
    });

    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: ownerId,
      senderId: ownerId,
      text: '你好',
    });
    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: guestId,
      senderId: guestId,
      text: '你好',
    });

    expect(coworkStore.createSession).toHaveBeenNthCalledWith(
      1,
      '[微信] 我的微信',
      '/tmp/workspace',
      '',
      'auto',
      undefined,
      'main',
    );
    expect(coworkStore.createSession).toHaveBeenNthCalledWith(
      2,
      '[微信] 微信联系人 · 99AB',
      '/tmp/workspace',
      '',
      'auto',
      undefined,
      'main',
    );
    handler.dispose();
  });

  test('an omitted attachment cannot approve or interrupt another active turn', async () => {
    const { handler, runtime, sendReply } = createFixture();
    const event = { platform: RetainedImPlatform.Weixin, chatId: 'peer', senderId: 'peer' };
    runtime.startSession.mockImplementationOnce(async id => {
      runtime.emit('permissionRequest', id, {
        requestId: DSH_APPROVAL_REQUEST_ID_PREFIX + 'approval', toolName: 'bash', toolInput: { command: 'pwd' },
      });
    });
    const active = handler.enqueue({ ...event, text: 'start' });
    await vi.waitFor(() => expect(sendReply).toHaveBeenCalledOnce());
    for (const text of ['1', '/stop', '/new']) {
      await handler.enqueue({ ...event, text, messageId: text, attachmentLimitExceeded: true });
      expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ text: t('imAttachmentBatchTooLarge') }));
    }
    expect(runtime.respondToPermission).not.toHaveBeenCalled();
    expect(runtime.stopSession).not.toHaveBeenCalled();
    expect(runtime.continueSession).not.toHaveBeenCalled();
    handler.dispose();
    await active;
  });

  test('relays WeChat approval requests without interrupting the turn and refreshes contextToken for the final reply', async () => {
    const { handler, runtime, sendReply, pushMessage } = createFixture({
      approvalTimeoutMs: 30_000,
    });

    let approvalEmittedResolve!: () => void;
    const approvalEmitted = new Promise<void>((resolve) => {
      approvalEmittedResolve = resolve;
    });

    runtime.startSession.mockImplementationOnce(async (sessionId: string) => {
      runtime.emit('permissionRequest', sessionId, {
        requestId: `${DSH_APPROVAL_REQUEST_ID_PREFIX}req-1`,
        toolName: 'bash',
        toolInput: { command: 'rm -rf ./cache' },
      });
      approvalEmittedResolve();
    });

    runtime.respondToPermission.mockImplementationOnce(async (requestId: string) => {
      runtime.emit('permissionResolved', 'cowork-session-1', requestId);
      pushMessage('cowork-session-1', {
        id: 'final-after-approval',
        type: 'assistant',
        content: '缓存已清理完成。',
      });
      runtime.emit('complete', 'cowork-session-1');
    });

    const turnPromise = handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'o9cq809ZEC25-4jLkdw3AHTKPE9c@im.wechat',
      senderId: 'o9cq809ZEC25-4jLkdw3AHTKPE9c@im.wechat',
      text: '帮我清理缓存目录',
      messageId: 'wx-msg-1',
      replyContext: { contextToken: 'ctx-turn-1' },
    });

    await approvalEmitted;

    // User replies "1" in WeChat to allow the pending tool call.
    await handler.enqueue({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'o9cq809ZEC25-4jLkdw3AHTKPE9c@im.wechat',
      senderId: 'o9cq809ZEC25-4jLkdw3AHTKPE9c@im.wechat',
      text: '1',
      messageId: 'wx-msg-2',
      replyContext: { contextToken: 'ctx-approval-reply' },
    });

    await turnPromise;

    expect(runtime.stopSession).not.toHaveBeenCalled();
    expect(runtime.respondToPermission).toHaveBeenCalledWith(
      `${DSH_APPROVAL_REQUEST_ID_PREFIX}req-1`,
      { behavior: 'allow' },
    );
    expect(sendReply).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        chatId: 'o9cq809ZEC25-4jLkdw3AHTKPE9c@im.wechat',
        replyContext: { contextToken: 'ctx-turn-1' },
        text: expect.stringContaining('bash: rm -rf ./cache'),
      }),
    );
    expect(sendReply).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        text: '✅ 已允许本次操作，继续执行…',
        replyContext: { contextToken: 'ctx-approval-reply' },
      }),
    );
    expect(sendReply).toHaveBeenLastCalledWith({
      platform: 'weixin',
      instanceId: 'default',
      chatId: 'o9cq809ZEC25-4jLkdw3AHTKPE9c@im.wechat',
      text: '缓存已清理完成。',
      replyContext: { contextToken: 'ctx-approval-reply' },
    });
    handler.dispose();
  });

  test('supports /stop cancelling pending approval and /new <prompt> inheriting model across all IM platforms', async () => {
    const applyModelSelection = vi.fn();
    const setPermissionPreset = vi.fn();
    const { handler, runtime, coworkStore, imStore, sendReply, pushMessage } = createFixture({
      commandDeps: {
        listAvailableModels: async () => [
          {
            kind: ImModelEntryKind.Custom,
            ref: 'deepseek/deepseek-reasoner',
            label: 'DeepSeek Reasoner',
            providerLabel: 'deepseek',
          },
        ],
        resolveEffectiveModel: (session) => session?.modelOverride
          ? { ref: session.modelOverride, label: session.modelOverride, source: ImModelSourceKind.Session }
          : null,
        applyModelSelection: async (sessionId, entry) => {
          applyModelSelection(sessionId, entry.ref);
          coworkStore.updateSession(sessionId, { modelOverride: entry.ref });
          return { displayLabel: entry.label };
        },
        setPermissionPreset: async (preset, sessionId) => {
          setPermissionPreset(preset, sessionId);
          coworkStore.updateSession(sessionId, { permissionPreset: preset });
        },
      },
    });

    // 1. Switch model and permission on Feishu before starting a conversation.
    const feishuEvent = {
      platform: RetainedImPlatform.Feishu,
      instanceId: 'fs-1',
      chatId: 'oc_dm_1',
      senderId: 'ou_user_1',
      chatType: 'direct' as const,
    };
    await handler.enqueue({ ...feishuEvent, text: '/model 1', messageId: 'm-model' });
    expect(applyModelSelection).toHaveBeenCalledWith('cowork-session-1', 'deepseek/deepseek-reasoner');

    await handler.enqueue({ ...feishuEvent, text: '/permission 只读', messageId: 'm-perm' });
    expect(setPermissionPreset).toHaveBeenCalledWith(DshPermissionPreset.ReadOnly, 'cowork-session-1');

    // 2. Start a turn that pauses for approval, then cancel it with `/stop`.
    let resolveApprovalEmitted!: () => void;
    const approvalEmitted = new Promise<void>(resolve => { resolveApprovalEmitted = resolve; });
    runtime.continueSession.mockImplementationOnce(async (sessionId: string) => {
      runtime.emit('permissionRequest', sessionId, {
        requestId: `${DSH_APPROVAL_REQUEST_ID_PREFIX}stop-check`,
        toolName: 'bash',
        toolInput: { command: 'echo hi' },
      });
      resolveApprovalEmitted();
    });

    const blockedTurn = handler.enqueue({ ...feishuEvent, text: 'run something', messageId: 'm-run' });
    await approvalEmitted;

    await handler.enqueue({ ...feishuEvent, text: '/stop', messageId: 'm-stop' });
    await blockedTurn;

    expect(runtime.respondToPermission).toHaveBeenCalledWith(
      `${DSH_APPROVAL_REQUEST_ID_PREFIX}stop-check`,
      expect.objectContaining({ behavior: 'deny' }),
    );
    expect(runtime.stopSession).toHaveBeenCalledWith('cowork-session-1');
    expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: RetainedImPlatform.Feishu,
      text: t('imCommandStopRequested'),
    }));

    // 3. `/new <prompt>` resets context in place while keeping the same sidebar session, model & permission, and runs the prompt!
    coworkStore.updateSession('cowork-session-1', { claudeSessionId: 'dsh:prior-feishu' });
    runtime.continueSession.mockImplementationOnce(async (sessionId: string, prompt: string) => {
      pushMessage(sessionId, { id: 'a-new', type: 'assistant', content: `reply:${prompt}` });
      runtime.emit('complete', sessionId);
    });
    await handler.enqueue({ ...feishuEvent, text: '/new 帮我写测试', messageId: 'm-new-prompt' });

    const boundId = imStore.getSessionMapping('direct:oc_dm_1', 'feishu:fs-1' as Platform, 'main')?.coworkSessionId;
    expect(boundId).toBe('cowork-session-1');
    const kept = coworkStore.getSession('cowork-session-1');
    expect(kept?.claudeSessionId).toBeNull();
    expect(kept?.modelOverride).toBe('deepseek/deepseek-reasoner');
    expect(kept?.permissionPreset).toBe(DshPermissionPreset.ReadOnly);
    expect(kept?.messages.some(m => m.type === 'system' && m.metadata?.kind === CoworkSystemMessageKind.SessionReset)).toBe(true);
    expect(runtime.continueSession).toHaveBeenLastCalledWith(
      'cowork-session-1',
      '帮我写测试',
      expect.any(Object),
    );
    expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: RetainedImPlatform.Feishu,
      text: 'reply:帮我写测试',
    }));

    // 4. parseDshImInboundEvent preserves commandText, addressed, and botUsername metadata.
    expect(parseDshImInboundEvent({
      platform: 'telegram',
      instanceId: 'tg-1',
      chatId: '-1001',
      chatType: 'group',
      text: '[引用: hi]\n/status@MyBot',
      commandText: '/status@MyBot',
      addressed: true,
      botUsername: 'MyBot',
    })).toMatchObject({
      platform: 'telegram',
      commandText: '/status@MyBot',
      addressed: true,
      botUsername: 'MyBot',
    });

    handler.dispose();
  });

  test('prefers stopDesktopSession over stopSession for /stop and inbound interruption when available', async () => {
    const { handler, runtime, pushMessage } = createFixture();
    const stopDesktopSession = vi.fn(async (sessionId: string) => {
      runtime.emit('sessionStopped', sessionId);
      return true;
    });
    (runtime as unknown as { stopDesktopSession: typeof stopDesktopSession }).stopDesktopSession = stopDesktopSession;

    let releaseTurn1Started!: () => void;
    const turn1Started = new Promise<void>(resolve => { releaseTurn1Started = resolve; });
    runtime.startSession.mockImplementationOnce(async () => {
      releaseTurn1Started();
    });

    const baseEvent: DshImInboundEvent = {
      platform: RetainedImPlatform.DingTalk,
      instanceId: 'dt-1',
      chatId: 'chat-1',
      senderId: 'user-1',
      chatType: 'direct',
      text: 'start long task',
      messageId: 'm-1',
    };

    const turn1 = handler.enqueue(baseEvent);
    await turn1Started;

    await handler.enqueue({ ...baseEvent, text: '/stop', messageId: 'm-stop' });
    await turn1;

    expect(stopDesktopSession).toHaveBeenCalledExactlyOnceWith('cowork-session-1');
    expect(runtime.stopSession).not.toHaveBeenCalled();

    let releaseTurn2Started!: () => void;
    const turn2Started = new Promise<void>(resolve => { releaseTurn2Started = resolve; });
    runtime.continueSession
      .mockImplementationOnce(async () => {
        releaseTurn2Started();
      })
      .mockImplementationOnce(async (sessionId: string) => {
        pushMessage(sessionId, { id: 'a-cont', type: 'assistant', content: 'continued' });
        runtime.emit('complete', sessionId);
      });

    const turn2 = handler.enqueue({ ...baseEvent, text: 'task 2', messageId: 'm-2' });
    await turn2Started;
    runtime.emit('message', 'cowork-session-1', { id: 'partial', type: ImReplyMessageType.Assistant, content: '' });
    runtime.emit('messageUpdate', 'cowork-session-1', 'partial', 'working');

    const turn3 = handler.enqueue({ ...baseEvent, text: 'follow up', messageId: 'm-3' });
    await Promise.all([turn2, turn3]);

    expect(stopDesktopSession).toHaveBeenCalledTimes(2);
    expect(stopDesktopSession).toHaveBeenLastCalledWith('cowork-session-1');
    expect(runtime.stopSession).not.toHaveBeenCalled();

    handler.dispose();
  });

  test('resolves active IM origin schedule delivery during a live turn and injects generic schedule guidance', async () => {
    const { handler, runtime, sessions } = createFixture();

    // 1. Feishu topic group resolves exact topic route and injects schedule guidance.
    let releaseFeishu!: () => void;
    const feishuStarted = new Promise<void>(resolve => { releaseFeishu = resolve; });
    runtime.startSession.mockImplementationOnce(async () => { releaseFeishu(); });

    const feishuTurn = handler.enqueue({
      platform: RetainedImPlatform.Feishu,
      instanceId: 'feishu-bot-uuid',
      chatId: 'oc_TopicGroup',
      chatType: 'group',
      senderId: 'ou_alice',
      text: '每天早上 9 点提醒我',
      messageId: 'om_msg_1',
      replyContext: { threadId: 'omt_thread_1', rootMessageId: 'om_root_1' },
    });
    await feishuStarted;
    const [feishuSession] = sessions.values();
    expect(handler.resolveActiveImScheduleDelivery(feishuSession.id)).toEqual({
      platform: RetainedImPlatform.Feishu,
      chatType: 'group',
      isTopic: true,
      delivery: {
        mode: 'announce',
        channel: 'feishu',
        accountId: 'feishu-bot-uuid',
        to: 'oc_TopicGroup#__feishu_reply_to=om_root_1&__feishu_thread_id=omt_thread_1',
      },
    });
    expect(runtime.startSession).toHaveBeenLastCalledWith(
      feishuSession.id,
      expect.any(String),
      expect.objectContaining({
        imPlatform: RetainedImPlatform.Feishu,
        imDeliveryInstruction: expect.stringContaining('lobster_schedule'),
      }),
    );
    runtime.emit('complete', feishuSession.id);
    await feishuTurn;
    expect(handler.resolveActiveImScheduleDelivery(feishuSession.id)).toBeUndefined();

    // 2. QQ group preserves the `group:` prefix while active.
    let releaseQQ!: () => void;
    const qqStarted = new Promise<void>(resolve => { releaseQQ = resolve; });
    runtime.startSession.mockImplementationOnce(async () => { releaseQQ(); });
    const qqTurn = handler.enqueue({
      platform: RetainedImPlatform.QQ,
      instanceId: 'qq-bot-1',
      chatId: 'QQ_GROUP_OPENID',
      chatType: 'group',
      senderId: 'qq_user_1',
      text: '每小时巡检',
      messageId: 'qq-msg-1',
    });
    await qqStarted;
    const qqSession = [...sessions.values()][1];
    expect(handler.resolveActiveImScheduleDelivery(qqSession.id)).toEqual({
      platform: RetainedImPlatform.QQ,
      chatType: 'group',
      delivery: {
        mode: 'announce',
        channel: 'qqbot',
        accountId: 'qq-bot-1',
        to: 'group:QQ_GROUP_OPENID',
      },
    });
    runtime.emit('complete', qqSession.id);
    await qqTurn;
    expect(handler.resolveActiveImScheduleDelivery(qqSession.id)).toBeUndefined();

    handler.dispose();
  });
});
