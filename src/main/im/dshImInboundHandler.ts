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
import { buildFeishuTopicConversationId, formatFeishuReplyRoute, parseFeishuReplyRoute } from '../../shared/im/feishuTopicRoute';
import { IM_REPLY_FEEDBACK_PLATFORMS, type ImReplyFeedbackRequest, type ImReplyFeedbackState } from '../../shared/im/replyFeedback';
import { buildWeixinSessionLabel } from '../../shared/im/sessionNaming';
import { parseTelegramGroupTopic } from '../../shared/im/telegramTopicRoute';
import { isClaimedOwnershipSource } from '../../shared/ownership/constants';
import { ImPeerKind } from '../../shared/platform';
import type { RemoteOwner } from '../../shared/remote/constants';
import type { CoworkMessage, CoworkSession, CreateCoworkSessionOptions } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkLocalMediaAttachment, CoworkRuntime } from '../libs/agentEngine/types';
import { isGoalCommandPrompt } from '../libs/dsh/dshGoalPrompt';
import { buildChannelDisplayName } from '../libs/openclawChannelSessionSync';
import { type AutomationOwnershipPort, automationSessionOptions, canUseAutomationSource, imAutomationSourceId, prepareAutomationTurn } from '../remote/automationOwnership';
import { sameOwner } from '../remote/canonical';
import type { AutomationSessionFilter } from '../remote/remotePublicationOrigins';
import { isRetainedImPlatform } from './dshChannelsBridge';
import type { FeishuGroupSessionRoute } from './feishuGroupSessionMapping';
import { ImApprovalRelay } from './imApprovalRelay';
import { stripThinkingBlocks } from './imReplyGuard';
import { beginImReply, withImReplyFooter } from './imReplyProgress';
import { saveInboundFile } from './inboundFile';
import type { DirectSessionRoute } from './legacyDirectSessionMapping';
import { canDeliverImFiles, hasImFileReference, imDeliveryInstruction, ImFileDeliveryError, recoverImFileReply, recoverImImageReply } from './outboundFile';
import { popoScheduleGroupRoute, popoScheduleInstruction } from './popoScheduledDelivery';
import { findLegacyPopoMapping } from './popoSessionMapping';
import type { FeishuOpenClawConfig, IMSessionMapping, IMSettings, Platform } from './types';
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
  attachments?: DshImInboundAttachment[];
  messageId?: string;
  quotedFileKeys?: string[];
  chatType?: 'direct' | 'group';
  replyContext?: Record<string, unknown>;
  agentId?: string;
  cwd?: string;
}

export interface DshImInboundCoworkStorePort extends AutomationOwnershipPort {
  getSession(id: string): CoworkSession | null;
  updateSession(id: string, updates: { title: string }, options: { touchUpdatedAt: boolean }): void;
  createSession(
    title: string,
    cwd: string,
    systemPrompt?: string,
    executionMode?: 'auto' | 'local' | 'sandbox',
    activeSkillIds?: string[],
    agentId?: string,
    modelOverride?: string,
    options?: CreateCoworkSessionOptions,
  ): CoworkSession;
}

