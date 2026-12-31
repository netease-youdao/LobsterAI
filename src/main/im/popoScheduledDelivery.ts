import { DeliveryMode } from '../../scheduledTask/constants';
import type { ScheduledTaskDelivery } from '../../scheduledTask/types';
import { DshScheduleTool, RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { isPopoMentionUid } from '../../shared/im/popoMentions';
import { ImPeerKind, PlatformRegistry } from '../../shared/platform';
import { t } from '../i18n';
import type { DshImInboundEvent } from './dshImInboundHandler';

const CURRENT_GROUP = 'current';

export type ResolvePopoScheduleGroup = (sessionId: string, group: string) => ScheduledTaskDelivery | undefined;

export function popoScheduleGroupRoute(
  event: DshImInboundEvent,
  requested: string,
  knowsGroup: (id: string) => boolean,
): ScheduledTaskDelivery | undefined {
  if (event.platform !== RetainedImPlatform.Popo) return undefined;
  const inGroup = event.chatType === ImPeerKind.Group;
  const group = requested === CURRENT_GROUP && inGroup ? event.chatId : requested;
  if (!/^\d+$/.test(group) || (inGroup ? group !== event.chatId : !knowsGroup(group))) return undefined;
  return { mode: DeliveryMode.Announce, channel: PlatformRegistry.channelOf(RetainedImPlatform.Popo),
    accountId: event.instanceId, to: group };
}

export function popoScheduleInstruction(event: DshImInboundEvent): string {
  const mentions = event.replyContext?.popoMentionUids;
  const ids = Array.isArray(mentions) ? mentions.filter(isPopoMentionUid) : [];
  return [
    `For a requested scheduled POPO group reminder, call ${DshScheduleTool.Create} (or ${DshScheduleTool.Edit} for an existing task) with popoGroup and the requested popoAtUids. The scheduler sends the result. Keep the task prompt about the reminder content.`,
    event.chatType === ImPeerKind.Group ? 'Use popoGroup="current" for this group.' : 'For a group named by ID use that group number.',
    isPopoMentionUid(event.senderId) ? `The sender ("me") has POPO UID ${event.senderId}.` : '',
    ids.length ? `Native mentions in this message (excluding this bot): ${ids.join(', ')}.` : '',
    'Use an explicit account address, AppID or native mention. Ask for a POPO mention or account if a name is ambiguous. Do not guess UIDs.',
  ].filter(Boolean).join(' ');
}

// Some tool calls populate every optional field. An empty mention list only
// clears recipients when a group is explicitly selected. Keep malformed values
// visible to the route and UID validators.
export function hasPopoScheduleArgs({ popoGroup, popoAtUids }: Record<string, unknown>): boolean {
  return (popoGroup !== undefined && (typeof popoGroup !== 'string' || popoGroup.trim() !== ''))
    || (popoAtUids !== undefined && (!Array.isArray(popoAtUids) || popoAtUids.length > 0));
}

export function readPopoScheduleDelivery(
  args: Record<string, unknown>,
  resolveGroup?: (group: string) => ScheduledTaskDelivery | undefined,
): ScheduledTaskDelivery | undefined {
  if (!hasPopoScheduleArgs(args)) return undefined;
  const group = args.popoGroup === undefined ? CURRENT_GROUP : args.popoGroup;
  const route = typeof group === 'string' && resolveGroup?.(group.trim() || CURRENT_GROUP);
  if (!route) throw new Error(t('popoScheduleGroupUnavailable'));
  const uids = args.popoAtUids === undefined ? [] : args.popoAtUids;
  if (!Array.isArray(uids) || !uids.every(isPopoMentionUid)) throw new Error(t('popoScheduleInvalidMention'));
  return { ...route, ...(uids.length ? { popoAtUids: [...new Set(uids)] } : {}) };
}

// Migrated OpenClaw reminders may already specify their recipients on the
// final line. Only task-authored recipients may create a notification.
const LEGACY_AT_LINE = /(?:^|\n)\[AT:([^\]\r\n]+)\]\s*$/;

export function scheduledPopoInstruction(delivery: ScheduledTaskDelivery): string {
  return 'LobsterAI will deliver your final text to the configured POPO group. Write the reminder itself; no send tool or connector setup is needed. '
    + (delivery.popoAtUids?.length ? 'The selected members will be mentioned automatically.'
      : 'Only if the task explicitly asks to mention specific members, end the message with [AT:uid1,uid2] using their exact account addresses or numeric AppIDs from the task. Do not invent accounts.');
}

export function scheduledPopoMessage(delivery: ScheduledTaskDelivery, prompt: string, text: string) {
  const fromPrompt = prompt.match(LEGACY_AT_LINE)?.[1].split(',').map(id => id.trim());
  const trailer = text.match(LEGACY_AT_LINE);
  const fromText = trailer?.[1].split(',').map(id => id.trim());
  // Older tasks may describe the mention in prose. Match whole identities
  // from their saved instructions, never an account discovered during a run.
  const promptIds = new Set(prompt.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|[\w.-]+/g));
  const confirmed = fromText?.every(id => isPopoMentionUid(id) && promptIds.has(id)) ? fromText : [];
  const ids = delivery.popoAtUids ?? (fromPrompt?.every(isPopoMentionUid) ? fromPrompt : confirmed);
  if (!Array.isArray(ids) || !ids.every(isPopoMentionUid)) throw new Error(t('popoScheduleInvalidMention'));
  if (!ids.length) return { text };
  const atUids = [...new Set(ids)];
  const clean = trailer && fromText?.every(id => atUids.includes(id)) ? text.slice(0, trailer.index).trimEnd() : text;
  return { text: clean, replyContext: { popoAtUids: atUids, isGroup: true } };
}
