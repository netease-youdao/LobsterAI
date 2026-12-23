import { createDecipheriv, createHash } from 'node:crypto';
import { extname } from 'node:path';

import { fetchBinaryWithLimit, normalizeMediaUrl, validateMediaDownloadUrl } from './media-utils.mjs';

const API_ROOT = 'https://open.popo.netease.com/open-apis/robots/v1';
const PopoMsgType = Object.freeze({
  Audio: 141,
  Quote: 211,
  MultiQuote: 213,
});
const VOICE_PLACEHOLDERS = new Set(['[语音]', '[语音消息]']);
const MAX_INLINE_IMAGES = 10;
const POPO_IMG_TAG_RE = /\[img\]\s*((?:https?:)?\/\/[^[\]\s]+)\s*\[\/img\]/gi;

function parseJsonValue(raw) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

function normalizePopoFile(raw) {
  const item = parseJsonValue(raw);
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const fileId = typeof item.fileId === 'string' && item.fileId.trim()
    ? item.fileId.trim()
    : (typeof item.fileID === 'string' && item.fileID.trim() ? item.fileID.trim() : '');
  const downloadUrl = normalizeMediaUrl(item.downloadUrl || item.url);
  if (!fileId && !downloadUrl) return null;
  const name = (typeof item.name === 'string' && item.name.trim())
    || (typeof item.fileName === 'string' && item.fileName.trim())
    || undefined;
  return {
    ...(fileId ? { fileId } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(name ? { name } : {}),
  };
}

function appendPopoFile(raw, files, seenFileKeys) {
  const file = normalizePopoFile(raw);
  if (!file) return;
  const key = file.fileId ? `id:${file.fileId}` : `url:${file.downloadUrl}`;
  if (seenFileKeys.has(key)) return;
  seenFileKeys.add(key);
  files.push(file);
}

function collectPopoFiles(container, files, seenFileKeys) {
  const obj = parseJsonValue(container);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  appendPopoFile(obj.fileInfo, files, seenFileKeys);
  const attachments = parseJsonValue(obj.attachments);
  if (Array.isArray(attachments)) {
    for (const entry of attachments) {
      appendPopoFile(entry, files, seenFileKeys);
    }
  }
  if (obj.fileId || obj.fileID) {
    appendPopoFile(
      { fileId: obj.fileId, fileID: obj.fileID, name: obj.fileName || obj.name, downloadUrl: obj.downloadUrl },
      files,
      seenFileKeys,
    );
  }
}

function extractPopoInlineImages(rawText, images, seenImageUrls, stripFromText) {
  if (typeof rawText !== 'string' || !/\[img\]/i.test(rawText)) return rawText;
  const nextText = rawText.replace(POPO_IMG_TAG_RE, (match, rawUrl) => {
    const url = normalizeMediaUrl(rawUrl);
    if (!url) return match;
    if (seenImageUrls.has(url)) return stripFromText ? '' : match;
    if (images.length >= MAX_INLINE_IMAGES) return match;
    seenImageUrls.add(url);
    images.push({ url });
    return stripFromText ? '' : match;
  });
  return stripFromText ? nextText.trim() : rawText;
}

function parsePopoAudioInfo(raw) {
  const info = parseJsonValue(raw);
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  const rawVoice = typeof info.voiceContent === 'string' ? info.voiceContent.trim() : '';
  const voiceContent = rawVoice && !VOICE_PLACEHOLDERS.has(rawVoice) ? rawVoice : '';
  const url = normalizeMediaUrl(info.url);
  return { voiceContent, url };
}

export class PopoApi {
  constructor(config, signal) {
    this.config = config;
    this.signal = signal;
    this.token = null;
    this.refresh = null;
  }

  async post(path, body, token, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(API_ROOT + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { 'Open-Access-Token': token } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(12_000)]),
    });
    if (!response.ok) throw new Error('POPO ' + path + ' HTTP ' + response.status);
    return response.json();
  }

  async downloadFile(fileId) {
    const info = await this.request('/im/file/' + encodeURIComponent(fileId) + '/download');
    return fetchBinaryWithLimit(info?.downloadUrl, { signal: this.signal, allowEmpty: true });
  }

  async uploadFile(file) {
    const buffer = Buffer.from(file.dataBase64, 'base64');
    // The POPO registration API requires the original file's MD5.
    const registration = await this.request('/im/file', {
      fileName: file.name, fileType: extname(file.name).slice(1).toLowerCase() || 'bin',
      fileMd5: createHash('md5').update(buffer).digest('hex'),
    });
    if (!registration?.fileKey) throw new Error('POPO file registration did not return a file key');
    const url = validateMediaDownloadUrl(registration.uploadUrl);
    if (!url.startsWith('https://')) throw new Error('POPO file upload requires HTTPS');
    const form = new FormData();
    form.append('file', new Blob([buffer]), file.name);
    const response = await fetch(url, {
      method: 'POST', headers: { 'Open-Access-Token': await this.getToken() }, body: form,
      redirect: 'error', signal: AbortSignal.any([this.signal, AbortSignal.timeout(60_000)]),
    });
    if (!response.ok) throw new Error('POPO file upload HTTP ' + response.status);
    if (response.headers.get('content-type')?.includes('application/json')) {
      const result = await response.json();
      if (result.errcode) throw new Error('POPO file upload failed (' + result.errcode + ')');
    }
    return registration.fileKey;
  }

  async getToken() {
    if (this.token && this.token.accessExpiredAt > Date.now() + 60_000) return this.token.accessToken;
    if (!this.refresh) {
      const { appKey, appSecret } = this.config;
      this.refresh = this.post('/token', { appKey, appSecret }).then(result => {
        if (result.errcode !== 0 || !result.data?.accessToken) throw new Error('POPO token request failed (' + result.errcode + ')');
        this.token = result.data;
        return this.token.accessToken;
      }).finally(() => { this.refresh = null; });
    }
    return this.refresh;
  }

  async request(path, body, method) {
    const token = await this.getToken();
    let result = await this.post(path, body, token, method);
    if ([42001, 40014].includes(result.errcode)) {
      if (this.token?.accessToken === token) this.token = null;
      result = await this.post(path, body, await this.getToken(), method);
    }
    if (result.errcode !== 0) throw new Error('POPO ' + path + ' failed (' + result.errcode + ')');
    return result.data;
  }
}

