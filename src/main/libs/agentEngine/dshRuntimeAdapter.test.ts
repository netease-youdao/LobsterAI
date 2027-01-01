import Database from 'better-sqlite3';
import { EventEmitter } from 'events';
import { describe, expect, test, vi } from 'vitest';

import {
  classifyErrorKey,
  ContextOverflowFailureCode,
  ContextOverflowRecoveryOutcome,
  CoworkErrorI18nKey,
} from '../../../common/coworkErrorClassify';
import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
  ModelReconnectStatus,
} from '../../../common/coworkSystemMessages';
import {
  BrowserAnnotationAnchorKind,
  BrowserAnnotationScreenshotStatus,
  type CoworkBrowserAnnotationMessageBatch,
} from '../../../shared/cowork/browserAnnotations';
import { CoworkSessionStatusValue, desktopRequestId } from '../../../shared/cowork/constants';
import { type CoworkGoal, CoworkGoalStatus } from '../../../shared/cowork/goal';
import { CoworkImageAttachmentRole } from '../../../shared/cowork/imageAttachments';
import { getCoworkLlmTrace, isValidLlmTraceId } from '../../../shared/cowork/llmTurnUsage';
import { CoworkMessageEditPhase } from '../../../shared/cowork/messageEdit';
import { MODEL_SERVER_ERROR } from '../../../shared/cowork/modelGateway';
import {
  type CoworkSelectedTextSnippet,
  CoworkSelectedTextSource,
} from '../../../shared/cowork/selectedText';
import { CoworkSteerRejectReason, CoworkSteerStatus } from '../../../shared/cowork/steer';
import {
  DSH_SESSION_ID_PREFIX,
  DshApprovalPermissionAction,
  DshDeliveryOutcome,
  DshOpsAction,
  DshPermissionPreset,
  DshProgressiveCapability,
  DshSessionIdleReason,
} from '../../../shared/dshEngine/hostConstants';
import { ImageEditOperation } from '../../../shared/imageEditing/types';
import { MediaSelectionMode } from '../../../shared/media/defaultPolicy';
import { ModelPresetId } from '../../../shared/modelPresets/constants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkMessage } from '../../coworkStore';
import { t } from '../../i18n';
import { MediaAttachmentKind } from '../../mediaGenerationReferences';
import { RemoteStore } from '../../remote/remoteStore';
import { CoworkMessageEditStore } from '../coworkMessageEditStore';
import { CoworkMessageVersionStore } from '../coworkMessageVersionStore';
import { inLocalGoalCommand } from '../dsh/dshGoalPrompt';
import { DshHostStoppingError } from '../dsh/dshHostManager';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from '../dsh/dshRemoteTurnEvidence';
import { DshChildEvent } from '../dsh/dshSubagentHistory';
import {
  DshRemoteError,
  type DshSessionControlFrame,
  DshSessionControlFrameType,
  type DshTypertClient,
  type DshWaterfallEvent,
  type DshWaterfallOutcome,
  DshWaterfallReceipt,
} from '../dsh/dshTypertClient';
import { LocalDshExcludedReason } from '../dsh/localDshSessionBindingStore';
import { getLlmUsageHeaders, hasLlmUsageContext } from '../llmUsageContext';
import { ContinuityCapsuleSource } from './coworkContinuityCapsule';
import {
  buildLazyContextBridgePrefix,
  type DshAdapterSessionRecord,
  type DshCoworkStorePort,
  DshGoalCommandKind,
  DshRuntimeAdapter,
  extractGoalFromDshPayload,
  extractGoalFromProjections,
  formatStoredDshSessionId,
  isDshBackedSessionId,
  resolveOfficeAgentPromptForTurn,
  resolveUnlockedCapabilitiesForTurn,
  sliceMessagesAfterLastReset,
  translateLobsterGoalCommandToDsh,
} from './dshRuntimeAdapter';
import { type CoworkContextUsage, CoworkRuntimeDiagnosticEvent } from './types';

function createInMemoryStore(initialSession: DshAdapterSessionRecord): {
  store: DshCoworkStorePort;
  session: DshAdapterSessionRecord;
  messages: CoworkMessage[];
} {
  const messages: CoworkMessage[] = [...(initialSession.messages ?? [])];
  const session: DshAdapterSessionRecord = { ...initialSession, messages };
  let msgSeq = 0;

  const store: DshCoworkStorePort = {
    runSessionTransaction: operation => operation(),
    getSession: (id) => (id === session.id ? session : null),
    getLatestUserMessage: (id) => (
      id === session.id
        ? [...messages].reverse().find((m) => m.type === 'user') ?? null
        : null
    ),
    addMessage: (_sid, msg, _timestamp, options) => {
      const created: CoworkMessage = {
        id: options?.id ?? `msg-${++msgSeq}`,
        type: msg.type,
        content: msg.content,
        timestamp: Date.now(),
        metadata: msg.metadata,
      };
      messages.push(created);
      return created;
    },
    updateMessageContent: (_sid, msgId, content, metadata) => {
      const target = messages.find((m) => m.id === msgId);
      if (target) {
        target.content = content;
        target.metadata = { ...(target.metadata ?? {}), ...(metadata ?? {}) };
      }
    },
    finalizeStreamingMessages: () => {
      const updated: CoworkMessage[] = [];
      for (const msg of messages) {
        if (msg.type === 'assistant' && msg.metadata?.isStreaming === true) {
          msg.metadata = { ...msg.metadata, isStreaming: false };
          updated.push({ ...msg, metadata: { ...msg.metadata } });
        }
      }
      return updated;
    },
    deleteMessage: (_sid, msgId) => {
      const idx = messages.findIndex((m) => m.id === msgId);
      if (idx === -1) return false;
      messages.splice(idx, 1);
      return true;
    },
    updateSession: (_sid, updates) => {
      if (updates.claudeSessionId !== undefined) session.claudeSessionId = updates.claudeSessionId;
      if (updates.modelOverride !== undefined) session.modelOverride = updates.modelOverride;
      if (updates.thinkingLevel !== undefined) session.thinkingLevel = updates.thinkingLevel;
      if (updates.goal !== undefined) session.goal = updates.goal;
      if (updates.permissionPreset !== undefined) session.permissionPreset = updates.permissionPreset;
    },
    getContinuityCapsule: () => ({
      version: 1,
      sessionId: session.id,
      revision: 1,
      updatedAt: Date.now(),
      lastSource: ContinuityCapsuleSource.PostRun,
      currentObjective: 'Migrate LobsterAI from OpenClaw to DSH',
      userConstraints: ['Keep user data safe'],
      decisions: ['Use App-Owned Profile'],
      completedFacts: ['Built DSH 0.2.2-rc.5 runtime'],
      recentActions: [],
      touchedFiles: [],
      keySymbols: [],
      verification: [],
      nextSteps: ['Verify adapter streaming'],
      recentFailures: [],
      activeCapabilities: [],
      openQuestions: [],
    }),
  };

  return { store, session, messages };
}

describe('dshRuntimeAdapter helpers', () => {
  test('distinguishes DSH-backed session IDs from legacy OpenClaw IDs', () => {
    expect(isDshBackedSessionId(`${DSH_SESSION_ID_PREFIX}abc`)).toBe(true);
    expect(isDshBackedSessionId('session-1234')).toBe(true);
    expect(isDshBackedSessionId('agent:main:cowork-123')).toBe(false);
    expect(isDshBackedSessionId(null)).toBe(false);
  });

  test('builds Lazy Context Bridge prefix from capsule and recent messages', () => {
    const prefix = buildLazyContextBridgePrefix(
      {
        version: 1,
        sessionId: 'cw-1',
        revision: 1,
        updatedAt: 1,
        lastSource: ContinuityCapsuleSource.PostRun,
        currentObjective: 'Ship v2 engine',
        userConstraints: [],
        decisions: [],
        completedFacts: [],
        recentActions: [],
        touchedFiles: [],
        keySymbols: [],
        verification: [],
        nextSteps: [],
        recentFailures: [],
        activeCapabilities: [],
        openQuestions: [],
      },
      [
        { id: 'm1', type: 'user', content: 'Hello OpenClaw', timestamp: 1 },
        { id: 'm2', type: 'assistant', content: 'Hi from legacy engine', timestamp: 2 },
      ],
    );
    expect(prefix).toContain('<previous_conversation_context>');
    expect(prefix).toContain('[历史会话近期对话]');
    expect(prefix).toContain('Ship v2 engine');
    expect(prefix).toContain('用户: Hello OpenClaw');
    expect(prefix).toContain('助手: Hi from legacy engine');
  });

  test('preserves both capsule summary and newest turns when Lazy Context Bridge exceeds max chars', () => {
    const longCapsule = {
      version: 1 as const,
      sessionId: 'cw-long',
      revision: 3,
      updatedAt: 1,
      lastSource: ContinuityCapsuleSource.PostRun,
      currentObjective: 'CORE-OBJECTIVE-MARKER: Ship reliable context compaction',
      recentUserRequests: Array.from({ length: 12 }, (_, i) => `User request #${i + 1}: ${'x'.repeat(200)}`),
      userConstraints: Array.from({ length: 8 }, (_, i) => `Constraint #${i + 1}: ${'c'.repeat(180)}`),
      decisions: Array.from({ length: 10 }, (_, i) => `Decision #${i + 1}: ${'d'.repeat(180)}`),
      completedFacts: Array.from({ length: 10 }, (_, i) => `Completed #${i + 1}: ${'f'.repeat(180)}`),
      recentActions: [],
      touchedFiles: [],
      keySymbols: [],
      verification: [],
      nextSteps: ['Verify E2E compaction'],
      recentFailures: [],
      activeCapabilities: [],
      openQuestions: [],
    };
    const longMessages: CoworkMessage[] = Array.from({ length: 8 }, (_, i) => ({
      id: `m-${i + 1}`,
      type: i % 2 === 0 ? 'user' : 'assistant',
      content: `TURN-MARKER-${i + 1} ${'m'.repeat(750)}`,
      timestamp: i + 1,
    }));

    const prefix = buildLazyContextBridgePrefix(longCapsule, longMessages);
    expect(prefix.length).toBeLessThanOrEqual(6_000);
    expect(prefix.startsWith('<previous_conversation_context>\n')).toBe(true);
    expect(prefix.endsWith('\n</previous_conversation_context>')).toBe(true);
    // Capsule objective MUST survive.
    expect(prefix).toContain('CORE-OBJECTIVE-MARKER: Ship reliable context compaction');
    // Newest user/assistant turns MUST survive instead of being sliced off the end.
    expect(prefix).toContain('[历史会话近期对话]');
    expect(prefix).toContain('TURN-MARKER-8');
    expect(prefix).toContain('TURN-MARKER-7');
    // Oldest turns are dropped first to stay within budget.
    expect(prefix).not.toContain('TURN-MARKER-1');

    // When legacy goal and todo/plan are also present, all sections survive within budget.
    const prefixWithGoalAndPlan = buildLazyContextBridgePrefix(
      longCapsule,
      [
        {
          id: 'todo-1',
          type: 'tool_use',
          content: 'TodoWrite',
          timestamp: 0,
          metadata: {
            toolName: 'TodoWrite',
            toolInput: {
              todos: [
                { content: 'LEGACY-PLAN-STEP-1', status: 'completed' },
                { content: 'LEGACY-PLAN-STEP-2', status: 'in_progress' },
              ],
            },
          },
        },
        ...longMessages,
      ],
      {
        id: 'goal-legacy-1',
        objective: 'LEGACY-GOAL-OBJECTIVE',
        status: CoworkGoalStatus.Active,
        createdAt: 1,
        updatedAt: 2,
        tokensUsed: 0,
      },
    );
    expect(prefixWithGoalAndPlan.length).toBeLessThanOrEqual(6_000);
    expect(prefixWithGoalAndPlan.endsWith('\n</previous_conversation_context>')).toBe(true);
    expect(prefixWithGoalAndPlan).toContain('LEGACY-GOAL-OBJECTIVE');
    expect(prefixWithGoalAndPlan).toContain('LEGACY-PLAN-STEP-2');
    expect(prefixWithGoalAndPlan).toContain('CORE-OBJECTIVE-MARKER: Ship reliable context compaction');
    expect(prefixWithGoalAndPlan).toContain('TURN-MARKER-8');
    expect(prefixWithGoalAndPlan).not.toContain('TURN-MARKER-1');
  });
});

