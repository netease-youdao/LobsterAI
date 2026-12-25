import crypto from 'crypto';
import { net } from 'electron';
import { EventEmitter } from 'events';
import http from 'http';
import { Readable } from 'stream';

import { isLobsterAIQuotaExhaustedError } from '../../common/coworkErrorClassify';
import {
  AuthRefreshOutcome,
  AuthRefreshReason,
  type AuthRefreshReason as AuthRefreshReasonValue,
  type AuthTokenRefreshResult,
} from '../../shared/auth/constants';
import {
  formatLlmTraceparent,
  isValidLlmTraceId,
  LLM_TRACEPARENT_HEADER,
  LOBSTER_SERVER_TRACE_ID_HEADER,
  NATIVE_RUN_LLM_TRACE_PROXY_PATH,
  parseLlmTraceparent,
} from '../../shared/cowork/llmTurnUsage';
import { DSH_INSTANCE_HEADER } from '../../shared/dshEngine/analytics';
import {
  DshHostIpcRoutePrefix,
  LOBSTER_HOST_IPC_HOSTNAME,
} from '../../shared/dshEngine/hostConstants';
import { EnterpriseApiErrorCode } from '../../shared/enterpriseAccount/constants';
import { OpenClawProviderId, ProviderName } from '../../shared/providers/constants';
import {
  LOBSTERAI_CLIENT_CAPABILITIES,
  LOBSTERAI_CLIENT_CAPABILITIES_HEADER,
  LOBSTERAI_CLIENT_VERSION_HEADER,
} from '../../shared/providers/modelRuntimeProfiles';
import type { EnterpriseAuthSessionSnapshot } from '../enterpriseAccount/membershipRevocation';
import { createLlmSpanId, createLlmTraceId } from './llmTrace';
import { clearLlmUsageContexts, getLlmUsageContext, getLlmUsageHeaders, LlmUsageHeader } from './llmUsageContext';
import { listenOnLoopback } from './loopbackListen';
import { type ModelNetworkRecovery, ModelNetworkRecoveryTimeout } from './modelNetworkRecovery';
import {
  clearNativeRunTurnUsage,
  type NativeRunLlmTraceReport,
  recordNativeRunLlmTrace,
} from './nativeRunTurnUsage';
import {
  extractPromptUsage,
  fingerprintPromptRequest,
  formatPromptPrefixObservation,
  isRoutinePromptPrefixObservation,
  mergePromptUsage,
  type PromptPrefixObservation,
  PromptPrefixTracker,
  type PromptUsage,
  resolvePromptAnchorKey,
} from './promptPrefixDiagnostics';

const PROXY_BIND_HOST = '127.0.0.1';
const DSH_EXTERNAL_SESSION_HEADER = 'x-lobsterai-dsh-session';
const LOBSTER_SESSION_HEADER = 'x-lobsterai-session';
const EXTERNAL_USER_MESSAGE_HEADER = 'x-lobsterai-external-user-message';
// Header names OpenAI-, Anthropic- and Google-style clients use for the provider key.
const INBOUND_API_KEY_HEADERS = ['x-api-key', 'x-goog-api-key', 'api-key'] as const;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', LOBSTER_HOST_IPC_HOSTNAME]);
const UNAUTHORIZED_WARN_INTERVAL_MS = 60_000;
const RECENT_QUOTA_ERROR_TTL_MS = 30_000;
const MAX_PROXY_SSE_SCAN_BUFFER_CHARS = 1_048_576;
const GEMINI_FALLBACK_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
const MAX_TRACE_STATS_ENTRIES = 500;
const PROXY_UPSTREAM_ERROR_MESSAGE = 'Token proxy upstream error';
const PROXY_UPSTREAM_NETWORK_ERROR_TYPE = 'upstream_network_error';
// Reserved for the local IPC transport. Never accept this marker from an upstream.
const PROXY_ERROR_HEADER = 'x-lobsterai-proxy-error';
// Electron net.fetch rejects with Chromium's net error name, e.g. "net::ERR_HTTP2_PING_FAILED".
const CHROMIUM_NET_ERROR_PATTERN = /\bnet::(ERR_[A-Z0-9_]+)\b/;
// Chat-style model requests whose prompt prefix is compared for cache diagnostics.
const PROMPT_PREFIX_PATH_PATTERN = /\/(chat\/completions|messages)$/;
const LOBSTER_SCOPED_PROVIDER_IDS: ReadonlySet<string> = new Set([
  OpenClawProviderId.Lobster,
  'lobsterai',
  ProviderName.LobsteraiServer,
  'youdao',
]);
const OAUTH_SCOPED_PROVIDER_IDS: ReadonlySet<string> = new Set([
  ProviderName.Copilot,
  'lobsterai-copilot',
  'copilot',
  OpenClawProviderId.OpenAICodex,
  'xai-oauth',
]);

let proxyServer: http.Server | null = null;
let proxyPort: number | null = null;
let gatewayConfigured = false;
let recentQuotaError: OpenClawTokenProxyQuotaError | null = null;
const traceStatsById = new Map<string, OpenClawTokenProxyTraceStats>();
const promptPrefixTracker = new PromptPrefixTracker();

// Injected dependencies
let tokenGetter: (() => { accessToken: string; refreshToken: string } | null) | null = null;
let tokenRefresher: (
  (reason: AuthRefreshReasonValue) => Promise<AuthTokenRefreshResult>
) | null = null;
let serverBaseUrlGetter: (() => string) | null = null;
let accountContextHeadersGetter: (() => Record<string, string>) | null = null;
let sessionKeyGetter: (() => string | null) | null = null;
let networkRecovery: ModelNetworkRecovery | undefined;
let clientVersionGetter: (() => string) | null = null;
let enterpriseAuthSessionSnapshotGetter: (() => EnterpriseAuthSessionSnapshot | null) | null = null;
let enterpriseMembershipRevokedHandler: (
  (event: OpenClawTokenProxyMembershipRevocationEvent) => void
) | null = null;
let inboundAuthTokenGetter: (() => string | null) | null = null;
export interface ResolvedOAuthUpstreamTarget {
  baseUrl: string;
  headers: Record<string, string>;
  /**
   * Optional single-retry auth refresher (e.g. GitHub Copilot short-lived token
   * refresh on 401/403) so providers do not need a second loopback hop.
   */
  refreshOnAuthFailure?: () => Promise<Omit<ResolvedOAuthUpstreamTarget, 'refreshOnAuthFailure'> | null>;
}

let oauthProviderUpstreamResolver: ((
  providerId: string,
) => Promise<ResolvedOAuthUpstreamTarget | null> | ResolvedOAuthUpstreamTarget | null) | null = null;
let lastUnauthorizedWarnAt = 0;
let requestFinishedHandler: OpenClawTokenProxyConfig['onRequestFinished'];
let serverRequestFinishedHandler: OpenClawTokenProxyConfig['onServerRequestFinished'];
let requestObserver: OpenClawTokenProxyConfig['observeRequest'];

export interface ProxyRequestObservation {
  traceId: string;
  spanId: string;
  path: string;
  method: string;
  model: unknown;
  dshInstanceId: string | string[] | undefined;
}

export interface ProxyRequestResult {
  outcome: ProxyRequestOutcomeValue;
  status: number | null;
  serverTraceId: string | null;
  durationMs: number;
}

export type OpenClawTokenProxyMembershipRevocationEvent = {
  code: number;
  requestSession: EnterpriseAuthSessionSnapshot;
};

export type OpenClawTokenProxyConfig = {
  getAuthTokens: () => { accessToken: string; refreshToken: string } | null;
  refreshToken: (reason: AuthRefreshReasonValue) => Promise<AuthTokenRefreshResult>;
  getServerBaseUrl: () => string;
  getAccountContextHeaders?: () => Record<string, string>;
  getSessionKey?: () => string | null;
  networkRecovery?: ModelNetworkRecovery;
  onRequestFinished?: (origin: { traceId: string; sessionId: string; owner: string }) => void;
  /** Lightweight notification whenever a LobsterAI server request finishes for the active account. */
  onServerRequestFinished?: (info: { owner: string; completed: boolean; status: number | null }) => void;
  /** Optional observation, including generated traces without a Cowork turn. */
  observeRequest?: (request: ProxyRequestObservation) => ((result: ProxyRequestResult) => void) | undefined;
  getClientVersion: () => string;
  getEnterpriseAuthSessionSnapshot?: () => EnterpriseAuthSessionSnapshot | null;
  onEnterpriseMembershipRevoked?: (
    event: OpenClawTokenProxyMembershipRevocationEvent
  ) => void;
  /** Port from the previous launch; an ephemeral port is used when it is taken. */
  preferredPort?: number | null;
  /** Shared secret that OpenClaw and dsh send as the provider API key. */
  getInboundAuthToken?: () => string | null;
  /** Optional upstream resolver for `/v1/<providerId>/*` OAuth providers (Codex, Copilot, xAI). */
  resolveOAuthProviderUpstream?: (
    providerId: string,
  ) => Promise<ResolvedOAuthUpstreamTarget | null> | ResolvedOAuthUpstreamTarget | null;
};

type OpenClawTokenProxyQuotaError = {
  message: string;
  code?: string | number;
  capturedAt: number;
};

/** Model requests the proxy forwarded for one client trace (one Cowork turn). */
export type OpenClawTokenProxyTraceStats = {
  requests: number;
  /** Responses that ended with a terminal success packet or a 2xx body. */
  completed: number;
  /** Completed requests expected to produce a server ledger row (excludes zero-token completions). */
  completedBilled: number;
  failed: number;
  /** Failed requests that never entered server billing (network errors, non-2xx HTTP, pre-header close). */
  unbilledFailed: number;
  lastSeenAt: number;
};

/**
 * One forwarded model request. traceId/spanId come from OpenClaw's traceparent
 * (the turn's trace when the turn was started with one) and are forwarded to
 * lobsterai-server, which echoes its own trace id back for log correlation.
 */
type ProxyRequestTrace = {
  traceId: string;
  spanId: string;
  traceparent: string;
  generated: boolean;
  path: string;
  startedAt: number;
  serverTraceId: string | null;
  status: number | null;
  finished: boolean;
  owner?: string | null;
  usageOrigin?: { traceId: string; sessionId: string; owner: string };
  /** Prompt prefix compared with the previous request of the same conversation. */
  promptPrefix?: { key: string; observation: PromptPrefixObservation };
  promptUsage?: PromptUsage;
  /** Whether a response chunk/body reported positive token usage. */
  sawBilledUsage: boolean;
  /** Whether the response payload was inspected for token usage. */
  usageInspected: boolean;
  onObservedFinish?: (result: ProxyRequestResult) => void;
};

