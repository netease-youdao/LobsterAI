import { createCipheriv } from 'node:crypto';

import { afterEach, expect, test, vi } from 'vitest';

const driverDirectory = '../dsh-bundles/lobsterai-channels/plugins/drivers/';
const bytes = Buffer.from([0, 13, 38, 92, 124, 252]);
const name = '月报 (1).docx';
const file = { name, dataBase64: bytes.toString('base64') };
const pixel = {
  name: '桌面截图.png',
  dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQXGMEAAHZAPjhdm7IAAAAAElFTkSuQmCC',
};

const signal = new AbortController().signal;
const url = 'https://cdn.example.org/original';
const expected = expect.objectContaining({ ...file, kind: 'file' });

afterEach(() => vi.unstubAllGlobals());

test('three document drivers retain names and bytes from native or quoted attachments', async () => {
  const { QQChannelDriver } = await import(driverDirectory + 'qq.mjs');
  const { TelegramChannelDriver } = await import(driverDirectory + 'telegram.mjs');
  const { DiscordChannelDriver } = await import(driverDirectory + 'discord.mjs');
  vi.stubGlobal('fetch', vi.fn(async (address: string) => address.endsWith('/getFile')
    ? Response.json({ ok: true, result: { file_path: 'documents/original' } })
    : new Response(bytes)));
  const attachment = { url, filename: name, content_type: 'application/octet-stream' };
  const qq = new QQChannelDriver({ config: {} });
  expect((await qq.extractInboundPayload({ attachments: [attachment] }, signal)).attachments).toEqual([expected]);
  const tg = new TelegramChannelDriver({ config: { botToken: 'qa' } });
  const document = { file_id: '001', file_name: name };
  expect((await tg.extractInboundPayload({ document, reply_to_message: { document } }, signal)).attachments).toEqual([expected]);
  const dc = new DiscordChannelDriver({ config: {} });
  expect((await dc.extractInboundPayload({ referenced_message: { attachments: [attachment] } }, signal)).attachments).toEqual([expected]);
});

test.each(['filename*', 'filename'])('WeCom decrypts a quoted file and decodes the CDN %s', async (parameter) => {
  const { WeComChannelDriver } = await import(driverDirectory + 'wecom.mjs');
  const key = Buffer.alloc(32, 77);
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  vi.stubGlobal('fetch', async () => new Response(encrypted, { headers: {
    'content-disposition': parameter === 'filename*' ? "attachment; filename*=UTF-8''" + encodeURIComponent(name)
      : 'attachment; filename="' + encodeURIComponent(name) + '"',
  } }));
  const driver = new WeComChannelDriver({ config: {} });
  const res = await driver.extractWsInbound({ body: { text: { content: 'read it' },
    quote: { msgtype: 'file', file: { url, aeskey: key.toString('base64') } },
  } }, signal);
  expect(res.attachments).toEqual([expected]);
  expect(res.text).toContain(name);
});

test('POPO resolves file events without notify and quoted file IDs only after access policy', async () => {
  const { PopoChannelDriver } = await import(driverDirectory + 'popo.mjs');
  const onInbound = vi.fn();
  const config = { dmPolicy: 'allowlist', allowFrom: ['me'] };
  const bot = new PopoChannelDriver({ config, instanceId: 'account', onInbound });
  bot.abortController = new AbortController();
  bot.api = { downloadFile: vi.fn(async () => ({ buffer: bytes })) };
  const fileInfo = { name, fileId: 'native-id' };
  for (const from of ['blocked', 'me']) {
    await bot.handleEvent({ eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { from, msgType: 171, fileInfo } });
  }
  await bot.handleEvent({ eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: {
    from: 'me', msgType: 211, notify: 'read it', externParam: JSON.stringify({ uuid: 'q', fileInfo }),
  } });
  expect(bot.api.downloadFile.mock.calls).toEqual([['native-id'], ['native-id']]);
  for (const [event] of onInbound.mock.calls) expect(event.attachments).toEqual([expected]);
});

