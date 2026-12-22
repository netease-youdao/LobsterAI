import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BaseChannelDriver, ReplyPhase } from './base-driver.mjs';
import {
  detectImageMime,
  downloadFileAttachment,
  fetchBinaryWithLimit,
  isImageAttachment,
  sniffImageMime,
} from './media-utils.mjs';
import { PopoApi, popoMessage, readMercuryEvent, stompFrame } from './popo-protocol.mjs';
import { listenPopoWebhook } from './popo-webhook.mjs';

const WS_ENDPOINT = 'wss://nws.popo.netease.com:11012/stomp';
const HEARTBEAT_MS = 10_000;
const STREAM_TEMPLATE = 'series_9306969';

function popoMessageId(receipt) {
  const info = receipt?.msgInfo;
  return info?.uuid ?? info?.msgId ?? receipt?.msgId ?? receipt?.uuid ?? Object.values(info ?? {})[0] ?? null;
}

function popoReceiver(chatId) {
  return String(chatId).replace(/^(?:moltbot-popo:|popo:)/i, '').replace(/^(?:user|direct|group):/i, '');
}

export class PopoChannelDriver extends BaseChannelDriver {
  constructor(options) {
    super({ ...options, platform: 'popo' });
    this.requestPairing = options.requestPairing;
    this.seen = new Set();
  }

  async connect(signal) {
    const { appKey, appSecret, aesKey, token } = this.config;
    if (!appKey || !appSecret || Buffer.byteLength(aesKey || '') !== 32) {
      throw new Error('POPO requires AppKey, AppSecret and a 32-byte AES key');
    }
    this.api = new PopoApi(this.config, signal);
    const mode = this.config.connectionMode || (token ? 'webhook' : 'websocket');
    if (mode === 'webhook') {
      if (!token) throw new Error('POPO Webhook requires a signing token');
      await this.api.getToken();
      signal.throwIfAborted();
      const close = await listenPopoWebhook(this.config, this.instanceId, event => this.handleEvent(event));
      if (signal.aborted) { await close(); return; }
      this.closeWebhook = close;
      this.setState('connected');
      return;
    }
    if (mode !== 'websocket') throw new Error('Unsupported POPO connection mode');
    const ready = Promise.withResolvers();
    this.monitor = this.monitorMercury(signal, ready);
    return ready.promise;
  }

  async monitorMercury(signal, ready) {
    let retryMs = 1000;
    while (!signal.aborted) {
      try {
        this.setState('connecting');
        const auth = await this.api.request('/im/onceToken/get', {});
        if (!auth?.onceToken || !auth.robotUid) throw new Error('Incomplete POPO Mercury authorization');
        signal.throwIfAborted();
        this.markStartupStage('popo-authorized');
        this.robotUid = auth.robotUid;
        await this.runSocket(auth.onceToken, signal, () => {
          retryMs = 1000;
          this.setState('connected', null, { accountId: this.robotUid });
          ready.resolve();
        });
      } catch (err) {
        ready.reject(err);
        if (signal.aborted) break;
        this.setState('error', err.message);
      }
      await delay(retryMs, undefined, { signal }).catch(() => {});
      retryMs = Math.min(retryMs * 2, 60_000);
    }
  }

