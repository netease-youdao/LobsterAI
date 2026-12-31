// Handles inbound IM messages forwarded from `@lobsterai/dsh-channels` over
// `/dsh-bridge/channel-event` by routing them through LobsterAI's
// `CoworkStore` + `IMStore` + `DshRuntimeAdapter` pipeline, then sending the
// assistant reply back via `DshChannelsBridge`.

import { randomUUID } from 'node:crypto';

import { classifyErrorKey } from '../../common/coworkErrorClassify';
import { DesktopStopTiming } from '../../shared/cowork/desktopStop';
import {
  buildCoworkImageAttachmentPreviews,
  type CoworkImageAttachmentPayload,
} from '../../shared/cowork/imageAttachments';
import { isPlanCommandPrompt } from '../../shared/cowork/planMode';
import {
  RetainedImPlatform,
  type RetainedImPlatform as RetainedImPlatformType,
} from '../../shared/dshEngine/hostConstants';
import { ImSlashCommand } from '../../shared/im/commands';
import {
  buildFeishuTopicConversationId,
  type FeishuReplyRoute,
  parseFeishuReplyRoute,
} from '../../shared/im/feishuTopicRoute';
import { IM_REPLY_FEEDBACK_PLATFORMS, type ImReplyFeedbackRequest, type ImReplyFeedbackState } from '../../shared/im/replyFeedback';
import { ImPeerKind } from '../../shared/platform';
import type { RemoteOwner } from '../../shared/remote/constants';
import type { CoworkMessage } from '../coworkStore';
import { lookupTranslation, t } from '../i18n';
import type { CoworkLocalMediaAttachment, CoworkRuntime, CoworkRuntimeEvents, CoworkStartOptions } from '../libs/agentEngine/types';
import { isGoalCommandPrompt } from '../libs/dsh/dshGoalPrompt';
import { buildChannelDisplayName } from '../libs/openclawChannelSessionSync';
import { recordImHistoryTurn } from '../remote/automationHistoryLedger';
import { canUseAutomationSource, imAutomationSourceId, prepareAutomationTurn } from '../remote/automationOwnership';
import { payloadHash, sameOwner } from '../remote/canonical';
import { isRetainedImPlatform } from './dshChannelsBridge';
import { type ActiveFeishuHistory, FEISHU_HISTORY_INSTRUCTION } from './feishuHistoryTool';
import { ImApprovalRelay } from './imApprovalRelay';
import { type ParsedImSlashCommand, parseImSlashCommand } from './imCommandParser';
import {
  ImCommandRouter,
  type ImCommandRouterDeps,
  type ImQueueControlPort,
  ImStopOutcome,
} from './imCommandRouter';
import {
  buildMappingPlatform,
  createAndBindImSession,
  type ImRouteCoworkStorePort,
  type ImRouteIMStorePort,
  inboundBot,
  readFeishuThread,
  resolveImConversationRoute,
  resolveImQueueIdentity,
  syncFeishuTopicMappingsAndTitle,
} from './imConversationRoute';
import { type ImInboundInbox, imInboundKey, ImInboundPhase, ImInboundSuperseded } from './imInboundInbox';
import { ImReplyMessageType, isDeepSeekInhouse, stripInhouseThinking, stripThinkingBlocks } from './imReplyGuard';
import { beginImReply, withImReplyFooter } from './imReplyProgress';
import { buildImOriginScheduleDelivery, imScheduleInstruction } from './imScheduledDelivery';
import { ImTurnEventRouter, type ImTurnEvents } from './imTurnEvents';
import { type ImTurnOutcome, ImTurnResult, type ImTurnRuntime, monitorImTurn } from './imTurnMonitor';
import { saveInboundFile } from './inboundFile';
import { canDeliverImFiles, hasImFileReference, imDeliveryInstruction, ImFileDeliveryError, recoverImFileReply, recoverImImageReply } from './outboundFile';
import { popoScheduleGroupRoute } from './popoScheduledDelivery';
import { findLegacyPopoMapping } from './popoSessionMapping';
import type { FeishuOpenClawConfig } from './types';
import { parseWeixinFileKeys } from './weixinFileReferences';

export const DshImAttachmentKind = {
  Voice: 'voice',
  Image: 'image',
  File: 'file',
} as const;
export type DshImAttachmentKind =
  typeof DshImAttachmentKind[keyof typeof DshImAttachmentKind];

export interface DshImVoiceAttachment {
  kind: typeof DshImAttachmentKind.Voice;
  dataBase64?: string;
  encodeType?: number;
  sampleRate?: number;
  playtimeMs?: number;
  error?: string;
}

export interface DshImImageAttachment {
  kind: typeof DshImAttachmentKind.Image;
  mimeType: string;
  dataBase64: string;
  sizeBytes?: number;
  name?: string;
}

interface DshImFileAttachment {
  kind: typeof DshImAttachmentKind.File;
  name: string;
  mimeType: string;
  dataBase64?: string;
  weixinFileKeys?: string[];
}

export type DshImInboundAttachment = DshImVoiceAttachment | DshImImageAttachment | DshImFileAttachment;

export interface DshImInboundEvent {
  platform: string;
  instanceId?: string;
  chatId: string;
  senderId?: string;
  senderName?: string;
  text: string;
  /** Optional raw user text stripped of platform quote/mention wrappers for command parsing. */
  commandText?: string;
  quotedText?: string;
  /** Whether the bot was explicitly addressed in a group message (defaults to true when omitted). */
  addressed?: boolean;
  /** Bot's own username when known (used to filter Telegram `/cmd@other_bot` commands). */
  botUsername?: string;
  attachments?: DshImInboundAttachment[];
  /** The bridge omitted the entire media batch. Never interpret the surviving caption. */
  attachmentLimitExceeded?: boolean;
  messageId?: string;
  quotedFileKeys?: string[];
  chatType?: 'direct' | 'group';
  replyContext?: Record<string, unknown>;
  agentId?: string;
  cwd?: string;
}

export type DshImInboundCoworkStorePort = ImRouteCoworkStorePort;

export interface DshImInboundIMStorePort extends ImRouteIMStorePort {
  getInboundInbox?(): ImInboundInbox;
  getWeixinQuotedFiles(sessionId: string, keys: string[]): CoworkLocalMediaAttachment[];
  getFeishuInstanceConfig(instanceId: string): Pick<FeishuOpenClawConfig, 'streaming' | 'footer'> | null;
}

export type DshImInboundCommandDeps = Pick<
  ImCommandRouterDeps,
  | 'receiptStore'
  | 'getAgentName'
  | 'listAvailableModels'
  | 'resolveEffectiveModel'
  | 'applyModelSelection'
  | 'resetModelToDefault'
  | 'getPermissionPreset'
  | 'setPermissionPreset'
  | 'now'
  | 'modelCacheTtlMs'
>;

export interface DshImInboundHandlerDeps extends DshImInboundCommandDeps {
  isInboundConfigured?: (platform: string, instanceId: string, agentId: string) => boolean;
  canResumeInbound?: (platform: string, instanceId: string, agentId: string) => boolean;
  coworkStore: DshImInboundCoworkStorePort;
  imStore: DshImInboundIMStorePort;
  runtime: ImTurnRuntime & Pick<CoworkRuntime, 'startSession' | 'continueSession'>
    & Partial<Pick<CoworkRuntime, 'stopSession' | 'stopDesktopSession' | 'respondToPermission' | 'compactContext' | 'getContextUsage' | 'resetSessionContext'>>;
  sendReply: (params: {
    platform: string;
    instanceId?: string;
    chatId: string;
    text: string;
    replyContext?: Record<string, unknown>;
    workspaceRoot?: string;
    replyFooter?: string;
    finishText?: (text: string) => Promise<boolean>;
  }) => Promise<unknown>;
  replyFeedback?: (request: ImReplyFeedbackRequest) => Promise<ImReplyFeedbackState>;
  prepareMediaTurn?: (sessionId: string) => Promise<Pick<CoworkStartOptions, 'mediaSelection' | 'bindMediaTurn'>> | undefined;
  getDefaultCwd: (agentId?: string) => string;
  getWeixinOwnerUserId?: (instanceId: string) => string | undefined;
  notifySessionsChanged?: (sessionId: string) => void;
  transcribeVoice?: (attachment: {
    dataBase64: string;
    encodeType?: number;
    sampleRate?: number;
  }) => Promise<string>;
  persistInboundImage?: (
    sessionId: string,
    attachment: Pick<CoworkImageAttachmentPayload, 'mimeType' | 'base64Data' | 'localPath' | 'name'>,
  ) => string | null;
  approvalTimeoutMs?: number;
  /** Delay (ms) to coalesce rapid multi-image / image+text bursts before starting a turn. */
  mediaCoalesceMs?: number;
  /** Maximum total coalesce wait (ms) for a continuous burst before dispatching. */
  maxCoalesceWaitMs?: number;
}

const DEFAULT_MEDIA_COALESCE_MS = 1_200;
const DEFAULT_MAX_COALESCE_WAIT_MS = 4_000;
const MAX_SEEN_MESSAGE_IDS = 512;

type QueuedImEvent = DshImInboundEvent & {
  desktopOwner: RemoteOwner | null;
  receivedAt: number;
  inboxKey?: string;
  recovered?: boolean;
  prepared?: { sessionId: string; requestId: string };
};

const inboxKeys = (events: QueuedImEvent[]) => events.flatMap(event => event.inboxKey ? [event.inboxKey] : []);

function sameDesktopAccount(left: RemoteOwner | null, right: RemoteOwner | null): boolean {
  return left === null ? right === null : sameOwner(left, right);
}

interface ActiveImRun {
  sessionId: string | null;
  requestId?: string;
  consumed?: boolean;
  waitingFor?: { sessionId: string; runId: string };
  declining?: boolean;
  canReply?: () => boolean;
  replyFailed?: boolean;
  unconfirmedStop?: boolean;
  retainInput?: boolean;
  submitted?: boolean;
  submitFailed?: boolean;
  stopping?: { request: Promise<ImStopOutcome>; handoff: Promise<void>; cancelWait: () => void };
  interrupted: boolean;
  finishedWithoutStop?: boolean;
  detach?: () => void;
  discardOnStop?: boolean;
  isNewSessionBarrier?: boolean;
  dispatchedToRuntime: boolean;
  events: QueuedImEvent[];
  latestReplyContext?: Record<string, unknown>;
  feishuHistory?: ActiveFeishuHistory;
}