const ProxyRequestOutcome = {
  Completed: 'completed',
  UpstreamError: 'upstream_error',
  HttpError: 'http_error',
  UnexpectedEof: 'unexpected_eof',
  TransportError: 'transport_error',
  DownstreamClosed: 'downstream_closed',
  AuthSessionChanged: 'auth_session_changed',
  AuthRefreshUnavailable: 'auth_refresh_unavailable',
  ProxyError: 'proxy_error',
} as const;
type ProxyRequestOutcomeValue = typeof ProxyRequestOutcome[keyof typeof ProxyRequestOutcome];

let proxyStartPromise: Promise<{ port: number }> | null = null;

function applyGatewayConfig(config: OpenClawTokenProxyConfig): void {
  tokenGetter = config.getAuthTokens;
  tokenRefresher = config.refreshToken;
  serverBaseUrlGetter = config.getServerBaseUrl;
  accountContextHeadersGetter = config.getAccountContextHeaders ?? null;
  sessionKeyGetter = config.getSessionKey ?? null;
  networkRecovery = config.networkRecovery;
  requestFinishedHandler = config.onRequestFinished;
  serverRequestFinishedHandler = config.onServerRequestFinished;
  requestObserver = config.observeRequest;
  clientVersionGetter = config.getClientVersion;
  enterpriseAuthSessionSnapshotGetter = config.getEnterpriseAuthSessionSnapshot ?? null;
  enterpriseMembershipRevokedHandler = config.onEnterpriseMembershipRevoked ?? null;
  inboundAuthTokenGetter = config.getInboundAuthToken ?? null;
  oauthProviderUpstreamResolver = config.resolveOAuthProviderUpstream ?? null;
  gatewayConfigured = true;
}

/**
 * Configure the model gateway handlers without binding a dedicated TCP port.
 * Used when mounted on `LobsterHostIpcServer` (`/llm/*`) and for in-process
 * one-shot dispatch.
 */
export function configureModelGateway(config: OpenClawTokenProxyConfig): void {
  applyGatewayConfig(config);
}

export function isModelGatewayConfigured(): boolean {
  return gatewayConfigured;
}

export function startOpenClawTokenProxy(config: OpenClawTokenProxyConfig): Promise<{ port: number }> {
  applyGatewayConfig(config);

  if (proxyServer && proxyPort) return Promise.resolve({ port: proxyPort });
  if (proxyStartPromise) return proxyStartPromise;
  proxyStartPromise = (async () => {
    const server = http.createServer(handleRequest);
    try {
      const { port, reused } = await listenOnLoopback(server, PROXY_BIND_HOST, config.preferredPort);
      server.on('error', (err) => {
        console.error('[OpenClawTokenProxy] server error:', err);
      });
      proxyPort = port;
      proxyServer = server;
      console.log(`[OpenClawTokenProxy] started on ${PROXY_BIND_HOST}:${port}${reused ? ' (reused port)' : ''}`);
      return { port };
    } catch (error) {
      console.error('[OpenClawTokenProxy] server error:', error);
      server.close();
      throw error;
    }
  })().finally(() => {
    proxyStartPromise = null;
  });
  return proxyStartPromise;
}

export function stopOpenClawTokenProxy(): void {
  if (proxyServer) {
    proxyServer.close();
    console.log('[OpenClawTokenProxy] stopped');
  }
  proxyServer = null;
  proxyPort = null;
  gatewayConfigured = false;
  recentQuotaError = null;
  traceStatsById.clear();
  promptPrefixTracker.clear();
  clearLlmUsageContexts();
  clearNativeRunTurnUsage();
  tokenGetter = null;
  tokenRefresher = null;
  serverBaseUrlGetter = null;
  accountContextHeadersGetter = null;
  sessionKeyGetter = null;
  networkRecovery = undefined;
  requestFinishedHandler = undefined;
  serverRequestFinishedHandler = undefined;
  requestObserver = undefined;
  clientVersionGetter = null;
  enterpriseAuthSessionSnapshotGetter = null;
  enterpriseMembershipRevokedHandler = null;
  inboundAuthTokenGetter = null;
  oauthProviderUpstreamResolver = null;
}

export function getOpenClawTokenProxyPort(): number | null {
  return proxyPort;
}

export function getOpenClawTokenProxyTraceStats(traceId: string): OpenClawTokenProxyTraceStats | null {
  const stats = traceStatsById.get(traceId);
  return stats ? { ...stats } : null;
}

function createProxyRequestTrace(
  traceparentHeader: string | string[] | undefined,
  path: string,
  now = Date.now(),
): ProxyRequestTrace {
  const parsed = parseLlmTraceparent(Array.isArray(traceparentHeader) ? traceparentHeader[0] : traceparentHeader);
  // Requests outside a traced run still get ids so client and server logs match.
  const traceId = parsed?.traceId ?? createLlmTraceId();
  const spanId = parsed?.spanId ?? createLlmSpanId();
  return {
    traceId,
    spanId,
    traceparent: formatLlmTraceparent(traceId, spanId),
    generated: !parsed,
    path,
    startedAt: now,
    serverTraceId: null,
    status: null,
    finished: false,
    sawBilledUsage: false,
    usageInspected: false,
  };
}

// Entries are re-inserted on every request, so map order is least recently used first.
function pruneTraceStats(): void {
  for (const traceId of traceStatsById.keys()) {
    if (traceStatsById.size <= MAX_TRACE_STATS_ENTRIES) return;
    traceStatsById.delete(traceId);
  }
}

function recordProxyRequestStarted(trace: ProxyRequestTrace, bodyBytes: number): void {
  if (!trace.generated && isValidLlmTraceId(trace.traceId)) {
    const stats = traceStatsById.get(trace.traceId) ?? {
      requests: 0,
      completed: 0,
      completedBilled: 0,
      failed: 0,
      unbilledFailed: 0,
      lastSeenAt: 0,
    };
    stats.requests += 1;
    stats.lastSeenAt = trace.startedAt;
    traceStatsById.delete(trace.traceId);
    traceStatsById.set(trace.traceId, stats);
    pruneTraceStats();
  }
  console.debug(
    `[OpenClawTokenProxy] LLM request started trace=${trace.traceId} span=${trace.spanId}`
    + `${trace.generated ? ' traceSource=generated' : ''} path=${trace.path} bytes=${bodyBytes}`,
  );
}

function isUnbilledProxyFailure(trace: ProxyRequestTrace, outcome: ProxyRequestOutcomeValue): boolean {
  switch (outcome) {
    case ProxyRequestOutcome.ProxyError:
    case ProxyRequestOutcome.HttpError:
    case ProxyRequestOutcome.AuthSessionChanged:
    case ProxyRequestOutcome.AuthRefreshUnavailable:
      return true;
    case ProxyRequestOutcome.DownstreamClosed:
      return trace.status === null && trace.serverTraceId === null;
    default:
      return false;
  }
}

function isCompletedBilledRequest(trace: ProxyRequestTrace): boolean {
  // lobsterai-server skips api_call_logs on Protocol 1 when a completion reports zero tokens.
  if (trace.usageInspected && trace.serverTraceId !== null && !trace.sawBilledUsage) {
    return false;
  }
  return true;
}

