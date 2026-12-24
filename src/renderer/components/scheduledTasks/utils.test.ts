import { describe, expect, test } from 'vitest';

import { DeliveryMode, ScheduleKind } from '../../../scheduledTask/constants';
import type { ScheduledTask, ScheduledTaskConversationOption } from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import {
  channelOptionMatchesSelection,
  conversationOptionMatchesValue,
  formatDateTimeMinute,
  formatDeliveryLabel,
  formatElapsedDuration,
  formatRunFollowUpPrompt,
  formatScheduleLabel,
  getTaskDisplayStatus,
  stripCronMetadataPrefix,
  TaskDisplayStatus,
} from './utils';

test('matches saved Feishu topics by exact native identity even if the reply anchor changes', () => {
  const a = 'oc_Chat#__feishu_reply_to=om_First&__feishu_thread_id=omt_A';
  expect(conversationOptionMatchesValue('feishu', a, 'chat:oc_Chat#__feishu_reply_to=om_Next&__feishu_thread_id=omt_A')).toBe(true);
  expect(conversationOptionMatchesValue('feishu', a, 'group:oc_Chat:thread:om_First')).toBe(true);
  expect(conversationOptionMatchesValue('feishu', a, 'group:oc_Chat:thread:omt_a')).toBe(false);
  expect(conversationOptionMatchesValue('feishu', a, 'oc_Chat')).toBe(false);
});

function makeTask(overrides: {
  enabled?: boolean;
  runningAtMs?: number | null;
  lastStatus?: ScheduledTask['state']['lastStatus'];
  lastDeliveryFailed?: boolean;
  deliveryMode?: ScheduledTask['delivery']['mode'];
}): ScheduledTask {
  return {
    id: 'task-1',
    name: 'Task',
    description: '',
    enabled: overrides.enabled ?? true,
    schedule: { kind: 'cron', expr: '0 9 * * *' },
    sessionTarget: 'isolated',
    wakeMode: 'now',
    payload: { kind: 'agentTurn', message: 'hello' },
    delivery: { mode: overrides.deliveryMode ?? 'none' },
    agentId: null,
    sessionKey: null,
    state: {
      nextRunAtMs: null,
      lastRunAtMs: null,
      lastStatus: overrides.lastStatus ?? null,
      lastError: null,
      lastDurationMs: null,
      runningAtMs: overrides.runningAtMs ?? null,
      consecutiveErrors: 0,
      ...(overrides.lastDeliveryFailed ? { lastDeliveryFailed: true } : {}),
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as ScheduledTask;
}

describe('getTaskDisplayStatus', () => {
  test('running wins over everything, including paused', () => {
    expect(getTaskDisplayStatus(makeTask({ runningAtMs: 123, enabled: false }))).toBe(
      TaskDisplayStatus.Running,
    );
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'running' }))).toBe(
      TaskDisplayStatus.Running,
    );
  });

  test('disabled task shows paused regardless of last result', () => {
    expect(getTaskDisplayStatus(makeTask({ enabled: false, lastStatus: 'error' }))).toBe(
      TaskDisplayStatus.Paused,
    );
  });

  test('enabled task reflects the last run result', () => {
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'success' }))).toBe(
      TaskDisplayStatus.Success,
    );
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'success', lastDeliveryFailed: true, deliveryMode: 'announce' }))).toBe(
      TaskDisplayStatus.DeliveryFailed,
    );
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'success', lastDeliveryFailed: true, deliveryMode: 'none' }))).toBe(
      TaskDisplayStatus.Success,
    );
    expect(getTaskDisplayStatus(makeTask({ enabled: false, lastStatus: 'success', lastDeliveryFailed: true, deliveryMode: 'announce' }))).toBe(
      TaskDisplayStatus.Paused,
    );
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'error' }))).toBe(TaskDisplayStatus.Error);
    expect(getTaskDisplayStatus(makeTask({ lastStatus: 'skipped' }))).toBe(
      TaskDisplayStatus.Skipped,
    );
  });

  test('enabled task without any run shows never', () => {
    expect(getTaskDisplayStatus(makeTask({}))).toBe(TaskDisplayStatus.Never);
  });
});

