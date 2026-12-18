import { createCipheriv } from 'node:crypto';

import { afterEach, expect, test, vi } from 'vitest';

const drivers = '../dsh-bundles/lobsterai-channels/plugins/drivers/';
afterEach(() => vi.unstubAllGlobals());

test.each([false, true])('Feishu keeps caption and files on a mixed post, quoted=%s', async quoted => {
  const { FeishuChannelDriver } = await import(drivers + 'feishu.mjs');
  const onInbound = vi.fn();
  const driver = new FeishuChannelDriver({ config: {}, onInbound });
  const post = { zh_cn: { content_v2: [[{ tag: 'md', text: 'caption' }, { tag: 'media', file_key: 'one' }]] },
    files: [{ file_key: 'one', file_name: 'one.pdf' }, { file_key: 'two', file_name: 'two.csv' },
      { file_key: 'directory', is_folder: true }, null, { file_key: ' ' }] };
  driver.fetchMessageById = async () => ({ msg_type: 'post', body: { content: JSON.stringify(post) } });
  const download = vi.fn(async () => ({ buffer: Buffer.from('original'), contentType: 'application/octet-stream' }));
  driver.downloadMessageResource = download;
  const id = 'om_mixed';
  await driver.handleFeishuEventPayload({ header: { event_type: 'im.message.receive_v1' }, event: {
    sender: { sender_type: 'user', sender_id: { open_id: 'user' } },
    message: { chat_type: 'p2p', chat_id: 'chat', message_id: quoted ? 'reply' : id, parent_id: quoted ? id : undefined,
      message_type: quoted ? 'text' : 'post', content: JSON.stringify(quoted ? { text: 'quote' } : post) },
  } });
  expect(download.mock.calls).toEqual([[id, 'one', 'file', undefined], [id, 'two', 'file', undefined]]);
  expect(onInbound.mock.calls[0][0]).toMatchObject({
    text: quoted ? 'quote' : 'caption', attachments: [
      { kind: 'file', name: 'one.pdf', dataBase64: Buffer.from('original').toString('base64') },
      { kind: 'file', name: 'two.csv' },
    ],
  });
});

test.each([true, false])('Weixin decrypts a document sent alongside text or inside a quote, quoted=%s', async quoted => {
  const { WeixinChannelDriver } = await import(drivers + 'weixin.mjs');
  const driver = new WeixinChannelDriver({ config: {} });
  const key = Buffer.alloc(16, 5);
  const cipher = createCipheriv('aes-128-ecb', key, null);
  const bytes = Buffer.concat([cipher.update('document'), cipher.final()]);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
  const file = { type: 4, file_item: { file_name: 'example.txt', media: {
    full_url: 'https://cdn.example.com/object', aes_key: key.toString('base64'),
  } } };
  const text = { type: 1, text_item: { text: 'caption' } };
  const items = quoted ? [{ ...text, ref_msg: { message_item: file } }] : [text, file];
  const [attachment] = await driver.extractInboundAttachments(items, { message_id: 1 });
  expect(attachment).toMatchObject({ kind: 'file', name: 'example.txt', dataBase64: Buffer.from('document').toString('base64') });
});

test('Weixin links ID-only quotes to the original file with exact, account- and peer-scoped message IDs', async () => {
  const { WeixinChannelDriver } = await import(drivers + 'weixin.mjs');
  const stop = new AbortController();
  type Inbound = { messageId: string; quotedFileKeys?: string[]; attachments?: Array<{ weixinFileKeys: string[] }> };
  const onInbound = vi.fn<(_event: Inbound) => void>(() => { if (onInbound.mock.calls.length === 3) stop.abort(); });
  const driver = new WeixinChannelDriver({ config: { accountId: 'first-account' }, onInbound });
  const fileItem = { type: 4, msg_id: 'file-item-id', file_item: {
    file_name: 'notes.txt', media: { full_url: 'https://cdn.example.com/notes' },
  } };
  const quoted = { type: 1, text_item: { text: 'open it' }, ref_msg: { message_item: { type: 0, msg_id: 'ORIGINAL_ID' } } };
  const body = JSON.stringify({ msgs: [
    { from_user_id: 'alice', message_id: 'ORIGINAL_ID', item_list: [fileItem] },
    { from_user_id: 'alice', message_id: 'REPLY_ID', item_list: [quoted] },
    { from_user_id: 'bob', message_id: 'other', item_list: [quoted] },
  ] }).replaceAll('"ORIGINAL_ID"', '9007199254740992').replaceAll('"REPLY_ID"', '9007199254740993');
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    url.endsWith('/getupdates') ? new Response(body) : new Response('original bytes')));
  await driver.pollLoop(stop.signal);
  const [upload, reply, otherPeer] = onInbound.mock.calls.map(([event]) => event);
  const keys = upload.attachments?.[0].weixinFileKeys;
  expect(upload.messageId).toBe('9007199254740992');
  expect(reply.messageId).toBe('9007199254740993');
  expect(keys).toHaveLength(2);
  expect(keys).toContain(reply.quotedFileKeys?.[0]);
  expect(keys).not.toContain(otherPeer.quotedFileKeys?.[0]);
  const second = new WeixinChannelDriver({ config: { accountId: 'second-account' } });
  const [otherBotFile] = await second.extractInboundAttachments([fileItem], {
    from_user_id: 'alice', message_id: upload.messageId,
  });
  expect(otherBotFile.weixinFileKeys).not.toContain(reply.quotedFileKeys?.[0]);
});

test.each([
  ['飞书混排核验.mp4', 'utf8'], ['résumé.pdf', 'latin1'],
] as const)('keeps the original filename from a plain CDN header for %s', async (name, encoding) => {
  const { fetchBinaryWithLimit } = await import(drivers + 'media-utils.mjs');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('data', { headers: {
    'content-disposition': 'attachment; filename="' + Buffer.from(name, encoding).toString('latin1') + '"',
  } })));
  expect((await fetchBinaryWithLimit('https://cdn.example.com/object')).name).toBe(name);
});

test('DingTalk retains a document inside quoted rich text alongside the new caption', async () => {
  const { DingTalkChannelDriver } = await import(drivers + 'dingtalk.mjs');
  const driver = new DingTalkChannelDriver({ config: {} });
  driver.downloadByCode = vi.fn(async () => ({ buffer: Buffer.from('original') }));
  const result = await driver.extractInboundPayload({ msgtype: 'text', text: {
    content: 'read the quoted report', isReplyMsg: true, repliedMsg: {
      msgType: 'richText', content: { richText: [{ text: 'first caption' }, { type: 'file', fileName: 'report.pdf', downloadCode: 'code' }] },
    },
  } });
  expect(result.text).toContain('read the quoted report');
  expect(result.attachments).toMatchObject([{ kind: 'file', name: 'report.pdf', dataBase64: Buffer.from('original').toString('base64') }]);
  expect(driver.downloadByCode).toHaveBeenCalledWith('code', undefined);
});

test('POPO returns the per-recipient message ID so the posted file can be quoted', async () => {
  const { PopoChannelDriver } = await import(drivers + 'popo.mjs');
  const driver = new PopoChannelDriver({ config: {} });
  driver.api = { uploadFile: async () => 'key', request: async () => ({ msgInfo: { recipient: 'original' } }) };
  await expect(driver.sendFile({ chatId: 'group', file: { name: 'note.txt', dataBase64: '' } })).resolves.toMatchObject({ messageId: 'original' });
});
