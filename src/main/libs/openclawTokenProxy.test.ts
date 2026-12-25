import { PassThrough } from 'node:stream';

import http from 'http';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { AuthRefreshOutcome } from '../../shared/auth/constants';
import { DSH_INSTANCE_HEADER } from '../../shared/dshEngine/analytics';
import {
  LOBSTERAI_CLIENT_CAPABILITIES,
  LOBSTERAI_CLIENT_CAPABILITIES_HEADER,
  LOBSTERAI_CLIENT_VERSION_HEADER,
} from '../../shared/providers/modelRuntimeProfiles';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import { net } from 'electron';

import { formatLlmTraceparent, NATIVE_RUN_LLM_TRACE_PROXY_PATH } from '../../shared/cowork/llmTurnUsage';
import { clearLlmUsageContexts, configureLlmUsageContextResolver, getLlmUsageHeaders, LlmUsageHeader, registerLlmUsageContext } from './llmUsageContext';
import { ModelNetworkRecovery, ModelNetworkRecoveryTimeout } from './modelNetworkRecovery';
import { claimNativeRunTurnUsage } from './nativeRunTurnUsage';
import {
  __openClawTokenProxyTestUtils,
  configureModelGateway,
  consumeRecentOpenClawTokenProxyQuotaError,
  dispatchModelGatewayRequest,
  getOpenClawTokenProxyTraceStats,
  type ProxyRequestObservation,
  startOpenClawTokenProxy,
  stopOpenClawTokenProxy,
} from './openclawTokenProxy';

const testUtils = __openClawTokenProxyTestUtils;

test('a recovery timeout is a local network failure and never reaches the model', async () => {
  vi.mocked(net.fetch).mockReset();
  const networkRecovery = new ModelNetworkRecovery(() => false);
  vi.spyOn(networkRecovery, 'waitUntilReady').mockRejectedValueOnce(new ModelNetworkRecoveryTimeout());
  configureModelGateway({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
    refreshToken: vi.fn(), getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test',
    networkRecovery,
  });
  try {
    const response = await dispatchModelGatewayRequest('/v1/chat/completions', { method: 'POST', body: '{}' });
    expect(response.headers.get('x-lobsterai-proxy-error')).toBe('upstream_network_error');
    expect(await response.json()).toMatchObject({ error: { code: 'network_recovery_timeout' } });
    expect(net.fetch).not.toHaveBeenCalled();
  } finally {
    stopOpenClawTokenProxy();
  }
});

test.each(['lobsterai-server', 'github-copilot'])('does not send a delayed %s request after an account switch', async provider => {
  vi.mocked(net.fetch).mockReset();
  const networkRecovery = new ModelNetworkRecovery(() => true);
  let owner = 'user-a';
  vi.spyOn(networkRecovery, 'waitUntilReady').mockImplementationOnce(async () => { owner = 'user-b'; });
  configureModelGateway({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
    refreshToken: vi.fn(), getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test',
    getSessionKey: () => owner, networkRecovery,
    resolveOAuthProviderUpstream: () => ({ baseUrl: 'https://oauth.example', headers: {} }),
  });
  try {
    const response = await dispatchModelGatewayRequest('/v1/' + provider + '/chat/completions', { method: 'POST', body: '{}' });
    expect(response.status).toBe(409);
    expect(net.fetch).not.toHaveBeenCalled();
  } finally {
    stopOpenClawTokenProxy();
  }
});

test.each([undefined, 'live-instance', 'stale-instance'])('observation leaves authentication/forwarding unchanged for marker=%s', async marker => {
  vi.mocked(net.fetch).mockReset();
  vi.mocked(net.fetch).mockImplementation(async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }));
  const finished = vi.fn();
  const observeRequest = vi.fn((_request: ProxyRequestObservation) => finished);
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'account-access', refreshToken: 'account-refresh' }),
    refreshToken: vi.fn(), getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test',
    getInboundAuthToken: () => 'shared-token', observeRequest,
  });
  const send = (authorization: string) => new Promise<number>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions', headers: {
      authorization, ...(marker ? { [DSH_INSTANCE_HEADER]: marker } : {}),
    } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
    req.on('error', reject);
    req.end('{"model":"test-model","messages":[]}');
  });
  try {
    expect(await send('Bearer invalid')).toBe(401);
    expect(observeRequest).not.toHaveBeenCalled();
    expect(await send('Bearer shared-token')).toBe(200);
    expect(observeRequest).toHaveBeenCalledOnce();
    expect(finished).toHaveBeenCalledOnce();
    const observed = observeRequest.mock.calls[0][0];
    expect(observed).toMatchObject({ dshInstanceId: marker, model: 'test-model' });
    expect(observed.traceId).toMatch(/^[a-f0-9]{32}$/);
    expect(observed.spanId).toMatch(/^[a-f0-9]{16}$/);
    const upstream = vi.mocked(net.fetch).mock.calls[0][1]!;
    expect(new Headers(upstream.headers).get('authorization')).toBe('Bearer account-access');
    expect(new Headers(upstream.headers).get(DSH_INSTANCE_HEADER)).toBeNull();
    expect(new Headers(upstream.headers).get('traceparent')).toBe(formatLlmTraceparent(observed.traceId, observed.spanId));
    expect(new TextDecoder().decode(upstream.body as Uint8Array)).toBe('{"model":"test-model","messages":[]}');
    expect(finished.mock.calls[0][0]).toMatchObject({ outcome: 'completed', status: 200 });
  } finally { stopOpenClawTokenProxy(); }
});

test.each([true, false])('observer exceptions do not change the request result (start=%s)', async throwOnStart => {
  vi.mocked(net.fetch).mockReset();
  vi.mocked(net.fetch).mockResolvedValueOnce(new Response('denied', { status: 403 }));
  const observeRequest = () => {
    if (throwOnStart) throw new Error('observer setup');
    return () => { throw new Error('observer completion'); };
  };
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }), refreshToken: vi.fn(),
    getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test', observeRequest,
  });
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/messages`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('denied');
  } finally { stopOpenClawTokenProxy(); }
});

test.each([
  { path: '/v1/lobsterai-server/chat/completions', oauth: false },
  { path: '/v1/openai-codex/responses', oauth: true },
])('disconnect before headers cancels only the active request on $path', async ({ path, oauth }) => {
  const started = vi.fn();
  const closed = vi.fn();
  const stream = 'data: [DONE]\n\n';
  const upstream = http.createServer((_req, res) => {
    started();
    if (started.mock.calls.length === 1) {
      res.once('close', closed);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(stream);
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  vi.mocked(net.fetch).mockImplementation((url, init) => fetch(url, init));
  const finished = vi.fn();
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }), refreshToken: vi.fn(),
    getServerBaseUrl: () => baseUrl, getClientVersion: () => 'test',
    resolveOAuthProviderUpstream: () => ({ baseUrl, headers: {} }), observeRequest: () => finished,
  });
  const url = `http://127.0.0.1:${port}${path}`;
  const client = new AbortController();
  const request = fetch(url, { method: 'POST', body: '{}', signal: client.signal }).catch(() => {});
  try {
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    client.abort();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    if (!oauth) {
      await vi.waitFor(() => expect(finished).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ outcome: 'downstream_closed' }),
      ));
    }
    const retry = await fetch(url, { method: 'POST', body: '{}' });
    expect(retry.status).toBe(200);
    expect(await retry.text()).toBe(stream);
    expect(started).toHaveBeenCalledTimes(2);
  } finally {
    client.abort();
    upstream.close();
    upstream.closeAllConnections();
    stopOpenClawTokenProxy();
    await request;
    vi.mocked(net.fetch).mockReset();
  }
});