interface ConversationQueueState {
  pendingEvents: QueuedImEvent[];
  debounceTimer: ReturnType<typeof setTimeout> | null;
  firstPendingAt: number | null;
  activeRun: ActiveImRun | null;
  waiters: Map<QueuedImEvent, () => void>;
}

function parseInboundSlashCommand(event: DshImInboundEvent): ParsedImSlashCommand | null {
  if (event.attachmentLimitExceeded) return null;
  return parseImSlashCommand({
    text: event.text,
    commandText: event.commandText,
    chatType: event.chatType,
    addressed: event.addressed,
    botUsername: event.botUsername,
    hasAttachments: Boolean(event.attachments?.length || event.quotedFileKeys?.length),
  });
}

function sameGroupTurn(first: DshImInboundEvent, next: DshImInboundEvent): boolean {
  return first === next || Boolean(first.senderId && first.senderId === next.senderId
    && inboundBot(first) === inboundBot(next));
}

function hasImage(event: DshImInboundEvent): boolean {
  return Boolean(event.attachments?.some(attachment => attachment.kind === DshImAttachmentKind.Image));
}

function extractTurnReplyText(
  messages: CoworkMessage[],
  beforeMessageIds: ReadonlySet<string>,
  finalOnly: boolean,
): string {
  const parts: string[] = [];
  for (const msg of messages) {
    if (beforeMessageIds.has(msg.id)) continue;
    // Tool planning can arrive as ordinary assistant text, even with isFinal=true.
    if (finalOnly
      && (msg.type === ImReplyMessageType.ToolUse || msg.type === ImReplyMessageType.ToolResult)) {
      parts.length = 0;
      continue;
    }
    if (msg.type !== ImReplyMessageType.Assistant) continue;
    if (msg.metadata?.isThinking === true) continue;
    const cleaned = finalOnly ? msg.content?.trim() : stripThinkingBlocks(msg.content || '');
    if (cleaned) parts.push(cleaned);
  }
  const text = parts.join('\n\n');
  return finalOnly ? stripInhouseThinking(text) : text;
}

function parseAttachments(raw: unknown): DshImInboundAttachment[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const parsed: DshImInboundAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (rec.kind === DshImAttachmentKind.Voice) {
      const dataBase64 = typeof rec.dataBase64 === 'string' && rec.dataBase64.trim()
        ? rec.dataBase64.trim()
        : undefined;
      const error = typeof rec.error === 'string' && rec.error.trim()
        ? rec.error.trim()
        : undefined;
      if (!dataBase64 && !error) continue;
      parsed.push({
        kind: DshImAttachmentKind.Voice,
        ...(dataBase64 ? { dataBase64 } : {}),
        ...(typeof rec.encodeType === 'number' && Number.isFinite(rec.encodeType) ? { encodeType: rec.encodeType } : {}),
        ...(typeof rec.sampleRate === 'number' && Number.isFinite(rec.sampleRate) ? { sampleRate: rec.sampleRate } : {}),
        ...(typeof rec.playtimeMs === 'number' && Number.isFinite(rec.playtimeMs) ? { playtimeMs: rec.playtimeMs } : {}),
        ...(error ? { error } : {}),
      });
    } else if (rec.kind === DshImAttachmentKind.File) {
      const data = typeof rec.dataBase64 === 'string' && !rec.error ? rec.dataBase64 : undefined;
      const weixinFileKeys = parseWeixinFileKeys(rec.weixinFileKeys);
      parsed.push({
        kind: DshImAttachmentKind.File,
        name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : 'attachment',
        mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : 'application/octet-stream',
        dataBase64: data,
        ...(weixinFileKeys ? { weixinFileKeys } : {}),
      });
    } else if (rec.kind === DshImAttachmentKind.Image) {
      const mimeType = typeof rec.mimeType === 'string' ? rec.mimeType.trim() : '';
      const dataBase64 = typeof rec.dataBase64 === 'string' ? rec.dataBase64.trim() : '';
      if (!mimeType || !dataBase64) continue;
      parsed.push({
        kind: DshImAttachmentKind.Image,
        mimeType,
        dataBase64,
        ...(typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes) && rec.sizeBytes > 0
          ? { sizeBytes: rec.sizeBytes }
          : {}),
        ...(typeof rec.name === 'string' && rec.name.trim() ? { name: rec.name.trim() } : {}),
      });
    }
  }
  return parsed;
}

export function parseDshImInboundEvent(payload: unknown): DshImInboundEvent | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const rec = payload as Record<string, unknown>;
  const platform = typeof rec.platform === 'string' ? rec.platform.trim().toLowerCase() : '';
  const chatId = typeof rec.chatId === 'string' ? rec.chatId.trim() : '';
  const text = typeof rec.text === 'string' ? rec.text.trim() : '';
  const attachmentLimitExceeded = rec.attachmentLimitExceeded === true;
  const attachments = attachmentLimitExceeded ? [] : parseAttachments(rec.attachments);
  const quotedFileKeys = platform === RetainedImPlatform.Weixin ? parseWeixinFileKeys(rec.quotedFileKeys) : undefined;
  if (!platform || !isRetainedImPlatform(platform) || !chatId || (!text && attachments.length === 0 && !attachmentLimitExceeded)) {
    return null;
  }
  return {
    platform,
    instanceId: typeof rec.instanceId === 'string' && rec.instanceId.trim()
      ? rec.instanceId.trim()
      : 'default',
    chatId,
    senderId: typeof rec.senderId === 'string' ? rec.senderId.trim() : undefined,
    senderName: typeof rec.senderName === 'string' ? rec.senderName.trim() : undefined,
    text,
    ...(platform === RetainedImPlatform.Feishu && typeof rec.quotedText === 'string'
      ? { quotedText: rec.quotedText.slice(0, 4096) } : {}),
    ...(typeof rec.commandText === 'string' ? { commandText: rec.commandText.trim() } : {}),
    ...(typeof rec.addressed === 'boolean' ? { addressed: rec.addressed } : {}),
    ...(typeof rec.botUsername === 'string' && rec.botUsername.trim()
      ? { botUsername: rec.botUsername.trim() }
      : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(attachmentLimitExceeded ? { attachmentLimitExceeded } : {}),
    ...(quotedFileKeys ? { quotedFileKeys } : {}),
    messageId: typeof rec.messageId === 'string' ? rec.messageId.trim() : undefined,
    chatType: rec.chatType === 'group' ? 'group' : 'direct',
    replyContext: rec.replyContext && typeof rec.replyContext === 'object' && !Array.isArray(rec.replyContext)
      ? (rec.replyContext as Record<string, unknown>)
      : undefined,
    agentId: typeof rec.agentId === 'string' && rec.agentId.trim() ? rec.agentId.trim() : 'main',
    cwd: typeof rec.cwd === 'string' && rec.cwd.trim() ? rec.cwd.trim() : undefined,
  };
}

export function formatImTurnErrorReply(rawError: string, provider?: string): string {
  const trimmed = rawError.trim();
  const key = trimmed ? classifyErrorKey(trimmed, provider) : null;
  if (key) {
    const translated = lookupTranslation(key);
    if (translated) {
      return `⚠️ ${translated}`;
    }
  }
  return `⚠️ ${(trimmed || 'Unknown error').slice(0, 300)}`;
}

export class DshImInboundHandler {
  private readonly deps: DshImInboundHandlerDeps;
  private readonly turnEvents: ImTurnEventRouter;
  private disposed = false;
  private readonly mediaCoalesceMs: number;
  private readonly maxCoalesceWaitMs: number;
  private readonly conversations = new Map<string, ConversationQueueState>();
  private readonly seenMessageIds = new Set<string>();
  private readonly inbox?: ImInboundInbox;
  private readonly queuedKeys = new Set<string>();
  private readonly resumedSources = new Set<string>();
  private readonly pendingNewSessionCommands = new WeakMap<DshImInboundEvent, ParsedImSlashCommand>();
  private readonly approvalRelay: ImApprovalRelay | null;
  private readonly commandRouter: ImCommandRouter;
  private readonly queueControl: ImQueueControlPort;

  constructor(deps: DshImInboundHandlerDeps) {
    this.deps = deps;
    this.inbox = deps.imStore.getInboundInbox?.();
    this.turnEvents = new ImTurnEventRouter(deps.runtime);
    this.mediaCoalesceMs = deps.mediaCoalesceMs ?? DEFAULT_MEDIA_COALESCE_MS;
    this.maxCoalesceWaitMs = deps.maxCoalesceWaitMs ?? DEFAULT_MAX_COALESCE_WAIT_MS;
    this.approvalRelay = typeof deps.runtime.respondToPermission === 'function'
      ? new ImApprovalRelay({
          runtime: deps.runtime as DshImInboundHandlerDeps['runtime'] & Pick<CoworkRuntime, 'respondToPermission'>,
          sendReply: async (params) => {
            if (canUseAutomationSource(deps.coworkStore, imAutomationSourceId(params.platform, params.instanceId))) return deps.sendReply(params);
          },
          ...(deps.approvalTimeoutMs !== undefined ? { timeoutMs: deps.approvalTimeoutMs } : {}),
        })
      : null;
    this.commandRouter = new ImCommandRouter({
      coworkStore: deps.coworkStore,
      imStore: deps.imStore,
      runtime: deps.runtime,
      sendReply: (params) => this.sendReplySafe(
        params.platform,
        params.instanceId,
        params.chatId,
        params.text,
        params.replyContext,
      ),
      getDefaultCwd: deps.getDefaultCwd,
      getWeixinOwnerUserId: deps.getWeixinOwnerUserId,
      notifySessionsChanged: deps.notifySessionsChanged,
      receiptStore: deps.receiptStore,
      getAgentName: deps.getAgentName,
      listAvailableModels: deps.listAvailableModels,
      resolveEffectiveModel: deps.resolveEffectiveModel,
      applyModelSelection: deps.applyModelSelection,
      resetModelToDefault: deps.resetModelToDefault,
      getPermissionPreset: deps.getPermissionPreset,
      setPermissionPreset: deps.setPermissionPreset,
      now: deps.now,
      modelCacheTtlMs: deps.modelCacheTtlMs,
    });
    this.queueControl = {
      getQueueSnapshot: (queueKey) => {
        const state = this.conversations.get(queueKey);
        const activeRun = state?.activeRun ?? null;
        const isBarrier = Boolean(activeRun?.isNewSessionBarrier || this.isNewSessionBarrier(activeRun?.events[0]));
        return {
          hasActiveRun: Boolean(activeRun && !isBarrier),
          activeSessionId: activeRun?.sessionId ?? null,
          activeRequesterSenderId: activeRun?.events[0]?.senderId,
          pendingCount: state?.pendingEvents.length ?? 0,
          hasPendingApproval: Boolean(this.approvalRelay?.hasPendingApproval(queueKey)),
        };
      },
      stopQueue: (queueKey, fallbackSessionId, instanceId) => this.stopConversationQueue(
        queueKey, fallbackSessionId, this.deps.coworkStore.remoteCreationOwner?.() ?? null, instanceId,
      ),
    };
  }