function serverTraceForLog(id: string | null): string {
  if (!id) return 'none';
  return /^(?:[a-f\d]{8,64}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.test(id) ? id : 'other';
}

function finishProxyRequest(
  trace: ProxyRequestTrace | undefined,
  outcome: ProxyRequestOutcomeValue,
  detail = '',
  now = Date.now(),
): void {
  if (!trace || trace.finished) return;
  trace.finished = true;
  const completed = outcome === ProxyRequestOutcome.Completed;
  const stats = trace.generated ? undefined : traceStatsById.get(trace.traceId);
  if (stats) {
    if (completed) {
      stats.completed += 1;
      if (isCompletedBilledRequest(trace)) {
        stats.completedBilled += 1;
      }
    } else {
      stats.failed += 1;
      if (isUnbilledProxyFailure(trace, outcome)) {
        stats.unbilledFailed += 1;
      }
    }
    stats.lastSeenAt = now;
  }
  const message = `[OpenClawTokenProxy] LLM request finished trace=${trace.traceId} span=${trace.spanId}`
    + ` serverTrace=${serverTraceForLog(trace.serverTraceId)} status=${trace.status ?? 'none'} outcome=${outcome}`
    + `${detail ? ` ${detail}` : ''} durationMs=${Math.max(0, now - trace.startedAt)}`;
  if (completed) {
    console.log(message);
  } else {
    console.warn(message);
  }
  logPromptPrefixObservation(trace);
  try {
    trace.onObservedFinish?.({
      outcome,
      status: trace.status,
      serverTraceId: trace.serverTraceId,
      durationMs: Math.max(0, now - trace.startedAt),
    });
  } catch {
    console.debug('[OpenClawTokenProxy] Request completion observation skipped');
  }
  // Capture attribution at admission, never from the latest turn/account at completion.
  if (trace.usageOrigin && trace.usageOrigin.owner === sessionKeyGetter?.()) {
    try {
      requestFinishedHandler?.(trace.usageOrigin);
    } catch (error) {
      console.warn('[OpenClawTokenProxy] failed to refresh completed request usage.', error);
    }
  }
  const mayHaveChargedCredits = completed
    || (trace.status !== null && trace.status >= 200 && trace.status < 300);
  if (mayHaveChargedCredits && trace.owner && trace.owner === sessionKeyGetter?.()) {
    try {
      serverRequestFinishedHandler?.({
        owner: trace.owner,
        completed,
        status: trace.status,
      });
    } catch (error) {
      console.warn('[OpenClawTokenProxy] failed to notify credits activity.', error);
    }
  }
}

function parseJsonBody(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** Fingerprints a chat request and compares it with the conversation's previous request. Log-only. */
function observePromptPrefix(trace: ProxyRequestTrace, body: unknown, bodyBytes: number, requestModel: unknown): void {
  if (!PROMPT_PREFIX_PATH_PATTERN.test(trace.path)) return;
  try {
    const fingerprint = fingerprintPromptRequest(body, bodyBytes);
    if (!fingerprint) return;
    const sessionId = getLlmUsageHeaders(trace.traceparent, requestModel, sessionKeyGetter?.())[LlmUsageHeader.Session];
    // Native runs (IM, cron, heartbeat) carry no Cowork session id; their first message anchors them.
    const key = sessionId ? `session:${sessionId}` : `anchor:${resolvePromptAnchorKey(fingerprint)}`;
    trace.promptPrefix = {
      key,
      observation: promptPrefixTracker.observe(key, trace.traceId, fingerprint, trace.startedAt),
    };
  } catch (error) {
    console.debug('[OpenClawTokenProxy] prompt prefix diagnostic skipped:', error);
  }
}

const POSITIVE_USAGE_TOKEN_FIELDS = [
  'prompt_tokens',
  'input_tokens',
  'output_tokens',
  'completion_tokens',
  'total_tokens',
  'cache_creation_input_tokens',
  'cache_read_input_tokens',
] as const;

function hasPositiveTokenUsage(parsed: unknown): boolean {
  if (!isRecord(parsed)) return false;
  const usage = isRecord(parsed.usage)
    ? parsed.usage
    : isRecord(parsed.message) && isRecord(parsed.message.usage)
      ? parsed.message.usage
      : isRecord(parsed.response) && isRecord(parsed.response.usage)
        ? parsed.response.usage
        : null;
  if (!usage) return false;
  return POSITIVE_USAGE_TOKEN_FIELDS.some(field => {
    const value = usage[field];
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  });
}

function recordPromptUsageFromPayload(trace: ProxyRequestTrace | undefined, payload: string): void {
  if (!trace) return;
  trace.usageInspected = true;
  if (!payload.includes('"usage"')) return;
  try {
    const parsed = JSON.parse(payload) as unknown;
    if (hasPositiveTokenUsage(parsed)) {
      trace.sawBilledUsage = true;
    }
    if (!trace.promptPrefix) return;
    const usage = extractPromptUsage(parsed);
    if (usage) trace.promptUsage = mergePromptUsage(trace.promptUsage, usage);
  } catch {
    // Non-JSON packets carry no usage.
  }
}

function logPromptPrefixObservation(trace: ProxyRequestTrace): void {
  if (!trace.promptPrefix) return;
  const { key, observation } = trace.promptPrefix;
  const message = `[OpenClawTokenProxy] prompt prefix trace=${trace.traceId} span=${trace.spanId} key=${key} `
    + formatPromptPrefixObservation(observation, trace.promptUsage);
  if (isRoutinePromptPrefixObservation(observation)) {
    console.debug(message);
  } else {
    console.log(message);
  }
}

export function consumeRecentOpenClawTokenProxyQuotaError(
  now = Date.now(),
): OpenClawTokenProxyQuotaError | null {
  const error = recentQuotaError;
  recentQuotaError = null;
  if (!error) {
    return null;
  }
  if (now - error.capturedAt > RECENT_QUOTA_ERROR_TTL_MS) {
    return null;
  }
  return error;
}

function collectRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Records an IM/cron run's trace; it is answered locally and never forwarded. */
async function handleNativeRunLlmTraceReport(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  let report: NativeRunLlmTraceReport | null = null;
  try {
    const parsed: unknown = JSON.parse((await collectRequestBody(req)).toString('utf8'));
    report = parsed && typeof parsed === 'object' ? parsed as NativeRunLlmTraceReport : null;
  } catch {
    report = null;
  }
  if (!report) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid native run trace report' }));
    return;
  }
  // A causal heartbeat retains its root trace. Restore its original context
  // before the native reporter can register a generic heartbeat conversation.
  if (typeof report.traceId === 'string') getLlmUsageContext(report.traceId, sessionKeyGetter?.());
  if (recordNativeRunLlmTrace(report, Date.now(), sessionKeyGetter?.() ?? undefined)) {
    console.debug(
      `[OpenClawTokenProxy] native run ${String(report.runId)} uses trace=${String(report.traceId)}`
      + ` model=${String(report.model ?? 'unknown')} virtualModel=${String(report.virtualModelId ?? 'none')}`,
    );
  }
  res.writeHead(204);
  res.end();
}

function shouldRefreshLobsterAIToken(status: number): boolean {
  return status === 401;
}

function isTemporaryAuthRefreshFailure(result: AuthTokenRefreshResult): boolean {
  return result.outcome === AuthRefreshOutcome.TransientFailure;
}

function writeTemporaryAuthRefreshFailure(res: http.ServerResponse): void {
  res.writeHead(503, {
    'Content-Type': 'application/json',
    'Retry-After': '1',
  });
  res.end(JSON.stringify({
    error: {
      message: 'Login verification is temporarily unavailable. Please retry.',
      type: 'service_unavailable',
      code: 'auth_refresh_temporarily_unavailable',
    },
  }));
}

function isProxySessionKeyCurrent(
  expectedSessionKey: string | null,
  getCurrentSessionKey: (() => string | null) | null,
): boolean {
  return getCurrentSessionKey === null || getCurrentSessionKey() === expectedSessionKey;
}

function writeAuthSessionChanged(res: http.ServerResponse): void {
  res.writeHead(409, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: {
      message: 'The authenticated account changed while the request was running.',
      type: 'authentication_error',
      code: 'auth_session_changed',
    },
  }));
}

/** Rejects DNS-rebinding requests that reach the loopback socket under a foreign host name. */
function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  const hostname = host.startsWith('[')
    ? host.slice(1, host.indexOf(']'))
    : host.split(':')[0];
  return LOOPBACK_HOSTNAMES.has(hostname.toLowerCase());
}

function extractInboundProxyTokens(headers: http.IncomingHttpHeaders): string[] {
  const tokens: string[] = [];
  const bearer = /^Bearer\s+(\S+)\s*$/i.exec(headers.authorization ?? '');
  if (bearer) tokens.push(bearer[1]);
  for (const name of INBOUND_API_KEY_HEADERS) {
    const value = headers[name];
    if (typeof value === 'string' && value.trim()) tokens.push(value.trim());
  }
  return tokens;
}

/** Only callers holding the proxy token may spend the signed-in account. */
function isInboundRequestAuthorized(headers: http.IncomingHttpHeaders, expectedToken: string | null): boolean {
  if (!expectedToken) return true;
  const expected = Buffer.from(expectedToken);
  return extractInboundProxyTokens(headers).some(token => {
    const candidate = Buffer.from(token);
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  });
}

function rejectInboundRequest(req: http.IncomingMessage, res: http.ServerResponse, status: 401 | 403, code: string): void {
  const now = Date.now();
  if (now - lastUnauthorizedWarnAt >= UNAUTHORIZED_WARN_INTERVAL_MS) {
    lastUnauthorizedWarnAt = now;
    const presented = [
      ...(req.headers.authorization ? ['authorization'] : []),
      ...INBOUND_API_KEY_HEADERS.filter(name => req.headers[name]),
    ];
    const pathname = (req.url ?? '/').split('?')[0];
    console.warn(`[OpenClawTokenProxy] rejected ${req.method ?? 'GET'} ${pathname}: ${code} (auth headers: ${presented.join(',') || 'none'})`);
  }
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: {
      message: status === 403 ? 'Requests must target the loopback proxy address.' : 'Unauthorized: invalid or missing proxy token.',
      type: 'authentication_error',
      code,
    },
  }));
}

/**
 * Normalize the path suffix after `/v1/<lobsterai-plan-alias>` before forwarding
 * to `/api/proxy/*`. OpenAI clients request `/v1/<alias>/chat/completions`
 * (`restPath = '/chat/completions'`), whereas Anthropic SDK clients append
 * `/v1/messages` themselves (`restPath = '/v1/messages'`). Avoid doubling `/v1`.
 */
function normalizeScopedLobsterPlanPath(restPath: string): string {
  if (restPath === '/v1' || restPath.startsWith('/v1/') || restPath.startsWith('/v1?')) {
    return restPath;
  }
  return `/v1${restPath}`;
}

function stripLlmRoutePrefix(rawUrl: string): string {
  const prefix = DshHostIpcRoutePrefix.Llm;
  if (rawUrl === prefix) return '/';
  if (rawUrl.startsWith(`${prefix}/`)) return rawUrl.slice(prefix.length);
  if (rawUrl.startsWith(`${prefix}?`)) return `/${rawUrl.slice(prefix.length)}`;
  return rawUrl;
}

/**
 * HTTP request entrypoint mounted on `LobsterHostIpcServer` (`/llm/*`).
 * Normalizes the `/llm` prefix so all existing `/v1/*` and `/v1beta/*` paths
 * flow through the exact gateway pipeline.
 */
export async function handleModelGatewayHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  if (req.url) {
    req.url = stripLlmRoutePrefix(req.url);
  }
  await handleRequest(req, res);
}

/**
 * Dispatch a gateway request directly inside the Electron main process without
 * touching any TCP socket or OS IPC pipe. Used by in-process consumers such as
 * Desktop Companion QuickAnswer and AgentDraftGenerator.
 */