test('disconnect during token refresh skips the authenticated replay', async () => {
  const refresh = Promise.withResolvers<void>();
  const refreshToken = vi.fn(async () => {
    await refresh.promise;
    return { outcome: AuthRefreshOutcome.Success, accessToken: 'renewed' };
  });
  const upstream = vi.mocked(net.fetch).mockReset();
  upstream.mockResolvedValueOnce(new Response('expired', { status: 401 }));
  const finished = vi.fn();
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }), refreshToken,
    getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test', observeRequest: () => finished,
  });
  const client = new AbortController();
  const request = fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST', body: '{}', signal: client.signal,
  }).catch(() => {});
  try {
    await vi.waitFor(() => expect(refreshToken).toHaveBeenCalledOnce());
    client.abort();
    await vi.waitFor(() => expect(upstream.mock.calls[0][1]?.signal?.aborted).toBe(true));
    refresh.resolve();
    await vi.waitFor(() => expect(finished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ outcome: 'downstream_closed' }),
    ));
    expect(upstream).toHaveBeenCalledOnce();
  } finally {
    refresh.resolve();
    client.abort();
    stopOpenClawTokenProxy();
    await request;
  }
});

test('401 refresh remains one observed logical request with the same generated trace', async () => {
  vi.mocked(net.fetch).mockReset();
  vi.mocked(net.fetch)
    .mockResolvedValueOnce(new Response('expired', { status: 401 }))
    .mockResolvedValueOnce(new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }));
  const finished = vi.fn();
  const observeRequest = vi.fn((_request: ProxyRequestObservation) => finished);
  const refreshToken = vi.fn(async () => ({ outcome: AuthRefreshOutcome.Success, accessToken: 'new-access' }));
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'old-access', refreshToken: 'refresh' }), refreshToken,
    getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test', observeRequest,
  });
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', body: '{}' });
    expect(await response.text()).toBe('data: [DONE]\n\n');
    expect(refreshToken).toHaveBeenCalledOnce();
    expect(observeRequest).toHaveBeenCalledOnce();
    expect(finished).toHaveBeenCalledOnce();
    expect(finished.mock.calls[0][0]).toMatchObject({ outcome: 'completed', status: 200 });
    const headers = vi.mocked(net.fetch).mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(headers[1].get('traceparent')).toBe(headers[0].get('traceparent'));
    expect(headers.map(h => h.get('authorization'))).toEqual(['Bearer old-access', 'Bearer new-access']);
  } finally { stopOpenClawTokenProxy(); }
});

beforeEach(() => {
  consumeRecentOpenClawTokenProxyQuotaError();
});

test('refreshes LobsterAI credentials for 401 but not 403', () => {
  expect(testUtils.shouldRefreshLobsterAIToken(401)).toBe(true);
  expect(testUtils.shouldRefreshLobsterAIToken(200)).toBe(false);
  expect(testUtils.shouldRefreshLobsterAIToken(403)).toBe(false);
});

test('turns only transient refresh failures into temporary service errors', () => {
  expect(testUtils.isTemporaryAuthRefreshFailure({
    outcome: AuthRefreshOutcome.TransientFailure,
  })).toBe(true);
  expect(testUtils.isTemporaryAuthRefreshFailure({
    outcome: AuthRefreshOutcome.TerminalFailure,
  })).toBe(false);
});

type MockProxyResponse = {
  write: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  emitClose: () => void;
  destroyed: boolean;
  writableEnded: boolean;
  writableFinished: boolean;
};

function createMockProxyResponse(): MockProxyResponse {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const res: MockProxyResponse = {
    write: vi.fn(),
    end: vi.fn(() => {
      res.writableEnded = true;
      res.writableFinished = true;
    }),
    destroy: vi.fn(() => {
      res.destroyed = true;
      for (const listener of listeners.get('close') ?? []) {
        listener();
      }
    }),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const eventListeners = listeners.get(event) ?? [];
      eventListeners.push(listener);
      listeners.set(event, eventListeners);
      return res;
    }),
    emitClose: () => {
      res.destroyed = true;
      for (const listener of listeners.get('close') ?? []) {
        listener();
      }
    },
    destroyed: false,
    writableEnded: false,
    writableFinished: false,
  };
  return res;
}

function asServerResponse(res: MockProxyResponse): http.ServerResponse {
  return res as unknown as http.ServerResponse;
}

function flushStreamEvents(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test('extracts LobsterAI monthly quota error from proxy SSE packet', () => {
  const packet = [
    'event: error',
    'data: {"type":"error","error":{"type":"proxy_error","message":"本月积分已用完","code":40202}}',
  ].join('\n');

  expect(testUtils.extractQuotaErrorFromProxySSEPacket(packet)).toEqual({
    message: '本月积分已用完',
    code: 40202,
  });
});

test('extracts enterprise quota error from unified non-stream response', () => {
  expect(testUtils.extractQuotaErrorFromProxyErrorPayload(
    JSON.stringify({ code: 41607, message: '团队积分池已用完', data: null }),
  )).toEqual({
    message: '团队积分池已用完',
    code: 41607,
  });
});

test('ignores generic HTTP 402 without LobsterAI quota code or message', () => {
  const packet = [
    'event: error',
    'data: {"error":{"message":"Request failed with status 402"}}',
  ].join('\n');

  expect(testUtils.extractQuotaErrorFromProxySSEPacket(packet)).toBeNull();
});

test('scans split SSE chunks and stores a recent quota error', () => {
  const now = 1_000;
  let buffer = testUtils.scanProxySSEBufferForQuotaError(
    'event: error\ndata: {"type":"error","error":{"message":"本月',
    now,
  );

  buffer = testUtils.scanProxySSEBufferForQuotaError(
    `${buffer}积分已用完","code":40202}}\n\n`,
    now + 1,
  );

  expect(buffer).toBe('');
  expect(consumeRecentOpenClawTokenProxyQuotaError(now + 2)).toEqual({
    message: '本月积分已用完',
    code: 40202,
    capturedAt: now + 1,
  });
});

test('recognizes a structured enterprise membership revocation with numeric or string code', () => {
  expect(testUtils.extractStructuredProxyError(
    '{"type":"error","error":{"message":"removed","code":41602}}',
    'error',
  )).toEqual({ message: 'removed', code: 41602 });
  expect(testUtils.isEnterpriseMembershipRevocationError({
    message: 'removed',
    code: '41602',
  })).toBe(true);
});

test('notifies membership revocation once for an SSE error split across CRLF chunks', () => {
  const onEnterpriseMembershipRevoked = vi.fn();
  const requestEnterpriseSession = {
    enterpriseId: 1001,
    ownerAccountKey: 'enterprise:user@example.com:1001',
    accountGeneration: 7,
  };
  const scanState = testUtils.createProxySSEStreamScanState(1_000, {
    requestEnterpriseSession,
    onEnterpriseMembershipRevoked,
  });

  let buffer = testUtils.scanProxySSEBufferForQuotaError(
    'event: error\r\ndata: {"type":"error","error":{"message":"removed","code":"41',
    1_001,
    scanState,
  );
  buffer = testUtils.scanProxySSEBufferForQuotaError(
    `${buffer}602"}}\r\n\r\n`,
    1_002,
    scanState,
  );
  testUtils.scanProxySSEBufferForQuotaError(
    'event: error\ndata: {"error":{"message":"removed again","code":41602}}\n\n',
    1_003,
    scanState,
  );

  expect(buffer).toBe('');
  expect(onEnterpriseMembershipRevoked).toHaveBeenCalledOnce();
  expect(onEnterpriseMembershipRevoked).toHaveBeenCalledWith({
    code: 41602,
    requestSession: requestEnterpriseSession,
  });
  expect(scanState.terminalKind).toBe(testUtils.ProxySSETerminalKind.Error);
});

test('does not revoke enterprise membership for non-error events, malformed JSON, or quota errors', () => {
  const onEnterpriseMembershipRevoked = vi.fn();
  const scanState = testUtils.createProxySSEStreamScanState(1_000, {
    requestEnterpriseSession: {
      enterpriseId: 1001,
      ownerAccountKey: 'enterprise:user@example.com:1001',
      accountGeneration: 7,
    },
    onEnterpriseMembershipRevoked,
  });

  const packets = [
    'event: message\ndata: {"code":41602,"message":"not an error event"}\n\n',
    'event: error\ndata: {not-json}\n\n',
    'event: error\ndata: {"error":{"message":"quota exhausted","code":41606}}\n\n',
    'event: error\ndata: {"error":{"message":"pool exhausted","code":41607}}\n\n',
    'event: error\ndata: {"error":{"message":"credits expired","code":41608}}\n\n',
    'data: [DONE]\n\n',
  ];
  let buffer = '';
  for (const packet of packets) {
    buffer = testUtils.scanProxySSEBufferForQuotaError(buffer + packet, 1_001, scanState);
  }

  expect(buffer).toBe('');
  expect(onEnterpriseMembershipRevoked).not.toHaveBeenCalled();
});

test('expires stale remembered quota errors', () => {
  testUtils.rememberQuotaError({ message: '本月积分已用完', code: 40202 }, 1_000);

  expect(consumeRecentOpenClawTokenProxyQuotaError(32_000)).toBeNull();
});

test('hydrates missing Gemini package model tool call thought signatures', () => {
  const requestBody = {
    model: 'gemini-3.5-flash-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            function: {
              name: 'memory_search',
              arguments: '{"query":"福利公告"}',
            },
          },
        ],
      },
    ],
  };

  expect(testUtils.hydrateGeminiToolCallThoughtSignatures(requestBody)).toBe(true);
  expect((requestBody.messages[0].tool_calls[0] as Record<string, unknown>).extra_content).toEqual({
    google: {
      thought_signature: 'skip_thought_signature_validator',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.extra_content).toEqual({
    google: {
      thought_signature: 'skip_thought_signature_validator',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.thought_signature).toBe(
    'skip_thought_signature_validator',
  );
});

test('mirrors existing Gemini package model tool call thought signatures into function fields', () => {
  const requestBody = {
    model: 'gemini-3.5-flash-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            extra_content: {
              google: {
                thought_signature: 'existing-signature',
              },
            },
            function: {
              name: 'memory_search',
              arguments: '{}',
            },
          },
        ],
      },
    ],
  };

  expect(testUtils.hydrateGeminiToolCallThoughtSignatures(requestBody)).toBe(true);
  expect(requestBody.messages[0].tool_calls[0].extra_content).toEqual({
    google: {
      thought_signature: 'existing-signature',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.extra_content).toEqual({
    google: {
      thought_signature: 'existing-signature',
    },
  });
  expect(requestBody.messages[0].tool_calls[0].function.thought_signature).toBe('existing-signature');
});

