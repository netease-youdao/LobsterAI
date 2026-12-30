export const RemoteNetworkMessage = {
  StreamStart: 'stream_start', StreamPull: 'stream_pull', StreamChunk: 'stream_chunk', StreamEnd: 'stream_end',
  Fetch: 'fetch', FetchStarted: 'fetch_started', Result: 'result', Cancel: 'cancel', Socket: 'socket', Frame: 'frame', FrameAck: 'frame_ack',
  SocketSend: 'socket_send', SocketClose: 'socket_close', SocketOpened: 'socket_opened', SocketClosed: 'socket_closed', Alive: 'alive',
} as const;
export const RemoteNetworkLimit = { Requests: 6, BodyBytes: 2 * 1024 * 1024, HeaderBytes: 16 * 1024,
  ArtifactPartBytes: 4 * 1024 * 1024, InputPartBytes: 8 * 1024 * 1024,
  QueueBytes: 8 * 1024 * 1024, BackgroundQueueBytes: 16 * 1024 * 1024, BackgroundQueueRequests: 16,
  BinaryBytes: 100 * 1024 * 1024, BinaryChunkBytes: 64 * 1024, BinaryTimeoutMs: 120000,
  WatchdogIntervalMs: 1000, WatchdogTimeoutMs: 8000, WatchdogRecoveryMs: 8000,
  JsonDepth: 32, JsonNodes: 20000, FrameBytes: 64 * 1024, FramesPending: 16, FramesPerSecond: 60, SocketBufferedBytes: 64 * 1024, WorkerMemoryMb: 128 } as const;