test('QQ scopes the uploaded file handle to the group and keeps reply sequence monotonic', async () => {
  const { QQChannelDriver } = await import(driverDirectory + 'qq.mjs');
  const driver = new QQChannelDriver({ config: {} });
  driver.getAccessToken = async () => 'test';
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json(url.endsWith('/files') ? { file_info: 'handle' } : { id: 'sent' });
  });
  const target = { chatId: 'room', replyContext: { isGroup: true, msgId: 'in' } };
  await driver.sendFile({ ...target, file });
  await driver.sendMessage({ ...target, text: 'done' });
  expect(calls.map(c => new URL(c.url).pathname)).toEqual(['/v2/groups/room/files', '/v2/groups/room/messages', '/v2/groups/room/messages']);
  expect(calls[0].body).toMatchObject({ file_type: 4, file_data: file.dataBase64, file_name: name });
  expect(calls[1].body).toMatchObject({ msg_type: 7, media: { file_info: 'handle' }, msg_id: 'in', msg_seq: 1 });
  expect(calls[2].body.msg_seq).toBe(2);
});

test('Telegram topics and Discord threads receive multipart documents with exact bytes', async () => {
  const { TelegramChannelDriver } = await import(driverDirectory + 'telegram.mjs');
  const { DiscordChannelDriver } = await import(driverDirectory + 'discord.mjs');
  const uploaded: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const form = init.body as FormData;
    const telegram = url.endsWith('/sendDocument');
    const entry = form.get(telegram ? 'document' : 'files[0]') as File;
    expect(entry.name).toBe(name);
    expect(Buffer.from(await entry.arrayBuffer())).toEqual(bytes);
    if (telegram) expect(form.get('message_thread_id')).toBe('7');
    else expect(JSON.parse(String(form.get('payload_json'))).attachments[0].filename).toBe(name);
    uploaded.push(new URL(url).pathname);
    return Response.json(telegram ? { ok: true, result: { message_id: 1 } } : { id: '2' });
  });
  await new TelegramChannelDriver({ config: { botToken: 'qa' } }).sendFile({ chatId: '-123:topic:7', file });
  await new DiscordChannelDriver({ config: { token: 'qa' } }).sendFile({ chatId: 'thread', file });
  expect(uploaded).toEqual(['/botqa/sendDocument', '/api/v10/channels/thread/messages']);
});
test.each(['file', 'image'])('WeCom sends all acknowledged chunks in order before sending a native %s', async kind => {
  const { WeComChannelDriver } = await import(driverDirectory + 'wecom.mjs');
  const bot = new WeComChannelDriver({ config: { botId: 'bot', secret: 'secret' } });
  const content = Buffer.alloc(512 * 1024 + 3, 64);
  if (kind === 'image') Buffer.from(pixel.dataBase64, 'base64').copy(content);
  const chunks: Buffer[] = [];
  const commands: string[] = [];
  bot.sendWsFrameWithAck = async (cmd: string, _id: string, body: Record<string, unknown>) => {
    commands.push(cmd);
    if (cmd.endsWith('_init')) {
      expect(body.type).toBe(kind);
      expect(body.total_chunks).toBe(2);
      return { body: { upload_id: 'upload' } };
    }
    if (cmd.endsWith('_chunk')) {
      expect(body.chunk_index).toBe(chunks.length);
      chunks.push(Buffer.from(String(body.base64_data), 'base64'));
    }
    if (cmd.endsWith('_finish')) return { body: { media_id: 'media' } };
    if (cmd === 'aibot_send_msg') expect(body).toEqual({ chatid: 'room', msgtype: kind, [kind]: { media_id: 'media' } });
    return { body: {} };
  };
  await bot.sendFile({ chatId: 'room', file: { name: kind === 'image' ? 'screen.png' : name, dataBase64: content.toString('base64') } });
  expect(Buffer.concat(chunks)).toEqual(content);
  expect(commands).toEqual(['aibot_upload_media_init', 'aibot_upload_media_chunk', 'aibot_upload_media_chunk', 'aibot_upload_media_finish', 'aibot_send_msg']);
});