test('keeps fully hydrated Gemini package model tool calls unchanged', () => {
  const requestBody = {
    model: 'gemini-3.5-flash-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            extra_content: {
              google: {
                thought_signature: 'existing-signature',
              },
            },
            function: {
              name: 'memory_search',
              arguments: '{}',
              extra_content: {
                google: {
                  thought_signature: 'existing-signature',
                },
              },
              thought_signature: 'existing-signature',
            },
          },
        ],
      },
    ],
  };

  expect(testUtils.hydrateGeminiToolCallThoughtSignatures(requestBody)).toBe(false);
});

test('leaves non-Gemini package model request bodies unchanged', () => {
  const requestBody = Buffer.from(JSON.stringify({
    model: 'qwen3.5-plus-YoudaoInner',
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_memory',
            type: 'function',
            function: {
              name: 'memory_search',
              arguments: '{}',
            },
          },
        ],
      },
    ],
  }));

  expect(testUtils.hydrateGeminiChatCompletionsBody(requestBody)).toBe(requestBody);
});

test('keeps Kimi K3 package payloads byte-for-byte transparent', () => {
  const requestBody = Buffer.from(JSON.stringify({
    model: 'kimi-k3-YoudaoInner',
    reasoning_effort: 'max',
    messages: [
      {
        role: 'assistant',
        reasoning_content: 'private reasoning replay',
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'read', arguments: '{"path":"README.md"}' },
        }],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: 'result',
      },
    ],
  }));

  expect(testUtils.hydrateGeminiChatCompletionsBody(requestBody)).toBe(requestBody);
});

test('adds fixed capability, client version, and enterprise context headers without trusting incoming values', () => {
  expect(testUtils.buildUpstreamRequestHeaders(
    'access-token',
    {
      accept: 'text/event-stream',
      'content-type': 'application/json',
      'x-lobsterai-client-capabilities': 'attacker-controlled',
      'x-lobsterai-client-version': '0.0.0',
    },
    '2026.7.23',
    {
      'X-LobsterAI-Account-Mode': 'enterprise',
      'X-LobsterAI-Enterprise-Id': '1001',
    },
  )).toEqual({
    Authorization: 'Bearer access-token',
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
    [LOBSTERAI_CLIENT_CAPABILITIES_HEADER]: LOBSTERAI_CLIENT_CAPABILITIES,
    [LOBSTERAI_CLIENT_VERSION_HEADER]: '2026.7.23',
    'X-LobsterAI-Account-Mode': 'enterprise',
    'X-LobsterAI-Enterprise-Id': '1001',
  });
});

test('classifies SSE packets as terminal only on [DONE], finish_reason, or error payloads', () => {
  const terminalPackets = [
    'data: [DONE]',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'event: error\ndata: {"message":"quota exhausted"}',
    'data: {"type":"error","error":{"message":"boom"}}',
    'event: message_stop\ndata: {"type":"message_stop"}',
  ];
  for (const packet of terminalPackets) {
    expect(testUtils.isTerminalProxySSEPacket(testUtils.parseProxySSEPacket(packet))).toBe(true);
  }

  const nonTerminalPackets = [
    'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{"content":"hi"}}]}',
    ': keep-alive comment',
    'data: not-json',
    '',
  ];
  for (const packet of nonTerminalPackets) {
    expect(testUtils.isTerminalProxySSEPacket(testUtils.parseProxySSEPacket(packet))).toBe(false);
  }
});

test('classifies the specific SSE terminal packet kind', () => {
  const cases = [
    ['data: [DONE]', testUtils.ProxySSETerminalKind.Done],
    [
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      testUtils.ProxySSETerminalKind.FinishReason,
    ],
    [
      'event: message_stop\ndata: {"type":"message_stop"}',
      testUtils.ProxySSETerminalKind.MessageStop,
    ],
    [
      'event: error\ndata: {"type":"error","error":{"message":"boom"}}',
      testUtils.ProxySSETerminalKind.Error,
    ],
  ] as const;

  for (const [packet, expectedKind] of cases) {
    expect(testUtils.classifyTerminalProxySSEPacket(testUtils.parseProxySSEPacket(packet)))
      .toBe(expectedKind);
  }
});

test('scan state observes a terminal packet split across chunk boundaries', () => {
  const scanState = testUtils.createProxySSEStreamScanState();

  let buffer = testUtils.scanProxySSEBufferForQuotaError(
    'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\ndata: [DO',
    1_000,
    scanState,
  );
  expect(scanState.sawTerminalPacket).toBe(false);

  buffer = testUtils.scanProxySSEBufferForQuotaError(`${buffer}NE]\n\n`, 1_001, scanState);
  expect(buffer).toBe('');
  expect(scanState.sawTerminalPacket).toBe(true);
  expect(scanState.terminalKind).toBe(testUtils.ProxySSETerminalKind.Done);
  expect(scanState.eventCount).toBe(2);
});

test('flush detects a terminal packet in a trailing partial SSE frame', () => {
  const scanState = testUtils.createProxySSEStreamScanState();
  testUtils.flushProxySSEBufferForQuotaError('data: [DONE]', 1_000, scanState);
  expect(scanState.sawTerminalPacket).toBe(true);
  expect(scanState.terminalKind).toBe(testUtils.ProxySSETerminalKind.Done);
});

test('node stream: complete SSE response ends the proxied response cleanly', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n');
  upstream.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
  upstream.write('data: [DONE]\n\n');
  upstream.end();
  await flushStreamEvents();

  expect(res.end).toHaveBeenCalledTimes(1);
  expect(res.destroy).not.toHaveBeenCalled();
});

