// Handles inbound IM messages forwarded from `@lobsterai/dsh-channels` over
// `/dsh-bridge/channel-event` by routing them through LobsterAI's
// `CoworkStore` + `IMStore` + `DshRuntimeAdapter` pipeline, then sending the
// assistant reply back via `DshChannelsBridge`.

import { classifyErrorKey } from '../../common/coworkErrorClassify';
import {
  buildCoworkImageAttachmentPreviews,
  type CoworkImageAttachmentPayload,
} from '../../shared/cowork/imageAttachments';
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
import type { CoworkLocalMediaAttachment, CoworkRuntime, CoworkStartOptions } from '../libs/agentEngine/types';
import { isGoalCommandPrompt } from '../libs/dsh/dshGoalPrompt';
import { buildChannelDisplayName } from '../libs/openclawChannelSessionSync';
import { recordImHistoryTurn } from '../remote/automationHistoryLedger';
import { canUseAutomationSource, imAutomationSourceId, prepareAutomationTurn } from '../remote/automationOwnership';
import { sameOwner } from '../remote/canonical';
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
import { ImReplyMessageType, isDeepSeekInhouse, stripInhouseThinking, stripThinkingBlocks } from './imReplyGuard';
import { beginImReply, withImReplyFooter } from './imReplyProgress';
import { buildImOriginScheduleDelivery, imScheduleInstruction } from './imScheduledDelivery';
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
  messageId?: string;
  quotedFileKeys?: string[];
  chatType?: 'direct' | 'group';
  replyContext?: Record<string, unknown>;
  agentId?: string;
  cwd?: string;
}

export type DshImInboundCoworkStorePort = ImRouteCoworkStorePort;

export interface DshImInboundIMStorePort extends ImRouteIMStorePort {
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
  coworkStore: DshImInboundCoworkStorePort;
  imStore: DshImInboundIMStorePort;
  runtime: Pick<CoworkRuntime, 'startSession' | 'continueSession' | 'on' | 'off'>
    & Partial<Pick<CoworkRuntime, 'stopSession' | 'stopDesktopSession' | 'respondToPermission' | 'isSessionActive' | 'compactContext' | 'getContextUsage' | 'resetSessionContext'>>;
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
  turnTimeoutMs?: number;
  approvalTimeoutMs?: number;
  /** Delay (ms) to coalesce rapid multi-image / image+text bursts before starting a turn. */
  mediaCoalesceMs?: number;
  /** Maximum total coalesce wait (ms) for a continuous burst before dispatching. */
  maxCoalesceWaitMs?: number;
}

const DEFAULT_TURN_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MEDIA_COALESCE_MS = 1_200;
const DEFAULT_MAX_COALESCE_WAIT_MS = 4_000;
const MAX_SEEN_MESSAGE_IDS = 512;

type QueuedImEvent = DshImInboundEvent & { desktopOwner: RemoteOwner | null };
type ImTurnOutcome = { kind: 'complete' } | { kind: 'stopped' } | { kind: 'error'; error: string };

function sameDesktopAccount(left: RemoteOwner | null, right: RemoteOwner | null): boolean {
  return left === null ? right === null : sameOwner(left, right);
}

interface ActiveImRun {
  sessionId: string | null;
  interrupted: boolean;
  finishedWithoutStop?: boolean;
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
  waiters: Array<() => void>;
}

