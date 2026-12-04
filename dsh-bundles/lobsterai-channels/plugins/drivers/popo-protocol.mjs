import { createDecipheriv, createHash } from 'node:crypto';
import { extname } from 'node:path';

import { fetchBinaryWithLimit, validateMediaDownloadUrl } from './media-utils.mjs';

const API_ROOT = 'https://open.popo.netease.com/open-apis/robots/v1';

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
  if (data.fileInfo?.fileId) files.push(data.fileInfo);
  let quote = data.quoteInfo;
  if (!quote && data.msgType === 211 && typeof data.externParam === 'string') {
    try { quote = JSON.parse(data.externParam); } catch { /* Ignore incomplete quote metadata. */ }
  }
  const quotedFile = quote?.fileInfo || (quote?.fileId && { fileId: quote.fileId, name: quote.fileName });
  if (quotedFile?.fileId && quotedFile.fileId !== data.fileInfo?.fileId) files.push(quotedFile);
  const notify = typeof data.notify === 'string' ? data.notify : '';
  // POPO can concatenate native mentions without a space. Remove only the
  // addressed bot so other selected recipients survive in the model input.
  const self = robotUid || data.to;
  let text = notify.trim();
  if (group) {
    const afterSelf = self && text.startsWith('@' + self) ? text.slice(self.length + 1) : null;
    text = afterSelf !== null && /^(?:\s|@|$)/.test(afterSelf)
      ? afterSelf.trimStart() : text.replace(/^@[^\s@]+\s+/, '');
  }
  // robotIds contains subscription AppIDs; atList contains the selected accounts.
  const mentionUids = group ? [...new Set(atList.filter(uid => typeof uid === 'string' && uid !== self))] : [];
  if (!text && !files.length) return null;
  return { chatType: group ? 'group' : 'direct', chatId, senderId, text, ...(files.length ? { files } : {}),
    ...(mentionUids.length ? { mentionUids } : {}),
    senderName: data.fromNick || senderId, messageId: String(data.uuid || event.envelopeId || '') };
}