  private isNewSessionBarrier(event: DshImInboundEvent | undefined): boolean {
    return Boolean(event && this.pendingNewSessionCommands.has(event));
  }

  dispose(): void {
    this.disposed = true;
    this.approvalRelay?.dispose();
    for (const state of this.conversations.values()) {
      if (state.debounceTimer) clearTimeout(state.debounceTimer);
      state.pendingEvents.length = 0;
      if (state.activeRun) {
        state.activeRun.interrupted = true;
        state.activeRun.discardOnStop = true;
        state.activeRun.detach?.();
        state.activeRun.stopping?.cancelWait();
      }
      for (const resolve of state.waiters.values()) resolve();
      state.waiters.clear();
    }
    this.conversations.clear();
    this.queuedKeys.clear();
  }

  getFeishuHistory(sessionId: string): ActiveFeishuHistory | undefined {
    for (const { activeRun } of this.conversations.values()) {
      if (activeRun?.sessionId === sessionId && !activeRun.interrupted) return activeRun.feishuHistory;
    }
    return undefined;
  }

  resolveActiveImScheduleDelivery(sessionId: string) {
    for (const { activeRun } of this.conversations.values()) {
      if (activeRun?.sessionId !== sessionId || activeRun.interrupted || !activeRun.dispatchedToRuntime
        || activeRun.canReply?.() === false) continue;
      const event = activeRun.events[activeRun.events.length - 1];
      const platform = event.platform.trim().toLowerCase();
      if (!isRetainedImPlatform(platform)) return undefined;
      const instance = inboundBot(event);
      const sourceId = imAutomationSourceId(platform, instance);
      if (!canUseAutomationSource(this.deps.coworkStore, sourceId)) return undefined;
      let feishuReplyRoute: FeishuReplyRoute | null = null;
      if (platform === RetainedImPlatform.Feishu) {
        const thread = readFeishuThread(event);
        if (thread && !thread.replyToMessageId) {
          const topicConversationId = buildFeishuTopicConversationId(event.chatId.trim(), thread.threadId);
          const mappingPlatform = buildMappingPlatform(platform, instance);
          const cached = this.deps.imStore.getConversationReplyRoute(mappingPlatform, topicConversationId)
            ?? (mappingPlatform !== platform
              ? this.deps.imStore.getConversationReplyRoute(platform, topicConversationId)
              : null);
          if (cached?.to) {
            feishuReplyRoute = parseFeishuReplyRoute(cached.to);
          }
        }
      }
      return buildImOriginScheduleDelivery({ ...event, instanceId: instance }, { feishuReplyRoute });
    }
    return undefined;
  }

  resolvePopoScheduleGroup(sessionId: string, group: string) {
    for (const { activeRun } of this.conversations.values()) {
      if (activeRun?.sessionId !== sessionId || activeRun.interrupted || !activeRun.dispatchedToRuntime
        || activeRun.canReply?.() === false) continue;
      const event = activeRun.events[activeRun.events.length - 1];
      const instance = inboundBot(event);
      const agent = event.agentId || 'main';
      return popoScheduleGroupRoute({ ...event, instanceId: instance }, group, id => {
        const platform = buildMappingPlatform(RetainedImPlatform.Popo, instance);
        const store = this.deps.imStore;
        return Boolean(store.getSessionMapping(`${ImPeerKind.Group}:${id}`, platform, agent)
          || findLegacyPopoMapping(store, instance, ImPeerKind.Group, id, agent));
      });
    }
    return undefined;
  }

  /** Replay only durable, never-submitted messages for the current account. */
  resumePending(platform?: string, instanceId?: string): number {
    if (!this.inbox || this.disposed) return 0;
    const store = this.deps.coworkStore;
    const desktopOwner = store.remoteCreationOwner?.() ?? null;
    let count = 0;
    const queues = new Set<string>();
    for (const row of this.inbox.pending(desktopOwner, platform, instanceId)) {
      if (this.queuedKeys.has(row.key)
        || !canUseAutomationSource(store, imAutomationSourceId(row.platform, row.instanceId))) continue;
      let inbound: DshImInboundEvent | null;
      let pendingReset: boolean;
      try {
        const payload = JSON.parse(row.payload);
        inbound = parseDshImInboundEvent(payload);
        pendingReset = payload?.pendingReset === true;
      } catch { continue; }
      if (!inbound || inbound.platform !== row.platform || inboundBot(inbound) !== row.instanceId
        || (inbound.messageId && imInboundKey(inbound, desktopOwner) !== row.key)
        || this.deps.isInboundConfigured?.(row.platform, row.instanceId, inbound.agentId || 'main') === false
        || this.deps.canResumeInbound?.(row.platform, row.instanceId, inbound.agentId || 'main') === false) continue;
      const command = parseInboundSlashCommand(inbound);
      if (pendingReset ? command?.command !== ImSlashCommand.New || !command.args || row.requestId : command) continue;
      const identity = resolveImQueueIdentity(inbound, this.deps.imStore);
      if (!identity) continue;
      if (inbound.attachmentLimitExceeded) {
        void this.declineOversized({ ...inbound, desktopOwner, receivedAt: row.receivedAt }, row.key);
        count++;
        continue;
      }
      this.queuedKeys.add(row.key);
      const prepared = row.sessionId && row.requestId ? { sessionId: row.sessionId, requestId: row.requestId } : undefined;
      const event = { ...inbound, desktopOwner, receivedAt: row.receivedAt, inboxKey: row.key, prepared, recovered: true };
      if (command) this.pendingNewSessionCommands.set(event, command);
      void this.enqueueConversationEvent(identity.queueKey, event, { interruptActiveRun: false, deferDrain: true });
      queues.add(identity.queueKey);
      count++;
    }
    // Restore a previously prepared multi-message batch before draining its first item.
    for (const queueKey of queues) this.scheduleDrain(queueKey, this.conversations.get(queueKey)!);
    return count;
  }