export interface DshImInboundIMStorePort {
  getWeixinQuotedFiles(sessionId: string, keys: string[]): CoworkLocalMediaAttachment[];
  resolveQQGroupPeer(botPlatform: Platform, groupPeer: string, unionId?: string): string;
  canReuseQQGroupSession(botPlatform: Platform, groupPeer: string, sessionId: string): boolean;
  findSharedGroupMapping(
    platform: Platform, groupId: string, chatId: string, agentId: string, groupTitle: string, botPlatform?: Platform,
    access?: AutomationSessionFilter,
  ): IMSessionMapping | null;
  recordGroupSessionRoute(groupId: string, botPlatform: Platform, taskId: string, agentId: string): void;
  findLegacyDirectSessionMapping(route: DirectSessionRoute): IMSessionMapping | null;
  findLegacyFeishuGroupSessionMapping(route: FeishuGroupSessionRoute): IMSessionMapping | null;
  getConversationReplyRoute(platform: Platform, imConversationId: string): { to: string } | null;
  setConversationReplyRoute(platform: Platform, imConversationId: string, route: {
    channel: string;
    to: string;
    accountId?: string;
  }): void;
  getFeishuInstanceConfig(instanceId: string): Pick<FeishuOpenClawConfig, 'streaming' | 'footer'> | null;
  getPopoInstances?(): Array<{ instanceId: string }>;
  getIMSettings?(): Pick<IMSettings, 'platformAgentBindings'>;
  getSessionMapping(
    imConversationId: string,
    platform: Platform,
    agentId?: string,
  ): IMSessionMapping | null;
  createSessionMapping(
    imConversationId: string,
    platform: Platform,
    coworkSessionId: string,
    agentId?: string,
  ): IMSessionMapping;
  updateSessionMappingTarget(
    imConversationId: string,
    platform: Platform,
    newCoworkSessionId: string,
    newAgentId: string,
    newOpenClawSessionKey?: string,
    existingAgentId?: string,
  ): void;
  updateSessionLastActive(
    imConversationId: string,
    platform: Platform,
    agentId?: string,
  ): void;
}

