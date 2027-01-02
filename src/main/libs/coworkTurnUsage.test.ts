import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CoworkSessionSource } from '../../shared/cowork/constants';
import { CoworkTurnUsageBillingScope, CoworkTurnUsageStatus, getCoworkLlmTrace } from '../../shared/cowork/llmTurnUsage';
import type { CoworkMessage } from '../coworkStore';
import { type CoworkTurnUsageEvent, CoworkTurnUsageService, type CoworkTurnUsageServiceDeps } from './coworkTurnUsage';
import { clearLlmUsageContexts, getLlmUsageHeaders, LlmUsageHeader } from './llmUsageContext';
import { claimNativeRunTurnUsage, clearNativeRunTurnUsage, type NativeRunTurnUsage, recordNativeRunLlmTrace } from './nativeRunTurnUsage';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const RELATED_TRACE_ID = '11112222333344445555666677778888';
const SESSION_ID = 'session-1';
const MESSAGE_ID = 'user-1';

const summary = (requestCount: number, creditsUsed = 12.5) => ({
  traceId: TRACE_ID,
  billingScope: 'personal',
  requestCount,
  failedRequestCount: 0,
  models: ['deepseek-v4.1-flash'],
  creditsUsed,
  uncachedInputTokens: 100,
  cacheReadTokens: 900,
  cacheWriteTokens: 0,
  outputTokens: 50,
});