test('bounds an unterminated SSE packet to avoid unbounded scan memory', () => {
  const oversizedPacket = `data: ${'x'.repeat(1_048_576 + 128)}`;

  const remaining = testUtils.scanProxySSEBufferForQuotaError(oversizedPacket);

  expect(remaining).toHaveLength(1_048_576);
  expect(remaining.endsWith('x'.repeat(128))).toBe(true);
});

test('accepts token retries only while the authenticated session key is unchanged', () => {
  expect(testUtils.isProxySessionKeyCurrent('enterprise:6:1001:4', () => (
    'enterprise:6:1001:4'
  ))).toBe(true);
  expect(testUtils.isProxySessionKeyCurrent('enterprise:6:1001:4', () => (
    'personal:6:5'
  ))).toBe(false);
  expect(testUtils.isProxySessionKeyCurrent(null, null)).toBe(true);
});

test('node stream: SSE response truncated by a clean upstream end is aborted', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('data: {"choices":[{"delta":{"content":"partial plan **"},"finish_reason":null}]}\n\n');
  upstream.end();
  await flushStreamEvents();

  expect(res.destroy).toHaveBeenCalledTimes(1);
  expect(res.end).not.toHaveBeenCalled();
});

test('node stream: upstream read error aborts the proxied response instead of ending it', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n');
  await flushStreamEvents();
  upstream.destroy(new Error('net::ERR_CONNECTION_RESET'));
  await flushStreamEvents();

  expect(res.destroy).toHaveBeenCalledTimes(1);
  expect(res.end).not.toHaveBeenCalled();
});

test('a suspended SSE stream notifies recovery without replaying the request', async () => {
  const networkRecovery = new ModelNetworkRecovery(() => true);
  const observed = vi.spyOn(networkRecovery, 'observeError');
  vi.mocked(net.fetch).mockReset();
  configureModelGateway({
    getAuthTokens: () => null,
    refreshToken: vi.fn(), getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test',
    networkRecovery,
  });
  try {
    const upstream = new PassThrough();
    const res = createMockProxyResponse();
    testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
    upstream.write('data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n');
    await flushStreamEvents();
    upstream.destroy(new Error('net::ERR_NETWORK_IO_SUSPENDED'));
    await flushStreamEvents();
    expect(observed).toHaveBeenCalledWith('ERR_NETWORK_IO_SUSPENDED');
    expect(res.destroy).toHaveBeenCalledOnce();
    expect(res.end).not.toHaveBeenCalled();
    expect(net.fetch).not.toHaveBeenCalled();
  } finally {
    stopOpenClawTokenProxy();
  }
});

test('node stream: upstream SSE error payload still passes through and ends cleanly', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
  upstream.write('event: error\ndata: {"type":"error","error":{"type":"proxy_error","message":"本月积分已用完","code":40202}}\n\n');
  upstream.end();
  await flushStreamEvents();

  expect(res.end).toHaveBeenCalledTimes(1);
  expect(res.destroy).not.toHaveBeenCalled();
  expect(consumeRecentOpenClawTokenProxyQuotaError()).toMatchObject({
    message: '本月积分已用完',
    code: 40202,
  });
});

test('node stream: membership revocation notifies once and still terminates downstream cleanly', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();
  const onEnterpriseMembershipRevoked = vi.fn();
  const requestEnterpriseSession = {
    enterpriseId: 1001,
    ownerAccountKey: 'enterprise:user@example.com:1001',
    accountGeneration: 7,
  };

  testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res), {
    requestEnterpriseSession,
    onEnterpriseMembershipRevoked,
  });
  upstream.write('event: error\ndata: {"type":"error","error":{"message":"removed","code":41602}}\n\n');
  upstream.end();
  await flushStreamEvents();

  expect(onEnterpriseMembershipRevoked).toHaveBeenCalledOnce();
  expect(onEnterpriseMembershipRevoked).toHaveBeenCalledWith({
    code: 41602,
    requestSession: requestEnterpriseSession,
  });
  expect(res.write).toHaveBeenCalled();
  expect(res.end).toHaveBeenCalledOnce();
  expect(res.destroy).not.toHaveBeenCalled();
});

test('node stream: cancels the upstream when the downstream closes', async () => {
  const upstream = new PassThrough();
  const res = createMockProxyResponse();
  const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

  try {
    testUtils.pipeStreamingResponseWithQuotaScan(upstream, asServerResponse(res));
    upstream.write('data: {"choices":[{"delta":{"content":"working"},"finish_reason":null}]}\n\n');
    res.emitClose();
    await flushStreamEvents();

    expect(upstream.destroyed).toBe(true);
    expect(debugSpy).toHaveBeenCalledWith(
      expect.stringContaining('outcome=downstream_closed_upstream_cancelled'),
    );
    expect(res.end).not.toHaveBeenCalled();
    expect(res.destroy).not.toHaveBeenCalled();
  } finally {
    debugSpy.mockRestore();
  }
});

test('web stream: truncated SSE response is aborted on clean close', async () => {
  const res = createMockProxyResponse();
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(
        'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n',
      ));
      controller.close();
    },
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(
    webStream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(),
  );
  await vi.waitFor(() => {
    expect(res.destroy).toHaveBeenCalledTimes(1);
  });
  expect(res.end).not.toHaveBeenCalled();
});

test('web stream: read failure aborts the proxied response', async () => {
  const res = createMockProxyResponse();
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
      controller.error(new Error('net::ERR_CONNECTION_RESET'));
    },
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(
    webStream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(),
  );
  await vi.waitFor(() => {
    expect(res.destroy).toHaveBeenCalledTimes(1);
  });
  expect(res.end).not.toHaveBeenCalled();
});

test('web stream: cancels the reader when the downstream closes', async () => {
  const res = createMockProxyResponse();
  const cancel = vi.fn();
  const webStream = new ReadableStream<Uint8Array>({
    pull() {
      // Keep the read pending until the downstream response closes.
    },
    cancel,
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(
    webStream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(),
  );
  res.emitClose();

  await vi.waitFor(() => {
    expect(cancel).toHaveBeenCalledWith('Downstream response closed');
  });
  expect(res.end).not.toHaveBeenCalled();
  expect(res.destroy).not.toHaveBeenCalled();
});

test('web stream: cancels after downstream close even when completion scanning is disabled', async () => {
  const res = createMockProxyResponse();
  const cancel = vi.fn();
  const webStream = new ReadableStream<Uint8Array>({
    pull() {
      // Keep the read pending until the downstream response closes.
    },
    cancel,
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(webStream, asServerResponse(res));
  res.emitClose();

  await vi.waitFor(() => {
    expect(cancel).toHaveBeenCalledWith('Downstream response closed');
  });
});

test('web stream: completion check is skipped when no scan state is provided', async () => {
  const res = createMockProxyResponse();
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"object":"chat.completion","choices":[]}'));
      controller.close();
    },
  });

  testUtils.pipeWebReadableResponseWithQuotaScan(webStream, asServerResponse(res));
  await vi.waitFor(() => {
    expect(res.end).toHaveBeenCalledTimes(1);
  });
  expect(res.destroy).not.toHaveBeenCalled();
});

const TURN_TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const traceparentFor = (spanId: string): string => `00-${TURN_TRACE_ID}-${spanId}-01`;

test('keeps the OpenClaw traceparent ids and forwards them to lobsterai-server', () => {
  const trace = testUtils.createProxyRequestTrace(traceparentFor('00f067aa0ba902b7'), '/v1/chat/completions', 1_000);

  expect(trace).toMatchObject({
    traceId: TURN_TRACE_ID,
    spanId: '00f067aa0ba902b7',
    traceparent: traceparentFor('00f067aa0ba902b7'),
    generated: false,
    path: '/v1/chat/completions',
  });
  expect(testUtils.buildUpstreamRequestHeaders('access-token', {}, '2026.9.28', {}, trace.traceparent))
    .toMatchObject({ traceparent: traceparentFor('00f067aa0ba902b7') });
});

