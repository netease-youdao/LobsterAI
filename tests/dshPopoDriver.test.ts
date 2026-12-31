import { createCipheriv, createHash } from 'node:crypto';
import { createServer } from 'node:net';

import { afterEach, describe, expect, test, vi } from 'vitest';

const driverPath = '../dsh-bundles/lobsterai-channels/plugins/drivers/popo.mjs';
const protocolPath = '../dsh-bundles/lobsterai-channels/plugins/drivers/popo-protocol.mjs';
const webhookPath = '../dsh-bundles/lobsterai-channels/plugins/drivers/popo-webhook.mjs';
const key = '1234567890abcdef0123456789abcdef';
const account = { appKey: 'test', appSecret: 'secret', aesKey: key, textChunkLimit: 3 };

function encrypt(event: unknown) {
  const cipher = createCipheriv('aes-128-cbc', key.slice(0, 16), key.slice(16));
  return Buffer.concat([cipher.update(JSON.stringify(event)), cipher.final()]).toString('base64');
}

const direct = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { from: 'alice', notify: 'hello', uuid: 'm1' } };
const group = { eventType: 'IM_CHAT_TO_ROBOT_AT_MSG', eventData: { from: 'alice', sessionId: 'room', notify: '@Bot hello', atList: ['my-bot'], uuid: 'm2' } };

afterEach(() => vi.unstubAllGlobals());

