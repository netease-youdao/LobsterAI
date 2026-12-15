import {
  RetainedImPlatform,
  type RetainedImPlatform as RetainedImPlatformType,
} from '../../shared/dshEngine/hostConstants';
import { buildFeishuTopicConversationId, formatFeishuReplyRoute, parseFeishuReplyRoute } from '../../shared/im/feishuTopicRoute';
import { buildWeixinSessionLabel } from '../../shared/im/sessionNaming';
import { parseTelegramGroupTopic } from '../../shared/im/telegramTopicRoute';
import { isClaimedOwnershipSource } from '../../shared/ownership/constants';
import { ImPeerKind } from '../../shared/platform';
import { RemoteHistoryRestore, type RemoteOwner } from '../../shared/remote/constants';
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
import { RESTORED_IM_CLAIM_SOURCE } from '../remote/remoteCloudSyncPolicy';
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
  runSessionTransaction?<T>(operation: () => T): T;
  getSession(id: string, messageLimit?: number): CoworkSession | null;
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
  canResumeClaim?: (sessionId: string) => boolean;
  restored?: { owner: RemoteOwner; canReplace: () => boolean };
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
  const ownership = mappedId ? remote?.ownershipRecord(mappedId) : null;
  const claimedRoute = remote && mappedId && originalRoute && !sourceOwner
    && (isClaimedOwnershipSource(ownership?.source) || ownership?.source === RESTORED_IM_CLAIM_SOURCE);
  const canResumeClaim = claimedRoute ? (sessionId: string) => {
    const mapping = deps.imStore.getSessionMapping(storedChatId, storedPlatform, existingMapping.agentId);
    return mapping?.coworkSessionId === sessionId && sameOwner(currentOwner, remote.owner(sessionId))
      && sameOwner(currentOwner, deps.coworkStore.remoteCreationOwner?.() ?? null) && !remote.sourceOwner(sourceId)
      && canUseAutomationSource(deps.coworkStore, sourceId) && deps.coworkStore.agentOwnership?.canView(agentId, currentOwner) !== false;
  } : undefined;
  const actor = canResumeClaim ? currentOwner : sourceOwner;
  if (deps.coworkStore.agentOwnership?.canView(agentId, actor) === false) {
    console.warn(`[ImConversationRoute] Agent access denied platform=${platform} sourceBound=${!!sourceOwner}`);
    return null;
  }
  const differentQQGroup = Boolean(
    existingMapping && groupId && platform === RetainedImPlatform.QQ
    && !deps.imStore.canReuseQQGroupSession(mappingPlatform, groupId, existingMapping.coworkSessionId),
  );
  let restored: ResolvedImConversationRoute['restored'];
  if (remote && mappedId) {
    const readOnly = ownership?.ownership_status === RemoteHistoryRestore.ReadOnly;
    try {
      if (readOnly) {
        if (!remote.assertHistoryReader(mappedId, actor)) return null;
        remote.assertNoDeletionEffect(mappedId);
      } else {
        remote.assertActor(mappedId, actor);
      }
    } catch {
      console.warn(`[ImConversationRoute] Session access denied platform=${platform} restored=${readOnly} sourceBound=${!!sourceOwner} claimed=${!!claimedRoute}`);
      return null;
    }
    if (readOnly) {
      // A history reader can open a separate conversation only on the original
      // bot/peer/agent route. Never pass the restored session to a writer.
      if (!actor || !sameOwner(actor, currentOwner) || !sameOwner(actor, deps.coworkStore.remoteCreationOwner?.() ?? null)
        || !originalRoute || differentQQGroup || existingMapping.agentId !== agentId
        || deps.coworkStore.getSession(mappedId, 0)?.agentId !== agentId) {
        console.warn(`[ImConversationRoute] Restored route mismatch platform=${platform} sourceBound=${!!sourceOwner}`);
        return null;
      }
      restored = {
        owner: actor,
        canReplace: () => {
          // Resolve again inside the write transaction, including legacy aliases
          // and shared groups, in case a different route has taken precedence.
          const latest = resolveImConversationRoute(event, deps);
          return !!latest?.restored && sameOwner(actor, latest.restored.owner)
            && latest.sourceId === sourceId && latest.conversationId === conversationId
            && !!latest.sourceOwner === !!sourceOwner && latest.agentId === agentId
            && latest.storedPlatform === storedPlatform && latest.storedChatId === storedChatId
            && latest.existingMapping?.coworkSessionId === mappedId;
        },
      };
    } else if (canResumeClaim && !canResumeClaim(mappedId)) {
      console.warn(`[ImConversationRoute] Claim changed platform=${platform}`);
      return null;
    }
  }
  const existingSession = existingMapping && !differentQQGroup && !restored
    ? deps.coworkStore.getSession(existingMapping.coworkSessionId)
    : null;
  if (canResumeClaim && !restored && !existingSession) {
    console.warn(`[ImConversationRoute] Claimed session unavailable platform=${platform}`);
    return null;
  }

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
    restored,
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

