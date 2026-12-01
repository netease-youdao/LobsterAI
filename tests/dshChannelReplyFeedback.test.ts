import { afterEach, expect, test, vi } from 'vitest';

import { ImReplyFeedbackPhase as Phase } from '../src/shared/im/replyFeedback';

const drivers = '../dsh-bundles/lobsterai-channels/plugins/drivers/';
const source = { instanceId: 'bot', chatId: 'chat', replyContext: { replyToMessageId: 'source', isGroup: false } };

afterEach(() => vi.unstubAllGlobals());

test.each([true, false])('Feishu updates one reply with CardKit permission %s', async (allowed) => {
  const { FeishuChannelDriver } = await import(drivers + 'feishu.mjs');
  const driver = new FeishuChannelDriver({ config: { streaming: true } });
  driver.getTenantAccessToken = async () => 'token';
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/cards')) return Response.json(allowed ? { code: 0, data: { card_id: 'card' } } : { code: 99991672 });
    if (url.endsWith('/reply')) return Response.json({ code: 0, data: { message_id: 'reply' } });
    if (url.endsWith('/reactions') && init.method === 'POST') return Response.json({ code: 0, data: { reaction_id: 'typing' } });
    return Response.json({ code: 0, data: {} });
  });
  vi.stubGlobal('fetch', fetch);
  const state = await driver.replyFeedback({ ...source, phase: Phase.Start, text: 'Thinking' });
  for (const [i, phase] of [Phase.Update, Phase.Finish].entries()) {
    await driver.replyFeedback({ ...source, ...state, phase, sequence: i + 1, text: i ? 'hello world' : 'hello' });
  }
  const requests = fetch.mock.calls.map(([url, init]) => ({ path: new URL(url).pathname, method: init.method,
    body: init.body ? JSON.parse(String(init.body)) : {} }));
  expect(requests.filter(r => r.path.endsWith('/reply') && r.method === 'POST')).toHaveLength(1);
  expect(requests).toContainEqual(expect.objectContaining({ path: '/open-apis/im/v1/messages/source/reactions/typing', method: 'DELETE' }));
  if (allowed) {
    const card = JSON.parse(requests.find(r => r.path.endsWith('/cards'))!.body.data);
    expect(card.config.streaming_mode).toBe(true);
    const element = card.body.elements[0].element_id;
    expect(requests.filter(r => r.path.endsWith('/elements/' + element + '/content')).map(r => r.body)).toEqual([
      { content: 'hello', sequence: 2 }, { content: 'hello world', sequence: 4 },
    ]);
    const settings = requests.find(r => r.path.endsWith('/settings'))!.body;
    expect(settings.sequence).toBe(5);
    expect(JSON.parse(settings.settings).config.streaming_mode).toBe(false);
  } else {
    expect(requests.filter(r => r.path.endsWith('/messages/reply') && r.method === 'PATCH')).toHaveLength(2);
  }
});

test('POPO appends only the new suffix and replaces rewritten text on the original card', async () => {
  const { PopoChannelDriver } = await import(drivers + 'popo.mjs');
  const driver = new PopoChannelDriver({ config: {} });
  const request = vi.fn().mockResolvedValue({});
  driver.api = { request };
  const state = await driver.replyFeedback({ ...source, phase: Phase.Start, text: 'thinking' });
  const route = { ...source, ...state };
  await driver.replyFeedback({ ...route, phase: Phase.Update, sequence: 1, previousText: '', text: 'a' });
  await driver.replyFeedback({ ...route, phase: Phase.Update, sequence: 2, previousText: 'a', text: 'abc' });
  await driver.replyFeedback({ ...route, phase: Phase.Finish, sequence: 3, previousText: 'abc', text: 'corrected' });
  const frames = request.mock.calls.slice(1).map(([, body]) => body);
  expect(frames.map(f => [f.instanceUuid, f.content, f.isFinalize])).toEqual([
    [state.messageId, 'a', false], [state.messageId, 'bc', false], [state.messageId, 'corrected', true],
  ]);
  expect(frames[2].isFull).toBe(true);
});

test('DingTalk updates the delivered AI card and respects text-only groups', async () => {
  const { DingTalkChannelDriver } = await import(drivers + 'dingtalk.mjs');
  const driver = new DingTalkChannelDriver({ config: { clientId: 'bot', clientSecret: 'secret', groupReplyMode: 'text' } });
  driver.getAppAccessToken = async () => 'token';
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ success: true, result: [{ success: true }] }));
  vi.stubGlobal('fetch', fetch);
  await expect(driver.replyFeedback({ ...source, replyContext: { conversationType: '2' }, phase: Phase.Start })).resolves.toEqual({});
  expect(fetch).not.toHaveBeenCalled();
  const state = await driver.replyFeedback({ ...source, phase: Phase.Start, text: 'Thinking' });
  for (const phase of [Phase.Update, Phase.Finish]) await driver.replyFeedback({ ...source, ...state, phase, text: phase });
  const frames = fetch.mock.calls.filter(([url]) => url.endsWith('/streaming')).map(([, init]) => JSON.parse(String(init.body)));
  expect(frames.map(f => [f.outTrackId, f.isFinalize])).toEqual([[state.messageId, false], [state.messageId, true]]);
});

test('QQ defaults to normal replies and uses a stable stream and msg_seq only in opted-in DMs', async () => {
  const { QQChannelDriver } = await import(drivers + 'qq.mjs');
  const driver = new QQChannelDriver({ config: {} });
  driver.getAccessToken = async () => 'token';
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: 'qq-stream' }));
  vi.stubGlobal('fetch', fetch);
  const dm = { ...source, replyContext: { isGroup: false, msgId: 'in' }, phase: Phase.Start, text: 'Thinking' };
  expect(await driver.replyFeedback(dm)).toEqual({});
  driver.config.streaming = { mode: 'partial' };
  expect(await driver.replyFeedback({ ...dm, replyContext: { ...dm.replyContext, isGroup: true } })).toEqual({});
  const state = await driver.replyFeedback(dm);
  await driver.replyFeedback({ ...dm, ...state, phase: Phase.Finish, sequence: 1, text: 'done' });
  const frames = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
  expect(frames.map(f => [f.index, f.input_state, f.msg_seq])).toEqual([[0, 1, state.msgSeq], [1, 10, state.msgSeq]]);
  expect(frames[1].stream_msg_id).toBe('qq-stream');
});


test('QQ closes with acknowledged content when the final text needs a corrected prefix', async () => {
  const { QQChannelDriver } = await import(drivers + 'qq.mjs');
  const driver = new QQChannelDriver({ config: { streaming: true } });
  driver.getAccessToken = async () => 'token';
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: 'stream' }));
  vi.stubGlobal('fetch', fetch);
  const route = { ...source, replyContext: { isGroup: false, msgId: 'in' }, messageId: 'stream', msgSeq: 1, previousText: 'accepted' };
  await expect(driver.replyFeedback({ ...route, phase: Phase.Update, text: 'revised' })).resolves.toMatchObject({ acceptedText: 'accepted' });
  expect(fetch).not.toHaveBeenCalled();
  await expect(driver.replyFeedback({ ...route, phase: Phase.Finish, text: 'revised' })).resolves.toEqual({});
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({ input_state: 10, content_raw: 'accepted', stream_msg_id: 'stream' });
});