export async function dispatchModelGatewayRequest(
  rawUrl: string,
  init: RequestInit = {},
): Promise<Response> {
  const signal = init.signal ?? undefined;
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  }

  const parsed = new URL(rawUrl, `http://${LOBSTER_HOST_IPC_HOSTNAME}`);
  const normalizedUrl = stripLlmRoutePrefix(`${parsed.pathname}${parsed.search}`);
  const headers: http.IncomingHttpHeaders = {
    host: parsed.host || LOBSTER_HOST_IPC_HOSTNAME,
  };
  if (init.headers) {
    new Headers(init.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
  }

  let bodyBytes: Buffer = Buffer.alloc(0);
  if (init.body !== undefined && init.body !== null) {
    if (typeof init.body === 'string') {
      bodyBytes = Buffer.from(init.body, 'utf8');
    } else if (init.body instanceof Uint8Array) {
      bodyBytes = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength);
    } else if (init.body instanceof ArrayBuffer) {
      bodyBytes = Buffer.from(init.body);
    } else {
      bodyBytes = Buffer.from(await new Response(init.body).arrayBuffer());
    }
  }

  const syntheticReq = Readable.from(bodyBytes.length > 0 ? [bodyBytes] : []) as unknown as http.IncomingMessage;
  syntheticReq.method = (init.method ?? 'POST').toUpperCase();
  syntheticReq.url = normalizedUrl;
  syntheticReq.headers = headers;

  return new Promise<Response>((resolveResponse, rejectResponse) => {
    let responseResolved = false;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const pendingChunks: Uint8Array[] = [];
    let streamEnded = false;
    let streamErrored: Error | null = null;

    const emitter = new EventEmitter();
    const resHeaders = new Headers();
    let statusCode = 200;
    let headersSent = false;
    let writableEnded = false;
    let writableFinished = false;
    let destroyed = false;

    const enqueueChunk = (chunk: Buffer | Uint8Array | string) => {
      const bytes = typeof chunk === 'string'
        ? new TextEncoder().encode(chunk)
        : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      if (bytes.byteLength === 0) return;
      if (streamController) {
        try {
          streamController.enqueue(bytes);
        } catch {
          // Stream was cancelled by consumer.
        }
      } else {
        pendingChunks.push(bytes);
      }
    };

    const closeStream = () => {
      if (streamEnded) return;
      streamEnded = true;
      if (streamController) {
        try {
          streamController.close();
        } catch {
          // Already closed or cancelled.
        }
      }
    };

    const errorStream = (err: Error) => {
      if (streamEnded || streamErrored) return;
      streamErrored = err;
      if (streamController) {
        try {
          streamController.error(err);
        } catch {
          // Already errored or cancelled.
        }
      }
    };

    const publishResponse = () => {
      if (responseResolved) return;
      responseResolved = true;
      headersSent = true;
      const isNullBody = statusCode === 101 || statusCode === 204 || statusCode === 205 || statusCode === 304;
      const body = isNullBody
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              for (const chunk of pendingChunks.splice(0)) {
                controller.enqueue(chunk);
              }
              if (streamErrored) {
                controller.error(streamErrored);
              } else if (streamEnded) {
                controller.close();
              }
            },
            cancel() {
              destroyed = true;
              emitter.emit('close');
            },
          });
      resolveResponse(new Response(body, { status: statusCode, headers: resHeaders }));
    };

    const onAbort = () => {
      destroyed = true;
      emitter.emit('close');
      const abortErr = signal?.reason instanceof Error
        ? signal.reason
        : new DOMException('The operation was aborted.', 'AbortError');
      if (!responseResolved) {
        responseResolved = true;
        rejectResponse(abortErr);
      } else {
        errorStream(abortErr);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const syntheticRes = Object.assign(emitter, {
      get headersSent() { return headersSent; },
      get writableEnded() { return writableEnded; },
      get writableFinished() { return writableFinished; },
      get destroyed() { return destroyed; },
      get statusCode() { return statusCode; },
      set statusCode(code: number) { statusCode = code; },
      setHeader(name: string, value: string | number | readonly string[]) {
        if (Array.isArray(value)) {
          resHeaders.delete(name);
          for (const item of value) resHeaders.append(name, String(item));
        } else {
          resHeaders.set(name, String(value));
        }
      },
      writeHead(code: number, maybeHeaders?: http.OutgoingHttpHeaders | string, maybeHeaders2?: http.OutgoingHttpHeaders) {
        statusCode = code;
        const headerMap = typeof maybeHeaders === 'object' && maybeHeaders !== null
          ? maybeHeaders
          : (typeof maybeHeaders2 === 'object' && maybeHeaders2 !== null ? maybeHeaders2 : undefined);
        if (headerMap) {
          for (const [k, v] of Object.entries(headerMap)) {
            if (v === undefined) continue;
            if (Array.isArray(v)) {
              for (const item of v) resHeaders.append(k, String(item));
            } else {
              resHeaders.set(k, String(v));
            }
          }
        }
        publishResponse();
        return syntheticRes;
      },
      write(chunk: Buffer | Uint8Array | string) {
        if (!headersSent) publishResponse();
        enqueueChunk(chunk);
        return true;
      },
      end(chunk?: Buffer | Uint8Array | string) {
        if (!headersSent) publishResponse();
        if (chunk !== undefined) enqueueChunk(chunk);
        writableEnded = true;
        writableFinished = true;
        closeStream();
        signal?.removeEventListener('abort', onAbort);
        emitter.emit('finish');
        emitter.emit('close');
        return syntheticRes;
      },
      destroy(err?: Error) {
        destroyed = true;
        signal?.removeEventListener('abort', onAbort);
        if (!responseResolved) {
          responseResolved = true;
          rejectResponse(err ?? new Error('Model gateway response destroyed'));
        } else if (err) {
          errorStream(err);
        } else {
          closeStream();
        }
        emitter.emit('close');
        return syntheticRes;
      },
    }) as unknown as http.ServerResponse;

    void handleRequest(syntheticReq, syntheticRes).catch((error) => {
      signal?.removeEventListener('abort', onAbort);
      const err = error instanceof Error ? error : new Error(String(error));
      if (!responseResolved) {
        responseResolved = true;
        rejectResponse(err);
      } else {
        errorStream(err);
      }
    });
  });
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!isLoopbackHostHeader(req.headers.host)) {
    rejectInboundRequest(req, res, 403, 'proxy_host_not_loopback');
    return;
  }
  if (!isInboundRequestAuthorized(req.headers, inboundAuthTokenGetter?.() ?? null)) {
    rejectInboundRequest(req, res, 401, 'invalid_proxy_token');
    return;
  }
  if (req.method === 'POST' && (req.url ?? '').split('?')[0] === NATIVE_RUN_LLM_TRACE_PROXY_PATH) {
    await handleNativeRunLlmTraceReport(req, res);
    return;
  }

  // The client can time out while net.fetch is still waiting for response headers.
  const upstreamController = new AbortController();
  const { signal } = upstreamController;
  res.once('close', () => {
    if (!res.writableFinished) upstreamController.abort();
  });

  let requestTrace: ProxyRequestTrace | undefined;
  const requestSessionKey = sessionKeyGetter?.() ?? null;
  const waitForDispatch = async (): Promise<boolean> => {
    await networkRecovery?.waitUntilReady(signal);
    signal.throwIfAborted();
    if (gatewayConfigured && isProxySessionKeyCurrent(requestSessionKey, sessionKeyGetter)) return true;
    writeAuthSessionChanged(res);
    finishProxyRequest(requestTrace, ProxyRequestOutcome.AuthSessionChanged);
    return false;
  };

  // Handle provider-scoped proxy routes `/v1/<providerId>/*` used by DSH's
  // in-memory provider bridge and Quick Answer one-shot calls. LobsterAI Plan
  // aliases (`lobster`, `lobsterai`, `lobsterai-server`, `youdao`) rewrite to
  // `/v1/*` and continue through the standard LobsterAI Server path;
  // third-party OAuth providers (`github-copilot`, `openai-codex`, `xai-oauth`)
  // forward through `oauthProviderUpstreamResolver`.
  let effectiveReqUrl = req.url ?? '/';
  const scopedMatch = /^\/v1\/([^/?]+)(\/.*)?$/.exec(effectiveReqUrl);
  if (scopedMatch) {
    let providerId: string;
    try {
      providerId = decodeURIComponent(scopedMatch[1]);
    } catch {
      providerId = scopedMatch[1];
    }
    const restPath = scopedMatch[2] || '/';
    if (LOBSTER_SCOPED_PROVIDER_IDS.has(providerId)) {
      effectiveReqUrl = normalizeScopedLobsterPlanPath(restPath);
    } else {
      const upstream = oauthProviderUpstreamResolver
        ? await oauthProviderUpstreamResolver(providerId)
        : null;
      if (signal.aborted) return;
      if (upstream) {
        try {
          const body = await collectRequestBody(req);
          const buildRequestHeaders = (upstreamHeaders: Record<string, string>): Record<string, string> => ({
            'content-type': typeof req.headers['content-type'] === 'string'
              ? req.headers['content-type']
              : 'application/json',
            ...(typeof req.headers.accept === 'string' ? { accept: req.headers.accept } : {}),
            ...(typeof req.headers['openai-beta'] === 'string' ? { 'openai-beta': req.headers['openai-beta'] } : {}),
            ...(typeof req.headers.originator === 'string' ? { originator: req.headers.originator } : {}),
            ...upstreamHeaders,
          });
          const sendOAuthUpstream = async (target: { baseUrl: string; headers: Record<string, string> }) => {
            const targetUrl = `${target.baseUrl.replace(/\/+$/, '')}${restPath}`;
            signal.throwIfAborted();
            return net.fetch(targetUrl, {
              redirect: 'error',
              signal,
              method: req.method || 'POST',
              headers: buildRequestHeaders(target.headers),
              body: body.length > 0 ? new Uint8Array(body) : undefined,
            });
          };
          if (!await waitForDispatch()) return;
          let response = await sendOAuthUpstream(upstream);
          if ((response.status === 401 || response.status === 403) && upstream.refreshOnAuthFailure) {
            let refreshed: ResolvedOAuthUpstreamTarget | null = null;
            try {
              refreshed = await upstream.refreshOnAuthFailure();
            } catch (refreshError) {
              console.warn('[OpenClawTokenProxy] OAuth token refresh retry failed:', refreshError);
            }
            if (signal.aborted) return;
            if (refreshed) {
              void response.body?.cancel().catch(() => {});
              if (!await waitForDispatch()) return;
              response = await sendOAuthUpstream(refreshed);
            }
          }
          const resHeaders: Record<string, string> = {};
          response.headers.forEach((value, key) => {
            const lower = key.toLowerCase();
            if (lower !== PROXY_ERROR_HEADER && lower !== 'content-encoding' && lower !== 'transfer-encoding' && lower !== 'content-length') {
              resHeaders[key] = value;
            }
          });
          res.writeHead(response.status, resHeaders);
          if (response.body) {
            const reader = response.body.getReader();
            res.on('close', () => {
              void reader.cancel().catch(() => {});
            });
            const pump = async (): Promise<void> => {
              const { done, value } = await reader.read();
              if (done || res.destroyed || res.writableEnded) {
                if (!res.destroyed && !res.writableEnded) {
                  res.end();
                }
                return;
              }
              res.write(Buffer.from(value));
              await pump();
            };
            await pump();
          } else {
            res.end();
          }
        } catch (error) {
          if (signal.aborted) return;
          console.warn('[OpenClawTokenProxy] OAuth upstream request failed', proxyNetworkLogCode(error));
          writeUpstreamRequestFailure(res, error);
        }
        return;
      }
      if (OAUTH_SCOPED_PROVIDER_IDS.has(providerId)) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            message: `OAuth provider proxy upstream unavailable for ${providerId}`,
            type: 'service_unavailable',
            code: 'oauth_upstream_unavailable',
          },
        }));
        return;
      }
    }
  }

  try {
    const tokens = tokenGetter?.();
    const serverBaseUrl = serverBaseUrlGetter?.();
    const requestEnterpriseSession = enterpriseAuthSessionSnapshotGetter?.() ?? null;
    const inspectionContext = requestEnterpriseSession && enterpriseMembershipRevokedHandler
      ? {
        requestEnterpriseSession,
        onEnterpriseMembershipRevoked: enterpriseMembershipRevokedHandler,
      }
      : undefined;

    if (!tokens?.accessToken || !serverBaseUrl) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No auth tokens available' }));
      return;
    }

    const body = await collectRequestBody(req);
    requestTrace = createProxyRequestTrace(req.headers[LLM_TRACEPARENT_HEADER], effectiveReqUrl.split('?')[0] ?? '/');
    requestTrace.owner = requestSessionKey;
    const usageContext = requestTrace.generated ? null : getLlmUsageContext(requestTrace.traceId, requestSessionKey);
    if (!isProxySessionKeyCurrent(requestSessionKey, sessionKeyGetter)
      || (usageContext && usageContext.owner !== undefined && usageContext.owner !== requestSessionKey)) {
      writeAuthSessionChanged(res);
      return;
    }
    if (requestSessionKey && !requestTrace.generated) {
      if (usageContext) {
        requestTrace.usageOrigin = { traceId: requestTrace.traceId, sessionId: usageContext.sessionId, owner: requestSessionKey };
      } else {
        const rawCoworkSession = req.headers[LOBSTER_SESSION_HEADER];
        const coworkSessionId = typeof rawCoworkSession === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(rawCoworkSession.trim())
          ? rawCoworkSession.trim()
          : '';
        if (coworkSessionId) {
          requestTrace.usageOrigin = { traceId: requestTrace.traceId, sessionId: coworkSessionId, owner: requestSessionKey };
        }
      }
    }
    recordProxyRequestStarted(requestTrace, body.length);
    const parsedBody = parseJsonBody(body);
    // Invalid/non-JSON bodies are forwarded unchanged and receive no mode label.
    const requestModel = isRecord(parsedBody) ? parsedBody.model : undefined;
    try {
      requestTrace.onObservedFinish = requestObserver?.({
        traceId: requestTrace.traceId,
        spanId: requestTrace.spanId,
        path: requestTrace.path,
        method: req.method || 'POST',
        model: requestModel,
        dshInstanceId: req.headers[DSH_INSTANCE_HEADER],
      });
    } catch {
      console.debug('[OpenClawTokenProxy] Request observation skipped');
    }
    observePromptPrefix(requestTrace, parsedBody, body.length, requestModel);
    const upstreamBody = shouldHydrateGeminiChatCompletionsBody(effectiveReqUrl)
      ? hydrateGeminiChatCompletionsBody(body)
      : body;

    // Build upstream URL: serverBaseUrl + request path
    // DSH sends to /v1/chat/completions (or /v1/lobsterai-server/chat/completions),
    // upstream is /api/proxy/v1/chat/completions
    // Only the two virtual-model resolution routes share this authenticated loopback transport.
    const resolutionPath = /^\/models\/(yd-fast|yd-ultra)\/resolve$/.test(effectiveReqUrl);
    const upstreamPath = resolutionPath ? `/api${effectiveReqUrl}` : `/api/proxy${effectiveReqUrl || '/'}`;
    const upstreamUrl = `${serverBaseUrl}${upstreamPath}`;

    const clientVersion = clientVersionGetter?.() ?? '';
    if (!await waitForDispatch()) return;
    let result = await forwardRequest(
      upstreamUrl,
      req.method || 'POST',
      tokens.accessToken,
      upstreamBody,
      req.headers,
      clientVersion,
      requestTrace.traceparent,
      requestModel,
      signal,
    );
    if (!isProxySessionKeyCurrent(requestSessionKey, sessionKeyGetter)) {
      cancelUpstreamResult(result);
      writeAuthSessionChanged(res);
      finishProxyRequest(requestTrace, ProxyRequestOutcome.AuthSessionChanged);
      return;
    }

    if (shouldRefreshLobsterAIToken(result.status) && tokenRefresher) {
      const latestAccessToken = tokenGetter?.()?.accessToken;
      if (latestAccessToken && latestAccessToken !== tokens.accessToken) {
        if (!await waitForDispatch()) return;
        result = await forwardRequest(
          upstreamUrl,
          req.method || 'POST',
          latestAccessToken,
          upstreamBody,
          req.headers,
          clientVersion,
          requestTrace.traceparent,
          requestModel,
          signal,
        );
        if (!isProxySessionKeyCurrent(requestSessionKey, sessionKeyGetter)) {
          cancelUpstreamResult(result);
          writeAuthSessionChanged(res);
          finishProxyRequest(requestTrace, ProxyRequestOutcome.AuthSessionChanged);
          return;
        }
        if (result.status !== 401) {
          pipeResponse(result, res, inspectionContext, requestTrace);
          return;
        }
      }

      console.log('[OpenClawTokenProxy] received 401, attempting token refresh');
      const refreshResult = await tokenRefresher(AuthRefreshReason.OpenClawProxy);
      signal.throwIfAborted();
      if (!isProxySessionKeyCurrent(requestSessionKey, sessionKeyGetter)) {
        writeAuthSessionChanged(res);
        finishProxyRequest(requestTrace, ProxyRequestOutcome.AuthSessionChanged);
        return;
      }
      if (refreshResult.accessToken) {
        if (!await waitForDispatch()) return;
        const retryResult = await forwardRequest(
          upstreamUrl,
          req.method || 'POST',
          refreshResult.accessToken,
          upstreamBody,
          req.headers,
          clientVersion,
          requestTrace.traceparent,
          requestModel,
          signal,
        );
        if (!isProxySessionKeyCurrent(requestSessionKey, sessionKeyGetter)) {
          cancelUpstreamResult(retryResult);
          writeAuthSessionChanged(res);
          finishProxyRequest(requestTrace, ProxyRequestOutcome.AuthSessionChanged);
          return;
        }
        pipeResponse(retryResult, res, inspectionContext, requestTrace);
        return;
      }
      if (isTemporaryAuthRefreshFailure(refreshResult)) {
        writeTemporaryAuthRefreshFailure(res);
        finishProxyRequest(requestTrace, ProxyRequestOutcome.AuthRefreshUnavailable);
        return;
      }
    }

    pipeResponse(result, res, inspectionContext, requestTrace);
  } catch (err) {
    if (signal.aborted) {
      finishProxyRequest(requestTrace, ProxyRequestOutcome.DownstreamClosed);
      return;
    }
    console.error('[OpenClawTokenProxy] request handling error', proxyNetworkLogCode(err));
    finishProxyRequest(requestTrace, ProxyRequestOutcome.ProxyError);
    writeUpstreamRequestFailure(res, err);
  }
}

