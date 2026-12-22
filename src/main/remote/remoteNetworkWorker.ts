import diagnosticsChannel from 'diagnostics_channel';

import { dismissWin32AppStartingCursor } from '../libs/win32AppStartingGuard';
import {
  remoteNetworkBinaryDownload,
  RemoteNetworkBodyEncoding,
  remoteNetworkCapacities,
  RemoteNetworkFailure as Failure,
  type RemoteNetworkLane,
  RemoteNetworkLimit as Limit,
  RemoteNetworkMessage as Message,
  remoteNetworkRequestAllowed,
  remoteNetworkRequestLane,
  remoteNetworkUploadBytes,
  remoteRetryAfterMs,
  type RemoteSocketCloseDiagnostic,
  RemoteSocketCloseReason,
  remoteSocketPeerCloseReason,
  remoteTransportSystemCode,
} from './remoteNetworkProtocol';

dismissWin32AppStartingCursor();

interface Request {
  controller: AbortController; lane: RemoteNetworkLane;
  stream?: { next: number; credit: boolean; wake?: () => void };
}
const requests = new Map<string, Request>();
let socket: WebSocket | null = null;
let socketId: string | null = null;
let socketOpened = false;
let socketPathname: string | null = null;
let socketDiagnostic: RemoteSocketCloseDiagnostic = {};
let frameSeq = 0, windowStart = Date.now(), framesInWindow = 0;
const framesPending = new Set<number>();
const wsRequestSocketIds = new WeakMap<object, string>();
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/u.test(value);
const validRequestId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
function extractSystemCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const value = error as { code?: unknown; cause?: { code?: unknown }; errors?: unknown };
  const direct = remoteTransportSystemCode(value.code) ?? remoteTransportSystemCode(value.cause?.code);
  if (direct) return direct;
  if (Array.isArray(value.errors)) {
    for (const item of value.errors.slice(0, 8)) {
      const nested = extractSystemCode(item);
      if (nested) return nested;
    }
  }
  return null;
}
function extractHeaderValue(headers: unknown, name: string): string | null {
  if (!Array.isArray(headers)) return null;
  const target = name.toLowerCase();
  for (let i = 0; i + 1 < headers.length; i += 2) {
    if (String(headers[i]).toLowerCase() === target) return String(headers[i + 1]);
  }
  return null;
}
function isWebSocketUpgradeRequest(request: unknown): boolean {
  if (!request || typeof request !== 'object') return false;
  const headers = (request as { headers?: unknown }).headers;
  return Array.isArray(headers) && headers.some((value, index) => index % 2 === 0 && String(value).toLowerCase() === 'sec-websocket-key');
}
try {
  diagnosticsChannel.subscribe('undici:request:create', (raw: unknown) => {
    const request = (raw as { request?: { path?: unknown } } | null)?.request;
    // Undici creates the upgrade request inside new WebSocket(), before socket is assigned.
    if (!socketId || socketOpened || !socketPathname || !request || !isWebSocketUpgradeRequest(request)) return;
    const pathOnly = typeof request.path === 'string' ? request.path.split('?')[0] : null;
    if (pathOnly === socketPathname) wsRequestSocketIds.set(request, socketId);
  });
  diagnosticsChannel.subscribe('undici:request:headers', (raw: unknown) => {
    const message = raw as { request?: object; response?: { statusCode?: unknown; headers?: unknown } } | null;
    if (!message?.request || !socketId || wsRequestSocketIds.get(message.request) !== socketId) return;
    const statusCode = message.response?.statusCode;
    if (typeof statusCode === 'number' && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 && statusCode !== 101) {
      socketDiagnostic.httpStatus = statusCode;
      socketDiagnostic.reason = RemoteSocketCloseReason.UpgradeRejected;
      if (statusCode === 429 || statusCode >= 500) {
        socketDiagnostic.retryAfterMs = remoteRetryAfterMs(extractHeaderValue(message.response?.headers, 'retry-after'));
      }
      const requestId = extractHeaderValue(message.response?.headers, 'x-remote-request-id');
      if (validRequestId(requestId)) socketDiagnostic.requestId = requestId;
    }
  });
  diagnosticsChannel.subscribe('undici:request:error', (raw: unknown) => {
    const message = raw as { request?: object; error?: unknown } | null;
    if (!message?.request || !socketId || wsRequestSocketIds.get(message.request) !== socketId) return;
    const systemCode = extractSystemCode(message.error);
    if (systemCode) socketDiagnostic.systemCode = systemCode;
    socketDiagnostic.reason = RemoteSocketCloseReason.TransportError;
  });
  diagnosticsChannel.subscribe('undici:websocket:socket_error', (raw: unknown) => {
    if (!socket || !socketId) return;
    const error = raw && typeof raw === 'object' && 'error' in raw ? (raw as { error?: unknown }).error : raw;
    const systemCode = extractSystemCode(error);
    if (systemCode) socketDiagnostic.systemCode = systemCode;
    socketDiagnostic.reason = RemoteSocketCloseReason.TransportError;
  });
} catch { /* Diagnostics never alter worker behavior. */ }
function isCanonicalBase64(value: string): boolean {
  if (value.length % 4 !== 0) return false;
  if (!value.length) return true;
  const end = value.endsWith('==') ? value.length - 2 : value.endsWith('=') ? value.length - 1 : value.length;
  for (let index = 0; index < end; index++) {
    const code = value.charCodeAt(index);
    const valid = code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 43 || code === 47;
    if (!valid) return false;
  }
  if (end === value.length - 2) return 'AQgw'.includes(value[end - 1]);
  if (end === value.length - 1) return 'AEIMQUYcgkosw048'.includes(value[end - 1]);
  return true;
}
function boundedJson(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }]; let nodes = 0;
  while (pending.length) {
    const next = pending.pop()!;
    if (++nodes > Limit.JsonNodes || next.depth > Limit.JsonDepth) return false;
    if (next.value && typeof next.value === 'object') {
      const values = Object.values(next.value);
      if (values.length + pending.length + nodes > Limit.JsonNodes) return false;
      for (const child of values) pending.push({ value: child, depth: next.depth + 1 });
    }
  }
  return true;
}
function emit(value: Record<string, unknown>): boolean {
  try { return process.send?.(value, error => { if (error) process.exit(1); }) ?? false; }
  catch { process.exit(1); return false; }
}
function closeSocket(code = 1000, reason?: RemoteSocketCloseReason, wasClean?: boolean): void {
  const previous = socket, id = socketId, opened = socketOpened, captured = socketDiagnostic;
  socket = null; socketId = null; socketOpened = false; socketPathname = null; socketDiagnostic = {}; framesPending.clear();
  try { previous?.close(); } catch { /* Process exit remains available to the supervisor. */ }
  if (!id) return;
  const resolvedReason = captured.reason === RemoteSocketCloseReason.UpgradeRejected
    || captured.reason === RemoteSocketCloseReason.TransportError && (!reason || reason === RemoteSocketCloseReason.Closed || reason === RemoteSocketCloseReason.TransportError)
    ? captured.reason
    : reason ?? captured.reason ?? RemoteSocketCloseReason.Closed;
  const diagnostic: RemoteSocketCloseDiagnostic = {
    opened,
    ...(typeof wasClean === 'boolean' ? { wasClean } : code === 1006 ? { wasClean: false } : {}),
    reason: resolvedReason,
    ...(captured.httpStatus !== undefined ? { httpStatus: captured.httpStatus } : {}),
    ...(captured.retryAfterMs !== undefined ? { retryAfterMs: captured.retryAfterMs } : {}),
    ...(captured.requestId ? { requestId: captured.requestId } : {}),
    ...(captured.systemCode ? { systemCode: captured.systemCode } : {}),
  };
  emit({ type: Message.SocketClosed, id, code, diagnostic });
}
async function binaryResponse(id: string, request: Request, response: Response, headers: Record<string, string>): Promise<number> {
  const size = headers['content-length'];
  const stream = request.stream = { next: 0, credit: false } as NonNullable<Request['stream']>;
  const reader = response.body?.getReader();
  let chunk: Uint8Array | undefined, offset = 0, bytes = 0;
  const aborted = (): void => { stream.wake?.(); };
  request.controller.signal.addEventListener('abort', aborted);
  try {
    if (size !== undefined && (!/^\d+$/u.test(size) || Number(size) > Limit.BinaryBytes)) throw new Error(Failure.ResponseBudget);
    emit({ type: Message.StreamStart, id, status: response.status, headers });
    while (true) {
      if (!stream.credit && !request.controller.signal.aborted) await new Promise<void>(resolve => { stream.wake = resolve; });
      stream.wake = undefined;
      if (request.controller.signal.aborted) throw new Error(Failure.Cancelled);
      stream.credit = false;
      while (!chunk || offset === chunk.byteLength) {
        const next = await reader?.read();
        if (!next || next.done) return bytes;
        chunk = next.value; offset = 0;
      }
      const length = Math.min(Limit.BinaryChunkBytes, chunk.byteLength - offset);
      bytes += length;
      if (bytes > Limit.BinaryBytes) throw new Error(Failure.ResponseBudget);
      const body = Buffer.from(chunk.buffer, chunk.byteOffset + offset, length).toString('base64');
      offset += length;
      emit({ type: Message.StreamChunk, id, seq: stream.next++, body });
    }
  } finally {
    request.controller.signal.removeEventListener('abort', aborted);
    try { await reader?.cancel(); } catch { /* Preserve the transfer error. */ } finally { reader?.releaseLock(); }
  }
}
async function fetchRequest(message: any): Promise<void> {
  const { id } = message;
  if (!validId(id) || requests.has(id)) return;
  let transportStartedAt: number | undefined;
  const reply = (value: Record<string, unknown>): void => {
    // Zero means admission failed before fetch. These internal scalars never enter HTTP data.
    // Streaming includes consumer credit waits; this is worker elapsed time, not pure wire latency.
    const transportMs = transportStartedAt === undefined ? 0 : Math.max(0, performance.now() - transportStartedAt);
    emit({ ...value, transportMs, sentAtEpochMs: Date.now() });
  };
  let lane: RemoteNetworkLane;
  try { lane = remoteNetworkRequestLane(message.url, message.method); }
  catch { reply({ type: Message.Result, id, error: Failure.RequestInvalid }); return; }
  if (requests.size >= Limit.Requests || [...requests.values()].filter(request => request.lane === lane).length >= remoteNetworkCapacities[lane]) { reply({ type: Message.Result, id, error: Failure.Busy }); return; }
  const controller = new AbortController(), request: Request = { controller, lane };
  requests.set(id, request);
  const binary = remoteNetworkBinaryDownload(message.url, message.method);
  const uploadBytes = remoteNetworkUploadBytes(message.url, message.method);
  const timer = setTimeout(() => controller.abort(), binary || uploadBytes ? Limit.BinaryTimeoutMs : 30000);
  try {
    const url = new URL(message.url);
    let requestBody: RequestInit['body'] = message.body;
    if (message.bodyEncoding !== undefined) {
      if (message.bodyEncoding !== RemoteNetworkBodyEncoding.Base64 || !uploadBytes || typeof message.body !== 'string') throw new Error(Failure.RequestInvalid);
      const raw = message.body;
      if (raw.length > 4 * Math.ceil(uploadBytes / 3)) throw new Error(Failure.RequestBudget);
      if (!isCanonicalBase64(raw)) throw new Error(Failure.RequestInvalid);
      const decoded = Buffer.from(raw, 'base64');
      if (decoded.length > uploadBytes) throw new Error(Failure.RequestBudget);
      requestBody = decoded;
    } else if (message.body !== undefined && typeof message.body !== 'string') throw new Error(Failure.RequestInvalid);
    else if (Buffer.byteLength(message.body || '') > Limit.BodyBytes) throw new Error(Failure.RequestBudget);
    if (!remoteNetworkRequestAllowed(url, message.method)
      || Buffer.byteLength(JSON.stringify(message.headers)) > Limit.HeaderBytes) throw new Error(Failure.RequestInvalid);
    // This notification carries no URL/body/auth data and must not change the HTTP outcome.
    try { process.send?.({ type: Message.FetchStarted, id }, () => {}); } catch { /* Best-effort telemetry only. */ }
    transportStartedAt = performance.now();
    const response = await fetch(url, { method: message.method, headers: message.headers, body: requestBody,
      signal: controller.signal, redirect: 'error' });
    const headers = Object.fromEntries(response.headers);
    if (Buffer.byteLength(JSON.stringify(headers)) > Limit.HeaderBytes) throw new Error(Failure.ResponseBudget);
    if (binary && response.status === 200) {
      const bytes = await binaryResponse(id, request, response, headers);
      requests.delete(id); reply({ type: Message.StreamEnd, id, bytes }); return;
    }
    const chunks: Buffer[] = []; let bytes = 0;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        while (true) {
          const next = await reader.read(); if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > Limit.BodyBytes) { await reader.cancel(); throw new Error(Failure.ResponseBudget); }
          chunks.push(Buffer.from(next.value));
        }
      } finally { reader.releaseLock(); }
    }
    const body = Buffer.concat(chunks).toString('utf8');
    let json: unknown = null, jsonValid = false;
    try { json = JSON.parse(body); jsonValid = true; } catch { /* Parent preserves the existing invalid-response error. */ }
    if (jsonValid && !boundedJson(json)) throw new Error(Failure.ResponseBudget);
    reply({ type: Message.Result, id, status: response.status, headers, body, json, jsonValid });
  } catch (error) {
    const allowed = new Set<string>([Failure.RequestInvalid,Failure.RequestBudget,Failure.ResponseBudget]);
    reply({ type: Message.Result, id, error: controller.signal.aborted ? Failure.Cancelled
      : error instanceof Error && allowed.has(error.message) ? error.message : Failure.Failed });
  } finally { clearTimeout(timer); requests.delete(id); }
}
process.on('message', (message: any) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === Message.Fetch) { void fetchRequest(message); return; }
  if (message.type === Message.StreamPull && validId(message.id)) {
    const stream = requests.get(message.id)?.stream;
    if (stream && message.seq === stream.next && !stream.credit) { stream.credit = true; stream.wake?.(); }
    return;
  }
  if (message.type === Message.Cancel && validId(message.id)) { requests.get(message.id)?.controller.abort(); return; }
  if (message.type === Message.Socket && validId(message.id)) {
    closeSocket();
    try {
      if (typeof message.url !== 'string' || message.url.length > 8192) throw new Error();
      const url = new URL(message.url);
      if (url.protocol !== 'wss:' || !url.pathname.startsWith('/api/remote/v1/')) throw new Error();
      socketOpened = false; socketPathname = url.pathname; socketDiagnostic = {};
      socketId = message.id;
      const current = new WebSocket(url); socket = current;
      current.addEventListener('open', () => {
        if (socket !== current) return;
        socketOpened = true; socketDiagnostic = {};
        emit({ type: Message.SocketOpened, id: message.id });
      });
      current.addEventListener('message', event => {
        if (socket !== current) return;
        try {
          if (typeof event.data !== 'string' || Buffer.byteLength(event.data) > Limit.FrameBytes) { closeSocket(1009, RemoteSocketCloseReason.PayloadTooLarge, false); return; }
          const now = Date.now(); if (now - windowStart >= 1000) { windowStart = now; framesInWindow = 0; }
          if (++framesInWindow > Limit.FramesPerSecond || framesPending.size >= Limit.FramesPending) { closeSocket(1013, RemoteSocketCloseReason.RateLimited, false); return; }
          const frame = JSON.parse(event.data);
          if (!boundedJson(frame) || !frame || typeof frame !== 'object' || Array.isArray(frame) || typeof frame.type !== 'string') { closeSocket(1002, RemoteSocketCloseReason.ProtocolError, false); return; }
          const seq = ++frameSeq; framesPending.add(seq);
          emit({ type: Message.Frame, id: message.id, seq, frame });
        } catch { closeSocket(1002, RemoteSocketCloseReason.ProtocolError, false); }
      });
      current.addEventListener('close', event => { if (socket === current) closeSocket(event.code, remoteSocketPeerCloseReason(event.code, event.reason), Boolean(event.wasClean)); });
      current.addEventListener('error', () => { if (socket === current) closeSocket(1006, RemoteSocketCloseReason.TransportError, false); });
    } catch { socketId = message.id; closeSocket(1002, RemoteSocketCloseReason.InvalidUrl, false); }
    return;
  }
  if (message.id !== socketId) return;
  if (message.type === Message.FrameAck && Number.isSafeInteger(message.seq)) framesPending.delete(message.seq);
  else if (message.type === Message.SocketClose) closeSocket();
  else if (message.type === Message.SocketSend) {
    try {
      if (typeof message.data !== 'string' || Buffer.byteLength(message.data) > 4096 || !socket || socket.readyState !== WebSocket.OPEN
        || socket.bufferedAmount > Limit.SocketBufferedBytes) { closeSocket(1013, RemoteSocketCloseReason.RateLimited, false); return; }
      socket.send(message.data);
    } catch { closeSocket(1006, RemoteSocketCloseReason.SendFailed, false); }
  }
});
const heartbeat = (): void => { emit({ type: Message.Alive, rss: process.memoryUsage().rss }); };
const alive = setInterval(heartbeat, 1000);
heartbeat();
process.on('disconnect', () => { clearInterval(alive); for (const request of requests.values()) request.controller.abort(); closeSocket(); process.exit(0); });