test('generates trace ids for model requests without a valid traceparent', () => {
  const trace = testUtils.createProxyRequestTrace('not-a-traceparent', '/v1/messages', 1_000);

  expect(trace.generated).toBe(true);
  expect(trace.traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(trace.spanId).toMatch(/^[0-9a-f]{16}$/);
  expect(trace.traceparent).toBe(`00-${trace.traceId}-${trace.spanId}-01`);
});

test('counts forwarded requests per client trace and finishes each request once', () => {
  testUtils.resetTraceStats();
  const completed = testUtils.createProxyRequestTrace(traceparentFor('aaaaaaaaaaaaaaaa'), '/v1/chat/completions', 1_000);
  const failed = testUtils.createProxyRequestTrace(traceparentFor('bbbbbbbbbbbbbbbb'), '/v1/chat/completions', 2_000);
  const generated = testUtils.createProxyRequestTrace(undefined, '/v1/chat/completions', 3_000);

  for (const trace of [completed, failed, generated]) {
    testUtils.recordProxyRequestStarted(trace, 10);
  }
  testUtils.finishProxyRequest(completed, testUtils.ProxyRequestOutcome.Completed);
  testUtils.finishProxyRequest(completed, testUtils.ProxyRequestOutcome.UpstreamError);
  testUtils.finishProxyRequest(failed, testUtils.ProxyRequestOutcome.UnexpectedEof);
  testUtils.finishProxyRequest(generated, testUtils.ProxyRequestOutcome.Completed);

  expect(getOpenClawTokenProxyTraceStats(TURN_TRACE_ID)).toMatchObject({ requests: 2, completed: 1, failed: 1 });
  expect(getOpenClawTokenProxyTraceStats(generated.traceId)).toBeNull();
});

test('keeps trace counters for the most recently used traces only', () => {
  testUtils.resetTraceStats();
  const traceIds: string[] = [];
  for (let index = 0; index <= 500; index += 1) {
    const traceId = `a${index.toString(16).padStart(31, '0')}`;
    traceIds.push(traceId);
    testUtils.recordProxyRequestStarted(
      testUtils.createProxyRequestTrace(`00-${traceId}-00f067aa0ba902b7-01`, '/v1/chat/completions', index),
      1,
    );
  }

  expect(getOpenClawTokenProxyTraceStats(traceIds[0])).toBeNull();
  expect(getOpenClawTokenProxyTraceStats(traceIds[500])).toMatchObject({ requests: 1 });
});

test('stream with a terminal packet completes the traced request and logs the server trace', async () => {
  testUtils.resetTraceStats();
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const trace = testUtils.createProxyRequestTrace(traceparentFor('cccccccccccccccc'), '/v1/chat/completions', Date.now());
  trace.serverTraceId = 'ab12cd34';
  trace.status = 200;
  testUtils.recordProxyRequestStarted(trace, 1);
  const res = createMockProxyResponse();
  const upstream = new PassThrough();

  testUtils.pipeNodeReadableResponseWithQuotaScan(
    upstream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(Date.now(), undefined, trace),
  );
  upstream.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');

  await vi.waitFor(() => {
    expect(res.end).toHaveBeenCalledTimes(1);
  });
  expect(getOpenClawTokenProxyTraceStats(TURN_TRACE_ID)).toMatchObject({ requests: 1, completed: 1, failed: 0 });
  expect(logSpy.mock.calls.some(([line]) => typeof line === 'string'
    && line.includes(`trace=${TURN_TRACE_ID} span=cccccccccccccccc serverTrace=ab12cd34 status=200 outcome=completed`)))
    .toBe(true);
  logSpy.mockRestore();
});

test('stream that ends without a terminal packet fails the traced request', async () => {
  testUtils.resetTraceStats();
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const trace = testUtils.createProxyRequestTrace(traceparentFor('dddddddddddddddd'), '/v1/chat/completions', Date.now());
  testUtils.recordProxyRequestStarted(trace, 1);
  const res = createMockProxyResponse();
  const upstream = new PassThrough();

  testUtils.pipeNodeReadableResponseWithQuotaScan(
    upstream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(Date.now(), undefined, trace),
  );
  upstream.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');

  await vi.waitFor(() => {
    expect(res.destroy).toHaveBeenCalledTimes(1);
  });
  expect(getOpenClawTokenProxyTraceStats(TURN_TRACE_ID)).toMatchObject({ requests: 1, completed: 0, failed: 1 });
  expect(errorSpy.mock.calls.some(([line]) => typeof line === 'string'
    && line.includes('outcome=unexpected_eof')
    && line.includes(`trace=${TURN_TRACE_ID}`)
    && line.includes('lastEvent=none')
    && line.includes('lastShape=keys=choices;delta=content')
    && !line.includes('partial'))).toBe(true);
  errorSpy.mockRestore();
  warnSpy.mockRestore();
});

test('non-zero code SSE error envelope passes through as upstream_error instead of unexpected_eof', async () => {
  testUtils.resetTraceStats();
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const trace = testUtils.createProxyRequestTrace(traceparentFor('ddddddddddddddde'), '/v1/chat/completions', Date.now());
  testUtils.recordProxyRequestStarted(trace, 1);
  const res = createMockProxyResponse();
  const upstream = new PassThrough();

  testUtils.pipeNodeReadableResponseWithQuotaScan(
    upstream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(Date.now(), undefined, trace),
  );
  upstream.end('data: {"code":50001,"message":"upstream channel unavailable"}\n\n');

  await vi.waitFor(() => {
    expect(res.end).toHaveBeenCalledTimes(1);
  });
  expect(res.destroy).not.toHaveBeenCalled();
  expect(getOpenClawTokenProxyTraceStats(TURN_TRACE_ID)).toMatchObject({ requests: 1, completed: 0, failed: 1 });
  expect(warnSpy.mock.calls.some(([line]) => typeof line === 'string'
    && line.includes('outcome=upstream_error')
    && line.includes('terminal=error')
    && line.includes('errorEvent=none')
    && line.includes('errorShape=keys=code,message;code=50001')
    && !line.includes('upstream channel unavailable'))).toBe(true);
  expect(errorSpy).not.toHaveBeenCalled();
  errorSpy.mockRestore();
  warnSpy.mockRestore();
});

test('in-stream SSE error envelope followed by downstream close logs sanitized errorType and code without raw text', async () => {
  testUtils.resetTraceStats();
  const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const trace = testUtils.createProxyRequestTrace(traceparentFor('dddddddddddddddf'), '/v1/chat/completions', Date.now());
  testUtils.recordProxyRequestStarted(trace, 1);
  const res = createMockProxyResponse();
  const upstream = new PassThrough();

  testUtils.pipeNodeReadableResponseWithQuotaScan(
    upstream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(Date.now(), undefined, trace),
  );
  upstream.write('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n');
  upstream.write('event: error\ndata: {"error":{"type":"server_error","code":"incomplete_response","message":"The model failed to generate a complete response. Please retry."}}\n\n');
  await flushStreamEvents();
  res.emitClose();

  expect(debugSpy.mock.calls.some(([line]) => typeof line === 'string'
    && line.includes('downstream_closed_upstream_cancelled')
    && line.includes('terminal=error')
    && line.includes('errorEvent=error')
    && line.includes('errorShape=keys=error;errorType=server_error;code=incomplete_response')
    && !line.includes('complete response'))).toBe(true);
  expect(warnSpy.mock.calls.some(([line]) => typeof line === 'string'
    && line.includes('outcome=upstream_error')
    && line.includes('errorEvent=error')
    && line.includes('errorShape=keys=error;errorType=server_error;code=incomplete_response')
    && !line.includes('complete response'))).toBe(true);
  debugSpy.mockRestore();
  warnSpy.mockRestore();
});

test('SSE diagnostics suppress provider-controlled names, codes, headers and transport errors without changing the response', async () => {
  testUtils.resetTraceStats();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const marker = 'QA-LOG-CANARY';
  try {
    const trace = testUtils.createProxyRequestTrace(traceparentFor('ddddddddddddddda'), '/v1/chat/completions', Date.now());
    trace.serverTraceId = marker;
    testUtils.recordProxyRequestStarted(trace, 1);
    const res = createMockProxyResponse();
    const upstream = new PassThrough();
    testUtils.pipeNodeReadableResponseWithQuotaScan(
      upstream, asServerResponse(res), testUtils.createProxySSEStreamScanState(Date.now(), undefined, trace),
    );
    const payload = {
      [marker]: marker,
      type: marker,
      error: { type: marker, code: marker, message: marker },
      choices: [{ delta: { [marker]: marker }, finish_reason: marker }],
    };
    const packet = `event: ${marker}\ndata: ${JSON.stringify(payload)}\n\n`;
    upstream.end(packet);
    await flushStreamEvents();
    expect(Buffer.concat(res.write.mock.calls.map(([data]) => data)).toString()).toBe(packet);
    const logs = JSON.stringify(warn.mock.calls);
    expect(logs).toContain('errorEvent=other');
    expect(logs).toContain('errorType=other;code=other;delta=other;finish=other');
    expect(logs).not.toContain(marker);

    const broken = new PassThrough();
    testUtils.pipeStreamingResponseWithQuotaScan(broken, asServerResponse(createMockProxyResponse()));
    broken.destroy(new Error(`net::ERR_CONNECTION_RESET ${marker}`));
    await flushStreamEvents();
    expect(error).toHaveBeenCalled();
    expect(error.mock.calls.flat().map(String).join(' ')).not.toContain(marker);
  } finally {
    warn.mockRestore();
    error.mockRestore();
  }
});

test('a client that closes after the terminal packet still completes the traced request', async () => {
  testUtils.resetTraceStats();
  const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const trace = testUtils.createProxyRequestTrace(traceparentFor('eeeeeeeeeeeeeeee'), '/v1/chat/completions', Date.now());
  testUtils.recordProxyRequestStarted(trace, 1);
  const res = createMockProxyResponse();
  const upstream = new PassThrough();

  testUtils.pipeNodeReadableResponseWithQuotaScan(
    upstream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(Date.now(), undefined, trace),
  );
  upstream.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  await flushStreamEvents();
  res.emitClose();

  expect(getOpenClawTokenProxyTraceStats(TURN_TRACE_ID)).toMatchObject({ requests: 1, completed: 1, failed: 0 });
  debugSpy.mockRestore();
  logSpy.mockRestore();
});

test('a client that closes before any terminal packet fails the traced request', async () => {
  testUtils.resetTraceStats();
  const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const trace = testUtils.createProxyRequestTrace(traceparentFor('ffffffffffffffff'), '/v1/chat/completions', Date.now());
  testUtils.recordProxyRequestStarted(trace, 1);
  const res = createMockProxyResponse();
  const upstream = new PassThrough();

  testUtils.pipeNodeReadableResponseWithQuotaScan(
    upstream,
    asServerResponse(res),
    testUtils.createProxySSEStreamScanState(Date.now(), undefined, trace),
  );
  upstream.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
  await flushStreamEvents();
  res.emitClose();

  expect(getOpenClawTokenProxyTraceStats(TURN_TRACE_ID)).toMatchObject({ requests: 1, completed: 0, failed: 1 });
  debugSpy.mockRestore();
  warnSpy.mockRestore();
});

test('distinguishes billed completions and unbilled failures in trace stats', async () => {
  testUtils.resetTraceStats();
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  const billed = testUtils.createProxyRequestTrace(traceparentFor('1111111111111111'), '/v1/chat/completions', 1_000);
  billed.serverTraceId = 'srv-billed';
  billed.status = 200;
  testUtils.recordProxyRequestStarted(billed, 10);
  const billedRes = createMockProxyResponse();
  const billedUpstream = new PassThrough();
  testUtils.pipeNodeReadableResponseWithQuotaScan(
    billedUpstream,
    asServerResponse(billedRes),
    testUtils.createProxySSEStreamScanState(1_000, undefined, billed),
  );
  billedUpstream.end(
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":30}}\n\ndata: [DONE]\n\n',
  );
  await vi.waitFor(() => {
    expect(billedRes.end).toHaveBeenCalledTimes(1);
  });

  const zeroToken = testUtils.createProxyRequestTrace(traceparentFor('2222222222222222'), '/v1/chat/completions', 2_000);
  zeroToken.serverTraceId = 'srv-zero';
  zeroToken.status = 200;
  testUtils.recordProxyRequestStarted(zeroToken, 10);
  const zeroRes = createMockProxyResponse();
  const zeroUpstream = new PassThrough();
  testUtils.pipeNodeReadableResponseWithQuotaScan(
    zeroUpstream,
    asServerResponse(zeroRes),
    testUtils.createProxySSEStreamScanState(2_000, undefined, zeroToken),
  );
  zeroUpstream.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  await vi.waitFor(() => {
    expect(zeroRes.end).toHaveBeenCalledTimes(1);
  });

  const networkError = testUtils.createProxyRequestTrace(traceparentFor('3333333333333333'), '/v1/chat/completions', 3_000);
  testUtils.recordProxyRequestStarted(networkError, 10);
  testUtils.finishProxyRequest(networkError, testUtils.ProxyRequestOutcome.ProxyError);

  const http403 = testUtils.createProxyRequestTrace(traceparentFor('4444444444444444'), '/v1/chat/completions', 4_000);
  http403.status = 403;
  testUtils.recordProxyRequestStarted(http403, 10);
  testUtils.finishProxyRequest(http403, testUtils.ProxyRequestOutcome.HttpError);

  const preHeaderClose = testUtils.createProxyRequestTrace(traceparentFor('5555555555555555'), '/v1/chat/completions', 5_000);
  testUtils.recordProxyRequestStarted(preHeaderClose, 10);
  testUtils.finishProxyRequest(preHeaderClose, testUtils.ProxyRequestOutcome.DownstreamClosed);

  const cancelled200 = testUtils.createProxyRequestTrace(traceparentFor('6666666666666666'), '/v1/chat/completions', 6_000);
  cancelled200.status = 200;
  cancelled200.serverTraceId = 'srv-cancel';
  testUtils.recordProxyRequestStarted(cancelled200, 10);
  testUtils.finishProxyRequest(cancelled200, testUtils.ProxyRequestOutcome.DownstreamClosed);

  expect(getOpenClawTokenProxyTraceStats(TURN_TRACE_ID)).toMatchObject({
    requests: 6,
    completed: 2,
    completedBilled: 1,
    failed: 4,
    unbilledFailed: 3,
  });

  logSpy.mockRestore();
  warnSpy.mockRestore();
});

test('accepts only loopback Host headers', () => {
  expect(testUtils.isLoopbackHostHeader('127.0.0.1:54061')).toBe(true);
  expect(testUtils.isLoopbackHostHeader('localhost:54061')).toBe(true);
  expect(testUtils.isLoopbackHostHeader('[::1]:54061')).toBe(true);
  expect(testUtils.isLoopbackHostHeader('LOCALHOST')).toBe(true);
  expect(testUtils.isLoopbackHostHeader('attacker.example:54061')).toBe(false);
  expect(testUtils.isLoopbackHostHeader('127.0.0.1.attacker.example')).toBe(false);
  expect(testUtils.isLoopbackHostHeader(undefined)).toBe(false);
});

test('requires the proxy token through any provider API key header', () => {
  const token = 'a'.repeat(48);
  const authorized = (headers: http.IncomingHttpHeaders) => testUtils.isInboundRequestAuthorized(headers, token);
  expect(authorized({ authorization: `Bearer ${token}` })).toBe(true);
  expect(authorized({ authorization: `bearer ${token}` })).toBe(true);
  expect(authorized({ 'x-api-key': token })).toBe(true);
  expect(authorized({ 'x-goog-api-key': token })).toBe(true);
  expect(authorized({ 'api-key': token })).toBe(true);
  expect(authorized({})).toBe(false);
  expect(authorized({ authorization: 'Bearer proxy-managed' })).toBe(false);
  expect(authorized({ authorization: `Bearer ${token}x` })).toBe(false);
  expect(authorized({ authorization: token })).toBe(false);
  // Without a configured token the proxy keeps its previous open behavior.
  expect(testUtils.isInboundRequestAuthorized({}, null)).toBe(true);
});

test('keeps the Chromium net error name when the upstream request fails before headers', () => {
  expect(JSON.parse(testUtils.buildUpstreamRequestFailureBody(
    new Error('net::ERR_HTTP2_PING_FAILED'),
  ))).toEqual({
    error: {
      message: 'LobsterAI proxy upstream request failed: net::ERR_HTTP2_PING_FAILED',
      type: 'upstream_network_error',
      code: 'ERR_HTTP2_PING_FAILED',
    },
  });
  expect(JSON.parse(testUtils.buildUpstreamRequestFailureBody(new TypeError('boom'))))
    .toEqual({ error: 'Token proxy upstream error' });
});

test('the running proxy relays an upstream network failure as a structured 502', async () => {
  const token = 'c'.repeat(48);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(net.fetch).mockRejectedValueOnce(new Error('net::ERR_HTTP2_PING_FAILED'));
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
    refreshToken: vi.fn(),
    getServerBaseUrl: () => 'https://server.example',
    getClientVersion: () => 'test',
    getInboundAuthToken: () => token,
  });
  try {
    const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/v1/chat/completions',
        headers: { authorization: `Bearer ${token}` },
      }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end('{}');
    });
    expect(response.status).toBe(502);
    expect(JSON.parse(response.body).error).toMatchObject({
      type: 'upstream_network_error',
      code: 'ERR_HTTP2_PING_FAILED',
    });
  } finally {
    stopOpenClawTokenProxy();
    errorSpy.mockRestore();
  }
});