function proxyNetworkErrorCode(error: unknown): string | undefined {
  if (error instanceof ModelNetworkRecoveryTimeout) return error.code;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return CHROMIUM_NET_ERROR_PATTERN.exec(message)?.[1];
}

function proxyNetworkLogCode(error: unknown): string {
  if (error instanceof ModelNetworkRecoveryTimeout) return error.code;
  const code = proxyNetworkErrorCode(error);
  return code && /^ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_REFUSED|NAME_NOT_RESOLVED|TIMED_OUT|HTTP2_PING_FAILED|NETWORK_CHANGED|INTERNET_DISCONNECTED|NETWORK_IO_SUSPENDED)$/.test(code)
    ? code : 'other';
}

function writeUpstreamRequestFailure(res: http.ServerResponse, error: unknown): void {
  const networkError = proxyNetworkErrorCode(error);
  networkRecovery?.observeError(networkError);
  if (res.headersSent) {
    abortProxyResponse(res);
    return;
  }
  res.writeHead(502, {
    'Content-Type': 'application/json',
    ...(networkError ? { [PROXY_ERROR_HEADER]: PROXY_UPSTREAM_NETWORK_ERROR_TYPE } : {}),
  });
  res.end(buildUpstreamRequestFailureBody(error));
}

/**
 * Body for a request that failed before upstream response headers arrived.
 * Network failures keep their Chromium error name so the client can tell a
 * broken connection apart from an error returned by the server.
 */
function buildUpstreamRequestFailureBody(error: unknown): string {
  const netErrorName = proxyNetworkErrorCode(error);
  if (!netErrorName) {
    return JSON.stringify({ error: PROXY_UPSTREAM_ERROR_MESSAGE });
  }
  return JSON.stringify({
    error: {
      message: error instanceof ModelNetworkRecoveryTimeout
        ? error.message
        : `LobsterAI proxy upstream request failed: net::${netErrorName}`,
      type: PROXY_UPSTREAM_NETWORK_ERROR_TYPE,
      code: netErrorName,
    },
  });
}

type UpstreamResult = {
  status: number;
  headers: Record<string, string>;
  body: NodeJS.ReadableStream | Buffer;
  isStream: boolean;
};

function cancelUpstreamResult(result: UpstreamResult): void {
  if (Buffer.isBuffer(result.body)) return;
  const body = result.body as NodeJS.ReadableStream & {
    cancel?: (reason?: unknown) => Promise<void>;
    destroy?: () => void;
    destroyed?: boolean;
  };
  try {
    if (typeof body.destroy === 'function' && !body.destroyed) {
      body.destroy();
      return;
    }
    if (typeof body.cancel === 'function') {
      void body.cancel('Authenticated account changed').catch(error => {
        console.debug('[OpenClawTokenProxy] stale upstream cancellation failed:', error);
      });
    }
  } catch (error) {
    console.debug('[OpenClawTokenProxy] stale upstream cancellation failed:', error);
  }
}

type ParsedProxySSEPacket = {
  event: string;
  payload: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toOptionalRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function isGeminiModel(model: unknown): boolean {
  return typeof model === 'string' && model.toLowerCase().includes('gemini');
}

function shouldHydrateGeminiChatCompletionsBody(url?: string): boolean {
  const path = url?.split('?')[0] ?? '';
  return path.endsWith('/chat/completions');
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getGoogleThoughtSignatureFromExtraContent(extraContent: unknown): string | null {
  const extraContentObj = toOptionalRecord(extraContent);
  const googleObj = toOptionalRecord(extraContentObj?.google);
  return toNonEmptyString(googleObj?.thought_signature);
}

function getGeminiThoughtSignature(toolCallObj: Record<string, unknown>): string | null {
  const functionObj = toOptionalRecord(toolCallObj.function);
  return getGoogleThoughtSignatureFromExtraContent(toolCallObj.extra_content)
    ?? getGoogleThoughtSignatureFromExtraContent(functionObj?.extra_content)
    ?? toNonEmptyString(functionObj?.thought_signature);
}

function withGoogleThoughtSignature(extraContent: unknown, signature: string): Record<string, unknown> {
  const extraContentObj = toOptionalRecord(extraContent);
  const nextExtraContent = extraContentObj ? { ...extraContentObj } : {};
  const googleObj = toOptionalRecord(nextExtraContent.google);
  nextExtraContent.google = {
    ...(googleObj ?? {}),
    thought_signature: signature,
  };
  return nextExtraContent;
}

function ensureGeminiToolCallThoughtSignature(toolCallObj: Record<string, unknown>): boolean {
  const functionObj = toOptionalRecord(toolCallObj.function);
  const signature = getGeminiThoughtSignature(toolCallObj)
    ?? GEMINI_FALLBACK_THOUGHT_SIGNATURE;
  let changed = false;

  if (getGoogleThoughtSignatureFromExtraContent(toolCallObj.extra_content) !== signature) {
    toolCallObj.extra_content = withGoogleThoughtSignature(toolCallObj.extra_content, signature);
    changed = true;
  }

  if (functionObj) {
    if (getGoogleThoughtSignatureFromExtraContent(functionObj.extra_content) !== signature) {
      functionObj.extra_content = withGoogleThoughtSignature(functionObj.extra_content, signature);
      changed = true;
    }

    if (functionObj.thought_signature !== signature) {
      functionObj.thought_signature = signature;
      changed = true;
    }
  }

  return changed;
}

function hydrateGeminiToolCallThoughtSignatures(body: unknown): boolean {
  const bodyObj = toOptionalRecord(body);
  if (!bodyObj || !isGeminiModel(bodyObj.model)) {
    return false;
  }

  let changed = false;
  for (const message of toArray(bodyObj.messages)) {
    const messageObj = toOptionalRecord(message);
    if (!messageObj) {
      continue;
    }

    for (const toolCall of toArray(messageObj.tool_calls)) {
      const toolCallObj = toOptionalRecord(toolCall);
      if (!toolCallObj) {
        continue;
      }

      changed = ensureGeminiToolCallThoughtSignature(toolCallObj) || changed;
    }
  }

  return changed;
}

function hydrateGeminiChatCompletionsBody(body: Buffer): Buffer {
  if (body.length === 0) {
    return body;
  }

  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!hydrateGeminiToolCallThoughtSignatures(parsed)) {
      return body;
    }
    return Buffer.from(JSON.stringify(parsed));
  } catch {
    return body;
  }
}