export const RemoteNetworkBodyEncoding = { Base64: 'base64' } as const;
export interface RemoteNetworkRequestBody { body?: string; bodyEncoding?: typeof RemoteNetworkBodyEncoding.Base64 }
/** Preserve existing APIs; v4 only exposes negotiated, read-only recovery pages. */
export function remoteNetworkRequestAllowed(url: URL, method: unknown): boolean {
  return url.protocol === 'https:' && typeof method === 'string' && ['GET','POST','PUT','PATCH','DELETE'].includes(method)
    && (/^\/api\/remote\/v[1-3]\//u.test(url.pathname)
      || method === 'GET' && /^\/api\/remote\/v4\/devices\/[A-Za-z0-9_-]{1,64}\/(?:commands\/unresolved|sync-repair-candidates)$/u.test(url.pathname));
}
/** Existing bounded PUT part APIs are the only binary request-body routes. */
export function remoteNetworkUploadBytes(url: string, method = 'GET'): number {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || method.toUpperCase() !== 'PUT') return 0;
  const match = /^\/api\/remote\/v1\/(artifact-uploads|input-assets)\/[A-Za-z0-9_-]{1,64}\/(?:(preview-bundle|compatible-preview)\/)?parts\/[1-9]\d{0,9}$/u.exec(parsed.pathname);
  if (!match) return 0;
  if (match[1] === 'artifact-uploads') return RemoteNetworkLimit.ArtifactPartBytes;
  return match[2] ? 0 : RemoteNetworkLimit.InputPartBytes;
}
export const RemoteSocketStage = {
  Connect: 'connect',
  Handshake: 'handshake',
  Online: 'online',
} as const;
export type RemoteSocketStage = typeof RemoteSocketStage[keyof typeof RemoteSocketStage];
export const RemoteSocketCloseCode = {
  ServiceRestart: 1012, TryAgainLater: 1013, AuthorizationChanged: 4403, Replaced: 4409, PolicyViolation: 4410,
} as const;
export const RemoteSocketCloseReason = {
  Closed: 'SOCKET_CLOSED',
  AuthorizationDenied: 'SOCKET_AUTHORIZATION_DENIED',
  UpgradeRejected: 'SOCKET_UPGRADE_REJECTED',
  TransportError: 'SOCKET_TRANSPORT_ERROR',
  HandshakeTimeout: 'SOCKET_HANDSHAKE_TIMEOUT',
  HeartbeatTimeout: 'SOCKET_HEARTBEAT_TIMEOUT',
  HeartbeatUnanswered: 'SOCKET_HEARTBEAT_UNANSWERED',
  HeartbeatFailed: 'SOCKET_HEARTBEAT_FAILED',
  ProtocolError: 'SOCKET_PROTOCOL_ERROR',
  PayloadTooLarge: 'SOCKET_PAYLOAD_TOO_LARGE',
  RateLimited: 'SOCKET_RATE_LIMITED',
  InvalidUrl: 'SOCKET_INVALID_URL',
  SendFailed: 'SOCKET_SEND_FAILED',
  WorkerExit: 'SOCKET_WORKER_EXIT',
  WorkerUnavailable: 'SOCKET_WORKER_UNAVAILABLE',
  ReconnectRequired: 'SOCKET_RECONNECT_REQUIRED',
  AccessChanged: 'SOCKET_ACCESS_CHANGED',
} as const;
export type RemoteSocketCloseReason = typeof RemoteSocketCloseReason[keyof typeof RemoteSocketCloseReason];
/** Only a fixed denial can make a legacy ambiguous close more restrictive. Never forward peer text. */
export function remoteSocketPeerCloseReason(code: number, reason: unknown): RemoteSocketCloseReason {
  if (code === RemoteSocketCloseCode.AuthorizationChanged && (reason === 'Device revoked' || reason === 'Authorization denied')) {
    return RemoteSocketCloseReason.AuthorizationDenied;
  }
  return RemoteSocketCloseReason.Closed;
}
export interface RemoteSocketCloseDiagnostic {
  opened?: boolean;
  wasClean?: boolean;
  reason?: RemoteSocketCloseReason;
  httpStatus?: number;
  retryAfterMs?: number;
  requestId?: string;
  systemCode?: string;
}
export function remoteRetryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined;
  const value = header.trim();
  const delay = /^\d+$/u.test(value) ? Number(value) * 1000
    : /GMT$/iu.test(value) ? Math.max(0, Date.parse(value) - Date.now()) : Number.NaN;
  return Number.isSafeInteger(delay) && delay <= Number.MAX_SAFE_INTEGER - Date.now() ? delay : undefined;
}
const transportSystemCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE',
  'EHOSTUNREACH', 'ENETUNREACH', 'ECONNABORTED', 'EPROTO', 'ERR_INVALID_URL', 'ERR_SOCKET_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT', 'ERR_SSL_WRONG_VERSION_NUMBER',
]);
const socketCloseReasons = new Set<string>(Object.values(RemoteSocketCloseReason));
const uuidPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
export function remoteTransportSystemCode(value: unknown): string | null {
  return typeof value === 'string' && transportSystemCodes.has(value) ? value : null;
}
export function sanitizeRemoteSocketCloseDiagnostic(raw: unknown): RemoteSocketCloseDiagnostic | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const clean: RemoteSocketCloseDiagnostic = {};
  if (typeof value.opened === 'boolean') clean.opened = value.opened;
  if (typeof value.wasClean === 'boolean') clean.wasClean = value.wasClean;
  if (typeof value.reason === 'string' && socketCloseReasons.has(value.reason)) clean.reason = value.reason as RemoteSocketCloseReason;
  if (typeof value.httpStatus === 'number' && Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599) clean.httpStatus = value.httpStatus;
  if ((clean.httpStatus === 429 || (clean.httpStatus ?? 0) >= 500) && typeof value.retryAfterMs === 'number'
    && Number.isSafeInteger(value.retryAfterMs) && value.retryAfterMs >= 0 && value.retryAfterMs <= Number.MAX_SAFE_INTEGER - Date.now()) {
    clean.retryAfterMs = value.retryAfterMs;
  }
  if (typeof value.requestId === 'string' && uuidPattern.test(value.requestId)) clean.requestId = value.requestId;
  const systemCode = remoteTransportSystemCode(value.systemCode);
  if (systemCode) clean.systemCode = systemCode;
  return Object.keys(clean).length ? clean : undefined;
}
export interface RemoteSocket {
  readonly readyState: number;
  readonly closeDiagnostic?: RemoteSocketCloseDiagnostic;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: any) => void): void;
}