test('the running proxy rejects foreign hosts and missing tokens before touching the account', async () => {
  const token = 'b'.repeat(48);
  const getAuthTokens = vi.fn(() => null);
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens,
    refreshToken: vi.fn(),
    getServerBaseUrl: () => 'https://server.example',
    getClientVersion: () => 'test',
    getInboundAuthToken: () => token,
  });
  const send = (headers: http.OutgoingHttpHeaders) => new Promise<number>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions', headers }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end('{}');
  });
  try {
    expect(await send({ host: 'attacker.example', authorization: `Bearer ${token}` })).toBe(403);
    expect(await send({ authorization: 'Bearer proxy-managed' })).toBe(401);
    expect(getAuthTokens).not.toHaveBeenCalled();
    // Authorized requests reach the account layer (no signed-in account here).
    expect(await send({ authorization: `Bearer ${token}` })).toBe(503);
    expect(getAuthTokens).toHaveBeenCalledOnce();
  } finally {
    stopOpenClawTokenProxy();
  }
});

test('the running proxy records native run traces locally without a signed-in account', async () => {
  const token = 'd'.repeat(48);
  const getAuthTokens = vi.fn(() => null);
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens,
    refreshToken: vi.fn(),
    getServerBaseUrl: () => 'https://server.example',
    getClientVersion: () => 'test',
    getInboundAuthToken: () => token,
  });
  const send = (headers: http.OutgoingHttpHeaders, body: string) => new Promise<number>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: NATIVE_RUN_LLM_TRACE_PROXY_PATH, headers }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(body);
  });
  try {
    const report = JSON.stringify({ runId: 'im-run-1', traceId, model: 'deepseek-flash-YoudaoInner', virtualModelId: 'yd-fast' });
    expect(await send({ authorization: 'Bearer wrong' }, report)).toBe(401);
    expect(await send({ authorization: `Bearer ${token}` }, 'not json')).toBe(400);
    expect(await send({ authorization: `Bearer ${token}` }, report)).toBe(204);
    expect(getAuthTokens).not.toHaveBeenCalled();
    expect(vi.mocked(net.fetch)).not.toHaveBeenCalledWith(expect.stringContaining('native-run'), expect.anything());
    expect(claimNativeRunTurnUsage(['im-run-1'])).toMatchObject({
      trace: { traceId },
      modelPreset: { modelPresetId: 'balanced', resolvedModelId: 'deepseek-flash-YoudaoInner' },
    });
  } finally {
    stopOpenClawTokenProxy();
  }
});