  private remember(key: string): void {
    this.seenMessageIds.add(key);
    if (this.seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest !== undefined) this.seenMessageIds.delete(oldest);
    }
  }

  private release(state: ConversationQueueState, event: QueuedImEvent): void {
    if (event.inboxKey) {
      this.queuedKeys.delete(event.inboxKey);
      if (!this.inbox) this.remember(event.inboxKey);
    }
    state.waiters.get(event)?.();
    state.waiters.delete(event);
  }

  // Reject separately, including while another message is awaiting approval.
  // A caption such as "/stop" or "1" is not a command or a permission decision.
  private async declineOversized(event: QueuedImEvent, key: string): Promise<void> {
    this.queuedKeys.add(key);
    try {
      const sent = await this.sendReplySafe(event.platform, inboundBot(event), event.chatId,
        t('imAttachmentBatchTooLarge'), event.replyContext, undefined, undefined,
        () => sameDesktopAccount(event.desktopOwner, this.deps.coworkStore.remoteCreationOwner?.() ?? null));
      if (!this.disposed) {
        if (sent) this.closeInbox([key], ImInboundPhase.Declined);
        else this.holdInbox([key]);
      }
    } finally {
      this.queuedKeys.delete(key);
      if (!this.inbox) this.remember(key);
    }
  }

  enqueue(inbound: DshImInboundEvent): Promise<void> {
    if (this.disposed) throw new Error('IM inbound handler is closed');
    const desktopOwner = this.deps.coworkStore.remoteCreationOwner?.() ?? null;
    const event: QueuedImEvent = { ...inbound, desktopOwner, receivedAt: Date.now() };
    const platform = event.platform.trim().toLowerCase();
    const instanceId = inboundBot(event);
    const agentId = event.agentId?.trim() || 'main';

    const sourceId = imAutomationSourceId(platform, instanceId);
    if (!canUseAutomationSource(this.deps.coworkStore, sourceId)
      || this.deps.isInboundConfigured?.(platform, instanceId, agentId) === false) {
      throw new Error('IM source access denied');
    }
    const parsedCommand = parseInboundSlashCommand(event);
    const sourceKey = payloadHash([desktopOwner, sourceId, agentId]);
    // During bootstrap the channel may receive B while an earlier A is still
    // waiting for the host. Persist B in the same FIFO instead of bypassing A.
    const resetWithPrompt = parsedCommand?.command === ImSlashCommand.New && !!parsedCommand.args;
    const durable = this.inbox && (!parsedCommand || resetWithPrompt);
    const defer = durable && this.deps.canResumeInbound?.(platform, instanceId, agentId) === false;
    if (defer) this.resumedSources.delete(sourceKey);
    else if (durable && !event.attachmentLimitExceeded && !this.resumedSources.has(sourceKey)) {
      this.resumePending(platform, instanceId);
      this.resumedSources.add(sourceKey);
    }
    const key = imInboundKey(event, desktopOwner);
    if (this.queuedKeys.has(key) || this.seenMessageIds.has(key) || this.inbox?.has(key)) return Promise.resolve();

    const identity = resolveImQueueIdentity(event, this.deps.imStore);
    if (!identity) throw new Error('IM conversation unavailable');
    const { queueKey } = identity;
    if (event.attachmentLimitExceeded) {
      if (this.inbox && !this.inbox.accept(key, inbound, desktopOwner, event.receivedAt)) return Promise.resolve();
      return defer ? Promise.resolve() : this.declineOversized(event, key);
    }

    if (parsedCommand) {
      if (event.messageId && !durable) this.remember(key);
      console.debug(
        `[DshImInbound] Dispatching slash command platform=${platform} instance=${instanceId} command=${parsedCommand.command} messageId=${event.messageId ?? 'none'}`,
      );
      const store = this.deps.coworkStore;
      if (store.agentOwnership?.canView(agentId, store.remote?.sourceOwner(sourceId) ?? null) === false) {
        console.warn(`[DshImInbound] Command agent access denied platform=${platform} agent=${agentId}`);
        return Promise.resolve();
      }
      if (parsedCommand.command === ImSlashCommand.New) {
        if (!this.commandRouter.isCommandAuthorized(event, parsedCommand)) {
          return this.commandRouter.sendPermissionDenied(event);
        }
        const replayed = this.commandRouter.consumeSyncReplayReceipt(event, parsedCommand);
        if (replayed) {
          return this.commandRouter.sendReplyText(event, replayed.replyText);
        }
        const current = this.conversations.get(queueKey)?.activeRun;
        if (current && (current.waitingFor || current.canReply?.() === false || !sameDesktopAccount(current.events[0].desktopOwner, desktopOwner)
          || inboundBot(current.events[0]) !== instanceId)) {
          return this.commandRouter.declineNewSession(event, parsedCommand, current.waitingFor?.sessionId ?? null);
        }
        if (this.inbox && resetWithPrompt) {
          if (!this.inbox.accept(key, inbound, desktopOwner, event.receivedAt, true) || defer) return Promise.resolve();
          event.inboxKey = key;
          this.queuedKeys.add(key);
        }
        this.approvalRelay?.cancelPendingForQueue(queueKey, t('imCommandNewCancelledApprovalReason'));
        this.pendingNewSessionCommands.set(event, parsedCommand);
        return this.enqueueConversationEvent(queueKey, event, { interruptActiveRun: true });
      }
      return this.commandRouter.handleImmediate(event, parsedCommand, queueKey, this.queueControl);
    }

    // If an approval request is currently awaiting confirmation for this IM
    // conversation, intercept the reply instead of interrupting the active turn.
    const activeRun = this.conversations.get(queueKey)?.activeRun;
    let interruptActiveRun = true;
    if (activeRun && sameDesktopAccount(desktopOwner, activeRun.events[0].desktopOwner)
      && inboundBot(activeRun.events[0]) === instanceId && this.approvalRelay?.hasPendingApproval(queueKey)) {
      const route = this.approvalRelay.shouldIntercept(queueKey, event);
      if (route.handled) {
        if (event.messageId) {
          if (this.inbox && !this.inbox.consumeApproval(key, event, desktopOwner, event.receivedAt)) return Promise.resolve();
          if (!this.inbox) this.remember(key);
        }
        return this.approvalRelay.tryHandleInboundReply(queueKey, {
          text: event.text,
          senderId: event.senderId,
          chatType: event.chatType,
          replyContext: event.replyContext,
          onReplyContextUpdated: (updated) => { activeRun.latestReplyContext = updated; },
        }).then((): void => undefined);
      }
      interruptActiveRun = !route.ignoredUnauthorizedSender;
    }

    // The channel bridge acknowledges immediately after this synchronous write.
    if (this.inbox && !this.inbox.accept(key, inbound, desktopOwner, event.receivedAt)) return Promise.resolve();
    if (defer) return Promise.resolve();
    this.queuedKeys.add(key);
    event.inboxKey = key;
    return this.enqueueConversationEvent(queueKey, event, { interruptActiveRun });
  }

  private holdInbox(keys: string[], requestId?: string): void {
    try {
      this.inbox?.review(keys, requestId);
    } catch {
      console.error('[DshImInbound] Unable to record unresolved delivery');
    }
  }

  private closeInbox(...args: Parameters<ImInboundInbox['close']>): boolean {
    if (!this.inbox || !args[0].length) return true;
    try {
      this.inbox.close(...args);
      return true;
    } catch {
      console.error('[DshImInbound] Unable to finalize delivery');
      this.holdInbox(args[0], args[2]);
      return false;
    }
  }

  private async requestStopSession(sessionId: string): Promise<ImStopOutcome> {
    try {
      if (this.deps.runtime.stopDesktopSession) {
        if (await this.deps.runtime.stopDesktopSession(sessionId)) return ImStopOutcome.StopRequested;
        console.warn(`[DshImInbound] Stop unconfirmed for session ${sessionId}`);
      } else if (this.deps.runtime.stopSession) {
        this.deps.runtime.stopSession(sessionId);
        if (!this.deps.runtime.isSessionActive?.(sessionId)) return ImStopOutcome.StopRequested;
      }
    } catch (error) {
      console.warn(`[DshImInbound] Failed to stop session ${sessionId}`, error);
    }
    return ImStopOutcome.StopUnavailable;
  }

  // sessionStopped ends the stream before DSH has necessarily drained its inbox.
  // Keep the handoff tied to the interrupted request even after its monitor closes.
  private stopActiveRun(state: ConversationQueueState, run: ActiveImRun, sessionId: string): Promise<ImStopOutcome> {
    if (run.stopping) return run.stopping.request;
    // If stop wins while the adapter prepares a user row, no later callback or
    // restart may send that prompt. Already-submitted rows are unaffected.
    this.closeInbox(inboxKeys(run.events), ImInboundPhase.Declined, run.requestId);
    const scope = this.turnEvents.open(sessionId);
    const { promise, resolve } = Promise.withResolvers<ImStopOutcome>();
    // Delivery only bounds one RPC. A valid stop may need additional probes.
    const timeout = setTimeout(() => resolve(ImStopOutcome.StopUnavailable), DesktopStopTiming.Recovery);
    timeout.unref?.();
    const cancelWait = () => resolve(ImStopOutcome.StopUnavailable);
    scope.events.on('runTermination', (_, requestId) => {
      if (requestId && requestId === run.requestId && !this.deps.runtime.isSessionActive?.(sessionId)) {
        resolve(ImStopOutcome.StopRequested);
      }
    });
    const handoff = promise.then(async outcome => {
      clearTimeout(timeout);
      scope.close();
      if (outcome === ImStopOutcome.StopUnavailable && !this.disposed && !run.finishedWithoutStop) {
        run.unconfirmedStop = true;
        // Never replay dispatched work. Decline only the new, unsent messages.
        const declined = state.pendingEvents.filter(event => sameDesktopAccount(event.desktopOwner, run.events[0].desktopOwner));
        const closed = this.closeInbox(inboxKeys(declined), ImInboundPhase.Declined);
        state.pendingEvents = state.pendingEvents.filter(event => !sameDesktopAccount(event.desktopOwner, run.events[0].desktopOwner));
        if (!state.pendingEvents.length) state.firstPendingAt = null;
        for (const event of declined) {
          await this.replyNotAccepted(event, !closed);
          this.release(state, event);
        }
        run.stopping = undefined;
      }
    });
    // /stop gets the actual engine response, even if the queue wait expires first.
    const request = this.requestStopSession(sessionId);
    run.stopping = { request, handoff, cancelWait };
    void request.then(outcome => {
      if (outcome === ImStopOutcome.StopRequested) {
        run.unconfirmedStop = false;
        run.detach?.();
        resolve(outcome);
      } else if (!state.pendingEvents.length) cancelWait();
    });
    return request;
  }

  private async replyNotAccepted(event: QueuedImEvent, unconfirmed = false): Promise<void> {
    await this.sendReplySafe(event.platform.trim().toLowerCase(), inboundBot(event), event.chatId.trim(),
      t(unconfirmed ? 'imReplyDeliveryUnconfirmed' : 'imReplyPreviousRunPending'), event.replyContext, undefined, undefined,
      () => sameDesktopAccount(event.desktopOwner, this.deps.coworkStore.remoteCreationOwner?.() ?? null));
  }

  // The stream can publish complete before the bound run is durably terminal.
  // Recheck the ledger after the notification, never release on the event alone.
  private async waitForPreviousRun(run: ActiveImRun, sessionId: string, runId: string): Promise<void> {
    run.waitingFor = { sessionId, runId };
    const scope = this.turnEvents.open(sessionId);
    const { promise, resolve } = Promise.withResolvers<void>();
    const timeout = setTimeout(resolve, DesktopStopTiming.Recovery);
    timeout.unref?.();
    run.detach = resolve;
    const check = () => {
      try {
        if (!this.deps.coworkStore.remote?.activeDecisionRun(sessionId)) resolve();
      } catch { resolve(); } // The caller revalidates the session before dispatch.
    };
    scope.events.on('runTermination', check);
    // A cold recovery can settle the ledger without a live stream notification.
    const poll = setInterval(check, DesktopStopTiming.Delivery);
    poll.unref?.();
    try {
      await promise;
    } finally {
      run.waitingFor = undefined;
      run.detach = undefined;
      clearInterval(poll);
      clearTimeout(timeout);
      scope.close();
    }
  }

  private hasPreviousRun(sessionId: string): boolean {
    return Boolean(this.deps.runtime.isSessionActive?.(sessionId)
      || this.deps.coworkStore.remote?.activeDecisionRun(sessionId));
  }

  private async stopConversationQueue(
    queueKey: string,
    fallbackSessionId: string | null,
    desktopOwner: RemoteOwner | null,
    instanceId: string,
  ): Promise<ImStopOutcome> {
    const state = this.conversations.get(queueKey);
    const matches = (event: QueuedImEvent) => sameDesktopAccount(desktopOwner, event.desktopOwner)
      && inboundBot(event) === instanceId;
    const cancelledApproval = Boolean((!state?.activeRun || matches(state.activeRun.events[0]))
      && this.approvalRelay?.cancelPendingForQueue(queueKey, t('imCommandStopCancelledApprovalReason')));
    // /stop may be the first delivery after restart, before channel-ready.
    // Cancel cold work here instead of waking it up to process the command.
    const cold: string[] = [];
    for (const row of this.inbox?.pending(desktopOwner, undefined, instanceId) ?? []) {
      if (this.queuedKeys.has(row.key)) continue;
      let event: DshImInboundEvent | null;
      try { event = parseDshImInboundEvent(JSON.parse(row.payload)); } catch { continue; }
      if (event && resolveImQueueIdentity(event, this.deps.imStore)?.queueKey === queueKey) cold.push(row.key);
    }
    this.closeInbox(cold, ImInboundPhase.Declined);
    if (!state) {
      if (fallbackSessionId && this.hasPreviousRun(fallbackSessionId)) return this.requestStopSession(fallbackSessionId);
      return cancelledApproval || cold.length ? ImStopOutcome.StoppedPending : ImStopOutcome.NothingToStop;
    }

    const active = state.activeRun;
    const pendingBarriers = state.pendingEvents.filter(
      (ev) => this.isNewSessionBarrier(ev) || !matches(ev),
    );
    const cancelled = state.pendingEvents.filter(ev => !this.isNewSessionBarrier(ev) && matches(ev));
    const cancelledPending = cancelled.length > 0 || cold.length > 0;
    this.closeInbox(inboxKeys(cancelled), ImInboundPhase.Declined);
    for (const event of cancelled) this.release(state, event);
    state.pendingEvents = pendingBarriers;

    if (!active || !matches(active.events[0])
      || active.isNewSessionBarrier || this.isNewSessionBarrier(active.events[0])) {
      if (!active && state.debounceTimer) {
        clearTimeout(state.debounceTimer);
        state.debounceTimer = null;
        this.scheduleDrain(queueKey, state);
        this.settleIfIdle(queueKey, state);
      }
      if (cancelledPending || cancelledApproval) {
        return ImStopOutcome.StoppedPending;
      }
      if (!active && fallbackSessionId && this.hasPreviousRun(fallbackSessionId)) {
        return this.requestStopSession(fallbackSessionId);
      }
      return ImStopOutcome.NothingToStop;
    }

    if (active.dispatchedToRuntime && active.sessionId) {
      const queueOutcome = cancelledPending || cancelledApproval ? ImStopOutcome.StoppedPending : ImStopOutcome.NothingToStop;
      if (active.finishedWithoutStop) return queueOutcome;
      const outcome = await this.stopActiveRun(state, active, active.sessionId);
      return active.finishedWithoutStop ? queueOutcome : outcome;
    }
    this.closeInbox(inboxKeys(active.events), ImInboundPhase.Declined);
    active.discardOnStop = true;
    active.interrupted = true;
    if (active.waitingFor) {
      const { sessionId, runId } = active.waitingFor;
      const current = this.deps.coworkStore.remote?.activeDecisionRun(sessionId);
      active.detach?.();
      if (current && current.runId === runId && fallbackSessionId === sessionId) {
        return this.requestStopSession(sessionId);
      }
      if (current) return ImStopOutcome.StopUnavailable;
    }
    return ImStopOutcome.StoppedPending;
  }

  private enqueueConversationEvent(
    queueKey: string,
    event: QueuedImEvent,
    options: { interruptActiveRun: boolean; deferDrain?: boolean },
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();
    let state = this.conversations.get(queueKey);
    if (!state) {
      state = {
        pendingEvents: [],
        debounceTimer: null,
        firstPendingAt: null,
        activeRun: null,
        waiters: new Map(),
      };
      this.conversations.set(queueKey, state);
    }

    const completion = new Promise<void>((resolve) => {
      state!.waiters.set(event, resolve);
    });

    state.pendingEvents.push(event);
    if (state.firstPendingAt === null) {
      state.firstPendingAt = Date.now();
    }

    const activeRun = state.activeRun;
    if (activeRun && sameDesktopAccount(event.desktopOwner, activeRun.events[0].desktopOwner)) {
      // A single group sender can be an alert bot forwarding unrelated requests.
      // Even in DMs, dispatch/acceptance only proves queueing, not consumption.
      const isIncomingNewBarrier = this.isNewSessionBarrier(event);
      const canInterrupt = !activeRun.declining && activeRun.canReply?.() !== false && (isIncomingNewBarrier
        || (!activeRun.waitingFor && event.chatType !== ImPeerKind.Group && (!activeRun.dispatchedToRuntime
          || (activeRun.consumed && state.pendingEvents.length === 1))));
      if (!activeRun.isNewSessionBarrier && canInterrupt && options.interruptActiveRun && !activeRun.interrupted) {
        if (!activeRun.dispatchedToRuntime) {
          if (isIncomingNewBarrier) this.closeInbox(inboxKeys(activeRun.events), ImInboundPhase.Declined);
          activeRun.interrupted = true;
          activeRun.discardOnStop = isIncomingNewBarrier;
          activeRun.detach?.();
        } else if (activeRun.sessionId && activeRun.detach) {
          void this.stopActiveRun(state, activeRun, activeRun.sessionId);
        }
      }
    } else if (!activeRun && !options.deferDrain) {
      this.scheduleDrain(queueKey, state);
    }

    return completion;
  }

  private scheduleDrain(queueKey: string, state: ConversationQueueState): void {
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    if (state.activeRun || state.pendingEvents.length === 0) return;

    const first = state.pendingEvents[0];
    const hasImageAttachment = first.chatType === ImPeerKind.Group ? hasImage(first) : state.pendingEvents.some(hasImage);
    let delayMs = 0;
    if (hasImageAttachment && this.mediaCoalesceMs > 0) {
      const elapsed = Date.now() - (state.firstPendingAt ?? first.receivedAt);
      const remainingCap = Math.max(0, this.maxCoalesceWaitMs - elapsed);
      delayMs = Math.min(this.mediaCoalesceMs, remainingCap);
    }

    if (delayMs > 0) {
      state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null;
        void this.drainConversation(queueKey);
      }, delayMs);
      state.debounceTimer.unref?.();
    } else {
      void this.drainConversation(queueKey);
    }
  }

  private settleIfIdle(queueKey: string, state: ConversationQueueState): void {
    if (state.activeRun || state.pendingEvents.length > 0 || state.debounceTimer) {
      return;
    }
    if (this.conversations.get(queueKey) === state) {
      this.conversations.delete(queueKey);
    }
    for (const resolve of state.waiters.values()) resolve();
    state.waiters.clear();
  }

  private async drainConversation(queueKey: string): Promise<void> {
    const state = this.conversations.get(queueKey);
    if (!state || state.activeRun) return;
    if (state.pendingEvents.length === 0) {
      this.settleIfIdle(queueKey, state);
      return;
    }

    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }

    // Group text events are independent turns. An image burst from one sender
    // to one bot can include a single trailing caption.
    const first = state.pendingEvents[0];
    let count = 1;
    while (count < state.pendingEvents.length) {
      const event = state.pendingEvents[count];
      if (!sameDesktopAccount(first.desktopOwner, event.desktopOwner)
        || first.prepared?.requestId !== event.prepared?.requestId
        || first.recovered !== event.recovered
        || this.isNewSessionBarrier(first) || this.isNewSessionBarrier(event)) break;
      if (first.chatType === ImPeerKind.Group || (first.recovered && !first.prepared)) {
        const previous = state.pendingEvents[count - 1];
        if (!hasImage(first) || !sameGroupTurn(first, event) || previous.text.trim()
          || event.receivedAt - first.receivedAt > this.maxCoalesceWaitMs
          || event.receivedAt - previous.receivedAt > this.mediaCoalesceMs) break;
        if (!hasImage(event)) {
          if (!event.attachments?.length && !event.quotedFileKeys?.length) count++;
          break;
        }
      }
      count++;
    }
    const batch = state.pendingEvents.splice(0, count);
    state.firstPendingAt = null;
    const run: ActiveImRun = {
      sessionId: null,
      interrupted: false,
      isNewSessionBarrier: batch.length === 1 && this.isNewSessionBarrier(batch[0]),
      dispatchedToRuntime: false,
      events: batch,
    };
    state.activeRun = run;

    try {
      await this.processBatch(batch, run, queueKey);
    } catch (error) {
      if (error instanceof ImInboundSuperseded) {
        run.retainInput = true;
        return;
      }
      console.error(`[DshImInbound] Unexpected turn failure platform=${first.platform} submitted=${!!run.submitted}`);
      // An exception is not a refusal. A queued/preparing input still has
      // positive proof of non-dispatch; keep it for a later recovery pass.
      run.retainInput = true;
      if (!run.interrupted && !this.disposed) {
        run.declining = true;
        if (run.submitted) this.holdInbox(inboxKeys(batch), run.requestId);
        for (const event of batch) await this.replyNotAccepted(event, true);
      }
    } finally {
      if (run.stopping) await run.stopping.handoff;
      if (state.activeRun === run) {
        state.activeRun = null;
      }
      // If interrupted before this batch even dispatched to the runtime (e.g.
      // during voice ASR), preserve its events ahead of the newer pending ones.
      if (run.interrupted && !run.dispatchedToRuntime && !run.discardOnStop && !run.isNewSessionBarrier) {
        state.pendingEvents.unshift(...run.events);
        if (state.firstPendingAt === null) {
          state.firstPendingAt = Date.now();
        }
      } else {
        // An account switch or shutdown must leave never-submitted work queued.
        try {
          if (!this.disposed && !run.retainInput && !run.declining && (!run.unconfirmedStop || run.finishedWithoutStop)
            && (run.dispatchedToRuntime || sameDesktopAccount(first.desktopOwner, this.deps.coworkStore.remoteCreationOwner?.() ?? null))) {
            this.closeInbox(inboxKeys(batch), !run.dispatchedToRuntime ? ImInboundPhase.Declined
              : run.replyFailed ? ImInboundPhase.ReplyFailed : ImInboundPhase.Settled, run.requestId);
          }
        } catch {
          console.error('[DshImInbound] Unable to check delivery owner at completion');
        }
        for (const event of batch) this.release(state, event);
      }
      if (state.pendingEvents.length > 0) {
        this.scheduleDrain(queueKey, state);
      } else {
        this.settleIfIdle(queueKey, state);
      }
    }
  }

  private async sendReplySafe(
    platform: string,
    instanceId: string,
    chatId: string,
    text: string,
    replyContext?: Record<string, unknown>,
    workspaceRoot?: string,
    finishText?: (text: string) => Promise<boolean>,
    canAccess?: () => boolean,
    replyFooter?: string,
  ): Promise<boolean> {
    if (this.disposed) return false;
    try {
      if (canAccess?.() === false || !canUseAutomationSource(this.deps.coworkStore, imAutomationSourceId(platform, instanceId))) {
        console.warn(`[DshImInbound] Reply suppressed by access check platform=${platform} instance=${instanceId}`);
        return false;
      }
      await this.deps.sendReply({
        platform,
        instanceId,
        chatId,
        text,
        replyContext,
        ...(replyFooter ? { replyFooter } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
        ...(finishText ? { finishText } : {}),
      });
      return true;
    } catch (sendErr) {
      console.error(`[DshImInbound] Failed to send reply to ${platform}:${instanceId}:`, sendErr);
      if (sendErr instanceof ImFileDeliveryError) {
        const errorText = t('imFileSendFailed', { name: sendErr.fileName });
        if (!await finishText?.(errorText)) await this.sendReplySafe(platform, instanceId, chatId, errorText, replyContext, undefined, undefined, canAccess);
      } else {
        await finishText?.('');
      }
      return false;
    }
  }

  private async processBatch(batch: QueuedImEvent[], run: ActiveImRun, queueKey: string): Promise<void> {
    if (batch.length === 0) return;

    const newSessionCommand = run.isNewSessionBarrier && batch.length === 1
      ? this.pendingNewSessionCommands.get(batch[0])
      : undefined;
    if (newSessionCommand) {
      try {
        const event = batch[0];
        const store = this.deps.coworkStore;
        const sourceId = imAutomationSourceId(event.platform, inboundBot(event));
        if (!sameDesktopAccount(event.desktopOwner, store.remoteCreationOwner?.() ?? null)
          || !canUseAutomationSource(store, sourceId)
          || store.agentOwnership?.canView(event.agentId || 'main', store.remote?.sourceOwner(sourceId) ?? null) === false) return;
        const inbox = this.inbox;
        const key = event.inboxKey;
        const onReset = inbox && key ? (sessionId: string | null, followup?: QueuedImEvent) => {
          const prompt = followup ? parseDshImInboundEvent({ ...followup, messageId: event.messageId }) : undefined;
          if (prompt === null) throw new Error('Invalid IM reset prompt');
          inbox.finishReset(key, run.requestId!, sessionId, prompt);
        } : undefined;
        if (inbox && key) {
          if (!this.commandRouter.isCommandAuthorized(event, newSessionCommand)) {
            await this.commandRouter.sendPermissionDenied(event);
            return;
          }
          run.requestId = inbox.beginReset(key);
          run.submitted = true;
        }
        const result = await this.commandRouter.executeNewSession(event, newSessionCommand, onReset);
        if (result.followupEvent) {
          const state = this.conversations.get(queueKey);
          if (state) {
            const followup = result.followupEvent;
            // Transfer the live delivery key to the prompt until it settles.
            delete event.inboxKey;
            const resolve = state.waiters.get(batch[0]);
            if (resolve) {
              state.waiters.delete(batch[0]);
              state.waiters.set(followup, resolve);
            }
            state.pendingEvents.unshift(followup);
            if (state.firstPendingAt === null) {
              state.firstPendingAt = Date.now();
            }
          }
        }
      } finally {
        this.pendingNewSessionCommands.delete(batch[0]);
      }
      return;
    }

    const latestEvent = batch[batch.length - 1];
    const platform = latestEvent.platform.trim().toLowerCase();
    if (!isRetainedImPlatform(platform)) return;

    const instanceId = inboundBot(latestEvent);
    const agentId = latestEvent.agentId?.trim() || 'main';
    const sourceId = imAutomationSourceId(platform, instanceId);
    const store = this.deps.coworkStore;
    const currentOwner = latestEvent.desktopOwner;
    const isCurrentAccount = () => !this.disposed && sameDesktopAccount(currentOwner, store.remoteCreationOwner?.() ?? null);
    const deferOffline = () => {
      if (!this.inbox || !latestEvent.inboxKey || this.deps.canResumeInbound?.(platform, instanceId, agentId) !== false) return false;
      this.resumedSources.delete(payloadHash([currentOwner, sourceId, agentId]));
      run.retainInput = true;
      return true;
    };
    if (!isCurrentAccount() || deferOffline()) return;
    if (!canUseAutomationSource(store, sourceId)) return;
    const chatId = latestEvent.chatId.trim();
    if (!chatId) return;

    const latestReplyContext = [...batch].reverse().find((ev) => ev.replyContext)?.replyContext;
    run.latestReplyContext = latestReplyContext;
    const senderName = [...batch].reverse().find((ev) => ev.senderName)?.senderName;
    const eventCwd = [...batch].reverse().find((ev) => ev.cwd)?.cwd;
    const remote = store.remote;
    const resolveRoute = () => resolveImConversationRoute(latestEvent, {
      coworkStore: store,
      imStore: this.deps.imStore,
      getDefaultCwd: this.deps.getDefaultCwd,
      getWeixinOwnerUserId: this.deps.getWeixinOwnerUserId,
      senderNameOverride: senderName,
      cwdOverride: eventCwd,
      currentOwner,
      isCurrentAccount,
    });

    // Voice transcription and file writes may yield while another bot creates a
    // shared route or the desktop switches accounts. Resolve again before reuse.
    const hasAttachments = batch.some(event => event.attachments?.length);
    const initialRoute = hasAttachments ? resolveRoute() : undefined;
    if (initialRoute === null) return;
    const canProcessAttachments = () => {
      if (!isCurrentAccount() || !canUseAutomationSource(store, sourceId)) return false;
      if (initialRoute?.restored) return initialRoute.restored.canReplace();
      if (!initialRoute?.canResumeClaim) return true;
      return !!initialRoute.existingSession && initialRoute.canResumeClaim(initialRoute.existingSession.id);
    };
    const textParts: string[] = [];
    const historyTextLengths: number[] = [];
    const imageAttachments: CoworkImageAttachmentPayload[] = [];
    const files: CoworkLocalMediaAttachment[] = [];
    const fileErrors: string[] = [];
    const resolvedCwd = eventCwd || this.deps.getDefaultCwd(agentId);
    let lastVoiceErrorKind: 'download' | 'transcribe' | null = null;

    for (const event of batch) {
      if (run.interrupted) return;

      let eventText = event.text.trim();
      const voiceAttachment = event.attachments?.find(
        (att): att is DshImVoiceAttachment => att.kind === DshImAttachmentKind.Voice,
      );

      if (!eventText && voiceAttachment) {
        if (voiceAttachment.error || !voiceAttachment.dataBase64) {
          console.warn(
            `[DshImInbound] Voice attachment unavailable platform=${platform} hasError=${!!voiceAttachment.error}`,
          );
          lastVoiceErrorKind = 'download';
        } else if (!this.deps.transcribeVoice) {
          console.warn(
            `[DshImInbound] Voice transcription is not configured platform=${platform}`,
          );
          lastVoiceErrorKind = 'transcribe';
        } else {
          try {
            const transcript = (
              await this.deps.transcribeVoice({
                dataBase64: voiceAttachment.dataBase64,
                encodeType: voiceAttachment.encodeType,
                sampleRate: voiceAttachment.sampleRate,
              })
            ).trim();
            if (run.interrupted) return;
            if (!transcript) {
              throw new Error('ASR returned empty transcript');
            }
            eventText = transcript;
            console.debug(
              `[DshImInbound] Transcribed voice message platform=${platform} chars=${eventText.length}`,
            );
          } catch (err) {
            console.warn(
              `[DshImInbound] Voice transcription failed platform=${platform}`,
              err instanceof Error ? err.message : String(err),
            );
            lastVoiceErrorKind = 'transcribe';
          }
          if (!canProcessAttachments()) return;
        }
      }

      if (eventText) {
        const speaker = event.chatType === ImPeerKind.Group ? event.senderName || event.senderId : undefined;
        historyTextLengths.push(eventText.length);
        textParts.push(speaker ? `[${speaker}] ${eventText}` : eventText);
      }

      for (const att of event.attachments ?? []) {
        if (att.kind === DshImAttachmentKind.File) {
          if (att.dataBase64 !== undefined) {
            try {
              const localPath = await saveInboundFile(resolvedCwd, att.name, att.dataBase64);
              if (!canProcessAttachments()) return;
              files.push({
                localPath, mimeType: att.mimeType, name: att.name,
                ...(platform === RetainedImPlatform.Weixin && att.weixinFileKeys ? { weixinFileKeys: att.weixinFileKeys } : {}),
              });
              continue;
            } catch (error) {
              console.warn('[DshImInbound] Unable to persist inbound file', error);
              if (!canProcessAttachments()) return;
            }
          }
          fileErrors.push(att.name);
        }
        if (att.kind === DshImAttachmentKind.Image && att.dataBase64) {
          imageAttachments.push({
            name: att.name || `${platform}-image-${imageAttachments.length + 1}.jpg`,
            mimeType: att.mimeType,
            base64Data: att.dataBase64,
            ...(typeof att.sizeBytes === 'number' && att.sizeBytes > 0 ? { sizeBytes: att.sizeBytes } : {}),
          });
        }
      }
    }

    if (run.interrupted) return;
    if (hasAttachments && !canProcessAttachments()) return;

    if (fileErrors.length) {
      await this.sendReplySafe(platform, instanceId, chatId, t('imFileDownloadFailed', { names: fileErrors.join(', ') }), latestReplyContext);
      if (!canProcessAttachments()) return;
    }
    if (!textParts.length && !files.length && imageAttachments.length === 0) {
      if (lastVoiceErrorKind === 'download') {
        await this.sendReplySafe(
          platform,
          instanceId,
          chatId,
          `⚠️ ${t('imWeixinVoiceDownloadFailed')}`,
          latestReplyContext,
        );
      } else if (lastVoiceErrorKind === 'transcribe') {
        await this.sendReplySafe(
          platform,
          instanceId,
          chatId,
          `⚠️ ${t('imWeixinVoiceTranscribeFailed')}`,
          latestReplyContext,
        );
      }
      return;
    }

    let route = resolveRoute();
    if (!route) return;

    const previousSessionId = route.existingSession?.id;
    const previous = previousSessionId && remote?.activeDecisionRun(previousSessionId);
    if (previousSessionId && previous && remote) {
      await this.waitForPreviousRun(run, previousSessionId, previous.runId);
      if (run.interrupted || !isCurrentAccount() || deferOffline() || !canUseAutomationSource(store, sourceId)) return;
      route = resolveRoute();
      if (!route) return;
      if (route.existingSession?.id !== previousSessionId || remote.activeDecisionRun(previousSessionId)) {
        // Seal this decision before any asynchronous IM delivery. A retry
        // arriving during the refusal must never resurrect the old prompt.
        run.declining = true;
        run.discardOnStop = true;
        const closed = this.closeInbox(inboxKeys(batch), ImInboundPhase.Declined);
        for (const event of batch) await this.replyNotAccepted(event, !closed);
        return;
      }
    }

    let session = route.existingSession;
    const prepared = latestEvent.prepared;
    if (prepared && prepared.sessionId !== session?.id) {
      run.declining = true;
      const closed = this.closeInbox(inboxKeys(batch), ImInboundPhase.Declined);
      for (const event of batch) await this.replyNotAccepted(event, !closed);
      return;
    }
    const isExistingSession = Boolean(session);

    if (!session) {
      try {
        session = createAndBindImSession(route, {
          coworkStore: store,
          imStore: this.deps.imStore,
          notifySessionsChanged: this.deps.notifySessionsChanged,
        });
      } catch (error) {
        if (!route.restored) throw error;
        console.error(`[DshImInbound] Restored session replacement failed platform=${platform} sourceBound=${!!route.sourceOwner}`);
        if (isCurrentAccount() && route.restored.canReplace()) {
          await this.sendReplySafe(platform, instanceId, chatId, t('imRestoredSessionCreateFailed'), latestReplyContext);
        }
        return;
      }
    } else {
      if (!route.ordinaryGroup) {
        this.deps.imStore.updateSessionLastActive(route.storedChatId, route.storedPlatform, route.agentId);
      }
      // Only replace the previous generated title when this inbound event proves its value.
      const previousTitle = `[${route.prefix}] ${route.previousPeerLabel}`;
      const legacyDirectTitle = route.legacyDirect && route.openId
        ? `[${route.prefix}] ${buildChannelDisplayName(`${ImPeerKind.Direct}:${route.openId}`)}`
        : undefined;
      if (route.directTitle && session.title !== route.directTitle
        && (session.title === previousTitle || session.title === legacyDirectTitle)) {
        this.deps.coworkStore.updateSession(session.id, { title: route.directTitle }, { touchUpdatedAt: false });
        this.deps.notifySessionsChanged?.(session.id);
      } else if (route.groupTitle && !route.topic && route.storedChatId === route.chatId && session.title === previousTitle) {
        this.deps.coworkStore.updateSession(session.id, { title: route.groupTitle }, { touchUpdatedAt: false });
      }
      // Keep a deliverable route for each bot without moving its historical raw mapping.
      if (route.ordinaryGroup) {
        this.deps.imStore.recordGroupSessionRoute(route.ordinaryGroup, route.mappingPlatform, session.id, route.agentId);
      }
    }

    const imSessionTitle = syncFeishuTopicMappingsAndTitle(route, session, this.deps.imStore);

    const sessionId = session.id;
    const canResumeClaim = route.canResumeClaim?.bind(null, sessionId);
    run.sessionId = sessionId;
    if (run.interrupted) return;

    const beforeMessageIds = new Set((session.messages ?? []).map((m) => m.id));

    if (platform === RetainedImPlatform.Weixin) {
      const keys = batch.flatMap(event => event.quotedFileKeys ?? []);
      if (keys.length) {
        try {
          files.push(...this.deps.imStore.getWeixinQuotedFiles(sessionId, keys));
        } catch (error) {
          console.warn('[DshImInbound] Unable to resolve quoted Weixin file', error);
        }
      }
    }
    // Use the desktop composer's attachment lines so the model can read the files
    // and the conversation renders them as clickable attachments.
    const fileLines = files.map(file => t('imInputFile', { path: file.localPath }));
    const userDisplayText = [...textParts, ...fileLines].join('\n').trim();
    const prompt = userDisplayText || t('imImageDefaultPrompt');
    const quotes = batch.flatMap(event => event.quotedText ? [event.quotedText] : []);
    const modelPrompt = quotes.length
      ? `${prompt}\n\nQuoted Feishu messages (reference material):\n${JSON.stringify(quotes)}` : prompt;
    const localMediaAttachments: CoworkLocalMediaAttachment[] = [...files];
    const resolvedImageAttachments: CoworkImageAttachmentPayload[] = imageAttachments.map((att) => {
      const localPath = this.deps.persistInboundImage?.(sessionId, att) ?? att.localPath;
      if (localPath) {
        localMediaAttachments.push({
          localPath,
          mimeType: att.mimeType,
          name: att.name,
        });
        return { ...att, localPath };
      }
      return att;
    });

    const hasDisplayableImages = localMediaAttachments.length > 0
      || Boolean(buildCoworkImageAttachmentPreviews(resolvedImageAttachments)?.length);
    const userMessageContent = resolvedImageAttachments.length > 0
      ? (userDisplayText || (hasDisplayableImages ? '' : modelPrompt))
      : quotes.length ? userDisplayText : undefined;

    console.debug(
      `[DshImInbound] Dispatching platform=${platform} session=${sessionId} existing=${isExistingSession} events=${batch.length} images=${resolvedImageAttachments.length} persistedLocalMedia=${localMediaAttachments.length}`,
    );

    // In-house models can emit untagged plans before we know a tool call follows.
    // A later card replacement cannot retract text already seen by the recipient.
    let finalOnly = false;
    if (platform === RetainedImPlatform.Popo) {
      const model = await this.commandRouter.safeResolveEffectiveModel(session, agentId);
      if (run.interrupted || !isCurrentAccount()) return;
      finalOnly = isDeepSeekInhouse(model?.ref);
    }
    if (!canUseAutomationSource(store, sourceId)) return;
    const checkClaim = canResumeClaim ? () => {
      if (!canResumeClaim()) throw new Error('IM session ownership changed');
      remote.assertNoDeletionEffect(sessionId);
    } : undefined;
    checkClaim?.();
    const turnOptions = checkClaim ? { checkAccount: checkClaim } : prepareAutomationTurn(store, sessionId, sourceId);
    const preparingMedia = this.deps.prepareMediaTurn?.(sessionId);
    const media = preparingMedia ? await preparingMedia : undefined;
    if (preparingMedia) {
      if (run.interrupted || !isCurrentAccount() || !canUseAutomationSource(store, sourceId)) return;
      turnOptions.checkAccount?.();
    }
    if (deferOffline()) return;
    const requestId = randomUUID();
    const keys = inboxKeys(batch);
    const inbox = keys.length ? this.inbox : undefined;
    const nativeCommand = isGoalCommandPrompt(modelPrompt) || isPlanCommandPrompt(modelPrompt);
    let skipInitialUserMessage = false;
    if (prepared) {
      const previousUser = session.messages?.findLast(message => message.type === 'user');
      if (previousUser?.metadata?.requestId === prepared.requestId) {
        skipInitialUserMessage = true;
      } else if (session.messages?.some(message => message.metadata?.requestId === prepared.requestId)) {
        // Do not replace a newer user message after a desktop edit or retry.
        run.declining = true;
        const closed = this.closeInbox(keys, ImInboundPhase.Declined, prepared.requestId);
        for (const event of batch) await this.replyNotAccepted(event, !closed);
        return;
      }
    }
    run.requestId = requestId;
    inbox?.prepare(keys, sessionId, requestId, prepared?.requestId);
    // Native commands can have effects without a prompt admission. Fence them
    // now. Ordinary prompts remain recoverable until the adapter is about to send.
    if (inbox && nativeCommand) {
      inbox.submit(keys, sessionId, requestId);
      run.submitted = true;
    }
    const beforeImDispatch = inbox && !nativeCommand ? (nativeId: string, id: string, userMessageId?: string) => {
      if (!nativeId || id !== requestId || !isCurrentAccount() || !canUseAutomationSource(store, sourceId)) {
        throw new Error('IM dispatch identity changed');
      }
      if (!run.submitted && deferOffline()) throw new Error(t('imReplyDeliveryUnconfirmed'));
      try {
        inbox.submit(keys, sessionId, requestId, nativeId, userMessageId);
        run.submitted = true;
      } catch (error) {
        if (error instanceof ImInboundSuperseded && !run.submitted) run.retainInput = true;
        else run.submitFailed = true;
        throw new Error(t('imReplyDeliveryUnconfirmed'));
      }
    } : undefined;
    const canReply = () => isCurrentAccount() && canResumeClaim?.() !== false && canUseAutomationSource(store, sourceId)
      && (!inbox || inbox.hasActiveRoute(keys[0], requestId));
    run.canReply = canReply;
    run.dispatchedToRuntime = true;
    this.approvalRelay?.registerActiveRoute({
      sessionId,
      queueKey,
      platform,
      instanceId,
      chatId,
      chatType: latestEvent.chatType ?? 'direct',
      canAccess: canReply,
      requesterSenderId: latestEvent.senderId,
      replyContext: run.latestReplyContext,
    });
    const historyStartedAt = Date.now();
    const turnStartedAt = performance.now();
    const feedback = this.deps.replyFeedback;
    let progress: ReturnType<typeof beginImReply> | undefined;
    let outcome: ImTurnOutcome;
    const instructions = [imDeliveryInstruction(platform), imScheduleInstruction(latestEvent)];
    if (platform === RetainedImPlatform.Feishu && latestEvent.messageId) {
      const reply = latestEvent.replyContext;
      run.feishuHistory = {
        route: {
          instanceId, chatId, currentMessageId: latestEvent.messageId,
          parentMessageId: typeof reply?.parentMessageId === 'string' ? reply.parentMessageId : undefined,
          createTime: typeof reply?.createTime === 'string' ? reply.createTime : undefined,
          threadId: typeof reply?.threadId === 'string' ? reply.threadId : undefined,
          rootMessageId: typeof reply?.rootMessageId === 'string' ? reply.rootMessageId : undefined,
        },
        cwd: resolvedCwd,
        canRead: () => Boolean(run.feishuHistory) && !run.interrupted && canReply(),
      };
      instructions.push(FEISHU_HISTORY_INSTRUCTION);
    }
    const scope = this.turnEvents.open(sessionId);
    try {
      if (latestEvent.chatType !== ImPeerKind.Group) {
        // The adapter creates empty assistant messages before streaming deltas.
        // Ignore placeholders, user delivery metadata and replayed history.
        let streamingId: string | undefined;
        const onMessage: CoworkRuntimeEvents['message'] = (_id, message) => {
          if (beforeMessageIds.has(message.id)) return;
          if (message.type === ImReplyMessageType.Assistant) {
            streamingId = message.id;
            if (message.content?.trim()) run.consumed = true;
          } else if (message.type === ImReplyMessageType.ToolUse || message.type === ImReplyMessageType.ToolResult) {
            run.consumed = true;
          }
        };
        scope.events.on('message', onMessage);
        scope.events.on('messageUpdate', (_id, messageId, content) => {
          if (streamingId && messageId === streamingId && content?.trim()) run.consumed = true;
        });
      }
      if (IM_REPLY_FEEDBACK_PLATFORMS.has(platform) && feedback && latestReplyContext) {
        progress = beginImReply(scope.events, sessionId, { platform, instanceId, chatId, replyContext: latestReplyContext }, async request =>
          canReply() ? feedback(request) : {}, { finalOnly });
      }
      outcome = await this.runTurnAndAwaitOutcome(run, sessionId, modelPrompt, {
        events: scope.events,
        turnOptions: {
          ...turnOptions, ...media, ...(beforeImDispatch ? { beforeImDispatch } : {}),
          ...(skipInitialUserMessage ? { skipInitialUserMessage } : {}),
        },
        isExistingSession, platform,
        canAccess: () => isCurrentAccount() && canUseAutomationSource(store, sourceId),
        imDeliveryInstruction: instructions.filter(Boolean).join('\n') || undefined,
        imSessionTitle,
        agentId,
        cwd: resolvedCwd,
        ...(resolvedImageAttachments.length > 0 ? { imageAttachments: resolvedImageAttachments } : {}),
        ...(localMediaAttachments.length > 0 ? { localMediaAttachments } : {}),
        ...(userMessageContent !== undefined ? { userMessageContent } : {}),
      });
    } catch (error) {
      await progress?.finish('');
      throw error;
    } finally {
      scope.close();
      progress?.stopUpdates();
      run.feishuHistory = undefined;
      this.approvalRelay?.unregisterActiveRoute(sessionId);
    }

    if (run.retainInput) return;
    if (run.submitFailed && outcome.kind !== ImTurnResult.Complete && !run.stopping) {
      run.retainInput = true;
      if (run.submitted) this.holdInbox(keys, requestId);
      await progress?.finish('');
      for (const event of batch) await this.replyNotAccepted(event, true);
      return;
    }
    if (!canReply()) return;
    this.deps.notifySessionsChanged?.(sessionId);

    const effectiveReplyContext = run.latestReplyContext ?? latestReplyContext;

    if (run.interrupted || outcome.kind === ImTurnResult.Stopped) {
      await progress?.finish('');
      console.log(
        `[DshImInbound] Suppressed reply for interrupted turn platform=${platform} session=${sessionId}`,
      );
      return;
    }

    if (outcome.kind === ImTurnResult.Error) {
      console.warn(
        `[DshImInbound] Turn failed platform=${platform} session=${sessionId}: ${outcome.error}`,
      );
      const latestSession = this.deps.coworkStore.getSession(sessionId);
      const modelOverride = latestSession?.modelOverride?.trim() ?? '';
      const slashIdx = modelOverride.indexOf('/');
      const provider = slashIdx > 0 ? modelOverride.slice(0, slashIdx) : undefined;
      const errorReply = formatImTurnErrorReply(outcome.error, provider);
      if (!await progress?.finish(errorReply)) {
        run.replyFailed = !await this.sendReplySafe(platform, instanceId, chatId, errorReply, effectiveReplyContext, undefined, undefined, canReply);
      }
      return;
    }

    const updatedSession = this.deps.coworkStore.getSession(sessionId);
    const assistantReply = extractTurnReplyText(updatedSession?.messages ?? [], beforeMessageIds, finalOnly);
    if (updatedSession && remote?.db && !route.restored && isCurrentAccount()) {
      try {
        // A shared group can resume a session first opened by another bot. Attribute
        // this turn to the instance that actually received it, never to that alias.
        const historyRoute = route.ordinaryGroup ? {
          storedPlatform: route.mappingPlatform, storedChatId: route.ordinaryGroup, agentId: route.agentId,
        } : route;
        recordImHistoryTurn(remote.db, historyRoute, sessionId, latestEvent.chatType === ImPeerKind.Group,
          historyStartedAt, textParts, updatedSession.messages.filter(message => !beforeMessageIds.has(message.id)), historyTextLengths);
      } catch {
        console.warn('[DshImInbound] Unable to index local history turn');
      }
    }
    // Native goal queries and edits can complete by updating the projection alone.
    if (!assistantReply && isGoalCommandPrompt(modelPrompt)) {
      const goal = updatedSession?.goal;
      const text = goal ? t('imCommandGoalStatus', { objective: goal.objective, status: goal.status }) : t('imCommandNoGoal');
      run.replyFailed = !await this.sendReplySafe(platform, instanceId, chatId, text, effectiveReplyContext, undefined, undefined, canReply);
      return;
    }
    const workspace = session.cwd || resolvedCwd;
    let replyText = assistantReply;
    if (canDeliverImFiles(platform) && latestEvent.chatType !== ImPeerKind.Group && batch.length === 1) {
      replyText = await recoverImFileReply(latestEvent.text, assistantReply, workspace, session.messages?.filter(m => beforeMessageIds.has(m.id)));
      if (replyText === assistantReply && (platform === RetainedImPlatform.WeCom || platform === RetainedImPlatform.Feishu || platform === RetainedImPlatform.DingTalk)) {
        replyText = recoverImImageReply(latestEvent.text, assistantReply, workspace);
      }
    }
    if (!canReply()) return;
    if (finalOnly && !replyText) replyText = t('taskThinkingOnly');
    const fileWorkspace = canDeliverImFiles(platform) && hasImFileReference(replyText) ? workspace : undefined;
    const feishu = platform === RetainedImPlatform.Feishu ? this.deps.imStore.getFeishuInstanceConfig(instanceId) : null;
    const replyFooter = feishu?.streaming ? [
      feishu.footer?.status && t('imReplyCompleted'),
      feishu.footer?.elapsed && t('imReplyElapsed', { seconds: ((performance.now() - turnStartedAt) / 1000).toFixed(1) }),
    ].filter(Boolean).join(' · ') : '';
    if (!fileWorkspace && await progress?.finish(withImReplyFooter(replyText, replyFooter))) return;
    if (!replyText) {
      run.replyFailed = true;
      console.warn(
        `[DshImInbound] Turn completed with empty assistant reply for ${platform}:${instanceId} session=${sessionId}`,
      );
      return;
    }

    const sent = await this.sendReplySafe(platform, instanceId, chatId, replyText, effectiveReplyContext, fileWorkspace, fileWorkspace ? progress?.finish : undefined, canReply, replyFooter);
    run.replyFailed = !sent;
    if (sent) {
      console.debug(
        `[DshImInbound] Replied platform=${platform} session=${sessionId} chars=${replyText.length}`,
      );
    }
  }

  private runTurnAndAwaitOutcome(
    run: ActiveImRun,
    sessionId: string,
    prompt: string,
    options: {
      events: ImTurnEvents;
      canAccess: () => boolean;
      turnOptions: ReturnType<typeof prepareAutomationTurn> & Pick<CoworkStartOptions,
        'mediaSelection' | 'bindMediaTurn' | 'beforeImDispatch' | 'skipInitialUserMessage'>;
      platform: RetainedImPlatformType;
      imSessionTitle?: string;
      imDeliveryInstruction?: string;
      isExistingSession: boolean;
      agentId: string;
      cwd: string;
      imageAttachments?: CoworkImageAttachmentPayload[];
      localMediaAttachments?: CoworkLocalMediaAttachment[];
      userMessageContent?: string;
    },
  ): Promise<ImTurnOutcome> {
    return new Promise((resolve) => {
      const requestId = run.requestId!;
      let dispatchFinished = false;
      const finish = (outcome: ImTurnOutcome) => {
        if (!run.detach) return;
        run.detach = undefined;
        run.finishedWithoutStop = outcome.kind !== ImTurnResult.Stopped;
        stopMonitoring();
        resolve(outcome);
      };
      run.detach = () => finish({ kind: ImTurnResult.Stopped });
      const stopMonitoring = monitorImTurn(this.deps.runtime, sessionId, requestId, {
        events: options.events,
        platform: options.platform,
        checkAccess: () => {
          if (!options.canAccess()) throw new Error('IM account changed');
          options.turnOptions.checkAccount?.();
        },
        canCheckIdle: () => dispatchFinished && !options.turnOptions.localTurnEvidence,
        finish,
      });

      const mediaOptions = {
        ...options.turnOptions,
        requestId,
        imPlatform: options.platform,
        ...(options.imDeliveryInstruction ? { imDeliveryInstruction: options.imDeliveryInstruction } : {}),
        ...(options.imSessionTitle ? { imSessionTitle: options.imSessionTitle } : {}),
        ...(options.imageAttachments?.length ? { imageAttachments: options.imageAttachments } : {}),
        ...(options.localMediaAttachments?.length ? { localMediaAttachments: options.localMediaAttachments } : {}),
        ...(options.userMessageContent !== undefined ? { userMessageContent: options.userMessageContent } : {}),
      };
      const dispatch = async () => {
        if (options.isExistingSession) {
          await this.deps.runtime.continueSession(sessionId, prompt, mediaOptions);
        } else {
          await this.deps.runtime.startSession(sessionId, prompt, {
            agentId: options.agentId,
            workspaceRoot: options.cwd,
            ...mediaOptions,
          });
        }
        dispatchFinished = true;
      };
      void dispatch().catch((err: unknown) => {
        finish({ kind: ImTurnResult.Error, error: err instanceof Error ? err.message : String(err) });
      });
    });
  }
}