function getErrorMessage(value: Record<string, unknown>): string {
  const nestedError = value.error;
  if (isRecord(nestedError) && typeof nestedError.message === 'string') {
    return nestedError.message;
  }
  if (typeof value.message === 'string') {
    return value.message;
  }
  return '';
}

function getErrorCode(value: Record<string, unknown>): string | number | undefined {
  const nestedError = value.error;
  if (
    isRecord(nestedError)
    && (typeof nestedError.code === 'string' || typeof nestedError.code === 'number')
  ) {
    return nestedError.code;
  }
  if (typeof value.code === 'string' || typeof value.code === 'number') {
    return value.code;
  }
  return undefined;
}

function parseProxySSEPacket(packet: string): ParsedProxySSEPacket {
  const lines = packet.split(/\r?\n/);
  const dataLines: string[] = [];
  let event = '';

  for (const line of lines) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trimStart();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  return {
    event,
    payload: dataLines.join('\n'),
  };
}

const ProxySSETerminalKind = {
  Done: 'done',
  FinishReason: 'finish_reason',
  MessageStop: 'message_stop',
  Error: 'error',
} as const;
type ProxySSETerminalKindValue =
  typeof ProxySSETerminalKind[keyof typeof ProxySSETerminalKind];

const PROXY_SSE_TERMINAL_KIND_PRIORITY: Record<ProxySSETerminalKindValue, number> = {
  [ProxySSETerminalKind.FinishReason]: 1,
  [ProxySSETerminalKind.MessageStop]: 2,
  [ProxySSETerminalKind.Done]: 3,
  [ProxySSETerminalKind.Error]: 4,
};

// Tracks SSE completion without logging individual chunks. Upstream connection
// resets can surface as a clean 'end' with no terminal packet, which downstream
// OpenClaw would otherwise treat as a completed turn.
type ProxyResponseInspectionContext = {
  requestEnterpriseSession: EnterpriseAuthSessionSnapshot;
  onEnterpriseMembershipRevoked: (
    event: OpenClawTokenProxyMembershipRevocationEvent
  ) => void;
};

type ProxySSEStreamScanState = {
  requestTrace?: ProxyRequestTrace;
  sawTerminalPacket: boolean;
  terminalKind: ProxySSETerminalKindValue | null;
  eventCount: number;
  lastEventName: string | null;
  lastPayloadShape: string | null;
  errorEventName: string | null;
  errorPayloadShape: string | null;
  startedAt: number;
  downstreamClosedAt: number | null;
  downstreamCancellationRequested: boolean;
  upstreamSettled: boolean;
  inspectionContext?: ProxyResponseInspectionContext;
  membershipRevocationNotified: boolean;
};

function createProxySSEStreamScanState(
  now = Date.now(),
  inspectionContext?: ProxyResponseInspectionContext,
  requestTrace?: ProxyRequestTrace,
): ProxySSEStreamScanState {
  return {
    requestTrace,
    sawTerminalPacket: false,
    terminalKind: null,
    eventCount: 0,
    lastEventName: null,
    lastPayloadShape: null,
    errorEventName: null,
    errorPayloadShape: null,
    startedAt: now,
    downstreamClosedAt: null,
    downstreamCancellationRequested: false,
    upstreamSettled: false,
    inspectionContext,
    membershipRevocationNotified: false,
  };
}

// Keys, event names and codes are provider-controlled too. A length/charset
// check alone would still log tokens, account identifiers and arbitrary text.
const SSE_DIAGNOSTIC_NAMES = new Set([
  'id', 'object', 'created', 'model', 'choices', 'usage', 'system_fingerprint', 'error', 'type',
  'code', 'message', 'data', 'index', 'delta', 'role', 'content', 'reasoning', 'reasoning_content',
  'tool_calls', 'function_call', 'finish_reason', 'text', 'thinking', 'stop', 'length', 'end_turn',
  'message_start', 'message_delta', 'message_stop', 'content_block_start', 'content_block_delta',
  'content_block_stop', 'response.failed', 'response.incomplete', 'response.completed', 'ping',
  'server_error', 'proxy_error', 'incomplete_response', 'network_error', 'upstream_error',
  'invalid_request_error', 'invalid_parameter', 'invalid_api_key', 'authentication_error',
  'permission_error', 'access_denied', 'content_filter', 'content_policy_violation', 'insufficient_quota',
  'context_length_exceeded', 'rate_limit_error', 'rate_limit_exceeded', 'overloaded_error', 'bad_gateway',
]);

function sseDiagnosticName(value: string): string {
  return SSE_DIAGNOSTIC_NAMES.has(value) ? value : 'other';
}

function summarizeProxySSEPayloadShape(payload: string): string {
  const trimmed = payload.trim();
  if (!trimmed) {
    return 'empty';
  }
  if (trimmed === '[DONE]') {
    return 'done';
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isRecord(parsed)) {
      return Array.isArray(parsed) ? 'json-array' : typeof parsed;
    }
    const keys = Object.keys(parsed).map(sseDiagnosticName).sort().slice(0, 8);
    const parts: string[] = [`keys=${keys.join(',') || 'none'}`];
    if (typeof parsed.type === 'string') {
      parts.push(`type=${sseDiagnosticName(parsed.type)}`);
    }
    const nestedError = toOptionalRecord(parsed.error);
    if (typeof nestedError?.type === 'string') {
      parts.push(`errorType=${sseDiagnosticName(nestedError.type)}`);
    }
    const code = getErrorCode(parsed);
    if (code !== undefined) {
      const value = String(code);
      parts.push(`code=${/^[45]\d{2}(?:\d{2})?$/.test(value) ? value : sseDiagnosticName(value)}`);
    }
    const choices = toArray(parsed.choices);
    if (choices.length > 0 && isRecord(choices[0])) {
      const firstChoice = choices[0];
      const delta = toOptionalRecord(firstChoice.delta);
      if (delta) {
        const deltaKeys = Object.keys(delta).map(sseDiagnosticName).sort().slice(0, 6);
        parts.push(`delta=${deltaKeys.join(',') || 'empty'}`);
      }
      if (typeof firstChoice.finish_reason === 'string') {
        parts.push(`finish=${sseDiagnosticName(firstChoice.finish_reason)}`);
      }
    }
    return parts.join(';');
  } catch {
    return 'non-json';
  }
}

function classifyTerminalProxySSEPacket(
  packet: ParsedProxySSEPacket,
): ProxySSETerminalKindValue | null {
  const { event, payload } = packet;
  if (!payload) {
    return null;
  }
  if (event === 'error') {
    return ProxySSETerminalKind.Error;
  }
  if (payload === '[DONE]') {
    return ProxySSETerminalKind.Done;
  }
  // Explicit upstream error payloads must pass through untouched so the client
  // receives the error details instead of a connection reset.
  if (event === 'message_stop') {
    return ProxySSETerminalKind.MessageStop;
  }

  try {
    const parsed = JSON.parse(payload) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }
    const code = getErrorCode(parsed);
    if (
      parsed.type === 'error'
      || parsed.error != null
      || (!event && code !== undefined && String(code) !== '0')
    ) {
      return ProxySSETerminalKind.Error;
    }
    if (parsed.type === 'message_stop') {
      return ProxySSETerminalKind.MessageStop;
    }
    for (const choice of toArray(parsed.choices)) {
      if (isRecord(choice) && choice.finish_reason != null && choice.finish_reason !== '') {
        return ProxySSETerminalKind.FinishReason;
      }
    }
  } catch {
    return null;
  }

  return null;
}

function isTerminalProxySSEPacket(packet: ParsedProxySSEPacket): boolean {
  return classifyTerminalProxySSEPacket(packet) !== null;
}

function recordProxySSETerminalKind(
  scanState: ProxySSEStreamScanState,
  terminalKind: ProxySSETerminalKindValue,
): void {
  scanState.sawTerminalPacket = true;
  if (
    scanState.terminalKind === null
    || PROXY_SSE_TERMINAL_KIND_PRIORITY[terminalKind]
      > PROXY_SSE_TERMINAL_KIND_PRIORITY[scanState.terminalKind]
  ) {
    scanState.terminalKind = terminalKind;
  }
}

function findSSEPacketBoundary(buffer: string): { index: number; separatorLength: number } | null {
  const match = /\r?\n\r?\n/.exec(buffer);
  if (!match || typeof match.index !== 'number') {
    return null;
  }
  return {
    index: match.index,
    separatorLength: match[0].length,
  };
}

type StructuredProxyError = Omit<OpenClawTokenProxyQuotaError, 'capturedAt'>;

function extractStructuredProxyError(
  payload: string,
  event = '',
): StructuredProxyError | null {
  if (!payload || payload === '[DONE]') {
    return null;
  }

  try {
    const parsed = JSON.parse(payload) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }

    const message = getErrorMessage(parsed);
    const code = getErrorCode(parsed);
    const isErrorPayload = event === 'error'
      || parsed.type === 'error'
      || parsed.error != null
      || (!event && code !== undefined && String(code) !== '0');
    if (!isErrorPayload) {
      return null;
    }

    return {
      message: message || payload,
      ...(code !== undefined ? { code } : {}),
    };
  } catch {
    return null;
  }
}

function extractQuotaErrorFromProxyErrorPayload(
  payload: string,
  event = '',
): StructuredProxyError | null {
  const proxyError = extractStructuredProxyError(payload, event);
  if (proxyError) {
    const searchable = `${proxyError.message} ${proxyError.code ?? ''} ${payload}`;
    return isLobsterAIQuotaExhaustedError(searchable) ? proxyError : null;
  }
  return event === 'error' && isLobsterAIQuotaExhaustedError(payload)
    ? { message: payload }
    : null;
}

function isEnterpriseMembershipRevocationError(error: StructuredProxyError | null): boolean {
  if (!error || error.code === undefined) {
    return false;
  }
  if (typeof error.code === 'number') {
    return error.code === EnterpriseApiErrorCode.NotMember;
  }
  if (/^\d+$/.test(error.code.trim())) {
    return Number(error.code.trim()) === EnterpriseApiErrorCode.NotMember;
  }
  return false;
}

