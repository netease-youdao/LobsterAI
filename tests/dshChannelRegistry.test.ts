import { describe, expect, test, vi } from 'vitest';

import { checkChannelsHealth } from '../src/main/libs/dsh/dshStartupChecks';

const REGISTRY_PATH = '../dsh-bundles/lobsterai-channels/plugins/channel-registry.mjs';

function makeFakeEntry(label: string) {
  return {
    driver: {
      sendMessage: vi.fn(async (msg: { chatId: string; text: string }) => ({
        sentBy: label,
        ...msg,
      })),
      markOutbound: vi.fn(),
    },
    configHash: 'hash',
    agentId: 'main',
  };
}

test('a remounted channels service restores configured instances before handling requests', async () => {
  const servicePath = '../dsh-bundles/lobsterai-channels/plugins/channels-service.mjs';
  const { apply } = await import(servicePath);
  const register = vi.fn();
  const effect = vi.fn();
  vi.stubEnv('LOBSTERAI_DSH_BRIDGE_URL', 'http://localhost');
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
    Response.json(JSON.parse(String(init.body)).type === 'channelsReady'
      ? { instances: [{ platform: 'wecom', config: { webhookUrl: 'https://test.invalid/' } }] } : {})));
  try {
    for (let mount = 0; mount < 2; mount += 1) {
      apply({ connection: { fetch: { register } }, effect });
      const route = register.mock.lastCall?.[0];
      const result = await route.fetch(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ action: 'listStatus' }) }));
      expect((await result.json()).result.statuses).toMatchObject([{ platform: 'wecom', state: 'connected' }]);
      await effect.mock.lastCall?.[0]()();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('an explicit channel sync proceeds while the mount snapshot is pending and wins over stale settings', async () => {
  const servicePath = '../dsh-bundles/lobsterai-channels/plugins/channels-service.mjs';
  const { apply } = await import(servicePath);
  const register = vi.fn();
  const effect = vi.fn();
  const snapshot = Promise.withResolvers<Response>();
  vi.stubEnv('LOBSTERAI_DSH_BRIDGE_URL', 'http://localhost');
  vi.stubGlobal('fetch', () => snapshot.promise);
  try {
    apply({ connection: { fetch: { register } }, effect });
    const route = register.mock.calls[0][0];
    const call = (action: string, payload?: unknown) => route.fetch(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ action, payload }),
    }));
    // A startup health probe only needs the route to be responsive.
    const healthy = await checkChannelsHealth({
      postAuthenticatedRoute: async (path, body) => {
        const response = await route.fetch(new Request('http://localhost' + path, { method: 'POST', body }));
        return { status: response.status, headers: {}, body: await response.text() };
      },
    });
    expect(healthy).toBe(true);
    const sync = await call('syncInstances', { instances: [] });
    expect((await sync.json()).ok).toBe(true);
    snapshot.resolve(Response.json({ instances: [{ platform: 'wecom', config: { webhookUrl: 'https://test.invalid/' } }] }));
    await new Promise<void>(resolve => setImmediate(resolve));
    const status = await call('listStatus');
    expect((await status.json()).result.statuses).toEqual([]);
  } finally {
    await effect.mock.lastCall?.[0]()();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('shutdown action disposes active drivers and suppresses late channelsReady restore', async () => {
  const servicePath = '../dsh-bundles/lobsterai-channels/plugins/channels-service.mjs';
  const { apply } = await import(servicePath);
  const register = vi.fn();
  const effect = vi.fn();
  const snapshot = Promise.withResolvers<Response>();
  vi.stubEnv('LOBSTERAI_DSH_BRIDGE_URL', 'http://localhost');
  vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (body.type === 'channelsReady') return snapshot.promise;
    return Promise.resolve(Response.json({ ok: true }));
  });
  try {
    apply({ connection: { fetch: { register } }, effect });
    const route = register.mock.calls[0][0];
    const call = (action: string, payload?: unknown) => route.fetch(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ action, payload }),
    }));
    const syncRes = await call('syncInstances', {
      instances: [{ platform: 'wecom', config: { webhookUrl: 'https://test.invalid/' } }],
    });
    expect((await syncRes.json()).result.statuses).toMatchObject([{ platform: 'wecom', state: 'connected' }]);

    const shutdownRes = await call('shutdown');
    expect(await shutdownRes.json()).toEqual({ ok: true, result: { disposed: true } });

    snapshot.resolve(Response.json({ instances: [{ platform: 'wecom', config: { webhookUrl: 'https://test.invalid/' } }] }));
    await new Promise<void>(resolve => setImmediate(resolve));

    const statusRes = await call('listStatus');
    expect((await statusRes.json()).result.statuses).toEqual([]);
  } finally {
    await effect.mock.lastCall?.[0]()();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('dispose stops all bots concurrently, joins concurrent cleanup and never restarts a disposed registry', async () => {
  const { ChannelManager } = await import(REGISTRY_PATH);
  const manager = new ChannelManager({ ctx: {} });
  const gate = Promise.withResolvers<void>();
  const stop = vi.fn(() => gate.promise);
  for (let i = 0; i < 20; i++) manager.instances.set(`popo:${i}`, { driver: { stop } });
  const first = manager.dispose();
  const second = manager.dispose();
  try {
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(20);
    expect(manager.instances.size).toBe(0);
  } finally {
    gate.resolve();
    await Promise.all([first, second]);
  }
  await expect(manager.syncInstances([{ platform: 'popo' }])).resolves.toMatchObject({
    disposed: true, statuses: [], errors: [], started: [],
  });
  expect(manager.instances.size).toBe(0);
});

test('shutdown lets accepted sends finish once, bounds stalled sends and stops idle bots immediately', async () => {
  const { ChannelManager } = await import(REGISTRY_PATH);
  const manager = new ChannelManager({ ctx: {} });
  const sent = Promise.withResolvers<string>();
  const stalled = Promise.withResolvers<string>();
  const active = { stop: vi.fn(), markOutbound: vi.fn(), sendMessage: vi.fn(() => sent.promise) };
  const slow = { stop: vi.fn(), markOutbound: vi.fn(), sendMessage: vi.fn(() => stalled.promise) };
  const idle = { stop: vi.fn() };
  manager.instances.set('popo:active', { driver: active });
  manager.instances.set('popo:slow', { driver: slow });
  manager.instances.set('popo:idle', { driver: idle });
  const send = (instanceId: string) => manager.send({ platform: 'popo', instanceId, chatId: 'chat', text: 'hi' });
  vi.useFakeTimers();
  try {
    const reply = send('active');
    const blocked = send('slow');
    const cleanup = manager.dispose();
    await expect(send('active')).rejects.toThrow();
    expect(idle.stop).toHaveBeenCalledOnce();
    expect(active.stop).not.toHaveBeenCalled();
    sent.resolve('receipt');
    await expect(reply).resolves.toBe('receipt');
    await vi.advanceTimersByTimeAsync(0);
    expect(active.stop).toHaveBeenCalledOnce();
    expect(active.sendMessage).toHaveBeenCalledOnce();
    expect(active.markOutbound).toHaveBeenCalledOnce();
    expect(slow.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(slow.stop).toHaveBeenCalledOnce();
    await cleanup;
    stalled.resolve('late');
    await blocked;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('disposal joins an in-flight replacement and suppresses its new driver', async () => {
  const { ChannelManager } = await import(REGISTRY_PATH);
  const manager = new ChannelManager({ ctx: {} });
  const replacement = Promise.withResolvers<void>();
  const stop = vi.fn(() => replacement.promise);
  manager.instances.set('wecom:bot', { driver: { stop }, configHash: 'old' });
  const sync = manager.syncInstances([{ platform: 'wecom', instanceId: 'bot', config: {} }]);
  const finished = vi.fn();
  const cleanup = manager.dispose().then(finished);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(finished).not.toHaveBeenCalled();
  replacement.resolve();
  await cleanup;
  await expect(sync).resolves.toMatchObject({ disposed: true, statuses: [], started: [] });
  expect(stop).toHaveBeenCalledTimes(1);
  expect(manager.instances.size).toBe(0);
});

test('shutdown interrupts a pending handshake and does not block a connected bot on the same mount', async () => {
  const servicePath = '../dsh-bundles/lobsterai-channels/plugins/channels-service.mjs';
  const driverPath = '../dsh-bundles/lobsterai-channels/plugins/drivers/popo.mjs';
  const { apply } = await import(servicePath);
  const { PopoChannelDriver } = await import(driverPath);
  const register = vi.fn();
  const effect = vi.fn();
  const pending = Promise.withResolvers<void>();
  const starting = Promise.withResolvers<AbortSignal>();
  const states: string[] = [];
  const connect = vi.spyOn(PopoChannelDriver.prototype, 'connect').mockImplementation(async signal => {
    const attempt = signal as AbortSignal;
    starting.resolve(attempt);
    attempt.addEventListener('abort', () => pending.reject(attempt.reason), { once: true });
    await pending.promise;
  });
  const instances = [
    { platform: 'wecom', instanceId: 'online', config: { webhookUrl: 'https://test.invalid/' } },
    { platform: 'popo', instanceId: 'slow', config: {} },
  ];
  vi.stubEnv('LOBSTERAI_DSH_BRIDGE_URL', 'http://localhost');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://test.invalid/') return Response.json({ errcode: 0 });
    const event = JSON.parse(String(init.body));
    if (event.type === 'status' && event.instanceId === 'slow') states.push(event.status.state);
    return Response.json(event.type === 'channelsReady' ? { instances } : {});
  });
  try {
    apply({ connection: { fetch: { register } }, effect });
    const call = (action: string, payload?: unknown) => register.mock.calls[0][0].fetch(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ action, payload }),
    }));
    const signal = await starting.promise;
    const send = call('send', { platform: 'wecom', instanceId: 'online', chatId: 'test', text: 'hello' });
    await new Promise<void>(resolve => setImmediate(resolve));
    const result = await Promise.race([send, Promise.resolve(null)]);
    expect.soft(result?.status).toBe(200);
    const queued = call('syncInstances', { instances });
    const shutdown = call('shutdown');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(signal.aborted).toBe(true);
    expect((await shutdown).status).toBe(200);
    expect((await (await queued).json()).result).toMatchObject({ disposed: true, started: [], errors: [] });
    expect((await (await call('listStatus')).json()).result.statuses).toEqual([]);
    expect(states).toEqual(['connecting', 'stopped']);
    expect(connect).toHaveBeenCalledTimes(1);
  } finally {
    pending.resolve();
    await effect.mock.lastCall?.[0]()();
    connect.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('logs one first-connect timeline per driver without account details', async () => {
  const { ChannelManager } = await import(REGISTRY_PATH);
  const info = vi.fn<(line: string) => void>();
  const manager = new ChannelManager({ ctx: { logger: { info } } });
  const desired = [
    { platform: 'wecom', instanceId: 'private-account', config: { webhookUrl: 'https://private.invalid/secret' } },
    { platform: 'weixin', instanceId: 'private-login', config: {} },
  ];
  const result = await manager.syncInstances(desired);
  expect(result.errors).toHaveLength(1);
  const driver = manager.instances.get('wecom:private-account').driver;
  driver.markInbound();
  driver.setState('reconnecting');
  driver.setState('connected');
  await manager.syncInstances(desired);
  const retry = manager.instances.get('weixin:private-login').driver;
  retry.setState('error', 'private error details');
  retry.setState('connected');
  await manager.syncInstances([]);

  const lines = info.mock.calls.map(([line]) => line);
  for (const line of lines) {
    expect(line).toMatch(/^\[DshStartup\] pid=\d+ platform=(wecom|weixin) attempt=\d+ stage=(connecting|connected|error) elapsedMs=\d+$/);
  }
  const stages = (platform: string) => lines.filter(line => line.includes(`platform=${platform} `))
    .map(line => line.match(/stage=(\w+)/)?.[1]);
  expect(stages('wecom')).toEqual(['connecting', 'connected']);
  expect(stages('weixin')).toEqual(['connecting', 'error', 'connected']);
  expect(new Set(lines.map(line => line.match(/attempt=(\d+)/)?.[1])).size).toBe(2);
});

describe('DSH ChannelManager multi-instance prefix resolution', () => {
  test('matches exact key, unique 8-char UUID prefix, and sole running instance fallback', async () => {
    const { ChannelManager, resolveChannelInstanceEntry } = await import(REGISTRY_PATH);
    const manager = new ChannelManager({ ctx: {} });

    const feishuAlpha = makeFakeEntry('feishu-alpha');
    const feishuBeta = makeFakeEntry('feishu-beta');
    const weixinSolo = makeFakeEntry('weixin-solo');

    manager.instances.set('feishu:a1b2c3d4-1111-4222-8333-444455556666', feishuAlpha);
    manager.instances.set('feishu:deadbeef-9999-4888-8777-666655554444', feishuBeta);
    manager.instances.set('weixin:wx-account-999', weixinSolo);

    // 1. Exact full UUID match
    const exactRes = await manager.send({
      platform: 'feishu',
      instanceId: 'a1b2c3d4-1111-4222-8333-444455556666',
      chatId: 'oc_1',
      text: 'exact',
    });
    expect(exactRes).toEqual({ sentBy: 'feishu-alpha', chatId: 'oc_1', text: 'exact' });

    // 2. 8-char UUID prefix stored in scheduled task delivery.accountId
    const prefixRes = await manager.send({
      platform: 'feishu',
      instanceId: 'deadbeef',
      chatId: 'oc_2',
      text: 'prefix',
    });
    expect(prefixRes).toEqual({ sentBy: 'feishu-beta', chatId: 'oc_2', text: 'prefix' });
    expect(feishuBeta.driver.markOutbound).toHaveBeenCalledTimes(1);

    // 3. Case-insensitive prefix fallback
    expect(resolveChannelInstanceEntry(manager.instances, 'FEISHU', 'A1B2C3D4')).toBe(feishuAlpha);

    // 4. Omitted / legacy default instanceId resolves sole running instance of platform
    const soloRes = await manager.send({
      platform: 'weixin',
      chatId: 'wxid_1',
      text: 'solo',
    });
    expect(soloRes).toEqual({ sentBy: 'weixin-solo', chatId: 'wxid_1', text: 'solo' });

    // 5. Explicit non-matching prefix must fail rather than routing to wrong bot
    await expect(
      manager.send({
        platform: 'feishu',
        instanceId: 'ffffffff',
        chatId: 'oc_3',
        text: 'nope',
      }),
    ).rejects.toThrow(/is not running/);

    // 6. Omitted instanceId with multiple running instances must fail clearly
    await expect(
      manager.send({
        platform: 'feishu',
        chatId: 'oc_4',
        text: 'ambiguous default',
      }),
    ).rejects.toThrow(/2 instances exist/);

    // 7. Ambiguous prefix shared by two running instances must fail clearly
    const feishuAlphaClone = makeFakeEntry('feishu-alpha-2');
    manager.instances.set('feishu:a1b2c3d4-2222-4222-8333-444455556666', feishuAlphaClone);
    await expect(
      manager.send({
        platform: 'feishu',
        instanceId: 'a1b2c3d4',
        chatId: 'oc_5',
        text: 'ambiguous prefix',
      }),
    ).rejects.toThrow(/ambiguous/);
  });
});

test.each([null, { ok: false, handled: false }, { ok: false, blocked: true }])(
  'never submits directly when the Electron receipt is missing or rejected (%j)', async result => {
    const { ChannelManager } = await import(REGISTRY_PATH);
    const prompt = vi.fn();
    const manager = new ChannelManager({ ctx: { get: () => ({ prompt }) },
      requireBridge: true, bridgeNotify: async () => result });
    await expect(manager.handleInbound({ platform: 'popo', chatId: 'group', text: 'alert' }, 'main'))
      .rejects.toThrow('IM receipt unavailable');
    expect(prompt).not.toHaveBeenCalled();
  },
);

test('an oversized attachment batch goes to the desktop as one rejection, without a partial prompt', async () => {
  const { ChannelManager } = await import(REGISTRY_PATH);
  const bridgeNotify = vi.fn(async (_payload: Record<string, unknown>) => ({ handled: true }));
  const manager = new ChannelManager({ ctx: {}, requireBridge: true, bridgeNotify });
  const attachment = { name: 'photo', dataBase64: 'a'.repeat(16 * 1024 * 1024) };
  await manager.handleInbound({ platform: 'popo', chatId: 'group', messageId: 'one', text: 'alert',
    attachments: [attachment, attachment] }, 'main');
  expect(bridgeNotify).toHaveBeenCalledTimes(1);
  expect(bridgeNotify.mock.calls[0][0]).toMatchObject({ attachmentLimitExceeded: true, messageId: 'one' });
  expect(bridgeNotify.mock.calls[0][0]).not.toHaveProperty('attachments');
});