export interface DshImInboundHandlerDeps {
  coworkStore: DshImInboundCoworkStorePort;
  imStore: DshImInboundIMStorePort;
  runtime: Pick<CoworkRuntime, 'startSession' | 'continueSession' | 'on' | 'off'>
    & Partial<Pick<CoworkRuntime, 'stopSession' | 'respondToPermission'>>;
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

function sameDesktopAccount(left: RemoteOwner | null, right: RemoteOwner | null): boolean {
  return left === null ? right === null : sameOwner(left, right);
}

interface ActiveImRun {
  sessionId: string | null;
  interrupted: boolean;
  discardOnStop?: boolean;
  dispatchedToRuntime: boolean;
  events: QueuedImEvent[];
  latestReplyContext?: Record<string, unknown>;
}

interface ConversationQueueState {
  pendingEvents: QueuedImEvent[];
  debounceTimer: ReturnType<typeof setTimeout> | null;
  firstPendingAt: number | null;
  activeRun: ActiveImRun | null;
  waiters: Array<() => void>;
}

function getPlatformTitlePrefix(platform: RetainedImPlatformType): string {
  switch (platform) {
    case RetainedImPlatform.Weixin:
      return t('channelPrefixWeixin');
    case RetainedImPlatform.Feishu:
      return t('channelPrefixFeishu');
    case RetainedImPlatform.DingTalk:
      return t('channelPrefixDingtalk');
    case RetainedImPlatform.WeCom:
      return t('channelPrefixWecom');
    case RetainedImPlatform.Popo:
      return 'POPO';
    case RetainedImPlatform.QQ:
      return 'QQ';
    case RetainedImPlatform.Telegram:
      return 'Telegram';
    case RetainedImPlatform.Discord:
      return 'Discord';
  }
}

function buildMappingPlatform(platform: RetainedImPlatformType, instanceId: string): Platform {
  if (!instanceId || instanceId === 'default') {
    return platform as Platform;
  }
  return `${platform}:${instanceId}` as Platform;
}

function readFeishuThread(event: DshImInboundEvent) {
  const context = event.replyContext;
  if (event.platform.trim().toLowerCase() !== RetainedImPlatform.Feishu
    || event.chatType !== ImPeerKind.Group || typeof context?.threadId !== 'string') return null;
  const threadId = context.threadId.trim();
  if (!threadId) return null;
  const rootMessageId = typeof context.rootMessageId === 'string' ? context.rootMessageId.trim() : '';
  const replyToMessageId = rootMessageId
    || (typeof context.replyToMessageId === 'string' ? context.replyToMessageId.trim() : '');
  return { threadId, rootMessageId, replyToMessageId };
}

function groupConversationId(event: DshImInboundEvent): string | null {
  if (event.chatType !== ImPeerKind.Group) return null;
  const kind = event.platform.trim().toLowerCase() === RetainedImPlatform.Discord ? ImPeerKind.Channel : ImPeerKind.Group;
  return `${kind}:${event.chatId.trim()}`;
}

function inboundBot(event: DshImInboundEvent): string {
  return event.instanceId?.trim() || 'default';
}

function sharedGroupId(event: DshImInboundEvent, groupId: string | null, threaded: boolean): string | null {
  if (threaded || (event.platform === RetainedImPlatform.DingTalk && event.replyContext?.useGroupSession === false)) return null;
  return groupId;
}

const WeixinCommand = { New: '/new', Reset: '/reset', Stop: '/stop', Help: '/help' } as const;
type WeixinCommand = typeof WeixinCommand[keyof typeof WeixinCommand];

function weixinCommand(event: DshImInboundEvent): WeixinCommand | undefined {
  if (event.platform !== RetainedImPlatform.Weixin || event.chatType === ImPeerKind.Group
    || event.attachments?.length || event.quotedFileKeys?.length) return undefined;
  const text = event.text.trim();
  return Object.values(WeixinCommand).find(command => command === text);
}

function isWeixinNewSession(event: DshImInboundEvent): boolean {
  const command = weixinCommand(event);
  return command === WeixinCommand.New || command === WeixinCommand.Reset;
}

function sameGroupTurn(first: DshImInboundEvent, next: DshImInboundEvent): boolean {
  return first === next || Boolean(first.senderId && first.senderId === next.senderId
    && inboundBot(first) === inboundBot(next));
}

function extractTurnReplyText(
  messages: CoworkMessage[],
  beforeMessageIds: ReadonlySet<string>,
): string {
  const parts: string[] = [];
  for (const msg of messages) {
    if (beforeMessageIds.has(msg.id)) continue;
    if (msg.type !== 'assistant') continue;
    if (msg.metadata?.isThinking === true) continue;
    const cleaned = stripThinkingBlocks(msg.content || '').trim();
    if (cleaned) parts.push(cleaned);
  }
  return parts.join('\n\n').trim();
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
    const translated = t(key);
    if (translated && translated !== key) {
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
  private readonly approvalRelay: ImApprovalRelay | null;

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
  }

  dispose(): void {
    this.approvalRelay?.dispose();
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

    if (!canUseAutomationSource(this.deps.coworkStore, imAutomationSourceId(platform, instanceId))) return Promise.resolve();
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

    const thread = readFeishuThread(event);
    const groupId = groupConversationId(event);
    const unionId = event.replyContext?.unionGroupOpenId;
    const queueGroupId = platform === RetainedImPlatform.QQ && groupId
      ? this.deps.imStore.resolveQQGroupPeer(buildMappingPlatform(platform, instanceId), groupId,
          typeof unionId === 'string' ? unionId.trim() : undefined)
      : groupId;
    const conversationId = thread
      ? buildFeishuTopicConversationId(event.chatId, thread.rootMessageId || thread.threadId)
      : queueGroupId ?? event.chatId.trim();
    const queueKey = JSON.stringify([platform, sharedGroupId(event, groupId, !!thread) ? null : instanceId, conversationId, agentId]);

    const command = weixinCommand(event);
    if (command) {
      const store = this.deps.coworkStore;
      if (store.agentOwnership?.canView(agentId, store.remote?.sourceOwner(imAutomationSourceId(platform, instanceId)) ?? null) === false) {
        return Promise.resolve();
      }
      if (command === WeixinCommand.Help || command === WeixinCommand.Stop) {
        const reply = command === WeixinCommand.Help ? t('imWeixinCommandHelp') : this.stopWeixinTurn(queueKey, desktopOwner);
        return this.sendReplySafe(platform, instanceId, event.chatId, reply, event.replyContext).then(() => {});
      }
      return this.enqueueConversationEvent(queueKey, event, { interruptActiveRun: true });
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

  private stopWeixinTurn(queueKey: string, desktopOwner: RemoteOwner | null): string {
    const state = this.conversations.get(queueKey);
    if (!state) return t('imWeixinNothingToStop');
    const active = state.activeRun;
    const pendingCommands = state.pendingEvents.filter(event => isWeixinNewSession(event) || !sameDesktopAccount(desktopOwner, event.desktopOwner));
    const cancelledPending = pendingCommands.length < state.pendingEvents.length;
    state.pendingEvents = pendingCommands;
    if (!active || !sameDesktopAccount(desktopOwner, active.events[0].desktopOwner) || isWeixinNewSession(active.events[0])) {
      if (!active && state.debounceTimer) {
        clearTimeout(state.debounceTimer);
        state.debounceTimer = null;
        this.scheduleDrain(queueKey, state);
        this.settleIfIdle(queueKey, state);
      }
      return cancelledPending ? t('imReplyStopped') : t('imWeixinNothingToStop');
    }
    if (active.dispatchedToRuntime && !this.deps.runtime.stopSession) return t('imWeixinStopUnavailable');
    active.discardOnStop = true;
    active.interrupted = true;
    if (active.dispatchedToRuntime && active.sessionId) {
      this.deps.runtime.stopSession?.(active.sessionId);
      return t('imWeixinStopRequested');
    }
    return t('imReplyStopped');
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
      const canInterrupt = event.chatType !== ImPeerKind.Group
        || state.pendingEvents.every(pending => sameGroupTurn(activeRun.events[0], pending));
      if (!isWeixinNewSession(activeRun.events[0]) && canInterrupt && options.interruptActiveRun && !state.activeRun.interrupted) {
        state.activeRun.interrupted = true;
        if (state.activeRun.sessionId) {
          console.log(
            `[DshImInbound] Interrupting active turn for ${queueKey} session=${state.activeRun.sessionId} due to new inbound message`,
          );
          this.deps.runtime.stopSession?.(state.activeRun.sessionId);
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
      !sameDesktopAccount(first.desktopOwner, event.desktopOwner) || isWeixinNewSession(first) || isWeixinNewSession(event)
      || (first.chatType === ImPeerKind.Group && !sameGroupTurn(first, event))
    ));
    const batch = state.pendingEvents.splice(0, nextTurn < 0 ? state.pendingEvents.length : nextTurn);
    state.firstPendingAt = null;
    const run: ActiveImRun = {
      sessionId: null,
      interrupted: false,
      dispatchedToRuntime: false,
      events: batch,
    };
    state.activeRun = run;

    try {
      await this.processBatch(batch, run, queueKey);
    } catch (error: unknown) {
      console.error(`[DshImInbound] Unhandled error processing ${queueKey}:`, error);
    } finally {
      if (state.activeRun === run) {
        state.activeRun = null;
      }
      // If interrupted before this batch even dispatched to the runtime (e.g.
      // during voice ASR), preserve its events ahead of the newer pending ones.
      if (run.interrupted && !run.dispatchedToRuntime && !run.discardOnStop) {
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
      if (canAccess?.() === false || !canUseAutomationSource(this.deps.coworkStore, imAutomationSourceId(platform, instanceId))) return false;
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

    const mappingPlatform = buildMappingPlatform(platform, instanceId);

    const topic = readFeishuThread(latestEvent);
    const groupId = groupConversationId(latestEvent);
    const telegramTopic = groupId && platform === RetainedImPlatform.Telegram ? parseTelegramGroupTopic(chatId) : null;
    const titlePeer = telegramTopic ? `${ImPeerKind.Group}:${telegramTopic.chatId}` : groupId;
    const titleThreadId = telegramTopic?.threadId ?? topic?.threadId;
    const prefix = getPlatformTitlePrefix(platform);
    const groupTitleBase = titlePeer ? `[${prefix}] ${buildChannelDisplayName(titlePeer)}` : null;
    const groupTitle = groupTitleBase && titleThreadId ? `${groupTitleBase} · ${titleThreadId}` : groupTitleBase;
    const openId = !groupId && platform === RetainedImPlatform.Feishu && latestEvent.senderId?.startsWith('ou_')
      ? latestEvent.senderId : undefined;
    const fallbackPeerId = platform === RetainedImPlatform.WeCom || platform === RetainedImPlatform.DingTalk
      ? chatId : undefined;
    const directPeerId = !groupId && platform !== RetainedImPlatform.Weixin
      ? latestEvent.senderId?.trim() || fallbackPeerId : undefined;
    const directTitle = directPeerId ? `[${prefix}] ${directPeerId}` : undefined;
    const previousPeerLabel = (senderName || chatId).slice(0, 32);
    const label = platform === RetainedImPlatform.Weixin
      ? buildWeixinSessionLabel({
          chatId,
          senderId: latestEvent.senderId,
          senderName,
          ownerUserId: this.deps.getWeixinOwnerUserId?.(instanceId),
          ownerLabel: t('imWeixinOwnerSessionTitle'),
          contactLabelPrefix: t('imWeixinContactSessionPrefix'),
        })
      : previousPeerLabel;
    let imSessionTitle = groupTitle ?? directTitle ?? `[${prefix}] ${label}`;
    const ordinaryGroup = sharedGroupId(latestEvent, groupId, !!topic);
    // Weixin's single-account routes use the native user ID. Multi-bot routes
    // use the peer kind so a new DM can never be adopted as an untyped group.
    const directId = !groupId && platform !== RetainedImPlatform.Weixin ? `${ImPeerKind.Direct}:${chatId}` : null;
    const conversationId = topic ? buildFeishuTopicConversationId(chatId, topic.threadId) : ordinaryGroup ?? directId ?? chatId;
    const topicAlias = topic?.rootMessageId && topic.rootMessageId !== topic.threadId
      ? buildFeishuTopicConversationId(chatId, topic.rootMessageId)
      : null;
    const remote = store.remote;
    const resolveRoute = () => {
      if (!isCurrentAccount() || !canUseAutomationSource(store, sourceId)) return null;
      const legacyFeishuGroup = groupId && platform === RetainedImPlatform.Feishu ? this.deps.imStore.findLegacyFeishuGroupSessionMapping({
        instanceId, agentId, chatId, conversationIds: topicAlias ? [conversationId, topicAlias] : [topic ? conversationId : groupId],
      }) : null;

      // Prefer the verified original even if an earlier DSH build already split
      // the conversation. Its separate transcript remains available on desktop.
      const legacyDirect = (latestEvent.chatType ?? ImPeerKind.Direct) === ImPeerKind.Direct
        ? this.deps.imStore.findLegacyDirectSessionMapping({
            platform, instanceId, agentId, chatId, senderId: latestEvent.senderId,
          })
        : null;
      const legacyPopo = platform === RetainedImPlatform.Popo
        ? findLegacyPopoMapping(this.deps.imStore, instanceId, latestEvent.chatType ?? ImPeerKind.Direct, chatId, agentId)
        : null;
      const sharedGroup = ordinaryGroup && groupTitle
        ? this.deps.imStore.findSharedGroupMapping(platform, ordinaryGroup, chatId, agentId, groupTitle, mappingPlatform,
            store.remote?.publicationOrigins.automationSessionFilter(sourceId, store.remote.sourceOwner(sourceId)))
        : null;
      const existingMapping = sharedGroup ?? legacyFeishuGroup ?? legacyDirect ?? (groupId ? legacyPopo : null)
        ?? this.deps.imStore.getSessionMapping(conversationId, mappingPlatform, agentId)
        ?? (ordinaryGroup || directId ? this.deps.imStore.getSessionMapping(chatId, mappingPlatform, agentId) : null)
        ?? (topicAlias ? this.deps.imStore.getSessionMapping(topicAlias, mappingPlatform, agentId) : null)
        ?? legacyPopo;
      const storedChatId = existingMapping?.imConversationId ?? conversationId;
      const storedPlatform = existingMapping?.platform ?? mappingPlatform;
      const sourceOwner = remote?.sourceOwner(sourceId) ?? null;
      const mappedId = existingMapping?.coworkSessionId;
      // Shared-group discovery may return another bot's mapping. A historical claim
      // authorizes only the original bot route (including verified legacy aliases).
      const originalRoute = existingMapping && (storedPlatform === mappingPlatform
        || existingMapping === legacyDirect || existingMapping === legacyFeishuGroup || existingMapping === legacyPopo);
      const claimedRoute = remote && mappedId && originalRoute && !sourceOwner
        && isClaimedOwnershipSource(remote.ownershipRecord(mappedId)?.source);
      const canResumeClaim = claimedRoute ? () => {
        const mapping = this.deps.imStore.getSessionMapping(storedChatId, storedPlatform, existingMapping.agentId);
        return mapping?.coworkSessionId === mappedId && sameOwner(currentOwner, remote.owner(mappedId))
          && sameOwner(currentOwner, store.remoteCreationOwner?.() ?? null) && !remote.sourceOwner(sourceId)
          && canUseAutomationSource(store, sourceId) && store.agentOwnership?.canView(agentId, currentOwner) !== false;
      } : undefined;
      if (canResumeClaim && !canResumeClaim()) return null;
      const actor = canResumeClaim ? currentOwner : sourceOwner;
      if (store.agentOwnership?.canView(agentId, actor) === false) return null;
      if (mappedId) remote?.assertActor(mappedId, actor);
      return { existingMapping, storedChatId, storedPlatform, legacyDirect, sourceOwner, canResumeClaim };
    };

    // Voice transcription and file writes may yield while another bot creates a
    // shared route or the desktop switches accounts. Resolve again before reuse.
    const hasAttachments = batch.some(event => event.attachments?.length);
    const initialRoute = hasAttachments ? resolveRoute() : undefined;
    if (initialRoute === null) return;
    const canProcessAttachments = () => isCurrentAccount() && canUseAutomationSource(store, sourceId)
      && initialRoute?.canResumeClaim?.() !== false;
    const textParts: string[] = [];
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
            `[DshImInbound] Voice attachment unavailable for ${platform}:${instanceId} chat=${chatId}: ${voiceAttachment.error || 'missing audio data'}`,
          );
          lastVoiceErrorKind = 'download';
        } else if (!this.deps.transcribeVoice) {
          console.warn(
            `[DshImInbound] Voice transcription is not configured for ${platform}:${instanceId} chat=${chatId}`,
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
            console.log(
              `[DshImInbound] Transcribed voice message for ${platform}:${instanceId} chat=${chatId} chars=${eventText.length}`,
            );
          } catch (err) {
            console.warn(
              `[DshImInbound] Voice transcription failed for ${platform}:${instanceId} chat=${chatId}:`,
              err instanceof Error ? err.message : String(err),
            );
            lastVoiceErrorKind = 'transcribe';
          }
          if (!canProcessAttachments()) return;
        }
      }

      if (eventText) {
        const speaker = event.chatType === ImPeerKind.Group ? event.senderName || event.senderId : undefined;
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
    const { existingMapping, storedChatId, storedPlatform, legacyDirect, sourceOwner, canResumeClaim } = route;
    const differentQQGroup = existingMapping && groupId && platform === RetainedImPlatform.QQ
      && !this.deps.imStore.canReuseQQGroupSession(mappingPlatform, groupId, existingMapping.coworkSessionId);
    const newSessionRequested = isWeixinNewSession(latestEvent);
    let session = existingMapping && !differentQQGroup && !newSessionRequested
      ? this.deps.coworkStore.getSession(existingMapping.coworkSessionId)
      : null;
    const isExistingSession = Boolean(session);

    if (!session) {
      if (canResumeClaim && store.agentOwnership?.canView(agentId, sourceOwner) === false) return;
      const ownershipArgs: [string?, CreateCoworkSessionOptions?] = store.remote ? [undefined, automationSessionOptions(store, sourceId)] : [];
      session = this.deps.coworkStore.createSession(
        imSessionTitle,
        resolvedCwd,
        '',
        'auto',
        undefined,
        agentId,
        ...ownershipArgs,
      );
      if (existingMapping && !ordinaryGroup) {
        this.deps.imStore.updateSessionMappingTarget(
          storedChatId,
          storedPlatform,
          session.id,
          agentId,
          undefined,
          existingMapping.agentId,
        );
      } else if (!ordinaryGroup) {
        this.deps.imStore.createSessionMapping(conversationId, mappingPlatform, session.id, agentId);
      }
    } else {
      if (!ordinaryGroup) {
        this.deps.imStore.updateSessionLastActive(storedChatId, storedPlatform, agentId);
      }
      // Only replace the previous generated title when this inbound event proves its value.
      const previousTitle = `[${prefix}] ${previousPeerLabel}`;
      const legacyDirectTitle = legacyDirect && openId
        ? `[${prefix}] ${buildChannelDisplayName(`${ImPeerKind.Direct}:${openId}`)}` : undefined;
      if (directTitle && session.title !== directTitle
        && (session.title === previousTitle || session.title === legacyDirectTitle)) {
        this.deps.coworkStore.updateSession(session.id, { title: directTitle }, { touchUpdatedAt: false });
        this.deps.notifySessionsChanged?.(session.id);
      } else if (groupTitle && !topic && storedChatId === chatId && session.title === previousTitle) {
        this.deps.coworkStore.updateSession(session.id, { title: groupTitle }, { touchUpdatedAt: false });
      }
    }

    // Keep a deliverable route for each bot without moving its historical raw mapping.
    if (ordinaryGroup) this.deps.imStore.recordGroupSessionRoute(ordinaryGroup, mappingPlatform, session.id, agentId);
    if (!isExistingSession) this.deps.notifySessionsChanged?.(session.id);

    if (newSessionRequested) {
      console.log(`[DshImInbound] Started new Weixin conversation session=${session.id}`);
      await this.sendReplySafe(platform, instanceId, chatId, t('imNewSessionStarted'), latestReplyContext);
      return;
    }

    if (topic) {
      const previous = topic.threadId === topic.rootMessageId
        ? this.deps.imStore.getConversationReplyRoute(storedPlatform, storedChatId)
        : null;
      const priorTopic = previous ? parseFeishuReplyRoute(previous.to) : null;
      const threadId = priorTopic?.chatId === chatId && priorTopic.replyToMessageId === topic.rootMessageId
        ? priorTopic.threadId || topic.threadId
        : topic.threadId;
      if (groupTitleBase && topic.threadId === topic.rootMessageId) {
        if (threadId !== topic.threadId) {
          imSessionTitle = `${groupTitleBase} · ${threadId}`;
        } else if (session.title.startsWith(`${groupTitleBase} · `)) {
          imSessionTitle = session.title;
        }
      }
      const route = topic.replyToMessageId ? {
        channel: platform,
        to: formatFeishuReplyRoute({ chatId, threadId, replyToMessageId: topic.replyToMessageId }),
        accountId: instanceId,
      } : null;
      if (route) this.deps.imStore.setConversationReplyRoute(storedPlatform, storedChatId, route);
      // Feishu may omit either the native thread ID or the root on subsequent
      // events. Remember both keys when the service supplies them together.
      for (const key of [conversationId, topicAlias]) {
        if (!key || (key === storedChatId && mappingPlatform === storedPlatform)) continue;
        const alias = this.deps.imStore.getSessionMapping(key, mappingPlatform, agentId);
        if (alias && alias.coworkSessionId !== session.id) continue;
        if (!alias) this.deps.imStore.createSessionMapping(key, mappingPlatform, session.id, agentId);
        if (route) this.deps.imStore.setConversationReplyRoute(mappingPlatform, key, route);
      }
    }

    const sessionId = session.id;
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
    const modelPrompt = userDisplayText || t('imImageDefaultPrompt');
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
      : undefined;

    console.log(
      `[DshImInbound] Dispatching ${platform}:${instanceId} chat=${chatId} session=${sessionId} existing=${isExistingSession} events=${batch.length} images=${resolvedImageAttachments.length} persistedLocalMedia=${localMediaAttachments.length}`,
    );

    if (!canUseAutomationSource(store, sourceId)) return;
    const checkClaim = canResumeClaim && isExistingSession ? () => {
      if (!canResumeClaim()) throw new Error('IM session ownership changed');
      remote.assertNoDeletionEffect(sessionId);
    } : undefined;
    checkClaim?.();
    const turnOptions = checkClaim ? { checkAccount: checkClaim } : prepareAutomationTurn(store, sessionId, sourceId);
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
    const turnStartedAt = performance.now();
    const feedback = this.deps.replyFeedback;
    const progress = IM_REPLY_FEEDBACK_PLATFORMS.has(platform) && feedback && latestReplyContext
      ? beginImReply(this.deps.runtime, sessionId, { platform, instanceId, chatId, replyContext: latestReplyContext }, async request =>
        canResumeClaim?.() === false ? {} : feedback(request))
      : undefined;
    let outcome: { kind: 'complete' } | { kind: 'stopped' } | { kind: 'error'; error: string };
    const deliveryInstruction = imDeliveryInstruction(platform);
    try {
      outcome = await this.runTurnAndAwaitOutcome(sessionId, modelPrompt, {
        turnOptions, isExistingSession,
        imDeliveryInstruction: platform === RetainedImPlatform.Popo
          ? [deliveryInstruction, popoScheduleInstruction(latestEvent)].filter(Boolean).join('\n') : deliveryInstruction,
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
      this.approvalRelay?.unregisterActiveRoute(sessionId);
    }

    if (canResumeClaim?.() === false || !canUseAutomationSource(store, sourceId)) return;
    this.deps.notifySessionsChanged?.(sessionId);

    const effectiveReplyContext = run.latestReplyContext ?? latestReplyContext;

    if (run.interrupted || outcome.kind === 'stopped') {
      await progress?.finish('');
      console.log(
        `[DshImInbound] Suppressed reply for interrupted turn ${platform}:${instanceId} chat=${chatId} session=${sessionId}`,
      );
      return;
    }

    if (outcome.kind === 'error') {
      console.warn(
        `[DshImInbound] Turn failed for ${platform}:${instanceId} chat=${chatId} session=${sessionId}: ${outcome.error}`,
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
    const assistantReply = extractTurnReplyText(updatedSession?.messages ?? [], beforeMessageIds);
    // Native goal queries and edits can complete by updating the projection alone.
    if (!assistantReply && platform === RetainedImPlatform.Weixin && isGoalCommandPrompt(modelPrompt)) {
      const goal = updatedSession?.goal;
      const text = goal ? t('imWeixinGoalStatus', { objective: goal.objective, status: goal.status }) : t('imWeixinNoGoal');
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
      console.log(
        `[DshImInbound] Replied to ${platform}:${instanceId} chat=${chatId} session=${sessionId} chars=${replyText.length}`,
      );
    }
  }

  private runTurnAndAwaitOutcome(
    sessionId: string,
    prompt: string,
    options: {
      turnOptions: ReturnType<typeof prepareAutomationTurn>;
      imSessionTitle?: string;
      imDeliveryInstruction?: string;
      isExistingSession: boolean;
      agentId: string;
      cwd: string;
      imageAttachments?: CoworkImageAttachmentPayload[];
      localMediaAttachments?: CoworkLocalMediaAttachment[];
      userMessageContent?: string;
    },
  ): Promise<{ kind: 'complete' } | { kind: 'stopped' } | { kind: 'error'; error: string }> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome: { kind: 'complete' } | { kind: 'stopped' } | { kind: 'error'; error: string }) => {
        if (settled) return;
        settled = true;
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
        finish({ kind: 'error', error: 'Response timed out' });
      }, this.turnTimeoutMs);
      timer.unref?.();

      this.deps.runtime.on('complete', onComplete);
      this.deps.runtime.on('error', onError);
      this.deps.runtime.on('sessionStopped', onStopped);

      const mediaOptions = {
        ...options.turnOptions,
        ...(options.imDeliveryInstruction ? { imDeliveryInstruction: options.imDeliveryInstruction } : {}),
        ...(options.imSessionTitle ? { imSessionTitle: options.imSessionTitle } : {}),
        ...(options.imageAttachments?.length ? { imageAttachments: options.imageAttachments } : {}),
        ...(options.localMediaAttachments?.length ? { localMediaAttachments: options.localMediaAttachments } : {}),
        ...(options.userMessageContent !== undefined ? { userMessageContent: options.userMessageContent } : {}),
      };
      const hasMediaOptions = Object.keys(mediaOptions).length > 0;

      const startPromise = options.isExistingSession
        ? (hasMediaOptions
            ? this.deps.runtime.continueSession(sessionId, prompt, mediaOptions)
            : this.deps.runtime.continueSession(sessionId, prompt))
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