  runSocket(onceToken, signal, onReady) {
    const url = new URL(WS_ENDPOINT);
    url.search = new URLSearchParams({ auth_type: 'ROBOT_ONCE_TOKEN', auth_token: onceToken, app_id: 'popo' });
    const ws = new WebSocket(url, ['v11.stomp', 'v12.stomp']);
    ws.binaryType = 'arraybuffer';
    return new Promise((resolve, reject) => {
      let heartbeat;
      let buffer = '';
      let finished = false;
      const finish = err => {
        if (finished) return;
        finished = true;
        clearTimeout(handshake);
        clearInterval(heartbeat);
        signal.removeEventListener('abort', stop);
        if (ws.readyState < WebSocket.CLOSING) ws.close();
        if (err) reject(err); else resolve();
      };
      const stop = () => finish(signal.reason);
      const handshake = setTimeout(() => finish(new Error('POPO STOMP handshake timed out')), 12_000);
      signal.addEventListener('abort', stop, { once: true });
      ws.onopen = () => {
        if (finished) return;
        ws.send(stompFrame('CONNECT', { 'accept-version': '1.0,1.1,1.2', host: 'mercury', 'heart-beat': '10000,10000' }));
        this.markStartupStage('popo-stomp-connect-sent');
      };
      ws.onerror = () => finish(new Error('POPO Mercury WebSocket connection failed'));
      ws.onclose = e => finish(new Error('POPO Mercury WebSocket closed (' + e.code + ')'));
      ws.onmessage = ({ data }) => {
        if (finished) return;
        buffer += typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
        buffer = buffer.replace(/^[\r\n]+/, '');
        if (buffer.length > 4 * 1024 * 1024) return finish(new Error('Oversized POPO STOMP frame'));
        let end;
        while ((end = buffer.indexOf('\0')) >= 0) {
          const frame = buffer.slice(0, end).replace(/\r\n/g, '\n');
          buffer = buffer.slice(end + 1).replace(/^[\r\n]+/, '');
          const command = frame.split('\n', 1)[0];
          if (command === 'ERROR') return finish(new Error('POPO Mercury rejected STOMP session'));
          if (command === 'CONNECTED' && !heartbeat) {
            ws.send(stompFrame('SUBSCRIBE', { id: randomUUID(), destination: '/robots/msg/OpenClaw/' + this.robotUid, ack: 'auto' }));
            clearTimeout(handshake);
            heartbeat = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(stompFrame('SEND', { destination: '/heart-beat' }));
                ws.send('\n');
              }
            }, HEARTBEAT_MS);
            onReady();
          } else if (command === 'MESSAGE') {
            try {
              const event = readMercuryEvent(frame.slice(frame.indexOf('\n\n') + 2), this.config.aesKey);
              if (event) void this.handleEvent(event).catch(() => console.warn('[POPO] Inbound delivery failed'));
            } catch {
              console.warn('[POPO] Invalid incoming robot event');
            }
          }
        }
      };
    });
  }

  async downloadPopoFile(file, signal) {
    if (file.downloadUrl) {
      try {
        return await fetchBinaryWithLimit(file.downloadUrl, { signal, allowEmpty: true });
      } catch (err) {
        if (signal.aborted || !file.fileId) throw err;
        console.warn(
          '[POPO] Direct attachment download failed, falling back to fileId API:',
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    if (!file.fileId) throw new Error('POPO file attachment missing downloadUrl and fileId');
    return this.api.downloadFile(file.fileId);
  }

  async handleEvent(event) {
    const msg = popoMessage(event, this.robotUid);
    if (!msg || !this.abortController || this.abortController.signal.aborted) return;
    const signal = this.abortController.signal;
    if (msg.messageId) {
      if (this.seen.has(msg.messageId)) return;
      this.seen.add(msg.messageId);
      if (this.seen.size > 1024) this.seen.delete(this.seen.values().next().value);
    }
    const group = msg.chatType === 'group';
    const policy = (group ? this.config.groupPolicy : this.config.dmPolicy) ?? 'open';
    const allow = (group ? this.config.groupAllowFrom : this.config.allowFrom) ?? [];
    const allowed = allow.includes('*') || allow.includes(msg.senderId) || (group && allow.includes(msg.chatId));
    if (policy === 'pairing' && !group && !allowed) {
      const result = await this.requestPairing?.(msg.senderId);
      if (signal.aborted) return;
      if (!result?.approved) {
        if (result?.message) await this.sendMessage({ chatId: msg.chatId, text: result.message });
        return;
      }
    } else if (policy !== 'open' && !(policy === 'allowlist' && allowed) && !(policy === 'pairing' && allowed)) {
      return;
    }
    const { files = [], images = [], audio, mentionUids, ...message } = msg;
    const attachments = [];
    if (audio) {
      if (audio.url) {
        try {
          const { buffer } = await fetchBinaryWithLimit(audio.url, { signal });
          attachments.push({ kind: 'voice', dataBase64: buffer.toString('base64') });
        } catch (err) {
          if (signal.aborted) return;
          const errMessage = err instanceof Error ? err.message : String(err);
          console.warn('[POPO] Voice download failed:', errMessage);
          attachments.push({ kind: 'voice', error: errMessage });
        }
      } else {
        attachments.push({ kind: 'voice', error: audio.error || 'POPO audio message missing voiceContent and url' });
      }
    }
    for (const file of files) {
      attachments.push(await downloadFileAttachment(file.name, () => this.downloadPopoFile(file, signal)));
    }
    const failedImageUrls = [];
    for (const [index, image] of images.entries()) {
      try {
        const { buffer, contentType } = await fetchBinaryWithLimit(image.url, { signal });
        if (!sniffImageMime(buffer) && !isImageAttachment(contentType, image.url)) {
          throw new Error(`Unexpected inline image content-type (${contentType || 'unknown'})`);
        }
        const { mimeType, ext } = detectImageMime(buffer, contentType);
        attachments.push({
          kind: 'image',
          mimeType,
          dataBase64: buffer.toString('base64'),
          sizeBytes: buffer.byteLength,
          name: `popo-image-${index + 1}.${ext}`,
        });
      } catch (err) {
        if (signal.aborted) return;
        console.warn('[POPO] Inline image download failed:', err instanceof Error ? err.message : String(err));
        failedImageUrls.push(image.url);
      }
    }
    if (failedImageUrls.length) {
      const fallback = failedImageUrls.map(url => `[img]${url}[/img]`).join('\n');
      message.text = message.text ? `${fallback}\n${message.text}` : fallback;
    }
    if (signal.aborted) return;
    await this.onInbound({ ...message,
      replyContext: { replyToMessageId: message.messageId, senderId: message.senderId, isGroup: message.chatType === 'group',
        ...(mentionUids?.length ? { popoMentionUids: mentionUids } : {}) },
      platform: this.platform, instanceId: this.instanceId,
      ...(attachments.length ? { attachments } : {}),
    });
  }

  async sendFile({ chatId, file }) {
    const fileKey = await this.api.uploadFile(file);
    const receipt = await this.api.request('/im/send-msg', {
      receiver: popoReceiver(chatId), msgType: 'file', message: { fileKey },
    });
    return { delivered: true, messageId: popoMessageId(receipt) };
  }

  async replyFeedback({ phase, chatId, replyContext, messageId, sequence, previousText, text }) {
    if (this.config.enableStreamingCard === false) return {};
    const templateUuid = this.config.streamingCardTemplateUuid || STREAM_TEMPLATE;
    const sender = replyContext.senderId;
    if (phase === ReplyPhase.Start) {
      const instanceUuid = randomUUID();
      const atUsers = replyContext.isGroup && sender ? [sender] : [];
      await this.api.request('/im/send-msg', {
        receiver: popoReceiver(chatId), msgType: 'card',
        message: { instanceUuid, templateUuid, publicVariableMap: { atUsers, atTexts: [], isAtAll: 0 },
          ...(atUsers.length ? { atUids: atUsers } : {}), options: { enableForward: true, enableMultipleSelected: true } },
        ...(replyContext.replyToMessageId ? { replyMsgIds: [replyContext.replyToMessageId] } : {}),
      });
      return { messageId: instanceUuid };
    }
    const append = typeof previousText === 'string' && text.startsWith(previousText);
    await this.api.request('/im/msg-card/stream', {
      instanceUuid: messageId, templateUuid, key: 'resultStream', sequence,
      content: append ? text.slice(previousText.length) : text, ...(!append && { isFull: true }),
      isFinalize: phase === ReplyPhase.Finish, ...(sender && { uids: [sender] }),
    }, 'PUT');
    return { messageId };
  }

  async sendMessage({ chatId, text, replyContext }) {
    const receiver = popoReceiver(chatId);
    const atUids = replyContext?.isGroup ? replyContext.popoAtUids : undefined;
    if (!receiver || (!text.trim() && !atUids?.length)) throw new Error('POPO requires a recipient and message');
    const limit = Math.max(1, Math.min(Number(this.config.textChunkLimit) || 3000, 3000));
    let receipt;
    const send = async (content, uids) => {
      receipt = await this.api.request('/im/send-msg', {
        receiver, msgType: 'text', message: { content, ...(uids.length ? { atUids: uids } : {}) },
      });
    };
    // Keep each native @ token whole, and notify each account once even when
    // the reminder or recipient list spans several messages.
    let prefix = '';
    let mentions = [];
    for (const uid of new Set(atUids ?? [])) {
      if (prefix && prefix.length + uid.length + 2 > limit) {
        await send(prefix.trimEnd(), mentions);
        prefix = '';
        mentions = [];
      }
      prefix += '@' + uid + ' ';
      mentions.push(uid);
    }
    const chars = Array.from(text);
    const firstCount = Math.max(0, limit - prefix.length);
    if (prefix) await send((prefix + chars.slice(0, firstCount).join('')).trimEnd(), mentions);
    for (let start = prefix ? firstCount : 0; start < chars.length; start += limit) {
      await send(chars.slice(start, start + limit).join(''), []);
    }
    return { delivered: true, messageId: popoMessageId(receipt) };
  }

  async disconnect() {
    await this.monitor;
    await this.closeWebhook?.();
    this.closeWebhook = null;
    this.seen.clear();
  }
}
