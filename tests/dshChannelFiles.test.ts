import { createCipheriv } from 'node:crypto';

import { afterEach, expect, test, vi } from 'vitest';

const driverDirectory = '../dsh-bundles/lobsterai-channels/plugins/drivers/';
const bytes = Buffer.from([0, 13, 38, 92, 124, 252]);
const name = '月报 (1).docx';
const file = { name, dataBase64: bytes.toString('base64') };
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
test('WeCom sends all acknowledged chunks in order before sending a native file', async () => {
  const { WeComChannelDriver } = await import(driverDirectory + 'wecom.mjs');
  const bot = new WeComChannelDriver({ config: { botId: 'bot', secret: 'secret' } });
  const content = Buffer.alloc(512 * 1024 + 3, 64);
  const chunks: Buffer[] = [];
  const commands: string[] = [];
  bot.sendWsFrameWithAck = async (cmd: string, _id: string, body: Record<string, unknown>) => {
    commands.push(cmd);
    if (cmd.endsWith('_init')) {
      expect(body.total_chunks).toBe(2);
      return { body: { upload_id: 'upload' } };
    }
    if (cmd.endsWith('_chunk')) {
      expect(body.chunk_index).toBe(chunks.length);
      chunks.push(Buffer.from(String(body.base64_data), 'base64'));
    }
    if (cmd.endsWith('_finish')) return { body: { media_id: 'media' } };
    if (cmd === 'aibot_send_msg') expect(body).toEqual({ chatid: 'room', msgtype: 'file', file: { media_id: 'media' } });
    return { body: {} };
  };
  await bot.sendFile({ chatId: 'room', file: { name, dataBase64: content.toString('base64') } });
  expect(Buffer.concat(chunks)).toEqual(content);
  expect(commands).toEqual(['aibot_upload_media_init', 'aibot_upload_media_chunk', 'aibot_upload_media_chunk', 'aibot_upload_media_finish', 'aibot_send_msg']);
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
