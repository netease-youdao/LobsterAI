import {
  RetainedImPlatform,
  type RetainedImPlatform as RetainedImPlatformType,
} from '../../shared/dshEngine/hostConstants';
import { buildFeishuTopicConversationId, formatFeishuReplyRoute, parseFeishuReplyRoute } from '../../shared/im/feishuTopicRoute';
import { buildWeixinSessionLabel } from '../../shared/im/sessionNaming';
import { parseTelegramGroupTopic } from '../../shared/im/telegramTopicRoute';
import { isClaimedOwnershipSource } from '../../shared/ownership/constants';
import { ImPeerKind } from '../../shared/platform';
import type { RemoteOwner } from '../../shared/remote/constants';
import type { CoworkMessage, CoworkSession, CreateCoworkSessionOptions } from '../coworkStore';
import { t } from '../i18n';
import { buildChannelDisplayName } from '../libs/openclawChannelSessionSync';
import {
  type AutomationOwnershipPort,
  automationSessionOptions,
  canUseAutomationSource,
  imAutomationSourceId,
} from '../remote/automationOwnership';
import { sameOwner } from '../remote/canonical';
import type { AutomationSessionFilter } from '../remote/remotePublicationOrigins';
import { isRetainedImPlatform } from './dshChannelsBridge';
import type { FeishuGroupSessionRoute } from './feishuGroupSessionMapping';
import type { DirectSessionRoute } from './legacyDirectSessionMapping';
import { findLegacyPopoMapping } from './popoSessionMapping';
import type { IMSessionMapping, IMSettings, Platform } from './types';

export interface ImConversationRouteEvent {
  platform: string;
  instanceId?: string;
  chatId: string;
  senderId?: string;
  senderName?: string;
  chatType?: 'direct' | 'group';
  replyContext?: Record<string, unknown>;
  agentId?: string;
  cwd?: string;
}