/** Finite local error identities; never serialize an arbitrary child error message. */
export const RemoteNetworkFailure = {
  AdmissionBusy: 'REMOTE_NETWORK_ADMISSION_BUSY', Busy: 'REMOTE_NETWORK_BUSY',
  Cancelled: 'REMOTE_NETWORK_CANCELLED', IpcFailed: 'REMOTE_NETWORK_IPC_FAILED',
  RequestFailed: 'REMOTE_NETWORK_REQUEST_FAILED', Failed: 'REMOTE_NETWORK_FAILED',
  RequestInvalid: 'REMOTE_NETWORK_REQUEST_INVALID', RequestBudget: 'REMOTE_NETWORK_REQUEST_BUDGET',
  ResponseInvalid: 'REMOTE_NETWORK_RESPONSE_INVALID', ResponseBudget: 'REMOTE_NETWORK_RESPONSE_BUDGET',
  WorkerExit: 'REMOTE_NETWORK_WORKER_EXIT', WorkerUnavailable: 'REMOTE_NETWORK_WORKER_UNAVAILABLE',
  RestartBudget: 'REMOTE_NETWORK_RESTART_BUDGET', SocketNotReady: 'REMOTE_NETWORK_SOCKET_NOT_READY',
} as const;
export type RemoteNetworkFailure = typeof RemoteNetworkFailure[keyof typeof RemoteNetworkFailure];
export const RemoteNetworkLane = { Control: 'control', Live: 'live', Background: 'background' } as const;
export type RemoteNetworkLane = typeof RemoteNetworkLane[keyof typeof RemoteNetworkLane];
export const remoteNetworkCapacities = { control: 3, live: 2, background: 1 } as const;
/** Only immutable input asset downloads use binary IPC; errors keep the JSON response contract. */
export function remoteNetworkBinaryDownload(url: string, method = 'GET'): boolean {
  const parsed = new URL(url);
  return parsed.protocol === 'https:' && method.toUpperCase() === 'GET'
    && /^\/api\/remote\/v1\/input-assets\/[A-Za-z0-9_-]{1,64}\/content$/u.test(parsed.pathname);
}
/** Keep the supervisor and worker on the same physical admission policy. */
export function remoteNetworkRequestLane(url: string, method = 'GET'): RemoteNetworkLane {
  const path = new URL(url).pathname;
  if (path === '/api/remote/v1/automation-history/follow-up') return RemoteNetworkLane.Control;
  if (path === '/api/remote/v1/automation-history') return RemoteNetworkLane.Background;
  if (remoteNetworkBinaryDownload(url, method) || remoteNetworkUploadBytes(url, method)) return RemoteNetworkLane.Background;
  // A download must never occupy the permit needed to renew its preparation lease or report its result.
  if (method.toUpperCase() === 'POST' && /^\/api\/remote\/v1\/input-preparations\/[^/]+\/(?:renew|result)$/u.test(path)) return RemoteNetworkLane.Control;
  if (method.toUpperCase() === 'GET' && /^\/api\/remote\/v[12]\/devices\/[^/]+\/input-preparations$/u.test(path)) return RemoteNetworkLane.Background;
  if (method.toUpperCase() === 'GET' && /^\/api\/remote\/v4\/devices\/[^/]+\/sync-repair-candidates$/u.test(path)) return RemoteNetworkLane.Background;
  const receipt = method.toUpperCase() === 'GET' && (/^\/api\/remote\/v3\/sync\/(?:state|(?:recoveries|live-projections|mode-activations)\/[^/]+)$/u.test(path)
    || /^\/api\/remote\/v1\/sync\/imports\/[^/]+$/u.test(path));
  const abort = /^\/api\/remote\/(?:v3\/sync\/recoveries|v1\/sync\/imports)\/[^/]+\/abort$/u.test(path);
  const control = receipt || abort || /\/(?:control|commands|connection-tickets|capabilities|mode-activations|device-connections|device-connection-operations)(?:\/|$)/u.test(path)
    || /\/devices\/(?:register|connections|[^/]+\/connection\/(?:remove|resume))(?:\/|$)/u.test(path);
  if (control) return RemoteNetworkLane.Control;
  return /\/(?:live-projections|sessions|devices)(?:\/|$)/u.test(path) && !/\/(?:files|contents)\//u.test(path)
    ? RemoteNetworkLane.Live : RemoteNetworkLane.Background;
}
export function remoteNetworkFailureValue(value: unknown): RemoteNetworkFailure | null {
  return typeof value === 'string' && Object.values(RemoteNetworkFailure).some(code => code === value) ? value as RemoteNetworkFailure : null;
}
