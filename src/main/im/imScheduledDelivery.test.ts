import { describe, expect, test, vi } from 'vitest';

import { DeliveryMode } from '../../scheduledTask/constants';
import type { ScheduledTaskDelivery } from '../../scheduledTask/types';
import {
  DshPermissionPreset,
  DshScheduleTool,
  LobsterScheduleAction,
  RetainedImPlatform,
  ScheduleEditAction,
} from '../../shared/dshEngine/hostConstants';
import { ImPeerKind } from '../../shared/platform';
import {
  buildImOriginScheduleDelivery,
  formatScheduleCreateDeliveryNote,
  formatScheduleDeliverySummary,
  imScheduleInstruction,
  LobsterScheduleDeliveryTarget,
  resolveScheduleToolDelivery,
  scheduledImDeliveryInstruction,
} from './imScheduledDelivery';

describe('buildImOriginScheduleDelivery', () => {
  test('builds announce routes across all 8 retained IM platforms preserving casing, prefixes, topics, and account IDs', () => {
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Feishu,
      instanceId: 'feishu-bot-full-uuid',
      chatId: 'oc_DirectChat',
      chatType: 'direct',
      text: 'remind me',
    })).toEqual({
      platform: RetainedImPlatform.Feishu,
      chatType: ImPeerKind.Direct,
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'feishu',
        accountId: 'feishu-bot-full-uuid',
        to: 'oc_DirectChat',
      },
    });

    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Feishu,
      instanceId: 'feishu-bot-full-uuid',
      chatId: 'oc_TopicGroup',
      chatType: 'group',
      replyContext: { threadId: 'omt_ThreadA', rootMessageId: 'om_Root1' },
      text: 'weekly sync',
    })).toEqual({
      platform: RetainedImPlatform.Feishu,
      chatType: ImPeerKind.Group,
      isTopic: true,
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'feishu',
        accountId: 'feishu-bot-full-uuid',
        to: 'oc_TopicGroup#__feishu_reply_to=om_Root1&__feishu_thread_id=omt_ThreadA',
      },
    });

    // Cached Feishu topic anchor fills missing replyToMessageId.
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Feishu,
      instanceId: 'default',
      chatId: 'oc_TopicGroup',
      chatType: 'group',
      replyContext: { threadId: 'omt_ThreadA' },
      text: 'weekly sync',
    }, {
      feishuReplyRoute: { chatId: 'oc_TopicGroup', threadId: 'omt_ThreadA', replyToMessageId: 'om_Cached' },
    })).toEqual({
      platform: RetainedImPlatform.Feishu,
      chatType: ImPeerKind.Group,
      isTopic: true,
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'feishu',
        to: 'oc_TopicGroup#__feishu_reply_to=om_Cached&__feishu_thread_id=omt_ThreadA',
      },
    });

    // Missing Feishu topic replyToMessageId degrades safely to group chat without throwing.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(buildImOriginScheduleDelivery({
        platform: RetainedImPlatform.Feishu,
        instanceId: 'default',
        chatId: 'oc_TopicGroup',
        chatType: 'group',
        replyContext: { threadId: 'omt_ThreadOnly' },
        text: 'weekly sync',
      })).toEqual({
        platform: RetainedImPlatform.Feishu,
        chatType: ImPeerKind.Group,
        delivery: {
          mode: DeliveryMode.Announce,
          channel: 'feishu',
          to: 'oc_TopicGroup',
        },
      });
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }

    // Weixin: default instance omits accountId; secondary account normalizes via legacyWeixinAccountId.
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Weixin,
      instanceId: 'default',
      chatId: 'WxId_MixedCase@im.wechat',
      chatType: 'direct',
      text: 'hi',
    })).toEqual({
      platform: RetainedImPlatform.Weixin,
      chatType: ImPeerKind.Direct,
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'WxId_MixedCase@im.wechat',
      },
    });
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Weixin,
      instanceId: 'work@im.bot',
      chatId: 'WxId_MixedCase@im.wechat',
      chatType: 'direct',
      text: 'hi',
    })).toEqual({
      platform: RetainedImPlatform.Weixin,
      chatType: ImPeerKind.Direct,
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        accountId: 'work-im-bot',
        to: 'WxId_MixedCase@im.wechat',
      },
    });

    // DingTalk & WeCom keep original casing.
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.DingTalk,
      instanceId: 'dt-bot-1',
      chatId: 'cidMixedCaseGroup==',
      chatType: 'group',
      text: 'hi',
    })?.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'dingtalk-connector',
      accountId: 'dt-bot-1',
      to: 'cidMixedCaseGroup==',
    });
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.WeCom,
      instanceId: 'wc-bot-1',
      chatId: 'wrMixedCaseChatId',
      chatType: 'group',
      text: 'hi',
    })?.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'wecom',
      accountId: 'wc-bot-1',
      to: 'wrMixedCaseChatId',
    });

    // QQ group MUST keep `group:` prefix so proactive qqTarget routes to /v2/groups/.
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.QQ,
      instanceId: 'qq-bot-1',
      chatId: 'GROUP_OPENID_ABC',
      chatType: 'group',
      text: 'hi',
    })?.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'qqbot',
      accountId: 'qq-bot-1',
      to: 'group:GROUP_OPENID_ABC',
    });
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.QQ,
      instanceId: 'qq-bot-1',
      chatId: 'USER_OPENID_XYZ',
      chatType: 'direct',
      text: 'hi',
    })?.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'qqbot',
      accountId: 'qq-bot-1',
      to: 'USER_OPENID_XYZ',
    });

    // Telegram forum topic & Discord & POPO direct/group.
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Telegram,
      instanceId: 'tg-1',
      chatId: '-100123456:topic:42',
      chatType: 'group',
      text: 'hi',
    })).toEqual({
      platform: RetainedImPlatform.Telegram,
      chatType: ImPeerKind.Group,
      isTopic: true,
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'telegram',
        accountId: 'tg-1',
        to: '-100123456:topic:42',
      },
    });
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Discord,
      instanceId: 'dc-1',
      chatId: '9876543210',
      chatType: 'group',
      text: 'hi',
    })?.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'discord',
      accountId: 'dc-1',
      to: '9876543210',
    });
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Popo,
      instanceId: 'popo-full-uuid',
      chatId: 'alice@example.com',
      chatType: 'direct',
      text: 'hi',
    })?.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'moltbot-popo',
      accountId: 'popo-full-uuid',
      to: 'alice@example.com',
    });
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Popo,
      instanceId: 'popo-full-uuid',
      chatId: '12345',
      chatType: 'direct',
      text: 'hi',
    })?.delivery).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'moltbot-popo',
      accountId: 'popo-full-uuid',
      to: 'direct:12345',
    });
  });

  test('returns undefined for retired platforms or empty chatId', () => {
    expect(buildImOriginScheduleDelivery({
      platform: 'email',
      chatId: 'alice@example.com',
      text: 'hi',
    })).toBeUndefined();
    expect(buildImOriginScheduleDelivery({
      platform: RetainedImPlatform.Feishu,
      chatId: '   ',
      text: 'hi',
    })).toBeUndefined();
  });
});