function notifyEnterpriseMembershipRevoked(
  error: StructuredProxyError | null,
  scanState?: ProxySSEStreamScanState,
): void {
  if (
    !isEnterpriseMembershipRevocationError(error)
    || !scanState?.inspectionContext
    || scanState.membershipRevocationNotified
  ) {
    return;
  }

  scanState.membershipRevocationNotified = true;
  try {
    scanState.inspectionContext.onEnterpriseMembershipRevoked({
      code: EnterpriseApiErrorCode.NotMember,
      requestSession: scanState.inspectionContext.requestEnterpriseSession,
    });
  } catch (error) {
    console.warn('[OpenClawTokenProxy] failed to invalidate revoked enterprise session:', error);
  }
}

function extractQuotaErrorFromProxySSEPacket(
  packet: string,
): Omit<OpenClawTokenProxyQuotaError, 'capturedAt'> | null {
  const parsed = parseProxySSEPacket(packet);
  return extractQuotaErrorFromProxyErrorPayload(parsed.payload, parsed.event);
}

function rememberQuotaError(error: Omit<OpenClawTokenProxyQuotaError, 'capturedAt'>, now = Date.now()): void {
  recentQuotaError = {
    ...error,
    capturedAt: now,
  };
}

function inspectProxySSEPacket(
  packet: string,
  now: number,
  scanState?: ProxySSEStreamScanState,
): void {
  const parsed = parseProxySSEPacket(packet);
  const proxyError = extractStructuredProxyError(parsed.payload, parsed.event);
  const quotaError = extractQuotaErrorFromProxyErrorPayload(parsed.payload, parsed.event);
  if (quotaError) {
    rememberQuotaError(quotaError, now);
  }
  notifyEnterpriseMembershipRevoked(proxyError, scanState);
  if (!scanState) {
    return;
  }

  if (parsed.event || parsed.payload) {
    scanState.eventCount += 1;
    scanState.lastEventName = parsed.event ? sseDiagnosticName(parsed.event) : null;
    scanState.lastPayloadShape = summarizeProxySSEPayloadShape(parsed.payload);
  }
  recordPromptUsageFromPayload(scanState.requestTrace, parsed.payload);
  const terminalKind = classifyTerminalProxySSEPacket(parsed);
  if (terminalKind) {
    if (terminalKind === ProxySSETerminalKind.Error) {
      scanState.errorEventName = scanState.lastEventName;
      scanState.errorPayloadShape = scanState.lastPayloadShape;
    }
    recordProxySSETerminalKind(scanState, terminalKind);
  }
}

function scanProxySSEBufferForQuotaError(
  buffer: string,
  now = Date.now(),
  scanState?: ProxySSEStreamScanState,
): string {
  let remaining = buffer;
  let boundary = findSSEPacketBoundary(remaining);

  while (boundary) {
    const packet = remaining.slice(0, boundary.index);
    remaining = remaining.slice(boundary.index + boundary.separatorLength);

    inspectProxySSEPacket(packet, now, scanState);

    boundary = findSSEPacketBoundary(remaining);
  }

  return remaining.length <= MAX_PROXY_SSE_SCAN_BUFFER_CHARS
    ? remaining
    : remaining.slice(-MAX_PROXY_SSE_SCAN_BUFFER_CHARS);
}

function flushProxySSEBufferForQuotaError(
  buffer: string,
  now = Date.now(),
  scanState?: ProxySSEStreamScanState,
): void {
  const remaining = scanProxySSEBufferForQuotaError(buffer, now, scanState);
  if (!remaining.trim()) {
    return;
  }
  inspectProxySSEPacket(remaining, now, scanState);
}

function scanProxyBodyForQuotaError(
  body: Buffer,
  now = Date.now(),
  inspectionContext?: ProxyResponseInspectionContext,
): void {
  const text = body.toString('utf8');
  const proxyError = extractStructuredProxyError(text);
  const quotaError = extractQuotaErrorFromProxyErrorPayload(text);
  if (quotaError) {
    rememberQuotaError(quotaError, now);
  }
  if (isEnterpriseMembershipRevocationError(proxyError) && inspectionContext) {
    try {
      inspectionContext.onEnterpriseMembershipRevoked({
        code: EnterpriseApiErrorCode.NotMember,
        requestSession: inspectionContext.requestEnterpriseSession,
      });
    } catch (error) {
      console.warn('[OpenClawTokenProxy] failed to invalidate revoked enterprise session:', error);
    }
  }
}

async function forwardRequest(
  url: string,
  method: string,
  accessToken: string,
  body: Buffer,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
  traceparent: string,
  requestModel: unknown,
  signal: AbortSignal,
): Promise<UpstreamResult> {
  signal.throwIfAborted();
  let accountContextHeaders: Record<string, string> = {};
  try {
    accountContextHeaders = accountContextHeadersGetter?.() ?? {};
  } catch (error) {
    console.warn('[OpenClawTokenProxy] failed to read account context headers; forwarding with token only:', error);
  }
  const headers = buildUpstreamRequestHeaders(
    accessToken,
    incomingHeaders,
    clientVersion,
    accountContextHeaders,
    traceparent,
    requestModel,
  );

  const resp = await net.fetch(url, {
    redirect: 'error',
    signal,
    method,
    headers,
    body: body.length > 0 ? new Uint8Array(body) : undefined,
  });

  const contentType = resp.headers.get('content-type') || '';
  const isStream = contentType.includes('text/event-stream');

  const responseHeaders: Record<string, string> = {};
  resp.headers.forEach((value, key) => {
    if (key.toLowerCase() !== PROXY_ERROR_HEADER) responseHeaders[key] = value;
  });

  if (isStream && resp.body) {
    return {
      status: resp.status,
      headers: responseHeaders,
      body: resp.body as unknown as NodeJS.ReadableStream,
      isStream: true,
    };
  }

  const respBuffer = Buffer.from(await resp.arrayBuffer());
  return {
    status: resp.status,
    headers: responseHeaders,
    body: respBuffer,
    isStream: false,
  };
}

function resolveFallbackExternalDshUsageHeaders(
  incomingHeaders: http.IncomingHttpHeaders,
  traceparent?: string,
): Record<string, string> {
  const parsed = traceparent ? parseLlmTraceparent(traceparent) : null;
  if (!parsed) return {};
  const rawDshSession = incomingHeaders[DSH_EXTERNAL_SESSION_HEADER];
  const dshSessionId = typeof rawDshSession === 'string' ? rawDshSession.trim() : '';
  if (!dshSessionId) return {};
  const rawCoworkSession = incomingHeaders[LOBSTER_SESSION_HEADER];
  const coworkSessionId = typeof rawCoworkSession === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(rawCoworkSession.trim())
    ? rawCoworkSession.trim()
    : '';
  const sessionId = coworkSessionId || (`dsh:${dshSessionId}`).slice(0, 128);
  const rawUserMessage = incomingHeaders[EXTERNAL_USER_MESSAGE_HEADER];
  const encodedUserMessage = typeof rawUserMessage === 'string' ? rawUserMessage.trim() : '';
  return {
    [LlmUsageHeader.Session]: sessionId,
    [LlmUsageHeader.Turn]: parsed.traceId,
    ...(encodedUserMessage ? { [LlmUsageHeader.UserMessage]: encodedUserMessage } : {}),
  };
}

function buildUpstreamRequestHeaders(
  accessToken: string,
  incomingHeaders: http.IncomingHttpHeaders,
  clientVersion: string,
  accountContextHeaders: Record<string, string> = {},
  traceparent?: string,
  requestModel?: unknown,
): Record<string, string> {
  const registeredUsageHeaders = getLlmUsageHeaders(traceparent, requestModel, sessionKeyGetter?.());
  const usageHeaders = Object.keys(registeredUsageHeaders).length > 0
    ? registeredUsageHeaders
    : resolveFallbackExternalDshUsageHeaders(incomingHeaders, traceparent);
  const headers: Record<string, string> = {
    ...accountContextHeaders,
    'Authorization': `Bearer ${accessToken}`,
    'Content-Type': incomingHeaders['content-type'] || 'application/json',
    [LOBSTERAI_CLIENT_CAPABILITIES_HEADER]: LOBSTERAI_CLIENT_CAPABILITIES,
    [LOBSTERAI_CLIENT_VERSION_HEADER]: clientVersion,
    ...(traceparent ? { [LLM_TRACEPARENT_HEADER]: traceparent } : {}),
    ...usageHeaders,
  };

  // Forward accept header for SSE streaming
  if (incomingHeaders.accept) {
    headers['Accept'] = incomingHeaders.accept;
  }

  return headers;
}

function pipeResponse(
  result: UpstreamResult,
  res: http.ServerResponse,
  inspectionContext?: ProxyResponseInspectionContext,
  requestTrace?: ProxyRequestTrace,
): void {
  if (requestTrace) {
    requestTrace.status = result.status;
    requestTrace.serverTraceId = result.headers[LOBSTER_SERVER_TRACE_ID_HEADER] ?? null;
  }
  res.writeHead(result.status, result.headers);

  if (result.isStream) {
    pipeStreamingResponseWithQuotaScan(result.body, res, inspectionContext, requestTrace);
  } else if (Buffer.isBuffer(result.body)) {
    scanProxyBodyForQuotaError(result.body, Date.now(), inspectionContext);
    recordPromptUsageFromPayload(requestTrace, result.body.toString('utf8'));
    res.end(result.body);
    finishProxyRequest(
      requestTrace,
      result.status >= 200 && result.status < 300 ? ProxyRequestOutcome.Completed : ProxyRequestOutcome.HttpError,
    );
  } else {
    pipeWebReadableResponseWithQuotaScan(result.body as unknown as ReadableStream<Uint8Array>, res);
    finishProxyRequest(requestTrace, ProxyRequestOutcome.Completed, 'body=unscanned');
  }
}

function isNodeReadableStream(body: unknown): body is NodeJS.ReadableStream {
  return Boolean(
    body
    && typeof body === 'object'
    && typeof (body as NodeJS.ReadableStream).on === 'function',
  );
}

function pipeStreamingResponseWithQuotaScan(
  body: NodeJS.ReadableStream | Buffer,
  res: http.ServerResponse,
  inspectionContext?: ProxyResponseInspectionContext,
  requestTrace?: ProxyRequestTrace,
): void {
  if (Buffer.isBuffer(body)) {
    scanProxyBodyForQuotaError(body, Date.now(), inspectionContext);
    res.end(body);
    finishProxyRequest(requestTrace, ProxyRequestOutcome.Completed);
    return;
  }

  // SSE responses must end with a terminal packet ([DONE], finish_reason, or an
  // error payload). Anything else is a truncated stream and must not be
  // presented to the client as a cleanly completed response.
  const scanState = createProxySSEStreamScanState(Date.now(), inspectionContext, requestTrace);

  if (isNodeReadableStream(body)) {
    pipeNodeReadableResponseWithQuotaScan(body, res, scanState);
    return;
  }

  pipeWebReadableResponseWithQuotaScan(body as unknown as ReadableStream<Uint8Array>, res, scanState);
}

