import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { BaseChannelDriver, sleepAbortable } from './base-driver.mjs';
import { downloadFileAttachment, fetchBinaryWithLimit } from './media-utils.mjs';
import { WeixinSentImages } from './weixin-sent-images.mjs';
import { ChannelStateStore, DirectRecipientStore } from './direct-recipient-store.mjs';

export const DEFAULT_WEIXIN_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const DEFAULT_WEIXIN_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c';
export const DEFAULT_ILINK_BOT_TYPE = '3';

const ILINK_APP_ID = 'bot';
const CHANNEL_VERSION = '2.4.3';
// uint32 encoded as 0x00MMNNPP -> 2.4.3 = (2<<16)|(4<<8)|3 = 132099
const ILINK_APP_CLIENT_VERSION = (2 << 16) | (4 << 8) | 3;
const BOT_AGENT = 'LobsterAI/1.0';

const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000;
const QR_START_TIMEOUT_MS = 15_000;
const QR_LONG_POLL_TIMEOUT_MS = 35_000;
const API_TIMEOUT_MS = 15_000;
const NOTIFY_TIMEOUT_MS = 5_000;
const CDN_DOWNLOAD_TIMEOUT_MS = 30_000;
const CDN_UPLOAD_TIMEOUT_MS = 30_000;
const CDN_UPLOAD_ATTEMPTS = 3;
const RETRYABLE_CDN_UPLOAD_STATUSES = new Set([500, 502, 503, 504]);
const MAX_INBOUND_MEDIA_BYTES = 15 * 1024 * 1024;

const MESSAGE_ITEM_TYPE = Object.freeze({
  TEXT: 1,
  IMAGE: 2,
  VOICE: 3,
  FILE: 4,
  VIDEO: 5,
});

const SESSION_EXPIRED_ERRCODE = -14;
const SESSION_EXPIRED_PAUSE_MS = 60_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const RETRY_DELAY_MS = 2_000;
const BACKOFF_DELAY_MS = 30_000;
const MAX_CACHED_CONTEXT_TOKENS = 512;
const MAX_CACHED_QUOTE_KEYS = 256;
const MAX_QUOTE_RECORD_BYTES = 32 * 1024;

const TRANSIENT_QR_POLL_HTTP_STATUSES = new Set([502, 503, 504, 524]);

function randomWechatUin() {
  const uint32 = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), 'utf8').toString('base64');
}

function buildCommonHeaders() {
  return {
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': String(ILINK_APP_CLIENT_VERSION),
  };
}

function buildPostHeaders(token) {
  const headers = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(),
    ...buildCommonHeaders(),
  };
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (trimmed) {
    headers.Authorization = `Bearer ${trimmed}`;
  }
  return headers;
}

function buildBaseInfo() {
  return {
    channel_version: CHANNEL_VERSION,
    bot_agent: BOT_AGENT,
  };
}

// iLink can send uint64 IDs as unquoted JSON numbers. Preserve the wire digits
// before using them for deduplication or matching a later mobile quote.
function parseUpdateId(key, value, context) {
  if ((key === 'msg_id' || key === 'message_id' || key === 'svr_id') && typeof value === 'number') return context.source;
  return value;
}

function messageReferenceKeys(account, peer, ids) {
  if (!account || !peer) return [];
  const keys = new Set();
  for (const id of ids) {
    const value = typeof id === 'string' ? id.trim() : Number.isSafeInteger(id) ? String(id) : '';
    if (value && value !== '0') {
      keys.add(createHash('sha256').update(JSON.stringify([account, peer, value])).digest('hex'));
    }
  }
  return [...keys];
}

async function uploadEncryptedFile(url, encrypted, connectionSignal) {
  const timeout = AbortSignal.timeout(CDN_UPLOAD_TIMEOUT_MS);
  const signal = connectionSignal ? AbortSignal.any([timeout, connectionSignal]) : timeout;
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: encrypted, signal,
      });
    } catch (error) {
      if (signal.aborted || !(error instanceof TypeError) || attempt === CDN_UPLOAD_ATTEMPTS) throw error;
    }
    if (response) {
      const param = response.headers.get('x-encrypted-param');
      await response.body?.cancel();
      if (response.ok && param) return param;
      if (!RETRYABLE_CDN_UPLOAD_STATUSES.has(response.status) || attempt === CDN_UPLOAD_ATTEMPTS) {
        throw new Error(`Weixin CDN upload failed (HTTP ${response.status})`);
      }
    }
    await sleepAbortable(300 * attempt, signal);
    signal.throwIfAborted();
  }
}

