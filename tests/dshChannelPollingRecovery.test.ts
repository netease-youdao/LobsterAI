import { afterEach, expect, test, vi } from 'vitest';

import { DshChannelState, RetainedImPlatform } from '../src/shared/dshEngine/hostConstants';

const driverDirectory = '../dsh-bundles/lobsterai-channels/plugins/drivers/';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test.each([RetainedImPlatform.Telegram, RetainedImPlatform.Weixin])(
  '%s retains the failed delivery and returns to connected after a lost receipt',
  async platform => {
    const telegram = platform === RetainedImPlatform.Telegram;
    const Driver = telegram
      ? (await import(driverDirectory + 'telegram.mjs')).TelegramChannelDriver
      : (await import(driverDirectory + 'weixin.mjs')).WeixinChannelDriver;
    const stop = new AbortController();
    const cursors: Array<number | string> = [];
    const deliveryStates: string[] = [];
    const ids: string[] = [];
    const driver = new Driver({
      config: { dmPolicy: 'open' },
      instanceId: 'polling',
      onInbound: async (event: { messageId: string }) => {
        ids.push(event.messageId);
        deliveryStates.push(driver.state);
        if (deliveryStates.length === 1) throw new Error('lost receipt');
      },
    });
    driver.setState(DshChannelState.Connected);
    const item = { type: 1, text_item: { text: 'first' } };
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      cursors.push(body.offset ?? body.get_updates_buf);
      if (cursors.length === 3) {
        stop.abort();
        throw new Error('end poll');
      }
      return Response.json(telegram ? {
        ok: true,
        result: [{ update_id: 80, message: { chat: { id: 1, type: 'private' }, from: { id: 1 }, text: 'first', message_id: 0 } }],
      } : {
        get_updates_buf: 'after-80',
        msgs: [{ message_id: 80, from_user_id: 'peer', message_type: 1, item_list: [item] }],
      });
    });
    vi.useFakeTimers();
    const running = driver.pollLoop(stop.signal);
    await vi.advanceTimersByTimeAsync(3000);
    await running;
    expect(cursors).toEqual(telegram ? [0, 0, 81] : ['', '', 'after-80']);
    expect(deliveryStates).toEqual([DshChannelState.Connected, DshChannelState.Connected]);
    expect(ids).toEqual(telegram ? ['update:80', 'update:80'] : ['80', '80']);
  },
);

test('Weixin retries a batch without merging identical alerts that lack a server message ID', async () => {
  const { WeixinChannelDriver } = await import(driverDirectory + 'weixin.mjs');
  const stop = new AbortController();
  const ids: string[] = [];
  const driver = new WeixinChannelDriver({
    config: { dmPolicy: 'open' },
    instanceId: 'retry',
    onInbound: async (event: { messageId: string }) => {
      ids.push(event.messageId);
      if (ids.length === 2) throw new Error('lost second receipt');
      if (ids.length === 6) stop.abort();
    },
  });
  const alert = { message_id: 0, from_user_id: 'peer', message_type: 1,
    item_list: [{ type: 1, text_item: { text: 'identical' } }] };
  vi.stubGlobal('fetch', async () => Response.json({ get_updates_buf: 'next', msgs: [alert, alert] }));
  vi.useFakeTimers();
  const running = driver.pollLoop(stop.signal);
  await vi.advanceTimersByTimeAsync(3000);
  await running;
  expect(ids.slice(0, 2)).toEqual(ids.slice(2, 4));
  expect(new Set(ids).size).toBe(4);
});
