import { DeliveryMode } from '../../scheduledTask/constants';
import type { ScheduledTaskDelivery } from '../../scheduledTask/types';
import {
  DshScheduleTool,
  LobsterScheduleAction,
  RetainedImPlatform,
  type RetainedImPlatform as RetainedImPlatformType,
  ScheduleEditAction,
} from '../../shared/dshEngine/hostConstants';
import {
  type FeishuReplyRoute,
  formatFeishuReplyRoute,
  parseFeishuReplyRoute,
} from '../../shared/im/feishuTopicRoute';
import { isPopoGroupDelivery } from '../../shared/im/popoMentions';
import { parseTelegramGroupTopic } from '../../shared/im/telegramTopicRoute';
import { legacyWeixinAccountId } from '../../shared/im/weixin';
import { ImPeerKind, parseImConversationId, PlatformRegistry } from '../../shared/platform';
import { t } from '../i18n';
import { isRetainedImPlatform } from './dshChannelsBridge';
import type { DshImInboundEvent } from './dshImInboundHandler';
import { getPlatformTitlePrefix, inboundBot, readFeishuThread } from './imConversationRoute';
import { canDeliverImFiles } from './outboundFile';
import {
  hasPopoScheduleArgs,
  popoScheduleInstruction,
  readPopoScheduleDelivery,
  scheduledPopoInstruction,
} from './popoScheduledDelivery';

export const LobsterScheduleDeliveryTarget = {
  CurrentChat: 'current_chat',
  Desktop: 'desktop',
} as const;
export type LobsterScheduleDeliveryTarget =
  typeof LobsterScheduleDeliveryTarget[keyof typeof LobsterScheduleDeliveryTarget];

export interface ActiveImScheduleDelivery {
  delivery: ScheduledTaskDelivery;
  platform: RetainedImPlatformType;
  chatType: typeof ImPeerKind.Direct | typeof ImPeerKind.Group;
  isTopic?: boolean;
}

export type ResolveActiveImScheduleDelivery = (
  sessionId: string,
) => ActiveImScheduleDelivery | undefined;

export function buildImOriginScheduleDelivery(
  event: DshImInboundEvent,
  options?: { feishuReplyRoute?: FeishuReplyRoute | null },
): ActiveImScheduleDelivery | undefined {
  const rawPlatform = event.platform.trim().toLowerCase();
  if (!isRetainedImPlatform(rawPlatform)) return undefined;
  const chatId = event.chatId.trim();
  if (!chatId) return undefined;

  const platform: RetainedImPlatformType = rawPlatform;
  const instanceId = inboundBot(event);
  const chatType = event.chatType === ImPeerKind.Group ? ImPeerKind.Group : ImPeerKind.Direct;
  const channel = PlatformRegistry.channelOf(platform);
  const accountId = instanceId !== 'default'
    ? (platform === RetainedImPlatform.Weixin ? legacyWeixinAccountId(instanceId) : instanceId)
    : undefined;

  let to = chatId;
  let isTopic = false;

  if (platform === RetainedImPlatform.Feishu) {
    const thread = readFeishuThread(event);
    if (thread) {
      const cached = options?.feishuReplyRoute;
      const replyToMessageId = thread.replyToMessageId || cached?.replyToMessageId || '';
      const threadId = cached?.threadId || thread.threadId;
      if (replyToMessageId) {
        to = formatFeishuReplyRoute({ chatId, threadId, replyToMessageId });
        isTopic = true;
      } else {
        console.warn('[ImScheduledDelivery] Feishu topic missing replyToMessageId; falling back to group chat');
      }
    }
  } else if (platform === RetainedImPlatform.Popo && chatType === ImPeerKind.Direct && /^\d+$/.test(chatId)) {
    // Bare numeric POPO targets are interpreted as groups by the scheduler.
    to = `${ImPeerKind.Direct}:${chatId}`;
  } else if (platform === RetainedImPlatform.QQ && chatType === ImPeerKind.Group) {
    to = /^group:/i.test(chatId) ? chatId : `${ImPeerKind.Group}:${chatId}`;
  } else if (platform === RetainedImPlatform.Telegram && chatType === ImPeerKind.Group) {
    isTopic = Boolean(parseTelegramGroupTopic(chatId));
  }

  return {
    delivery: {
      mode: DeliveryMode.Announce,
      channel,
      ...(accountId ? { accountId } : {}),
      to,
    },
    platform,
    chatType,
    ...(isTopic ? { isTopic: true } : {}),
  };
}

function parseDeliveryTargetArg(raw: unknown): LobsterScheduleDeliveryTarget | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new Error(t('imScheduleInvalidDeliveryTarget'));
  }
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === LobsterScheduleDeliveryTarget.CurrentChat
    || normalized === LobsterScheduleDeliveryTarget.Desktop
  ) {
    return normalized;
  }
  throw new Error(t('imScheduleInvalidDeliveryTarget'));
}

function samePopoTarget(
  left: ScheduledTaskDelivery | undefined,
  right: ScheduledTaskDelivery | undefined,
): boolean {
  return Boolean(
    left
    && right
    && left.channel === right.channel
    && left.accountId === right.accountId
    && left.to === right.to,
  );
}