export function stompFrame(command, headers = {}) {
  return [command, ...Object.entries(headers).map(([k, v]) => k + ':' + v), '', '\0'].join('\n');
}

export function parseStompFrame(rawFrame) {
  const normalized = rawFrame.replace(/\r\n/g, '\n');
  const splitAt = normalized.indexOf('\n\n');
  const headerSection = splitAt >= 0 ? normalized.slice(0, splitAt) : normalized;
  const body = splitAt >= 0 ? normalized.slice(splitAt + 2) : '';
  const lines = headerSection.split('\n');
  const command = lines[0] || '';
  const headers = {};
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (!(key in headers)) {
      headers[key] = line.slice(colon + 1).trim();
    }
  }
  return { command, headers, body };
}

export function parseStompServerHeartbeatMs(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return 0;
  const [sxRaw] = headerValue.split(',');
  const sx = Number(sxRaw?.trim());
  return Number.isFinite(sx) && sx > 0 ? sx : 0;
}

export function decryptPopoEvent(ciphertext, key) {
  const bytes = Buffer.from(key);
  if (bytes.length !== 32) throw new Error('Invalid POPO AES key length');
  const cipher = createDecipheriv('aes-128-cbc', bytes.subarray(0, 16), bytes.subarray(16));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(ciphertext, 'base64')), cipher.final()]).toString('utf8'));
}

export function readMercuryEvent(body, key) {
  const envelope = JSON.parse(body);
  if (envelope.messageType !== 'ROBOT_EVENT' || (envelope.timestamp && Date.now() - envelope.timestamp > 30 * 60_000)) return null;
  let data = envelope.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { /* Mercury also sends raw base64. */ }
  }
  const ciphertext = typeof data === 'string' ? data : data?.encrypt;
  const event = ciphertext ? decryptPopoEvent(ciphertext, key) : data;
  return event && { ...event, envelopeId: envelope.messageId };
}