test.each([false, true])('recovers a causal heartbeat before native registration and guards completion after account switch=%s', async (switchAccount) => {
  const token = 'f'.repeat(48);
  const traceId = 'a'.repeat(32);
  const traceparent = formatLlmTraceparent(traceId, 'b'.repeat(16));
  let owner = 'account-a:1';
  const onRequestFinished = vi.fn();
  clearLlmUsageContexts();
  configureLlmUsageContextResolver(id => id === traceId
    ? { sessionId: 'original-session', userMessage: 'original prompt', owner: 'account-a:1' } : null);
  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: controller => { streamController = controller; } });
  vi.mocked(net.fetch).mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
    refreshToken: vi.fn(), getServerBaseUrl: () => 'https://server.example', getClientVersion: () => 'test',
    getInboundAuthToken: () => token, getSessionKey: () => owner, onRequestFinished,
  });
  const send = (requestPath: string, payload: unknown, onData?: () => void) => new Promise<void>((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: requestPath,
      headers: { authorization: `Bearer ${token}`, traceparent },
    }, res => {
      res.on('data', () => onData?.());
      res.on('end', resolve);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(JSON.stringify(payload));
  });
  try {
    await send(NATIVE_RUN_LLM_TRACE_PROXY_PATH, { runId: 'heartbeat-run', traceId, trigger: 'heartbeat', sessionKey: 'agent:main:session' });
    expect(claimNativeRunTurnUsage(['heartbeat-run'])).toBeNull();
    expect(getLlmUsageHeaders(traceparent, undefined, owner)[LlmUsageHeader.Session]).toBe('original-session');
    streamController.enqueue(Buffer.from('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
    let ended = false;
    await send('/v1/chat/completions', { model: 'test-model' }, () => {
      if (ended) return;
      ended = true;
      expect(onRequestFinished).not.toHaveBeenCalled();
      // A newer turn may already exist when the background stream ends.
      registerLlmUsageContext('c'.repeat(32), 'original-session', 'next prompt', { owner });
      if (switchAccount) owner = 'account-b:2';
      streamController.enqueue(Buffer.from('data: [DONE]\n\n'));
      streamController.close();
    });
    expect(onRequestFinished).toHaveBeenCalledTimes(switchAccount ? 0 : 1);
    if (!switchAccount) expect(onRequestFinished).toHaveBeenCalledWith({ traceId, sessionId: 'original-session', owner: 'account-a:1' });
  } finally {
    stopOpenClawTokenProxy();
    configureLlmUsageContextResolver(undefined);
  }
});