describe('DSH POPO', () => {
  test('sends each scheduled mention once without splitting account addresses or Unicode text', async () => {
    const { PopoChannelDriver } = await import(driverPath);
    const driver = new PopoChannelDriver({ platform: 'popo', instanceId: 'bot', config: account });
    const request = vi.fn().mockResolvedValue({ msgId: 'native-receipt' });
    driver.api = { request };
    const replyContext = { isGroup: true, popoAtUids: ['first@example.com', '123', 'first@example.com'] };
    await driver.sendMessage({ chatId: 'group:42', text: '值🌞班提醒', replyContext });
    const messages = request.mock.calls.map(([, body]) => body.message);
    expect(messages).toEqual([
      { content: '@first@example.com', atUids: ['first@example.com'] },
      { content: '@123', atUids: ['123'] },
      { content: '值🌞班' }, { content: '提醒' },
    ]);
    expect(request.mock.calls.every(([url, body]) => url === '/im/send-msg' && body.receiver === '42')).toBe(true);
  });

  test('retains the other native mention when POPO concatenates the addressed accounts', async () => {
    const { popoMessage } = await import(protocolPath);
    const self = 'bot@app.robot.popo.com', other = 'member@example.com';
    const event = { ...group, eventData: { ...group.eventData, notify: `@${self}@${other} 定时提醒 TA`, robotIds: ['123'], atList: [self, other] } };
    expect(popoMessage(event, self)).toMatchObject({ text: `@${other} 定时提醒 TA`, mentionUids: [other] });
  });
  test.each(['1.0', '1.1', '1.2'])('STOMP %s acknowledges only after admission and replies to the original peer', async version => {
    const { PopoChannelDriver } = await import(driverPath);
    const { stompFrame } = await import(protocolPath);
    const send = vi.fn();
    const close = vi.fn();
    class Socket {
      static CLOSING = 2;
      static OPEN = 1;
      static current: Socket;
      readyState = 1;
      send = send;
      close = close;
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      constructor(readonly url: URL) { Socket.current = this; }
    }
    vi.stubGlobal('WebSocket', Socket);
    const payloads: { receiver: string; message: { content: string } }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, opts: RequestInit) => {
      let data;
      if (url.endsWith('/token')) data = { accessToken: 'test-token', accessExpiredAt: Date.now() + 3600_000 };
      else if (url.endsWith('/onceToken/get')) data = { onceToken: 'once', robotUid: 'my-bot' };
      else { payloads.push(JSON.parse(String(opts.body))); data = { msgId: 'receipt' }; }
      return Response.json({ errcode: 0, data });
    }));
    const accepted = Promise.withResolvers<void>();
    const onInbound = vi.fn(() => accepted.promise);
    const driver = new PopoChannelDriver({ instanceId: 'a', config: account, onInbound });
    const start = driver.start();
    try {
      await vi.waitFor(() => expect(Socket.current).toBeDefined());
      const ws = Socket.current;
      expect(ws.url.searchParams.get('auth_token')).toBe('once');
      ws.onopen?.();
      expect(driver.getStatus().state).toBe('connecting');
      ws.onmessage?.({ data: stompFrame('CONNECTED', { version }) });
      await start;
      expect(send).toHaveBeenCalledWith(expect.stringContaining('destination:/robots/msg/OpenClaw/my-bot'));
      expect(send).toHaveBeenCalledWith(expect.stringContaining('ack:' + (version === '1.0' ? 'client\n' : 'client-individual\n')));
      const frame = 'MESSAGE\nack:ack-token\nmessage-id:msg-token\n\n' + JSON.stringify({ messageType: 'ROBOT_EVENT', data: { encrypt: encrypt(direct) } }) + '\0';
      ws.onmessage?.({ data: frame.slice(0, 12) });
      ws.onmessage?.({ data: frame.slice(12) + frame });
      await vi.waitFor(() => expect(onInbound).toHaveBeenCalledTimes(1));
      expect(send).not.toHaveBeenCalledWith(expect.stringMatching(/^ACK\n/));
      accepted.resolve();
      await vi.waitFor(() => expect(send.mock.calls.filter(args => args[0].startsWith('ACK\n'))).toHaveLength(2));
      expect(send).toHaveBeenCalledWith(expect.stringContaining(version === '1.2' ? 'id:ack-token' : 'message-id:msg-token'));
      expect(onInbound).toHaveBeenCalledTimes(1);
      expect(onInbound).toHaveBeenCalledWith(expect.objectContaining({ platform: 'popo', instanceId: 'a', chatId: 'alice', text: 'hello' }));
      await expect(driver.sendMessage({ chatId: 'user:alice', text: '中🌞文123' })).resolves.toMatchObject({ delivered: true, messageId: 'receipt' });
      expect(payloads.map(p => [p.receiver, p.message.content])).toEqual([['alice', '中🌞文'], ['alice', '123']]);
    } finally { await driver.stop(); }
    expect(close).toHaveBeenCalledTimes(1);
    expect(driver.getStatus().state).toBe('stopped');
  });

  test('only forwards permitted senders and the addressed group, and keeps pairing closed until approved', async () => {
    const { PopoChannelDriver } = await import(driverPath);
    const onInbound = vi.fn();
    const pairing = vi.fn().mockResolvedValue({ approved: false, message: 'code' });
    const driver = new PopoChannelDriver({ instanceId: 'bot', config: { ...account, dmPolicy: 'pairing', groupPolicy: 'allowlist', groupAllowFrom: ['room'] }, onInbound, requestPairing: pairing });
    driver.abortController = new AbortController();
    driver.robotUid = 'my-bot';
    driver.sendMessage = vi.fn();
    await driver.handleEvent(direct);
    expect(driver.sendMessage).toHaveBeenCalledWith({ chatId: 'alice', text: 'code' });
    expect(onInbound).not.toHaveBeenCalled();
    pairing.mockResolvedValue({ approved: true });
    await driver.handleEvent({ ...direct, eventData: { ...direct.eventData, uuid: 'next' } });
    await driver.handleEvent(group);
    await driver.handleEvent({ ...group, eventData: { ...group.eventData, atList: ['other-bot'], uuid: 'wrong-bot' } });
    await driver.handleEvent({ ...group, eventData: { ...group.eventData, sessionId: 'other-room', uuid: 'wrong-room' } });
    expect(onInbound).toHaveBeenCalledTimes(2);
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({ chatId: 'room', chatType: 'group', text: 'hello' }));
  });

  test('refreshes an expired platform token once, and propagates failed deliveries', async () => {
    const { PopoApi } = await import(protocolPath);
    const issued: string[] = [];
    const used: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, opts: RequestInit) => {
      if (url.endsWith('/token')) {
        const accessToken = 'token' + issued.length;
        issued.push(accessToken);
        return Response.json({ errcode: 0, data: { accessToken, accessExpiredAt: Date.now() + 3600_000 } });
      }
      used.push(new Headers(opts.headers).get('open-access-token') ?? '');
      return Response.json({ errcode: used.length === 1 ? 42001 : 40014 });
    }));
    const api = new PopoApi(account, new AbortController().signal);
    await expect(api.request('/im/send-msg', {})).rejects.toThrow(/40014/);
    expect(issued).toEqual(['token0', 'token1']);
    expect(used).toEqual(issued);
  });

  test('routes signed webhook challenges and encrypted messages to the correct instance on a shared port', async () => {
    const { listenPopoWebhook } = await import(webhookPath);
    const probe = createServer();
    const port = await new Promise<number>(resolve => probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address && typeof address === 'object') resolve(address.port);
    }));
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const first = vi.fn(), second = vi.fn();
    const closers: Array<() => Promise<void>> = [];
    try {
      for (const [id, token, receive] of [['12345678-old', 'one', first], ['87654321-other', 'two', second]] as const) {
        closers.push(await listenPopoWebhook({ aesKey: key, webhookPort: port, token }, id, receive));
      }
      const timestamp = String(Date.now()), nonce = 'challenge';
      const signature = createHash('sha256').update(['one', timestamp, nonce].sort().join('')).digest('hex');
      const url = new URL('http://127.0.0.1:' + port + '/popo/callback/12345678');
      url.search = new URLSearchParams({ timestamp, nonce, signature }).toString();
      expect(await (await fetch(url)).text()).toBe(nonce);
      const result = await fetch(url, { method: 'POST', body: JSON.stringify({ encrypt: encrypt(group) }) });
      expect(result.ok).toBe(true);
      expect(first).toHaveBeenCalledWith(group);
      expect(second).not.toHaveBeenCalled();
      url.pathname = '/popo/callback/87654321';
      expect((await fetch(url)).status).toBe(401);
    } finally { for (const close of closers) await close(); }
  });

  test('recognizes POPO voice messages via voiceContent or downloads audioInfo.url after access policy', async () => {
    const { PopoChannelDriver } = await import(driverPath);
    const amrBytes = Buffer.from('#!AMR\n\x04\x00\x00\x00', 'binary');
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://popo.cdn.test/voice.amr') {
        return new Response(new Uint8Array(amrBytes), { status: 200, headers: { 'content-type': 'audio/amr' } });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onInbound = vi.fn();
    const driver = new PopoChannelDriver({
      instanceId: 'bot',
      config: { ...account, dmPolicy: 'allowlist', allowFrom: ['alice'] },
      onInbound,
    });
    driver.abortController = new AbortController();
    driver.robotUid = 'my-bot';

    // 1. Blocked sender must not trigger audio URL download
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'blocked', msgType: 141, notify: '[语音]', uuid: 'v-blocked',
        audioInfo: { url: 'https://popo.cdn.test/voice.amr', voiceContent: '' },
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onInbound).not.toHaveBeenCalled();

    // 2. voiceContent replaces POPO's "[语音]" placeholder with zero network fetches
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 141, notify: '[语音]', uuid: 'v-text',
        audioInfo: { url: 'https://popo.cdn.test/voice.amr', voiceContent: '帮我查一下今天的会议安排' },
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: 'popo', chatId: 'alice', text: '帮我查一下今天的会议安排',
    }));
    expect(onInbound.mock.calls[0][0].attachments).toBeUndefined();
    expect(onInbound.mock.calls[0][0].audio).toBeUndefined();

    // 3. Empty or placeholder voiceContent downloads audioInfo.url for ASR transcription
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 141, notify: '[语音]', uuid: 'v-url',
        audioInfo: { url: '//popo.cdn.test/voice.amr', voiceContent: '[语音]' },
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: 'popo', chatId: 'alice', text: '',
      attachments: [{ kind: 'voice', dataBase64: amrBytes.toString('base64') }],
    }));
    expect(onInbound.mock.calls[1][0].audio).toBeUndefined();

    // 4. Failed download or missing audio fields surface a voice error attachment instead of "[语音]"
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 141, notify: '[语音]', uuid: 'v-http-err',
        audioInfo: { url: 'https://popo.cdn.test/missing.amr' },
      },
    });
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '',
      attachments: [expect.objectContaining({ kind: 'voice', error: expect.stringContaining('404') })],
    }));

    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: { from: 'alice', msgType: 141, notify: '[语音]', uuid: 'v-empty' },
    });
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '',
      attachments: [{ kind: 'voice', error: 'POPO audio message missing voiceContent and url' }],
    }));
  });

  test('handles group and quoted POPO voice messages without breaking ordinary text events', async () => {
    const { popoMessage } = await import(protocolPath);
    const groupVoice = popoMessage({
      eventType: 'IM_CHAT_TO_ROBOT_AT_MSG',
      eventData: {
        from: 'alice', sessionId: 'room', msgType: 141, notify: '@Bot [语音]', atList: ['my-bot'], uuid: 'gv1',
        audioInfo: { url: 'https://popo.cdn.test/g.amr', voiceContent: '总结一下今天的进展' },
      },
    }, 'my-bot');
    expect(groupVoice).toMatchObject({ chatType: 'group', chatId: 'room', text: '总结一下今天的进展' });

    const quotedWithReply = popoMessage({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 211, notify: '翻译成英文', uuid: 'qv1',
        quoteInfo: { msgType: 141, audioInfo: { voiceContent: '明天三点开会', url: 'https://popo.cdn.test/q.amr' } },
      },
    }, 'my-bot');
    expect(quotedWithReply).toMatchObject({ text: '[引用: 明天三点开会]\n翻译成英文' });

    const quotedGroupMentionOnly = popoMessage({
      eventType: 'IM_CHAT_TO_ROBOT_AT_MSG',
      eventData: {
        from: 'alice', sessionId: 'room', msgType: 211, notify: '@Bot', atList: ['my-bot'], uuid: 'qv2',
        externParam: JSON.stringify({ msgType: 141, audioInfo: { url: 'https://popo.cdn.test/q2.amr' } }),
      },
    }, 'my-bot');
    expect(quotedGroupMentionOnly).toMatchObject({
      chatType: 'group', text: '', audio: { url: 'https://popo.cdn.test/q2.amr' },
    });

    const plainTextWithEmptyAudio = popoMessage({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: { from: 'alice', msgType: 1, notify: '普通文字消息', audioInfo: {}, uuid: 't1' },
    }, 'my-bot');
    expect(plainTextWithEmptyAudio).toMatchObject({ text: '普通文字消息' });
    expect(plainTextWithEmptyAudio.audio).toBeUndefined();
  });

  test('downloads single and multiple msgType=1 attachments via downloadUrl with fileId fallback', async () => {
    const { PopoChannelDriver } = await import(driverPath);
    const pdfBytes = Buffer.from('%PDF-1.7 sample');
    const docxBytes = Buffer.from('PK\x03\x04docx-sample');
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://popo-nos.test/pdf') {
        return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { 'content-type': 'application/pdf' } });
      }
      if (url === 'https://popo-nos.test/docx') {
        return new Response(new Uint8Array(docxBytes), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
      }
      if (url === 'https://popo-nos.test/expired') {
        return new Response('expired', { status: 403 });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onInbound = vi.fn();
    const driver = new PopoChannelDriver({
      instanceId: 'bot',
      config: { ...account, dmPolicy: 'allowlist', allowFrom: ['alice'] },
      onInbound,
    });
    driver.abortController = new AbortController();
    driver.robotUid = 'my-bot';
    driver.api = {
      downloadFile: vi.fn(async () => ({ buffer: pdfBytes, contentType: 'application/pdf' })),
    };

    // Blocked sender must not trigger any direct download or API call.
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'blocked', msgType: 1, notify: '总结一下这个文件', uuid: 'att-blocked',
        attachments: [{ fileID: 'f-blocked', name: 'secret.pdf', downloadUrl: 'https://popo-nos.test/pdf' }],
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(driver.api.downloadFile).not.toHaveBeenCalled();
    expect(onInbound).not.toHaveBeenCalled();

    // Multiple mixed attachments download directly via downloadUrl without fileId API round-trips.
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 1, notify: '总结一下这两个文件', uuid: 'att-multi',
        attachments: [
          { fileID: 'f1', name: '评测.pdf', downloadUrl: 'https://popo-nos.test/pdf' },
          { fileID: 'f2', name: '申报附件.docx', downloadUrl: 'https://popo-nos.test/docx' },
        ],
      },
    });
    expect(driver.api.downloadFile).not.toHaveBeenCalled();
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      platform: 'popo', chatId: 'alice', text: '总结一下这两个文件',
      attachments: [
        expect.objectContaining({ kind: 'file', name: '评测.pdf', dataBase64: pdfBytes.toString('base64') }),
        expect.objectContaining({ kind: 'file', name: '申报附件.docx', dataBase64: docxBytes.toString('base64') }),
      ],
    }));

    // Expired downloadUrl falls back to fileId API.
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 1, notify: '重试下载', uuid: 'att-fallback',
        attachments: [{ fileID: 'f-fallback', name: '过期链接.pdf', downloadUrl: 'https://popo-nos.test/expired' }],
      },
    });
    expect(driver.api.downloadFile).toHaveBeenCalledWith('f-fallback');
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '重试下载',
      attachments: [
        expect.objectContaining({ kind: 'file', name: '过期链接.pdf', dataBase64: pdfBytes.toString('base64') }),
      ],
    }));
  });

  test('extracts files from quoted mixed attachments and multi-quote messages without duplicates', async () => {
    const { popoMessage } = await import(protocolPath);
    const quotedMixed = popoMessage({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 211, notify: '帮我看下引用的文件', uuid: 'q-mixed',
        quoteInfo: {
          msgType: 1,
          notify: '原文',
          attachments: [
            { fileID: 'q-f1', name: 'a.pdf', downloadUrl: 'https://popo-nos.test/a' },
            { fileID: 'q-f1', name: 'a.pdf', downloadUrl: 'https://popo-nos.test/a' },
          ],
        },
      },
    }, 'my-bot');
    expect(quotedMixed).toMatchObject({
      text: '帮我看下引用的文件',
      files: [{ fileId: 'q-f1', name: 'a.pdf', downloadUrl: 'https://popo-nos.test/a' }],
    });

    const multiQuoted = popoMessage({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 213, notify: '对比这两份', uuid: 'q-multi',
        quoteInfos: {
          list: [
            { msgType: 171, fileInfo: { fileId: 'mq-1', name: 'one.pdf' } },
            { msgType: 1, attachments: [{ fileID: 'mq-2', name: 'two.docx', downloadUrl: 'https://popo-nos.test/two' }] },
          ],
        },
      },
    }, 'my-bot');
    expect(multiQuoted).toMatchObject({
      text: '对比这两份',
      files: [
        { fileId: 'mq-1', name: 'one.pdf' },
        { fileId: 'mq-2', name: 'two.docx', downloadUrl: 'https://popo-nos.test/two' },
      ],
    });
  });

  test('downloads inline [img] URLs as sniffed image attachments and restores URL on failure', async () => {
    const { PopoChannelDriver } = await import(driverPath);
    const webpBytes = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    ]);
    const pdfBytes = Buffer.from('%PDF-1.7 mixed');
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://popofp.test/file/img1') {
        return new Response(new Uint8Array(webpBytes), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      }
      if (url === 'https://popo-nos.test/doc1') {
        return new Response(new Uint8Array(pdfBytes), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      if (url === 'https://popofp.test/file/html') {
        return new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onInbound = vi.fn();
    const driver = new PopoChannelDriver({
      instanceId: 'bot',
      config: { ...account, dmPolicy: 'allowlist', allowFrom: ['alice'] },
      onInbound,
    });
    driver.abortController = new AbortController();
    driver.robotUid = 'my-bot';

    // Mixed [img] + file attachment + text delivers both attachments cleanly.
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 1, uuid: 'img-mix-1',
        notify: '[img]https://popofp.test/file/img1[/img]结合这张图和文档总结',
        attachments: [{ fileID: 'mix-f1', name: 'report.pdf', downloadUrl: 'https://popo-nos.test/doc1' }],
      },
    });
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '结合这张图和文档总结',
      attachments: [
        expect.objectContaining({ kind: 'file', name: 'report.pdf', dataBase64: pdfBytes.toString('base64') }),
        expect.objectContaining({
          kind: 'image',
          name: 'popo-image-1.webp',
          mimeType: 'image/webp',
          dataBase64: webpBytes.toString('base64'),
        }),
      ],
    }));

    // Non-image HTML response falls back to keeping the [img] tag in text instead of corrupting vision input.
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 1, uuid: 'img-html-fallback',
        notify: '[img]https://popofp.test/file/html[/img]看这张图',
      },
    });
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '[img]https://popofp.test/file/html[/img]\n看这张图',
    }));
    expect(onInbound.mock.calls[1][0].attachments).toBeUndefined();

    // Quoted message with inline [img] also downloads the image for context.
    await driver.handleEvent({
      eventType: 'IM_P2P_TO_ROBOT_MSG',
      eventData: {
        from: 'alice', msgType: 211, uuid: 'img-quoted',
        notify: '把这张图转成表格',
        quoteInfo: { msgType: 1, notify: '[img]https://popofp.test/file/img1[/img]' },
      },
    });
    expect(onInbound).toHaveBeenLastCalledWith(expect.objectContaining({
      text: '把这张图转成表格',
      attachments: [
        expect.objectContaining({ kind: 'image', name: 'popo-image-1.webp', mimeType: 'image/webp' }),
      ],
    }));
  });

  test('parses STOMP frame headers and negotiated server heart-beat values', async () => {
    const { parseStompFrame, parseStompServerHeartbeatMs } = await import(protocolPath);
    const parsed = parseStompFrame('ERROR\r\nMessage:duplicate session\r\nreceipt-id:r-1\r\n\r\nbody detail');
    expect(parsed).toEqual({
      command: 'ERROR',
      headers: { message: 'duplicate session', 'receipt-id': 'r-1' },
      body: 'body detail',
    });
    expect(parseStompServerHeartbeatMs('10000,10000')).toBe(10_000);
    expect(parseStompServerHeartbeatMs('0,10000')).toBe(0);
    expect(parseStompServerHeartbeatMs(undefined)).toBe(0);
  });

  test('sends STOMP UNSUBSCRIBE and DISCONNECT and awaits matching RECEIPT on graceful stop', async () => {
    const { PopoChannelDriver } = await import(driverPath);
    const { stompFrame } = await import(protocolPath);
    const sentFrames: string[] = [];
    const close = vi.fn();
    class Socket {
      static CLOSING = 2;
      static OPEN = 1;
      static current: Socket;
      readyState = 1;
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      onclose?: (e: { code: number; reason?: string }) => void;
      close = close;
      send = vi.fn((frame: string) => {
        sentFrames.push(frame);
        if (frame.startsWith('DISCONNECT\n')) {
          const match = /receipt:([^\n]+)/.exec(frame);
          if (match) {
            queueMicrotask(() => {
              this.onmessage?.({ data: stompFrame('RECEIPT', { 'receipt-id': match[1] }) });
            });
          }
        }
      });
      constructor(readonly url: URL) { Socket.current = this; }
    }
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const data = url.endsWith('/token')
        ? { accessToken: 'tok', accessExpiredAt: Date.now() + 3600_000 }
        : { onceToken: 'once', robotUid: 'my-bot' };
      return Response.json({ errcode: 0, data });
    }));
    const logInfo = vi.fn();
    const logWarn = vi.fn();
    const driver = new PopoChannelDriver({
      instanceId: 'graceful',
      config: account,
      onInbound: vi.fn(),
      disconnectGraceMs: 2_000,
      log: { info: logInfo, warn: logWarn },
    });
    const start = driver.start();
    await vi.waitFor(() => expect(Socket.current).toBeDefined());
    Socket.current.onopen?.();
    Socket.current.onmessage?.({ data: stompFrame('CONNECTED', { 'heart-beat': '10000,10000' }) });
    await start;

    const subscribeFrame = sentFrames.find(f => f.startsWith('SUBSCRIBE\n')) ?? '';
    const subId = /id:([^\n]+)/.exec(subscribeFrame)?.[1];
    expect(subId).toBeTruthy();

    await driver.stop();
    expect(sentFrames.some(f => f.startsWith('UNSUBSCRIBE\n') && f.includes(`id:${subId}`))).toBe(true);
    expect(sentFrames.some(f => f.startsWith('DISCONNECT\n') && f.includes('receipt:'))).toBe(true);
    expect(close).toHaveBeenCalledWith(1000, 'shutdown');
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('acked=true'));
    expect(driver.getStatus().state).toBe('stopped');
  });

  test.each([false, true])('does not report a RECEIPT on timeout or peer close (peerClose=%s)', async peerClose => {
    const { PopoChannelDriver } = await import(driverPath);
    const { stompFrame } = await import(protocolPath);
    const sentFrames: string[] = [];
    const close = vi.fn();
    class Socket {
      static CLOSING = 2;
      static OPEN = 1;
      static current: Socket;
      readyState = 1;
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      close = close;
      onclose?: (e: { code: number }) => void;
      send = vi.fn((frame: string) => {
        sentFrames.push(frame);
        if (peerClose && frame.startsWith('DISCONNECT\n')) {
          queueMicrotask(() => {
            this.readyState = 3;
            this.onclose?.({ code: 1000 });
          });
        }
      });
      constructor(readonly url: URL) { Socket.current = this; }
    }
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const data = url.endsWith('/token')
        ? { accessToken: 'tok', accessExpiredAt: Date.now() + 3600_000 }
        : { onceToken: 'once', robotUid: 'my-bot' };
      return Response.json({ errcode: 0, data });
    }));
    const logInfo = vi.fn();
    const driver = new PopoChannelDriver({
      instanceId: 'timeout-stop',
      config: account,
      onInbound: vi.fn(),
      disconnectGraceMs: 30,
      log: { info: logInfo, warn: vi.fn() },
    });
    const start = driver.start();
    await vi.waitFor(() => expect(Socket.current).toBeDefined());
    Socket.current.onopen?.();
    Socket.current.onmessage?.({ data: stompFrame('CONNECTED') });
    await start;

    await driver.stop();
    expect(sentFrames.some(f => f.startsWith('UNSUBSCRIBE\n'))).toBe(true);
    expect(sentFrames.some(f => f.startsWith('DISCONNECT\n'))).toBe(true);
    expect(close).toHaveBeenCalledTimes(peerClose ? 0 : 1);
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('acked=false'));
    expect(logInfo).not.toHaveBeenCalledWith(expect.stringContaining('acked=true'));
  });

  test('reconnects when negotiated STOMP server heart-beat goes silent', async () => {
    const { PopoChannelDriver } = await import(driverPath);
    const { stompFrame } = await import(protocolPath);
    const sockets: Socket[] = [];
    class Socket {
      static CLOSING = 2;
      static OPEN = 1;
      readyState = 1;
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      close = vi.fn(() => { this.readyState = 3; });
      send = vi.fn();
      constructor(readonly url: URL) { sockets.push(this); }
    }
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const data = url.endsWith('/token')
        ? { accessToken: 'tok', accessExpiredAt: Date.now() + 3600_000 }
        : { onceToken: 'once-' + sockets.length, robotUid: 'my-bot' };
      return Response.json({ errcode: 0, data });
    }));
    const logWarn = vi.fn();
    const driver = new PopoChannelDriver({
      instanceId: 'hb-timeout',
      config: account,
      onInbound: vi.fn(),
      heartbeatMs: 30,
      disconnectGraceMs: 10,
      log: { info: vi.fn(), warn: logWarn },
    });
    try {
      const start = driver.start();
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      sockets[0].onopen?.();
      sockets[0].onmessage?.({ data: stompFrame('CONNECTED', { 'heart-beat': '30,30' }) });
      await start;

      // Server stops sending heartbeats -> socket closes and monitorMercury reconnects.
      await vi.waitFor(() => expect(sockets.length).toBeGreaterThanOrEqual(2), { timeout: 2_500 });
      expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('STOMP server heartbeat timed out'));
      sockets[1].onopen?.();
      sockets[1].onmessage?.({ data: stompFrame('CONNECTED', { 'heart-beat': '30,30' }) });
      expect(driver.getStatus().state).toBe('connected');
    } finally {
      await driver.stop();
    }
  });
});