function normalizeOrigin(baseUrl) {
  return String(baseUrl || DEFAULT_WEIXIN_BASE_URL).trim().replace(/\/+$/, '') || DEFAULT_WEIXIN_BASE_URL;
}

function createRequestAbort(timeoutMs, parentSignal) {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error('Aborted'));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer =
    typeof timeoutMs === 'number' && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer !== null) clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

function parseAesKey(aesKeyBase64) {
  const decoded = Buffer.from(String(aesKeyBase64 || '').trim(), 'base64');
  if (decoded.length === 16) {
    return decoded;
  }
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString('ascii'))) {
    return Buffer.from(decoded.toString('ascii'), 'hex');
  }
  throw new Error(`Invalid Weixin media aes_key (decoded ${decoded.length} bytes)`);
}

function decryptAesEcb(ciphertext, key) {
  const decipher = createDecipheriv('aes-128-ecb', key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function resolveCdnDownloadUrl(media, cdnBaseUrl) {
  if (typeof media?.full_url === 'string' && media.full_url.trim()) {
    return media.full_url.trim();
  }
  const param = typeof media?.encrypt_query_param === 'string' ? media.encrypt_query_param.trim() : '';
  if (!param) {
    throw new Error('Weixin CDN media missing full_url and encrypt_query_param');
  }
  const base = normalizeOrigin(cdnBaseUrl || DEFAULT_WEIXIN_CDN_BASE_URL);
  return `${base}/download?encrypted_query_param=${encodeURIComponent(param)}`;
}

async function downloadWeixinCdnMedia({ media, hexAesKey, cdnBaseUrl, signal }) {
  const url = resolveCdnDownloadUrl(media, cdnBaseUrl);
  const reqAbort = createRequestAbort(CDN_DOWNLOAD_TIMEOUT_MS, signal);
  let rawBuf;
  try {
    const res = await fetch(url, { method: 'GET', signal: reqAbort.signal });
    if (!res.ok) {
      throw new Error(`Weixin CDN download failed (HTTP ${res.status})`);
    }
    rawBuf = Buffer.from(await res.arrayBuffer());
  } finally {
    reqAbort.cleanup();
  }
  if (rawBuf.byteLength > MAX_INBOUND_MEDIA_BYTES) {
    throw new Error(`Weixin CDN media too large (${rawBuf.byteLength} bytes)`);
  }
  const aesKeyBase64 =
    typeof hexAesKey === 'string' && hexAesKey.trim()
      ? Buffer.from(hexAesKey.trim(), 'hex').toString('base64')
      : (typeof media?.aes_key === 'string' ? media.aes_key.trim() : '');
  if (!aesKeyBase64) {
    console.warn('[WeixinChannelDriver] CDN media missing aes_key; returning raw bytes');
    return rawBuf;
  }
  return decryptAesEcb(rawBuf, parseAesKey(aesKeyBase64));
}

function detectImageMime(buf) {
  if (buf.byteLength >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  if (buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (buf.byteLength >= 4 && buf.subarray(0, 4).toString('ascii') === 'GIF8') {
    return { mimeType: 'image/gif', ext: 'gif' };
  }
  if (
    buf.byteLength >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  return { mimeType: 'image/jpeg', ext: 'jpg' };
}

function hasDownloadableMedia(media) {
  return Boolean(
    (typeof media?.full_url === 'string' && media.full_url.trim()) ||
    (typeof media?.encrypt_query_param === 'string' && media.encrypt_query_param.trim()),
  );
}

function extractInboundText(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  for (const item of items) {
    if (item?.type === MESSAGE_ITEM_TYPE.TEXT && typeof item.text_item?.text === 'string') {
      const text = item.text_item.text.trim();
      if (text) return text;
    }
    if (item?.type === MESSAGE_ITEM_TYPE.VOICE && typeof item.voice_item?.text === 'string') {
      const voiceText = item.voice_item.text.trim();
      if (voiceText) return voiceText;
    }
  }
  return '';
}

function withQuote(body, ref, quotedText) {
  const parts = [typeof ref?.title === 'string' && ref.title.trim(), quotedText].filter(Boolean);
  return parts.length ? `[引用: ${parts.join(' | ')}]\n${body}`.trim() : body;
}

function quoteContent(items) {
  const text = extractInboundText(items);
  const images = items.filter(item => item?.type === MESSAGE_ITEM_TYPE.IMAGE && hasDownloadableMedia(item.image_item?.media))
    .map(item => ({ type: MESSAGE_ITEM_TYPE.IMAGE, image_item: item.image_item }));
  return { text, images };
}

function parseSendReceipt(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed, parseUpdateId);
  } catch {
    throw new Error('WEIXIN_SEND_INVALID_RESPONSE');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('WEIXIN_SEND_INVALID_RESPONSE');
  }
  const hasInvalidRet = parsed.ret !== undefined && typeof parsed.ret !== 'number';
  const hasInvalidErrcode = parsed.errcode !== undefined && typeof parsed.errcode !== 'number';
  if (hasInvalidRet || hasInvalidErrcode) {
    throw new Error('WEIXIN_SEND_INVALID_RESPONSE');
  }
  const ret = typeof parsed.ret === 'number' ? parsed.ret : 0;
  const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : 0;
  if (ret === 0 && errcode === 0) return parsed.message_id;
  if (ret === SESSION_EXPIRED_ERRCODE || errcode === SESSION_EXPIRED_ERRCODE) {
    throw new Error(`WEIXIN_ACCOUNT_EXPIRED ret=${ret} errcode=${errcode}`);
  }
  const errmsg = typeof parsed.errmsg === 'string' ? parsed.errmsg.toLowerCase() : '';
  if (errmsg.includes('context_token')) {
    throw new Error(`WEIXIN_CONTEXT_EXPIRED ret=${ret} errcode=${errcode}`);
  }
  throw new Error(`WEIXIN_SEND_REJECTED ret=${ret} errcode=${errcode}`);
}

export class WeixinChannelDriver extends BaseChannelDriver {
  constructor(options) {
    super({ ...options, platform: 'weixin' });
    this.cursor = '';
    const account = String(this.config.accountId || '').trim();
    this.sentImages = new WeixinSentImages(account);
    this.quoteStore = new ChannelStateStore('weixin-quotes', account, { limit: MAX_CACHED_QUOTE_KEYS });
    this.privateRecipients = new DirectRecipientStore('weixin', account, {
      legacyFile: account ? this.config.legacyContextFile : undefined,
      limit: MAX_CACHED_CONTEXT_TOKENS,
    });
  }

  get baseUrl() {
    return normalizeOrigin(this.config.baseUrl);
  }

  get cdnBaseUrl() {
    return normalizeOrigin(this.config.cdnBaseUrl || DEFAULT_WEIXIN_CDN_BASE_URL);
  }

  get token() {
    return String(this.config.botToken || this.config.token || '').trim();
  }

  get accountId() {
    return String(this.config.accountId || '').trim() || this.instanceId;
  }

  rememberQuote(peer, id, items) {
    const [key] = messageReferenceKeys(this.accountId, peer, [id]);
    if (!key) return;
    const content = quoteContent(items);
    if (!content.text && !content.images.length) return;
    const record = JSON.stringify(content);
    if (Buffer.byteLength(record) <= MAX_QUOTE_RECORD_BYTES) this.quoteStore.remember(key, record);
  }

  resolveQuote(peer, ref) {
    const inline = quoteContent(ref?.message_item ? [ref.message_item] : []);
    const nested = ref?.message_item?.ref_msg;
    if (nested) {
      const parent = this.resolveQuote(peer, nested);
      inline.text = withQuote(inline.text, nested, parent.text);
    }
    if (!ref || inline.text || inline.images.length) return inline;
    for (const key of messageReferenceKeys(this.accountId, peer, [ref.svr_id, ref.message_item?.msg_id])) {
      const record = this.quoteStore.entries.get(key);
      if (!record) continue;
      try {
        const content = JSON.parse(record);
        if (typeof content?.text === 'string' && Array.isArray(content.images)) return content;
      } catch { /* Ignore a damaged cache entry. */ }
    }
    return inline;
  }

  async extractInboundAttachments(items, msg, signal, quotedImages) {
    const attachments = [];
    if (!Array.isArray(items) || items.length === 0) return attachments;

    // 1. Voice messages without server-provided voice_item.text
    const voiceItem = items.find(
      (item) =>
        item?.type === MESSAGE_ITEM_TYPE.VOICE &&
        !(typeof item.voice_item?.text === 'string' && item.voice_item.text.trim()) &&
        hasDownloadableMedia(item.voice_item?.media),
    );
    if (voiceItem?.voice_item) {
      const voice = voiceItem.voice_item;
      try {
        const audioBuf = await downloadWeixinCdnMedia({
          media: voice.media,
          hexAesKey: voice.aeskey,
          cdnBaseUrl: this.cdnBaseUrl,
          signal,
        });
        attachments.push({
          kind: 'voice',
          dataBase64: audioBuf.toString('base64'),
          encodeType: typeof voice.encode_type === 'number' ? voice.encode_type : undefined,
          sampleRate: typeof voice.sample_rate === 'number' ? voice.sample_rate : undefined,
          playtimeMs: typeof voice.playtime === 'number' ? voice.playtime : undefined,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn('[WeixinChannelDriver] voice CDN download/decrypt failed:', message);
        attachments.push({ kind: 'voice', error: message });
      }
    }

    // 2. Image messages (or image inside a quoted message)
    const directImageItems = items.filter(
      (item) => item?.type === MESSAGE_ITEM_TYPE.IMAGE && hasDownloadableMedia(item.image_item?.media),
    );
    const referencedImages = quotedImages ?? items.flatMap(item => this.resolveQuote(msg?.from_user_id, item?.ref_msg).images);
    const imageItems = [...directImageItems, ...referencedImages];

    for (let i = 0; i < imageItems.length; i += 1) {
      const img = imageItems[i]?.image_item;
      if (!img) continue;
      try {
        let imgBuf;
        if (i >= directImageItems.length) {
          try {
            const key = img.aeskey ? Buffer.from(img.aeskey, 'hex') : parseAesKey(img.media?.aes_key);
            const encrypted = await this.sentImages.read(msg?.from_user_id, key);
            if (encrypted) imgBuf = decryptAesEcb(encrypted, key);
          } catch { /* A missing key or damaged cached image can still be downloaded. */ }
        }
        imgBuf ??= await downloadWeixinCdnMedia({
          media: img.media,
          hexAesKey: img.aeskey,
          cdnBaseUrl: this.cdnBaseUrl,
          signal,
        });
        const { mimeType, ext } = detectImageMime(imgBuf);
        const suffix = imageItems.length > 1 ? `-${i + 1}` : '';
        attachments.push({
          kind: 'image',
          mimeType,
          dataBase64: imgBuf.toString('base64'),
          sizeBytes: imgBuf.byteLength,
          name: `weixin-image-${String(msg?.message_id || Date.now())}${suffix}.${ext}`,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn('[WeixinChannelDriver] image CDN download/decrypt failed:', message);
      }
    }

    for (const item of items) {
      const ref = item?.ref_msg?.message_item;
      const file = item?.type === MESSAGE_ITEM_TYPE.FILE ? item.file_item : ref?.file_item;
      if (!file) continue;
      if (item.type !== MESSAGE_ITEM_TYPE.FILE && ref.msg_id && !hasDownloadableMedia(file.media)) continue;
      const attachment = await downloadFileAttachment(file.file_name, async () => {
        const url = resolveCdnDownloadUrl(file.media, this.cdnBaseUrl);
        const downloaded = await fetchBinaryWithLimit(url, { signal, maxBytes: MAX_INBOUND_MEDIA_BYTES, allowEmpty: true });
        const key = file.media.aes_key;
        return { ...downloaded, buffer: key ? decryptAesEcb(downloaded.buffer, parseAesKey(key)) : downloaded.buffer };
      });
      if (item.type === MESSAGE_ITEM_TYPE.FILE) {
        const keys = messageReferenceKeys(this.accountId, msg?.from_user_id, [item.msg_id, msg?.message_id]);
        if (keys.length) attachment.weixinFileKeys = keys;
      }
      attachments.push(attachment);
    }

    return attachments;
  }

  rememberContextToken(chatId, contextToken) {
    const key = String(chatId || '').trim();
    const val = String(contextToken || '').trim();
    this.privateRecipients.remember(key, val);
  }

  async notifyLifecycle(endpoint, signal) {
    if (!this.token) return;
    const reqAbort = createRequestAbort(NOTIFY_TIMEOUT_MS, signal);
    try {
      const response = await fetch(`${this.baseUrl}/${endpoint}`, {
        method: 'POST',
        headers: buildPostHeaders(this.token),
        body: JSON.stringify({ base_info: buildBaseInfo() }),
        signal: reqAbort.signal,
      });
      return response.ok ? 'ok' : 'http-error';
    } catch {
      // Best effort: report why the wait ended and continue starting/stopping.
      if (reqAbort.didTimeout()) return 'timeout';
      return signal?.aborted ? 'aborted' : 'network-error';
    } finally {
      reqAbort.cleanup();
    }
  }

  async connect(signal) {
    if (!this.token) {
      throw new Error('Weixin not configured: iLink token is required (complete QR login first)');
    }
    const outcome = await this.notifyLifecycle('ilink/bot/msg/notifystart', signal);
    this.markStartupStage('weixin-notify-finished', outcome);
    if (signal.aborted) return;
    this.setState('connected', null, { accountId: this.accountId });
    void this.pollLoop(signal);
  }

  async disconnect() {
    await this.notifyLifecycle('ilink/bot/msg/notifystop');
  }

  async pollLoop(signal) {
    let nextTimeoutMs = DEFAULT_LONG_POLL_TIMEOUT_MS;
    let consecutiveFailures = 0;
    // Reuse temporary IDs only while retrying this exact poll. Equal text
    // elsewhere, even in the next slot of this batch, is a separate delivery.
    const retryIds = new Map();

    while (!signal.aborted) {
      const reqAbort = createRequestAbort(nextTimeoutMs, signal);
      try {
        const res = await fetch(`${this.baseUrl}/ilink/bot/getupdates`, {
          method: 'POST',
          headers: buildPostHeaders(this.token),
          body: JSON.stringify({
            get_updates_buf: this.cursor,
            base_info: buildBaseInfo(),
          }),
          signal: reqAbort.signal,
        });
        reqAbort.cleanup();

        if (!res.ok) {
          consecutiveFailures += 1;
          this.setState('reconnecting', `Weixin getupdates HTTP ${res.status}`);
          const delayMs = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? BACKOFF_DELAY_MS : RETRY_DELAY_MS;
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) consecutiveFailures = 0;
          await sleepAbortable(delayMs, signal);
          continue;
        }

        const data = JSON.parse(await res.text(), parseUpdateId);
        if (typeof data?.longpolling_timeout_ms === 'number' && data.longpolling_timeout_ms > 0) {
          nextTimeoutMs = data.longpolling_timeout_ms;
        }

        const isApiError =
          (data?.ret !== undefined && data.ret !== 0) ||
          (data?.errcode !== undefined && data.errcode !== 0);
        if (isApiError) {
          const isSessionExpired =
            data?.errcode === SESSION_EXPIRED_ERRCODE || data?.ret === SESSION_EXPIRED_ERRCODE;
          if (isSessionExpired) {
            consecutiveFailures = 0;
            this.setState(
              'error',
              `Weixin session expired (errcode=${SESSION_EXPIRED_ERRCODE}), please re-scan QR code`,
            );
            await sleepAbortable(SESSION_EXPIRED_PAUSE_MS, signal);
            continue;
          }

          consecutiveFailures += 1;
          const detail = data?.errmsg || `ret=${String(data?.ret ?? 0)} errcode=${String(data?.errcode ?? 0)}`;
          this.setState('reconnecting', `Weixin getupdates failed: ${detail}`);
          const delayMs = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? BACKOFF_DELAY_MS : RETRY_DELAY_MS;
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) consecutiveFailures = 0;
          await sleepAbortable(delayMs, signal);
          continue;
        }

        consecutiveFailures = 0;
        if (this.state !== 'connected') {
          this.setState('connected', null, { accountId: this.accountId });
        }

        const msgs = Array.isArray(data?.msgs) ? data.msgs : [];
        const eligibleMsgs = [];
        for (const msg of msgs) {
          // Ignore echoed bot messages (message_type === 2)
          if (msg?.message_type !== undefined && msg.message_type !== 1) continue;
          const senderId = String(msg?.from_user_id || '').trim();
          if (!senderId || !this.isSenderAllowed(senderId)) continue;
          if (msg?.context_token) {
            this.rememberContextToken(senderId, msg.context_token);
          }
          eligibleMsgs.push({ msg, senderId });
        }

        // Download CDN media for all messages in this poll batch concurrently so
        // multi-image bursts sent together arrive back-to-back in order.
        const preparedEvents = await Promise.all(
          eligibleMsgs.map(async ({ msg, senderId }, index) => {
            const items = Array.isArray(msg?.item_list) ? msg.item_list : [];
            const references = items.filter(item => item?.ref_msg).map(item => item.ref_msg);
            const quotes = references.map(ref => this.resolveQuote(senderId, ref));
            const rawText = extractInboundText(items);
            const text = references.reduceRight((body, ref, index) => withQuote(body, ref, quotes[index].text),
              rawText);
            // Index originals before awaiting downloads, preserving wire order within a poll.
            for (const item of items) {
              if (item?.msg_id && item.msg_id !== msg.message_id) this.rememberQuote(senderId, item.msg_id, [item]);
            }
            this.rememberQuote(senderId, msg.message_id, items);
            const attachments = await this.extractInboundAttachments(items, msg, signal, quotes.flatMap(quote => quote.images));
            const quoteIds = references.flatMap(reference => {
              const original = reference?.message_item;
              if (original?.type && (original.type !== MESSAGE_ITEM_TYPE.FILE || hasDownloadableMedia(original.file_item?.media))) return [];
              return [reference?.svr_id, original?.msg_id];
            });
            const quotedFileKeys = messageReferenceKeys(this.accountId, senderId, quoteIds);
            if (!text && attachments.length === 0) return null;
            let messageId = String(msg.message_id ?? '').trim();
            if (!messageId || messageId === '0') {
              const itemKeys = messageReferenceKeys(this.accountId, senderId, items.map(item => item?.msg_id));
              if (itemKeys.length) {
                messageId = 'item:' + itemKeys.join('.');
              } else {
                const digest = createHash('sha256').update(JSON.stringify(msg)).digest('hex');
                const previous = retryIds.get(index);
                messageId = previous?.digest === digest ? previous.messageId : randomUUID();
                retryIds.set(index, { digest, messageId });
              }
            }
            return {
              platform: 'weixin',
              instanceId: this.instanceId,
              chatId: senderId,
              senderId,
              text,
              ...(rawText !== text ? { commandText: rawText } : {}),
              ...(attachments.length > 0 ? { attachments } : {}),
              ...(quotedFileKeys.length ? { quotedFileKeys } : {}),
              messageId,
              chatType: 'direct',
              replyContext: msg?.context_token ? { contextToken: String(msg.context_token) } : undefined,
            };
          }),
        );

        for (const event of preparedEvents) {
          if (signal.aborted) return;
          if (event) await this.onInbound(event);
        }
        retryIds.clear();
        // iLink advances a whole batch at once. Leave the cursor at the
        // previous batch on failure so missed receipts can be retried.
        if (typeof data?.get_updates_buf === 'string' && data.get_updates_buf !== '') {
          this.cursor = data.get_updates_buf;
        }
      } catch (error) {
        reqAbort.cleanup();
        if (signal.aborted) return;
        // Normal long-poll timeout: immediately issue the next poll without entering reconnecting.
        if (reqAbort.didTimeout()) {
          continue;
        }
        consecutiveFailures += 1;
        this.setState('reconnecting', error instanceof Error ? error.message : String(error));
        const delayMs = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? BACKOFF_DELAY_MS : RETRY_DELAY_MS;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) consecutiveFailures = 0;
        await sleepAbortable(delayMs, signal);
      }
    }
  }

  resolveRecipient(chatId, replyContext) {
    if (!this.token) {
      throw new Error('Weixin not configured: iLink token is required');
    }
    let targetUserId = String(chatId || '').trim().replace(/^(?:[^:]+:)?direct:/i, '');
    const tokens = this.privateRecipients.entries;
    const replyToken = String(replyContext?.contextToken || '').trim();
    // OpenClaw lowercased its session keys. iLink requires the original peer ID.
    if (!replyToken && targetUserId === targetUserId.toLowerCase()) {
      const owner = String(this.config.userId || '').trim();
      const peers = new Set(tokens.keys());
      if (owner) peers.add(owner);
      const matches = [...peers].filter(peer => peer.toLowerCase() === targetUserId);
      if (matches.length > 1) throw new Error('WEIXIN_AMBIGUOUS_RECIPIENT');
      if (matches.length === 1) targetUserId = matches[0];
    }
    const contextToken = replyToken || tokens.get(targetUserId) || '';
    return { targetUserId, contextToken };
  }

  async sendMessage({ chatId, text, replyContext }) {
    const target = this.resolveRecipient(chatId, replyContext);
    return this.sendItem(target, { type: MESSAGE_ITEM_TYPE.TEXT, text_item: { text: String(text || '') } });
  }

  async sendFile({ chatId, file, replyContext }) {
    const connectionSignal = this.abortController?.signal;
    const target = this.resolveRecipient(chatId, replyContext);
    const bytes = Buffer.from(file.dataBase64, 'base64');
    if (bytes.length > MAX_INBOUND_MEDIA_BYTES) throw new Error('Weixin file exceeds 15 MiB');
    const isImage = /\.(png|jpe?g|gif|webp)$/i.test(file.name);
    const key = randomBytes(16);
    const cipher = createCipheriv('aes-128-ecb', key, null);
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
    const filekey = randomBytes(16).toString('hex');
    const ticket = await fetch(`${this.baseUrl}/ilink/bot/getuploadurl`, {
      method: 'POST', headers: buildPostHeaders(this.token), signal: AbortSignal.timeout(API_TIMEOUT_MS),
      body: JSON.stringify({
        filekey, media_type: isImage ? 1 : 3, to_user_id: target.targetUserId,
        rawsize: bytes.length, rawfilemd5: createHash('md5').update(bytes).digest('hex'),
        filesize: encrypted.length, no_need_thumb: true, aeskey: key.toString('hex'), base_info: buildBaseInfo(),
      }),
    });
    if (!ticket.ok) throw new Error(`Weixin upload ticket failed (HTTP ${ticket.status})`);
    const info = await ticket.json();
    if (info.ret || info.errcode || (!info.upload_full_url && !info.upload_param)) {
      throw new Error(`Weixin upload ticket unavailable (ret=${info.ret}, errcode=${info.errcode})`);
    }
    const url = info.upload_full_url ||
      `${this.cdnBaseUrl}/upload?encrypted_query_param=${encodeURIComponent(info.upload_param)}&filekey=${filekey}`;
    const param = await uploadEncryptedFile(url, encrypted, connectionSignal);
    connectionSignal?.throwIfAborted();
    const media = { encrypt_query_param: param, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 };
    const item = isImage
      ? { type: MESSAGE_ITEM_TYPE.IMAGE, image_item: { media, mid_size: encrypted.length } }
      : { type: MESSAGE_ITEM_TYPE.FILE, file_item: { media, file_name: file.name, len: String(bytes.length) } };
    const receipt = await this.sendItem(target, item);
    if (isImage) await this.sentImages.remember(target.targetUserId, key, encrypted);
    return receipt;
  }

  async sendItem({ targetUserId, contextToken }, item) {
    const clientId = `lobsterai-weixin-${randomUUID()}`;
    const reqAbort = createRequestAbort(API_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.baseUrl}/ilink/bot/sendmessage`, {
        method: 'POST',
        headers: buildPostHeaders(this.token),
        body: JSON.stringify({
          msg: {
            from_user_id: '',
            to_user_id: targetUserId,
            client_id: clientId,
            message_type: 2,
            message_state: 2,
            item_list: [item],
            ...(contextToken ? { context_token: contextToken } : {}),
          },
          base_info: buildBaseInfo(),
        }),
        signal: reqAbort.signal,
      });
      const rawText = await res.text();
      if (!res.ok) {
        throw new Error(`WEIXIN_SEND_HTTP_ERROR status=${res.status}`);
      }
      const serverId = parseSendReceipt(rawText);
      this.rememberQuote(targetUserId, serverId, [item]);
      return { delivered: true, messageId: clientId };
    } finally {
      reqAbort.cleanup();
    }
  }

  /**
   * Request a fresh Weixin iLink bot QR code via POST /ilink/bot/get_bot_qrcode.
   * Accepts either a baseUrl string or an options object.
   */
  static async startQrLogin(options) {
    const opts = typeof options === 'string' ? { baseUrl: options } : (options || {});
    const origin = normalizeOrigin(opts.baseUrl);
    const botType = String(opts.botType || DEFAULT_ILINK_BOT_TYPE).trim() || DEFAULT_ILINK_BOT_TYPE;
    const localTokenList = Array.isArray(opts.localTokenList)
      ? opts.localTokenList
          .filter((item) => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
          .slice(0, 10)
      : [];

    const reqAbort = createRequestAbort(opts.timeoutMs ?? QR_START_TIMEOUT_MS, opts.signal);
    try {
      const res = await fetch(
        `${origin}/ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(botType)}`,
        {
          method: 'POST',
          headers: buildPostHeaders(),
          body: JSON.stringify({ local_token_list: localTokenList }),
          signal: reqAbort.signal,
        },
      );
      const rawText = await res.text();
      if (!res.ok) {
        throw new Error(`Weixin QR code request failed (HTTP ${res.status}): ${rawText.slice(0, 200)}`);
      }
      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error('Weixin QR code response was not valid JSON');
      }
      const qrcode = typeof data?.qrcode === 'string' ? data.qrcode.trim() : '';
      const qrcodeImgContent =
        typeof data?.qrcode_img_content === 'string' ? data.qrcode_img_content.trim() : '';
      if (!qrcode || !qrcodeImgContent) {
        const detail = data?.errmsg || (data?.ret !== undefined ? `ret=${data.ret}` : 'missing QR fields');
        throw new Error(`Weixin QR code response invalid: ${detail}`);
      }
      return {
        qrcode,
        qrcode_img_content: qrcodeImgContent,
        qrDataUrl: qrcodeImgContent,
      };
    } finally {
      reqAbort.cleanup();
    }
  }

  /**
   * Long-poll Weixin iLink QR scan status via GET /ilink/bot/get_qrcode_status.
   * Client-side timeouts and transient gateway timeouts return `{ status: 'wait' }`.
   */
  static async pollQrLogin(qrcode, options) {
    const opts = typeof options === 'string' ? { baseUrl: options } : (options || {});
    const origin = normalizeOrigin(opts.baseUrl);
    const trimmedCode = String(qrcode || '').trim();
    if (!trimmedCode) {
      throw new Error('Weixin QR code is required for status polling');
    }

    let endpoint = `${origin}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(trimmedCode)}`;
    if (typeof opts.verifyCode === 'string' && opts.verifyCode.trim()) {
      endpoint += `&verify_code=${encodeURIComponent(opts.verifyCode.trim())}`;
    }

    const reqAbort = createRequestAbort(opts.timeoutMs ?? QR_LONG_POLL_TIMEOUT_MS, opts.signal);
    try {
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: buildCommonHeaders(),
        signal: reqAbort.signal,
      });
      if (TRANSIENT_QR_POLL_HTTP_STATUSES.has(res.status)) {
        return { status: 'wait' };
      }
      const rawText = await res.text();
      if (!res.ok) {
        throw new Error(`Weixin QR status failed (HTTP ${res.status}): ${rawText.slice(0, 200)}`);
      }
      return JSON.parse(rawText);
    } catch (error) {
      if (opts.signal?.aborted) {
        throw error;
      }
      if (reqAbort.didTimeout() || (error instanceof Error && error.name === 'AbortError')) {
        return { status: 'wait' };
      }
      if (error instanceof TypeError) {
        // Transient network / socket drop during long-poll; let caller keep waiting.
        return { status: 'wait' };
      }
      throw error;
    } finally {
      reqAbort.cleanup();
    }
  }
}