test('the running proxy logs where a new turn breaks the cached prompt prefix', async () => {
  const token = 'e'.repeat(48);
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const firstTrace = '0af7651916cd43dd8448eb211c80319c';
  const secondTrace = '1bf7651916cd43dd8448eb211c80319d';
  registerLlmUsageContext(firstTrace, 'session-1', 'first');
  registerLlmUsageContext(secondTrace, 'session-1', 'second');
  const sse = (cached: number) => [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 600000, prompt_cache_hit_tokens: cached } })}`,
    'data: [DONE]',
    '',
    '',
  ].join('\n\n');
  vi.mocked(net.fetch)
    .mockResolvedValueOnce(new Response(sse(0), { headers: { 'content-type': 'text/event-stream' } }))
    .mockResolvedValueOnce(new Response(sse(43136), { headers: { 'content-type': 'text/event-stream' } }));
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
    refreshToken: vi.fn(),
    getServerBaseUrl: () => 'https://server.example',
    getClientVersion: () => 'test',
    getInboundAuthToken: () => token,
  });
  const tools = (names: string[]) => names.map(name => ({ type: 'function', function: { name } }));
  const send = (traceId: string, body: unknown) => new Promise<void>((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { authorization: `Bearer ${token}`, traceparent: formatLlmTraceparent(traceId, '00f067aa0ba902b7') },
    }, res => {
      res.resume();
      res.on('end', resolve);
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  const messages = [{ role: 'system', content: 'rules' }, { role: 'user', content: 'private question' }];
  try {
    await send(firstTrace, { model: 'deepseek-flash', messages, tools: tools(['exec', 'read']) });
    await send(secondTrace, {
      model: 'deepseek-flash',
      messages: [...messages, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'next' }],
      tools: tools(['read', 'exec']),
    });
    const lines = logSpy.mock.calls.map(call => String(call[0])).filter(line => line.includes('prompt prefix'));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('key=session:session-1 boundary=turn change=first');
    expect(lines[1]).toContain(`trace=${secondTrace}`);
    expect(lines[1]).toContain('boundary=turn change=tools_order firstIndex=0 prev=exec cur=read');
    expect(lines[1]).toContain('promptTokens=600000 cachedTokens=43136(7%) suspect=prompt');
    expect(lines.join('\n')).not.toContain('private question');
  } finally {
    stopOpenClawTokenProxy();
    logSpy.mockRestore();
    debugSpy.mockRestore();
  }
});

describe('scoped lobsterai-server proxy path rewriting', () => {
  test('avoids doubling /v1 when Anthropic SDK requests /v1/messages under a scoped provider route', () => {
    expect(testUtils.normalizeScopedLobsterPlanPath('/chat/completions')).toBe('/v1/chat/completions');
    expect(testUtils.normalizeScopedLobsterPlanPath('/v1/messages')).toBe('/v1/messages');
    expect(testUtils.normalizeScopedLobsterPlanPath('/v1/messages?beta=true')).toBe('/v1/messages?beta=true');
    expect(testUtils.normalizeScopedLobsterPlanPath('/messages')).toBe('/v1/messages');
    expect(testUtils.normalizeScopedLobsterPlanPath('/v1')).toBe('/v1');
    expect(testUtils.normalizeScopedLobsterPlanPath('/')).toBe('/v1/');
  });

  test('forwards /v1/lobsterai-server/v1/messages to /api/proxy/v1/messages and chat/completions to /api/proxy/v1/chat/completions', async () => {
    vi.mocked(net.fetch).mockReset();
    vi.mocked(net.fetch)
      .mockResolvedValueOnce(new Response('{"id":"msg_1"}', { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('{"id":"chat_1"}', { headers: { 'content-type': 'application/json' } }));

    const { port } = await startOpenClawTokenProxy({
      getAuthTokens: () => ({ accessToken: 'plan-token', refreshToken: 'refresh' }),
      refreshToken: vi.fn(),
      getServerBaseUrl: () => 'https://server.example',
      getClientVersion: () => 'test',
      getInboundAuthToken: () => 'proxy-secret',
    });

    try {
      const anthropicRes = await fetch(`http://127.0.0.1:${port}/v1/lobsterai-server/v1/messages?beta=true`, {
        method: 'POST',
        headers: { 'x-api-key': 'proxy-secret', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet-5-5-hc-YoudaoInner', messages: [] }),
      });
      expect(anthropicRes.status).toBe(200);

      const openaiRes = await fetch(`http://127.0.0.1:${port}/v1/lobsterai-server/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer proxy-secret', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'glm-5.3-flash-YoudaoInner', messages: [] }),
      });
      expect(openaiRes.status).toBe(200);

      expect(vi.mocked(net.fetch).mock.calls[0]?.[0]).toBe('https://server.example/api/proxy/v1/messages?beta=true');
      expect(vi.mocked(net.fetch).mock.calls[1]?.[0]).toBe('https://server.example/api/proxy/v1/chat/completions');
    } finally {
      stopOpenClawTokenProxy();
    }
  });
});

test('normalizes /v1/lobsterai-server/v1/messages without duplicating /v1 and returns 503 for unavailable OAuth upstreams', async () => {
  vi.mocked(net.fetch).mockReset();
  vi.mocked(net.fetch).mockImplementation(async () => new Response('{"ok":true}', {
    headers: { 'content-type': 'application/json' },
  }));
  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'account-jwt', refreshToken: 'account-refresh' }),
    refreshToken: vi.fn(),
    getServerBaseUrl: () => 'https://server.example',
    getAccountContextHeaders: () => ({
      'X-LobsterAI-Account-Mode': 'enterprise',
      'X-LobsterAI-Enterprise-Id': 'ent-42',
    }),
    getClientVersion: () => 'test',
    getInboundAuthToken: () => 'loopback-secret',
    resolveOAuthProviderUpstream: () => null,
  });
  try {
    const anthropicRes = await fetch(`http://127.0.0.1:${port}/v1/lobsterai-server/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'loopback-secret',
      },
      body: JSON.stringify({ model: 'claude-sonnet-4-6', messages: [] }),
    });
    expect(anthropicRes.status).toBe(200);
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(1);
    const [upstreamUrl, upstreamInit] = vi.mocked(net.fetch).mock.calls[0];
    expect(upstreamUrl).toBe('https://server.example/api/proxy/v1/messages');
    const upstreamHeaders = new Headers(upstreamInit?.headers);
    expect(upstreamHeaders.get('authorization')).toBe('Bearer account-jwt');
    expect(upstreamHeaders.get('x-lobsterai-account-mode')).toBe('enterprise');
    expect(upstreamHeaders.get('x-lobsterai-enterprise-id')).toBe('ent-42');

    const copilotRes = await fetch(`http://127.0.0.1:${port}/v1/github-copilot/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer loopback-secret',
      },
      body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
    });
    expect(copilotRes.status).toBe(503);
    expect(await copilotRes.json()).toMatchObject({
      error: { code: 'oauth_upstream_unavailable' },
    });
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(1);
  } finally {
    stopOpenClawTokenProxy();
  }
});

test('notifies onServerRequestFinished for active-account 2xx responses only', async () => {
  const token = 'd'.repeat(48);
  let owner = 'account-a:1';
  const onServerRequestFinished = vi.fn();

  let switchedStreamController!: ReadableStreamDefaultController<Uint8Array>;
  const switchedBody = new ReadableStream<Uint8Array>({
    start: controller => { switchedStreamController = controller; },
  });

  vi.mocked(net.fetch)
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'boom' } }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    }))
    .mockResolvedValueOnce(new Response(switchedBody, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }));

  const { port } = await startOpenClawTokenProxy({
    getAuthTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
    refreshToken: vi.fn(),
    getServerBaseUrl: () => 'https://server.example',
    getClientVersion: () => 'test',
    getInboundAuthToken: () => token,
    getSessionKey: () => owner,
    onServerRequestFinished,
  });

  try {
    const okRes = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', messages: [] }),
    });
    expect(okRes.status).toBe(200);
    await okRes.text();
    expect(onServerRequestFinished).toHaveBeenCalledTimes(1);
    expect(onServerRequestFinished).toHaveBeenLastCalledWith({
      owner: 'account-a:1',
      completed: true,
      status: 200,
    });

    const errRes = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', messages: [] }),
    });
    expect(errRes.status).toBe(500);
    await errRes.text();
    expect(onServerRequestFinished).toHaveBeenCalledTimes(1);

    switchedStreamController.enqueue(Buffer.from('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
    await new Promise<void>((resolve, reject) => {
      let flipped = false;
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/v1/chat/completions',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      }, res => {
        res.on('data', () => {
          if (flipped) return;
          flipped = true;
          owner = 'account-b:2';
          switchedStreamController.enqueue(Buffer.from('data: [DONE]\n\n'));
          switchedStreamController.close();
        });
        res.on('end', resolve);
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(JSON.stringify({ model: 'deepseek-flash', messages: [] }));
    });
    expect(onServerRequestFinished).toHaveBeenCalledTimes(1);
  } finally {
    stopOpenClawTokenProxy();
  }
});