test('retries a failed POPO bridge receipt and coalesces simultaneous deliveries', async () => {
  const { PopoChannelDriver } = await import(driverPath);
  const onInbound = vi.fn().mockRejectedValueOnce(new Error('missing receipt')).mockResolvedValue(undefined);
  const driver = new PopoChannelDriver({ instanceId: 'bot', config: account, onInbound });
  driver.abortController = new AbortController();
  driver.robotUid = 'my-bot';
  const first = await Promise.allSettled([driver.handleEvent(direct), driver.handleEvent(direct)]);
  expect(first.every(result => result.status === 'rejected')).toBe(true);
  await driver.handleEvent(direct);
  await driver.handleEvent(direct);
  expect(onInbound).toHaveBeenCalledTimes(2);
});

test('does not let a command overtake a pending attachment and isolates other peers', async () => {
  const { PopoChannelDriver } = await import(driverPath);
  const first = Promise.withResolvers<void>();
  const onInbound = vi.fn().mockReturnValueOnce(first.promise);
  const driver = new PopoChannelDriver({ instanceId: 'bot', config: account, onInbound });
  driver.abortController = new AbortController();
  driver.robotUid = 'my-bot';
  const message = (from: string, notify: string, uuid: string) =>
    ({ ...direct, eventData: { from, notify, uuid } });
  const a = driver.handleEvent(message('alice', 'file', ''));
  const b = driver.handleEvent(message('alice', '/stop', 'm2'));
  await driver.handleEvent(message('bob', 'alert', ''), 'delivery-1');
  await driver.handleEvent(message('bob', 'alert', ''), 'delivery-1');
  expect(onInbound.mock.calls.map(([msg]) => msg.text)).toEqual(['file', 'alert']);
  expect(onInbound.mock.calls[1][0]).toMatchObject({ messageId: 'stomp:delivery-1', replyContext: { replyToMessageId: '' } });
  first.resolve();
  await Promise.all([a, b]);
  expect(onInbound.mock.calls.map(([msg]) => msg.text)).toEqual(['file', 'alert', '/stop']);
});
