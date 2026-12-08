import { describe, expect, test, vi } from 'vitest';

import { createFeishuHistoryToolProvider, FEISHU_HISTORY_TOOL } from '../src/main/im/feishuHistoryTool';

const driverPath = '../dsh-bundles/lobsterai-channels/plugins/drivers/feishu.mjs';
const historyPath = '../dsh-bundles/lobsterai-channels/plugins/drivers/feishu-history.mjs';
const chatId = 'oc_chat';
const current = 'command';
const request = { chatId, currentMessageId: current, createTime: '4050', direction: 'from_quote', parentMessageId: 'anchor', limit: 5 };
const link = 'https://example.org/material';
const rich = { zh_cn: { title: 'first', content: [[{ tag: 'a', text: 'source', href: link }]] } };

function message(id: string, time: number, type = 'text', content = { text: id } as object) {
  return { message_id: id, chat_id: chatId, create_time: String(time), msg_type: type, body: { content: JSON.stringify(content) } };
}
const anchor = message('anchor', 1020, 'post', rich);
const file = message('upload', 1020, 'file', { file_name: 'four.txt', file_key: 'key' });
const command = message(current, 4050);

describe('Feishu quoted messages and history', () => {
  test.each([['text', { text: link }, link], ['post', rich, `first\nsource (${link})`]])(
    'preserves the %s quote separately from the user command', async (type, content, expected) => {
      const { FeishuChannelDriver } = await import(driverPath);
      const onInbound = vi.fn();
      const driver = new FeishuChannelDriver({ instanceId: 'bot', config: {}, onInbound });
      driver.fetchMessageById = vi.fn().mockResolvedValue(message('anchor', 1020, String(type), content as object));
      driver.getMessageData = vi.fn();
      await driver.handleFeishuEventPayload({ header: { event_type: 'im.message.receive_v1' }, event: {
        sender: { sender_type: 'user', sender_id: { open_id: 'sender' } },
        message: { chat_id: chatId, chat_type: 'p2p', message_id: current, message_type: 'text',
          content: JSON.stringify({ text: '/new' }), parent_id: 'anchor', create_time: '4050' },
      } });
      expect(onInbound).toHaveBeenCalledWith(expect.objectContaining({
        text: '/new', quotedText: expected, replyContext: expect.objectContaining({ parentMessageId: 'anchor' }),
      }));
      expect(driver.getMessageData).not.toHaveBeenCalled();
      driver.fileCaptions.clear();
    },
  );

  test('pages from the exact quote, includes it once and downloads only the selected attachment', async () => {
    const { getFeishuHistory } = await import(historyPath);
    const driver = {
      fetchMessageById: vi.fn().mockResolvedValue(anchor),
      getMessageData: vi.fn()
        .mockResolvedValueOnce({ items: [message('before', 1020), anchor, message('two', 1020)], has_more: true, page_token: 'next' })
        .mockResolvedValueOnce({ items: [message('two', 1020), message('three', 1020), file, message('five', 1110), command] }),
      downloadMessageResource: vi.fn().mockResolvedValue({ buffer: Buffer.from('file bytes') }),
    };
    const result = await getFeishuHistory(driver, { ...request, attachment: { messageId: 'upload', index: 0 } });
    expect(result.messages.map((m: { id: string }) => m.id)).toEqual(['anchor', 'two', 'three', 'upload', 'five']);
    expect(result.messages[0].text).toContain(link);
    expect(driver.downloadMessageResource).toHaveBeenCalledWith('upload', 'key', 'file', undefined);
    expect(result.downloaded).toEqual({ name: 'four.txt', dataBase64: Buffer.from('file bytes').toString('base64') });
    const queries = driver.getMessageData.mock.calls.map(([q]) => new URLSearchParams(q));
    expect(queries.map(q => q.get('sort_type'))).toEqual(['ByCreateTimeAsc', 'ByCreateTimeAsc']);
    expect(queries[0].get('container_id')).toBe(chatId);
    expect(queries[1].get('page_token')).toBe('next');
  });

  test('recent history is chronological and excludes the command, later messages and deleted messages', async () => {
    const { getFeishuHistory } = await import(historyPath);
    const driver = { getMessageData: vi.fn().mockResolvedValue({ items: [message('later', 4050), command,
      { ...file, deleted: true }, message('second', 4050), anchor, { ...file, chat_id: 'other' }] }) };
    const result = await getFeishuHistory(driver, { ...request, direction: 'recent' });
    expect(result.messages.map((m: { id: string }) => m.id)).toEqual(['anchor', 'second']);
  });

  test('uses the verified topic container and stops when Feishu denies the read', async () => {
    const { getFeishuHistory } = await import(historyPath);
    const driver = { fetchMessageById: vi.fn().mockResolvedValue({ ...command, thread_id: 'omt_topic' }),
      getMessageData: vi.fn().mockRejectedValue(new Error('230027 missing im:message.group_msg')) };
    await expect(getFeishuHistory(driver, { ...request, direction: 'recent', threadId: 'om_root' })).rejects.toThrow('230027');
    const query = new URLSearchParams(driver.getMessageData.mock.calls[0][0]);
    expect([query.get('container_id_type'), query.get('container_id'), query.get('start_time'), query.get('end_time')])
      .toEqual(['thread', 'omt_topic', null, null]);
  });

  test('keeps simultaneous replies when the topic listing omits the quoted root', async () => {
    const { getFeishuHistory } = await import(historyPath);
    const driver = { fetchMessageById: vi.fn().mockResolvedValue(anchor),
      getMessageData: vi.fn().mockResolvedValue({ items: [file, command] }) };
    const result = await getFeishuHistory(driver, { ...request, threadId: 'omt_topic', rootMessageId: anchor.message_id });
    expect(result.messages.map((m: { id: string }) => m.id)).toEqual(['anchor', 'upload']);
  });

  test('rejects foreign quotes and resources outside the selected range', async () => {
    const { getFeishuHistory } = await import(historyPath);
    const driver = { fetchMessageById: vi.fn().mockResolvedValueOnce({ ...anchor, chat_id: 'other' }).mockResolvedValue(anchor),
      getMessageData: vi.fn().mockResolvedValue({ items: [anchor, command] }), downloadMessageResource: vi.fn() };
    await expect(getFeishuHistory(driver, request)).rejects.toThrow('unavailable');
    expect(driver.getMessageData).not.toHaveBeenCalled();
    await expect(getFeishuHistory(driver, { ...request, attachment: { messageId: 'foreign', index: 0 } })).rejects.toThrow('outside');
    expect(driver.downloadMessageResource).not.toHaveBeenCalled();
  });

  test('binds the bot and chat to the active desktop turn, checking ownership again after IO', async () => {
    const callChannels = vi.fn().mockResolvedValue({ messages: [] });
    const canRead = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const route = { instanceId: 'bot', chatId, currentMessageId: current };
    const provider = createFeishuHistoryToolProvider(id => id === 'active' ? { route, cwd: '.', canRead } : undefined, () => ({ callChannels }));
    const args = { limit: 1, chatId: 'foreign', instanceId: 'different' };
    await expect(provider.execute(FEISHU_HISTORY_TOOL, args, { agentId: 'main', coworkSessionId: 'other' })).rejects.toThrow('active turn');
    expect(callChannels).not.toHaveBeenCalled();
    await expect(provider.execute(FEISHU_HISTORY_TOOL, args, { agentId: 'main', coworkSessionId: 'active' })).rejects.toThrow('ownership');
    expect(callChannels).toHaveBeenCalledWith('readFeishuHistory', expect.objectContaining(route), undefined);
  });
});
