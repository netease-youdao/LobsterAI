import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const driverPath = '../dsh-bundles/lobsterai-channels/plugins/drivers/feishu.mjs';
const fileContent = { file_key: 'resource', file_name: 'notes.txt' };
const bytes = Buffer.from('contents of the uploaded file');

async function setup() {
  const { FeishuChannelDriver } = await import(driverPath);
  const onInbound = vi.fn();
  const driver = new FeishuChannelDriver({ instanceId: 'bot', config: {}, onInbound });
  const download = vi.fn().mockResolvedValue({ buffer: bytes, contentType: 'text/plain' });
  const lookup = vi.fn().mockResolvedValue({ msg_type: 'file', body: { content: JSON.stringify(fileContent) } });
  driver.downloadMessageResource = download;
  driver.fetchMessageById = lookup;

  function receive(message: Record<string, string>, chatId: string, sender: string) {
    return driver.handleFeishuEventPayload({ header: { event_type: 'im.message.receive_v1' }, event: {
      sender: { sender_type: 'user', sender_id: { open_id: sender } },
      message: { chat_type: 'p2p', chat_id: chatId, ...message },
    } });
  }
  const file = () => receive({
    message_id: 'upload', message_type: 'file', content: JSON.stringify(fileContent),
  }, 'chat', 'sender');
  const caption = (parent = 'upload', chat = 'chat', sender = 'sender') => receive({
    message_id: 'caption', message_type: 'text', content: JSON.stringify({ text: 'please read this' }),
    parent_id: parent, root_id: parent,
  }, chat, sender);
  return { driver, file, caption, download, lookup, onInbound };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test.each([false, true])('delivers a mobile upload and its caption once, caption first = %s', async captionFirst => {
  const { file, caption, download, lookup, onInbound } = await setup();
  const first = captionFirst ? caption() : file();
  await vi.advanceTimersByTimeAsync(650);
  const second = captionFirst ? file() : caption();
  await vi.advanceTimersByTimeAsync(3000);
  await Promise.all([first, second]);

  expect(onInbound).toHaveBeenCalledTimes(1);
  expect(onInbound.mock.calls[0][0]).toMatchObject({
    messageId: 'caption', text: 'please read this', replyContext: { replyToMessageId: 'caption' },
    attachments: [{ kind: 'file', name: 'notes.txt', dataBase64: bytes.toString('base64') }],
  });
  expect(download.mock.calls).toEqual([['upload', 'resource', 'file', undefined]]);
  expect(lookup).toHaveBeenCalledTimes(captionFirst ? 1 : 0);
});

test('delivers a standalone upload and a later explicit quote as separate messages', async () => {
  const { file, caption, onInbound } = await setup();
  const upload = file();
  await vi.advanceTimersByTimeAsync(3000);
  await upload;
  expect(onInbound.mock.calls[0][0]).toMatchObject({ messageId: 'upload', attachments: [{ name: 'notes.txt' }] });
  await caption();
  expect(onInbound.mock.calls.map(([m]) => m.messageId)).toEqual(['upload', 'caption']);
});

test('a file arriving during a missed parent lookup still supplies the attachment', async () => {
  const { caption, file, lookup, onInbound } = await setup();
  lookup.mockResolvedValue(null);
  const text = caption();
  await vi.advanceTimersByTimeAsync(500);
  const upload = file();
  await Promise.all([text, upload]);
  expect(onInbound).toHaveBeenCalledTimes(1);
  expect(onInbound.mock.calls[0][0]).toMatchObject({ messageId: 'caption', attachments: [{ name: 'notes.txt' }] });
});

test('a quote without an accessible file key cannot suppress the original upload', async () => {
  const { caption, file, lookup, onInbound } = await setup();
  lookup.mockResolvedValue({ msg_type: 'file', body: { content: '{}' } });
  await caption();
  const upload = file();
  await vi.advanceTimersByTimeAsync(3000);
  await upload;
  expect(onInbound.mock.calls[1][0]).toMatchObject({ messageId: 'upload', attachments: [{ name: 'notes.txt' }] });
});

test.each([
  ['another-message', 'chat', 'sender'],
  ['upload', 'another-chat', 'sender'],
  ['upload', 'chat', 'another-sender'],
])('keeps a pending upload independent of a quote for %s in %s by %s', async (parent, chat, sender) => {
  const { file, caption, onInbound } = await setup();
  const upload = file();
  await caption(parent, chat, sender);
  await vi.advanceTimersByTimeAsync(3000);
  await upload;
  expect(onInbound.mock.calls.map(([m]) => m.messageId).sort()).toEqual(['caption', 'upload']);
});

test('disconnect discards a pending upload', async () => {
  const { driver, file, onInbound } = await setup();
  const upload = file();
  await driver.disconnect();
  await vi.advanceTimersByTimeAsync(3000);
  await upload;
  expect(onInbound).not.toHaveBeenCalled();
});
