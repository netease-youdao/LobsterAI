import { describe, expect, test, vi } from 'vitest';

import { DeliveryMode } from '../../scheduledTask/constants';
import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { isPopoGroupDelivery } from '../../shared/im/popoMentions';
import { ImPeerKind } from '../../shared/platform';
import { popoScheduleGroupRoute, readPopoScheduleDelivery, scheduledPopoMessage } from './popoScheduledDelivery';

const group = { platform: RetainedImPlatform.Popo, chatType: ImPeerKind.Group, instanceId: 'bot-B', chatId: '42', text: 'remind me' };
const route = { mode: DeliveryMode.Announce, channel: 'moltbot-popo', accountId: 'bot-B', to: '42' };
const uid = 'on-duty@example.com';

describe('scheduled POPO group reminders', () => {
  test('binds the active group bot, and only resolves known groups from a direct chat', () => {
    const known = vi.fn((id: string) => id === '42');
    expect(popoScheduleGroupRoute(group, 'current', known)).toEqual(route);
    expect(popoScheduleGroupRoute(group, '43', known)).toBeUndefined();
    expect(known).not.toHaveBeenCalled();
    const dm = { ...group, chatType: ImPeerKind.Direct, chatId: uid };
    expect(popoScheduleGroupRoute(dm, '42', known)).toEqual(route);
    expect(popoScheduleGroupRoute(dm, '43', known)).toBeUndefined();
    expect(popoScheduleGroupRoute(dm, 'current', known)).toBeUndefined();
    expect(popoScheduleGroupRoute({ ...dm, platform: RetainedImPlatform.QQ }, '42', known)).toBeUndefined();
  });

  test('keeps local tasks local and rejects unresolved routes, display names and broadcast targets', () => {
    expect(readPopoScheduleDelivery({})).toBeUndefined();
    expect(() => readPopoScheduleDelivery({ popoAtUids: [uid] })).toThrow();
    for (const invalid of ['all', '姓名', 'A B', null]) {
      expect(() => readPopoScheduleDelivery({ popoAtUids: [uid, invalid] }, () => route)).toThrow();
    }
    expect(readPopoScheduleDelivery({ popoAtUids: [uid, '123', uid] }, () => route)).toEqual({ ...route, popoAtUids: [uid, '123'] });
  });

  test('resolves a blank group only for real mentions and keeps group access checks', () => {
    const resolve = vi.fn((id: string) => popoScheduleGroupRoute(group, id, () => false));
    expect(readPopoScheduleDelivery({ popoGroup: ' ', popoAtUids: [] }, resolve)).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    expect(readPopoScheduleDelivery({ popoGroup: ' ', popoAtUids: [uid] }, resolve)).toEqual({ ...route, popoAtUids: [uid] });
    expect(resolve).toHaveBeenCalledWith('current');
    expect(() => readPopoScheduleDelivery({ popoGroup: '43', popoAtUids: [] }, resolve)).toThrow();
    for (const invalid of [null, 0, false, {}]) {
      expect(() => readPopoScheduleDelivery({ popoGroup: invalid }, resolve)).toThrow();
      expect(() => readPopoScheduleDelivery({ popoAtUids: invalid }, resolve)).toThrow();
    }
  });

  test('reads task-authored legacy mentions and never promotes generated addresses to recipients', () => {
    expect(isPopoGroupDelivery(route.channel, route.to)).toBe(true);
    expect(isPopoGroupDelivery(route.channel, 'direct:42')).toBe(false);
    expect(isPopoGroupDelivery(RetainedImPlatform.QQ, 'group:42')).toBe(false);
    const text = `reminder\n[AT:${uid}]`;
    expect(scheduledPopoMessage(route, text, text)).toEqual({ text: 'reminder', replyContext: { isGroup: true, popoAtUids: [uid] } });
    expect(scheduledPopoMessage(route, 'summarize a report', text)).toEqual({ text });
    expect(scheduledPopoMessage(route, '提醒并 @ ' + uid, text)).toEqual({ text: 'reminder', replyContext: { isGroup: true, popoAtUids: [uid] } });
    expect(scheduledPopoMessage(route, 'notify x' + uid, text)).toEqual({ text });
    expect(scheduledPopoMessage(route, 'ordinary mail to ' + uid, 'done')).toEqual({ text: 'done' });
    expect(scheduledPopoMessage({ ...route, popoAtUids: ['123'] }, text, 'done')).toEqual({
      text: 'done', replyContext: { isGroup: true, popoAtUids: ['123'] },
    });
  });
});