export function resolveScheduleToolDelivery(params: {
  action: typeof LobsterScheduleAction.Create | typeof LobsterScheduleAction.Update;
  args: Record<string, unknown>;
  existingDelivery?: ScheduledTaskDelivery;
  resolveActiveIm?: () => ActiveImScheduleDelivery | undefined;
  resolvePopoGroup?: (group: string) => ScheduledTaskDelivery | undefined;
}): { delivery?: ScheduledTaskDelivery; activeIm?: ActiveImScheduleDelivery } {
  const deliveryTarget = parseDeliveryTargetArg(params.args.deliveryTarget);
  if (deliveryTarget === LobsterScheduleDeliveryTarget.Desktop && hasPopoScheduleArgs(params.args)) {
    throw new Error(t('imScheduleDeliveryTargetConflict'));
  }

  const popoDelivery = readPopoScheduleDelivery(params.args, params.resolvePopoGroup);
  if (popoDelivery) {
    if (
      params.action === LobsterScheduleAction.Update
      && params.args.popoAtUids === undefined
      && samePopoTarget(popoDelivery, params.existingDelivery)
      && params.existingDelivery?.popoAtUids?.length
    ) {
      popoDelivery.popoAtUids = params.existingDelivery.popoAtUids;
    }
    return { delivery: popoDelivery };
  }

  if (deliveryTarget === LobsterScheduleDeliveryTarget.Desktop) {
    return { delivery: { mode: DeliveryMode.None } };
  }

  if (deliveryTarget === LobsterScheduleDeliveryTarget.CurrentChat) {
    const activeIm = params.resolveActiveIm?.();
    if (!activeIm) {
      throw new Error(t('imScheduleCurrentChatUnavailable'));
    }
    const delivery: ScheduledTaskDelivery = { ...activeIm.delivery };
    if (
      params.action === LobsterScheduleAction.Update
      && samePopoTarget(delivery, params.existingDelivery)
      && params.existingDelivery?.popoAtUids?.length
    ) {
      delivery.popoAtUids = params.existingDelivery.popoAtUids;
    }
    return { delivery, activeIm };
  }

  if (params.action === LobsterScheduleAction.Update) {
    return {};
  }

  const activeIm = params.resolveActiveIm?.();
  if (activeIm) {
    return { delivery: { ...activeIm.delivery }, activeIm };
  }
  return { delivery: { mode: DeliveryMode.None } };
}

export function imScheduleInstruction(event: DshImInboundEvent): string {
  const base = [
    `When the user asks to create a scheduled reminder or recurring task in this chat, call ${DshScheduleTool.Legacy}.`,
    `Before editing an existing task, call ${DshScheduleTool.View} first.`,
    `For instruction-only changes, always use ${DshScheduleTool.Edit} with action="${ScheduleEditAction.UpdatePrompt}", id, prompt, and expectedUpdatedAt set to the returned updatedAt. Do not change delivery or recreate the task.`,
    'By default, scheduled results are automatically delivered back to this chat — no webhook, recipient lookup, or send tool is needed.',
    'Keep delivery out of the task prompt. Do not write or run a script to post the result to this chat.',
    'Only pass deliveryTarget="desktop" if the user explicitly asks to keep results on the desktop client without sending them to this chat.',
  ].join(' ');
  if (event.platform.trim().toLowerCase() === RetainedImPlatform.Popo) {
    return `${base} ${popoScheduleInstruction(event)}`;
  }
  return base;
}

export function scheduledImDeliveryInstruction(
  delivery: ScheduledTaskDelivery,
): string | undefined {
  if (delivery.mode !== DeliveryMode.Announce || !delivery.channel || !delivery.to) {
    return undefined;
  }
  const platform = PlatformRegistry.platformOfChannel(delivery.channel);
  if (!platform || !isRetainedImPlatform(platform)) {
    return undefined;
  }
  if (isPopoGroupDelivery(delivery.channel, delivery.to)) {
    return scheduledPopoInstruction(delivery);
  }
  const channelLabel = platform === RetainedImPlatform.Weixin ? 'WeChat (微信 ClawBot)' : platform;
  const parts = [
    `LobsterAI will automatically deliver your final reply to the configured ${channelLabel} chat.`,
    'Write the result directly. Do not use a script, send tool, or webhook to post it to this chat.',
  ];
  if (canDeliverImFiles(platform)) {
    parts.push('To attach a workspace file or image, include its Markdown file link or a MEDIA:./relative/path line.');
  }
  return parts.join(' ');
}

export function formatScheduleDeliverySummary(delivery: ScheduledTaskDelivery): string {
  if (delivery.mode === DeliveryMode.None) {
    return t('scheduleDeliveryDesktopOnly');
  }
  if (delivery.mode === DeliveryMode.Webhook) {
    return t('scheduleDeliveryWebhook');
  }
  const channel = delivery.channel?.trim() || '';
  const platform = channel ? PlatformRegistry.platformOfChannel(channel) : undefined;
  const label = platform && isRetainedImPlatform(platform)
    ? getPlatformTitlePrefix(platform)
    : (channel || 'IM');
  const to = delivery.to?.trim() || '';

  if (platform === RetainedImPlatform.Feishu && parseFeishuReplyRoute(to)) {
    return t('scheduleDeliveryImTopic', { channel: label });
  }
  if (platform === RetainedImPlatform.Telegram && parseTelegramGroupTopic(to)) {
    return t('scheduleDeliveryImTopic', { channel: label });
  }
  if (
    isPopoGroupDelivery(channel, to)
    || parseImConversationId(to).peerKind === ImPeerKind.Group
  ) {
    return t('scheduleDeliveryImGroup', { channel: label });
  }
  return label;
}

export function formatScheduleCreateDeliveryNote(
  delivery: ScheduledTaskDelivery,
): string | undefined {
  if (delivery.mode !== DeliveryMode.Announce || !delivery.channel) {
    return undefined;
  }
  const platform = PlatformRegistry.platformOfChannel(delivery.channel);
  if (platform === RetainedImPlatform.Weixin) {
    return t('scheduleDeliveryWeixinHint');
  }
  if (platform === RetainedImPlatform.QQ) {
    return t('scheduleDeliveryQQHint');
  }
  return undefined;
}