describe('resolveScheduleToolDelivery', () => {
  const activeFeishu = buildImOriginScheduleDelivery({
    platform: RetainedImPlatform.Feishu,
    instanceId: 'feishu-bot-1',
    chatId: 'oc_TeamGroup',
    chatType: 'group',
    text: 'remind me',
  })!;

  const activePopoGroup = buildImOriginScheduleDelivery({
    platform: RetainedImPlatform.Popo,
    instanceId: 'popo-bot-1',
    chatId: '8054099',
    chatType: 'group',
    text: 'remind me',
  })!;

  test('defaults to active IM origin on create, desktop when no active IM, and allows desktop opt-out', () => {
    expect(resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Create,
      args: {},
      resolveActiveIm: () => activeFeishu,
    }).delivery).toEqual(activeFeishu.delivery);

    expect(resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Create,
      args: {},
      resolveActiveIm: () => undefined,
    }).delivery).toEqual({ mode: DeliveryMode.None });

    expect(resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Create,
      args: { deliveryTarget: LobsterScheduleDeliveryTarget.Desktop },
      resolveActiveIm: () => activeFeishu,
    }).delivery).toEqual({ mode: DeliveryMode.None });
  });

  test('rejects invalid deliveryTarget, desktop/POPO conflicts, and current_chat outside IM', () => {
    expect(() => resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Create,
      args: { deliveryTarget: 'email' },
    })).toThrow(/current_chat/);

    expect(() => resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Create,
      args: { deliveryTarget: LobsterScheduleDeliveryTarget.Desktop, popoGroup: 'current' },
    })).toThrow(/popoGroup/);

    expect(() => resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Create,
      args: { deliveryTarget: LobsterScheduleDeliveryTarget.CurrentChat },
      resolveActiveIm: () => undefined,
    })).toThrow();
  });

  test.each([
    { popoGroup: '', popoAtUids: [] },
    { popoGroup: '  ' },
    { popoAtUids: [] },
  ])('ignores empty POPO placeholders %j for desktop, IM, and prompt-only edits', args => {
    const resolvePopoGroup = vi.fn(() => activePopoGroup.delivery);
    const context = { resolvePopoGroup, resolveActiveIm: () => activeFeishu };
    for (const action of [LobsterScheduleAction.Create, LobsterScheduleAction.Update] as const) {
      expect(resolveScheduleToolDelivery({
        ...context, action, args: { ...args, deliveryTarget: LobsterScheduleDeliveryTarget.Desktop },
      }).delivery).toEqual({ mode: DeliveryMode.None });
    }
    expect(resolveScheduleToolDelivery({ ...context, action: LobsterScheduleAction.Create, args }).delivery).toEqual(activeFeishu.delivery);
    expect(resolveScheduleToolDelivery({
      ...context, action: LobsterScheduleAction.Update, args: { ...args, deliveryTarget: LobsterScheduleDeliveryTarget.CurrentChat },
    }).delivery).toEqual(activeFeishu.delivery);
    expect(resolveScheduleToolDelivery({
      ...context, action: LobsterScheduleAction.Update, args: { ...args, prompt: 'Use the built-in browser' },
      existingDelivery: { ...activePopoGroup.delivery, popoAtUids: ['123'] },
    })).toEqual({});
    expect(resolvePopoGroup).not.toHaveBeenCalled();
  });

  test('preserves POPO mentions on the same route unless an explicit group clears them', () => {
    const existingDelivery = { ...activePopoGroup.delivery, popoAtUids: ['123'] };
    const context = {
      action: LobsterScheduleAction.Update, existingDelivery, resolvePopoGroup: () => activePopoGroup.delivery,
      resolveActiveIm: () => activePopoGroup,
    };
    const popoGroup = activePopoGroup.delivery.to;
    expect(resolveScheduleToolDelivery({ ...context, args: { popoGroup } }).delivery).toEqual(existingDelivery);
    expect(resolveScheduleToolDelivery({
      ...context, args: { deliveryTarget: LobsterScheduleDeliveryTarget.CurrentChat, popoGroup: '', popoAtUids: [] },
    }).delivery).toEqual(existingDelivery);
    expect(resolveScheduleToolDelivery({
      ...context, args: { popoGroup, popoAtUids: [] },
    }).delivery).toEqual(activePopoGroup.delivery);
  });

  test.each([
    { popoGroup: '8054099', popoAtUids: [] },
    { popoGroup: ' ', popoAtUids: ['123'] },
    { popoAtUids: [' '] },
    { popoAtUids: '123' },
    { popoGroup: 42 },
  ])('still rejects conflicting desktop delivery with POPO arguments %j', args => {
    expect(() => resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Update, args: { ...args, deliveryTarget: LobsterScheduleDeliveryTarget.Desktop },
    })).toThrow(/popoGroup/);
  });

  test('preserves existing delivery on update unless explicitly changed', () => {
    const existing: ScheduledTaskDelivery = {
      ...activePopoGroup.delivery,
      popoAtUids: ['alice@example.com'],
    };

    expect(resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Update,
      args: {},
      existingDelivery: existing,
      resolveActiveIm: () => activeFeishu,
    })).toEqual({});

    expect(resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Update,
      args: { deliveryTarget: LobsterScheduleDeliveryTarget.Desktop },
      existingDelivery: existing,
      resolveActiveIm: () => activeFeishu,
    }).delivery).toEqual({ mode: DeliveryMode.None });

    expect(resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Update,
      args: { deliveryTarget: LobsterScheduleDeliveryTarget.CurrentChat },
      existingDelivery: existing,
      resolveActiveIm: () => activePopoGroup,
    }).delivery).toEqual(existing);

    expect(resolveScheduleToolDelivery({
      action: LobsterScheduleAction.Update,
      args: { deliveryTarget: LobsterScheduleDeliveryTarget.CurrentChat },
      existingDelivery: existing,
      resolveActiveIm: () => activeFeishu,
    }).delivery).toEqual(activeFeishu.delivery);
  });
});