test('WeCom webhook sends the original image inline and rejects a failed receipt', async () => {
  const { WeComChannelDriver } = await import(driverDirectory + 'wecom.mjs');
  const driver = new WeComChannelDriver({ config: { webhookUrl: 'https://example.test/webhook' } });
  const params = { chatId: 'room', file: pixel };
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    expect(payload.msgtype).toBe('image');
    expect(payload.image.base64).toBe(pixel.dataBase64);
    expect(payload.image.md5).toMatch(/^[a-f0-9]{32}$/);
    return Response.json({ errcode: 0 });
  });
  vi.stubGlobal('fetch', fetchMock);
  await expect(driver.sendFile(params)).resolves.toEqual({ delivered: true });
  fetchMock.mockResolvedValueOnce(Response.json({ errcode: 400, errmsg: 'upload rejected' }));
  await expect(driver.sendFile(params)).rejects.toThrow('upload rejected');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('downloads stop at the byte limit even without a declared Content-Length', async () => {
  const { fetchBinaryWithLimit } = await import(driverDirectory + 'media-utils.mjs');
  const canceled = vi.fn();
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(8)); },
    cancel: canceled,
  })));
  await expect(fetchBinaryWithLimit(url, { maxBytes: 10 })).rejects.toThrow('exceeds limit');
  expect(canceled).toHaveBeenCalledOnce();
});


test('Feishu uploads the original bytes then replies to the topic with its image key', async () => {
  const { FeishuChannelDriver } = await import(driverDirectory + 'feishu.mjs');
  const driver = new FeishuChannelDriver({ config: {} });
  driver.getTenantAccessToken = async () => 'token';
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(new URL(url).pathname);
    if (init.body instanceof FormData) {
      expect(new Headers(init.headers).has('content-type')).toBe(false);
      expect(init.body.get('image_type')).toBe('message');
      const blob = init.body.get('image') as File;
      expect(blob.type).toBe('image/png');
      expect(Buffer.from(await blob.arrayBuffer()).toString('base64')).toBe(pixel.dataBase64);
      return Response.json({ code: 0, data: { image_key: 'img_uploaded' } });
    }
    expect(JSON.parse(String(init.body))).toEqual({ msg_type: 'image', content: '{"image_key":"img_uploaded"}', reply_in_thread: true });
    return Response.json({ code: 0, data: { message_id: 'sent' } });
  });
  await expect(driver.sendFile({ chatId: 'room', file: pixel, replyContext: { replyToMessageId: 'original', replyInThread: true } }))
    .resolves.toMatchObject({ messageId: 'sent' });
  expect(requests).toEqual(['/open-apis/im/v1/images', '/open-apis/im/v1/messages/original/reply']);
});

test.each([false, true])('DingTalk delivers an image with an unsupported preview format as a native attachment (group=%s)', async group => {
  const { DingTalkChannelDriver } = await import(driverDirectory + 'dingtalk.mjs');
  const driver = new DingTalkChannelDriver({ config: { clientId: 'robot', clientSecret: 'secret' } });
  driver.getAppAccessToken = async () => 'robot-token';
  const original = { name: '原图.svg', dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64') };
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.pathname === '/gettoken') return Response.json({ errcode: 0, access_token: 'upload-token' });
    if (url.pathname === '/media/upload') {
      expect(url.searchParams.get('access_token')).toBe('upload-token');
      expect(url.searchParams.get('type')).toBe('file');
      const item = (init.body as FormData).get('media') as File;
      expect(item.name).toBe(original.name);
      expect(Buffer.from(await item.arrayBuffer()).toString('base64')).toBe(original.dataBase64);
      return Response.json({ errcode: 0, media_id: '@uploaded' });
    }
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ msgKey: 'sampleFile', ...(group ? { openConversationId: 'cidRoom' } : { userIds: ['Staff'] }) });
    expect(JSON.parse(body.msgParam)).toEqual({ mediaId: '@uploaded', fileName: original.name, fileType: 'svg' });
    return Response.json({ processQueryKey: 'sent' });
  });
  await expect(driver.sendFile({ chatId: 'cidRoom', replyContext: { conversationType: group ? '2' : '1', senderStaffId: 'Staff' }, file: original }))
    .resolves.toMatchObject({ messageId: 'sent' });
  expect(requests).toEqual(['/gettoken', '/media/upload', group ? '/v1.0/robot/groupMessages/send' : '/v1.0/robot/oToMessages/batchSend']);
});