describe('formatElapsedDuration', () => {
  test('formats seconds, minutes and hours', () => {
    expect(formatElapsedDuration(0)).toBe('0s');
    expect(formatElapsedDuration(42_000)).toBe('42s');
    expect(formatElapsedDuration(3 * 60_000 + 12_000)).toBe('3m 12s');
    expect(formatElapsedDuration(65 * 60_000)).toBe('1h 05m');
  });

  test('handles invalid input', () => {
    expect(formatElapsedDuration(-5)).toBe('0s');
    expect(formatElapsedDuration(Number.NaN)).toBe('0s');
  });
});

describe('conversationOptionMatchesValue', () => {
  const conversationId = 'weixin-bot-1:direct:wxid_zhangsan@im.wechat';

  test('matches the saved bare peer id regardless of casing', () => {
    // Saved targets carry the channel-native casing while conversation ids
    // derive from lowercased OpenClaw session keys.
    expect(
      conversationOptionMatchesValue(
        'openclaw-weixin',
        conversationId,
        'WxId_ZhangSan@im.wechat',
      ),
    ).toBe(true);
  });

  test('matches full conversation ids and trailing segments', () => {
    expect(conversationOptionMatchesValue('openclaw-weixin', conversationId, conversationId)).toBe(
      true,
    );
    expect(
      conversationOptionMatchesValue(
        'openclaw-weixin',
        conversationId,
        'direct:wxid_zhangsan@im.wechat',
      ),
    ).toBe(true);
  });

  test('matches QQ group targets with preserved group: prefix', () => {
    expect(conversationOptionMatchesValue('qqbot', 'group:QQ_GROUP_OPENID', 'group:QQ_GROUP_OPENID')).toBe(true);
    expect(conversationOptionMatchesValue('qqbot', 'qq-1:group:qq_group_openid', 'group:QQ_GROUP_OPENID')).toBe(true);
  });

  test('rejects different peers and empty values', () => {
    expect(
      conversationOptionMatchesValue('openclaw-weixin', conversationId, 'someone-else@im.wechat'),
    ).toBe(false);
    expect(conversationOptionMatchesValue('openclaw-weixin', conversationId, '')).toBe(false);
  });
});

describe('channelOptionMatchesSelection', () => {
  test('single-instance options match regardless of the saved accountId', () => {
    const option = { value: 'openclaw-weixin', label: 'WeChat' };
    expect(channelOptionMatchesSelection(option, 'openclaw-weixin', undefined)).toBe(true);
    expect(channelOptionMatchesSelection(option, 'openclaw-weixin', 'weixin-bot-1')).toBe(
      true,
    );
    expect(channelOptionMatchesSelection(option, 'telegram', undefined)).toBe(false);
  });

  test('multi-instance options require the exact accountId', () => {
    const option = { value: 'feishu', label: '生产实例', accountId: '5ba0851a' };
    expect(channelOptionMatchesSelection(option, 'feishu', '5ba0851a')).toBe(true);
    expect(channelOptionMatchesSelection(option, 'feishu', 'other')).toBe(false);
    expect(channelOptionMatchesSelection(option, 'feishu', undefined)).toBe(false);
  });

  test('matches current POPO tasks to the full bot instance and existing tasks to the short ID', () => {
    const option = { value: 'moltbot-popo', label: 'Reminders', accountId: '12345678-bot', filterAccountId: '12345678' };
    expect(channelOptionMatchesSelection(option, option.value, '12345678-bot')).toBe(true);
    expect(channelOptionMatchesSelection(option, option.value, '12345678')).toBe(true);
    expect(channelOptionMatchesSelection(option, option.value, '12345678-other')).toBe(false);
    expect(channelOptionMatchesSelection({ ...option, filterAccountId: option.accountId }, option.value, '12345678')).toBe(false);
  });

  test('matches non-POPO multi-instance channels by full instanceId or unambiguous filterAccountId', () => {
    const option = { value: 'feishu', label: 'Bot A', accountId: '5ba0851a-full-uuid', filterAccountId: '5ba0851a' };
    expect(channelOptionMatchesSelection(option, 'feishu', '5ba0851a-full-uuid')).toBe(true);
    expect(channelOptionMatchesSelection(option, 'feishu', '5ba0851a')).toBe(true);
    expect(channelOptionMatchesSelection(option, 'feishu', '5ba0851a-other')).toBe(false);
    expect(channelOptionMatchesSelection({ ...option, filterAccountId: option.accountId }, 'feishu', '5ba0851a')).toBe(false);
  });
});