// Destroying the response mid-stream aborts the chunked encoding, so the
// client observes a network error instead of a clean end and can retry or
// surface the failure. res.destroy() must stay argument-less: passing an error
// would re-emit it on the response with no listener attached.
function abortProxyResponse(res: http.ServerResponse): void {
  if (res.destroyed) {
    return;
  }
  res.destroy();
}

function formatProxySSEErrorDetail(scanState: ProxySSEStreamScanState): string {
  if (scanState.terminalKind !== ProxySSETerminalKind.Error) {
    return '';
  }
  return ` errorEvent=${scanState.errorEventName ?? 'none'} errorShape=${scanState.errorPayloadShape ?? 'none'}`;
}

function formatProxySSEOutcome(
  outcome: string,
  scanState: ProxySSEStreamScanState,
  now = Date.now(),
): string {
  const durationMs = Math.max(0, now - scanState.startedAt);
  const downstreamClosedAfterMs = scanState.downstreamClosedAt === null
    ? 'none'
    : Math.max(0, scanState.downstreamClosedAt - scanState.startedAt);
  const trace = scanState.requestTrace;
  const diagnosticShape = !scanState.sawTerminalPacket
    ? ` lastEvent=${scanState.lastEventName ?? 'none'} lastShape=${scanState.lastPayloadShape ?? 'none'}`
    : formatProxySSEErrorDetail(scanState);
  return `[OpenClawTokenProxy] upstream SSE outcome=${outcome}`
    + (trace ? ` trace=${trace.traceId} span=${trace.spanId} serverTrace=${serverTraceForLog(trace.serverTraceId)}` : '')
    + ` terminal=${scanState.terminalKind ?? 'none'}`
    + ` events=${scanState.eventCount}`
    + ` durationMs=${durationMs}`
    + ` downstreamClosedAfterMs=${downstreamClosedAfterMs}`
    + diagnosticShape;
}

// A client that closes after the terminal packet still received the whole answer.
function resolveDownstreamClosedOutcome(scanState: ProxySSEStreamScanState): ProxyRequestOutcomeValue {
  if (scanState.terminalKind === ProxySSETerminalKind.Error) return ProxyRequestOutcome.UpstreamError;
  return scanState.sawTerminalPacket ? ProxyRequestOutcome.Completed : ProxyRequestOutcome.DownstreamClosed;
}

function observeProxyResponseClose(
  res: http.ServerResponse,
  cancelUpstream: () => boolean,
  scanState?: ProxySSEStreamScanState,
): void {
  res.on('close', () => {
    if (
      scanState
      && (scanState.upstreamSettled || scanState.downstreamClosedAt !== null)
    ) {
      return;
    }
    if (scanState) {
      scanState.downstreamClosedAt = Date.now();
    }
    const cancellationRequested = cancelUpstream();
    if (scanState && cancellationRequested) {
      scanState.downstreamCancellationRequested = true;
      console.debug(formatProxySSEOutcome('downstream_closed_upstream_cancelled', scanState));
      finishProxyRequest(
        scanState.requestTrace,
        resolveDownstreamClosedOutcome(scanState),
        `events=${scanState.eventCount}${formatProxySSEErrorDetail(scanState)}`,
      );
    }
  });
}

function writeProxyResponseChunk(
  res: http.ServerResponse,
  chunk: Buffer | Uint8Array,
): void {
  if (!res.destroyed && !res.writableEnded) {
    res.write(chunk);
  }
}

function endProxyResponseAfterScan(
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  if (scanState) {
    scanState.upstreamSettled = true;
  }
  if (scanState?.downstreamCancellationRequested) {
    return;
  }
  if (scanState && scanState.downstreamClosedAt !== null) {
    if (scanState.terminalKind === ProxySSETerminalKind.Error) {
      console.error(formatProxySSEOutcome('late_error_after_downstream_close', scanState));
    } else if (scanState.sawTerminalPacket) {
      console.warn(formatProxySSEOutcome('late_completion_after_downstream_close', scanState));
    } else {
      console.error(formatProxySSEOutcome('incomplete_end_after_downstream_close', scanState));
    }
    finishProxyRequest(
      scanState.requestTrace,
      resolveDownstreamClosedOutcome(scanState),
      `events=${scanState.eventCount}${formatProxySSEErrorDetail(scanState)}`,
    );
    return;
  }
  if (scanState && !scanState.sawTerminalPacket) {
    console.error(formatProxySSEOutcome('unexpected_eof', scanState));
    finishProxyRequest(scanState.requestTrace, ProxyRequestOutcome.UnexpectedEof, `events=${scanState.eventCount}`);
    abortProxyResponse(res);
    return;
  }
  if (scanState) {
    finishProxyRequest(
      scanState.requestTrace,
      scanState.terminalKind === ProxySSETerminalKind.Error
        ? ProxyRequestOutcome.UpstreamError
        : ProxyRequestOutcome.Completed,
      `terminal=${scanState.terminalKind ?? 'none'} events=${scanState.eventCount}${formatProxySSEErrorDetail(scanState)}`,
    );
  }
  if (!res.destroyed && !res.writableEnded) {
    res.end();
  }
}

function abortProxyResponseAfterReadError(
  res: http.ServerResponse,
  error: unknown,
  scanState?: ProxySSEStreamScanState,
): void {
  networkRecovery?.observeError(proxyNetworkErrorCode(error));
  if (scanState) {
    scanState.upstreamSettled = true;
    if (scanState.downstreamCancellationRequested) {
      return;
    }
    const outcome = scanState.downstreamClosedAt === null
      ? 'transport_error'
      : 'transport_error_after_downstream_close';
    console.error(formatProxySSEOutcome(outcome, scanState), proxyNetworkLogCode(error));
    finishProxyRequest(scanState.requestTrace, ProxyRequestOutcome.TransportError, `events=${scanState.eventCount}`);
  } else {
    console.error('[OpenClawTokenProxy] upstream stream read error', proxyNetworkLogCode(error));
  }
  abortProxyResponse(res);
}

function pipeNodeReadableResponseWithQuotaScan(
  stream: NodeJS.ReadableStream,
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let upstreamSettled = false;

  observeProxyResponseClose(res, () => {
    if (upstreamSettled) {
      return false;
    }
    const destroyableStream = stream as NodeJS.ReadableStream & {
      destroy?: () => void;
      destroyed?: boolean;
    };
    if (typeof destroyableStream.destroy !== 'function' || destroyableStream.destroyed) {
      return false;
    }
    try {
      destroyableStream.destroy();
      return true;
    } catch (error) {
      console.debug('[OpenClawTokenProxy] upstream stream cancellation failed', proxyNetworkLogCode(error));
      return false;
    }
  }, scanState);
  res.on('error', (err) => {
    console.debug('[OpenClawTokenProxy] response write error', proxyNetworkLogCode(err));
  });

  stream.on('data', (chunk: Buffer | Uint8Array | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    sseBuffer = scanProxySSEBufferForQuotaError(
      sseBuffer + decoder.decode(buffer, { stream: true }),
      Date.now(),
      scanState,
    );
    writeProxyResponseChunk(res, buffer);
  });

  stream.on('end', () => {
    upstreamSettled = true;
    const tail = decoder.decode();
    flushProxySSEBufferForQuotaError(sseBuffer + tail, Date.now(), scanState);
    endProxyResponseAfterScan(res, scanState);
  });

  stream.on('error', (err) => {
    upstreamSettled = true;
    flushProxySSEBufferForQuotaError(sseBuffer + decoder.decode(), Date.now(), scanState);
    abortProxyResponseAfterReadError(res, err, scanState);
  });
}

function pipeWebReadableResponseWithQuotaScan(
  webStream: ReadableStream<Uint8Array>,
  res: http.ServerResponse,
  scanState?: ProxySSEStreamScanState,
): void {
  const reader = webStream.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let upstreamSettled = false;

  observeProxyResponseClose(res, () => {
    if (upstreamSettled) {
      return false;
    }
    void reader.cancel('Downstream response closed').catch((error) => {
      console.debug('[OpenClawTokenProxy] upstream stream cancellation failed', proxyNetworkLogCode(error));
    });
    return true;
  }, scanState);
  res.on('error', (err) => {
    console.debug('[OpenClawTokenProxy] response write error', proxyNetworkLogCode(err));
  });

  const pump = (): void => {
    reader.read().then(({ done, value }) => {
      if (done) {
        upstreamSettled = true;
        const tail = decoder.decode();
        flushProxySSEBufferForQuotaError(sseBuffer + tail, Date.now(), scanState);
        endProxyResponseAfterScan(res, scanState);
        return;
      }

      sseBuffer = scanProxySSEBufferForQuotaError(
        sseBuffer + decoder.decode(value, { stream: true }),
        Date.now(),
        scanState,
      );
      writeProxyResponseChunk(res, value);
      pump();
    }).catch((err) => {
      upstreamSettled = true;
      flushProxySSEBufferForQuotaError(sseBuffer + decoder.decode(), Date.now(), scanState);
      abortProxyResponseAfterReadError(res, err, scanState);
    });
  };

  pump();
}

export const __openClawTokenProxyTestUtils = {
  createProxyRequestTrace,
  recordProxyRequestStarted,
  finishProxyRequest,
  ProxyRequestOutcome,
  resetTraceStats: () => traceStatsById.clear(),
  buildUpstreamRequestFailureBody,
  extractInboundProxyTokens,
  isInboundRequestAuthorized,
  isLoopbackHostHeader,
  extractStructuredProxyError,
  extractQuotaErrorFromProxyErrorPayload,
  extractQuotaErrorFromProxySSEPacket,
  hydrateGeminiChatCompletionsBody,
  hydrateGeminiToolCallThoughtSignatures,
  buildUpstreamRequestHeaders,
  scanProxySSEBufferForQuotaError,
  flushProxySSEBufferForQuotaError,
  rememberQuotaError,
  isEnterpriseMembershipRevocationError,
  ProxySSETerminalKind,
  classifyTerminalProxySSEPacket,
  createProxySSEStreamScanState,
  isTerminalProxySSEPacket,
  parseProxySSEPacket,
  pipeNodeReadableResponseWithQuotaScan,
  pipeWebReadableResponseWithQuotaScan,
  pipeStreamingResponseWithQuotaScan,
  isTemporaryAuthRefreshFailure,
  isProxySessionKeyCurrent,
  shouldRefreshLobsterAIToken,
  normalizeScopedLobsterPlanPath,
};