interface ImSessionCreationDeps {
  coworkStore: ImRouteCoworkStorePort;
  imStore: ImRouteIMStorePort;
  notifySessionsChanged?: (sessionId: string) => void;
}

export function createAndBindImSession(route: ResolvedImConversationRoute, deps: ImSessionCreationDeps): CoworkSession {
  const { restored } = route;
  const remote = deps.coworkStore.remote;
  let session: CoworkSession;
  if (restored) {
    if (!remote || !deps.coworkStore.runSessionTransaction) throw new Error('IM history ownership unavailable');
    session = deps.coworkStore.runSessionTransaction(() => {
      if (!restored.canReplace()) throw new Error('Restored IM route changed');
      const created = createMappedSession(route, deps);
      const mapping = deps.imStore.getSessionMapping(route.storedChatId, route.storedPlatform, route.agentId);
      if (mapping?.coworkSessionId !== created.id || !sameOwner(restored.owner, remote.owner(created.id))) {
        throw new Error('Restored IM route replacement failed');
      }
      return created;
    });
    console.log(`[ImConversationRoute] Replaced read-only session platform=${route.platform} sourceBound=${!!route.sourceOwner}`);
  } else {
    session = createMappedSession(route, deps);
  }
  deps.notifySessionsChanged?.(session.id);
  return deps.coworkStore.getSession(session.id) ?? session;
}

function createMappedSession(route: ResolvedImConversationRoute, deps: ImSessionCreationDeps): CoworkSession {
  // Carry forward the verified conversation claim without claiming the bot or
  // any of its other peers. No remote publication authority is inherited.
  const ownershipOptions = route.restored && !route.sourceOwner
    ? { owner: route.restored.owner, ownershipSource: RESTORED_IM_CLAIM_SOURCE, syncEnabled: false }
    : deps.coworkStore.remote ? automationSessionOptions(deps.coworkStore, route.sourceId) : undefined;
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

  if (route.existingMapping && (!route.ordinaryGroup || route.restored)) {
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
    if (route.restored) {
      const current = deps.imStore.getSessionMapping(route.ordinaryGroup, route.mappingPlatform, route.agentId);
      if (current && current.coworkSessionId !== session.id && current.coworkSessionId !== route.existingMapping?.coworkSessionId) {
        throw new Error('Conflicting restored IM group mapping');
      }
    }
    deps.imStore.recordGroupSessionRoute(route.ordinaryGroup, route.mappingPlatform, session.id, route.agentId);
  }

  if (route.topic) {
    if (route.restored) {
      for (const key of [route.conversationId, route.topicAlias]) {
        if (!key) continue;
        const alias = deps.imStore.getSessionMapping(key, route.mappingPlatform, route.agentId);
        if (alias && alias.coworkSessionId === route.existingMapping?.coworkSessionId) {
          deps.imStore.updateSessionMappingTarget(key, route.mappingPlatform, session.id, route.agentId, undefined, route.agentId);
        }
      }
    }
    syncFeishuTopicMappingsAndTitle(route, session, deps.imStore);
  }
  return session;
}