export function popoMessage(event, robotUid) {
  const group = event?.eventType === 'IM_CHAT_TO_ROBOT_AT_MSG';
  if (!group && event?.eventType !== 'IM_P2P_TO_ROBOT_MSG') return null;
  const data = typeof event.eventData === 'string' ? JSON.parse(event.eventData) : event.eventData;
  const senderId = String(data?.from ?? '').trim();
  const chatId = group ? String(data?.sessionId ?? '').trim() : senderId;
  if (!senderId || !chatId || senderId === robotUid) return null;
  // The group event is addressed to a bot by POPO. Where explicit recipients are
  // supplied, don't respond to mentions addressed only to another bot.
  const atList = Array.isArray(data.atList) ? data.atList : [];
  const targets = [...(Array.isArray(data.robotIds) ? data.robotIds : []), ...atList];
  if (group && robotUid && targets.length && data.atType !== 2 && !targets.includes(robotUid)) return null;
  const files = [];
  const seenFileKeys = new Set();
  collectPopoFiles(data, files, seenFileKeys);
  let quote = parseJsonValue(data.quoteInfo);
  if (!quote && Number(data.msgType) === PopoMsgType.Quote && typeof data.externParam === 'string') {
    quote = parseJsonValue(data.externParam);
  }
  collectPopoFiles(quote, files, seenFileKeys);
  const rawQuoteInfos = parseJsonValue(data.quoteInfos);
  const quoteList = Array.isArray(rawQuoteInfos)
    ? rawQuoteInfos
    : (Array.isArray(rawQuoteInfos?.list) ? rawQuoteInfos.list : []);
  for (const item of quoteList) {
    collectPopoFiles(item, files, seenFileKeys);
  }
  const notify = typeof data.notify === 'string' && data.notify.trim()
    ? data.notify
    : (typeof quote?.replyText === 'string' ? quote.replyText : '');
  // POPO can concatenate native mentions without a space. Remove only the
  // addressed bot so other selected recipients survive in the model input.
  const self = robotUid || data.to;
  // robotIds contains subscription AppIDs; atList contains the selected accounts.
  const mentionUids = group ? [...new Set(atList.filter(uid => typeof uid === 'string' && uid !== self))] : [];
  let text = notify.trim();
  if (group) {
    const afterSelf = self && text.startsWith('@' + self) ? text.slice(self.length + 1) : null;
    text = afterSelf !== null && /^(?:\s|@|$)/.test(afterSelf)
      ? afterSelf.trimStart()
      : text.replace(mentionUids.length ? /^@[^\s@]+\s+/ : /^@[^\s@]+(?:\s+|$)/, '');
  }
  const images = [];
  const seenImageUrls = new Set();
  text = extractPopoInlineImages(text, images, seenImageUrls, true);
  if (typeof quote?.notify === 'string') {
    extractPopoInlineImages(quote.notify, images, seenImageUrls, false);
  }
  for (const item of quoteList) {
    if (typeof item?.notify === 'string') {
      extractPopoInlineImages(item.notify, images, seenImageUrls, false);
    }
  }
  let audio;
  const audioInfo = parsePopoAudioInfo(data.audioInfo);
  const isAudio = Number(data.msgType) === PopoMsgType.Audio || Boolean(audioInfo?.voiceContent || audioInfo?.url);
  if (isAudio) {
    // Replace POPO's notify placeholder (e.g. "[语音]") with server-side ASR text,
    // or clear it so LobsterAI's voice transcription pipeline processes the audio URL.
    if (audioInfo?.voiceContent) {
      text = audioInfo.voiceContent;
    } else if (audioInfo?.url) {
      text = '';
      audio = { url: audioInfo.url };
    } else {
      text = '';
      audio = { error: 'POPO audio message missing voiceContent and url' };
    }
  } else if (quote) {
    const quotedAudio = parsePopoAudioInfo(quote.audioInfo);
    const isQuotedAudio = Number(quote.msgType) === PopoMsgType.Audio
      || Boolean(quotedAudio?.voiceContent || quotedAudio?.url);
    if (isQuotedAudio) {
      if (quotedAudio?.voiceContent) {
        text = text ? `[引用: ${quotedAudio.voiceContent}]\n${text}` : quotedAudio.voiceContent;
      } else if (!text && quotedAudio?.url) {
        audio = { url: quotedAudio.url };
      } else if (!text && !files.length && !images.length) {
        audio = { error: 'POPO audio message missing voiceContent and url' };
      }
    }
  }
  if (!text && !files.length && !images.length && !audio) return null;
  return { chatType: group ? 'group' : 'direct', chatId, senderId, text,
    ...(files.length ? { files } : {}),
    ...(images.length ? { images } : {}),
    ...(audio ? { audio } : {}),
    ...(mentionUids.length ? { mentionUids } : {}),
    senderName: data.fromNick || senderId, messageId: String(data.uuid || event.envelopeId || '') };
}