describe('instructions, summaries, and subagent guard', () => {
  test('generates schedule instructions for both generic IM and POPO', () => {
    const feishuInstr = imScheduleInstruction({
      platform: RetainedImPlatform.Feishu,
      chatId: 'oc_1',
      text: 'hi',
    });
    expect(feishuInstr).toContain(DshScheduleTool.Legacy);
    expect(feishuInstr).toContain(DshScheduleTool.View);
    expect(feishuInstr).toContain(`${DshScheduleTool.Edit} with action="${ScheduleEditAction.UpdatePrompt}", id, prompt, and expectedUpdatedAt`);
    expect(feishuInstr).toContain('deliveryTarget="desktop"');
    expect(feishuInstr).toContain('Do not write or run a script');
    expect(feishuInstr).not.toContain('popoGroup');

    const popoInstr = imScheduleInstruction({
      platform: RetainedImPlatform.Popo,
      chatId: '8054099',
      chatType: 'group',
      text: 'hi',
    });
    expect(popoInstr).toContain(DshScheduleTool.Legacy);
    expect(popoInstr).toContain(DshScheduleTool.View);
    expect(popoInstr).toContain(ScheduleEditAction.UpdatePrompt);
    expect(popoInstr).toContain('popoGroup="current"');
  });

  test('generates execution delivery instructions for all announce IM channels and omits for none/webhook', () => {
    expect(scheduledImDeliveryInstruction({ mode: DeliveryMode.None })).toBeUndefined();
    expect(scheduledImDeliveryInstruction({ mode: DeliveryMode.Webhook, to: 'https://example.com' })).toBeUndefined();

    const feishuExec = scheduledImDeliveryInstruction({
      mode: DeliveryMode.Announce,
      channel: 'feishu',
      to: 'oc_1',
    });
    expect(feishuExec).toContain('feishu');
    expect(feishuExec).toContain('Do not use a script');
    expect(feishuExec).toContain('MEDIA:./relative/path');

    const popoGroupExec = scheduledImDeliveryInstruction({
      mode: DeliveryMode.Announce,
      channel: 'moltbot-popo',
      to: '8054099',
      popoAtUids: ['alice@example.com'],
    });
    expect(popoGroupExec).toContain('POPO group');
    expect(popoGroupExec).toContain('mentioned automatically');
  });

  test('formats delivery summaries and platform reliability hints', () => {
    expect(formatScheduleDeliverySummary({ mode: DeliveryMode.None })).toBeTruthy();
    expect(formatScheduleDeliverySummary({ mode: DeliveryMode.Webhook, to: 'https://example.com' })).toBe('Webhook');
    expect(formatScheduleDeliverySummary({
      mode: DeliveryMode.Announce,
      channel: 'feishu',
      to: 'oc_1#__feishu_reply_to=om_1&__feishu_thread_id=omt_1',
    })).toMatch(/话题|topic/i);
    expect(formatScheduleDeliverySummary({
      mode: DeliveryMode.Announce,
      channel: 'qqbot',
      to: 'group:OPENID',
    })).toMatch(/QQ/);

    expect(formatScheduleCreateDeliveryNote({
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to: 'wx-1',
    })).toBeTruthy();
    expect(formatScheduleCreateDeliveryNote({
      mode: DeliveryMode.Announce,
      channel: 'qqbot',
      to: 'user-1',
    })).toBeTruthy();
    expect(formatScheduleCreateDeliveryNote({
      mode: DeliveryMode.Announce,
      channel: 'feishu',
      to: 'oc_1',
    })).toBeUndefined();
  });

  test('rejects delegated subagents in host-tools schedule guard helper', async () => {
    const helperPath = '../../../dsh-bundles/lobsterai-host/plugins/host-tools-helpers.mjs';
    const { assertScheduleToolAllowedForCaller } = await import(helperPath);

    expect(() => assertScheduleToolAllowedForCaller(undefined, () => 0)).not.toThrow();
    expect(() => assertScheduleToolAllowedForCaller(undefined, () => 0, DshScheduleTool.View)).toThrow();
    const readOnly = (tool: DshScheduleTool, action?: LobsterScheduleAction) =>
      assertScheduleToolAllowedForCaller({}, () => 0, tool, { action }, DshPermissionPreset.ReadOnly);
    expect(() => readOnly(DshScheduleTool.List)).not.toThrow();
    expect(() => readOnly(DshScheduleTool.View)).not.toThrow();
    expect(() => readOnly(DshScheduleTool.Legacy, LobsterScheduleAction.List)).not.toThrow();
    expect(() => readOnly(DshScheduleTool.Edit, LobsterScheduleAction.List)).toThrow();
    expect(() => readOnly(DshScheduleTool.Create)).toThrow();
    expect(() => readOnly(DshScheduleTool.Legacy, LobsterScheduleAction.Update)).toThrow();
    expect(() => assertScheduleToolAllowedForCaller({ session: { header: {} } }, () => 0)).not.toThrow();
    expect(() => assertScheduleToolAllowedForCaller({ session: { header: {} } }, () => 1)).toThrow(/subagent/i);
    expect(() => assertScheduleToolAllowedForCaller(
      { session: { header: { origin: 'subagent' } } },
      () => 0,
    )).toThrow(/subagent/i);
  });
});