const jsonResponse = (body: unknown, status = 200): Response => (
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

type Harness = {
  service: CoworkTurnUsageService;
  message: CoworkMessage;
  fetchWithAuth: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  events: CoworkTurnUsageEvent[];
  updateMessage: ReturnType<typeof vi.fn>;
  sleep: ReturnType<typeof vi.fn>;
  getStore: ReturnType<typeof vi.fn>;
  stats: { requests: number; completed: number; completedBilled?: number; unbilledFailed?: number } | null;
  statsByTrace?: Record<string, { requests: number; completed: number; completedBilled?: number; unbilledFailed?: number }>;
  conversation?: CoworkMessage[];
  owner: string;
  active?: boolean;
  isForkCopy?: boolean;
  latestMessage?: CoworkMessage;
  traceOwnedByCurrentAccount?: boolean;
  claimNativeRunTurnUsage: ReturnType<typeof vi.fn<(runIds: string[]) => NativeRunTurnUsage | null>>;
};

const createHarness = (options: {
  metadata?: Record<string, unknown>;
  signedIn?: boolean;
  enterpriseId?: number;
  captureSessionAccess?: CoworkTurnUsageServiceDeps['captureSessionAccess'];
} = {}): Harness => {
  const message: CoworkMessage = {
    id: MESSAGE_ID,
    type: 'user',
    content: 'hello',
    timestamp: 1_000,
    metadata: options.metadata ?? { skillIds: ['docx'], llmTrace: { traceId: TRACE_ID, startedAt: 1_790_000_000_000 } },
  };
  const updateMessage = vi.fn((_sessionId: string, messageId: string, updates: { metadata?: Record<string, unknown> }) => {
    if (messageId === harness.message.id) harness.message.metadata = updates.metadata;
  });
  const events: CoworkTurnUsageEvent[] = [];
  const fetchWithAuth = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const sleep = vi.fn(async () => {});
  const getStore = vi.fn(() => ({
    getMessage: (sessionId: string, messageId: string) => (
      sessionId === SESSION_ID && messageId === harness.message.id ? harness.message : null
    ),
    getLatestUserMessage: (sessionId: string) => (sessionId === SESSION_ID ? harness.latestMessage ?? harness.message : null),
    findUserMessageByTrace: (traceId: string, sessionId?: string) => (
      sessionId === SESSION_ID && !harness.isForkCopy && harness.message.type === 'user'
        && getCoworkLlmTrace(harness.message.metadata)?.traceId === traceId
        ? { sessionId, message: harness.message } : null
    ),
    getRecentConversationMessages: () => harness.conversation ?? [harness.message],
    updateMessage,
  }));
  const claimNativeRunTurnUsage = vi.fn<(runIds: string[]) => NativeRunTurnUsage | null>(() => null);
  const harness: Harness = {
    message,
    fetchWithAuth,
    events,
    updateMessage,
    sleep,
    getStore,
    stats: { requests: 3, completed: 3 },
    owner: 'account-a:1',
    claimNativeRunTurnUsage,
    service: undefined as unknown as CoworkTurnUsageService,
  };
  harness.service = new CoworkTurnUsageService({
    getStore,
    fetchWithAuth,
    hasAuthTokens: () => options.signedIn ?? true,
    getSessionKey: () => harness.owner,
    getEnterpriseId: () => options.enterpriseId,
    isTurnActive: () => harness.active === true,
    isTraceOwnedByCurrentAccount: () => harness.traceOwnedByCurrentAccount === true,
    buildServerUrl: pathWithQuery => `https://server.test${pathWithQuery}&keyfrom=lobsterai`,
    getTraceStats: traceId => (harness.statsByTrace ? harness.statsByTrace[traceId] ?? null : harness.stats),
    emitTurnUsage: event => events.push(event),
    captureSessionAccess: options.captureSessionAccess,
    claimNativeRunTurnUsage,
    now: () => 5_000,
    sleep,
  });
  return harness;
};

describe('CoworkTurnUsageService', () => {
  let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;

  beforeEach(() => {
    clearLlmUsageContexts();
    clearNativeRunTurnUsage();
    consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
    ];
    return () => consoleSpies.forEach(spy => spy.mockRestore());
  });

  const pendingExternalTurn = (harness: Harness) => {
    const ticket = {
      sessionId: SESSION_ID, userMessageId: MESSAGE_ID, dshSessionId: 'external',
      traceId: TRACE_ID, attemptId: TRACE_ID, endSeq: 12, stopped: false,
    };
    harness.traceOwnedByCurrentAccount = true;
    harness.message.metadata = {
      ...harness.message.metadata, seq: 10, dshSessionId: 'external', externalSource: CoworkSessionSource.DshExternal,
      externalUsagePending: ticket,
    };
    return ticket;
  };

  test('recovers marked external usage without proxy stats and leaves a later prompt alone', async () => {
    const h = createHarness();
    const ticket = pendingExternalTurn(h);
    h.stats = null;
    h.latestMessage = { ...h.message, id: 'new', metadata: { llmTrace: { traceId: RELATED_TRACE_ID, startedAt: 2 } } };
    h.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 0, data: summary(1) }));
    await Promise.all([h.service.settleExternalTurn(ticket), h.service.settleExternalTurn(ticket)]);
    await h.service.settleExternalTurn(ticket);
    expect(h.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(h.latestMessage.metadata?.turnUsage).toBeUndefined();
    expect(h.message.metadata?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Settled);
    expect(h.message.metadata?.externalUsagePending).toBeUndefined();
  });

  test('only clears a trusted empty external ledger after checking account, environment and message identity', async () => {
    const h = createHarness();
    const ticket = pendingExternalTurn(h);
    h.stats = null;
    h.traceOwnedByCurrentAccount = false;
    await h.service.settleExternalTurn(ticket);
    h.traceOwnedByCurrentAccount = true;
    await h.service.settleExternalTurn({ ...ticket, userMessageId: 'not-original' });
    await h.service.settleExternalTurn({ ...ticket, sessionId: 'not-original' });
    expect(h.fetchWithAuth).not.toHaveBeenCalled();
    h.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 0, data: {
      traceId: TRACE_ID, requestCount: 0, creditsUsed: 0,
    } }));
    await h.service.settleExternalTurn(ticket);
    const requests = h.fetchWithAuth.mock.calls.length;
    expect(requests).toBeGreaterThan(0);
    expect(h.message.metadata?.externalUsagePending).toBeUndefined();
    expect(h.message.metadata?.turnUsage).toBeUndefined();
    await h.service.settleExternalTurn(ticket);
    expect(h.fetchWithAuth).toHaveBeenCalledTimes(requests);
  });

  test.each(['network', 'lagging', 'media'])('keeps external work pending after %s and recovers on retry', async failure => {
    const h = createHarness();
    const ticket = pendingExternalTurn(h);
    h.fetchWithAuth.mockImplementation(async () => {
      if (failure === 'network') throw new Error('offline');
      return jsonResponse({ code: 0, data: { ...summary(failure === 'lagging' ? 2 : 3), mediaPending: failure === 'media' } });
    });
    await h.service.settleExternalTurn(ticket);
    expect(h.message.metadata?.externalUsagePending).toEqual(ticket);
    expect(h.message.metadata?.turnUsage?.status).toBe(failure === 'network' ? CoworkTurnUsageStatus.Failed : CoworkTurnUsageStatus.Partial);
    h.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 0, data: summary(3) }));
    await h.service.settleExternalTurn(ticket);
    expect(h.message.metadata?.externalUsagePending).toBeUndefined();
    expect(h.message.metadata?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Settled);
  });

  test('an old response cannot discharge the pending work of a manual retry', async () => {
    const h = createHarness();
    const first = pendingExternalTurn(h);
    const response = deferred<Response>();
    h.fetchWithAuth.mockReturnValueOnce(response.promise);
    const settling = h.service.settleExternalTurn(first);
    const retry = { ...first, attemptId: RELATED_TRACE_ID, endSeq: 18 };
    h.message.metadata = {
      ...h.message.metadata, externalUsagePending: retry,
      llmTrace: { traceId: TRACE_ID, startedAt: 1, relatedTraceIds: [RELATED_TRACE_ID] },
    };
    response.resolve(jsonResponse({ code: 0, data: summary(3) }));
    await settling;
    expect(h.message.metadata?.externalUsagePending).toEqual(retry);
    expect(h.message.metadata?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Pending);
    h.stats = null;
    h.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: { ...summary(1), traceId: RELATED_TRACE_ID } }));
    await h.service.settleExternalTurn(retry);
    expect(h.message.metadata?.externalUsagePending).toBeUndefined();
    expect(h.message.metadata?.turnUsage?.requestCount).toBe(4);
  });

  const ledgerLocation = {
    found: true, sessionId: 'external/session+1', turnId: TRACE_ID,
    startDate: '2026-12-27', endDate: '2026-12-28', snapshotId: '234567:2001',
  };

  test.each([
    [CoworkTurnUsageBillingScope.Personal, undefined, '/api/user'],
    [CoworkTurnUsageBillingScope.Enterprise, 12, '/api/enterprise/12'],
  ] as const)('refreshes a truncated %s trace from a single complete ledger snapshot', async (billingScope, enterpriseId, path) => {
    const harness = createHarness({ enterpriseId });
    harness.stats = null;
    const partial = { ...summary(1000, 1130.255416), billingScope, displayCreditsUsed: 1130.22,
      status: CoworkTurnUsageStatus.Partial, observedCompletedRequests: 1260, sessionTpsTenths: 2830 };
    harness.message.metadata = { ...harness.message.metadata, turnUsage: { ...partial, inputTokens: 1000,
      totalTokens: 1050, updatedAt: 1 } };
    const full = { ...summary(1260, 1234.56789), billingScope, displayCreditsUsed: 1234.51 };
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: partial }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: ledgerLocation }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: { summary: full, calls: { total: 1260, items: [{}] } } }));
    const result = await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(result).toMatchObject({ ...full, status: CoworkTurnUsageStatus.Settled, sessionTpsTenths: 2830 });
    expect(harness.message.metadata?.turnUsage).toEqual(result);
    const urls = harness.fetchWithAuth.mock.calls.map(([url]) => new URL(url));
    expect(urls.map(url => url.pathname).slice(1)).toEqual([
      path + '/usage-conversations/locate', path + '/usage-conversations/turn',
    ]);
    expect(urls[1].searchParams.get('traceId')).toBe(TRACE_ID);
    expect(Object.fromEntries(urls[2].searchParams)).toEqual({
      sessionId: ledgerLocation.sessionId, turnId: TRACE_ID, startDate: ledgerLocation.startDate,
      endDate: ledgerLocation.endDate, snapshotId: ledgerLocation.snapshotId, pageSize: '1', keyfrom: 'lobsterai',
    });
  });

  test('does not query a second ledger page after losing the session during locate', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(1000) }))
      .mockImplementationOnce(async () => {
        harness.owner = 'account-b';
        return jsonResponse({ code: 0, data: ledgerLocation });
      });
    expect(await harness.service.refresh(SESSION_ID, MESSAGE_ID)).toBeNull();
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(2);
    expect(harness.updateMessage).not.toHaveBeenCalled();
    expect(harness.events).toHaveLength(0);
  });

  test.each([
    { code: 404 },
    { code: 0, data: { summary: { ...summary(1260), traceId: RELATED_TRACE_ID }, calls: { total: 1260 } } },
    { code: 0, data: { summary: { ...summary(1260), billingScope: CoworkTurnUsageBillingScope.Enterprise }, calls: { total: 1260 } } },
    { code: 0, data: { summary: summary(1260), calls: { total: 1261 } } },
    { code: 0, data: { summary: summary(1260, 0), calls: { total: 1260 } } },
  ])('keeps a verified lower bound on an unavailable or mismatched ledger (%#)', async detail => {
    const harness = createHarness();
    harness.stats = { requests: 1260, completed: 1260 };
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(1000) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: ledgerLocation }))
      .mockResolvedValueOnce(jsonResponse(detail));
    expect(await harness.service.refresh(SESSION_ID, MESSAGE_ID)).toMatchObject({
      status: CoworkTurnUsageStatus.Partial, requestCount: 1000, observedCompletedRequests: 1260, creditsUsed: 12.5,
    });
  });

  test('reads the message once before the request and checks the latest row before saving', async () => {
    const harness = createHarness();
    const pending = deferred<Response>();
    harness.fetchWithAuth.mockReturnValueOnce(pending.promise);
    const refresh = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(harness.getStore).toHaveBeenCalledTimes(1);
    harness.message = { ...harness.message, metadata: { ...harness.message.metadata, skillIds: ['new'] } };
    pending.resolve(jsonResponse({ code: 0, data: summary(3) }));
    await refresh;
    expect(harness.getStore).toHaveBeenCalledTimes(2);
    expect(harness.message.metadata).toMatchObject({ skillIds: ['new'], turnUsage: { requestCount: 3 } });
  });

  test('a completion joining a manual refresh saves the rate without a second ledger call', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
    const refresh = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    harness.service.observeSessionStats(SESSION_ID, { turns: 1, steps: 1, llmMs: 1_200, toolMs: 0,
      ttftMs: 200, ttftSteps: 1, decodeMs: 1_000, decodeTokens: 8 });
    await Promise.all([refresh, harness.service.settleLatestTurn(SESSION_ID)]);
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.message.metadata?.turnUsage?.sessionTpsTenths).toBe(80);
  });

  test('a changed account cannot contribute a previous account’s speed sample', async () => {
    let epoch = 1;
    const harness = createHarness({ captureSessionAccess: () => {
      const captured = epoch;
      return () => epoch === captured;
    } });
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
    harness.service.observeSessionStats(SESSION_ID, { turns: 1, steps: 1, llmMs: 1_200, toolMs: 0,
      ttftMs: 200, ttftSteps: 1, decodeMs: 1_000, decodeTokens: 8 });
    epoch++;
    await harness.service.settleLatestTurn(SESSION_ID);
    expect(harness.message.metadata?.turnUsage?.sessionTpsTenths).toBeUndefined();
  });

  test('retains the session decode rate at completion across later ledger refreshes', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 0, data: summary(3) }));
    const stats = { turns: 3, steps: 6, llmMs: 12_000, toolMs: 8_000, ttftMs: 2_000, ttftSteps: 6,
      decodeMs: 1_000, decodeTokens: 103 };
    harness.service.observeSessionStats(SESSION_ID, stats);
    await harness.service.settleLatestTurn(SESSION_ID);
    expect(harness.message.metadata?.turnUsage?.sessionTpsTenths).toBe(1_030);
    harness.service.observeSessionStats(SESSION_ID, { ...stats, decodeTokens: 246 });
    await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(harness.message.metadata?.turnUsage?.sessionTpsTenths).toBe(1_030);
  });

  test('settles a finished turn from the server ledger and keeps existing metadata', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledWith(
      `https://server.test/api/usage/llm-traces/${TRACE_ID}?since=1790000000000&keyfrom=lobsterai`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(harness.events.map(event => event.turnUsage?.status)).toEqual([
      CoworkTurnUsageStatus.Pending,
      CoworkTurnUsageStatus.Settled,
    ]);
    expect(harness.message.metadata).toMatchObject({
      skillIds: ['docx'],
      llmTrace: { traceId: TRACE_ID },
      turnUsage: {
        status: CoworkTurnUsageStatus.Settled,
        requestCount: 3,
        creditsUsed: 12.5,
        inputTokens: 1_000,
        totalTokens: 1_050,
        observedCompletedRequests: 3,
      },
    });
  });

  test('times out a stalled summary body and allows a later refresh', async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    harness.fetchWithAuth.mockImplementationOnce(async (_url, init) => new Response(new ReadableStream({
      start: controller => init?.signal?.addEventListener('abort', () => controller.error(new Error('Aborted')), { once: true }),
    })));
    try {
      const stalled = harness.service.refresh(SESSION_ID, MESSAGE_ID);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(harness.fetchWithAuth.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect((await stalled)?.status).toBe(CoworkTurnUsageStatus.Failed);
      expect(vi.getTimerCount()).toBe(0);

      harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
      expect((await harness.service.refresh(SESSION_ID, MESSAGE_ID))?.status).toBe(CoworkTurnUsageStatus.Settled);
      expect(harness.fetchWithAuth).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test('settles a stop during tool execution without another model completion', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleStoppedTurn(SESSION_ID, {
      userMessageId: MESSAGE_ID, traceId: TRACE_ID, runIds: ['stopped-run'],
    });

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.events.map(event => event.turnUsage?.status)).toEqual([
      CoworkTurnUsageStatus.Pending, CoworkTurnUsageStatus.Settled,
    ]);
    expect(harness.message.metadata).toMatchObject({
      skillIds: ['docx'],
      turnUsage: { creditsUsed: 12.5, observedRequests: 3 },
    });
  });

  test('waits for cancelled requests to reach the ledger even when all successful requests are billed', async () => {
    const harness = createHarness();
    harness.stats = { requests: 3, completed: 2 };
    harness.fetchWithAuth
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2, 8) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2, 8) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    const settling = harness.service.settleStoppedTurn(SESSION_ID);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Pending, observedRequests: 3,
    });
    await settling;

    expect(harness.sleep.mock.calls).toEqual([[1_500], [3_000]]);
    expect(harness.events.some(event => event.turnUsage?.status === CoworkTurnUsageStatus.Partial
      && event.turnUsage.creditsUsed === 8)).toBe(true);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled, requestCount: 3, creditsUsed: 12.5,
      observedCompletedRequests: 2, observedRequests: 3,
    });
  });

  test('bounds stop retries and settles to confirmed completed requests when cancelled stream is unbilled', async () => {
    const harness = createHarness();
    harness.stats = { requests: 3, completed: 2 };
    harness.fetchWithAuth
      .mockImplementation(async () => jsonResponse({ code: 0, data: summary(2) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(1) }));

    await harness.service.settleStoppedTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(4);
    expect(harness.sleep.mock.calls).toEqual([[1_500], [3_000], [5_000]]);
    expect(harness.events.filter(event => event.turnUsage?.status === CoworkTurnUsageStatus.Partial)
      .every(event => event.turnUsage?.requestCount === 2)).toBe(true);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled, requestCount: 2, observedCompletedRequests: 2, observedRequests: 3,
    });

    // Even after restart with no in-memory stats, refreshing stays Settled and still picks up a late 3rd row.
    harness.stats = null;
    await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(harness.message.metadata?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Settled);

    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
    await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled, requestCount: 3, observedRequests: 3,
    });
  });

  test('keeps stopped turn partial after retries when a completed request is still missing from the ledger', async () => {
    const harness = createHarness();
    harness.stats = { requests: 3, completed: 2 };
    harness.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 0, data: summary(1) }));

    await harness.service.settleStoppedTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(4);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Partial, requestCount: 1, observedCompletedRequests: 2, observedRequests: 3,
    });
    harness.stats = null;
    await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(harness.message.metadata?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Partial);

    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2) }));
    await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled, requestCount: 2, observedCompletedRequests: 2,
    });
  });

  test('skips settlement when every request failed before billing and clears unbilled stop ledgers', async () => {
    const failedHarness = createHarness();
    failedHarness.stats = { requests: 4, completed: 0, completedBilled: 0, unbilledFailed: 4 };

    await failedHarness.service.settleLatestTurn(SESSION_ID);

    expect(failedHarness.fetchWithAuth).not.toHaveBeenCalled();
    expect(failedHarness.events).toEqual([]);
    expect(failedHarness.message.metadata?.turnUsage).toBeUndefined();

    // A stopped turn with historical unbilled retries only waits on billable candidates, not failed retries.
    const retriedStop = createHarness();
    retriedStop.stats = { requests: 5, completed: 2, completedBilled: 2, unbilledFailed: 3 };
    retriedStop.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2) }));

    await retriedStop.service.settleStoppedTurn(SESSION_ID);

    expect(retriedStop.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(retriedStop.sleep).not.toHaveBeenCalled();
    expect(retriedStop.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled, requestCount: 2, observedCompletedRequests: 2, observedRequests: 2,
    });
  });

  test('settles when zero-token completions are skipped by the personal server ledger', async () => {
    const harness = createHarness();
    harness.stats = { requests: 3, completed: 3, completedBilled: 2, unbilledFailed: 0 };
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2) }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled, requestCount: 2, observedCompletedRequests: 2,
    });
  });

  test('uses the stopped trace when the next prompt is already the latest user message', async () => {
    const harness = createHarness();
    harness.latestMessage = { ...harness.message, id: 'next-turn', metadata: {
      llmTrace: { traceId: RELATED_TRACE_ID, startedAt: 2000 },
    } };
    harness.message = { ...harness.message, id: 'reconciled-stopped-message' };
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleStoppedTurn(SESSION_ID, {
      userMessageId: MESSAGE_ID, traceId: TRACE_ID, runIds: ['stopped-run'],
    });

    expect(harness.events.at(-1)?.messageId).toBe('reconciled-stopped-message');
    expect(harness.message.metadata?.turnUsage?.creditsUsed).toBe(12.5);
    expect(harness.latestMessage.metadata?.turnUsage).toBeUndefined();
  });

  test('binds a stopped native run using the run ids captured before cleanup', async () => {
    const harness = createHarness({ metadata: {} });
    harness.claimNativeRunTurnUsage.mockReturnValueOnce({
      trace: { traceId: TRACE_ID, startedAt: 1_000 }, mediaTaskIds: [],
    });
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleStoppedTurn(SESSION_ID, { runIds: ['native-run'], startedAt: 1_000 });

    expect(harness.claimNativeRunTurnUsage).toHaveBeenCalledWith(['native-run']);
    expect(harness.message.metadata).toMatchObject({
      llmTrace: { traceId: TRACE_ID }, turnUsage: { creditsUsed: 12.5 },
    });
  });

  test('does not fall back to another prompt when the stopped trace has been deleted', async () => {
    const harness = createHarness();
    harness.message = { ...harness.message, id: 'next-turn', metadata: {
      llmTrace: { traceId: RELATED_TRACE_ID, startedAt: 2_000 },
    } };

    await harness.service.settleStoppedTurn(SESSION_ID, {
      userMessageId: MESSAGE_ID, traceId: TRACE_ID, runIds: ['stopped-run'],
    });

    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  test('stops retrying a cancelled turn when the signed-in account changes', async () => {
    const harness = createHarness();
    harness.stats = { requests: 3, completed: 2 };
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2, 8) }));
    harness.sleep.mockImplementationOnce(async () => { harness.owner = 'account-b:2'; });

    await harness.service.settleStoppedTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.events.at(-1)?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Partial, creditsUsed: 8, observedRequests: 3,
    });
  });

  test('clears temporary pending usage when a first-request stop confirms an empty ledger, and still accepts late completion', async () => {
    const harness = createHarness();
    harness.stats = { requests: 1, completed: 0 };
    harness.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 0, data: {
      traceId: TRACE_ID, requestCount: 0, creditsUsed: 0,
    } }));

    await harness.service.settleStoppedTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(4);
    expect(harness.message.metadata?.turnUsage).toBeUndefined();
    expect(harness.message.metadata?.llmTrace).toMatchObject({ traceId: TRACE_ID });
    expect(harness.events.at(-1)?.turnUsage).toBeNull();

    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(1) }));
    await harness.service.refreshExactTrace({ traceId: TRACE_ID, sessionId: SESSION_ID, owner: harness.owner });
    expect(harness.message.metadata?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Settled);
  });

  test('persists failed on server error for a first-request stop and clears on same-account empty retry only', async () => {
    const harness = createHarness();
    harness.stats = { requests: 1, completed: 0 };
    harness.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 5000 }, 500));

    await harness.service.settleStoppedTurn(SESSION_ID);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Failed, observedCompletedRequests: 0, observedRequests: 1,
    });

    // Cross-account / unknown ownership empty ledger must not clear the Failed placeholder.
    harness.stats = null;
    harness.traceOwnedByCurrentAccount = false;
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: {
      traceId: TRACE_ID, requestCount: 0, creditsUsed: 0,
    } }));
    await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(harness.message.metadata?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Failed);

    // Owned trace returning an empty ledger clears the stale Failed placeholder.
    harness.traceOwnedByCurrentAccount = true;
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: {
      traceId: TRACE_ID, requestCount: 0, creditsUsed: 0,
    } }));
    await expect(harness.service.refresh(SESSION_ID, MESSAGE_ID)).resolves.toBeNull();
    expect(harness.message.metadata?.turnUsage).toBeUndefined();
    expect(harness.events.at(-1)?.turnUsage).toBeNull();
  });

  test('skips a stop before any package-model request was sent', async () => {
    const harness = createHarness();
    harness.stats = null;
    await harness.service.settleStoppedTurn(SESSION_ID);
    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  test('a stop during a summary fetch still records cancelled requests in the trailing refresh', async () => {
    const harness = createHarness();
    harness.stats = { requests: 3, completed: 2 };
    let resolveFetch!: (response: Response) => void;
    harness.fetchWithAuth
      .mockReturnValueOnce(new Promise(resolve => { resolveFetch = resolve; }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
    const first = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    const stopped = harness.service.settleStoppedTurn(SESSION_ID);
    resolveFetch(jsonResponse({ code: 0, data: summary(2) }));
    await Promise.all([first, stopped]);

    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled, observedRequests: 3, requestCount: 3,
    });
  });

  test('binds the traces an IM/cron run reported to its synced user message', async () => {
    const harness = createHarness({ metadata: { localMediaAttachments: [] } });
    harness.claimNativeRunTurnUsage.mockReturnValueOnce({
      trace: { traceId: TRACE_ID, startedAt: 1_790_000_000_000 },
      mediaTaskIds: ['7'],
      modelPreset: { modelPresetId: 'balanced', resolvedModelId: 'deepseek-flash-YoudaoInner' },
    });
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleLatestTurn(SESSION_ID, { runIds: ['run-1'] });

    expect(harness.claimNativeRunTurnUsage).toHaveBeenCalledWith(['run-1']);
    expect(harness.fetchWithAuth).toHaveBeenCalledWith(
      `https://server.test/api/usage/llm-traces/${TRACE_ID}?since=1790000000000&mediaTaskIds=7&keyfrom=lobsterai`,
      expect.anything(),
    );
    expect(harness.message.metadata).toMatchObject({
      localMediaAttachments: [],
      llmTrace: { traceId: TRACE_ID, startedAt: 1_790_000_000_000 },
      turnMediaTaskIds: ['7'],
      modelPresetId: 'balanced',
      resolvedModelId: 'deepseek-flash-YoudaoInner',
      turnUsage: { status: CoworkTurnUsageStatus.Settled, requestCount: 3 },
    });
  });

  test('settles manual and automatic cron executions independently with their flagship preset', async () => {
    const harness = createHarness({ metadata: {} });
    harness.claimNativeRunTurnUsage.mockImplementation(claimNativeRunTurnUsage);
    harness.stats = { requests: 1, completed: 1 };
    const messages: CoworkMessage[] = [];
    for (const [index, traceId] of [TRACE_ID, RELATED_TRACE_ID].entries()) {
      const runId = `cron-run-${index}`;
      const startedAt = 1_000 + index * 120_000;
      harness.message = {
        id: `cron-user-${index}`, type: 'user', content: '[cron:job-1] decorated runtime prompt',
        timestamp: startedAt, metadata: {},
      };
      expect(recordNativeRunLlmTrace({
        runId, traceId, sessionKey: `agent:main:cron:job-1:run:${runId}`,
        trigger: 'cron', jobId: 'job-1', jobTitle: '报数', userMessage: '每1分钟报一下当前时间',
        virtualModelId: 'yd-ultra', model: 'glm-5.3',
      }, startedAt)).toBe(true);
      const headers = getLlmUsageHeaders(`00-${traceId}-1111111111111111-01`, 'glm-5.3');
      expect(headers).toMatchObject({
        [LlmUsageHeader.Session]: 'cron:job-1', [LlmUsageHeader.Turn]: traceId,
        [LlmUsageHeader.ModelPreset]: 'ultimate',
      });
      expect(decodeURIComponent(headers[LlmUsageHeader.UserMessage])).toBe('每1分钟报一下当前时间');
      harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({
        code: 0, data: { ...summary(1, 11.8 + index), traceId, models: ['glm-5.3'] },
      }));
      await harness.service.settleLatestTurn(SESSION_ID, { runIds: [runId], startedAt });
      messages.push(harness.message);
      expect(harness.message.metadata).toMatchObject({
        modelPresetId: 'ultimate', resolvedModelId: 'glm-5.3', llmTrace: { traceId, startedAt },
        turnUsage: { status: CoworkTurnUsageStatus.Settled, requestCount: 1, creditsUsed: 11.8 + index },
      });
    }
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(2);
    expect(messages[0].metadata?.turnUsage).toMatchObject({ traceId: TRACE_ID, creditsUsed: 11.8 });
    expect(messages[1].metadata?.turnUsage).toMatchObject({ traceId: RELATED_TRACE_ID, creditsUsed: 12.8 });
  });

  test('does not charge an earlier turn when the run message has not synced yet', async () => {
    const harness = createHarness({ metadata: {} });
    harness.conversation = [harness.message, {
      id: 'assistant-1', type: 'assistant', content: 'earlier reply', timestamp: 1_500, metadata: {},
    }];
    harness.claimNativeRunTurnUsage.mockReturnValueOnce({ trace: { traceId: TRACE_ID, startedAt: 2_100 }, mediaTaskIds: [] });

    await harness.service.settleLatestTurn(SESSION_ID, { runIds: ['run-1'], startedAt: 2_000 });

    expect(harness.message.metadata).toEqual({});
    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
  });

  test('binds a reply stamped before the trace report but after the run started', async () => {
    const harness = createHarness({ metadata: {} });
    harness.conversation = [harness.message, {
      id: 'assistant-1', type: 'assistant', content: 'reply', timestamp: 2_050, metadata: {},
    }];
    // The plugin reports the trace asynchronously, after OpenClaw stamped the reply.
    harness.claimNativeRunTurnUsage.mockReturnValueOnce({ trace: { traceId: TRACE_ID, startedAt: 2_080 }, mediaTaskIds: [] });
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleLatestTurn(SESSION_ID, { runIds: ['run-1'], startedAt: 2_000 });

    expect(harness.message.metadata?.turnUsage).toMatchObject({ status: CoworkTurnUsageStatus.Settled });
  });

  test('stores usage on the copy of a message that IM history sync replaced meanwhile', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockImplementationOnce(async () => {
      harness.message = { ...harness.message, id: 'user-2', metadata: { ...harness.message.metadata } };
      return jsonResponse({ code: 0, data: summary(3) });
    });

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.message.metadata?.turnUsage).toMatchObject({ status: CoworkTurnUsageStatus.Settled });
    expect(harness.events.at(-1)).toMatchObject({ messageId: 'user-2' });
  });

  test('keeps the trace of a desktop prompt sent into an IM session', async () => {
    const harness = createHarness();
    harness.claimNativeRunTurnUsage.mockReturnValueOnce({
      trace: { traceId: RELATED_TRACE_ID, startedAt: 1 },
      mediaTaskIds: [],
    });
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleLatestTurn(SESSION_ID, { runIds: ['run-1'] });

    expect(harness.message.metadata?.llmTrace).toEqual({ traceId: TRACE_ID, startedAt: 1_790_000_000_000 });
    expect(harness.fetchWithAuth.mock.calls[0][0]).toContain(`/llm-traces/${TRACE_ID}?`);
  });

  test('sums every attempt trace of a retried cron run', async () => {
    const harness = createHarness({
      metadata: {
        llmTrace: { traceId: TRACE_ID, startedAt: 1_790_000_000_000, relatedTraceIds: [RELATED_TRACE_ID] },
        turnMediaTaskIds: ['7'],
      },
    });
    harness.statsByTrace = {
      [TRACE_ID]: { requests: 3, completed: 3 },
      [RELATED_TRACE_ID]: { requests: 1, completed: 1 },
    };
    harness.fetchWithAuth
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: { ...summary(1, 2), traceId: RELATED_TRACE_ID } }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth.mock.calls.map(call => call[0])).toEqual([
      `https://server.test/api/usage/llm-traces/${TRACE_ID}?since=1790000000000&mediaTaskIds=7&keyfrom=lobsterai`,
      `https://server.test/api/usage/llm-traces/${RELATED_TRACE_ID}?since=1790000000000&keyfrom=lobsterai`,
    ]);
    expect(harness.message.metadata?.turnUsage).toMatchObject({
      traceId: TRACE_ID,
      status: CoworkTurnUsageStatus.Settled,
      requestCount: 4,
      creditsUsed: 14.5,
      totalTokens: 2_100,
      observedCompletedRequests: 4,
    });
  });

  test('fails a multi-trace turn when one of its traces cannot be fetched', async () => {
    const harness = createHarness({
      metadata: { llmTrace: { traceId: TRACE_ID, startedAt: 1, relatedTraceIds: [RELATED_TRACE_ID] } },
    });
    harness.fetchWithAuth.mockImplementation(async url => (
      url.includes(RELATED_TRACE_ID)
        ? jsonResponse({ code: 5000 }, 500)
        : jsonResponse({ code: 0, data: summary(3) })
    ));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.message.metadata?.turnUsage).toMatchObject({ status: CoworkTurnUsageStatus.Failed });
  });

  test('skips turns that made no LobsterAI model requests', async () => {
    const harness = createHarness();
    harness.stats = null;

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  test('skips user messages without a trace', async () => {
    const harness = createHarness({ metadata: {} });

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
  });

  test('retries once when the ledger has fewer requests than the proxy completed', async () => {
    const harness = createHarness();
    harness.fetchWithAuth
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2) }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.sleep).toHaveBeenCalledTimes(1);
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(2);
    expect(harness.message.metadata?.turnUsage).toMatchObject({ status: CoworkTurnUsageStatus.Settled, requestCount: 3 });
  });

  test('stores a partial summary when the ledger still lags after the retry', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockImplementation(async () => jsonResponse({ code: 0, data: summary(2) }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.message.metadata?.turnUsage).toMatchObject({ status: CoworkTurnUsageStatus.Partial, requestCount: 2 });
  });

  test('stores a failed state that the user can retry', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 4000, message: 'bad' }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.message.metadata?.turnUsage).toMatchObject({
      traceId: TRACE_ID,
      status: CoworkTurnUsageStatus.Failed,
      requestCount: 0,
    });

    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
    const refreshed = await harness.service.refresh(SESSION_ID, MESSAGE_ID);

    expect(refreshed?.status).toBe(CoworkTurnUsageStatus.Settled);
    expect(harness.message.metadata?.turnUsage).toMatchObject({ status: CoworkTurnUsageStatus.Settled });
  });

  test('a failed refresh keeps a summary that was already fetched', async () => {
    const harness = createHarness();
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
    await harness.service.settleLatestTurn(SESSION_ID);
    harness.updateMessage.mockClear();
    harness.fetchWithAuth.mockRejectedValueOnce(new Error('offline'));

    const refreshed = await harness.service.refresh(SESSION_ID, MESSAGE_ID);

    expect(refreshed?.status).toBe(CoworkTurnUsageStatus.Settled);
    expect(harness.updateMessage).not.toHaveBeenCalled();
    expect(harness.events.at(-1)?.turnUsage?.status).toBe(CoworkTurnUsageStatus.Settled);
  });

  test('does not request the server without a signed-in account', async () => {
    const harness = createHarness({ signedIn: false });

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
    expect(harness.message.metadata?.turnUsage).toMatchObject({ status: CoworkTurnUsageStatus.Failed });
  });

  test('shares one request between concurrent settlements of the same message', async () => {
    const harness = createHarness();
    let resolveFetch: (response: Response) => void = () => {};
    harness.fetchWithAuth.mockReturnValueOnce(new Promise(resolve => {
      resolveFetch = resolve;
    }));

    const first = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    const second = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    resolveFetch(jsonResponse({ code: 0, data: summary(3) }));

    await expect(first).resolves.toMatchObject({ requestCount: 3 });
    await expect(second).resolves.toMatchObject({ requestCount: 3 });
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
  });

  test('rejects inaccessible sessions before reading messages or fetching usage', async () => {
    const harness = createHarness({ captureSessionAccess: () => () => false });

    await harness.service.settleLatestTurn(SESSION_ID);
    await expect(harness.service.refresh(SESSION_ID, MESSAGE_ID)).resolves.toBeNull();
    await expect(harness.service.refreshExactTrace({
      traceId: TRACE_ID, sessionId: SESSION_ID, owner: harness.owner,
    })).resolves.toBeNull();

    expect(harness.getStore).not.toHaveBeenCalled();
    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
    expect(harness.updateMessage).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  test('does not return a cached summary after access changes while fetching', async () => {
    let allowed = true;
    const harness = createHarness({ captureSessionAccess: () => () => allowed });
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));
    await harness.service.refresh(SESSION_ID, MESSAGE_ID);
    harness.updateMessage.mockClear();
    harness.events.length = 0;
    const response = deferred<Response>();
    harness.fetchWithAuth.mockReturnValueOnce(response.promise);

    const request = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    allowed = false;
    response.resolve(jsonResponse({ code: 4000 }));

    await expect(request).resolves.toBeNull();
    expect(harness.updateMessage).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  test('drops a summary when access changes while reading the response body', async () => {
    let allowed = true;
    const harness = createHarness({ captureSessionAccess: () => () => allowed });
    const body = deferred<unknown>();
    const reading = deferred<void>();
    const response = jsonResponse(null);
    vi.spyOn(response, 'json').mockImplementation(() => {
      reading.resolve();
      return body.promise;
    });
    harness.fetchWithAuth.mockResolvedValueOnce(response);

    const request = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    await reading.promise;
    allowed = false;
    body.resolve({ code: 0, data: summary(3) });

    await expect(request).resolves.toBeNull();
    expect(harness.updateMessage).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  test('persists pending before access changes and never writes a result after access is revoked', async () => {
    let allowed = true;
    const harness = createHarness({ captureSessionAccess: () => () => allowed });
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(2) }));
    harness.sleep.mockImplementationOnce(async () => { allowed = false; });

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.updateMessage).toHaveBeenCalledTimes(1);
    expect(harness.updateMessage.mock.calls[0][2].metadata.turnUsage.status).toBe(CoworkTurnUsageStatus.Pending);
    expect(harness.events.map(event => event.turnUsage?.status)).toEqual([CoworkTurnUsageStatus.Pending]);
  });

  test('media-only usage includes task ids and keeps the access fence during an empty-ledger retry', async () => {
    let allowed = true;
    const harness = createHarness({ captureSessionAccess: () => () => allowed });
    harness.stats = null;
    harness.service.recordMediaTask(SESSION_ID, MESSAGE_ID, '123');
    harness.updateMessage.mockClear();
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: {
      ...summary(0, 0), models: [], uncachedInputTokens: 0, cacheReadTokens: 0, outputTokens: 0,
    } }));
    harness.sleep.mockImplementationOnce(async () => { allowed = false; });

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(new URL(harness.fetchWithAuth.mock.calls[0][0]).searchParams.get('mediaTaskIds')).toBe('123');
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.updateMessage).toHaveBeenCalledTimes(1);
    expect(harness.updateMessage.mock.calls[0][2].metadata.turnUsage.status).toBe(CoworkTurnUsageStatus.Pending);
    expect(harness.events.map(event => event.turnUsage?.status)).toEqual([CoworkTurnUsageStatus.Pending]);
    harness.service.recordMediaTask(SESSION_ID, MESSAGE_ID, '456');
    expect(harness.message.metadata?.turnMediaTaskIds).toEqual(['123']);
  });

  test('reentry after an account change does not share or remove a newer in-flight request', async () => {
    let epoch = 0;
    const harness = createHarness({ captureSessionAccess: () => {
      const captured = epoch;
      return () => captured === epoch;
    } });
    const oldResponse = deferred<Response>();
    const currentResponse = deferred<Response>();
    harness.fetchWithAuth.mockReturnValueOnce(oldResponse.promise).mockReturnValueOnce(currentResponse.promise);

    const oldRequest = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    epoch += 1;
    const currentRequest = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    oldResponse.resolve(jsonResponse({ code: 0, data: summary(3, 100) }));
    await expect(oldRequest).resolves.toBeNull();
    const joinedRequest = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    expect(joinedRequest).toBe(currentRequest);
    currentResponse.resolve(jsonResponse({ code: 0, data: summary(3, 20) }));

    await expect(currentRequest).resolves.toMatchObject({ creditsUsed: 20 });
    await expect(joinedRequest).resolves.toMatchObject({ creditsUsed: 20 });
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(2);
    expect(harness.updateMessage).toHaveBeenCalledTimes(1);
    expect(harness.events.map(event => event.turnUsage?.creditsUsed)).toEqual([20]);
  });

  test('ignores refresh requests for unknown or non-user messages', async () => {
    const harness = createHarness();

    await expect(harness.service.refresh(SESSION_ID, 'missing')).resolves.toBeNull();
    harness.message.type = 'assistant';
    await expect(harness.service.refresh(SESSION_ID, MESSAGE_ID)).resolves.toBeNull();
    expect(harness.fetchWithAuth).not.toHaveBeenCalled();
  });

  test('allows an explicit manual refresh of a fork copy without selecting it for background refresh', async () => {
    const harness = createHarness();
    harness.isForkCopy = true;
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(3) }));

    await expect(harness.service.refreshExactTrace({ traceId: TRACE_ID, sessionId: SESSION_ID, owner: harness.owner })).resolves.toBeNull();
    await expect(harness.service.refresh(SESSION_ID, MESSAGE_ID)).resolves.toMatchObject({ requestCount: 3 });
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
  });

  test('refreshes the exact earlier trace after the next turn starts and its message is replaced', async () => {
    const harness = createHarness();
    harness.latestMessage = { ...harness.message, id: 'next-turn', metadata: { llmTrace: { traceId: RELATED_TRACE_ID, startedAt: 2000 } } };
    harness.fetchWithAuth.mockImplementationOnce(async () => {
      harness.message = { ...harness.message, id: 'reconciled-prior-turn' };
      return jsonResponse({ code: 0, data: summary(4) });
    });

    await harness.service.refreshExactTrace({ traceId: TRACE_ID, sessionId: SESSION_ID, owner: harness.owner });

    expect(harness.message.metadata?.turnUsage).toMatchObject({ requestCount: 4 });
    expect(harness.latestMessage.metadata?.turnUsage).toBeUndefined();
    expect(harness.events.at(-1)?.messageId).toBe('reconciled-prior-turn');
  });

  test('coalesces completions during a summary fetch into a trailing refresh', async () => {
    const harness = createHarness();
    harness.active = true;
    let resolveFetch!: (response: Response) => void;
    harness.fetchWithAuth
      .mockReturnValueOnce(new Promise(resolve => { resolveFetch = resolve; }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(5) }));
    const first = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    const origin = { traceId: TRACE_ID, sessionId: SESSION_ID, owner: harness.owner };
    const second = harness.service.refreshExactTrace(origin);
    const third = harness.service.refreshExactTrace(origin);
    resolveFetch(jsonResponse({ code: 0, data: summary(3) }));

    const results = await Promise.all([first, second, third]);

    expect(results.every(result => result?.requestCount === 5)).toBe(true);
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(2);
    expect(harness.message.metadata?.turnUsage).toMatchObject({ requestCount: 5 });
  });

  test('cancels a queued exact-trace refresh when session access is revoked', async () => {
    let allowed = true;
    const harness = createHarness({ captureSessionAccess: () => () => allowed });
    const response = deferred<Response>();
    harness.fetchWithAuth.mockReturnValueOnce(response.promise);

    const first = harness.service.refresh(SESSION_ID, MESSAGE_ID);
    const second = harness.service.refreshExactTrace({
      traceId: TRACE_ID, sessionId: SESSION_ID, owner: harness.owner,
    });
    allowed = false;
    response.resolve(jsonResponse({ code: 0, data: summary(3) }));

    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBeNull();
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.updateMessage).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  test('discards a late summary when the account changes before its body is read', async () => {
    const harness = createHarness();
    const origin = { traceId: TRACE_ID, sessionId: SESSION_ID, owner: harness.owner };
    const response = jsonResponse({ code: 0, data: summary(4) });
    vi.spyOn(response, 'json').mockImplementation(async () => {
      harness.owner = 'account-b:2';
      return { code: 0, data: summary(4) };
    });
    harness.fetchWithAuth.mockResolvedValueOnce(response);

    await expect(harness.service.refreshExactTrace(origin)).resolves.toBeNull();
    await expect(harness.service.refreshExactTrace(origin)).resolves.toBeNull();

    expect(harness.updateMessage).toHaveBeenCalledTimes(1);
    expect(harness.updateMessage.mock.calls[0][2].metadata.turnUsage.status).toBe(CoworkTurnUsageStatus.Pending);
    expect(harness.events.map(event => event.turnUsage?.status)).toEqual([CoworkTurnUsageStatus.Pending]);
    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
  });

  test('skips persisting failed empty usage when a non-stop turn had zero completed requests and an empty ledger', async () => {
    const harness = createHarness();
    harness.stats = { requests: 4, completed: 0 };
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: {
      traceId: TRACE_ID, requestCount: 0, creditsUsed: 0, totalTokens: 0,
    } }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect(harness.sleep).not.toHaveBeenCalled();
    expect(harness.updateMessage).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
    expect(harness.message.metadata?.turnUsage).toBeUndefined();
  });

  test('still settles billed credits when a zero-completion turn has non-empty server ledger rows', async () => {
    const harness = createHarness();
    harness.stats = { requests: 2, completed: 0 };
    harness.fetchWithAuth.mockResolvedValueOnce(jsonResponse({ code: 0, data: summary(1, 2.5) }));

    await harness.service.settleLatestTurn(SESSION_ID);

    expect(harness.message.metadata?.turnUsage).toMatchObject({
      status: CoworkTurnUsageStatus.Settled,
      requestCount: 1,
      creditsUsed: 2.5,
      observedCompletedRequests: 0,
    });
  });
});