function parseInboundSlashCommand(event: DshImInboundEvent): ParsedImSlashCommand | null {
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
  const attachments = parseAttachments(rec.attachments);
  const quotedFileKeys = platform === RetainedImPlatform.Weixin ? parseWeixinFileKeys(rec.quotedFileKeys) : undefined;
  if (!platform || !isRetainedImPlatform(platform) || !chatId || (!text && attachments.length === 0)) {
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
  private readonly turnTimeoutMs: number;
  private readonly mediaCoalesceMs: number;
  private readonly maxCoalesceWaitMs: number;
  private readonly conversations = new Map<string, ConversationQueueState>();
  private readonly seenMessageIds = new Set<string>();
  private readonly pendingNewSessionCommands = new WeakMap<DshImInboundEvent, ParsedImSlashCommand>();
  private readonly approvalRelay: ImApprovalRelay | null;
  private readonly commandRouter: ImCommandRouter;
  private readonly queueControl: ImQueueControlPort;

  constructor(deps: DshImInboundHandlerDeps) {
    this.deps = deps;
    this.turnTimeoutMs = deps.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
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
      stopQueue: (queueKey, fallbackSessionId) => this.stopConversationQueue(
        queueKey,
        fallbackSessionId,
        this.deps.coworkStore.remoteCreationOwner?.() ?? null,
      ),
    };
  }

  private isNewSessionBarrier(event: DshImInboundEvent | undefined): boolean {
    return Boolean(event && this.pendingNewSessionCommands.has(event));
  }

  dispose(): void {
    this.approvalRelay?.dispose();
  }

  getFeishuHistory(sessionId: string): ActiveFeishuHistory | undefined {
    for (const { activeRun } of this.conversations.values()) {
      if (activeRun?.sessionId === sessionId && !activeRun.interrupted) return activeRun.feishuHistory;
    }
    return undefined;
  }

  resolveActiveImScheduleDelivery(sessionId: string) {
    for (const { activeRun } of this.conversations.values()) {
      if (activeRun?.sessionId !== sessionId || activeRun.interrupted || !activeRun.dispatchedToRuntime) continue;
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
      if (activeRun?.sessionId !== sessionId || activeRun.interrupted || !activeRun.dispatchedToRuntime) continue;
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

  enqueue(inbound: DshImInboundEvent): Promise<void> {
    const desktopOwner = this.deps.coworkStore.remoteCreationOwner?.() ?? null;
    const event: QueuedImEvent = { ...inbound, desktopOwner };
    const platform = event.platform.trim().toLowerCase();
    const instanceId = inboundBot(event);
    const agentId = event.agentId?.trim() || 'main';

    const sourceId = imAutomationSourceId(platform, instanceId);
    if (!canUseAutomationSource(this.deps.coworkStore, sourceId)) {
      console.warn(`[DshImInbound] Source access denied platform=${platform} agent=${agentId}`);
      return Promise.resolve();
    }
    if (event.messageId) {
      const dedupeKey = `${platform}:${instanceId}:${event.messageId}`;
      if (this.seenMessageIds.has(dedupeKey)) {
        return Promise.resolve();
      }
      this.seenMessageIds.add(dedupeKey);
      while (this.seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
        const oldest = this.seenMessageIds.values().next().value;
        if (oldest === undefined) break;
        this.seenMessageIds.delete(oldest);
      }
    }

    const identity = resolveImQueueIdentity(event, this.deps.imStore);
    if (!identity) return Promise.resolve();
    const { queueKey } = identity;

    const parsedCommand = parseInboundSlashCommand(event);
    if (parsedCommand) {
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
        this.approvalRelay?.cancelPendingForQueue(queueKey, t('imCommandNewCancelledApprovalReason'));
        this.pendingNewSessionCommands.set(event, parsedCommand);
        return this.enqueueConversationEvent(queueKey, event, { interruptActiveRun: true });
      }
      return this.commandRouter.handleImmediate(event, parsedCommand, queueKey, this.queueControl);
    }

    // If an approval request is currently awaiting confirmation for this IM
    // conversation, intercept the reply instead of interrupting the active turn.
    const activeRun = this.conversations.get(queueKey)?.activeRun;
    if (activeRun && sameDesktopAccount(desktopOwner, activeRun.events[0].desktopOwner)
      && inboundBot(activeRun.events[0]) === instanceId && this.approvalRelay?.hasPendingApproval(queueKey)) {
      return this.approvalRelay.tryHandleInboundReply(queueKey, {
        text: event.text,
        senderId: event.senderId,
        chatType: event.chatType,
        replyContext: event.replyContext,
        onReplyContextUpdated: (updated) => {
          activeRun.latestReplyContext = updated;
        },
      }).then((result) => {
        if (result.handled) {
          return;
        }
        return this.enqueueConversationEvent(queueKey, event, {
          interruptActiveRun: !result.ignoredUnauthorizedSender,
        });
      });
    }

    return this.enqueueConversationEvent(queueKey, event, { interruptActiveRun: true });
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

  private async stopConversationQueue(
    queueKey: string,
    fallbackSessionId: string | null,
    desktopOwner: RemoteOwner | null,
  ): Promise<ImStopOutcome> {
    const cancelledApproval = Boolean(
      this.approvalRelay?.cancelPendingForQueue(queueKey, t('imCommandStopCancelledApprovalReason')),
    );
    const state = this.conversations.get(queueKey);
    if (!state) {
      if (cancelledApproval) {
        return ImStopOutcome.StoppedPending;
      }
      if (fallbackSessionId && this.deps.runtime.isSessionActive?.(fallbackSessionId)) {
        return this.requestStopSession(fallbackSessionId);
      }
      return ImStopOutcome.NothingToStop;
    }

    const active = state.activeRun;
    const pendingBarriers = state.pendingEvents.filter(
      (ev) => this.isNewSessionBarrier(ev) || !sameDesktopAccount(desktopOwner, ev.desktopOwner),
    );
    const cancelledPending = pendingBarriers.length < state.pendingEvents.length;
    state.pendingEvents = pendingBarriers;

    if (!active || !sameDesktopAccount(desktopOwner, active.events[0].desktopOwner)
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
      if (fallbackSessionId && this.deps.runtime.isSessionActive?.(fallbackSessionId)) {
        return this.requestStopSession(fallbackSessionId);
      }
      return ImStopOutcome.NothingToStop;
    }

    if (active.dispatchedToRuntime && active.sessionId) {
      const queueOutcome = cancelledPending || cancelledApproval ? ImStopOutcome.StoppedPending : ImStopOutcome.NothingToStop;
      if (active.finishedWithoutStop) return queueOutcome;
      const outcome = await this.requestStopSession(active.sessionId);
      return active.finishedWithoutStop ? queueOutcome : outcome;
    }
    active.discardOnStop = true;
    active.interrupted = true;
    return ImStopOutcome.StoppedPending;
  }

  private enqueueConversationEvent(
    queueKey: string,
    event: QueuedImEvent,
    options: { interruptActiveRun: boolean },
  ): Promise<void> {
    let state = this.conversations.get(queueKey);
    if (!state) {
      state = {
        pendingEvents: [],
        debounceTimer: null,
        firstPendingAt: null,
        activeRun: null,
        waiters: [],
      };
      this.conversations.set(queueKey, state);
    }

    const completion = new Promise<void>((resolve) => {
      state!.waiters.push(resolve);
    });

    state.pendingEvents.push(event);
    if (state.firstPendingAt === null) {
      state.firstPendingAt = Date.now();
    }

    const activeRun = state.activeRun;
    if (activeRun && sameDesktopAccount(event.desktopOwner, activeRun.events[0].desktopOwner)) {
      // Interrupt the in-flight turn immediately so rapid multi-image bursts or
      // follow-up corrections don't wait for the stale reply to finish.
      const isIncomingNewBarrier = this.isNewSessionBarrier(event);
      const canInterrupt = isIncomingNewBarrier
        || event.chatType !== ImPeerKind.Group
        || state.pendingEvents.every(pending => sameGroupTurn(activeRun.events[0], pending));
      if (!activeRun.isNewSessionBarrier && !this.isNewSessionBarrier(activeRun.events[0]) && canInterrupt && options.interruptActiveRun && !state.activeRun.interrupted) {
        state.activeRun.interrupted = true;
        if (isIncomingNewBarrier) {
          state.activeRun.discardOnStop = true;
        }
        if (state.activeRun.sessionId) {
          console.log(
            `[DshImInbound] Interrupting active turn platform=${event.platform} session=${state.activeRun.sessionId} due to new inbound message`,
          );
          void this.requestStopSession(state.activeRun.sessionId);
        }
      }
    } else if (!activeRun) {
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

    const hasImageAttachment = state.pendingEvents.some((ev) =>
      (ev.attachments ?? []).some((att) => att.kind === DshImAttachmentKind.Image),
    );
    let delayMs = 0;
    if (hasImageAttachment && this.mediaCoalesceMs > 0) {
      const elapsed = Date.now() - (state.firstPendingAt ?? Date.now());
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
    const waiters = state.waiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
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

    // Each turn has one requester, addressed bot and reply context.
    const first = state.pendingEvents[0];
    const nextTurn = state.pendingEvents.findIndex((event, index) => index > 0 && (
      !sameDesktopAccount(first.desktopOwner, event.desktopOwner)
      || this.isNewSessionBarrier(first) || this.isNewSessionBarrier(event)
      || (first.chatType === ImPeerKind.Group && !sameGroupTurn(first, event))
    ));
    const batch = state.pendingEvents.splice(0, nextTurn < 0 ? state.pendingEvents.length : nextTurn);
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
    } catch (error: unknown) {
      console.error(`[DshImInbound] Unhandled error processing platform=${first.platform}`, error);
    } finally {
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
        const result = await this.commandRouter.executeNewSession(batch[0], newSessionCommand);
        if (result.followupEvent) {
          const state = this.conversations.get(queueKey);
          if (state) {
            state.pendingEvents.unshift({ ...result.followupEvent, desktopOwner: batch[0].desktopOwner });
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
    const isCurrentAccount = () => sameDesktopAccount(currentOwner, store.remoteCreationOwner?.() ?? null);
    if (!isCurrentAccount()) return;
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

    const route = resolveRoute();
    if (!route) return;

    let session = route.existingSession;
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
    run.dispatchedToRuntime = true;
    this.approvalRelay?.registerActiveRoute({
      sessionId,
      queueKey,
      platform,
      instanceId,
      chatId,
      chatType: latestEvent.chatType ?? 'direct',
      canAccess: canResumeClaim,
      requesterSenderId: latestEvent.senderId,
      replyContext: run.latestReplyContext,
    });
    const historyStartedAt = Date.now();
    const turnStartedAt = performance.now();
    const feedback = this.deps.replyFeedback;
    const progress = IM_REPLY_FEEDBACK_PLATFORMS.has(platform) && feedback && latestReplyContext
      ? beginImReply(this.deps.runtime, sessionId, { platform, instanceId, chatId, replyContext: latestReplyContext }, async request =>
        canResumeClaim?.() === false ? {} : feedback(request), { finalOnly })
      : undefined;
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
        canRead: () => Boolean(run.feishuHistory) && !run.interrupted && isCurrentAccount()
          && canUseAutomationSource(store, sourceId) && canResumeClaim?.() !== false,
      };
      instructions.push(FEISHU_HISTORY_INSTRUCTION);
    }
    try {
      outcome = await this.runTurnAndAwaitOutcome(run, sessionId, modelPrompt, {
        turnOptions: { ...turnOptions, ...media }, isExistingSession, platform,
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
      progress?.stopUpdates();
      run.feishuHistory = undefined;
      this.approvalRelay?.unregisterActiveRoute(sessionId);
    }

    if (!isCurrentAccount() || canResumeClaim?.() === false || !canUseAutomationSource(store, sourceId)) return;
    this.deps.notifySessionsChanged?.(sessionId);

    const effectiveReplyContext = run.latestReplyContext ?? latestReplyContext;

    if (run.interrupted || outcome.kind === 'stopped') {
      await progress?.finish('');
      console.log(
        `[DshImInbound] Suppressed reply for interrupted turn platform=${platform} session=${sessionId}`,
      );
      return;
    }

    if (outcome.kind === 'error') {
      console.warn(
        `[DshImInbound] Turn failed platform=${platform} session=${sessionId}: ${outcome.error}`,
      );
      const latestSession = this.deps.coworkStore.getSession(sessionId);
      const modelOverride = latestSession?.modelOverride?.trim() ?? '';
      const slashIdx = modelOverride.indexOf('/');
      const provider = slashIdx > 0 ? modelOverride.slice(0, slashIdx) : undefined;
      const errorReply = formatImTurnErrorReply(outcome.error, provider);
      if (!await progress?.finish(errorReply)) await this.sendReplySafe(platform, instanceId, chatId, errorReply, effectiveReplyContext, undefined, undefined, canResumeClaim);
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
      await this.sendReplySafe(platform, instanceId, chatId, text, effectiveReplyContext, undefined, undefined, canResumeClaim);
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
    if (canResumeClaim?.() === false) return;
    if (finalOnly && !replyText) replyText = t('taskThinkingOnly');
    const fileWorkspace = canDeliverImFiles(platform) && hasImFileReference(replyText) ? workspace : undefined;
    const feishu = platform === RetainedImPlatform.Feishu ? this.deps.imStore.getFeishuInstanceConfig(instanceId) : null;
    const replyFooter = feishu?.streaming ? [
      feishu.footer?.status && t('imReplyCompleted'),
      feishu.footer?.elapsed && t('imReplyElapsed', { seconds: ((performance.now() - turnStartedAt) / 1000).toFixed(1) }),
    ].filter(Boolean).join(' · ') : '';
    if (!fileWorkspace && await progress?.finish(withImReplyFooter(replyText, replyFooter))) return;
    if (!replyText) {
      console.warn(
        `[DshImInbound] Turn completed with empty assistant reply for ${platform}:${instanceId} session=${sessionId}`,
      );
      return;
    }

    const sent = await this.sendReplySafe(platform, instanceId, chatId, replyText, effectiveReplyContext, fileWorkspace, fileWorkspace ? progress?.finish : undefined, canResumeClaim, replyFooter);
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
      turnOptions: ReturnType<typeof prepareAutomationTurn> & Pick<CoworkStartOptions, 'mediaSelection' | 'bindMediaTurn'>;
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
      let settled = false;
      const finish = (outcome: ImTurnOutcome | Promise<ImTurnOutcome>) => {
        if (settled) return;
        settled = true;
        if (!(outcome instanceof Promise)) run.finishedWithoutStop = outcome.kind !== 'stopped';
        clearTimeout(timer);
        this.deps.runtime.off('complete', onComplete);
        this.deps.runtime.off('error', onError);
        this.deps.runtime.off('sessionStopped', onStopped);
        resolve(outcome);
      };

      const onComplete = (completedId: string) => {
        if (completedId === sessionId) finish({ kind: 'complete' });
      };
      const onError = (erroredId: string, errMsg: string) => {
        if (erroredId === sessionId) finish({ kind: 'error', error: errMsg || 'Unknown error' });
      };
      const onStopped = (stoppedId: string) => {
        if (stoppedId === sessionId) finish({ kind: 'stopped' });
      };

      const timer = setTimeout(() => {
        // Detach listeners before stopping. A synchronous sessionStopped must not hide the timeout,
        // and the next queued turn must wait for the desktop cancellation attempt.
        finish(Promise.resolve().then(async (): Promise<ImTurnOutcome> => {
          try {
            options.turnOptions.checkAccount?.();
            if (this.deps.runtime.stopDesktopSession) {
              const stopped = await this.deps.runtime.stopDesktopSession(sessionId, options.turnOptions.checkAccount);
              if (!stopped) console.warn(`[DshImInbound] Stop unconfirmed for timed-out session ${sessionId}`);
            } else {
              this.deps.runtime.stopSession?.(sessionId);
            }
          } catch (error) {
            console.warn(`[DshImInbound] Failed to stop timed-out session ${sessionId}`, error);
          }
          return { kind: 'error', error: 'Response timed out' };
        }));
      }, this.turnTimeoutMs);
      timer.unref?.();

      this.deps.runtime.on('complete', onComplete);
      this.deps.runtime.on('error', onError);
      this.deps.runtime.on('sessionStopped', onStopped);

      const mediaOptions = {
        ...options.turnOptions,
        imPlatform: options.platform,
        ...(options.imDeliveryInstruction ? { imDeliveryInstruction: options.imDeliveryInstruction } : {}),
        ...(options.imSessionTitle ? { imSessionTitle: options.imSessionTitle } : {}),
        ...(options.imageAttachments?.length ? { imageAttachments: options.imageAttachments } : {}),
        ...(options.localMediaAttachments?.length ? { localMediaAttachments: options.localMediaAttachments } : {}),
        ...(options.userMessageContent !== undefined ? { userMessageContent: options.userMessageContent } : {}),
      };
      const startPromise = options.isExistingSession
        ? this.deps.runtime.continueSession(sessionId, prompt, mediaOptions)
        : this.deps.runtime.startSession(sessionId, prompt, {
            agentId: options.agentId,
            workspaceRoot: options.cwd,
            ...mediaOptions,
          });

      void startPromise.catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        finish({ kind: 'error', error: msg });
      });
    });
  }
}