describe('formatDeliveryLabel', () => {
  const conversation: ScheduledTaskConversationOption = {
    conversationId: 'weixin-bot-1:direct:wxid_zhangsan@im.wechat',
    platform: 'weixin',
    coworkSessionId: 'session-1',
    lastActiveAt: 1,
    peerKind: 'direct',
    displayName: '张三',
  };

  test('resolves the saved target to the friendly conversation name', () => {
    const label = formatDeliveryLabel(
      {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'WxId_ZhangSan@im.wechat',
      },
      { conversations: [conversation] },
    );
    expect(label).toContain('张三');
    expect(label).not.toContain('WxId_ZhangSan');
  });

  test('falls back to the parsed target when no conversation matches', () => {
    const label = formatDeliveryLabel(
      { mode: DeliveryMode.Announce, channel: 'openclaw-weixin', to: 'someone-else@im.wechat' },
      { conversations: [conversation] },
    );
    expect(label).toContain('someone-else');
  });

  test('shows the channel instance name the form picker uses, without mode jargon', () => {
    const channels = [
      { value: 'feishu', label: '1 号', accountId: 'acc-1' },
      { value: 'feishu', label: '2 号', accountId: 'acc-2' },
    ];
    const label = formatDeliveryLabel(
      { mode: DeliveryMode.Announce, channel: 'feishu', accountId: 'acc-2', to: 'wangning' },
      { channels },
    );
    expect(label).toContain('2 号');
    expect(label).toContain('wangning');
    expect(label).not.toContain(i18nService.t('scheduledTasksFormDeliveryModeAnnounce'));
  });
});

describe('formatDateTimeMinute', () => {
  test('drops seconds from the rendered timestamp', () => {
    const label = formatDateTimeMinute(new Date(2026, 6, 6, 13, 0, 59));
    expect(label).toMatch(/\d{1,2}:\d{2}/);
    expect(label).not.toContain(':59');
  });
});

describe('stripCronMetadataPrefix', () => {
  test('removes the cron routing tag from the prompt', () => {
    expect(
      stripCronMetadataPrefix('[cron:e49b2a3b-0030 科技早报] 请收集并总结新闻'),
    ).toBe('请收集并总结新闻');
  });

  test('keeps text without a cron tag unchanged', () => {
    expect(stripCronMetadataPrefix('普通消息 [cron:not-a-prefix]')).toBe(
      '普通消息 [cron:not-a-prefix]',
    );
  });

  test('only strips the leading tag, not later brackets', () => {
    expect(stripCronMetadataPrefix('[cron:id name] keep [this]')).toBe('keep [this]');
  });
});

describe('formatScheduleLabel', () => {
  test.each([
    '0 9 * * *',
    '0 9 * * 1-5',
    '15 * * * *',
    '0 9 15 * *',
    '0 9 * 1 *',
  ])('includes explicit timezone suffix for %s', expr => {
    const label = formatScheduleLabel({
      kind: ScheduleKind.Cron,
      expr,
      tz: 'America/New_York',
    });

    expect(label).toContain('(America/New_York)');
  });

  test('omits timezone suffix when tz is absent or whitespace-only', () => {
    const withoutTz = formatScheduleLabel({ kind: ScheduleKind.Cron, expr: '0 9 * * *' });
    const blankTz = formatScheduleLabel({ kind: ScheduleKind.Cron, expr: '0 9 * * *', tz: '   ' });

    expect(blankTz).toBe(withoutTz);
    expect(blankTz).not.toContain('()');
  });
});

describe('formatRunFollowUpPrompt', () => {
  test('renders multiline markdown report as a blockquote without JSON escaping', () => {
    const prompt = formatRunFollowUpPrompt(
      '总结一下重点',
      '以下结果仅供参考：',
      '第一行 "引号"\r\n\r\n- [链接](https://example.com)',
    );
    expect(prompt).toBe('总结一下重点\n\n以下结果仅供参考：\n> 第一行 "引号"\n>\n> - [链接](https://example.com)');
  });
});