describe('DshRuntimeAdapter', () => {
  test('resolves current bindings without loading history or falling back after unbinding', () => {
    const id = 'bound';
    const { store } = createInMemoryStore({ id, cwd: '/tmp/work', claudeSessionId: formatStoredDshSessionId('old') });
    const read = vi.spyOn(store, 'getSession');
    const adapter = new DshRuntimeAdapter({ store, hostManager: {
      start: async () => {}, isReady: () => true, getClient: () => { throw new Error('unexpected host access'); },
      bindSessionContext: async () => ({}),
      deleteSessionFiles: async () => ({}),
    } });
    expect(adapter.resolveExistingDshSessionId(id)).toBe('old');
    expect(read).toHaveBeenCalledWith(id, 0);
    read.mockClear();
    const binding = vi.fn<(sessionId: string) => string | null>()
      .mockReturnValueOnce(formatStoredDshSessionId('current'))
      .mockReturnValueOnce(null)
      .mockReturnValueOnce('legacy');
    store.getClaudeSessionId = binding;
    expect(adapter.resolveExistingDshSessionId(id)).toBe('current');
    expect(adapter.resolveExistingDshSessionId(id)).toBeNull();
    expect(adapter.resolveExistingDshSessionId(id)).toBeNull();
    expect(binding.mock.calls).toEqual([[id], [id], [id]]);
    expect(read).not.toHaveBeenCalled();
  });

  test('skips pruned history on follow while persisting and emitting a fresh tool result', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'prune', cwd: '/tmp/work', claudeSessionId: DSH_SESSION_ID_PREFIX + 'native',
    });
    const client = {
      promptSession: async () => ({ accepted: true }),
      onWaterfall: () => () => {},
      followSession: async function* () {
        yield { type: 'event', event: {
          type: DshChildEvent.ToolResult, seq: 10, surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 },
          sourceEventSeqs: [2], data: { callId: 'old', content: 'pruned' },
        } };
        yield { type: 'event', event: {
          type: DshChildEvent.ToolCall, seq: 11, data: { callId: 'live', name: 'read' },
        } };
        yield { type: 'event', event: {
          type: DshChildEvent.ToolResult, seq: 12, surfaceOp: 'append', data: { callId: 'live', content: 'original' },
        } };
        yield { type: 'event', event: { type: 'turn/end', seq: 13, data: { reason: { kind: 'completed' } } } };
      },
    } as unknown as DshTypertClient;
    const adapter = new DshRuntimeAdapter({ store, hostManager: {
      start: async () => {}, isReady: () => true, getClient: () => client, bindSessionContext: async () => ({}),
      deleteSessionFiles: async () => ({}),
    } });
    const emitted: CoworkMessage[] = [];
    adapter.on('message', (_id, message) => emitted.push(message));
    await adapter.continueSession('prune', 'continue');
    for (const rows of [messages, emitted]) {
      expect(rows.filter(row => row.type === 'tool_result').map(row => row.content)).toEqual(['original']);
    }
  });

  test('prepares and stores a desktop follow-up while discovery runs, then activates DSH once the baseline is ready', async () => {
    const { store, messages } = createInMemoryStore({ id: 'existing', cwd: '/tmp/work', claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' });
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const followSession = vi.fn(async function* () {
      yield { type: 'event', event: { type: 'turn/end', seq: 1, data: { reason: { kind: 'completed' } } } };
    });
    const client = { promptSession, followSession, onWaterfall: () => () => {} } as unknown as DshTypertClient;
    const bind = vi.fn(async () => ({}));
    const adapter = new DshRuntimeAdapter({ store, hostManager: {
      start: async () => {}, isReady: () => true, getClient: () => client, bindSessionContext: bind,
    } as unknown as ConstructorParameters<typeof DshRuntimeAdapter>[0]['hostManager'] });
    let release!: () => void;
    const fileBaseline = new Promise<void>(done => { release = done; });
    const id = '710503fe-80a0-416f-9e64-fa03a932a831';
    const run = adapter.continueSession('existing', 'follow-up', { requestId: desktopRequestId(id), fileBaseline });
    await vi.waitFor(() => expect(bind).toHaveBeenCalledOnce());
    expect(messages[0]).toMatchObject({ id, type: 'user', metadata: { requestId: desktopRequestId(id) } });
    expect(followSession).not.toHaveBeenCalled();
    expect(promptSession).not.toHaveBeenCalled();
    release();
    await run;
    expect(promptSession).toHaveBeenCalledOnce();
  });

  test.each([false, true])('keeps the stored follow-up recoverable when preparation or dispatch fails (reached native prompt=%s)', async reachedNative => {
    const { store, messages } = createInMemoryStore({ id: 'existing', cwd: '/tmp/work', claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' });
    const failure = new Error('Follow-up failed');
    const promptSession = vi.fn(async () => { throw failure; });
    const client = { promptSession, followSession: async function* () {
      yield { type: 'event', event: { type: 'turn/end', seq: 1, data: { reason: { kind: 'completed' } } } };
    }, onWaterfall: () => () => {} } as unknown as DshTypertClient;
    const bind = vi.fn(async () => ({}));
    const adapter = new DshRuntimeAdapter({ store, hostManager: {
      start: async () => {}, isReady: () => true, getClient: () => client, bindSessionContext: bind,
    } });
    adapter.on('error', () => {});
    let rejectBaseline!: (error: Error) => void;
    const fileBaseline = reachedNative ? undefined : new Promise<void>((_resolve, reject) => { rejectBaseline = reject; });
    const run = adapter.continueSession('existing', 'follow-up', { requestId: desktopRequestId('710503fe-80a0-416f-9e64-fa03a932a831'),
      submissionOwner: 'owner', fileBaseline });
    const rejected = expect(run).rejects.toThrow(failure.message);
    if (!reachedNative) {
      await vi.waitFor(() => expect(bind).toHaveBeenCalledOnce());
      rejectBaseline(failure);
    }
    await rejected;
    expect(promptSession).toHaveBeenCalledTimes(reachedNative ? 1 : 0);
    expect(messages[0].metadata?.dshDelivery).toBe(reachedNative ? DshDeliveryOutcome.Unconfirmed : DshDeliveryOutcome.Unsent);
  });

  test.each([
    ['lobsterai-server', 'deepseek-flash', 'lobsterai-server', '', true],
    ['lobsterai-server', 'deepseek-v4-pro', 'lobsterai-server', 'Partial answer', true],
    ['lobsterai-server', 'qwen4-max', 'lobsterai-server', 'Unchanged', false],
    ['custom', 'deepseek-flash', 'custom', 'Unchanged', false],
    ['lobsterai-server', 'deepseek-flash', null, '', true],
    ['custom', 'deepseek-flash', 'lobsterai-server', 'Unchanged', false],
  ] as const)('handles the native limit on %s/%s with initial provider %s', async (provider, model, initialProvider, text, showNotice) => {
    const { store, messages } = createInMemoryStore({ id: 'limit', cwd: '/tmp/work', messages: [] });
    const content = text ? [{ type: 'text', text }] : [{ type: 'reasoning', text: 'Thinking' }];
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const client = {
      createSession: async () => ({ sessionId: 'native-limit' }),
      selectModel: async () => ({}),
      promptSession,
      onWaterfall: () => () => {},
      followSession: async function* () {
        yield { type: 'event', event: { type: 'assistant/message', seq: 2, data: { message: { content, source: { provider, model } } } } };
        yield { type: 'event', event: { type: 'turn/end', seq: 3, data: { reason: { kind: 'max-tokens' } } } };
      },
    } as unknown as DshTypertClient;
    const adapter = new DshRuntimeAdapter({
      store, resolveModelSelection: () => initialProvider ? { provider: initialProvider, model } : null,
      hostManager: {
        start: async () => {}, isReady: () => true, getClient: () => client,
        bindSessionContext: async () => ({}), deleteSessionFiles: async () => ({}),
      },
    });
    const complete = vi.fn();
    const error = vi.fn();
    adapter.on('complete', complete);
    adapter.on('error', error);
    await adapter.startSession('limit', 'Write an answer');
    expect(complete).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
    expect(promptSession).toHaveBeenCalledOnce();
    expect(messages.filter(m => m.type === 'assistant').map(m => m.content)).toEqual([text || 'Thinking']);
    const notices = messages.filter(m => m.metadata?.kind === CoworkSystemMessageKind.OutputLimit);
    expect(notices).toHaveLength(showNotice ? 1 : 0);
    if (showNotice) expect(messages.at(-1)).toMatchObject({ type: 'system', content: expect.stringMatching(/\S/), metadata: { seq: 3 } });
  });

  test('keeps the parent stream open across a native yield until the child result has been summarized', async () => {
    const { store, messages } = createInMemoryStore({ id: 'parent', cwd: '/tmp/work', messages: [] });
    const childId = DSH_SESSION_ID_PREFIX + 'child';
    const events: Array<[string, Record<string, unknown>]> = [
      ['tool/call', { callId: 'call', name: 'subagent_fork', arguments: { prompt: 'write a report' } }],
      ['subagent/catalog', { childId: 'child', name: 'worker', childCreatedAt: 1 }],
      ['tool/result', { meta: { kind: 'activation', name: 'worker' }, message: { toolCallId: 'call', content: 'worker' } }],
      ['turn/end', { reason: { kind: 'completed' } }],
      ['user/message', { source: { kind: 'subagent-settled', senderSessionId: 'child', stopReason: 'completed' } }],
      ['assistant/message', { message: { content: [{ type: 'text', text: 'The report is ready' }] } }],
      ['turn/end', { reason: { kind: 'completed' } }],
    ];
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const client = {
      createSession: async () => ({ sessionId: 'native-parent' }),
      promptSession,
      onWaterfall: () => () => {},
      followSession: async function* () {
        for (const [seq, [type, data]] of events.entries()) yield { type: 'event', event: { type, data, seq } };
      },
    } as unknown as DshTypertClient;
    const sessions = { observeCatalog: () => childId, observeNotice: vi.fn(), getOwningSessionId: vi.fn(), setTask: vi.fn() };
    const adapter = new DshRuntimeAdapter({ store, subagentSessions: sessions, hostManager: {
      start: async () => {}, isReady: () => true, getClient: () => client, bindSessionContext: async () => ({}),
      deleteSessionFiles: async () => ({}),
    } });
    const complete = vi.fn();
    adapter.on('complete', complete);
    await adapter.startSession('parent', 'delegate');
    expect(promptSession).toHaveBeenCalledWith(expect.objectContaining({
      clientTimeZone: expect.any(String),
    }));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(sessions.setTask).toHaveBeenCalledWith('parent', childId, 'write a report');
    expect(messages.find(m => m.type === 'tool_result')?.metadata?.subagentRunId).toBe(childId);
    expect(messages.at(-1)?.content).toBe('The report is ready');
  });
  test('streams assistant deltas, tool calls, tool results, and resolves interactive approvals', async () => {
    const { store, session, messages } = createInMemoryStore({
      id: 'cw-1',
      cwd: '/tmp/work',
      agentId: 'main',
    });

    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    let capturedPromptContent: Array<{ type: string; text?: string }> = [];

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-sess-1' })),
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string }> }) => {
        capturedPromptContent = params.content;
        return { accepted: true };
      }),
      cancelSession: vi.fn(async () => ({ accepted: true })),
      forkSession: vi.fn(async () => ({ sessionId: 'dsh-fork-1' })),
      updateQueue: vi.fn(async () => ({ accepted: true })),
      getSessionProjections: vi.fn(async () => ({
        values: { tokenMeter: { usedTokens: 50_000, contextWindow: 200_000 } },
      })),
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => waterfallMap.delete(event);
      }),
      followSession: vi.fn(async function* () {
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'Thinking...' } } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: 'Hello ' } } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: 'world!' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 2 } } };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 2,
            data: {
              message: {
                role: 'assistant',
                content: [
                  { type: 'reasoning', text: 'Thinking...' },
                  { type: 'text', text: 'Hello world!' },
                ],
              },
            },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'tool/call',
            seq: 3,
            data: { callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'tool/result',
            seq: 4,
            data: { message: { callId: 'c1', content: [{ type: 'text', text: 'file.txt' }], isError: false } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 5, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const hostManager = {
      start: vi.fn(async () => undefined),
      isReady: vi.fn(() => true),
      getClient: vi.fn(() => fakeClient),
      bindSessionContext: vi.fn(async () => ({ ok: true })),
      deleteSessionFiles: vi.fn(async () => ({ ok: true })),
    };

    const adapter = new DshRuntimeAdapter({
      hostManager,
      store,
      resolveModelSelection: () => ({ provider: 'lobster-openai', model: 'gpt-5' }),
    });

    const events: string[] = [];
    adapter.on('complete', () => events.push('complete'));
    adapter.on('permissionRequest', (_sid, req) => {
      events.push(`perm:${req.toolName}`);
      adapter.respondToPermission(req.requestId, { behavior: 'allow' });
    });

    await adapter.startSession('cw-1', 'List files');

    expect(session.claudeSessionId).toBe(`${DSH_SESSION_ID_PREFIX}dsh-sess-1`);
    expect(capturedPromptContent).toEqual([{ type: 'text', text: 'List files' }]);
    expect(messages.map((m) => m.type)).toEqual(['user', 'assistant', 'assistant', 'tool_use', 'tool_result']);
    expect(messages[1].content).toBe('Thinking...');
    expect(messages[1].metadata?.isThinking).toBe(true);
    expect(messages[1].metadata?.isStreaming).toBe(false);
    expect(messages[2].content).toBe('Hello world!');
    expect(messages[2].metadata?.isThinking).toBeUndefined();
    expect(messages[2].metadata?.isStreaming).toBe(false);
    expect(messages[2].metadata).toMatchObject({ seq: 2, dshSessionId: session.claudeSessionId });
    expect(messages[3].metadata?.toolName).toBe('bash');
    expect(messages[4].content).toBe('file.txt');
    expect(events).toContain('complete');

    // Verify interactive approval waterfall round-trip
    const approvalHandler = waterfallMap.get('approval/request');
    expect(approvalHandler).toBeDefined();
    const outcome = await approvalHandler!({
      event: 'approval/request',
      eventId: 'ev-1',
      agentId: 'dsh-sess-1',
      request: { toolName: 'bash', reason: 'Run command' },
      signal: new AbortController().signal,
    });
    expect(outcome).toEqual({ kind: 'result', value: 'allowed-once' });
    expect(events).toContain('perm:bash');

    // Verify context usage projection & Option B fork/queue
    const usage = await adapter.getContextUsage('cw-1');
    expect(usage?.percent).toBe(25);
    const forked = await adapter.forkDshSession('cw-1', 4);
    expect(forked.storedSessionId).toBe(`${DSH_SESSION_ID_PREFIX}dsh-fork-1`);
    await adapter.updateQueuedMessage('cw-1', 'item-1', { kind: 'remove' });
    expect(fakeClient.updateQueue).toHaveBeenCalled();
  });

  test.each([
    { mobilePatch: false, title: 'Original task title', nativeTitle: 'Original task title' },
    { mobilePatch: true, title: 'Original task title', nativeTitle: 'Original task title' },
    { mobilePatch: false, title: '测'.repeat(40), nativeTitle: '测'.repeat(26) },
    { mobilePatch: false, title: '\u200b', nativeTitle: t('coworkDefaultSessionTitle') },
  ])('continues OpenClaw history with title "$title" (mobile model patch=$mobilePatch)', async ({ mobilePatch, title, nativeTitle }) => {
    const { store, session } = createInMemoryStore({
      id: 'cw-legacy',
      title,
      cwd: '/tmp/work',
      claudeSessionId: 'agent:main:legacy-openclaw',
      messages: [
        { id: 'old-1', type: 'user', content: 'Old request', timestamp: 1 },
        { id: 'old-2', type: 'assistant', content: 'Old reply', timestamp: 2 },
      ],
    });

    let sentText = '';
    const fakeClient = {
      callOps: vi.fn(async (action: string) => action === DshOpsAction.Health ? { remoteModelReceiptVersion: 1 } : { matched: true }),
      createSession: vi.fn(async () => ({ sessionId: 'dsh-new-99' })),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string }> }) => {
        sentText = params.content[0]?.text ?? '';
        return { accepted: true };
      }),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const db = new Database(':memory:');
    try {
      if (mobilePatch) {
        db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
          CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
        store.remote = new RemoteStore(db);
        store.remote.transaction(() => {
          db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Task', 'idle', 'main');
          store.remote!.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
          store.remote!.bindRemote(session.id, 'remote-session', 'device');
        });
        const before = vi.fn();
        await adapter.patchRemoteSession(session.id, { model: 'provider/model' }, before, 'selection', () => {});
        expect(session.claudeSessionId).toBe('agent:main:legacy-openclaw');
        expect(before).toHaveBeenCalledOnce();
        expect(await adapter.queryModelOperation(session.id, 'selection', before.mock.calls[0][0])).toBe(true);
      }
      await adapter.continueSession('cw-legacy', 'Continue where we left off');

      expect(session.claudeSessionId).toBe(`${DSH_SESSION_ID_PREFIX}dsh-new-99`);
      expect(bindSessionContext).toHaveBeenCalledWith(expect.objectContaining({
        sessionTitle: { desktopTitle: nativeTitle },
      }));
      expect(sentText).toContain('<previous_conversation_context>');
      expect(sentText).toContain('Migrate LobsterAI from OpenClaw to DSH');
      expect(sentText).toContain('Old request');
      expect(sentText).toContain('Continue where we left off');
      expect(fakeClient.createSession).toHaveBeenCalledOnce();
    } finally { db.close(); }
  });

  test('patchSession retries selectModel without reasoningEffort when model rejects effort level', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-switch',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-switch-1`,
    });

    const selectModel = vi.fn()
      .mockRejectedValueOnce(new Error('provider "lobsterai-server" model "yd-fast" does not support reasoning effort "high"'))
      .mockResolvedValueOnce({ selected: { provider: 'lobsterai-server', model: 'yd-fast' } });

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => ({ selectModel }) as unknown as DshTypertClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
      resolveModelSelection: (_sid, override) => {
        const [provider, model] = String(override || '').split('/');
        return provider && model ? { provider, model } : null;
      },
    });

    const patched = await adapter.patchSession('cw-switch', {
      model: 'lobsterai-server/yd-fast',
      thinkingLevel: 'high',
    });

    expect(selectModel).toHaveBeenNthCalledWith(1, {
      sessionId: 'dsh-switch-1',
      provider: 'lobsterai-server',
      model: 'yd-fast',
      reasoningEffort: 'high',
    });
    expect(selectModel).toHaveBeenNthCalledWith(2, {
      sessionId: 'dsh-switch-1',
      provider: 'lobsterai-server',
      model: 'yd-fast',
    });
    expect(patched).toEqual({
      modelOverride: 'lobsterai-server/yd-fast',
      resolvedModelRef: 'lobsterai-server/yd-fast',
      thinkingLevel: 'high',
    });
  });

  test('patchSession forwards thinkingLevel overrides and resets to 3-arg resolveModelSelection', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-think',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-think-1`,
      modelOverride: 'lobsterai-server/glm-5.3-flash-YoudaoInner',
      thinkingLevel: 'max',
    });

    const selectModel = vi.fn(async () => ({ selected: {} }));
    const resolveModelSelection = vi.fn((_sid: string, _override?: string | null, thinkingOverride?: string | null) => ({
      provider: 'lobsterai-server',
      model: 'glm-5.3-flash-YoudaoInner',
      reasoningEffort: thinkingOverride === null ? 'high' : (thinkingOverride || 'max'),
    }));

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => ({ selectModel }) as unknown as DshTypertClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
      resolveModelSelection,
    });

    await adapter.patchSession('cw-think', { thinkingLevel: 'off' });
    expect(resolveModelSelection).toHaveBeenNthCalledWith(1, 'cw-think', undefined, 'off');
    expect(selectModel).toHaveBeenNthCalledWith(1, {
      sessionId: 'dsh-think-1',
      provider: 'lobsterai-server',
      model: 'glm-5.3-flash-YoudaoInner',
      reasoningEffort: 'off',
    });

    await adapter.patchSession('cw-think', { thinkingLevel: null });
    expect(resolveModelSelection).toHaveBeenNthCalledWith(2, 'cw-think', undefined, null);
    expect(selectModel).toHaveBeenNthCalledWith(2, {
      sessionId: 'dsh-think-1',
      provider: 'lobsterai-server',
      model: 'glm-5.3-flash-YoudaoInner',
      reasoningEffort: 'high',
    });
  });

  test.each([false, true])('binds a fresh native context and trace (repeated scheduled run: %s)', async scheduled => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-fresh',
      ...(scheduled ? { scheduledTaskId: 'daily', claudeSessionId: `${DSH_SESSION_ID_PREFIX}native-previous` } : {}),
      userQuestionsDisabled: true,
      cwd: '/tmp/work',
      title: 'Fresh chat',
      messages: [
        ...(scheduled ? [{
          id: 'old-result', type: 'assistant' as const, content: 'Previous private result', timestamp: 1,
        }] : []),
        {
          id: 'u-1',
          type: 'user',
          content: 'Hello credits',
          timestamp: Date.now(),
          metadata: { skillIds: ['web-search'] },
        },
      ],
    });

    let capturedPrompt = '';
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-fresh-1' })),
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string }> }) => {
        capturedPrompt = params.content[0]?.text ?? '';
        return { accepted: true };
      }),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
      resolveModelSelection: () => ({ provider: 'lobsterai-server', model: 'yd-fast' }),
    });

    await adapter.startSession('cw-fresh', 'Hello credits', { skipInitialUserMessage: true });

    const openingMessage = messages.find(message => message.id === 'u-1')!;
    const llmTrace = getCoworkLlmTrace(openingMessage.metadata);
    expect(llmTrace).not.toBeNull();
    expect(isValidLlmTraceId(llmTrace!.traceId)).toBe(true);
    expect(openingMessage.metadata?.skillIds).toEqual(['web-search']);
    expect(fakeClient.createSession).toHaveBeenCalledOnce();
    expect(hasLlmUsageContext(llmTrace!.traceId)).toBe(true);
    expect(bindSessionContext).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'dsh-fresh-1',
      coworkSessionId: 'cw-fresh',
      traceId: llmTrace!.traceId,
      userQuestionsDisabled: true,
      scheduleFollowUpId: null,
    }));
    if (!scheduled) {
      expect(bindSessionContext).toHaveBeenCalledWith(expect.objectContaining({ sessionTitle: { desktopTitle: 'Fresh chat' } }));
    }
    // Fresh session must NOT inject a legacy OpenClaw context bridge.
    expect(capturedPrompt).toBe('Hello credits');
  });

  test('reuses thinking slot on assistant/attempt retry without ghost messages and skips empty rows on tool-only steps', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-retry',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-retry-1`,
    });

    const fakeClient = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        // Attempt 1: truncated reasoning-only stop -> settled as assistant/attempt (retry)
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'User asks about Vietnam. Fetch CN' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 55 } } };
        yield { type: 'event', event: { type: 'assistant/attempt', seq: 55, data: {} } };
        yield { type: 'event', event: { type: 'llm/retry', seq: 56, data: { retry: 1 } } };
        // Attempt 2: reasoning + tool call (no visible text in step 1)
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'Let me fetch VND rate.' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 58 } } };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 58,
            data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'Let me fetch VND rate.' }] } },
          },
        };
        yield { type: 'event', event: { type: 'tool/call', seq: 59, data: { callId: 'c-vnd', name: 'bash', arguments: '{"command":"curl"}' } } };
        yield { type: 'event', event: { type: 'tool/result', seq: 60, data: { message: { callId: 'c-vnd', content: [{ type: 'text', text: '3846 VND' }], isError: false } } } };
        // Step 2: final answer without thinking
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '越南使用越南盾（VND）。' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 61 } } };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 61,
            data: { message: { role: 'assistant', content: [{ type: 'text', text: '越南使用越南盾（VND）。' }] } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 62, data: { reason: { kind: 'completed' } } } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    await adapter.continueSession('cw-retry', '越南');

    expect(messages.map((m) => ({
      type: m.type,
      isThinking: Boolean(m.metadata?.isThinking),
      content: m.content,
    }))).toEqual([
      { type: 'user', isThinking: false, content: '越南' },
      { type: 'assistant', isThinking: true, content: 'Let me fetch VND rate.' },
      { type: 'tool_use', isThinking: false, content: 'bash' },
      { type: 'tool_result', isThinking: false, content: '3846 VND' },
      { type: 'assistant', isThinking: false, content: '越南使用越南盾（VND）。' },
    ]);
  });

  test('deletes unused retry thinking placeholder and emits error when turn/end reports failure', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-fail',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-fail-1`,
    });

    const fakeClient = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'Partial thought...' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 10 } } };
        yield {
          type: 'event',
          event: {
            type: 'turn/end',
            seq: 11,
            data: {
              reason: {
                kind: 'error',
                error: {
                  code: 'EMPTY_RESPONSE',
                  message: 'model "deepseek-flash" returned a completed response with no visible text or tool calls',
                },
              },
            },
          },
        };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const completed: string[] = [];
    const errors: string[] = [];
    adapter.on('complete', () => completed.push('complete'));
    adapter.on('error', (_sid, err) => errors.push(err));

    await adapter.continueSession('cw-fail', '越南');

    expect(completed).toEqual([]);
    expect(errors).toEqual(['model "deepseek-flash" returned a completed response with no visible text or tool calls']);
    // Failed attempt's placeholder thinking row must be deleted cleanly, while the turn failure is persisted.
    expect(messages.map((m) => m.type)).toEqual(['user', 'system']);
    expect(messages[1]).toMatchObject({
      type: 'system',
      content: '',
      metadata: {
        error: 'model "deepseek-flash" returned a completed response with no visible text or tool calls',
        errorDetail: {
          providerErrorType: 'EMPTY_RESPONSE',
        },
      },
    });
  });

  test('updates one gateway row and preserves status and retry count without resubmitting the turn', async () => {
    const { store, messages, session } = createInMemoryStore({
      id: 'cw-gateway',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-gateway`,
      modelOverride: 'custom_5/deepseek-v4.1-flash',
    });
    const failure = { code: MODEL_SERVER_ERROR, status: 502, message: '<html>internal gateway body</html>' };
    const client = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        for (let retry = 1; retry <= 5; retry++) {
          yield { type: 'assistant-stream', frame: { type: 'start' } };
          yield {
            type: 'event',
            event: { type: 'llm/retry', seq: retry * 2, data: { retryId: 'gateway-retry', retry, maxRetries: 5, delayMs: 1000, failure } },
          };
          yield {
            type: 'event',
            event: { type: 'llm/retry-started', seq: retry * 2 + 1, data: { retryId: 'gateway-retry', retry } },
          };
        }
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield {
          type: 'event',
          event: { type: 'turn/end', seq: 12, data: { reason: { kind: 'error', error: { ...failure, status: 504 } } } },
        };
      }),
    };
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => client as unknown as DshTypertClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });
    const errors: string[] = [];
    adapter.on('error', (_id, error) => errors.push(error));
    await adapter.continueSession(session.id, 'Run remaining steps');
    expect(client.promptSession).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([t('coworkGatewayExhausted', { code: '504', attempt: 5 })]);
    const rows = messages.filter(m => m.metadata?.kind === CoworkSystemMessageKind.ModelReconnect);
    expect(rows).toHaveLength(1);
    expect(rows[0].metadata).toMatchObject({ status: ModelReconnectStatus.Failed, attempt: 5, maxAttempts: 5, retryStarted: true, httpCode: '502' });
    expect(messages.filter(m => m.metadata?.error).map(m => m.metadata)).toMatchObject([{
      error: errors[0], dshTurnFailure: true, failureCode: MODEL_SERVER_ERROR,
      errorDetail: {
        provider: 'custom_5', model: 'deepseek-v4.1-flash', providerErrorType: MODEL_SERVER_ERROR,
        httpCode: '504', retryAttempts: '5',
      },
    }]);
    expect(JSON.stringify(messages)).not.toContain('internal gateway body');
  });

  test.each([undefined, 'text-delta', 'reasoning-delta', 'thinking-delta'])('keeps continuation after failed %s retries', async (deltaType) => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-reconnect-fail',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-reconnect-fail`,
      modelOverride: 'lobsterai-server/gpt-6.1-sol-hc-YoudaoInner',
    });

    const fakeClient = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        const failure = { code: 'TRANSPORT', message: 'terminated: other side closed (UND_ERR_SOCKET) QA-LOG-CANARY' };
        let seq = 20;
        for (let retry = 1; retry <= 3; retry++) {
          const data = { retry, maxRetries: 3, delayMs: 500 * 2 ** (retry - 1), failure };
          yield { type: 'event', event: { type: 'llm/retry', seq: seq++, data } };
          if (deltaType) {
            yield { type: 'assistant-stream', frame: { type: 'start' } };
            const chunk = { type: deltaType, index: 0, text: 'provisional content' };
            yield { type: 'assistant-stream', frame: { type: 'chunk', chunk } };
            const outcome = { kind: 'committed', eventType: 'assistant/attempt', seq };
            yield { type: 'assistant-stream', frame: { type: 'end', outcome } };
            yield { type: 'event', event: { type: 'assistant/attempt', seq: seq++, data: {} } };
          }
        }
        yield {
          type: 'event',
          event: {
            type: 'turn/end',
            seq,
            data: { reason: { kind: 'error', error: failure } },
          },
        };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const errors: string[] = [];
    const updates: Array<{ messageId: string; metadata?: Record<string, unknown> }> = [];
    adapter.on('error', (_sid, err) => errors.push(err));
    adapter.on('messageUpdate', (_sid, messageId, _content, metadata) => updates.push({ messageId, metadata }));

    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await adapter.continueSession('cw-reconnect-fail', '科普一下');
      expect(JSON.stringify(log.mock.calls)).not.toContain('QA-LOG-CANARY');
    } finally {
      log.mockRestore();
    }
    expect(messages.some((m) => m.type === 'assistant')).toBe(false);
    expect(updates.some((u) => u.metadata?.status === ModelReconnectStatus.Recovered)).toBe(false);

    const reconnectMessages = messages.filter(
      (m) => m.type === 'system' && m.metadata?.kind === CoworkSystemMessageKind.ModelReconnect,
    );
    expect(reconnectMessages).toHaveLength(1);
    expect(reconnectMessages[0].metadata).toMatchObject({
      kind: CoworkSystemMessageKind.ModelReconnect,
      status: 'failed',
      attempt: 3,
      maxAttempts: 3,
    });
    expect(updates.some((u) => u.metadata?.attempt === 2 && u.metadata?.status === 'retrying')).toBe(true);
    expect(updates.some((u) => u.metadata?.attempt === 3 && u.metadata?.status === 'failed')).toBe(true);

    const errorMessages = messages.filter((m) => m.type === 'system' && typeof m.metadata?.error === 'string');
    expect(errorMessages).toHaveLength(1);
    expect(errorMessages[0].metadata).toMatchObject({
      error: errors[0],
      modelStreamInterrupted: true,
      errorDetail: {
        provider: 'lobsterai-server',
        model: 'gpt-6.1-sol-hc-YoudaoInner',
        modelSource: 'lobsterai-plan',
        providerErrorType: 'TRANSPORT',
      },
    });
    expect((errorMessages[0].metadata?.errorDetail as { rawErrorMessage?: string })?.rawErrorMessage)
      .toContain('reconnectAttempts=3/3');
  });

  test('settles a single reconnect only after a later attempt commits', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-reconnect-ok',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-reconnect-ok`,
    });

    const fakeClient = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield {
          type: 'event',
          event: {
            type: 'llm/retry',
            seq: 30,
            data: {
              retry: 1,
              maxRetries: 3,
              delayMs: 500,
              failure: { code: 'TRANSPORT', message: 'terminated' },
            },
          },
        };
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'partial' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'abandoned' } } };
        const failure = { code: 'TRANSPORT', message: 'terminated' };
        yield { type: 'event', event: { type: 'llm/retry', seq: 31, data: { retry: 2, maxRetries: 3, failure } } };
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '恢复成功' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 32 } } };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 32,
            data: { message: { role: 'assistant', content: [{ type: 'text', text: '恢复成功' }] } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 33, data: { reason: { kind: 'completed' } } } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    await adapter.continueSession('cw-reconnect-ok', 'hello');

    const reconnectMessages = messages.filter(
      (m) => m.type === 'system' && m.metadata?.kind === CoworkSystemMessageKind.ModelReconnect,
    );
    expect(reconnectMessages).toHaveLength(1);
    expect(reconnectMessages[0].metadata).toMatchObject({
      kind: CoworkSystemMessageKind.ModelReconnect,
      status: ModelReconnectStatus.Recovered,
      attempt: 2,
      maxAttempts: 3,
    });
    expect(messages.some((m) => m.type === 'assistant' && m.content === '恢复成功')).toBe(true);
  });

  test('enriches approval requests with cached args and honors allow-session and full-access switch', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-approve',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-approve-1`,
    });

    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    const fakeClient = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => waterfallMap.delete(event);
      }),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: { reason: { kind: 'completed' } } } };
      }),
    } as unknown as DshTypertClient;

    const setPermissionPreset = vi.fn(async (preset: DshPermissionPreset, sessionId?: string) => ({ preset, appliedSessions: [sessionId] }));
    const onPermissionPresetChanged = vi.fn();

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
        setPermissionPreset,
        consumeApprovalCallContext: vi.fn((callId: string) => (
          callId === 'call-git-1'
            ? {
                toolName: 'bash',
                args: {
                  command: 'cd /Users/demo/repo && git push origin main',
                  description: 'Push committed branch to GitHub',
                },
                permissionPreset: DshPermissionPreset.WorkspaceWrite,
                recordedAt: Date.now(),
              }
            : null
        )),
      },
      store,
      onPermissionPresetChanged,
    });

    await adapter.continueSession('cw-approve', 'Push code');

    const capturedInputs: Array<Record<string, unknown>> = [];
    adapter.on('permissionRequest', (_sid, req) => {
      capturedInputs.push(req.toolInput);
      if (capturedInputs.length === 1) {
        adapter.respondToPermission(req.requestId, {
          behavior: 'allow',
          updatedPermissions: [
            { type: DshApprovalPermissionAction.AllowSession, scope: 'shell:git-push' },
          ],
        });
      } else {
        adapter.respondToPermission(req.requestId, {
          behavior: 'allow',
          updatedPermissions: [
            {
              type: DshApprovalPermissionAction.SetPermissionPreset,
              preset: DshPermissionPreset.FullAccess,
              global: true,
            },
          ],
        });
      }
    });

    const approvalHandler = waterfallMap.get('approval/request')!;
    const out1 = await approvalHandler({
      event: 'approval/request',
      eventId: 'ev-a1',
      agentId: 'dsh-approve-1',
      request: {
        toolName: 'bash',
        callId: 'call-git-1',
        reason: 'Potentially dangerous command requires confirmation (git-push): cd /Users/demo/repo && git push origin main',
      },
      signal: new AbortController().signal,
    });

    expect(out1).toEqual({ kind: 'result', value: 'allowed-once' });
    expect(capturedInputs[0].command).toBe('cd /Users/demo/repo && git push origin main');
    expect(capturedInputs[0].description).toBe('Push committed branch to GitHub');
    expect(capturedInputs[0].dangerLevel).toBe('caution');
    expect(capturedInputs[0].dangerReason).toBe('git-push');
    expect(capturedInputs[0].approvalScopeKey).toBe('shell:git-push');
    expect(
      adapter.isToolAllowedInSession({
        toolName: 'bash',
        args: { command: 'git push origin main' },
        sessionId: 'dsh-approve-1',
      }),
    ).toBe(true);

    const out2 = await approvalHandler({
      event: 'approval/request',
      eventId: 'ev-a2',
      agentId: 'dsh-approve-1',
      request: {
        toolName: 'bash',
        callId: 'call-other',
        reason: 'Needs access outside workspace',
      },
      signal: new AbortController().signal,
    });
    expect(out2).toEqual({ kind: 'result', value: 'allowed-once' });
    expect(setPermissionPreset).toHaveBeenCalledWith(DshPermissionPreset.FullAccess);
    expect(onPermissionPresetChanged).toHaveBeenCalledWith(DshPermissionPreset.FullAccess, undefined);
  });

  test('persists IM images, desktop image previews, and image-edit snapshots', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-im-img',
      cwd: '/tmp/work',
      agentId: 'main',
    });

    const promptPayloads: Array<Array<{ type: string; text?: string; mediaType?: string; data?: string }>> = [];
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-im-img-1' })),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string; mediaType?: string; data?: string }> }) => {
        promptPayloads.push(params.content);
        return { accepted: true };
      }),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const emitted: CoworkMessage[] = [];
    adapter.on('message', (_sid, msg) => emitted.push(msg));

    const localPath = '/Users/demo/Library/Application Support/LobsterAI/cowork-image-originals/sess/abc.png';
    await adapter.startSession('cw-im-img', '请查看这张图片。', {
      userMessageContent: '',
      imageAttachments: [
        {
          name: 'weixin-image-1.png',
          mimeType: 'image/png',
          base64Data: 'iVBORw0KGgo=',
          sizeBytes: 8,
          localPath,
        },
      ],
      localMediaAttachments: [
        {
          localPath,
          mimeType: 'image/png',
          name: 'weixin-image-1.png',
        },
      ],
    });

    // Persisted and emitted user message shows the original image without placeholder text.
    expect(messages).toHaveLength(1);
    expect(messages[0].type).toBe('user');
    expect(messages[0].content).toBe('');
    expect(messages[0].metadata?.localMediaAttachments).toEqual([
      { localPath, mimeType: 'image/png', name: 'weixin-image-1.png' },
    ]);
    expect(messages[0].metadata?.imageAttachmentPreviews).toBeUndefined();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].id).toBe(messages[0].id);

    // DSH model turn still receives the default prompt text and base64 image bytes.
    expect(promptPayloads[0]).toEqual([
      { type: 'text', text: '请查看这张图片。' },
      { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
    ]);

    // Follow-up continueSession with imageAttachments only (no localMediaAttachments) stores imageAttachmentPreviews.
    await adapter.continueSession('cw-im-img', '看看第二张', {
      imageAttachments: [
        {
          name: 'desktop.png',
          mimeType: 'image/png',
          base64Data: 'iVBORw0KGgo=',
          sizeBytes: 8,
        },
      ],
    });
    expect(messages).toHaveLength(2);
    expect(messages[1].content).toBe('看看第二张');
    expect(messages[1].metadata?.imageAttachmentPreviews).toEqual([
      expect.objectContaining({
        name: 'desktop.png',
        mimeType: 'image/png',
        base64Data: 'iVBORw0KGgo=',
        isPreview: true,
      }),
    ]);

    // Image edits must keep their source even when the chat model receives no image payload.
    const source = {
      id: 'original', rootId: 'original', sessionId: 'cw-im-img', title: 'cup.png',
      filePath: '/tmp/work/cup-edit-snapshot.png', width: 640, height: 480,
      operation: ImageEditOperation.Original, createdAt: 1,
    };
    await adapter.continueSession('cw-im-img', '@图片1 去背景', {
      mediaReferences: [{
        token: '@图片1', mediaType: MediaAttachmentKind.Image, index: 1, fileId: source.filePath,
        fileName: source.title, mimeType: 'image/png', localPath: source.filePath,
        imageEdit: { id: 'edit-1', source, operation: ImageEditOperation.RemoveBackground, regions: [], createdAt: 2 },
      }],
    });
    expect(messages[2].metadata?.imageEdits).toEqual([
      expect.objectContaining({ requestId: 'edit-1', source, operation: ImageEditOperation.RemoveBackground }),
    ]);
    expect(emitted[2].metadata?.imageEdits).toEqual(messages[2].metadata?.imageEdits);
  });

  test.each([false, true, undefined])('only forwards a stream error with a confirmed inactive request (hasActiveRun=%s)', async hasActiveRun => {
    const { store } = createInMemoryStore({ id: 'local', cwd: '/tmp/work', claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' });
    const message = 'terminated: other side closed (UND_ERR_SOCKET)';
    const client = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      async *followSession() {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {
          reason: { kind: 'error', error: { code: 'TRANSPORT', message } },
        } } };
      },
    };
    const adapter = new DshRuntimeAdapter({
      hostManager: { start: vi.fn(), isReady: () => true, getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(), deleteSessionFiles: vi.fn() }, store,
    });
    const evidence = vi.spyOn(DshRemoteTurnEvidence.prototype, 'query').mockResolvedValueOnce({
      status: DshRemoteTurnStatus.Failed, runId: 'request', sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION, hasActiveRun,
    });
    const terminal = vi.fn();
    const reconcile = vi.fn();
    adapter.on(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, reconcile);
    adapter.on('error', vi.fn());
    adapter.on('runTermination', terminal);
    try {
      await adapter.continueSession('local', 'hello', { requestId: 'request',
        localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() } });
      expect(evidence).toHaveBeenCalledWith('local', 'request', undefined, false, expect.any(Function));
      if (hasActiveRun === false) {
        expect(terminal).toHaveBeenCalledWith('local', 'request', DshRemoteTurnStatus.Failed, message);
        expect(reconcile).not.toHaveBeenCalled();
      } else {
        expect(terminal).not.toHaveBeenCalled();
        expect(reconcile).toHaveBeenCalledWith('local', 'request');
      }
    } finally {
      evidence.mockRestore();
    }
  });

  test('settles a local turn on confirmed cancellation while its follow stream is silent', async () => {
    const { store } = createInMemoryStore({ id: 'local', cwd: '/tmp/work', agentId: 'main' });
    const client = {
      createSession: vi.fn(async () => ({ sessionId: 'native' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      callOps: vi.fn(async () => ({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false })),
      cancelSession: vi.fn(),
      onWaterfall: vi.fn(() => () => undefined),
      async *followSession(_input: unknown, signal: AbortSignal) {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        yield* [];
      },
    };
    const adapter = new DshRuntimeAdapter({
      hostManager: { start: vi.fn(), isReady: () => true, getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(), deleteSessionFiles: vi.fn() }, store,
    });
    const stopped = vi.fn();
    const status = vi.fn();
    const update = vi.spyOn(store, 'updateSession');
    adapter.on('sessionStopped', stopped);
    adapter.on('sessionStatus', status);
    const turn = adapter.startSession('local', 'hello', { requestId: 'original' });
    await vi.waitFor(() => expect(client.promptSession).toHaveBeenCalledOnce());
    expect(await adapter.stopDesktopSession('local')).toBe(true);
    await turn;
    expect(client.callOps).toHaveBeenCalledWith(DshOpsAction.CancelDesktopTurn,
      { sessionId: 'native', requestId: 'original' }, expect.any(AbortSignal), expect.any(Function));
    expect(client.cancelSession).not.toHaveBeenCalled();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('local', { status: 'idle' });
    expect(status).toHaveBeenLastCalledWith('local', 'idle');
  });

  test('a stop during prompt admission settles only the original declined request', async () => {
    const { store } = createInMemoryStore({ id: 'local', cwd: '/tmp/work', agentId: 'main' });
    const reply = Promise.withResolvers<{ accepted: boolean }>();
    const client = {
      createSession: vi.fn(async () => ({ sessionId: 'native' })),
      promptSession: vi.fn(() => reply.promise),
      cancelSession: vi.fn(),
      onWaterfall: vi.fn(() => () => undefined),
      async *followSession(_input: unknown, signal: AbortSignal) {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        yield* [];
      },
    };
    const adapter = new DshRuntimeAdapter({
      hostManager: { start: vi.fn(), isReady: () => true, getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(), deleteSessionFiles: vi.fn() },
      store, getBaseInstructions: () => '',
    });
    const terminal = vi.fn();
    adapter.on('runTermination', terminal);
    const completion = adapter.startSession('local', 'hello', { requestId: 'original',
      localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() } });
    await vi.waitFor(() => expect(client.promptSession).toHaveBeenCalledOnce());
    adapter.stopSession('local');
    reply.resolve({ accepted: false });
    await completion;
    await vi.waitFor(() => expect(terminal).toHaveBeenCalledWith('local', 'original', 'failed'));
    expect(client.cancelSession).not.toHaveBeenCalled();
  });

  test('emits passive runTermination before sessionStopped when a turn without submission evidence ends aborted', async () => {
    const { store } = createInMemoryStore({ id: 'local', cwd: '/tmp/work', agentId: 'main' });
    const client = {
      createSession: vi.fn(async () => ({ sessionId: 'native' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      cancelSession: vi.fn(),
      onWaterfall: vi.fn(() => () => undefined),
      async *followSession() {
        yield {
          type: 'event',
          event: {
            seq: 1,
            type: 'turn/end',
            data: { turn: 1, reason: { kind: 'aborted' } },
          },
        };
      },
    };
    const adapter = new DshRuntimeAdapter({
      hostManager: { start: vi.fn(), isReady: () => true, getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(), deleteSessionFiles: vi.fn() },
      store, getBaseInstructions: () => '',
    });
    const events: string[] = [];
    adapter.on('runTermination', (id, requestId, status) => events.push(`runTermination:${id}:${requestId}:${status}`));
    adapter.on('sessionStopped', (id) => events.push(`sessionStopped:${id}`));

    await adapter.startSession('local', 'hello');

    expect(events).toEqual([
      'runTermination:local::cancelled',
      'sessionStopped:local',
    ]);
  });

  test('stopSession finalizes streaming message, awaits cancelSession before next prompt, and ignores stale aborted turn/end', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-interrupt',
      cwd: '/tmp/work',
      agentId: 'main',
    });

    const callOrder: string[] = [];
    let releaseCancel!: () => void;
    const cancelGate = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    let followInvocation = 0;

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-int-1' })),
      cancelSession: vi.fn(async () => {
        callOrder.push('cancel:start');
        await cancelGate;
        callOrder.push('cancel:done');
        return { accepted: true };
      }),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string }> }) => {
        callOrder.push(`prompt:${params.content[0]?.text ?? ''}`);
        return { accepted: true };
      }),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* (_req: unknown, signal?: AbortSignal) {
        followInvocation += 1;
        if (followInvocation === 1) {
          yield { type: 'assistant-stream', frame: { type: 'start' } };
          yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Partial...' } } };
          // Hold stream open until stopSession aborts it.
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
              return;
            }
            signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }
        // Second turn stream sees a trailing aborted turn/end from turn 1 before turn 2's actual output.
        yield { type: 'event', event: { type: 'turn/end', seq: 2, data: { reason: { kind: 'aborted' } } } };
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Final answer' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 3 } } };
        yield { type: 'event', event: { type: 'turn/end', seq: 4, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const completed: string[] = [];
    adapter.on('complete', (sid) => completed.push(sid));

    const turn1Promise = adapter.startSession('cw-interrupt', 'first');
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === 'assistant' && m.content === 'Partial...')).toBe(true);
    });

    adapter.stopSession('cw-interrupt');
    await turn1Promise;

    // Active streaming message from turn 1 must be finalized (no stuck spinner).
    const partialAssistant = messages.find((m) => m.type === 'assistant' && m.content === 'Partial...');
    expect(partialAssistant?.metadata?.isStreaming).toBe(false);

    // Kick off turn 2 immediately while cancelSession RPC is still in flight.
    const turn2Promise = adapter.continueSession('cw-interrupt', 'second');
    await Promise.resolve();
    expect(callOrder).toEqual(['prompt:first', 'cancel:start']);

    releaseCancel();
    await turn2Promise;

    expect(callOrder).toEqual(['prompt:first', 'cancel:start', 'cancel:done', 'prompt:second']);
    expect(completed).toEqual(['cw-interrupt']);
    expect(messages.some((m) => m.type === 'assistant' && m.content === 'Final answer')).toBe(true);
  });

  test('passes unlockedCapabilities only for explicitly selected messageSkillIds or browserAnnotations', async () => {
    expect(resolveUnlockedCapabilitiesForTurn({ messageSkillIds: ['docx', 'pptx', 'article-writer'] })).toEqual([
      DshProgressiveCapability.Word,
      DshProgressiveCapability.Ppt,
    ]);
    expect(resolveUnlockedCapabilitiesForTurn({ messageSkillIds: ['web-search'] })).toEqual([]);
    expect(resolveUnlockedCapabilitiesForTurn({
      browserAnnotations: [{ id: 'ann-1', pageUrl: 'https://example.com', pageTitle: 'Example', items: [] }],
    })).toEqual([DshProgressiveCapability.Browser]);

    const { store } = createInMemoryStore({
      id: 'cw-disclosure',
      title: 'Disclosure Test',
      cwd: '/tmp/ws',
      systemPrompt: '',
      executionMode: 'local',
      agentId: 'main',
      claudeSessionId: null,
      messages: [],
    });

    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-disc-1' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    // Turn 1: `skillIds` contains all enabled skills, but no explicit `messageSkillIds` -> must NOT pre-unlock.
    await adapter.startSession('cw-disclosure', '你好', {
      skillIds: ['docx', 'xlsx', 'pptx', 'web-search', 'computer-use'],
    });
    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ unlockedCapabilities: expect.anything() }),
    );

    // Turn 2: explicit `messageSkillIds: ['xlsx']` + `browserAnnotations` -> pre-unlocks excel & browser.
    await adapter.continueSession('cw-disclosure', '帮我整理表格', {
      skillIds: ['docx', 'xlsx', 'pptx'],
      messageSkillIds: ['xlsx'],
      browserAnnotations: [{ id: 'ann-2', pageUrl: 'https://example.com', pageTitle: 'Example', items: [] }],
    });
    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unlockedCapabilities: [
          DshProgressiveCapability.Excel,
          DshProgressiveCapability.Browser,
        ],
      }),
    );
  });

  test('tracks delegate_agent activation, updates target agentId, and awaits subagent-settled before finishing turn', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-delegate',
      cwd: '/tmp/work',
      agentId: 'translator',
    });

    const observeCatalog = vi.fn(() => 'dsh:child-blog-1');
    const observeNotice = vi.fn();
    const setTask = vi.fn();
    const setDelegatedAgent = vi.fn();

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-translator-1' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield {
          type: 'event',
          event: {
            type: 'tool/call',
            seq: 1,
            data: {
              callId: 'call-del-1',
              name: 'delegate_agent',
              arguments: JSON.stringify({
                agent_id: 'blog-publisher',
                description: '发布博客文章',
                prompt: '请发布 /tmp/work/article.md 到 Hugo 博客',
              }),
            },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'subagent/catalog',
            seq: 2,
            data: {
              childId: 'child-blog-1',
              childCreatedAt: 1000,
              name: 'blog-publisher',
              label: '发布博客文章',
              mode: 'continuable',
            },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'tool/result',
            seq: 3,
            data: {
              callId: 'call-del-1',
              content: 'delegated task to specialist agent "博客自动发布" (blog-publisher) as subagent blog-publisher',
              meta: {
                kind: 'activation',
                name: 'blog-publisher',
                childId: 'child-blog-1',
                agentId: 'blog-publisher',
              },
            },
          },
        };
        // Parent yields its first turn while the delegated specialist is still working.
        yield { type: 'event', event: { type: 'turn/end', seq: 4, data: {} } };
        // Specialist finishes and delivers subagent-settled notice back to parent.
        yield {
          type: 'event',
          event: {
            type: 'user/message',
            seq: 5,
            time: 2000,
            data: {
              source: {
                kind: 'subagent-settled',
                stopReason: 'completed',
                senderSessionId: 'child-blog-1',
              },
            },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 6,
            data: { message: { content: '博客自动发布已完成发布。' } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 7, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      subagentSessions: {
        observeCatalog,
        observeNotice,
        getOwningSessionId: vi.fn(),
        setTask,
        setDelegatedAgent,
      },
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    await adapter.startSession('cw-delegate', '把这篇文章通过博客自动发布 agent 发布到我的博客吧');

    expect(observeCatalog).toHaveBeenCalledTimes(1);
    expect(setTask).toHaveBeenCalledWith('cw-delegate', 'dsh:child-blog-1', '请发布 /tmp/work/article.md 到 Hugo 博客');
    expect(setDelegatedAgent).toHaveBeenCalledWith('cw-delegate', 'dsh:child-blog-1', 'blog-publisher');
    expect(observeNotice).toHaveBeenCalledTimes(1);
    expect(messages.some(m => m.type === 'assistant' && m.content === '博客自动发布已完成发布。')).toBe(true);
    const toolResult = messages.find(m => m.type === 'tool_result');
    expect(toolResult?.metadata?.subagentRunId).toBe('dsh:child-blog-1');
  });

  test('translates LobsterAI /goal syntax to DSH parseGoalCommand grammar for fresh, active, and complete goals', () => {
    const activeGoal: CoworkGoal = {
      id: 'goal-1',
      objective: 'Old goal',
      status: CoworkGoalStatus.Active,
      createdAt: 1000,
      updatedAt: 1000,
      tokensUsed: 0,
    };
    const completeGoal: CoworkGoal = {
      ...activeGoal,
      status: CoworkGoalStatus.Complete,
      completedAt: 2000,
    };

    expect(translateLobsterGoalCommandToDsh('/goal start Build a release checklist', null)).toEqual({
      kind: DshGoalCommandKind.Create,
      line: '/goal Build a release checklist',
      objective: 'Build a release checklist',
    });
    expect(translateLobsterGoalCommandToDsh('/goal set Ship v2', null)).toEqual({
      kind: DshGoalCommandKind.Create,
      line: '/goal Ship v2',
      objective: 'Ship v2',
    });
    expect(translateLobsterGoalCommandToDsh('/goal set Updated objective', activeGoal)).toEqual({
      kind: DshGoalCommandKind.Edit,
      line: '/goal edit Updated objective',
      objective: 'Updated objective',
    });
    expect(translateLobsterGoalCommandToDsh('/goal edit New goal after done', completeGoal)).toEqual({
      kind: DshGoalCommandKind.Create,
      line: '/goal New goal after done',
      objective: 'New goal after done',
    });
    expect(translateLobsterGoalCommandToDsh('/goal pause', activeGoal)).toEqual({
      kind: DshGoalCommandKind.Pause,
      line: '/goal pause',
    });
    expect(translateLobsterGoalCommandToDsh('/goal resume', activeGoal)).toEqual({
      kind: DshGoalCommandKind.Resume,
      line: '/goal resume',
    });
    expect(translateLobsterGoalCommandToDsh('/goal clear', activeGoal)).toEqual({
      kind: DshGoalCommandKind.Clear,
      line: '/goal clear',
    });
    expect(translateLobsterGoalCommandToDsh('/goal status', activeGoal)).toEqual({
      kind: DshGoalCommandKind.Show,
      line: '/goal',
    });
  });

  test('parses REAL DSH 0.2.2 nested goal projections and goal/change payloads (plus legacy flat fallback)', () => {
    const realDshProjection = {
      seq: 12,
      values: {
        goal: {
          goal: {
            id: 'goal-uuid-1',
            revision: 3,
            objective: 'Build a release checklist',
            phase: 'blocked',
            maxGoalRounds: 256,
            blockedReason: {
              code: 'missing-credentials',
              message: 'Need npm publish token',
            },
          },
          roundsStarted: 4,
          createdAt: 1700000000000,
          updatedAt: 1700000005000,
        },
      },
    };
    expect(extractGoalFromProjections(realDshProjection)).toEqual({
      id: 'goal-uuid-1',
      revision: 3,
      objective: 'Build a release checklist',
      status: CoworkGoalStatus.Blocked,
      maxGoalRounds: 256,
      blockedCode: 'missing-credentials',
      createdAt: 1700000000000,
      updatedAt: 1700000005000,
      blockedAt: 1700000005000,
      tokensUsed: 0,
      continuationTurns: 4,
      lastStatusNote: 'Need npm publish token',
    });

    expect(extractGoalFromDshPayload({
      kind: 'goal/change',
      version: 1,
      operation: 'clear',
      cleared: { id: 'goal-uuid-1', revision: 4 },
      clearedAt: 1700000009000,
    })).toBeNull();

    expect(extractGoalFromProjections({
      values: {
        goal: {
          id: 'legacy-flat-1',
          text: 'Legacy objective',
          status: 'paused',
          createdAt: 100,
          updatedAt: 200,
          tokensUsed: 55,
        },
      },
    })).toEqual({
      id: 'legacy-flat-1',
      objective: 'Legacy objective',
      status: CoworkGoalStatus.Paused,
      createdAt: 100,
      updatedAt: 200,
      pausedAt: 200,
      tokensUsed: 55,
    });
  });

  test('includes legacy session goal and latest todo/plan items in Lazy Context Bridge', () => {
    const legacyGoal: CoworkGoal = {
      id: 'g-old',
      objective: 'Complete release migration',
      status: CoworkGoalStatus.Paused,
      createdAt: 1000,
      updatedAt: 2000,
      tokensUsed: 0,
      lastStatusNote: 'Waiting for QA sign-off',
    };
    const prefix = buildLazyContextBridgePrefix(
      null,
      [
        { id: 'm1', type: 'user', content: 'Plan the release', timestamp: 1 },
        {
          id: 'm2',
          type: 'tool_use',
          content: 'TodoWrite',
          timestamp: 2,
          metadata: {
            toolName: 'TodoWrite',
            toolInput: {
              todos: [
                { content: 'Fix /goal routing', status: 'completed' },
                { content: 'Verify E2E with real DSH', status: 'in_progress' },
              ],
            },
          },
        },
      ],
      legacyGoal,
    );
    expect(prefix).toContain('[历史会话目标]');
    expect(prefix).toContain('Complete release migration');
    expect(prefix).toContain('Waiting for QA sign-off');
    expect(prefix).toContain('[历史任务清单/计划]');
    expect(prefix).toContain('[completed] Fix /goal routing');
    expect(prefix).toContain('[in_progress] Verify E2E with real DSH');
  });

  test.each(['create', 'bind', 'execute'] as const)('drops late Goal work after ownership changes during %s', async boundary => {
    const { store, session, messages } = createInMemoryStore({ id: 'goal', cwd: '/project',
      claudeSessionId: boundary === 'create' ? null : formatStoredDshSessionId('native') });
    let authorized = true;
    const check = () => { if (!authorized) throw new Error('account changed'); };
    const client = {
      createSession: vi.fn(async () => { authorized = false; return { sessionId: 'new-native' }; }),
      getSessionProjections: vi.fn(async () => null),
      onWaterfall: vi.fn(() => () => {}),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'assistant/message', seq: 2, data: { content: 'late reply' } } };
      }),
      executeCommand: vi.fn(async () => { authorized = false; return { result: { kind: 'success' } }; }),
    } as unknown as DshTypertClient;
    const bind = vi.fn(async () => { if (boundary === 'bind') authorized = false; return { ok: true }; });
    const adapter = new DshRuntimeAdapter({ store, hostManager: {
      start: vi.fn(), getClient: () => client, isReady: () => true, bindSessionContext: bind, deleteSessionFiles: vi.fn(),
    } });
    await expect(adapter.runGoalCommand(session.id, '/goal write tests', check)).rejects.toThrow('account changed');
    expect(client.executeCommand).toHaveBeenCalledTimes(boundary === 'execute' ? 1 : 0);
    expect(bind).toHaveBeenCalledTimes(boundary === 'create' ? 0 : 1);
    if (boundary === 'create') expect(session.claudeSessionId).toBeNull();
    expect(session.goal).toBeUndefined();
    expect(messages).toEqual([]);
  });

  test('routes runGoalCommand and startSession(/goal ...) via executeCommand, handles multi-round goal/change, and supports legacy sessions', async () => {
    const { store, session, messages } = createInMemoryStore({
      id: 'cw-goal-legacy',
      cwd: '/tmp/work',
      claudeSessionId: 'agent:main:legacy-openclaw',
      goal: {
        id: 'old-goal',
        objective: 'Legacy objective',
        status: CoworkGoalStatus.Paused,
        createdAt: 1000,
        updatedAt: 1000,
        tokensUsed: 0,
      },
      messages: [
        { id: 'u-old', type: 'user', content: 'Previous legacy turn', timestamp: 1 },
        {
          id: 't-old',
          type: 'tool_use',
          content: 'update_plan',
          timestamp: 2,
          metadata: {
            toolName: 'update_plan',
            toolInput: {
              explanation: 'Migration checklist',
              plan: [{ step: 'Run E2E tests', status: 'pending' }],
            },
          },
        },
      ],
    });

    const executeCommand = vi.fn(async () => ({
      commandId: 'cmd-1',
      result: { kind: 'success' as const, text: 'Goal created' },
    }));
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const clientEmitter = new EventEmitter();

    const fakeClient = Object.assign(clientEmitter, {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-goal-1' })),
      executeCommand,
      promptSession,
      getSessionProjections: vi.fn(async () => ({
        values: {
          goal: {
            goal: {
              id: 'goal-dsh-1',
              revision: 1,
              objective: 'Legacy objective',
              phase: 'active',
              maxGoalRounds: 256,
            },
            roundsStarted: 0,
            createdAt: 1000,
            updatedAt: 1000,
          },
        },
      })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield {
          type: 'event',
          event: {
            type: 'goal/change',
            seq: 1,
            data: {
              kind: 'goal/change',
              version: 1,
              operation: 'create',
              goal: {
                id: 'goal-dsh-1',
                revision: 1,
                objective: 'Legacy objective',
                phase: 'active',
                maxGoalRounds: 256,
              },
              roundsStarted: 0,
              createdAt: 1000,
              updatedAt: 1000,
            },
          },
        };
        // Round 1 completes while goal stays armed -> stream stays open for Round 2!
        yield { type: 'event', event: { type: 'turn/start', seq: 2, data: { turn: 1 } } };
        yield {
          type: 'event',
          event: {
            type: 'user/message',
            seq: 3,
            data: { source: { kind: 'goal', goalId: 'goal-dsh-1', revision: 1, round: 1 } },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 4,
            data: { turn: 1, message: { content: [{ type: 'text', text: 'Round 1 done' }] } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'stop' } } } };

        // Round 2 marks goal complete -> turn/end closes the follow stream cleanly!
        yield { type: 'event', event: { type: 'turn/start', seq: 6, data: { turn: 2 } } };
        yield {
          type: 'event',
          event: {
            type: 'user/message',
            seq: 7,
            data: { source: { kind: 'goal', goalId: 'goal-dsh-1', revision: 1, round: 2 } },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'goal/change',
            seq: 8,
            data: {
              kind: 'goal/change',
              version: 1,
              operation: 'complete',
              goal: {
                id: 'goal-dsh-1',
                revision: 2,
                objective: 'Legacy objective',
                phase: 'complete',
                maxGoalRounds: 256,
              },
              roundsStarted: 2,
              createdAt: 1000,
              updatedAt: 2000,
            },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 9,
            data: { turn: 2, message: { content: [{ type: 'text', text: 'Round 2 complete!' }] } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 10, data: { turn: 2, reason: { kind: 'stop' } } } };
      }),
    }) as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const goalEvents: Array<CoworkGoal | null> = [];
    const statuses: string[] = [];
    adapter.on('goalUpdate', (_sid, g) => goalEvents.push(g));
    adapter.on('sessionStatus', (_sid, st) => statuses.push(st));

    const resumed = await adapter.runGoalCommand('cw-goal-legacy', '/goal resume');
    expect(resumed.goal?.objective).toBe('Legacy objective');
    expect(executeCommand).toHaveBeenCalledWith({
      agentId: 'dsh-goal-1',
      line: '/goal Legacy objective',
      submittedAttachments: [],
    });
    expect(promptSession).not.toHaveBeenCalled();
    expect(bindSessionContext).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'dsh-goal-1',
      customSystemPrompt: expect.stringContaining('Run E2E tests'),
    }));

    await vi.waitFor(() => {
      expect(adapter.isSessionActive('cw-goal-legacy')).toBe(false);
    });
    expect(session.goal?.status).toBe(CoworkGoalStatus.Complete);
    expect(session.goal?.continuationTurns).toBe(2);
    expect(messages.some((m) => m.content === 'Round 1 done')).toBe(true);
    expect(messages.some((m) => m.content === 'Round 2 complete!')).toBe(true);
    expect(statuses.at(-1)).toBe('completed');
    expect(goalEvents.some((g) => g?.status === CoworkGoalStatus.Complete)).toBe(true);
  });

  test('always binds explicit customSystemPrompt so turning off Plan Mode clears previous turn prompt', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-plan-sticky',
      cwd: '/tmp/work',
      systemPrompt: '',
    });

    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-plan-1' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    await adapter.startSession('cw-plan-sticky', 'Plan first', {
      systemPrompt: '# Plan Mode\nDo not write files.',
    });
    expect(bindSessionContext).toHaveBeenNthCalledWith(1, expect.objectContaining({
      customSystemPrompt: '# Plan Mode\nDo not write files.',
    }));

    // Turn 2: Confirm & Execute turns off Plan Mode (`systemPrompt: ''`).
    await adapter.continueSession('cw-plan-sticky', 'Confirm & Execute', {
      systemPrompt: '',
    });
    expect(bindSessionContext).toHaveBeenNthCalledWith(2, expect.objectContaining({
      customSystemPrompt: '',
    }));
  });

  test('syncs native /plan before prompt, distinguishes ASK_CANCELLED vs ASK_ABORTED, hydrates cold sessions without getGoal, and broadcasts projection/activation updates', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-native-plan',
      cwd: '/tmp/work',
      systemPrompt: '',
    });

    const emitter = new EventEmitter();
    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    let pushControlFrame!: (frame: Record<string, unknown>) => void;
    let endControlStream!: () => void;
    const controlQueue: Array<Record<string, unknown>> = [];
    let controlWake: (() => void) | null = null;
    let controlDone = false;
    pushControlFrame = (frame) => {
      controlQueue.push(frame);
      controlWake?.();
      controlWake = null;
    };
    endControlStream = () => {
      controlDone = true;
      controlWake?.();
      controlWake = null;
    };

    const callOrder: string[] = [];
    const executeCommand = vi.fn(async (params: { line: string }) => {
      callOrder.push(`cmd:${params.line}`);
      return { commandId: 'cmd-p1', result: { kind: 'success' as const, text: 'Plan mode on.' } };
    });
    const promptSession = vi.fn(async () => {
      callOrder.push('prompt');
      return { accepted: true };
    });
    const getGoal = vi.fn(async () => ({
      id: 'goal-live',
      revision: 1,
      objective: 'Live goal',
      phase: 'active' as const,
      maxGoalRounds: 10,
      roundsStarted: 1,
      createdAt: 1,
      updatedAt: 1,
      activation: 'armed' as const,
    }));
    const getSessionProjections = vi.fn(async () => ({
      values: {
        plan: { active: true, pending: false },
        goal: {
          goal: { id: 'goal-cold', revision: 2, objective: 'Cold goal', phase: 'active', maxGoalRounds: 10 },
          roundsStarted: 2,
          createdAt: 1,
          updatedAt: 2,
        },
      },
    }));

    const fakeClient = Object.assign(emitter, {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-native-plan-1' })),
      executeCommand,
      promptSession,
      getGoal,
      getSessionProjections,
      isConnected: () => true,
      observeSessionControl: vi.fn(async function* () {
        while (!controlDone || controlQueue.length > 0) {
          const next = controlQueue.shift();
          if (next) {
            yield next;
            continue;
          }
          await new Promise<void>((resolve) => { controlWake = resolve; });
        }
      }),
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => { waterfallMap.delete(event); };
      }),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    }) as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const planEvents: Array<{ active: boolean; pending: boolean }> = [];
    const goalEvents: Array<CoworkGoal | null> = [];
    adapter.on('planUpdate', (_sid, p) => planEvents.push(p));
    adapter.on('goalUpdate', (_sid, g) => goalEvents.push(g));

    // Start session in native Plan Mode -> calls `/plan` before `promptSession`.
    await adapter.startSession('cw-native-plan', 'Design auth', {
      collaborationMode: 'plan',
    });
    expect(callOrder).toEqual(['cmd:/plan', 'prompt']);
    expect(planEvents.at(-1)).toEqual({ active: true, pending: false });

    // Cold session hydration does NOT call `getGoal` and marks activation `disarmed`.
    const hydrated = await adapter.hydrateSessionModes('cw-native-plan');
    expect(getGoal).not.toHaveBeenCalled();
    expect(hydrated.live).toBe(false);
    expect(hydrated.plan).toEqual({ active: true, pending: false });
    expect(hydrated.goal?.activation).toBe('disarmed');

    // Control stream projection updates plan & goal and marks session live; activation event updates outside active turn.
    pushControlFrame({
      type: 'projection',
      sessionId: 'dsh-native-plan-1',
      seq: 5,
      changes: [
        { key: 'plan', val: { active: true, pending: true } },
      ],
    });
    await vi.waitFor(() => {
      expect(planEvents.at(-1)).toEqual({ active: true, pending: true });
    });
    emitter.emit('remote:goal/activation-changed', {
      sessionId: 'dsh-native-plan-1',
      goal: { id: 'goal-cold', revision: 2, activation: 'armed' },
    });
    expect(goalEvents.at(-1)?.activation).toBe('armed');

    // User dismissing a local-only question returns ASK_CANCELLED; abort returns ASK_ABORTED.
    const questionHandler = waterfallMap.get('user-questions/request')!;
    const reqIds: string[] = [];
    adapter.on('permissionRequest', (_sid, req) => reqIds.push(req.requestId));

    const dismissPromise = questionHandler({
      event: 'user-questions/request',
      eventId: 'ev-dismiss',
      agentId: 'dsh-native-plan-1',
      request: {
        callId: 'call-dismiss',
        questions: [{ id: 'plan-review', question: 'Approve?', options: [{ label: 'Approve' }], intent: { kind: 'plan-review', approve: 'Approve' } }],
      },
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(reqIds.length).toBe(1));
    await adapter.respondToPermission(reqIds[0], { behavior: 'deny', message: 'User dismissed' });
    expect(await dismissPromise).toEqual({
      kind: 'rejected',
      error: expect.objectContaining({ name: 'UserQuestionError', code: 'ASK_CANCELLED' }),
    });

    const abortCtrl = new AbortController();
    const abortPromise = questionHandler({
      event: 'user-questions/request',
      eventId: 'ev-abort',
      agentId: 'dsh-native-plan-1',
      request: {
        callId: 'call-abort',
        questions: [{ id: 'plan-review', question: 'Approve?', options: [{ label: 'Approve' }] }],
      },
      signal: abortCtrl.signal,
    });
    await vi.waitFor(() => expect(reqIds.length).toBe(2));
    abortCtrl.abort();
    expect(await abortPromise).toEqual({
      kind: 'rejected',
      error: expect.objectContaining({ name: 'UserQuestionError', code: 'ASK_ABORTED' }),
    });

    // Remote turn rejects `/plan` prompts.
    await expect(adapter.continueSession('cw-native-plan', '/plan refactor', {
      requestId: 'req-remote-1',
      remoteTurn: {
        beforeDispatch: () => undefined,
        onAccepted: () => undefined,
        assertDelegate: () => undefined,
        allowedAgentIds: [],
      },
    })).rejects.toThrow('This command cannot be admitted as a remote prompt.');

    endControlStream();
  });

  test('submitSteer waits for user/message without splitting in-flight output and handles natural completion', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-steer',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-steer-1`,
    });

    let releaseAfterSteer!: () => void;
    const steerGate = new Promise<void>((resolve) => {
      releaseAfterSteer = resolve;
    });
    let followCount = 0;

    const promptSession = vi.fn(async () => ({ accepted: true }));
    const fakeClient = {
      promptSession,
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        followCount += 1;
        if (followCount === 1) {
          yield { type: 'assistant-stream', frame: { type: 'start' } };
          yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Before steer' } } };
          await steerGate;
          yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: ' and tail' } } };
          yield {
            type: 'event',
            event: {
              type: 'assistant/message',
              seq: 2,
              data: { message: { content: [{ type: 'text', text: 'Before steer and tail' }] } },
            },
          };
          yield { type: 'event', event: { type: 'user/message', seq: 3, data: { source: { kind: 'user', rpcId: 'steer-1' } } } };
          // Step 2 streams post-steer answer in a NEW assistant bubble below the steer message.
          yield { type: 'assistant-stream', frame: { type: 'start' } };
          yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'After steer' } } };
          yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 4 } } };
          yield { type: 'event', event: { type: 'turn/end', seq: 5, data: {} } };
          return;
        }
        // Second turn started by idle-turn steer fallback.
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Fallback reply' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 5 } } };
        yield { type: 'event', event: { type: 'turn/end', seq: 6, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const turn1 = adapter.continueSession('cw-steer', 'Initial question');
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === 'assistant' && m.content === 'Before steer')).toBe(true);
    });

    store.remote = { assertNoDeletionEffect: vi.fn(), activeDecisionRun: () => ({ runId: 'mobile' }),
      get: (key: string) => key.startsWith('runCommand:') ? 'phone-command' : null } as unknown as RemoteStore;
    await expect(adapter.submitSteer('cw-steer', 'competing input', 'other')).rejects.toThrow(t('coworkSessionCommandBusy'));
    expect(promptSession).toHaveBeenCalledTimes(1);
    store.remote = undefined;
    const content = { selectedTextSnippets: [{
      id: 'snippet', text: 'selected text', sourceType: CoworkSelectedTextSource.ArtifactWord,
      sourceId: 'doc', sourceTitle: 'test.docx', createdAt: 101,
    }], imageAttachments: [{ name: 'photo.png', mimeType: 'image/png', base64Data: 'YWJj' }] };
    const dispatch = { activeOnly: true, content, checkAccess: vi.fn(), submitContinuation: vi.fn() };
    const midSteer = await adapter.submitSteer('cw-steer', 'Change direction', 'steer-1', dispatch);
    expect(messages.map(row => row.type)).toEqual(['user', 'assistant']);
    expect(promptSession).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: 'steer', requestId: 'steer-1',
      content: [expect.objectContaining({ text: expect.stringContaining('selected text') }), expect.objectContaining({ data: 'YWJj' })],
    }), expect.any(Function));
    expect(dispatch.submitContinuation).not.toHaveBeenCalled();
    expect(midSteer).toEqual({
      success: true,
      status: CoworkSteerStatus.Accepted,
      clientSteerId: 'steer-1',
      awaitingStep: true,
    });
    releaseAfterSteer();
    await turn1;

    expect(messages.map((m) => ({
      type: m.type,
      content: m.content,
      isStreaming: m.metadata?.isStreaming,
    }))).toEqual([
      { type: 'user', content: 'Initial question', isStreaming: undefined },
      { type: 'assistant', content: 'Before steer and tail', isStreaming: false },
      { type: 'user', content: 'Change direction', isStreaming: undefined },
      { type: 'assistant', content: 'After steer', isStreaming: false },
    ]);

    expect(messages[2].metadata).toMatchObject({ steer: true, clientSteerId: 'steer-1',
      selectedTextSnippets: content.selectedTextSnippets, imageAttachmentPreviews: [expect.objectContaining({ name: 'photo.png' })] });
    expect((await adapter.submitSteer('cw-steer', 'late', 'late', dispatch)).success).toBe(false);
    expect(dispatch.submitContinuation).not.toHaveBeenCalled();
    // Idle-turn race: turn already finished before steer arrives -> falls back cleanly to continueSession.
    expect(adapter.isSessionActive('cw-steer')).toBe(false);
    const submitContinuation = vi.fn(async () => {});
    expect(await adapter.submitSteer('cw-steer', 'Desktop continuation', 'shared', { submitContinuation, checkAccess: vi.fn() }))
      .toMatchObject({ success: true, clientSteerId: 'shared' });
    expect(submitContinuation).toHaveBeenCalledOnce();
    const lateSteer = await adapter.submitSteer('cw-steer', 'Late steer', 'steer-2');
    expect(lateSteer).toEqual({
      success: true,
      status: CoworkSteerStatus.Accepted,
      clientSteerId: 'steer-2',
    });
    await vi.waitFor(() => {
      expect(adapter.isSessionActive('cw-steer')).toBe(false);
      expect(messages.some((m) => m.type === 'assistant' && m.content === 'Fallback reply')).toBe(true);
    });
    expect(promptSession).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: 'queue',
      requestId: 'steer-2',
    }));
  });

  test('ignores delayed interrupted assistant/message and aborted turn/end even after cancelSession RPC already resolved', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-queue-delayed-abort',
      cwd: '/tmp/work',
      agentId: 'main',
    });

    let followInvocation = 0;
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-q-race-1' })),
      // cancelSession acks immediately (clearing pendingCancels long before continueSession runs).
      cancelSession: vi.fn(async () => ({ accepted: true })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* (_req: unknown, signal?: AbortSignal) {
        followInvocation += 1;
        if (followInvocation === 1) {
          yield { type: 'event', event: { type: 'turn/start', seq: 1, data: { turn: 1 } } };
          yield { type: 'assistant-stream', frame: { type: 'start', turn: 1 } };
          yield { type: 'assistant-stream', frame: { type: 'chunk', turn: 1, chunk: { type: 'text-delta', index: 0, text: 'Turn 1 partial' } } };
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
              return;
            }
            signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }
        // Delayed Turn 1 interrupted assistant/message AND Turn 1 aborted turn/end arrive on Turn 2's stream!
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 2,
            data: { turn: 1, interrupted: true, message: { content: [{ type: 'text', text: 'Turn 1 partial' }] } },
          },
        };
        yield {
          type: 'event',
          event: {
            type: 'turn/end',
            seq: 3,
            data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
          },
        };
        // Then Turn 2 runs and completes cleanly!
        yield { type: 'event', event: { type: 'turn/start', seq: 4, data: { turn: 2 } } };
        yield { type: 'assistant-stream', frame: { type: 'start', turn: 2 } };
        yield { type: 'assistant-stream', frame: { type: 'chunk', turn: 2, chunk: { type: 'text-delta', index: 0, text: 'Turn 2 queued answer' } } };
        yield { type: 'assistant-stream', frame: { type: 'end', turn: 2, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 5 } } };
        yield { type: 'event', event: { type: 'turn/end', seq: 6, data: { turn: 2, reason: { kind: 'stop' } } } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const completed: string[] = [];
    adapter.on('complete', (sid) => completed.push(sid));

    const turn1Promise = adapter.startSession('cw-queue-delayed-abort', 'slow turn 1');
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === 'assistant' && m.content === 'Turn 1 partial')).toBe(true);
    });

    adapter.stopSession('cw-queue-delayed-abort');
    await turn1Promise;
    // Allow cancelSession promise microtask & finally() cleanup to delete pendingCancels!
    await new Promise((r) => setTimeout(r, 15));

    await adapter.continueSession('cw-queue-delayed-abort', 'urgent queued turn 2');

    expect(completed).toEqual(['cw-queue-delayed-abort']);
    expect(messages.filter((m) => m.type === 'assistant' && m.content === 'Turn 1 partial')).toHaveLength(1);
    expect(messages.some((m) => m.type === 'assistant' && m.content === 'Turn 2 queued answer')).toBe(true);
  });

  test('routes startSession(/goal ...) via executeCommand with attachments and exits cleanly when goal disarms between rounds', async () => {
    const { store, session } = createInMemoryStore({
      id: 'cw-start-goal',
      cwd: '/tmp/work',
      agentId: 'main',
    });

    const clientEmitter = new EventEmitter();
    const executeCommand = vi.fn(async () => ({
      commandId: 'cmd-start-1',
      result: { kind: 'success' as const, text: 'Goal created' },
    }));
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const fakeClient = Object.assign(clientEmitter, {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-start-goal-1' })),
      executeCommand,
      promptSession,
      getSessionProjections: vi.fn(async () => ({
        values: {
          goal: {
            goal: {
              id: 'goal-start-1',
              revision: 1,
              objective: 'Ship onboarding',
              phase: 'active',
              maxGoalRounds: 256,
            },
            roundsStarted: 0,
            createdAt: 1000,
            updatedAt: 1000,
          },
        },
      })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* (_req: unknown, signal?: AbortSignal) {
        yield { type: 'event', event: { type: 'turn/start', seq: 1, data: { turn: 1 } } };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 2,
            data: { turn: 1, message: { content: [{ type: 'text', text: 'Round 1 note' }] } },
          },
        };
        // Turn 1 ends while goal is still armed -> waits for next round or disarm.
        yield { type: 'event', event: { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'stop' } } } };
        // Simulate DSH disarming between rounds via forwarded remote event.
        queueMicrotask(() => {
          clientEmitter.emit('remote:goal/activation-changed', {
            sessionId: 'dsh-start-goal-1',
            goal: { id: 'goal-start-1', revision: 1, activation: 'disarmed' },
          });
        });
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }),
    }) as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const completed: string[] = [];
    adapter.on('complete', (sid) => completed.push(sid));

    adapter.on('sessionStatus', (id, status) => { if (status === 'running') expect(inLocalGoalCommand(id)).toBe(true); });
    adapter.on('complete', id => expect(inLocalGoalCommand(id)).toBe(true));
    await adapter.startSession('cw-start-goal', '/goal start Ship onboarding', {
      imageAttachments: [
        { name: 'mock.png', mimeType: 'image/png', base64Data: 'iVBORw0KGgo=', sizeBytes: 8 },
      ],
    });

    expect(promptSession).not.toHaveBeenCalled();
    expect(executeCommand).toHaveBeenCalledWith({
      agentId: 'dsh-start-goal-1',
      line: '/goal Ship onboarding',
      submittedAttachments: [
        { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'mock.png' },
      ],
    });
    expect(session.goal?.objective).toBe('Ship onboarding');
    expect(adapter.isSessionActive('cw-start-goal')).toBe(false);
    expect(completed).toEqual(['cw-start-goal']);
  });

  test('getContextUsage reads DSH contextPressure, tokenUsage, contextBreakdown, legacy tokenMeter, and respects contextWindowOverride', async () => {
    const { store, session } = createInMemoryStore({
      id: 'cw-usage',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-usage-1`,
    });

    const getSessionProjections = vi.fn();
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => ({ getSessionProjections }) as unknown as DshTypertClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    // 1. Real DSH 0.2.2 projection: prefers projectedTokens over pressureTokens (crucial post-compaction).
    getSessionProjections.mockResolvedValueOnce({
      asOfSeq: 14,
      values: {
        contextPressure: {
          pressureTokens: 96_000,
          projectedTokens: 32_000,
          contextWindow: 128_000,
        },
        tokenUsage: {
          uncachedInputTokens: 90_000,
          outputTokens: 4_000,
          cacheReadTokens: 6_000,
          cacheWriteTokens: 0,
        },
        contextBreakdown: {
          systemTokens: 1_200,
          toolsTokens: 3_400,
          messageTokens: 27_400,
        },
        modelSelection: {
          lastUsed: { provider: 'lobster-openai', model: 'gpt-5' },
          next: { provider: 'lobster-openai', model: 'gpt-5' },
        },
      },
    });
    const projected = await adapter.getContextUsage('cw-usage');
    expect(projected).toMatchObject({
      sessionId: 'cw-usage',
      sessionKey: 'dsh-usage-1',
      usedTokens: 32_000,
      contextTokens: 128_000,
      percent: 25,
      status: 'normal',
      model: 'lobster-openai/gpt-5',
    });

    // 2. Respects positive session.contextWindowOverride over DSH model contextWindow.
    session.contextWindowOverride = 40_000;
    getSessionProjections.mockResolvedValueOnce({
      asOfSeq: 15,
      values: {
        contextPressure: {
          pressureTokens: 32_000,
          contextWindow: 128_000,
        },
      },
    });
    const overridden = await adapter.getContextUsage('cw-usage');
    expect(overridden).toMatchObject({
      usedTokens: 32_000,
      contextTokens: 40_000,
      percent: 80,
      status: 'warning',
    });

    // 3. Falls back to contextBreakdown when provider usage hasn't been sampled yet.
    session.contextWindowOverride = null;
    getSessionProjections.mockResolvedValueOnce({
      asOfSeq: 4,
      values: {
        contextPressure: { contextWindow: 100_000 },
        tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        contextBreakdown: { systemTokens: 2_000, toolsTokens: 3_000, messageTokens: 5_000 },
      },
    });
    const fromBreakdown = await adapter.getContextUsage('cw-usage');
    expect(fromBreakdown).toMatchObject({
      usedTokens: 10_000,
      contextTokens: 100_000,
      percent: 10,
      status: 'normal',
    });

    // 4. Falls back to tokenUsage when neither contextPressure counts nor breakdown are present.
    getSessionProjections.mockResolvedValueOnce({
      asOfSeq: 6,
      values: {
        contextPressure: { contextWindow: 100_000 },
        tokenUsage: { uncachedInputTokens: 60_000, outputTokens: 500, cacheReadTokens: 32_000, cacheWriteTokens: 0 },
      },
    });
    const fromTokenUsage = await adapter.getContextUsage('cw-usage');
    expect(fromTokenUsage).toMatchObject({
      usedTokens: 92_000,
      contextTokens: 100_000,
      percent: 92,
      status: 'danger',
    });

    // 5. Returns null for empty/fresh projections with zero usage and no contextWindow.
    getSessionProjections.mockResolvedValueOnce({
      asOfSeq: 0,
      values: {
        contextPressure: {},
        tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        contextBreakdown: { systemTokens: 0, toolsTokens: 0, messageTokens: 0 },
      },
    });
    expect(await adapter.getContextUsage('cw-usage')).toBeNull();
  });

  test('getContextUsage passes a timeout AbortSignal and fails soft on timeout without loading messages', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store } = createInMemoryStore({
      id: 'cw-usage-timeout',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-usage-timeout`,
    });
    const getSessionSpy = vi.spyOn(store, 'getSession');
    const timeoutError = Object.assign(new Error('The operation was aborted due to timeout'), {
      name: 'TimeoutError',
    });
    const getSessionProjections = vi.fn(async (_id: string, signal?: AbortSignal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      throw timeoutError;
    });
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => ({ getSessionProjections }) as unknown as DshTypertClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    await expect(adapter.getContextUsage('cw-usage-timeout')).resolves.toBeNull();
    expect(getSessionSpy).toHaveBeenCalledWith('cw-usage-timeout', 0);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('context usage lookup timed out for session cw-usage-timeout'),
    );
    warnSpy.mockRestore();
  });

  test('compactContext invokes commands/execute /compact, distinguishes noop vs committed compaction, and persists notice', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-compact',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-compact-1`,
    });

    const executeCommand = vi.fn();
    const promptSession = vi.fn();
    const getSessionProjections = vi.fn(async () => ({
      asOfSeq: 20,
      values: {
        contextPressure: {
          pressureTokens: 80_000,
          projectedTokens: 16_000,
          contextWindow: 128_000,
        },
      },
    }));

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => ({
          executeCommand,
          promptSession,
          getSessionProjections,
          onWaterfall: vi.fn(() => () => undefined),
        }) as unknown as DshTypertClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const maintenanceEvents = vi.fn();
    const usageUpdates: CoworkContextUsage[] = [];
    const streamedMessages: CoworkMessage[] = [];
    adapter.on('contextMaintenance', maintenanceEvents);
    adapter.on('contextUsageUpdate', (_sid, usage) => usageUpdates.push(usage));
    adapter.on('message', (_sid, msg) => streamedMessages.push(msg));

    // Case 1: No compactable history yet (no sourceEventSeq).
    executeCommand.mockResolvedValueOnce({
      commandId: 'cmd-noop',
      result: { kind: 'success', text: 'No compactable history yet.' },
    });
    const noopRes = await adapter.compactContext('cw-compact', 1234);
    expect(executeCommand).toHaveBeenCalledWith({
      agentId: 'dsh-compact-1',
      line: '/compact',
    });
    expect(promptSession).not.toHaveBeenCalled();
    expect(noopRes.compacted).toBe(false);
    expect(noopRes.reason).toBe('No compactable history yet.');
    expect(noopRes.usage?.usedTokens).toBe(16_000);
    expect(messages).toHaveLength(0);
    const manualRequest = maintenanceEvents.mock.calls[0][2];
    expect(manualRequest).toEqual({ requestId: expect.any(String), startedAt: 1234 });
    expect(maintenanceEvents.mock.calls).toEqual([
      ['cw-compact', true, manualRequest],
      ['cw-compact', false, manualRequest],
    ]);

    // Case 2: Actual compaction committed (sourceEventSeq returned).
    executeCommand.mockResolvedValueOnce({
      commandId: 'cmd-ok',
      result: {
        kind: 'success',
        text: 'Compacted 6 history items (~64000 tokens).',
        sourceEventSeq: 18,
      },
    });
    const okRes = await adapter.compactContext('cw-compact');
    expect(okRes.compacted).toBe(true);
    expect(okRes.usage).toMatchObject({
      usedTokens: 16_000,
      contextTokens: 128_000,
      percent: 13,
      status: 'normal',
    });
    expect(usageUpdates).toHaveLength(2);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: 'system',
      content: '',
      metadata: {
        kind: CoworkSystemMessageKind.ContextCompaction,
        mode: ContextCompactionMode.Manual,
        status: ContextCompactionStatus.Completed,
        compacted: true,
        seq: 18,
        summary: 'Compacted 6 history items (~64000 tokens).',
      },
    });
    expect(streamedMessages).toHaveLength(1);

    // Case 3: Command returns error result -> throws and still clears contextMaintenance.
    executeCommand.mockResolvedValueOnce({
      commandId: 'cmd-err',
      result: {
        kind: 'error',
        text: 'Compaction is unavailable because this process has an active compaction, or the agent is not idle.',
      },
    });
    await expect(adapter.compactContext('cw-compact')).rejects.toThrow(/active compaction/i);
    expect(maintenanceEvents.mock.calls.map(([, active]) => active)).toEqual([true, false, true, false, true, false]);
    const requests = maintenanceEvents.mock.calls.map(([, , request]) => request);
    expect(requests[4]).toEqual(requests[5]);
    expect(new Set(requests.map(request => request.requestId)).size).toBe(3);
  });

  test('proactively emits contextUsageUpdate after assistant/message and persists ContextCompaction on auto compaction/end', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-auto-compact',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-auto-1`,
    });

    const getSessionProjections = vi.fn()
      .mockResolvedValueOnce({
        asOfSeq: 10,
        values: {
          contextPressure: { projectedTokens: 20_000, pressureTokens: 100_000, contextWindow: 128_000 },
        },
      })
      .mockResolvedValueOnce({
        asOfSeq: 12,
        values: {
          contextPressure: { projectedTokens: 24_000, pressureTokens: 23_500, contextWindow: 128_000 },
        },
      });

    const fakeClient = {
      promptSession: vi.fn(async () => ({ accepted: true })),
      getSessionProjections,
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'compaction/start', seq: 8, data: { compactionId: 'cmp-1', turn: 2 } } };
        yield { type: 'event', event: { type: 'compaction/end', seq: 10, data: { compactionId: 'cmp-1', turn: 2 } } };
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 12,
            data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Done after compaction.' }] } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 13, data: { reason: { kind: 'completed' } } } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const maintenance: boolean[] = [];
    const usages: CoworkContextUsage[] = [];
    adapter.on('contextMaintenance', (_sid, active) => maintenance.push(active));
    adapter.on('contextUsageUpdate', (_sid, usage) => usages.push(usage));

    await adapter.continueSession('cw-auto-compact', 'Keep going');

    expect(maintenance).toEqual([true, false]);
    expect(usages.map((u) => u.usedTokens)).toEqual([20_000, 24_000]);
    const compactionMsg = messages.find(
      (m) => m.type === 'system' && m.metadata?.kind === CoworkSystemMessageKind.ContextCompaction,
    );
    expect(compactionMsg).toBeDefined();
    expect(compactionMsg?.metadata).toMatchObject({
      kind: CoworkSystemMessageKind.ContextCompaction,
      mode: ContextCompactionMode.Auto,
      status: ContextCompactionStatus.Completed,
      compacted: true,
      compactionId: 'cmp-1',
      seq: 10,
    });
  });

  test('isolates per-session permission presets, persists to store, and survives reload without bleeding across sessions', async () => {
    const sessions = new Map<string, DshAdapterSessionRecord>([
      [
        'sess-a',
        {
          id: 'sess-a',
          cwd: '/tmp/a',
          claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-a`,
          permissionPreset: null,
        },
      ],
      [
        'sess-b',
        {
          id: 'sess-b',
          cwd: '/tmp/b',
          claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-b`,
          permissionPreset: null,
        },
      ],
    ]);
    const multiStore: DshCoworkStorePort = {
      runSessionTransaction: operation => operation(),
      getSession: (id) => sessions.get(id) ?? null,
      addMessage: (_sid, msg) => ({
        id: 'm1',
        type: msg.type,
        content: msg.content,
        timestamp: Date.now(),
        metadata: msg.metadata,
      }),
      updateMessageContent: () => undefined,
      updateSession: (id, updates) => {
        const s = sessions.get(id);
        if (!s) return;
        if (updates.claudeSessionId !== undefined) s.claudeSessionId = updates.claudeSessionId;
        if (updates.modelOverride !== undefined) s.modelOverride = updates.modelOverride;
        if (updates.permissionPreset !== undefined) s.permissionPreset = updates.permissionPreset;
      },
    };

    const setPermissionPreset = vi.fn(async (preset: DshPermissionPreset, sessionId?: string) => ({ preset, appliedSessions: [sessionId] }));
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: { reason: { kind: 'completed' } } } };
      }),
    } as unknown as DshTypertClient;

    let defaultPreset: DshPermissionPreset = DshPermissionPreset.WorkspaceWrite;
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
        setPermissionPreset,
      },
      store: multiStore,
      resolveDefaultPermissionPreset: () => defaultPreset,
    });

    sessions.set('unbound', { id: 'unbound', cwd: '/tmp/unbound', claudeSessionId: null, permissionPreset: null });
    await expect(adapter.setSessionPermissionPreset(DshPermissionPreset.FullAccess, 'unbound', () => {}, true))
      .rejects.toThrow();
    expect(sessions.get('unbound')?.permissionPreset).toBeNull();
    expect(setPermissionPreset).not.toHaveBeenCalled();

    // Switch Session A to FullAccess — must ONLY update Session A and NOT bleed to Session B or global default.
    await adapter.setSessionPermissionPreset(DshPermissionPreset.FullAccess, 'sess-a');
    expect(setPermissionPreset).toHaveBeenCalledWith(DshPermissionPreset.FullAccess, 'dsh-a', expect.any(Function));
    expect(sessions.get('sess-a')?.permissionPreset).toBe(DshPermissionPreset.FullAccess);
    expect(sessions.get('sess-b')?.permissionPreset).toBeNull();
    expect(adapter.getEffectivePermissionPreset('sess-a')).toBe(DshPermissionPreset.FullAccess);
    expect(adapter.getEffectivePermissionPreset('sess-b')).toBe(DshPermissionPreset.WorkspaceWrite);

    // Changing global default must NOT wipe Session A's explicit override.
    defaultPreset = DshPermissionPreset.ReadOnly;
    await adapter.setSessionPermissionPreset(DshPermissionPreset.ReadOnly);
    expect(adapter.getEffectivePermissionPreset('sess-a')).toBe(DshPermissionPreset.FullAccess);
    expect(adapter.getEffectivePermissionPreset('sess-b')).toBe(DshPermissionPreset.ReadOnly);

    // Simulate app reload with a fresh DshRuntimeAdapter reading from the same persisted store.
    const reloadedAdapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
        setPermissionPreset,
      },
      store: multiStore,
      resolveDefaultPermissionPreset: () => defaultPreset,
    });
    expect(reloadedAdapter.getEffectivePermissionPreset('sess-a')).toBe(DshPermissionPreset.FullAccess);
    expect(reloadedAdapter.getEffectivePermissionPreset('sess-b')).toBe(DshPermissionPreset.ReadOnly);

    await reloadedAdapter.continueSession('sess-a', 'Run turn after reload');
    expect(bindSessionContext).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'dsh-a',
        permissionPreset: DshPermissionPreset.FullAccess,
        permissionPresetExplicit: true,
      }),
    );
  });

  test('awaits session-scoped setSessionPermissionPreset before resolving pending approval to avoid parallel tool race', async () => {
    const { store, session } = createInMemoryStore({
      id: 'cw-race',
      cwd: '/tmp/race',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-race-1`,
    });

    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    const fakeClient = {
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => waterfallMap.delete(event);
      }),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: { reason: { kind: 'completed' } } } };
      }),
    } as unknown as DshTypertClient;

    let releaseHostPreset!: () => void;
    const hostPresetDeferred = new Promise<Record<string, unknown>>((resolve) => {
      releaseHostPreset = () => resolve({ preset: DshPermissionPreset.FullAccess, appliedSessions: ['dsh-race-1'] });
    });
    const setPermissionPreset = vi.fn(() => hostPresetDeferred);
    const onPermissionPresetChanged = vi.fn();

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
        setPermissionPreset,
      },
      store,
      onPermissionPresetChanged,
    });

    await adapter.continueSession('cw-race', 'Trigger approval');

    let capturedRequestId = '';
    adapter.on('permissionRequest', (_sid, req) => {
      capturedRequestId = req.requestId;
    });

    const approvalHandler = waterfallMap.get('approval/request')!;
    let settledOutcome: DshWaterfallOutcome | null = null;
    const approvalPromise = approvalHandler({
      event: 'approval/request',
      eventId: 'ev-race-1',
      agentId: 'dsh-race-1',
      request: { toolName: 'bash', callId: 'call-race-1', reason: 'Confirm rm' },
      signal: new AbortController().signal,
    }).then((out) => {
      settledOutcome = out;
      return out;
    });

    const respondPromise = adapter.respondToPermission(capturedRequestId, {
      behavior: 'allow',
      updatedPermissions: [
        {
          type: DshApprovalPermissionAction.SetPermissionPreset,
          preset: DshPermissionPreset.FullAccess,
          sessionId: 'cw-race',
        },
      ],
    });

    // Yield microtasks: pending approval MUST NOT resolve while host setPermissionPreset is still in flight.
    await Promise.resolve();
    await Promise.resolve();
    expect(setPermissionPreset).toHaveBeenCalledWith(DshPermissionPreset.FullAccess, 'dsh-race-1', expect.any(Function));
    expect(settledOutcome).toBeNull();

    // Once host preset RPC finishes, respondToPermission resolves the pending approval and persists session preset.
    releaseHostPreset();
    await respondPromise;
    expect(await approvalPromise).toEqual({ kind: 'result', value: 'allowed-once' });
    expect(session.permissionPreset).toBe(DshPermissionPreset.FullAccess);
    expect(onPermissionPresetChanged).toHaveBeenCalledWith(DshPermissionPreset.FullAccess, 'cw-race');
  });

  test('auto-unlocks word/excel/ppt from selectedTextSnippets, prompt file paths, and legacy bridge', () => {
    expect(resolveUnlockedCapabilitiesForTurn({
      selectedTextSnippets: [
        {
          id: 's1',
          text: 'Q3 revenue was $10M',
          sourceType: CoworkSelectedTextSource.ArtifactWord,
          sourceId: 'doc-1',
          sourceTitle: 'report.docx',
          sourcePath: '/tmp/report.docx',
          createdAt: 1,
        },
        {
          id: 's2',
          text: 'Total\t100',
          sourceType: CoworkSelectedTextSource.ArtifactSheet,
          sourceId: 'sheet-1',
          sourceTitle: 'budget.xlsx · Sheet1!A1:B1',
          createdAt: 2,
        },
        {
          id: 's3',
          text: 'Slide 2 title',
          sourceType: CoworkSelectedTextSource.ArtifactSlides,
          sourceId: 'ppt-1',
          sourceTitle: 'deck.pptx',
          createdAt: 3,
        },
      ],
    })).toEqual([
      DshProgressiveCapability.Word,
      DshProgressiveCapability.Excel,
      DshProgressiveCapability.Ppt,
    ]);

    expect(resolveUnlockedCapabilitiesForTurn({
      prompt: '请修改季度报告.docx的第二段，顺便更新 File: /tmp/预算表.xlsx 和 D:\\slides\\汇报.PPTX',
    })).toEqual([
      DshProgressiveCapability.Word,
      DshProgressiveCapability.Excel,
      DshProgressiveCapability.Ppt,
    ]);

    expect(resolveUnlockedCapabilitiesForTurn({
      prompt: '把刚才第二页的标题改短一点',
      lazyBridgePrefix: '<previous_conversation_context>\n助手: 已生成 [deck.pptx](file:///tmp/deck.pptx)\n</previous_conversation_context>',
    })).toEqual([DshProgressiveCapability.Ppt]);

    const wordPrompt = resolveOfficeAgentPromptForTurn([DshProgressiveCapability.Word]);
    expect(wordPrompt).toContain('## Editing Existing Office Files');
    expect(wordPrompt).toContain('`word_read` / `word_edit`');
    expect(wordPrompt).not.toContain('`excel_edit`');
    expect(resolveOfficeAgentPromptForTurn([DshProgressiveCapability.Browser])).toBe('');
  });

  test('injects selectedTextSnippets into outbound DSH prompt while keeping stored user message clean and unlocking Office tools', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-selected-text',
      cwd: '/tmp/office',
      agentId: 'main',
    });

    const promptedContents: Array<Array<{ type: string; text?: string; data?: string; mediaType?: string }>> = [];
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-office-1' })),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string; data?: string; mediaType?: string }> }) => {
        promptedContents.push(params.content);
        return { accepted: true };
      }),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const wordSnippet: CoworkSelectedTextSnippet = {
      id: 'snip-word-1',
      text: 'Q3 revenue was $10M',
      sourceType: CoworkSelectedTextSource.ArtifactWord,
      sourceId: 'artifact-word-1',
      sourceTitle: 'report.docx',
      sourcePath: '/tmp/report.docx',
      createdAt: 100,
    };

    // Turn 1: startSession with selectedTextSnippets (raw prompt stays clean in SQLite)
    await adapter.startSession('cw-selected-text', '请把这里改成 $12M', {
      selectedTextSnippets: [wordSnippet],
    });

    expect(messages[0]?.type).toBe('user');
    expect(messages[0]?.content).toBe('请把这里改成 $12M');
    expect(messages[0]?.content).not.toContain('[Selected text excerpts]');
    expect(messages[0]?.metadata?.selectedTextSnippets).toEqual([wordSnippet]);

    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unlockedCapabilities: [DshProgressiveCapability.Word],
        officeAgentPrompt: expect.stringContaining('`word_read` / `word_edit`'),
      }),
    );

    const turn1Text = promptedContents[0]?.[0]?.text ?? '';
    expect(turn1Text).toContain('[Selected text excerpts]');
    expect(turn1Text).toContain('Source path: /tmp/report.docx');
    expect(turn1Text).toContain('> Q3 revenue was $10M');
    expect(turn1Text).toContain('请把这里改成 $12M');

    // Turn 2: continueSession with Excel snippet accumulates unlocked capabilities & guidance
    const sheetSnippet: CoworkSelectedTextSnippet = {
      id: 'snip-sheet-1',
      text: 'Item\tCost\nGPU\t2000',
      sourceType: CoworkSelectedTextSource.ArtifactSheet,
      sourceId: 'artifact-sheet-1',
      sourceTitle: 'budget.xlsx · Sheet1!A1:B2',
      sourcePath: '/tmp/budget.xlsx',
      createdAt: 200,
    };
    await adapter.continueSession('cw-selected-text', '把单价改成 2500', {
      selectedTextSnippets: [sheetSnippet],
    });

    const userMessages = messages.filter((m) => m.type === 'user');
    expect(userMessages[1]?.content).toBe('把单价改成 2500');
    expect(userMessages[1]?.metadata?.selectedTextSnippets).toEqual([sheetSnippet]);

    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unlockedCapabilities: [DshProgressiveCapability.Word, DshProgressiveCapability.Excel],
        officeAgentPrompt: expect.stringContaining('`excel_read` / `excel_edit`'),
      }),
    );

    const turn2Text = promptedContents[1]?.[0]?.text ?? '';
    expect(turn2Text).toContain('[Selected text excerpts]');
    expect(turn2Text).toContain('Source path: /tmp/budget.xlsx');
    expect(turn2Text).toContain('> GPU\t2000');
    expect(turn2Text).toContain('把单价改成 2500');
  });

  test('injects browserAnnotations prompt section and attaches annotation screenshots without duplication', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-browser-ann',
      cwd: '/tmp/web',
      agentId: 'main',
    });

    const promptedContents: Array<Array<{ type: string; text?: string; data?: string; mediaType?: string }>> = [];
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-web-1' })),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string; data?: string; mediaType?: string }> }) => {
        promptedContents.push(params.content);
        return { accepted: true };
      }),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const readBrowserAnnotationAsset = vi.fn(({ assetId }: { assetId: string }) => (
      assetId === 'asset-from-store'
        ? { dataUrl: 'data:image/png;base64,U1RPUkVfUE5H', byteSize: 9 }
        : null
    ));

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
      readBrowserAnnotationAsset,
    });

    const createBatch = (
      assetId: string,
      comment: string,
      transportImageIndex?: number,
    ): CoworkBrowserAnnotationMessageBatch => ({
      version: 1,
      id: `batch-${assetId}`,
      browserTabId: 'tab-1',
      documentId: 'doc-1',
      navigationVersion: 1,
      pageUrl: 'https://example.com/pricing',
      pageTitle: 'Pricing',
      createdAt: 100,
      updatedAt: 100,
      annotations: [{
        id: `ann-${assetId}`,
        order: 0,
        comment,
        anchor: {
          kind: BrowserAnnotationAnchorKind.Element,
          pageUrl: 'https://example.com/pricing',
          pageTitle: 'Pricing',
          framePath: [],
          rect: { x: 10, y: 20, width: 120, height: 40 },
          tagName: 'button',
          selector: '.cta-btn',
          immediateText: 'Start Free',
        },
        capture: {
          viewportWidth: 1280,
          viewportHeight: 800,
          viewportScale: 1,
          zoomPercent: 100,
          scrollX: 0,
          scrollY: 0,
          targetRect: { x: 10, y: 20, width: 120, height: 40 },
        },
        screenshot: {
          status: BrowserAnnotationScreenshotStatus.Ready,
          asset: {
            assetId,
            mimeType: 'image/png',
            width: 300,
            height: 120,
            byteSize: 9,
            capturedAt: 100,
            ...(transportImageIndex ? { transportImageIndex } : {}),
          },
        },
        createdAt: 100,
        updatedAt: 100,
      }],
    });

    // Turn 1: Renderer already packed annotation screenshot into imageAttachments with transportImageIndex: 1
    await adapter.startSession('cw-browser-ann', '请把主按钮改成蓝色', {
      browserAnnotations: [createBatch('asset-prepacked', '把按钮背景改成 #2563EB', 1)],
      imageAttachments: [{
        name: '浏览器注释截图-1.png',
        mimeType: 'image/png',
        base64Data: 'data:image/png;base64,UFJFUExPQURFRA==',
        sizeBytes: 9,
        role: CoworkImageAttachmentRole.BrowserAnnotation,
      }],
    });

    expect(readBrowserAnnotationAsset).not.toHaveBeenCalled();
    expect(messages[0]?.content).toBe('请把主按钮改成蓝色');
    expect(messages[0]?.content).not.toContain('[Browser annotations]');
    expect(messages[0]?.metadata?.browserAnnotations).toHaveLength(1);
    expect(promptedContents[0]).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('[Browser annotations]'),
      },
      {
        type: 'image',
        mediaType: 'image/png',
        data: 'UFJFUExPQURFRA==',
      },
    ]);
    expect(promptedContents[0]?.[0]?.text).toContain('把按钮背景改成 #2563EB');
    expect(promptedContents[0]?.[0]?.text).toContain('Screenshot: transport image 1;');
    expect(promptedContents[0]?.[0]?.text).toContain('请把主按钮改成蓝色');

    // Turn 2: continueSession with empty text + un-indexed ready annotation resolved from asset store
    await adapter.continueSession('cw-browser-ann', '', {
      browserAnnotations: [createBatch('asset-from-store', '缩小字号到 14px')],
    });

    expect(readBrowserAnnotationAsset).toHaveBeenCalledWith({
      draftKey: 'cw-browser-ann',
      batchId: 'batch-asset-from-store',
      annotationId: 'ann-asset-from-store',
      assetId: 'asset-from-store',
    });
    const userMessages = messages.filter((m) => m.type === 'user');
    expect(userMessages).toHaveLength(2);
    expect(userMessages[1]?.content).toBe('');
    expect(userMessages[1]?.metadata?.browserAnnotations).toHaveLength(1);
    expect(promptedContents[1]).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('缩小字号到 14px'),
      },
      {
        type: 'image',
        mediaType: 'image/png',
        data: 'U1RPUkVfUE5H',
      },
    ]);
    expect(promptedContents[1]?.[0]?.text).toContain('Screenshot: transport image 1;');
  });

  test('preserves thinkingLevel -> reasoningEffort across Turn 1 & Turn 2, including pre-DSH patchSession, and canonicalizes provider aliases', async () => {
    const { store, session } = createInMemoryStore({
      id: 'cw-thinking',
      cwd: '/tmp/work',
      modelOverride: 'zai/glm-5.3',
    });

    const selectModel = vi.fn(async () => ({ selected: {} }));
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-think-1' })),
      selectModel,
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
      // Simulate resolveModelSelection returning only provider/model (without reasoningEffort)
      resolveModelSelection: (_sid, override) => {
        const [provider, model] = String(override || '').split('/');
        return provider && model ? { provider, model } : null;
      },
    });

    // Patch BEFORE dshSessionId exists!
    await adapter.patchSession('cw-thinking', {
      thinkingLevel: 'high',
      contextWindow: 'user-context:1000000',
    });
    expect(session.thinkingLevel).toBe('high');

    // Turn 1
    await adapter.startSession('cw-thinking', 'First turn');
    // Turn 2
    await adapter.continueSession('cw-thinking', 'Second turn');

    expect(selectModel).toHaveBeenNthCalledWith(1, {
      sessionId: 'dsh-think-1',
      provider: 'zhipu',
      model: 'glm-5.3',
      reasoningEffort: 'high',
    });
    expect(selectModel).toHaveBeenNthCalledWith(2, {
      sessionId: 'dsh-think-1',
      provider: 'zhipu',
      model: 'glm-5.3',
      reasoningEffort: 'high',
    });
    expect(bindSessionContext).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'dsh-think-1',
      contextWindowSelection: 'user-context:1000000',
      contextWindowOverride: 1_000_000,
    }));
  });

  test('honors patch.contextWindow in bindSessionContext and getContextUsage (including DSH contextPressure projection)', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-ctx',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-ctx-1`,
      modelOverride: 'lobsterai-server/deepseek-v4',
    });

    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      getSessionProjections: vi.fn(async () => ({
        values: {
          contextPressure: {
            pressureTokens: 250_000,
            contextWindow: 400_000,
          },
        },
      })),
      selectModel: vi.fn(async () => ({ selected: {} })),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    await adapter.patchSession('cw-ctx', { contextWindow: 'user-context:yd-fast:1000000' });
    expect(bindSessionContext).toHaveBeenCalledWith({
      sessionId: 'dsh-ctx-1',
      coworkSessionId: 'cw-ctx',
      contextWindowSelection: 'user-context:yd-fast:1000000',
      contextWindowOverride: 1_000_000,
    });

    const usage = await adapter.getContextUsage('cw-ctx');
    expect(usage).toMatchObject({
      usedTokens: 250_000,
      contextTokens: 1_000_000,
      percent: 25,
      status: 'normal',
    });
  });

  test.each([ModelPresetId.Balanced, undefined])('persists and broadcasts a resolved turn model with preset %s', async modelPresetId => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-preset-attr',
      cwd: '/tmp/work',
      modelOverride: modelPresetId ? 'lobsterai-server/yd-fast' : 'lobsterai-server/deepseek-v4-flash',
    });

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-preset-1' })),
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
      resolveModelSelection: async () => ({
        provider: 'lobsterai-server',
        model: 'deepseek-v4-flash',
        modelPresetId,
      }),
    });

    const onUpdate = vi.fn();
    adapter.on('messageUpdate', onUpdate);
    await adapter.startSession('cw-preset-attr', 'Attribute preset');

    const userMsg = messages.find((m) => m.type === 'user')!;
    expect(userMsg.metadata?.modelPresetId).toBe(modelPresetId);
    expect(userMsg.metadata?.resolvedModelId).toBe('deepseek-v4-flash');
    expect(onUpdate).toHaveBeenCalledWith('cw-preset-attr', userMsg.id, userMsg.content,
      expect.objectContaining({ resolvedModelId: 'deepseek-v4-flash' }));
    const trace = getCoworkLlmTrace(userMsg.metadata)!;
    const headers = getLlmUsageHeaders(`00-${trace.traceId}-1111111111111111-01`, 'deepseek-v4-flash');
    expect(headers['x-lobster-model-preset']).toBe(modelPresetId);
  });

  test('honors autoApprove=true by binding danger-full-access and auto-resolving approval/request without modal', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-scheduled-auto',
      cwd: '/tmp/work',
      agentId: 'main',
      scheduledTaskId: 'daily-brief',
      userQuestionsDisabled: true,
    });

    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    let approvalOutcome: DshWaterfallOutcome | null = null;
    const permissionRequests: unknown[] = [];

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-auto-1' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => waterfallMap.delete(event);
      }),
      followSession: vi.fn(async function* () {
        const approvalHandler = waterfallMap.get('approval/request');
        expect(approvalHandler).toBeDefined();
        approvalOutcome = await approvalHandler!({
          eventId: 'evt-auto-1',
          agentId: 'dsh-auto-1',
          request: { toolName: 'bash', callId: 'call-rm-1', reason: 'Caution shell command' },
          signal: new AbortController().signal,
        });
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 1,
            data: { message: { content: [{ type: 'text', text: 'Scheduled cleanup done.' }] } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 2, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const consumeApprovalCallContext = vi.fn(() => null);
    let taskExists = true;
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
        consumeApprovalCallContext,
      },
      store,
      resolveDefaultPermissionPreset: () => DshPermissionPreset.WorkspaceWrite,
      hasScheduledTask: () => taskExists,
    });
    adapter.on('permissionRequest', (_sid, req) => {
      permissionRequests.push(req);
    });

    await adapter.startSession('cw-scheduled-auto', 'Run background cleanup', {
      agentId: 'main',
      autoApprove: true,
    });

    expect(bindSessionContext).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'dsh-auto-1',
        permissionPreset: DshPermissionPreset.FullAccess,
        scheduleFollowUpId: null,
      }),
    );
    expect(approvalOutcome).toEqual({ kind: 'result', value: 'allowed-once' });
    expect(consumeApprovalCallContext).toHaveBeenCalledWith('call-rm-1');
    expect(permissionRequests).toEqual([]);

    // Subsequent manual continuation in chat restores the default permission preset.
    (fakeClient.followSession as ReturnType<typeof vi.fn>).mockImplementationOnce(async function* () {
      yield { type: 'event', event: { type: 'turn/end', seq: 3, data: {} } };
    });
    await adapter.continueSession('cw-scheduled-auto', 'Follow up interactively');
    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 'dsh-auto-1',
        permissionPreset: DshPermissionPreset.WorkspaceWrite,
        scheduleFollowUpId: 'daily-brief',
      }),
    );

    // Once the linked task is deleted, continuations omit scheduleFollowUpId.
    taskExists = false;
    (fakeClient.followSession as ReturnType<typeof vi.fn>).mockImplementationOnce(async function* () {
      yield { type: 'event', event: { type: 'turn/end', seq: 4, data: {} } };
    });
    await adapter.continueSession('cw-scheduled-auto', 'Follow up after task deletion');
    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 'dsh-auto-1',
        scheduleFollowUpId: null,
      }),
    );
  });

  test('binds mediaTurnInstruction via session context instead of prepending raw media prose into the user message', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-media-ctx',
      cwd: '/tmp/media-ctx',
    });

    const submittedPrompts: Array<Array<{ type: string; text?: string }>> = [];
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-media-1' })),
      selectModel: vi.fn(async () => ({ selected: {} })),
      onWaterfall: vi.fn(() => () => {}),
      promptSession: vi.fn(async (params: { content: Array<{ type: string; text?: string }> }) => {
        submittedPrompts.push(params.content);
        return { accepted: true };
      }),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext,
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    await adapter.startSession('cw-media-ctx', 'hh', {
      agentId: 'main',
      mediaSelection: {
        mode: MediaSelectionMode.Auto,
        imageModelId: 'doubao-seedream-5-5-261028',
        videoModelId: 'doubao-seedance-2-0-fast-260128',
      },
    });

    expect(submittedPrompts[0]).toEqual([{ type: 'text', text: 'hh' }]);
    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 'dsh-media-1',
        mediaTurnInstruction: expect.stringContaining('doubao-seedream-5-5-261028'),
      }),
    );

    // Follow-up turn with no mediaSelection explicitly clears mediaTurnInstruction.
    (fakeClient.followSession as ReturnType<typeof vi.fn>).mockImplementationOnce(async function* () {
      yield { type: 'event', event: { type: 'turn/end', seq: 2, data: {} } };
    });
    await adapter.continueSession('cw-media-ctx', 'next message');
    expect(submittedPrompts[1]).toEqual([{ type: 'text', text: 'next message' }]);
    expect(bindSessionContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 'dsh-media-1',
        mediaTurnInstruction: '',
        scheduleFollowUpId: null,
      }),
    );
  });

  test('includes contextBreakdown in getContextUsage and omits empty breakdown', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-breakdown',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-bd-1`,
    });

    const getSessionProjections = vi.fn()
      .mockResolvedValueOnce({
        values: {
          contextPressure: { projectedTokens: 45_000, contextWindow: 200_000 },
          contextBreakdown: { systemTokens: 10_000, toolsTokens: 5_000, messageTokens: 30_000 },
        },
      })
      .mockResolvedValueOnce({
        values: {
          contextPressure: { projectedTokens: 10_000, contextWindow: 200_000 },
          contextBreakdown: { systemTokens: 0, toolsTokens: 0, messageTokens: 0 },
        },
      })
      .mockResolvedValueOnce({
        values: {
          // Real provider usage (570,576 on Qwen 1M SHA-256 manifest) far exceeds DSH's raw chars/4 sum (200,600).
          contextPressure: { projectedTokens: 570_576, contextWindow: 1_000_000 },
          contextBreakdown: { systemTokens: 1_500, toolsTokens: 5_700, messageTokens: 193_400 },
        },
      })
      .mockResolvedValueOnce({
        values: {
          // Zero messageTokens falls back to proportional scaling between system and tools.
          contextPressure: { projectedTokens: 10_000, contextWindow: 200_000 },
          contextBreakdown: { systemTokens: 2_000, toolsTokens: 3_000, messageTokens: 0 },
        },
      })
      .mockResolvedValueOnce({
        values: {
          // Repeated separator logs compress far better than chars/4 (12,274 actual vs 24,300 raw breakdown).
          contextPressure: { projectedTokens: 12_274, contextWindow: 400_000 },
          contextBreakdown: { systemTokens: 1_500, toolsTokens: 5_700, messageTokens: 17_100 },
        },
      })
      .mockResolvedValueOnce({
        values: {
          // Tiny total smaller than system + tools scales all buckets proportionally to sum to usedTokens.
          contextPressure: { projectedTokens: 5_000, contextWindow: 400_000 },
          contextBreakdown: { systemTokens: 1_500, toolsTokens: 5_700, messageTokens: 2_800 },
        },
      });

    const fakeClient = {
      getSessionProjections,
      onWaterfall: vi.fn(() => () => undefined),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const withBreakdown = await adapter.getContextUsage('cw-breakdown');
    expect(withBreakdown).toMatchObject({
      sessionId: 'cw-breakdown',
      usedTokens: 45_000,
      contextTokens: 200_000,
      percent: 23,
      breakdown: {
        systemTokens: 10_000,
        toolsTokens: 5_000,
        messageTokens: 30_000,
      },
    });

    const withoutBreakdown = await adapter.getContextUsage('cw-breakdown');
    expect(withoutBreakdown?.breakdown).toBeUndefined();

    const reconciledMessages = await adapter.getContextUsage('cw-breakdown');
    expect(reconciledMessages).toMatchObject({
      usedTokens: 570_576,
      contextTokens: 1_000_000,
      percent: 57,
      breakdown: {
        systemTokens: 1_500,
        toolsTokens: 5_700,
        messageTokens: 563_376,
      },
    });

    const reconciledNoMessages = await adapter.getContextUsage('cw-breakdown');
    expect(reconciledNoMessages?.breakdown).toEqual({
      systemTokens: 4_000,
      toolsTokens: 6_000,
      messageTokens: 0,
    });

    const reconciledCompressedLog = await adapter.getContextUsage('cw-breakdown');
    expect(reconciledCompressedLog).toMatchObject({
      usedTokens: 12_274,
      contextTokens: 400_000,
      percent: 3,
      breakdown: {
        systemTokens: 1_500,
        toolsTokens: 5_700,
        messageTokens: 5_074,
      },
    });

    const reconciledTinyTotal = await adapter.getContextUsage('cw-breakdown');
    const tinyBd = reconciledTinyTotal?.breakdown;
    expect(tinyBd).toBeDefined();
    expect((tinyBd?.systemTokens ?? 0) + (tinyBd?.toolsTokens ?? 0) + (tinyBd?.messageTokens ?? 0)).toBe(5_000);
  });

  test('streams session/control baseline and incremental projection updates without redundant turn-end polling', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-live-proj',
      cwd: '/tmp/work',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-live-1`,
    });
    store.getSessionIdByClaudeSessionId = (claudeId: string) => (
      claudeId === `${DSH_SESSION_ID_PREFIX}dsh-live-1` ? 'cw-live-proj' : null
    );

    const frameQueue: DshSessionControlFrame[] = [];
    let notifyFrame: (() => void) | null = null;
    let controlAborted = false;
    const pushFrame = (frame: DshSessionControlFrame): void => {
      frameQueue.push(frame);
      const wake = notifyFrame;
      notifyFrame = null;
      wake?.();
    };

    const getSessionProjections = vi.fn(async () => ({
      values: { contextPressure: { projectedTokens: 99_999, contextWindow: 200_000 } },
    }));
    const clientEmitter = new EventEmitter();
    const fakeClient = Object.assign(clientEmitter, {
      getSessionProjections,
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      observeSessionControl: vi.fn(async function* (signal?: AbortSignal) {
        signal?.addEventListener('abort', () => {
          controlAborted = true;
          const wake = notifyFrame;
          notifyFrame = null;
          wake?.();
        });
        while (!signal?.aborted) {
          if (frameQueue.length > 0) {
            yield frameQueue.shift()!;
            continue;
          }
          await new Promise<void>((resolve) => {
            notifyFrame = resolve;
          });
        }
      }),
      followSession: vi.fn(async function* () {
        yield {
          type: 'event',
          event: {
            type: 'assistant/message',
            seq: 1,
            data: { message: { content: [{ type: 'text', text: 'Done' }] } },
          },
        };
        yield { type: 'event', event: { type: 'turn/end', seq: 2, data: {} } };
      }),
    }) as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const updates: Array<{ sessionId: string; usage: CoworkContextUsage }> = [];
    adapter.on('contextUsageUpdate', (sessionId, usage) => {
      updates.push({ sessionId, usage });
    });

    adapter.syncHostConnection();

    pushFrame({
      type: DshSessionControlFrameType.Baseline,
      value: {
        projections: {
          'dsh-live-1': {
            asOfSeq: 1,
            values: {
              contextPressure: { projectedTokens: 40_000, contextWindow: 200_000 },
              contextBreakdown: { systemTokens: 8_000, toolsTokens: 4_000, messageTokens: 28_000 },
            },
          },
        },
      },
    });

    await vi.waitFor(() => {
      expect(updates).toHaveLength(1);
    });
    expect(updates[0]).toMatchObject({
      sessionId: 'cw-live-proj',
      usage: {
        usedTokens: 40_000,
        contextTokens: 200_000,
        percent: 20,
        breakdown: {
          systemTokens: 8_000,
          toolsTokens: 4_000,
          messageTokens: 28_000,
        },
      },
    });

    // Unrelated projection key changes should not emit duplicate contextUsageUpdate events.
    pushFrame({
      type: DshSessionControlFrameType.Projection,
      sessionId: 'dsh-live-1',
      seq: 2,
      changes: [{ key: 'title', val: 'Updated Title' }],
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(updates).toHaveLength(1);

    // Incremental projection changing only contextBreakdown preserves cached contextPressure.
    pushFrame({
      type: DshSessionControlFrameType.Projection,
      sessionId: 'dsh-live-1',
      seq: 3,
      changes: [
        {
          key: 'contextBreakdown',
          val: { systemTokens: 8_000, toolsTokens: 6_000, messageTokens: 36_000 },
        },
      ],
    });

    await vi.waitFor(() => {
      expect(updates).toHaveLength(2);
    });
    expect(updates[1].usage).toMatchObject({
      usedTokens: 40_000,
      contextTokens: 200_000,
      percent: 20,
      breakdown: {
        systemTokens: 8_000,
        toolsTokens: 6_000,
        messageTokens: 26_000,
      },
    });

    // Incremental tokenUsage and sessionStats projections push cache hit and decode speed live.
    pushFrame({
      type: DshSessionControlFrameType.Projection,
      sessionId: 'dsh-live-1',
      seq: 4,
      changes: [
        {
          key: 'tokenUsage',
          val: {
            uncachedInputTokens: 2_000,
            cacheReadTokens: 98_000,
            cacheWriteTokens: 0,
            outputTokens: 2_410,
          },
        },
        {
          key: 'sessionStats',
          val: {
            turns: 2,
            steps: 3,
            llmMs: 12_500,
            toolMs: 1_800,
            ttftMs: 2_400,
            ttftSteps: 3,
            decodeMs: 10_000,
            decodeTokens: 2_410,
          },
        },
      ],
    });

    await vi.waitFor(() => {
      expect(updates).toHaveLength(3);
    });
    expect(updates[2].usage).toMatchObject({
      usedTokens: 40_000,
      contextTokens: 200_000,
      percent: 20,
      tokenUsage: {
        uncachedInputTokens: 2_000,
        cacheReadTokens: 98_000,
        cacheWriteTokens: 0,
        outputTokens: 2_410,
      },
      sessionStats: {
        turns: 2,
        steps: 3,
        llmMs: 12_500,
        toolMs: 1_800,
        ttftMs: 2_400,
        ttftSteps: 3,
        decodeMs: 10_000,
        decodeTokens: 2_410,
      },
    });

    // Running a turn while session/control is live does not issue fallback getSessionProjections RPCs.
    await adapter.continueSession('cw-live-proj', 'Check push');
    expect(getSessionProjections).not.toHaveBeenCalled();

    adapter.stopAllSessions();
    expect(controlAborted).toBe(true);
  });

  test.each([false, true])('resumes DSH questions across multiple prompts (restore question capability: %s)', async restoreQuestions => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
      CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
    const remote = new RemoteStore(db);
    const owner = { userId: 'u-1', scopeKey: 'personal' };
    remote.setEnabledOwner(owner);
    remote.setQuestionProjectionSupported(!restoreQuestions);
    remote.transaction(() => {
      db.exec("INSERT INTO cowork_sessions VALUES('cw-q-resume','Question Resume',1,1,'idle')");
      remote.assignNew('cw-q-resume', owner, 'local_create');
    });

    const { store } = createInMemoryStore({
      id: 'cw-q-resume',
      cwd: '/tmp/work',
      agentId: 'main',
    });
    store.remote = remote;
    store.remoteCreationOwner = () => owner;

    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    const frameQueue: Array<Record<string, unknown>> = [];
    let wakeFollow: (() => void) | null = null;
    let closeFollow = false;
    const pushFollow = (frame: Record<string, unknown>) => {
      frameQueue.push(frame);
      wakeFollow?.();
      wakeFollow = null;
    };

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-q-resume-1' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      supportsWaterfallReceipts: vi.fn(async () => true),
      callOps: vi.fn(async (action: string) => {
        if (action === DshOpsAction.Health) return { remoteTurnEvidenceVersion: 1 };
        if (action === DshOpsAction.InspectRemoteTurn) return { accepted: true, interactionOwned: true };
        return {};
      }),
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => { waterfallMap.delete(event); };
      }),
      followSession: vi.fn(async function* () {
        while (!closeFollow || frameQueue.length > 0) {
          if (frameQueue.length === 0) {
            await new Promise<void>((resolve) => { wakeFollow = resolve; });
            continue;
          }
          yield frameQueue.shift()!;
        }
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const runningSignals: string[] = [];
    adapter.on('sessionStatus', (id, status) => {
      if (status !== 'running') return;
      runningSignals.push(status);
      const current = remote.run(id);
      if (!current || ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(current.status)) {
        remote.beginRun(id);
      }
      remote.refreshApprovalRunState(id, true);
    });
    adapter.on('permissionRequest', (id, req) => {
      if (adapter.getQuestionState(req.requestId)?.sessionId === id) {
        remote.updateLocalApprovalBlocker(id, req.requestId, null, false);
        return;
      }
      remote.updateLocalApprovalBlocker(id, req.requestId, remote.run(id)?.runId ?? null, true);
    });

    adapter.configureDualApproval({ enabled: restoreQuestions, projectionSupported: restoreQuestions, questionsEnabled: !restoreQuestions });
    adapter.syncHostConnection();
    await vi.waitFor(() => {
      expect(adapter.supportsRemoteQuestions()).toBe(true);
    });

    const turnPromise = adapter.startSession('cw-q-resume', 'Ask me questions', {
      localTurnEvidence: {
        beforeDispatch(nativeId, requestId) {
          remote.put('gatewayRun:cw-q-resume', {
            sessionKey: nativeId,
            runId: requestId,
            remoteRunId: remote.run('cw-q-resume')!.runId,
            gatewayBootId: 'dsh-v1',
          });
        },
        onAccepted: () => undefined,
      },
    });
    await vi.waitFor(() => {
      expect(fakeClient.promptSession).toHaveBeenCalledTimes(1);
    });
    expect(remote.run('cw-q-resume')?.status).toBe('running');
    expect(runningSignals).toHaveLength(1);

    const questionHandler = waterfallMap.get('user-questions/request')!;
    expect(questionHandler).toBeDefined();

    // First question pauses the turn and marks remote run as waiting_local.
    const q1Requests: string[] = [];
    adapter.on('permissionRequest', (_sid, req) => q1Requests.push(req.requestId));
    let confirmQ1!: (receipt: DshWaterfallReceipt) => void;
    const q1Delivery = new Promise<DshWaterfallReceipt>((resolve) => { confirmQ1 = resolve; });
    const q1Promise = questionHandler({
      event: 'user-questions/request',
      eventId: 'ev-q1',
      agentId: 'dsh-q-resume-1',
      request: {
        callId: 'call-q1',
        questions: [{
          id: 'cleanup',
          question: '选择要清理的项目',
          multiSelect: true,
          options: [{ label: '临时文件' }, { label: '浏览器缓存' }, { label: '回收站' }],
        }],
      },
      signal: new AbortController().signal,
      confirmDelivery: () => q1Delivery,
    });

    await vi.waitFor(() => {
      expect(q1Requests).toHaveLength(1);
    });
    expect(remote.run('cw-q-resume')?.status).toBe('waiting_local');

    if (restoreQuestions) {
      expect(remote.snapshot('cw-q-resume').records.some(record => record.eventType === 'question.updated')).toBe(false);
      expect(adapter.getQuestionState(q1Requests[0])?.status).toBe('pending');
      adapter.configureDualApproval({ enabled: true, projectionSupported: true, questionsEnabled: true });
      remote.setQuestionProjectionSupported(true);
    }

    // Answer Q1; once DSH confirms delivery, remote run transitions back to running immediately.
    const question = remote.snapshot('cw-q-resume').records.find(record => record.eventType === 'question.updated')?.payload.question;
    expect(question).toMatchObject({ remoteAllowed: true, questions: [{ questionId: 'cleanup', multiSelect: true,
      options: [{ label: '临时文件' }, { label: '浏览器缓存' }, { label: '回收站' }] }] });
    const q1Submit = adapter.respondToQuestionConfirmed(question.questionId, {
      behavior: 'allow',
      updatedInput: { answers: { cleanup: ['临时文件', '浏览器缓存'] } },
    }, { source: 'mobile', submissionId: 'phone-submit', expectedVersion: question.questionVersion,
      operationDigest: question.operationDigest, beforeDispatch: async () => {} });
    await vi.waitFor(() => {
      expect(q1Promise).toBeDefined();
    });
    confirmQ1(DshWaterfallReceipt.Applied);
    const q1Outcome = await q1Submit;
    expect(q1Outcome.kind).toBe('confirmed');
    expect(await q1Promise).toEqual({
      kind: 'result',
      value: { answers: [{ id: 'cleanup', selected: ['临时文件', '浏览器缓存'] }] },
    });
    expect(remote.run('cw-q-resume')?.status).toBe('running');
    expect(runningSignals).toHaveLength(2);

    // Follow-up streaming and tool execution stay running without emitting redundant running statuses.
    pushFollow({ type: 'event', event: { type: 'tool/result', seq: 1, data: { callId: 'call-q1', content: '临时文件、浏览器缓存' } } });
    pushFollow({ type: 'assistant-stream', frame: { type: 'start', turn: 1 } });
    pushFollow({ type: 'assistant-stream', frame: { type: 'chunk', turn: 1, chunk: { type: 'text-delta', delta: 'Got it.' } } });
    await vi.waitFor(() => {
      expect(store.getSession('cw-q-resume')?.messages.some((m) => m.content === 'Got it.')).toBe(true);
    });
    expect(remote.run('cw-q-resume')?.status).toBe('running');
    expect(runningSignals).toHaveLength(2);

    // Second question in the same turn pauses again and then resumes back to running.
    let confirmQ2!: (receipt: DshWaterfallReceipt) => void;
    const q2Delivery = new Promise<DshWaterfallReceipt>((resolve) => { confirmQ2 = resolve; });
    const q2Promise = questionHandler({
      event: 'user-questions/request',
      eventId: 'ev-q2',
      agentId: 'dsh-q-resume-1',
      request: {
        callId: 'call-q2',
        questions: [{
          id: 'depth',
          header: 'Depth',
          question: 'How deep?',
          options: [{ label: 'Brief' }],
        }],
      },
      signal: new AbortController().signal,
      confirmDelivery: () => q2Delivery,
    });

    await vi.waitFor(() => {
      expect(q1Requests).toHaveLength(2);
    });
    expect(remote.run('cw-q-resume')?.status).toBe('waiting_local');

    const q2Submit = adapter.respondToQuestionConfirmed(q1Requests[1], {
      behavior: 'allow',
      updatedInput: { answers: [{ id: 'depth', selected: ['Brief'] }] },
    });
    confirmQ2(DshWaterfallReceipt.Applied);
    expect((await q2Submit).kind).toBe('confirmed');
    await q2Promise;
    expect(remote.run('cw-q-resume')?.status).toBe('running');
    expect(runningSignals).toHaveLength(3);

    // Unknown delivery receipts put the run into reconciling and follow frames must not clear reconciling.
    let confirmQ3!: (receipt: DshWaterfallReceipt) => void;
    const q3Delivery = new Promise<DshWaterfallReceipt>((resolve) => { confirmQ3 = resolve; });
    const q3Promise = questionHandler({
      event: 'user-questions/request',
      eventId: 'ev-q3',
      agentId: 'dsh-q-resume-1',
      request: {
        callId: 'call-q3',
        questions: [{
          id: 'confirm',
          header: 'Confirm',
          question: 'Proceed?',
          options: [{ label: 'Yes' }],
        }],
      },
      signal: new AbortController().signal,
      confirmDelivery: () => q3Delivery,
    });

    await vi.waitFor(() => {
      expect(q1Requests).toHaveLength(3);
    });
    expect(remote.run('cw-q-resume')?.status).toBe('waiting_local');

    const q3Submit = adapter.respondToQuestionConfirmed(q1Requests[2], {
      behavior: 'allow',
      updatedInput: { answers: [{ id: 'confirm', selected: ['Yes'] }] },
    });
    confirmQ3(DshWaterfallReceipt.Unknown);
    expect((await q3Submit).kind).toBe('unknown');
    await q3Promise;
    expect(remote.run('cw-q-resume')?.status).toBe('reconciling');

    pushFollow({ type: 'event', event: { type: 'tool/call', seq: 2, data: { callId: 'call-web', name: 'web_search', arguments: '{}' } } });
    await vi.waitFor(() => {
      expect(store.getSession('cw-q-resume')?.messages.some((m) => m.type === 'tool_use' && m.content === 'web_search')).toBe(true);
    });
    expect(remote.run('cw-q-resume')?.status).toBe('reconciling');
    expect(runningSignals).toHaveLength(3);

    pushFollow({ type: 'event', event: { type: 'turn/end', seq: 3, data: {} } });
    closeFollow = true;
    await turnPromise;
    db.close();
  });

  test('resumes remote run status from waiting_local on live follow frames after a local-only interaction resolves', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
      CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
    const remote = new RemoteStore(db);
    const owner = { userId: 'u-2', scopeKey: 'personal' };
    remote.setEnabledOwner(owner);
    remote.transaction(() => {
      db.exec("INSERT INTO cowork_sessions VALUES('cw-local-resume','Local Resume',1,1,'idle')");
      remote.assignNew('cw-local-resume', owner, 'local_create');
    });

    const { store } = createInMemoryStore({
      id: 'cw-local-resume',
      cwd: '/tmp/work',
      agentId: 'main',
    });
    store.remote = remote;

    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    const frameQueue: Array<Record<string, unknown>> = [];
    let wakeFollow: (() => void) | null = null;
    let closeFollow = false;
    const pushFollow = (frame: Record<string, unknown>) => {
      frameQueue.push(frame);
      wakeFollow?.();
      wakeFollow = null;
    };

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-local-resume-1' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => { waterfallMap.delete(event); };
      }),
      followSession: vi.fn(async function* () {
        while (!closeFollow || frameQueue.length > 0) {
          if (frameQueue.length === 0) {
            await new Promise<void>((resolve) => { wakeFollow = resolve; });
            continue;
          }
          yield frameQueue.shift()!;
        }
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    adapter.on('sessionStatus', (id, status) => {
      if (status !== 'running') return;
      const current = remote.run(id);
      if (!current || ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(current.status)) {
        remote.beginRun(id);
      }
      remote.refreshApprovalRunState(id, true);
    });
    adapter.on('permissionRequest', (id, req) => {
      remote.updateLocalApprovalBlocker(id, req.requestId, remote.run(id)?.runId ?? null, true);
    });
    adapter.on('permissionResolved', (id, requestId) => {
      remote.updateLocalApprovalBlocker(id, requestId, null, false);
    });

    const turnPromise = adapter.startSession('cw-local-resume', 'Run local check');
    await vi.waitFor(() => {
      expect(fakeClient.promptSession).toHaveBeenCalledTimes(1);
    });
    expect(remote.run('cw-local-resume')?.status).toBe('running');

    const questionHandler = waterfallMap.get('user-questions/request')!;
    const reqIds: string[] = [];
    adapter.on('permissionRequest', (_sid, req) => reqIds.push(req.requestId));

    // Open two concurrent local-only interactions.
    const firstWaterfall = questionHandler({
      event: 'user-questions/request',
      eventId: 'ev-local-1',
      agentId: 'dsh-local-resume-1',
      request: { callId: 'call-1', questions: [{ id: 'secret', question: 'Token', isSecret: true, options: [] }] },
      signal: new AbortController().signal,
    });
    const secondWaterfall = questionHandler({
      event: 'user-questions/request',
      eventId: 'ev-local-2',
      agentId: 'dsh-local-resume-1',
      request: { callId: 'call-2', questions: [{ id: 'secret2', question: 'Token 2', isSecret: true, options: [] }] },
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => {
      expect(reqIds).toHaveLength(2);
    });
    expect(remote.run('cw-local-resume')?.status).toBe('waiting_local');

    // Resolving only the first interaction keeps waiting_local even if a follow frame arrives.
    await adapter.respondToPermission(reqIds[0], {
      behavior: 'allow',
      updatedInput: { answers: [{ id: 'secret', selected: [], custom: 'ok' }] },
    });
    await firstWaterfall;
    pushFollow({ type: 'event', event: { type: 'tool/result', seq: 1, data: { callId: 'call-1', content: 'done' } } });
    await vi.waitFor(() => {
      expect(store.getSession('cw-local-resume')?.messages.some((m) => m.type === 'tool_result' && m.metadata?.toolUseId === 'call-1')).toBe(true);
    });
    expect(remote.run('cw-local-resume')?.status).toBe('waiting_local');

    // Resolving the second local-only interaction does not prematurely mark running until DSH emits a live frame.
    await adapter.respondToPermission(reqIds[1], {
      behavior: 'allow',
      updatedInput: { answers: [{ id: 'secret2', selected: [], custom: 'ok2' }] },
    });
    await secondWaterfall;
    expect(remote.run('cw-local-resume')?.status).toBe('waiting_local');

    // Once DSH emits tool/result on session/follow, remote run transitions back to running.
    pushFollow({ type: 'event', event: { type: 'tool/result', seq: 2, data: { callId: 'call-2', content: 'done2' } } });
    await vi.waitFor(() => {
      expect(remote.run('cw-local-resume')?.status).toBe('running');
    });

    pushFollow({ type: 'event', event: { type: 'turn/end', seq: 3, data: {} } });
    closeFollow = true;
    await turnPromise;
    db.close();
  });

  test('throttles rapid streaming deltas and cancels pending timers on stopSession without stale updates', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'cw-burst-stop',
      cwd: '/tmp/work',
      agentId: 'main',
    });
    const updateMessageContentSpy = vi.spyOn(store, 'updateMessageContent');

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-burst-1' })),
      cancelSession: vi.fn(async () => ({ accepted: true })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* (_req: unknown, signal?: AbortSignal) {
        yield { type: 'assistant-stream', frame: { type: 'start' } };
        for (let i = 0; i < 200; i += 1) {
          yield {
            type: 'assistant-stream',
            frame: { type: 'chunk', chunk: { type: 'text-delta', index: i, text: `tok${i} ` } },
          };
        }
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const emittedUpdates: Array<{ content: string; metadata?: Record<string, unknown> }> = [];
    adapter.on('messageUpdate', (_sid, _mid, content, metadata) => {
      emittedUpdates.push({ content, metadata });
    });

    const turnPromise = adapter.startSession('cw-burst-stop', 'Write a long essay');
    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === 'assistant')).toBe(true);
    });
    // Wait until all 200 synchronous chunks in the generator have been consumed
    // and the generator is parked waiting for abort.
    await new Promise((resolve) => setTimeout(resolve, 20));

    const streamingUpdatesBeforeStop = emittedUpdates.filter((u) => u.metadata?.isStreaming === true);
    expect(streamingUpdatesBeforeStop.length).toBeGreaterThanOrEqual(1);
    expect(streamingUpdatesBeforeStop.length).toBeLessThan(10);
    expect(updateMessageContentSpy.mock.calls.length).toBeLessThan(10);

    adapter.stopSession('cw-burst-stop');
    await turnPromise;

    const assistantMsg = messages.find((m) => m.type === 'assistant');
    expect(assistantMsg?.content).toContain('tok0 ');
    expect(assistantMsg?.content).toContain('tok199 ');
    expect(assistantMsg?.metadata?.isStreaming).toBe(false);

    const countAfterStop = emittedUpdates.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(emittedUpdates.length).toBe(countAfterStop);
  });

  test('yields approval waterfall with kind: next during external passive follow so driving DSH plugin handles it', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-ext-waterfall',
      cwd: '/tmp/work',
      agentId: 'main',
      claudeSessionId: 'dsh:dsh-ext-wf',
    });

    const waterfallMap = new Map<string, (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>>();
    const fakeClient = {
      onWaterfall: vi.fn((event: string, handler: (evt: DshWaterfallEvent) => Promise<DshWaterfallOutcome>) => {
        waterfallMap.set(event, handler);
        return () => waterfallMap.delete(event);
      }),
      on: vi.fn(),
      off: vi.fn(),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles: vi.fn(async () => ({ ok: true })),
      },
      store,
    });

    const permissionRequests: unknown[] = [];
    adapter.on('permissionRequest', (_sid, req) => permissionRequests.push(req));
    adapter.registerDshSessionMapping('dsh-ext-wf', 'cw-ext-waterfall');
    adapter.setExternalSessionSync({
      attachClient: vi.fn(),
      hasActivePassiveFollow: vi.fn((id: string) => id === 'dsh-ext-wf'),
      hasActivePassiveFollowForCoworkSession: vi.fn((id: string) => id === 'cw-ext-waterfall'),
      stopAllPassiveFollows: vi.fn(),
    } as unknown as Parameters<DshRuntimeAdapter['setExternalSessionSync']>[0]);

    adapter.syncHostConnection();
    const approvalHandler = waterfallMap.get('approval/request');
    expect(approvalHandler).toBeDefined();

    const outcome = await approvalHandler!({
      eventId: 'evt-ext-1',
      agentId: 'dsh-ext-wf',
      request: { toolName: 'bash', callId: 'call-ext-1', reason: 'Run command' },
      signal: new AbortController().signal,
    });

    expect(outcome).toEqual({ kind: 'next' });
    expect(permissionRequests).toHaveLength(0);
  });

  test('forwards non-default dshAgentPreset to client.createSession and omits default lobsterai preset', async () => {
    const createSession = vi.fn(async () => ({ sessionId: 'dsh-pi-1' }));
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const fakeClient = {
      createSession,
      promptSession,
      onWaterfall: () => () => {},
      followSession: async function* () {
        yield { type: 'event', event: { type: 'turn/end', data: { reason: { kind: 'completed' } }, seq: 1 } };
      },
    } as unknown as DshTypertClient;

    const hostManager = {
      start: async () => {},
      isReady: () => true,
      getClient: () => fakeClient,
      bindSessionContext: async () => ({}),
      deleteSessionFiles: async () => ({}),
    };

    const piStore = createInMemoryStore({
      id: 'cw-pi',
      cwd: '/tmp/work',
      dshAgentPreset: 'pi',
      messages: [],
    });
    const piAdapter = new DshRuntimeAdapter({ store: piStore.store, hostManager });
    await piAdapter.startSession('cw-pi', 'hello pi');
    expect(createSession).toHaveBeenNthCalledWith(1, { cwd: '/tmp/work', agentPreset: 'pi' }, expect.any(AbortSignal));

    const defaultStore = createInMemoryStore({
      id: 'cw-default',
      cwd: '/tmp/work',
      dshAgentPreset: 'lobsterai',
      messages: [],
    });
    const defaultAdapter = new DshRuntimeAdapter({ store: defaultStore.store, hostManager });
    await defaultAdapter.startSession('cw-default', 'hello lobster');
    expect(createSession).toHaveBeenNthCalledWith(2, { cwd: '/tmp/work' }, expect.any(AbortSignal));
  });

  test('persists structured context-overflow error detail distinguishing compaction failure vs still-too-large input', async () => {
    const runScenario = async (compactionHasError: boolean) => {
      const fakeClient = {
        createSession: vi.fn(async () => ({ sessionId: compactionHasError ? 'dsh-ovf-fail' : 'dsh-ovf-ok' })),
        promptSession: vi.fn(async () => ({ accepted: true })),
        onWaterfall: () => () => {},
        followSession: async function* () {
          yield { type: 'event', event: { type: 'compaction/start', data: { compactionId: 'cmp-1' }, seq: 1 } };
          yield {
            type: 'event',
            event: {
              type: 'compaction/end',
              data: {
                compactionId: 'cmp-1',
                ...(compactionHasError ? { error: 'summary call failed: context overflow' } : {}),
              },
              seq: 2,
            },
          };
          yield {
            type: 'event',
            event: {
              type: 'turn/end',
              data: {
                reason: {
                  kind: 'error',
                  error: {
                    code: ContextOverflowFailureCode.ContextWindowExceeded,
                    message: 'pi-ai detected context overflow for model "deepseek-flash"',
                  },
                },
              },
              seq: 3,
            },
          };
        },
      } as unknown as DshTypertClient;

      const hostManager = {
        start: async () => {},
        isReady: () => true,
        getClient: () => fakeClient,
        bindSessionContext: async () => ({}),
        deleteSessionFiles: async () => ({}),
      };

      const sessionId = compactionHasError ? 'cw-ovf-fail' : 'cw-ovf-ok';
      const mem = createInMemoryStore({ id: sessionId, cwd: '/tmp/work', messages: [] });
      const adapter = new DshRuntimeAdapter({ store: mem.store, hostManager });
      const emittedErrors: string[] = [];
      const errorPromise = new Promise<void>((resolve) => {
        adapter.on('error', (_sid, err) => {
          emittedErrors.push(err);
          resolve();
        });
      });

      await adapter.startSession(sessionId, 'process huge input');
      await errorPromise;
      return { messages: mem.messages, emittedErrors };
    };

    const failedCompaction = await runScenario(true);
    expect(failedCompaction.emittedErrors).toHaveLength(1);
    expect(classifyErrorKey(failedCompaction.emittedErrors[0]))
      .toBe(CoworkErrorI18nKey.ContextOverflowCompactionFailed);
    const failedSysMsg = failedCompaction.messages.find((m) => m.type === 'system' && m.metadata?.errorDetail);
    expect(failedSysMsg).toBeDefined();
    expect(failedSysMsg?.metadata?.error).toBe(failedCompaction.emittedErrors[0]);
    expect(failedSysMsg?.metadata?.errorDetail).toMatchObject({
      providerErrorType: ContextOverflowFailureCode.ContextWindowExceeded,
      failoverReason: ContextOverflowRecoveryOutcome.CompactionFailed,
      rawErrorMessage: 'pi-ai detected context overflow for model "deepseek-flash"',
      providerErrorMessagePreview: 'summary call failed: context overflow',
    });

    const completedCompaction = await runScenario(false);
    expect(completedCompaction.emittedErrors).toHaveLength(1);
    expect(classifyErrorKey(completedCompaction.emittedErrors[0]))
      .toBe(CoworkErrorI18nKey.ContextOverflowStillTooLarge);
    const completedSysMsg = completedCompaction.messages.find((m) => m.type === 'system' && m.metadata?.errorDetail);
    expect(completedSysMsg).toBeDefined();
    expect(completedSysMsg?.metadata?.error).toBe(completedCompaction.emittedErrors[0]);
    expect(completedSysMsg?.metadata?.errorDetail).toMatchObject({
      providerErrorType: ContextOverflowFailureCode.ContextWindowExceeded,
      failoverReason: ContextOverflowRecoveryOutcome.StillTooLarge,
      rawErrorMessage: 'pi-ai detected context overflow for model "deepseek-flash"',
    });
  });

  test('clears stale plan contextWindowOverride when continuing a session on a custom model', async () => {
    const boundPayloads: Array<Record<string, unknown>> = [];
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-cw-clear-1' })),
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: () => () => {},
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', data: { reason: { kind: 'completed' } }, seq: 1 } };
      }),
      getSessionProjections: vi.fn(async () => ({
        values: {
          contextPressure: { projectedTokens: 30_000, contextWindow: 64_000 },
        },
      })),
    } as unknown as DshTypertClient;

    const hostManager = {
      start: async () => {},
      isReady: () => true,
      getClient: () => fakeClient,
      bindSessionContext: vi.fn(async (payload: Record<string, unknown>) => {
        boundPayloads.push(payload);
        return {};
      }),
      deleteSessionFiles: async () => ({}),
    };

    const mem = createInMemoryStore({
      id: 'cw-clear-override',
      cwd: '/tmp/work',
      modelPresetId: ModelPresetId.Fast,
      contextWindowOverride: 1_000_000,
    });
    let currentSelection: { provider: string; model: string; contextWindow?: number; modelPresetId?: ModelPresetId } = {
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      contextWindow: 1_000_000,
      modelPresetId: ModelPresetId.Fast,
    };

    const adapter = new DshRuntimeAdapter({
      store: mem.store,
      hostManager,
      resolveModelSelection: async () => currentSelection,
    });

    await adapter.startSession('cw-clear-override', 'Turn 1 on 1M plan model');
    expect(boundPayloads[0]).toMatchObject({
      contextWindowSelection: null,
      contextWindowOverride: 1_000_000,
    });

    // Switch session to custom 64K model WITHOUT clearing persisted session.contextWindowOverride
    // AND even after patchSession previously set a 1M slider on the plan model.
    await adapter.patchSession('cw-clear-override', { contextWindow: 'user-context:1000000' });
    currentSelection = { provider: 'custom_1', model: 'my-64k-model' };

    await adapter.continueSession('cw-clear-override', 'Turn 2 on custom 64K model');
    expect(boundPayloads[boundPayloads.length - 1]).toMatchObject({
      contextWindowSelection: null,
      contextWindowOverride: null,
    });

    const usage = await adapter.getContextUsage('cw-clear-override');
    expect(usage).toMatchObject({
      usedTokens: 30_000,
      contextTokens: 64_000,
      percent: 47,
    });

    // Patching model to a custom provider without passing contextWindow also clears stale plan override.
    currentSelection = { provider: 'lobsterai-server', model: 'deepseek-flash', contextWindow: 1_000_000 };
    await adapter.patchSession('cw-clear-override', {
      model: 'lobsterai-server/deepseek-flash',
      contextWindow: 'user-context:1000000',
    });
    currentSelection = { provider: 'custom_1', model: 'deepseek-flash' };
    await adapter.patchSession('cw-clear-override', {
      model: 'custom_1/deepseek-flash',
    });
    expect(boundPayloads[boundPayloads.length - 1]).toMatchObject({
      contextWindowSelection: null,
      contextWindowOverride: null,
    });
    const customSameIdUsage = await adapter.getContextUsage('cw-clear-override');
    expect(customSameIdUsage?.contextTokens).toBe(64_000);
  });

  test('rolls back DSH session via forkSession when an oversized turn is rejected upstream after user/message commit, preserving Cowork chat history', async () => {
    const forkSession = vi.fn(async ({ sessionId, atSeq }: { sessionId: string; atSeq?: number }) => ({
      sessionId: `${sessionId}-forked-${atSeq}`,
    }));
    const bindSessionContext = vi.fn(async () => ({ ok: true }));
    let followFrames: Array<Record<string, unknown>> = [];

    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-ovf-1' })),
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      forkSession,
      getSessionProjections: vi.fn(async () => ({
        values: { contextPressure: { projectedTokens: 0, contextWindow: 1_000_000 } },
      })),
      onWaterfall: () => () => {},
      followSession: vi.fn(async function* () {
        for (const frame of followFrames) {
          yield frame;
        }
      }),
    } as unknown as DshTypertClient;

    const mem = createInMemoryStore({
      id: 'cw-ovf-rollback',
      cwd: '/tmp/work',
      contextWindowOverride: 1_000_000,
    });

    const adapter = new DshRuntimeAdapter({
      store: mem.store,
      hostManager: {
        start: async () => {},
        isReady: () => true,
        getClient: () => fakeClient,
        bindSessionContext,
        deleteSessionFiles: async () => ({}),
      },
      resolveModelSelection: async () => ({
        provider: 'lobsterai-server',
        model: 'qwen4-max',
        contextWindow: 1_000_000,
      }),
    });
    const emittedErrors: string[] = [];
    const order: string[] = [];
    adapter.on('error', (_sid, msg) => {
      emittedErrors.push(msg);
      order.push('error-event');
    });
    adapter.on('message', (_sid, msg) => {
      if (msg.type === 'system' && typeof msg.metadata?.error === 'string') {
        order.push('error-card');
      }
    });
    forkSession.mockImplementation(async ({ sessionId, atSeq }: { sessionId: string; atSeq?: number }) => {
      order.push('fork-session');
      return { sessionId: `${sessionId}-forked-${atSeq ?? 'latest'}` };
    });

    // 1. Upstream rejects Turn 1 AFTER agent/inbox/spliced (seq 3), claim (seq 5), and user/message (seq 9)
    //    -> writes error card FIRST, then forks at seq 2 (before inbox splice!).
    followFrames = [
      {
        type: 'event',
        event: {
          type: 'agent/inbox/spliced',
          seq: 3,
          data: {
            target: 'next-turn',
            start: 0,
            inserted: [{ source: { kind: 'user' }, content: [{ type: 'text', text: 'huge attachment' }] }],
          },
        },
      },
      { type: 'event', event: { type: 'turn/start', seq: 4, data: { turn: 1 } } },
      {
        type: 'event',
        event: {
          type: 'agent/inbox/spliced',
          seq: 5,
          data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] },
        },
      },
      {
        type: 'event',
        event: {
          type: 'user/message',
          seq: 9,
          surfaceOp: 'append',
          data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'huge attachment' }] } },
        },
      },
      {
        type: 'event',
        event: {
          type: 'turn/end',
          seq: 12,
          data: {
            turn: 1,
            reason: {
              kind: 'error',
              error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Range of input length should be [1, 983616]' },
            },
          },
        },
      },
    ];
    await adapter.startSession('cw-ovf-rollback', 'huge attachment');
    expect(emittedErrors.length).toBe(1);
    expect(order).toEqual(['error-card', 'fork-session', 'error-event']);
    expect(forkSession).toHaveBeenCalledWith({ sessionId: 'dsh-ovf-1', atSeq: 2 });
    expect(mem.session.claudeSessionId).toBe(`${DSH_SESSION_ID_PREFIX}dsh-ovf-1-forked-2`);
    // Cowork chat log preserves both the user's original message and the error card.
    expect(mem.messages.some((m) => m.type === 'user' && m.content === 'huge attachment')).toBe(true);
    expect(mem.messages.some((m) => m.type === 'system' && typeof m.metadata?.error === 'string')).toBe(true);

    // 2. Local pre-step rejection AFTER inbox insert + inbox.claim removal (no user/message committed)
    //    does NOT fork unnecessarily (avoids duplicating long session journals).
    forkSession.mockClear();
    followFrames = [
      {
        type: 'event',
        event: {
          type: 'agent/inbox/spliced',
          seq: 4,
          data: {
            target: 'next-turn',
            start: 0,
            inserted: [{ source: { kind: 'user' }, content: [{ type: 'text', text: 'blocked locally' }] }],
          },
        },
      },
      { type: 'event', event: { type: 'turn/start', seq: 5, data: { turn: 2 } } },
      {
        type: 'event',
        event: {
          type: 'agent/inbox/spliced',
          seq: 6,
          data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] },
        },
      },
      {
        type: 'event',
        event: {
          type: 'turn/end',
          seq: 7,
          data: {
            turn: 2,
            reason: {
              kind: 'error',
              error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'LobsterAI context preflight: exceeds' },
            },
          },
        },
      },
    ];
    await adapter.continueSession('cw-ovf-rollback', 'blocked locally');
    expect(forkSession).not.toHaveBeenCalled();

    // 3. Turn that already produced an assistant message before overflowing does NOT roll back valid progress.
    followFrames = [
      { type: 'event', event: { type: 'turn/start', seq: 7, data: { turn: 3 } } },
      {
        type: 'event',
        event: {
          type: 'user/message',
          seq: 8,
          surfaceOp: 'append',
          data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'multi-step turn' }] } },
        },
      },
      {
        type: 'event',
        event: {
          type: 'assistant/message',
          seq: 9,
          data: { turn: 3, message: { content: [{ type: 'text', text: 'partial progress' }] } },
        },
      },
      {
        type: 'event',
        event: {
          type: 'turn/end',
          seq: 10,
          data: {
            turn: 3,
            reason: {
              kind: 'error',
              error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Range of input length should be [1, 983616]' },
            },
          },
        },
      },
    ];
    await adapter.continueSession('cw-ovf-rollback', 'multi-step turn');
    expect(forkSession).not.toHaveBeenCalled();
  });

  test.each(['before', 'during'])('blocks a context reset if a run intervenes %s native creation', async when => {
    const { store, session, messages } = createInMemoryStore({
      id: 'reset-race', cwd: '/tmp', claudeSessionId: DSH_SESSION_ID_PREFIX + 'original', messages: [],
    });
    let active = when === 'before';
    store.remote = {
      assertActor: vi.fn(), assertNoDeletionEffect: vi.fn(), get: () => null,
      activeDecisionRun: () => active ? { runId: 'pending' } : null,
      run: () => active ? { runId: 'pending' } : null,
    } as unknown as DshCoworkStorePort['remote'];
    const createSession = vi.fn(async () => {
      active = true;
      return { sessionId: 'replacement' };
    });
    const deleteSessionFiles = vi.fn();
    const adapter = new DshRuntimeAdapter({ store, hostManager: {
      isReady: () => true, getClient: () => ({ createSession } as unknown as DshTypertClient),
      start: vi.fn(), deleteSessionFiles, bindSessionContext: vi.fn(),
    } });
    await expect(adapter.resetSessionContext(session.id)).rejects.toThrow();
    expect(createSession).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
    expect(session.claudeSessionId).toBe(DSH_SESSION_ID_PREFIX + 'original');
    expect(messages).toHaveLength(0);
    expect(deleteSessionFiles).not.toHaveBeenCalled();
  });

  test('resetSessionContext rotates DSH thread in place, removes retired files, inserts divider, and prevents Lazy Context Bridge leak', async () => {
    const messages: CoworkMessage[] = [
      { id: 'u-old', type: 'user', content: 'old secret question', timestamp: 1 },
      { id: 'a-old', type: 'assistant', content: 'old secret answer', timestamp: 2 },
    ];
    const session: DshAdapterSessionRecord = {
      id: 'cw-im-reset',
      cwd: '/tmp/im-reset',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-old-1`,
      modelOverride: 'deepseek/deepseek-reasoner',
      permissionPreset: DshPermissionPreset.ReadOnly,
      imPlatform: 'feishu',
      goal: {
        objective: 'old goal',
        status: CoworkGoalStatus.Active,
        createdAt: 1,
        updatedAt: 2,
      },
      messages,
    };

    const deleteContinuityCapsules = vi.fn();
    const resetStore: DshCoworkStorePort = {
      runSessionTransaction: (op) => op(),
      getSession: (id) => (id === session.id ? { ...session, messages: [...messages] } : null),
      addMessage: (_sid, msg) => {
        const created: CoworkMessage = {
          id: `sys-${messages.length + 1}`,
          type: msg.type,
          content: msg.content,
          timestamp: Date.now(),
          metadata: msg.metadata,
        };
        messages.push(created);
        return created;
      },
      updateMessageContent: () => undefined,
      updateSession: (_id, updates) => {
        if (updates.claudeSessionId !== undefined) session.claudeSessionId = updates.claudeSessionId;
        if (updates.goal !== undefined) session.goal = updates.goal;
        if (updates.status !== undefined) session.status = updates.status;
      },
      getContinuityCapsule: () => ({
        sessionId: session.id,
        version: 1,
        revision: 1,
        updatedAt: 2,
        lastSource: ContinuityCapsuleSource.Compaction,
        summary: 'stale summary that must not leak',
      } as never),
      deleteContinuityCapsules,
    };

    const createSession = vi.fn(async () => ({ sessionId: 'dsh-fresh-2' }));
    const deleteSessionFiles = vi.fn(async () => ({ ok: true }));
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const fakeClient = {
      createSession,
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession,
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: { reason: { kind: 'completed' } } } };
      }),
    } as unknown as DshTypertClient;

    let hostReady = true;
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => hostReady),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles,
      },
      store: resetStore,
    });

    const emittedMessages: CoworkMessage[] = [];
    const emittedUsages: Array<{ usedTokens?: number; percent?: number }> = [];
    adapter.on('message', (_sid, msg) => emittedMessages.push(msg));
    adapter.on('contextUsageUpdate', (_sid, usage) => emittedUsages.push(usage));

    // 1. Online reset creates fresh DSH session immediately, deletes old files, clears goal/capsule, preserves model/permission.
    const onlineResult = await adapter.resetSessionContext(session.id);
    expect(onlineResult).toEqual({
      previousDshSessionId: 'dsh-old-1',
      nextDshSessionId: 'dsh-fresh-2',
    });
    expect(session.claudeSessionId).toBe(`${DSH_SESSION_ID_PREFIX}dsh-fresh-2`);
    expect(session.goal).toBeNull();
    expect(session.modelOverride).toBe('deepseek/deepseek-reasoner');
    expect(session.permissionPreset).toBe(DshPermissionPreset.ReadOnly);
    expect(deleteContinuityCapsules).toHaveBeenCalledWith([session.id]);
    expect(deleteSessionFiles).toHaveBeenCalledWith('dsh-old-1');
    expect(adapter.isInternalDshSession('dsh-old-1')).toBe(true);
    expect(emittedMessages.at(-1)?.metadata).toMatchObject({
      kind: CoworkSystemMessageKind.SessionReset,
      previousDshSessionId: 'dsh-old-1',
      dshSessionId: 'dsh-fresh-2',
    });
    expect(emittedUsages.at(-1)).toMatchObject({ usedTokens: 0, percent: 0 });

    // 2. Offline reset sets claudeSessionId = null and sliceMessagesAfterLastReset blocks Lazy Context Bridge leak!
    hostReady = false;
    const offlineResult = await adapter.resetSessionContext(session.id);
    expect(offlineResult).toEqual({
      previousDshSessionId: 'dsh-fresh-2',
      nextDshSessionId: null,
    });
    expect(session.claudeSessionId).toBeNull();
    expect(sliceMessagesAfterLastReset(messages)).toEqual({
      hasResetBoundary: true,
      messages: [],
    });

    // When DSH comes back online for the next turn, prompt must NOT contain old history or stale capsule!
    hostReady = true;
    createSession.mockResolvedValueOnce({ sessionId: 'dsh-fresh-3' });
    await adapter.continueSession(session.id, 'fresh prompt');
    expect(promptSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'dsh-fresh-3',
      content: [{ type: 'text', text: 'fresh prompt' }],
    }));
  });

  test('scheduled task rotation persists exclusion and deletes the retired DSH session files', async () => {
    const { store } = createInMemoryStore({
      id: 'cw-sched-rotate',
      scheduledTaskId: 'daily-brief',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native-prev-run`,
      cwd: '/tmp/work',
      title: 'Daily Brief',
      messages: [
        { id: 'u-sched', type: 'user', content: 'Run brief', timestamp: Date.now() },
      ],
    });

    const deleteSessionFiles = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'native-next-run' })),
      selectModel: vi.fn(async () => ({ selected: {} })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      onWaterfall: vi.fn(() => () => undefined),
      followSession: vi.fn(async function* () {
        yield { type: 'event', event: { type: 'turn/end', seq: 1, data: {} } };
      }),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles,
      },
      store,
      resolveModelSelection: () => ({ provider: 'lobsterai-server', model: 'yd-fast' }),
    });

    const excludeDshSession = vi.fn();
    const markExcludedFileCleanupCompleted = vi.fn();
    adapter.setExternalSessionSync({
      attachClient: vi.fn(),
      stopPassiveFollow: vi.fn(),
      recordLocalBinding: vi.fn(),
      recordLocalRequestId: vi.fn(),
      recordCommittedSeq: vi.fn(),
      excludeDshSession,
      markExcludedFileCleanupCompleted,
    } as unknown as Parameters<DshRuntimeAdapter['setExternalSessionSync']>[0]);

    await adapter.startSession('cw-sched-rotate', 'Run brief', { skipInitialUserMessage: true });

    expect(adapter.isInternalDshSession('native-prev-run')).toBe(true);
    expect(excludeDshSession).toHaveBeenCalledWith('native-prev-run', LocalDshExcludedReason.ScheduledRotation, {
      coworkSessionId: 'cw-sched-rotate',
    });
    expect(deleteSessionFiles).toHaveBeenCalledWith('native-prev-run');
    await vi.waitFor(() => {
      expect(markExcludedFileCleanupCompleted).toHaveBeenCalledWith('native-prev-run');
    });
  });

  test('onSessionDeleted delegates disk cleanup through externalSessionSync without blind deleteSessionFiles calls', async () => {
    const deleteSessionFiles = vi.fn(async () => ({ ok: true }));
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => ({ onWaterfall: vi.fn(() => () => undefined) } as unknown as DshTypertClient)),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles,
      },
      store: {
        getSession: () => null,
        addMessage: vi.fn() as unknown as DshCoworkStorePort['addMessage'],
        updateMessageContent: vi.fn(),
        updateSession: vi.fn(),
        runSessionTransaction: <T>(fn: () => T) => fn(),
      },
    });

    const handleCoworkSessionDeleted = vi.fn();
    const excludeDshSession = vi.fn();
    adapter.setExternalSessionSync({
      attachClient: vi.fn(),
      handleCoworkSessionDeleted,
      excludeDshSession,
    } as unknown as Parameters<DshRuntimeAdapter['setExternalSessionSync']>[0]);

    adapter.registerDshSessionMapping('dsh-shared-live', 'cw-already-gone');
    adapter.onSessionDeleted('cw-already-gone');

    expect(handleCoworkSessionDeleted).toHaveBeenCalledExactlyOnceWith('cw-already-gone');
    // Must not bypass LocalDshSessionDeletions' reference/retainJournal guards.
    expect(excludeDshSession).not.toHaveBeenCalled();
    expect(deleteSessionFiles).not.toHaveBeenCalled();
    expect(adapter.isInternalDshSession('dsh-shared-live')).toBe(false);
  });

  test('resetSessionContext persists SessionReset exclusion and skips file deletion when another session still references the history', async () => {
    const session: DshAdapterSessionRecord = {
      id: 'cw-reset-excl',
      cwd: '/tmp/reset-excl',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}dsh-reset-old`,
      messages: [],
    };
    const deleteSessionFiles = vi.fn(async () => ({ ok: true }));
    const fakeClient = {
      createSession: vi.fn(async () => ({ sessionId: 'dsh-reset-new' })),
      onWaterfall: vi.fn(() => () => undefined),
    } as unknown as DshTypertClient;

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => undefined),
        isReady: vi.fn(() => true),
        getClient: vi.fn(() => fakeClient),
        bindSessionContext: vi.fn(async () => ({ ok: true })),
        deleteSessionFiles,
      },
      store: {
        runSessionTransaction: <T>(fn: () => T) => fn(),
        getSession: (id) => (id === session.id ? { ...session } : null),
        addMessage: (_sid, msg) => ({ id: 'sys-1', type: msg.type, content: msg.content, timestamp: 1, metadata: msg.metadata }),
        updateMessageContent: vi.fn(),
        updateSession: (_id, updates) => {
          if (updates.claudeSessionId !== undefined) session.claudeSessionId = updates.claudeSessionId;
        },
      },
    });

    const excludeDshSession = vi.fn();
    const markExcludedFileCleanupCompleted = vi.fn();
    const isDshHistoryStillReferenced = vi.fn(() => true);
    adapter.setExternalSessionSync({
      attachClient: vi.fn(),
      stopPassiveFollow: vi.fn(),
      recordLocalBinding: vi.fn(),
      excludeDshSession,
      markExcludedFileCleanupCompleted,
      isDshHistoryStillReferenced,
    } as unknown as Parameters<DshRuntimeAdapter['setExternalSessionSync']>[0]);

    await adapter.resetSessionContext(session.id);

    expect(excludeDshSession).toHaveBeenCalledWith('dsh-reset-old', LocalDshExcludedReason.SessionReset, {
      coworkSessionId: session.id,
    });
    expect(isDshHistoryStillReferenced).toHaveBeenCalledWith('dsh-reset-old');
    expect(deleteSessionFiles).not.toHaveBeenCalled();
    expect(markExcludedFileCleanupCompleted).not.toHaveBeenCalled();
  });

  test('stopDesktopSession releases a stalled bound turn when CancelDesktopTurn confirms durable completion', async () => {
    const { store, session } = createInMemoryStore({
      id: 'stalled-subagent',
      cwd: '/tmp/work',
      agentId: 'main',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      store.remote = remote;
      store.remoteCreationOwner = () => ({ userId: 'owner', scopeKey: 'personal' });
      store.desktopStopRoute = () => 'https://example.test';
      store.runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);
      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Novel', 'running', 'main');
        remote.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
        const run = remote.beginRun(session.id, 'run-stalled-1');
        remote.put(`gatewayRun:${session.id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: 'native',
          runId: 'req-stalled',
          remoteRunId: run.runId,
        });
      });

      const client = {
        createSession: vi.fn(async () => ({ sessionId: 'native' })),
        promptSession: vi.fn(async () => ({ accepted: true })),
        callOps: vi.fn(async () => ({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false })),
        cancelSession: vi.fn(),
        onWaterfall: vi.fn(() => () => undefined),
        async *followSession(_input: unknown, signal: AbortSignal) {
          // Simulate parent spawning a child and ending its turn while subagent-settled never arrives.
          yield { type: 'event', event: { seq: 1, type: 'subagent/catalog', data: { childId: 'child-1', name: 'writer-1' } } };
          yield { type: 'event', event: { seq: 2, type: 'tool/call', data: { callId: 'c1', name: 'subagent', arguments: '{"prompt":"write ch 2-7"}' } } };
          yield { type: 'event', event: { seq: 3, type: 'tool/result', data: { callId: 'c1', meta: { kind: 'activation', childId: 'child-1', name: 'writer-1' } } } };
          yield { type: 'event', event: { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } };
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        },
      };

      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(),
          isReady: () => true,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });

      const statuses: string[] = [];
      const completed = vi.fn();
      const updateSession = vi.spyOn(store, 'updateSession');
      adapter.on('sessionStatus', (_sid, status) => statuses.push(status));
      adapter.on('complete', completed);

      const turnPromise = adapter.continueSession(session.id, 'write 100k novel', {
        requestId: 'req-stalled',
        localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() },
      });
      await vi.waitFor(() => expect(client.promptSession).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(adapter.isSessionActive(session.id)).toBe(true));

      expect(await adapter.stopDesktopSession(session.id)).toBe(true);
      await turnPromise;

      expect(adapter.isSessionActive(session.id)).toBe(false);
      expect(remote.run(session.id)?.status).toBe(DshRemoteTurnStatus.Succeeded);
      expect(updateSession).toHaveBeenCalledWith(session.id, { status: 'completed' });
      expect(statuses.at(-1)).toBe('completed');
      expect(completed).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  test('stopDesktopSession preserves a natural completion arriving on the follow stream during the grace window', async () => {
    const { store, session, messages } = createInMemoryStore({
      id: 'race-natural',
      cwd: '/tmp/work',
      agentId: 'main',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      store.remote = remote;
      store.remoteCreationOwner = () => ({ userId: 'owner', scopeKey: 'personal' });
      store.desktopStopRoute = () => 'https://example.test';
      store.runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);
      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Race', 'running', 'main');
        remote.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
        const run = remote.beginRun(session.id, 'run-race-1');
        remote.put(`gatewayRun:${session.id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: 'native',
          runId: 'req-race',
          remoteRunId: run.runId,
        });
      });

      const releaseFinalFrames = Promise.withResolvers<void>();
      const client = {
        createSession: vi.fn(async () => ({ sessionId: 'native' })),
        promptSession: vi.fn(async () => ({ accepted: true })),
        callOps: vi.fn(async () => {
          setTimeout(() => releaseFinalFrames.resolve(), 25);
          return { status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false };
        }),
        cancelSession: vi.fn(),
        onWaterfall: vi.fn(() => () => undefined),
        async *followSession(_input: unknown, signal: AbortSignal) {
          await Promise.race([
            releaseFinalFrames.promise,
            new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })),
          ]);
          if (signal.aborted) return;
          yield { type: 'event', event: { seq: 1, type: 'assistant/message', data: { content: 'Final answer delivered' } } };
          yield { type: 'event', event: { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } };
        },
      };

      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(),
          isReady: () => true,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });
      const completed = vi.fn();
      adapter.on('complete', completed);

      const turnPromise = adapter.continueSession(session.id, 'hello', {
        requestId: 'req-race',
        localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() },
      });
      await vi.waitFor(() => expect(client.promptSession).toHaveBeenCalledOnce());

      expect(await adapter.stopDesktopSession(session.id)).toBe(true);
      await turnPromise;

      expect(adapter.isSessionActive(session.id)).toBe(false);
      expect(messages.some(msg => msg.type === 'assistant' && msg.content.includes('Final answer delivered'))).toBe(true);
      expect(completed).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  test('stopDesktopSession re-emits persisted non-running status when no active or starting turn exists', async () => {
    const { store, session } = createInMemoryStore({
      id: 'stuck-error-ui',
      cwd: '/tmp/work',
      agentId: 'main',
      status: CoworkSessionStatusValue.Error,
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const client = { onWaterfall: vi.fn(() => () => undefined) };
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(),
        isReady: () => true,
        getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(),
        deleteSessionFiles: vi.fn(),
      },
      store,
    });
    const statuses: string[] = [];
    const updateSpy = vi.spyOn(store, 'updateSession');
    adapter.on('sessionStatus', (_sid, status) => statuses.push(status));

    expect(await adapter.stopDesktopSession(session.id)).toBe(true);
    expect(statuses).toEqual([CoworkSessionStatusValue.Error]);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  test('stopDesktopSession resets an orphaned running status to idle when no local turn or active remote run exists', async () => {
    const { store, session } = createInMemoryStore({
      id: 'orphan-running',
      cwd: '/tmp/work',
      agentId: 'main',
      status: CoworkSessionStatusValue.Running,
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const client = { onWaterfall: vi.fn(() => () => undefined) };
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(),
        isReady: () => true,
        getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(),
        deleteSessionFiles: vi.fn(),
      },
      store,
    });
    const statuses: string[] = [];
    const updateSpy = vi.spyOn(store, 'updateSession');
    adapter.on('sessionStatus', (_sid, status) => statuses.push(status));

    expect(await adapter.stopDesktopSession(session.id)).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(session.id, { status: CoworkSessionStatusValue.Idle });
    expect(statuses).toEqual([CoworkSessionStatusValue.Idle]);
  });

  test('stopDesktopSession stays pending when an unresolved remote run is still running without a local turn', async () => {
    const { store, session } = createInMemoryStore({
      id: 'unresolved-remote-run',
      cwd: '/tmp/work',
      agentId: 'main',
      status: CoworkSessionStatusValue.Running,
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Running', 'running', 'main');
        remote.beginRun(session.id, 'run-unresolved-1');
      });
      store.remote = remote;
      const client = { onWaterfall: vi.fn(() => () => undefined) };
      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(),
          isReady: () => true,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });
      const statuses: string[] = [];
      const updateSpy = vi.spyOn(store, 'updateSession');
      adapter.on('sessionStatus', (_sid, status) => statuses.push(status));

      expect(await adapter.stopDesktopSession(session.id)).toBe(false);
      expect(updateSpy).not.toHaveBeenCalled();
      expect(statuses).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('resets status to error when waitingForOwner marks running before a pre-dispatch failure', async () => {
    const { store, session } = createInMemoryStore({
      id: 'wait-owner-pre-dispatch-fail',
      cwd: '/tmp/work',
      agentId: 'main',
      status: CoworkSessionStatusValue.Idle,
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    let ready = false;
    const client = { onWaterfall: vi.fn(() => () => undefined) };
    const eacces = Object.assign(new Error('connect EACCES 127.0.0.1:52027 - Local (undefined:undefined)'), {
      code: 'EACCES',
      syscall: 'connect',
    });
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => { ready = true; }),
        isReady: () => ready,
        getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(async () => { throw eacces; }),
        deleteSessionFiles: vi.fn(),
      },
      store,
    });
    const statuses: string[] = [];
    const updateSpy = vi.spyOn(store, 'updateSession');
    adapter.on('sessionStatus', (_sid, status) => statuses.push(status));

    await expect(adapter.continueSession(session.id, 'hello')).rejects.toBe(eacces);
    expect(updateSpy).toHaveBeenLastCalledWith(session.id, { status: CoworkSessionStatusValue.Error });
    expect(statuses).toEqual([CoworkSessionStatusValue.Running, CoworkSessionStatusValue.Error]);
  });

  test('supportsLocalTurnEvidence stays true while host is disconnected or health probe fails transiently, and only turns false when health reports an unsupported version', async () => {
    const { store } = createInMemoryStore({ id: 'cap-check', cwd: '/tmp/work', agentId: 'main' });
    let ready = false;
    let healthImpl: () => Promise<unknown> = async () => { throw new Error('transient disconnect'); };
    const client = {
      callOps: vi.fn((action: string) => action === DshOpsAction.Health ? healthImpl() : Promise.resolve({})),
      supportsWaterfallReceipts: vi.fn(async () => true),
      onWaterfall: vi.fn(() => () => undefined),
    };
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => { ready = true; }),
        isReady: () => ready,
        getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(),
        deleteSessionFiles: vi.fn(),
      },
      store,
    });

    // Disconnected before any probe -> desktop evidence hooks remain enabled while mobile admission stays closed.
    expect(adapter.supportsRemoteTurns()).toBe(false);
    expect(adapter.supportsLocalTurnEvidence()).toBe(true);

    // Transient Health failure -> still keeps desktop hooks enabled.
    ready = true;
    await adapter.probeRemoteDecisions();
    expect(adapter.supportsRemoteTurns()).toBe(false);
    expect(adapter.supportsLocalTurnEvidence()).toBe(true);

    // Explicitly unsupported version from Health -> turns false.
    healthImpl = async () => ({ remoteTurnEvidenceVersion: 0 });
    await adapter.probeRemoteDecisions();
    expect(adapter.supportsRemoteTurns()).toBe(false);
    expect(adapter.supportsLocalTurnEvidence()).toBe(false);

    // Supported version -> both true.
    healthImpl = async () => ({ remoteTurnEvidenceVersion: 1 });
    await adapter.probeRemoteDecisions();
    expect(adapter.supportsRemoteTurns()).toBe(true);
    expect(adapter.supportsLocalTurnEvidence()).toBe(true);
  });

  test('invokes notDispatched when stopped after clearStartingAbort before beforeDispatch', async () => {
    const { store, session } = createInMemoryStore({
      id: 'pre-dispatch-stop',
      cwd: '/tmp/work',
      agentId: 'main',
      status: CoworkSessionStatusValue.Idle,
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const uploadStarted = Promise.withResolvers<void>();
    const uploadGate = Promise.withResolvers<void>();
    const client = {
      createSession: vi.fn(async () => ({ sessionId: 'native' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      cancelSession: vi.fn(async () => undefined),
      onWaterfall: vi.fn(() => () => undefined),
      async *followSession(_input: unknown, signal: AbortSignal) {
        yield { type: 'snapshot', cursor: 0, records: [] };
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      },
    };
    const attachmentStageService = {
      resolveForDshPrompt: vi.fn(async () => {
        uploadStarted.resolve();
        await uploadGate.promise;
        return { parts: [], persistedRefs: [], imagePreviews: [], consumedStageIds: [] };
      }),
      discardMany: vi.fn(),
    };
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(),
        isReady: () => true,
        getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(),
        deleteSessionFiles: vi.fn(),
      },
      store,
      attachmentStageService: attachmentStageService as never,
    });

    const notDispatched = vi.fn();
    const beforeDispatch = vi.fn();
    const pending = adapter.continueSession(session.id, 'with file', {
      requestId: 'req-pre-stop',
      stagedAttachments: [{ stageId: 'stage-1', name: 'doc.txt', mimeType: 'text/plain', size: 10 }],
      localTurnEvidence: { beforeDispatch, onAccepted: vi.fn(), notDispatched },
    });
    await uploadStarted.promise;
    // clearStartingAbort() already ran; stopSession hits finishStoppedTurn before beforeDispatch.
    adapter.stopSession(session.id);
    uploadGate.resolve();
    await pending;

    expect(beforeDispatch).not.toHaveBeenCalled();
    expect(notDispatched).toHaveBeenCalled();
    expect(adapter.isSessionActive(session.id)).toBe(false);
  });

  test('reconcileTerminalActiveTurn replays missed DSH journal assistant messages before committing terminal without clobbering partial streaming bubbles', async () => {
    const { store, session, messages } = createInMemoryStore({
      id: 'stalled-replay',
      cwd: '/tmp/work',
      agentId: 'main',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      store.remote = remote;
      store.runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);
      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Replay', 'running', 'main');
        remote.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
        const run = remote.beginRun(session.id, 'run-replay-1');
        remote.put(`gatewayRun:${session.id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: 'native',
          runId: 'req-replay',
          remoteRunId: run.runId,
        });
        remote.updateRun(session.id, RemoteRunStatus.Reconciling);
      });

      const partialSent = Promise.withResolvers<void>();
      const client = {
        createSession: vi.fn(async () => ({ sessionId: 'native' })),
        promptSession: vi.fn(async () => ({ accepted: true })),
        callOps: vi.fn(async () => ({
          status: DshRemoteTurnStatus.Succeeded,
          hasActiveRun: false,
          hasMore: false,
          records: [
            {
              seq: 5,
              time: 1_700_000_001_000,
              type: 'assistant/message',
              data: {
                turn: 1,
                message: { role: 'assistant', content: [{ type: 'text', text: 'Partial... and complete final answer from journal!' }] },
              },
            },
          ],
        })),
        cancelSession: vi.fn(),
        onWaterfall: vi.fn(() => () => undefined),
        async *followSession(_input: unknown, signal: AbortSignal) {
          yield {
            type: 'assistant-stream',
            frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'Partial...' }, turn: 1 },
          };
          partialSent.resolve();
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        },
      };

      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(),
          isReady: () => true,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });

      const turnPromise = adapter.continueSession(session.id, 'question', {
        requestId: 'req-replay',
        localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() },
      });
      await partialSent.promise;
      await vi.waitFor(() => expect(messages.some(m => m.type === 'assistant' && m.content === 'Partial...')).toBe(true));

      const released = await adapter.reconcileTerminalActiveTurn(session.id, 'req-replay', DshRemoteTurnStatus.Succeeded);
      await turnPromise;

      expect(released).toBe(true);
      expect(adapter.isSessionActive(session.id)).toBe(false);
      expect(remote.run(session.id)?.status).toBe(DshRemoteTurnStatus.Succeeded);
      const assistantMessages = messages.filter(m => m.type === 'assistant');
      expect(assistantMessages).toHaveLength(1);
      expect(assistantMessages[0].content).toBe('Partial... and complete final answer from journal!');
      expect(assistantMessages[0].metadata).toMatchObject({ seq: 5, isStreaming: false });
    } finally {
      db.close();
    }
  });

  test('reconcileTerminalActiveTurn defers terminal commit when transcript replay hits a transient disconnect', async () => {
    const { store, session } = createInMemoryStore({
      id: 'stalled-transient',
      cwd: '/tmp/work',
      agentId: 'main',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native`,
    });
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      store.remote = remote;
      store.runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);
      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Transient', 'running', 'main');
        remote.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
        const run = remote.beginRun(session.id, 'run-transient-1');
        remote.put(`gatewayRun:${session.id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: 'native',
          runId: 'req-transient',
          remoteRunId: run.runId,
        });
        remote.updateRun(session.id, RemoteRunStatus.Reconciling);
      });

      const client = {
        createSession: vi.fn(async () => ({ sessionId: 'native' })),
        promptSession: vi.fn(async () => ({ accepted: true })),
        callOps: vi.fn(async () => {
          throw Object.assign(new Error('mux disconnected'), { code: 'gateway/disconnected' });
        }),
        cancelSession: vi.fn(),
        onWaterfall: vi.fn(() => () => undefined),
        async *followSession(_input: unknown, signal: AbortSignal) {
          yield { type: 'snapshot', cursor: 0, records: [] };
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        },
      };

      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(),
          isReady: () => true,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });

      const turnPromise = adapter.continueSession(session.id, 'question', {
        requestId: 'req-transient',
        localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() },
      });
      await vi.waitFor(() => expect(client.promptSession).toHaveBeenCalledOnce());

      const released = await adapter.reconcileTerminalActiveTurn(session.id, 'req-transient', DshRemoteTurnStatus.Succeeded);
      await turnPromise;

      expect(released).toBe(false);
      expect(adapter.isSessionActive(session.id)).toBe(false);
      expect(remote.run(session.id)?.status).toBe(RemoteRunStatus.Reconciling);
    } finally {
      db.close();
    }
  });

  test('querySessionIdle delegates to InspectSessionIdle for DSH-backed sessions and proves NoNativeSession when unbound', async () => {
    const { store, session } = createInMemoryStore({
      id: 'idle-query-dsh',
      cwd: '/tmp/work',
      agentId: 'main',
      status: CoworkSessionStatusValue.Idle,
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native-idle`,
    });
    const callOps = vi.fn(async () => ({
      idle: true,
      reason: DshSessionIdleReason.JournalIdle,
      lastTurnEndAt: 1_700_000_002_000,
    }));
    const client = { callOps, onWaterfall: vi.fn(() => () => undefined) };
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(),
        isReady: () => true,
        getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(),
        deleteSessionFiles: vi.fn(),
      },
      store,
    });

    const beforeApply = vi.fn();
    expect(await adapter.querySessionIdle(session.id, { allowOrphanedOpenTurn: true }, beforeApply)).toEqual({
      idle: true,
      reason: DshSessionIdleReason.JournalIdle,
      lastTurnEndAt: 1_700_000_002_000,
    });
    expect(callOps).toHaveBeenCalledWith(
      DshOpsAction.InspectSessionIdle,
      { sessionId: 'native-idle', allowOrphanedOpenTurn: true },
      expect.any(AbortSignal),
    );
    expect(beforeApply).toHaveBeenCalledOnce();

    // Session without a native DSH binding -> NoNativeSession when host is ready and status !== running.
    session.claudeSessionId = null;
    expect(await adapter.querySessionIdle(session.id)).toEqual({
      idle: true,
      reason: DshSessionIdleReason.NoNativeSession,
      lastTurnEndAt: null,
    });
  });

  test('detaches a bound active turn cleanly when DSH host stops without persisting a DSH host is stopping error', async () => {
    const { store, session, messages } = createInMemoryStore({
      id: 'host-stop-bound',
      cwd: '/tmp/work',
      agentId: 'main',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native-stop`,
    });
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      store.remote = remote;
      store.remoteCreationOwner = () => ({ userId: 'owner', scopeKey: 'personal' });
      store.desktopStopRoute = () => 'https://example.test';
      store.runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);
      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Host Stop', 'running', 'main');
        remote.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
        const run = remote.beginRun(session.id, 'run-host-stop');
        remote.put(`gatewayRun:${session.id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: 'native-stop',
          runId: 'req-host-stop',
          remoteRunId: run.runId,
        });
      });

      let hostStopping = false;
      const closeStream = Promise.withResolvers<void>();
      const client = {
        createSession: vi.fn(async () => ({ sessionId: 'native-stop' })),
        promptSession: vi.fn(async () => ({ accepted: true })),
        callOps: vi.fn(async () => {
          // Simulate host closing before desktopStop can confirm cancellation.
          await closeStream.promise;
          throw new DshRemoteError('gateway/closed', 'DSH client closed');
        }),
        cancelSession: vi.fn(),
        onWaterfall: vi.fn(() => () => undefined),
        async *followSession() {
          yield { type: 'snapshot', cursor: 0, records: [] };
          yield {
            type: 'assistant-stream',
            frame: { type: 'chunk', attemptId: 'att-1', index: 0, chunk: { type: 'reasoning-delta', text: 'Working...' } },
          };
          yield {
            type: 'assistant-stream',
            frame: { type: 'chunk', attemptId: 'att-1', index: 1, chunk: { type: 'text-delta', text: 'Partial answer ' } },
          };
          yield {
            type: 'assistant-stream',
            frame: { type: 'chunk', attemptId: 'att-1', index: 2, chunk: { type: 'text-delta', text: 'kept intact' } },
          };
          await closeStream.promise;
          throw new DshRemoteError('gateway/closed', 'DSH client closed');
        },
      };

      const start = vi.fn(async () => {
        if (hostStopping) throw new DshHostStoppingError();
      });
      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start,
          isReady: () => !hostStopping,
          isStopping: () => hostStopping,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });

      const errors = vi.fn();
      const reconcileEvents: Array<[string, string]> = [];
      const statuses: string[] = [];
      adapter.on('error', errors);
      adapter.on('sessionStatus', (_sid, status) => statuses.push(status));
      adapter.on(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, (sid, reqId) => {
        reconcileEvents.push([sid, reqId]);
      });

      const turnPromise = adapter.continueSession(session.id, 'do work', {
        requestId: 'req-host-stop',
        localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() },
      });
      await vi.waitFor(() => expect(messages.some(m => m.type === 'assistant' && !m.metadata?.isThinking && m.content.includes('Partial answer'))).toBe(true));

      adapter.stopAllSessions();
      hostStopping = true;
      closeStream.resolve();
      await turnPromise;

      expect(adapter.isSessionActive(session.id)).toBe(false);
      expect(errors).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect(messages.filter(m => m.type === 'system')).toHaveLength(0);
      expect(statuses.at(-1)).toBe('idle');

      // Thinking bubble is finalized; assistant partial bubble keeps latest text + isStreaming: true
      // so next-boot applyDshTranscriptPage can upgrade it in-place without duplicating bubbles.
      const thinkingMsg = messages.find(m => m.type === 'assistant' && m.metadata?.isThinking);
      const partialAssistant = messages.find(m => m.type === 'assistant' && !m.metadata?.isThinking);
      expect(thinkingMsg?.metadata?.isStreaming).toBe(false);
      expect(partialAssistant?.content).toBe('Partial answer kept intact');
      expect(partialAssistant?.metadata?.isStreaming).toBe(true);
      expect(partialAssistant?.metadata?.seq).toBeUndefined();

      expect(reconcileEvents).toContainEqual([session.id, 'req-host-stop']);
      // Durable run must NOT be forged into a terminal failure before host evidence.
      expect(remote.run(session.id)?.status).not.toBe(RemoteRunStatus.Failed);
      expect(remote.run(session.id)?.status).not.toBe(RemoteRunStatus.Interrupted);
    } finally {
      db.close();
    }
  });

  test('host stop cancels one pending approval and a late abort cannot consume its replacement', async () => {
    const { store, session, messages } = createInMemoryStore({
      id: 'approval-restart', cwd: '/tmp/work', agentId: 'main', claudeSessionId: DSH_SESSION_ID_PREFIX + 'native',
    });
    let stopping = false;
    let approval!: (event: DshWaterfallEvent) => Promise<DshWaterfallOutcome>;
    const disconnect = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<{ accepted: boolean }>();
    const client = {
      onWaterfall(event: string, handler: typeof approval) {
        if (event === 'approval/request') approval = handler;
        return () => undefined;
      },
      promptSession: vi.fn().mockResolvedValueOnce({ accepted: true }).mockReturnValueOnce(admitted.promise),
      async *followSession() {
        yield { type: 'snapshot', cursor: 0, records: [] };
        if (disconnecting) {
          await disconnect.promise;
          throw new DshRemoteError('gateway/closed', 'DSH client closed');
        }
        // The first token may arrive before the prompt RPC returns.
        yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'after restart' } } };
        await finish.promise;
        yield { type: 'event', event: { seq: 1, type: 'assistant/message', data: { content: 'after restart' } } };
        yield { type: 'event', event: { seq: 2, type: 'turn/end', data: { reason: { kind: 'completed' } } } };
      },
    };
    let disconnecting = true;
    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(), isReady: () => !stopping, isStopping: () => stopping,
        getClient: () => client as unknown as DshTypertClient, bindSessionContext: vi.fn(), deleteSessionFiles: vi.fn(),
      },
      store,
    });
    const resolved = vi.fn();
    const stopped = vi.fn();
    const completed = vi.fn();
    adapter.on('permissionResolved', resolved);
    adapter.on('sessionStopped', stopped);
    adapter.on('complete', completed);
    const request = (signal: AbortSignal) => approval({
      event: 'approval/request', eventId: 'same-event', agentId: 'native', request: { toolName: 'bash' }, signal,
    });
    const first = adapter.continueSession(session.id, 'first');
    await vi.waitFor(() => expect(client.promptSession).toHaveBeenCalledOnce());
    const previous = new AbortController();
    const pending = request(previous.signal);
    expect(adapter.getPendingQuestions()).toHaveLength(1);
    stopping = true;
    disconnect.resolve();
    await first;
    expect(await pending).toEqual({ kind: 'result', value: 'cancelled' });
    expect(adapter.getPendingQuestions()).toHaveLength(0);
    expect(stopped).toHaveBeenCalledOnce();
    stopping = false;
    disconnecting = false;
    const second = adapter.continueSession(session.id, 'second');
    await vi.waitFor(() => expect(messages.some(message => message.content === 'after restart')).toBe(true));
    admitted.resolve({ accepted: true });
    const next = request(new AbortController().signal);
    previous.abort();
    expect(resolved).toHaveBeenCalledOnce();
    expect(adapter.getPendingQuestions()).toHaveLength(1);
    await adapter.respondToPermission(adapter.getPendingQuestions()[0].requestId, { behavior: 'allow' });
    expect(await next).toEqual({ kind: 'result', value: 'allowed-once' });
    finish.resolve();
    await second;
    expect(adapter.getPendingQuestions()).toHaveLength(0);
    expect(resolved).toHaveBeenCalledTimes(2);
    expect(completed).toHaveBeenCalledOnce();
    expect(stopped).toHaveBeenCalledOnce();
    expect(messages.filter(message => message.type === 'assistant').map(message => message.content)).toEqual(['after restart']);
    expect(adapter.isSessionActive(session.id)).toBe(false);
  });

  test('interrupts an unbound active turn cleanly on DSH host stop and preserves finalized partial text', async () => {
    const { store, session, messages } = createInMemoryStore({
      id: 'host-stop-unbound',
      cwd: '/tmp/work',
      agentId: 'main',
      claudeSessionId: `${DSH_SESSION_ID_PREFIX}native-unbound`,
    });

    let hostStopping = false;
    const closeStream = Promise.withResolvers<void>();
    const client = {
      createSession: vi.fn(async () => ({ sessionId: 'native-unbound' })),
      promptSession: vi.fn(async () => ({ accepted: true })),
      cancelSession: vi.fn(),
      onWaterfall: vi.fn(() => () => undefined),
      async *followSession() {
        yield { type: 'snapshot', cursor: 0, records: [] };
        yield {
          type: 'assistant-stream',
          frame: { type: 'chunk', attemptId: 'att-1', index: 0, chunk: { type: 'text-delta', text: 'Saved before stop' } },
        };
        await closeStream.promise;
        throw new DshRemoteError('gateway/closed', 'DSH client closed');
      },
    };

    const adapter = new DshRuntimeAdapter({
      hostManager: {
        start: vi.fn(async () => {
          if (hostStopping) throw new DshHostStoppingError();
        }),
        isReady: () => !hostStopping,
        isStopping: () => hostStopping,
        getClient: () => client as unknown as DshTypertClient,
        bindSessionContext: vi.fn(),
        deleteSessionFiles: vi.fn(),
      },
      store,
    });

    const errors = vi.fn();
    const stopped = vi.fn();
    const terminations: Array<[string, string, string]> = [];
    adapter.on('error', errors);
    adapter.on('sessionStopped', stopped);
    adapter.on('runTermination', (sid, reqId, status) => terminations.push([sid, reqId, status]));

    const turnPromise = adapter.continueSession(session.id, 'write draft');
    await vi.waitFor(() => expect(messages.some(m => m.type === 'assistant' && m.content === 'Saved before stop')).toBe(true));

    hostStopping = true;
    closeStream.resolve();
    await turnPromise;

    expect(errors).not.toHaveBeenCalled();
    expect(stopped).toHaveBeenCalledOnce();
    expect(terminations).toContainEqual([session.id, '', DshRemoteTurnStatus.Interrupted]);
    const assistant = messages.find(m => m.type === 'assistant' && !m.metadata?.isThinking);
    expect(assistant?.content).toBe('Saved before stop');
    expect(assistant?.metadata?.isStreaming).toBe(false);
    expect(messages.filter(m => m.type === 'system')).toHaveLength(0);
  });

  test('waitForPendingStops awaits in-flight desktop stop confirmation and offline desktopStop recovery upgrades or finalizes partial streaming bubbles', async () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      const { store, session, messages } = createInMemoryStore({
        id: 'offline-stop-recover',
        cwd: '/tmp/work',
        agentId: 'main',
        claudeSessionId: `${DSH_SESSION_ID_PREFIX}native-recover`,
      });
      store.remote = remote;
      store.remoteCreationOwner = () => ({ userId: 'owner', scopeKey: 'personal' });
      store.desktopStopRoute = () => 'https://example.test';
      store.runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);

      // Seed a user prompt + an orphaned partial streaming assistant bubble left behind by host stop.
      store.addMessage(session.id, { type: 'user', content: 'hi', metadata: { requestId: 'req-offline' } });
      store.addMessage(session.id, { type: 'assistant', content: 'Partial before kill', metadata: { isStreaming: true } });

      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Recover', 'idle', 'main');
        remote.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
        const run = remote.beginRun(session.id, 'run-offline');
        remote.put(`gatewayRun:${session.id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: 'native-recover',
          runId: 'req-offline',
          remoteRunId: run.runId,
        });
        remote.put(`desktopStop:${session.id}`, {
          owner: { userId: 'owner', scopeKey: 'personal' },
          route: 'https://example.test',
          runId: run.runId,
          nativeId: 'native-recover',
          requestId: 'req-offline',
        });
        remote.updateRun(session.id, RemoteRunStatus.Reconciling);
      });

      const releaseCancel = Promise.withResolvers<void>();
      const client = {
        callOps: vi.fn(async (action: string) => {
          if (action === DshOpsAction.CancelDesktopTurn) {
            await releaseCancel.promise;
            return { status: DshRemoteTurnStatus.Interrupted, hasActiveRun: false, turn: 1 };
          }
          if (action === DshOpsAction.InspectDesktopTurn) {
            return { status: DshRemoteTurnStatus.Interrupted, hasActiveRun: false, turn: 1 };
          }
          if (action === DshOpsAction.InspectRemoteTurn) {
            // Host died before committing any assistant/message to the journal.
            return { status: DshRemoteTurnStatus.Interrupted, hasActiveRun: false, records: [], hasMore: false };
          }
          if (action === DshOpsAction.Health) {
            return { remoteTurnEvidenceVersion: 1 };
          }
          return {};
        }),
        supportsWaterfallReceipts: vi.fn(async () => true),
        onWaterfall: vi.fn(() => () => undefined),
      };

      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(),
          isReady: () => true,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });

      const messageUpdates: Array<{ id: string; content: string; metadata?: Record<string, unknown> }> = [];
      adapter.on('messageUpdate', (_sid, id, content, metadata) => {
        messageUpdates.push({ id, content, metadata });
      });

      // Trigger capability probe -> desktopStops.recover() runs in background.
      adapter.syncHostConnection();
      await vi.waitFor(() => expect(client.callOps).toHaveBeenCalledWith(
        DshOpsAction.CancelDesktopTurn,
        expect.objectContaining({ sessionId: 'native-recover', requestId: 'req-offline' }),
        expect.any(AbortSignal),
        expect.any(Function),
      ));

      let waitDone = false;
      expect(await adapter.submitSteer(session.id, 'change direction', 'pending-stop')).toMatchObject({
        success: false, reason: CoworkSteerRejectReason.StopPending,
      });
      const waitPromise = adapter.waitForPendingStops(1_500).then(() => { waitDone = true; });
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      expect(waitDone).toBe(false);

      releaseCancel.resolve();
      await waitPromise;
      expect(waitDone).toBe(true);
      expect(client.callOps).toHaveBeenCalledWith(
        DshOpsAction.InspectDesktopTurn,
        expect.objectContaining({ sessionId: 'native-recover', requestId: 'req-offline' }),
        expect.any(AbortSignal),
        expect.any(Function),
      );

      expect(remote.run(session.id)?.status).toBe(DshRemoteTurnStatus.Interrupted);
      expect(remote.get(`desktopStop:${session.id}`)).toBeNull();
      const assistants = messages.filter(m => m.type === 'assistant');
      expect(assistants).toHaveLength(1);
      expect(assistants[0].content).toBe('Partial before kill');
      expect(assistants[0].metadata?.isStreaming).toBe(false);
      expect(messageUpdates).toContainEqual(expect.objectContaining({
        id: assistants[0].id,
        content: 'Partial before kill',
        metadata: expect.objectContaining({ isStreaming: false }),
      }));
    } finally {
      db.close();
    }
  });

  test('offline desktopStop recovery upgrades a partial streaming bubble in-place when DSH committed the reply before stopping', async () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
        CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER)`);
      const remote = new RemoteStore(db);
      const { store, session, messages } = createInMemoryStore({
        id: 'offline-stop-upgrade',
        cwd: '/tmp/work',
        agentId: 'main',
        claudeSessionId: `${DSH_SESSION_ID_PREFIX}native-upgrade`,
      });
      store.remote = remote;
      store.remoteCreationOwner = () => ({ userId: 'owner', scopeKey: 'personal' });
      store.desktopStopRoute = () => 'https://example.test';
      store.runSessionTransaction = <T>(fn: () => T) => remote.transaction(fn);

      store.addMessage(session.id, { type: 'user', content: 'hi', metadata: { requestId: 'req-upgrade' } });
      const partial = store.addMessage(session.id, { type: 'assistant', content: 'Partial...', metadata: { isStreaming: true } });

      remote.transaction(() => {
        db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, 1, 1, ?, ?)').run(session.id, 'Upgrade', 'idle', 'main');
        remote.assignNew(session.id, { userId: 'owner', scopeKey: 'personal' }, 'local_create');
        const run = remote.beginRun(session.id, 'run-upgrade');
        remote.put(`gatewayRun:${session.id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: 'native-upgrade',
          runId: 'req-upgrade',
          remoteRunId: run.runId,
        });
        remote.put(`desktopStop:${session.id}`, {
          owner: { userId: 'owner', scopeKey: 'personal' },
          route: 'https://example.test',
          runId: run.runId,
          nativeId: 'native-upgrade',
          requestId: 'req-upgrade',
        });
        remote.updateRun(session.id, RemoteRunStatus.Reconciling);
      });

      const client = {
        callOps: vi.fn(async (action: string, params?: Record<string, unknown>) => {
          if (action === DshOpsAction.CancelDesktopTurn || action === DshOpsAction.InspectDesktopTurn) {
            return { status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false, turn: 1 };
          }
          if (action === DshOpsAction.InspectRemoteTurn) {
            const afterSeq = typeof params?.afterSeq === 'number' ? params.afterSeq : -1;
            return {
              status: DshRemoteTurnStatus.Succeeded,
              hasActiveRun: false,
              hasMore: false,
              records: afterSeq < 7
                ? [{ seq: 7, time: 1_700_000_000_500, type: 'assistant/message', data: { content: 'Full committed answer' } }]
                : [],
            };
          }
          if (action === DshOpsAction.Health) {
            return { remoteTurnEvidenceVersion: 1 };
          }
          return {};
        }),
        supportsWaterfallReceipts: vi.fn(async () => true),
        onWaterfall: vi.fn(() => () => undefined),
      };

      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(),
          isReady: () => true,
          getClient: () => client as unknown as DshTypertClient,
          bindSessionContext: vi.fn(),
          deleteSessionFiles: vi.fn(),
        },
        store,
      });

      adapter.syncHostConnection();
      await vi.waitFor(() => expect(remote.run(session.id)?.status).toBe(DshRemoteTurnStatus.Succeeded));
      expect(client.callOps).toHaveBeenCalledWith(
        DshOpsAction.InspectDesktopTurn,
        expect.objectContaining({ sessionId: 'native-upgrade', requestId: 'req-upgrade' }),
        expect.any(AbortSignal),
        expect.any(Function),
      );

      const assistants = messages.filter(m => m.type === 'assistant');
      expect(assistants).toHaveLength(1);
      expect(assistants[0].id).toBe(partial.id);
      expect(assistants[0].content).toBe('Full committed answer');
      expect(assistants[0].metadata).toMatchObject({ seq: 7, isStreaming: false });
    } finally {
      db.close();
    }
  });

  test('recoverMessageEdit excludes and cleans up the abandoned edit fork DSH session', async () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE cowork_sessions (
          id TEXT PRIMARY KEY,
          claude_session_id TEXT,
          status TEXT NOT NULL DEFAULT 'completed',
          updated_at INTEGER NOT NULL DEFAULT 1000
        );
        CREATE TABLE cowork_messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          type TEXT NOT NULL,
          content TEXT NOT NULL,
          metadata TEXT,
          created_at INTEGER NOT NULL DEFAULT 1000,
          sequence INTEGER
        );
        CREATE TABLE cowork_session_capsules (
          session_id TEXT PRIMARY KEY,
          version INTEGER NOT NULL DEFAULT 1,
          revision INTEGER NOT NULL DEFAULT 1,
          capsule_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 1000,
          last_source TEXT NOT NULL DEFAULT 'post_run',
          last_compacted_at INTEGER
        );
      `);
      const write = <T>(_sid: string, op: () => T): T => db.transaction(op)();
      const messageEdits = new CoworkMessageEditStore(db, write);
      const messageVersions = new CoworkMessageVersionStore(db, write);
      db.prepare('INSERT INTO cowork_sessions (id, claude_session_id, status, updated_at) VALUES (?, ?, ?, ?)')
        .run('cw-edit-recover', 'dsh:orig-live', 'completed', 1000);
      db.prepare('INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('u1', 'cw-edit-recover', 'user', 'hello', null, 1001, 1);

      const op = {
        operationId: 'op-recover-1',
        sessionId: 'cw-edit-recover',
        sessionKey: '',
        messageId: 'u1',
        prompt: 'edited',
        phase: CoworkMessageEditPhase.Prepared,
        runId: 'run-edit-1',
        prefixEntryIds: [],
        dsh: { originalSessionId: 'dsh:orig-live', forkedSessionId: 'dsh:fork-abandoned' },
      };
      messageEdits.prepare(op);
      messageEdits.truncate(op);

      const deleteSessionFiles = vi.fn(async () => ({ ok: true }));
      const excludeDshSession = vi.fn();
      const markExcludedFileCleanupCompleted = vi.fn();
      const recordLocalBinding = vi.fn();
      const adapter = new DshRuntimeAdapter({
        hostManager: {
          start: vi.fn(async () => undefined),
          isReady: vi.fn(() => true),
          getClient: vi.fn(() => ({ onWaterfall: vi.fn(() => () => undefined) }) as unknown as DshTypertClient),
          bindSessionContext: vi.fn(async () => ({ ok: true })),
          deleteSessionFiles,
        },
        store: {
          runSessionTransaction: <T>(fn: () => T) => fn(),
          getSession: (id) => {
            const row = db.prepare('SELECT id, claude_session_id, status FROM cowork_sessions WHERE id = ?')
              .get(id) as { id: string; claude_session_id: string | null; status: 'completed' | 'idle' | 'running' | 'error' } | undefined;
            return row
              ? { id: row.id, title: 'Edit', cwd: '/tmp', claudeSessionId: row.claude_session_id, status: row.status, agentId: 'main' }
              : null;
          },
          addMessage: vi.fn(),
          updateMessageContent: vi.fn(),
          updateSession: vi.fn(),
          messageEdits,
          messageVersions,
        },
      });
      adapter.setExternalSessionSync({
        attachClient: vi.fn(),
        stopPassiveFollow: vi.fn(),
        recordLocalBinding,
        excludeDshSession,
        markExcludedFileCleanupCompleted,
        isDshHistoryStillReferenced: vi.fn(() => false),
      } as unknown as Parameters<DshRuntimeAdapter['setExternalSessionSync']>[0]);

      await adapter.recoverMessageEdit('cw-edit-recover', 'op-recover-1');

      expect(adapter.isInternalDshSession('fork-abandoned')).toBe(true);
      expect(recordLocalBinding).toHaveBeenCalledWith('cw-edit-recover', 'orig-live');
      expect(excludeDshSession).toHaveBeenCalledWith('fork-abandoned', LocalDshExcludedReason.SessionDeleted, {
        coworkSessionId: 'cw-edit-recover',
      });
      await vi.waitFor(() => expect(deleteSessionFiles).toHaveBeenCalledWith('fork-abandoned'));
      expect(markExcludedFileCleanupCompleted).toHaveBeenCalledWith('fork-abandoned');
    } finally {
      db.close();
    }
  });

  test('retries selectModel once when sessionController recovers after transient unavailability', async () => {
    const { store } = createInMemoryStore({
      id: 'transient-sc',
      cwd: '/tmp/work',
      claudeSessionId: DSH_SESSION_ID_PREFIX + 'native-sc',
      messages: [],
    });
    const selectModel = vi.fn()
      .mockRejectedValueOnce(new Error('typert gateway: session/selectModel: active Service "sessionController" is unavailable'))
      .mockResolvedValueOnce({ selected: {} });
    const verifySessionServicesHealth = vi.fn(async () => true);
    const promptSession = vi.fn(async () => ({ accepted: true }));
    const client = {
      selectModel,
      promptSession,
      onWaterfall: () => () => {},
      followSession: async function* () {
        yield { type: 'event', event: { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: 'ok' }] } } } };
        yield { type: 'event', event: { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } } };
      },
    } as unknown as DshTypertClient;
    const adapter = new DshRuntimeAdapter({
      store,
      resolveModelSelection: () => ({ provider: 'lobsterai-server', model: 'yd-fast' }),
      hostManager: {
        start: async () => {},
        isReady: () => true,
        getClient: () => client,
        bindSessionContext: async () => ({}),
        deleteSessionFiles: async () => ({}),
        verifySessionServicesHealth,
      },
    });
    const complete = vi.fn();
    adapter.on('complete', complete);
    await adapter.continueSession('transient-sc', 'hello');
    expect(verifySessionServicesHealth).toHaveBeenCalledOnce();
    expect(selectModel).toHaveBeenCalledTimes(2);
    expect(complete).toHaveBeenCalledOnce();
  });

  test('marks desktop message unsent and suppresses raw typert gateway error when sessionController stays unavailable', async () => {
    const { store, messages } = createInMemoryStore({
      id: 'degraded-sc',
      cwd: '/tmp/work',
      claudeSessionId: DSH_SESSION_ID_PREFIX + 'native-sc-down',
      messages: [
        {
          id: 'desktop-msg-1',
          type: 'user',
          content: 'summarize features',
          timestamp: 1,
          metadata: { submissionOwner: { kind: 'personal', accountId: 'acc-1' } },
        },
      ],
    });
    const selectModel = vi.fn(async () => {
      throw new Error('typert gateway: session/selectModel: active Service "sessionController" is unavailable');
    });
    const verifySessionServicesHealth = vi.fn(async () => false);
    const client = {
      selectModel,
      onWaterfall: () => () => {},
    } as unknown as DshTypertClient;
    const adapter = new DshRuntimeAdapter({
      store,
      resolveModelSelection: () => ({ provider: 'lobsterai-server', model: 'yd-fast' }),
      hostManager: {
        start: async () => {},
        isReady: () => true,
        getClient: () => client,
        bindSessionContext: async () => ({}),
        deleteSessionFiles: async () => ({}),
        verifySessionServicesHealth,
      },
    });
    const errorSpy = vi.fn();
    const stoppedSpy = vi.fn();
    adapter.on('error', errorSpy);
    adapter.on('sessionStopped', stoppedSpy);
    await adapter.continueSession('degraded-sc', 'summarize features', {
      skipInitialUserMessage: true,
      requestId: 'desktop-msg-1',
    });

    expect(verifySessionServicesHealth).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(stoppedSpy).toHaveBeenCalledOnce();
    expect(messages.at(-1)?.metadata?.dshDelivery).toBe(DshDeliveryOutcome.Unsent);
  });

  test('translates raw typert gateway sessionController error to a friendly message for non-desktop turns', async () => {
    const { store } = createInMemoryStore({
      id: 'degraded-sc-im',
      cwd: '/tmp/work',
      claudeSessionId: DSH_SESSION_ID_PREFIX + 'native-sc-im',
      messages: [],
    });
    const selectModel = vi.fn(async () => {
      throw new Error('typert gateway: session/selectModel: active Service "sessionController" is unavailable');
    });
    const verifySessionServicesHealth = vi.fn(async () => false);
    const client = {
      selectModel,
      onWaterfall: () => () => {},
    } as unknown as DshTypertClient;
    const adapter = new DshRuntimeAdapter({
      store,
      resolveModelSelection: () => ({ provider: 'lobsterai-server', model: 'yd-fast' }),
      hostManager: {
        start: async () => {},
        isReady: () => true,
        getClient: () => client,
        bindSessionContext: async () => ({}),
        deleteSessionFiles: async () => ({}),
        verifySessionServicesHealth,
      },
    });
    await expect(adapter.continueSession('degraded-sc-im', 'hello from IM')).rejects.toThrow(/本地对话服务暂时不可用|local chat service is temporarily unavailable/i);
    expect(verifySessionServicesHealth).toHaveBeenCalled();
  });
});