test('WeCom uploads a screenshot with image type and sends the acknowledged image ID', async () => {
  const { WeComChannelDriver } = await import(driverDirectory + 'wecom.mjs');
  const bot = new WeComChannelDriver({ config: { botId: 'bot', secret: 'secret' } });
  bot.sendWsFrameWithAck = vi.fn(async (cmd: string, _id: string, body: Record<string, unknown>) => {
    if (cmd.endsWith('_init')) {
      expect(body.type).toBe('image');
      return { body: { upload_id: 'upload' } };
    }
    if (cmd.endsWith('_chunk')) expect(body.base64_data).toBe(pixel.dataBase64);
    if (cmd.endsWith('_finish')) return { body: { media_id: 'uploaded' } };
    if (cmd === 'aibot_send_msg') expect(body).toEqual({ chatid: 'room', msgtype: 'image', image: { media_id: 'uploaded' } });
    return { body: {} };
  });
  await bot.sendFile({ chatId: 'room', file: pixel });
  expect(bot.sendWsFrameWithAck).toHaveBeenCalledTimes(4);
});

test.each(['image', 'file'])('Feishu uploads exact bytes and replies with the native %s key in the original thread', async kind => {
  const { FeishuChannelDriver } = await import(driverDirectory + 'feishu.mjs');
  const driver = new FeishuChannelDriver({ config: {} });
  driver.getTenantAccessToken = async () => 'tenant';
  const attachment = kind === 'image' ? pixel : file;
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/' + kind + 's')) {
      const form = init.body as FormData;
      const blob = form.get(kind) as File;
      expect(blob.name).toBe(attachment.name);
      expect(Buffer.from(await blob.arrayBuffer()).toString('base64')).toBe(attachment.dataBase64);
      expect(form.get(kind + '_type')).toBe(kind === 'image' ? 'message' : 'stream');
      return Response.json({ code: 0, data: { [kind + '_key']: 'uploaded' } });
    }
    expect(url).toMatch(/\/messages\/original\/reply$/);
    expect(JSON.parse(String(init.body))).toEqual({ reply_in_thread: true, msg_type: kind,
      content: JSON.stringify({ [kind + '_key']: 'uploaded' }) });
    return Response.json({ code: 0, data: { message_id: 'sent' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  const params = { chatId: 'room', replyContext: { replyToMessageId: 'original', replyInThread: true }, file: attachment };
  expect(await driver.sendFile(params)).toEqual({ messageId: 'sent' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  fetchMock.mockClear().mockResolvedValueOnce(Response.json({ code: 1, msg: 'permission denied' }));
  await expect(driver.sendFile(params)).rejects.toThrow('permission denied');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each([true, false])('DingTalk uploads once and sends a native message to the correct group=%s', async isGroup => {
  const { DingTalkChannelDriver } = await import(driverDirectory + 'dingtalk.mjs');
  const driver = new DingTalkChannelDriver({ config: { clientId: 'bot', clientSecret: 'secret' } });
  driver.getAppAccessToken = async () => 'access';
  const attachment = isGroup ? file : pixel;
  const fetchMock = vi.fn(async (address: URL | string, init?: RequestInit) => {
    const url = new URL(address);
    if (url.pathname === '/gettoken') return Response.json({ errcode: 0, access_token: 'upload' });
    if (url.pathname === '/media/upload') {
      expect(url.searchParams.get('type')).toBe(isGroup ? 'file' : 'image');
      const blob = (init?.body as FormData).get('media') as File;
      expect(blob.name).toBe(attachment.name);
      expect(Buffer.from(await blob.arrayBuffer()).toString('base64')).toBe(attachment.dataBase64);
      return Response.json({ errcode: 0, media_id: '@uploaded' });
    }
    expect(url.pathname).toBe(isGroup ? '/v1.0/robot/groupMessages/send' : '/v1.0/robot/oToMessages/batchSend');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject(isGroup ? { openConversationId: 'cid-room', msgKey: 'sampleFile' }
      : { userIds: ['staff'], msgKey: 'sampleImageMsg' });
    expect(JSON.parse(body.msgParam)).toEqual(isGroup ? { mediaId: '@uploaded', fileName: name, fileType: 'docx' }
      : { photoURL: '@uploaded' });
    return Response.json({ processQueryKey: 'sent' });
  });
  vi.stubGlobal('fetch', fetchMock);
  await driver.sendFile({ chatId: 'cid-room', replyContext: { conversationType: isGroup ? '2' : '1', senderStaffId: 'staff' },
    file: attachment });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