export interface ImRouteCoworkStorePort extends AutomationOwnershipPort {
  getSession(id: string): CoworkSession | null;
  updateSession(
    id: string,
    updates: Partial<Pick<CoworkSession, 'title' | 'claudeSessionId' | 'goal' | 'status' | 'modelPresetId' | 'contextWindowOverride' | 'contextWindowOwnerKey' | 'permissionPreset'>>,
    options?: { touchUpdatedAt?: boolean },
  ): void;
  addMessage?(
    sessionId: string,
    message: {
      type: CoworkMessage['type'];
      content: string;
      metadata?: Record<string, unknown>;
    },
    timestamp?: number,
  ): CoworkMessage;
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

export interface ImRouteIMStorePort {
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
  getPopoInstances?(): Array<{ instanceId: string }>;
  getIMSettings?(): Pick<IMSettings, 'platformAgentBindings' | 'commandPolicy'>;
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

export interface FeishuThreadInfo {
  threadId: string;
  rootMessageId: string;
  replyToMessageId: string;
}

export interface ResolvedImQueueIdentity {
  platform: RetainedImPlatformType;
  instanceId: string;
  agentId: string;
  thread: FeishuThreadInfo | null;
  groupId: string | null;
  conversationId: string;
  queueKey: string;
}

export interface ResolvedImConversationRoute {
  platform: RetainedImPlatformType;
  instanceId: string;
  agentId: string;
  sourceId: string;
  chatId: string;
  mappingPlatform: Platform;
  prefix: string;
  topic: FeishuThreadInfo | null;
  groupId: string | null;
  groupTitleBase: string | null;
  groupTitle: string | null;
  openId?: string;
  directTitle?: string;
  previousPeerLabel: string;
  imSessionTitle: string;
  ordinaryGroup: string | null;
  conversationId: string;
  topicAlias: string | null;
  legacyDirect: IMSessionMapping | null;
  existingMapping: IMSessionMapping | null;
  storedChatId: string;
  storedPlatform: Platform;
  sourceOwner: RemoteOwner | null;
  canResumeClaim?: () => boolean;
  differentQQGroup: boolean;
  existingSession: CoworkSession | null;
  resolvedCwd: string;
}

export function getPlatformTitlePrefix(platform: RetainedImPlatformType): string {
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

export function buildMappingPlatform(platform: RetainedImPlatformType, instanceId: string): Platform {
  if (!instanceId || instanceId === 'default') {
    return platform as Platform;
  }
  return `${platform}:${instanceId}` as Platform;
}

export function readFeishuThread(event: ImConversationRouteEvent): FeishuThreadInfo | null {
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

export function groupConversationId(event: ImConversationRouteEvent): string | null {
  if (event.chatType !== ImPeerKind.Group) return null;
  const kind = event.platform.trim().toLowerCase() === RetainedImPlatform.Discord ? ImPeerKind.Channel : ImPeerKind.Group;
  return `${kind}:${event.chatId.trim()}`;
}

export function inboundBot(event: Pick<ImConversationRouteEvent, 'instanceId'>): string {
  return event.instanceId?.trim() || 'default';
}

export function sharedGroupId(
  event: Pick<ImConversationRouteEvent, 'platform' | 'replyContext'>,
  groupId: string | null,
  threaded: boolean,
): string | null {
  if (threaded || (event.platform === RetainedImPlatform.DingTalk && event.replyContext?.useGroupSession === false)) return null;
  return groupId;
}

export function resolveImQueueIdentity(
  event: ImConversationRouteEvent,
  imStore: Pick<ImRouteIMStorePort, 'resolveQQGroupPeer'>,
): ResolvedImQueueIdentity | null {
  const platform = event.platform.trim().toLowerCase();
  if (!isRetainedImPlatform(platform)) return null;
  const instanceId = inboundBot(event);
  const agentId = event.agentId?.trim() || 'main';
  const thread = readFeishuThread(event);
  const groupId = groupConversationId(event);
  const unionId = event.replyContext?.unionGroupOpenId;
  const queueGroupId = platform === RetainedImPlatform.QQ && groupId
    ? imStore.resolveQQGroupPeer(
        buildMappingPlatform(platform, instanceId),
        groupId,
        typeof unionId === 'string' ? unionId.trim() : undefined,
      )
    : groupId;
  const conversationId = thread
    ? buildFeishuTopicConversationId(event.chatId, thread.rootMessageId || thread.threadId)
    : queueGroupId ?? event.chatId.trim();
  const queueKey = JSON.stringify([
    platform,
    sharedGroupId(event, groupId, !!thread) ? null : instanceId,
    conversationId,
    agentId,
  ]);
  return {
    platform,
    instanceId,
    agentId,
    thread,
    groupId,
    conversationId,
    queueKey,
  };
}

export function resolveImConversationRoute(
  event: ImConversationRouteEvent,
  deps: {
    coworkStore: ImRouteCoworkStorePort;
    imStore: ImRouteIMStorePort;
    getDefaultCwd: (agentId?: string) => string;
    getWeixinOwnerUserId?: (instanceId: string) => string | undefined;
    senderNameOverride?: string;
    cwdOverride?: string;
    currentOwner?: RemoteOwner | null;
    isCurrentAccount?: () => boolean;
  },
): ResolvedImConversationRoute | null {
  const platform = event.platform.trim().toLowerCase();
  if (!isRetainedImPlatform(platform)) return null;
  const chatId = event.chatId.trim();
  if (!chatId) return null;

  const instanceId = inboundBot(event);
  const agentId = event.agentId?.trim() || 'main';
  const sourceId = imAutomationSourceId(platform, instanceId);
  if (deps.isCurrentAccount && !deps.isCurrentAccount()) return null;
  if (!canUseAutomationSource(deps.coworkStore, sourceId)) return null;
  const mappingPlatform = buildMappingPlatform(platform, instanceId);
  const resolvedCwd = deps.cwdOverride || event.cwd || deps.getDefaultCwd(agentId);
  const senderName = deps.senderNameOverride ?? event.senderName;

  const topic = readFeishuThread(event);
  const groupId = groupConversationId(event);
  const telegramTopic = groupId && platform === RetainedImPlatform.Telegram ? parseTelegramGroupTopic(chatId) : null;
  const titlePeer = telegramTopic ? `${ImPeerKind.Group}:${telegramTopic.chatId}` : groupId;
  const titleThreadId = telegramTopic?.threadId ?? topic?.threadId;
  const prefix = getPlatformTitlePrefix(platform);
  const groupTitleBase = titlePeer ? `[${prefix}] ${buildChannelDisplayName(titlePeer)}` : null;
  const groupTitle = groupTitleBase && titleThreadId ? `${groupTitleBase} · ${titleThreadId}` : groupTitleBase;
  const openId = !groupId && platform === RetainedImPlatform.Feishu && event.senderId?.startsWith('ou_')
    ? event.senderId : undefined;
  const fallbackPeerId = platform === RetainedImPlatform.WeCom || platform === RetainedImPlatform.DingTalk
    ? chatId : undefined;
  const directPeerId = !groupId && platform !== RetainedImPlatform.Weixin
    ? event.senderId?.trim() || fallbackPeerId : undefined;
  const directTitle = directPeerId ? `[${prefix}] ${directPeerId}` : undefined;
  const previousPeerLabel = (senderName || chatId).slice(0, 32);
  const label = platform === RetainedImPlatform.Weixin
    ? buildWeixinSessionLabel({
        chatId,
        senderId: event.senderId,
        senderName,
        ownerUserId: deps.getWeixinOwnerUserId?.(instanceId),
        ownerLabel: t('imWeixinOwnerSessionTitle'),
        contactLabelPrefix: t('imWeixinContactSessionPrefix'),
      })
    : previousPeerLabel;
  const imSessionTitle = groupTitle ?? directTitle ?? `[${prefix}] ${label}`;
  const ordinaryGroup = sharedGroupId(event, groupId, !!topic);
  // Weixin's single-account routes use the native user ID. Multi-bot routes
  // use the peer kind so a new DM can never be adopted as an untyped group.
  const directId = !groupId && platform !== RetainedImPlatform.Weixin ? `${ImPeerKind.Direct}:${chatId}` : null;
  const conversationId = topic ? buildFeishuTopicConversationId(chatId, topic.threadId) : ordinaryGroup ?? directId ?? chatId;
  const topicAlias = topic?.rootMessageId && topic.rootMessageId !== topic.threadId
    ? buildFeishuTopicConversationId(chatId, topic.rootMessageId)
    : null;
  const legacyFeishuGroup = groupId && platform === RetainedImPlatform.Feishu ? deps.imStore.findLegacyFeishuGroupSessionMapping({
    instanceId, agentId, chatId, conversationIds: topicAlias ? [conversationId, topicAlias] : [topic ? conversationId : groupId],
  }) : null;

  // Prefer the verified original even if an earlier DSH build already split
  // the conversation. Its separate transcript remains available on desktop.
  const legacyDirect = (event.chatType ?? ImPeerKind.Direct) === ImPeerKind.Direct
    ? deps.imStore.findLegacyDirectSessionMapping({
        platform, instanceId, agentId, chatId, senderId: event.senderId,
      })
    : null;
  const legacyPopo = platform === RetainedImPlatform.Popo
    ? findLegacyPopoMapping(deps.imStore, instanceId, event.chatType ?? ImPeerKind.Direct, chatId, agentId)
    : null;
  const sharedGroup = ordinaryGroup && groupTitle
    ? deps.imStore.findSharedGroupMapping(
        platform,
        ordinaryGroup,
        chatId,
        agentId,
        groupTitle,
        mappingPlatform,
        deps.coworkStore.remote?.publicationOrigins.automationSessionFilter(sourceId, deps.coworkStore.remote.sourceOwner(sourceId)),
      )
    : null;
  const existingMapping = sharedGroup ?? legacyFeishuGroup ?? legacyDirect ?? (groupId ? legacyPopo : null)
    ?? deps.imStore.getSessionMapping(conversationId, mappingPlatform, agentId)
    ?? (ordinaryGroup || directId ? deps.imStore.getSessionMapping(chatId, mappingPlatform, agentId) : null)
    ?? (topicAlias ? deps.imStore.getSessionMapping(topicAlias, mappingPlatform, agentId) : null)
    ?? legacyPopo;
  const storedChatId = existingMapping?.imConversationId ?? conversationId;
  const storedPlatform = existingMapping?.platform ?? mappingPlatform;
  const remote = deps.coworkStore.remote;
  const currentOwner = deps.currentOwner !== undefined
    ? deps.currentOwner
    : (deps.coworkStore.remoteCreationOwner?.() ?? null);
  const sourceOwner = remote?.sourceOwner(sourceId) ?? null;
  const mappedId = existingMapping?.coworkSessionId;
  // Shared-group discovery may return another bot's mapping. A historical claim
  // authorizes only the original bot route (including verified legacy aliases).
  const originalRoute = existingMapping && (storedPlatform === mappingPlatform
    || existingMapping === legacyDirect || existingMapping === legacyFeishuGroup || existingMapping === legacyPopo);
  const claimedRoute = remote && mappedId && originalRoute && !sourceOwner
    && isClaimedOwnershipSource(remote.ownershipRecord(mappedId)?.source);
  const canResumeClaim = claimedRoute ? () => {
    const mapping = deps.imStore.getSessionMapping(storedChatId, storedPlatform, existingMapping.agentId);
    return mapping?.coworkSessionId === mappedId && sameOwner(currentOwner, remote.owner(mappedId))
      && sameOwner(currentOwner, deps.coworkStore.remoteCreationOwner?.() ?? null) && !remote.sourceOwner(sourceId)
      && canUseAutomationSource(deps.coworkStore, sourceId) && deps.coworkStore.agentOwnership?.canView(agentId, currentOwner) !== false;
  } : undefined;
  if (canResumeClaim && !canResumeClaim()) return null;
  const actor = canResumeClaim ? currentOwner : sourceOwner;
  if (deps.coworkStore.agentOwnership?.canView(agentId, actor) === false) {
    console.warn(`[ImConversationRoute] Agent access denied platform=${platform} agent=${agentId} sourceBound=${!!sourceOwner}`);
    return null;
  }
  if (mappedId) remote?.assertActor(mappedId, actor);
  const differentQQGroup = Boolean(
    existingMapping && groupId && platform === RetainedImPlatform.QQ
    && !deps.imStore.canReuseQQGroupSession(mappingPlatform, groupId, existingMapping.coworkSessionId),
  );
  const existingSession = existingMapping && !differentQQGroup
    ? deps.coworkStore.getSession(existingMapping.coworkSessionId)
    : null;

  return {
    platform,
    instanceId,
    agentId,
    sourceId,
    chatId,
    mappingPlatform,
    prefix,
    topic,
    groupId,
    groupTitleBase,
    groupTitle,
    openId,
    directTitle,
    previousPeerLabel,
    imSessionTitle,
    ordinaryGroup,
    conversationId,
    topicAlias,
    legacyDirect,
    existingMapping,
    storedChatId,
    storedPlatform,
    sourceOwner,
    canResumeClaim,
    differentQQGroup,
    existingSession,
    resolvedCwd,
  };
}

export function syncFeishuTopicMappingsAndTitle(
  route: ResolvedImConversationRoute,
  session: CoworkSession,
  imStore: Pick<ImRouteIMStorePort, 'getConversationReplyRoute' | 'setConversationReplyRoute' | 'getSessionMapping' | 'createSessionMapping'>,
): string {
  const { topic, chatId, platform, instanceId, storedPlatform, storedChatId, mappingPlatform, conversationId, topicAlias, agentId, groupTitleBase } = route;
  let imSessionTitle = route.imSessionTitle;
  if (!topic) return imSessionTitle;

  const previous = topic.threadId === topic.rootMessageId
    ? imStore.getConversationReplyRoute(storedPlatform, storedChatId)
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
  const replyRoute = topic.replyToMessageId ? {
    channel: platform,
    to: formatFeishuReplyRoute({ chatId, threadId, replyToMessageId: topic.replyToMessageId }),
    accountId: instanceId,
  } : null;
  if (replyRoute) imStore.setConversationReplyRoute(storedPlatform, storedChatId, replyRoute);
  // Feishu may omit either the native thread ID or the root on subsequent
  // events. Remember both keys when the service supplies them together.
  for (const key of [conversationId, topicAlias]) {
    if (!key || (key === storedChatId && mappingPlatform === storedPlatform)) continue;
    const alias = imStore.getSessionMapping(key, mappingPlatform, agentId);
    if (alias && alias.coworkSessionId !== session.id) continue;
    if (!alias) imStore.createSessionMapping(key, mappingPlatform, session.id, agentId);
    if (replyRoute) imStore.setConversationReplyRoute(mappingPlatform, key, replyRoute);
  }
  return imSessionTitle;
}

export function createAndBindImSession(
  route: ResolvedImConversationRoute,
  deps: {
    coworkStore: ImRouteCoworkStorePort;
    imStore: ImRouteIMStorePort;
    notifySessionsChanged?: (sessionId: string) => void;
  },
): CoworkSession {
  const ownershipOptions = deps.coworkStore.remote
    ? automationSessionOptions(deps.coworkStore, route.sourceId)
    : undefined;
  const session = ownershipOptions
    ? deps.coworkStore.createSession(
        route.imSessionTitle,
        route.resolvedCwd,
        '',
        'auto',
        undefined,
        route.agentId,
        '',
        ownershipOptions,
      )
    : deps.coworkStore.createSession(
        route.imSessionTitle,
        route.resolvedCwd,
        '',
        'auto',
        undefined,
        route.agentId,
      );

  if (route.existingMapping && !route.ordinaryGroup) {
    deps.imStore.updateSessionMappingTarget(
      route.storedChatId,
      route.storedPlatform,
      session.id,
      route.agentId,
      undefined,
      route.existingMapping.agentId,
    );
  } else if (!route.ordinaryGroup) {
    deps.imStore.createSessionMapping(route.conversationId, route.mappingPlatform, session.id, route.agentId);
  }

  if (route.ordinaryGroup) {
    deps.imStore.recordGroupSessionRoute(route.ordinaryGroup, route.mappingPlatform, session.id, route.agentId);
  }

  if (route.topic) {
    syncFeishuTopicMappingsAndTitle(route, session, deps.imStore);
  }

  deps.notifySessionsChanged?.(session.id);
  return deps.coworkStore.getSession(session.id) ?? session;
}
