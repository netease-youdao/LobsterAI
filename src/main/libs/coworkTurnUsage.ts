import {
  buildCoworkTurnUsage,
  type CoworkLlmTrace,
  type CoworkTurnUsage,
  CoworkTurnUsageStatus,
  getCoworkLlmTrace,
  getCoworkLlmTraceIds,
  getCoworkTurnUsage,
  LLM_TRACE_USAGE_API_PATH,
  mergeLlmTraceUsageSummaries,
} from '../../shared/cowork/llmTurnUsage';
import type { CoworkMessage, CoworkMessageMetadata } from '../coworkStore';
import type { CoworkSessionStats, CoworkStoppedTurn } from './agentEngine/types';
import { completeTraceSummary } from './completeTraceSummary';
import { type ExternalUsageTicket, matchesExternalUsage } from './dsh/externalTurnUsage';
import type { NativeRunTurnUsage } from './nativeRunTurnUsage';

type TurnUsageStore = {
  getMessage(sessionId: string, messageId: string): CoworkMessage | null;
  getLatestUserMessage(sessionId: string): CoworkMessage | null;
  findUserMessageByTrace(traceId: string, sessionId?: string): { sessionId: string; message: CoworkMessage } | null;
  getRecentConversationMessages(sessionId: string, limit: number): CoworkMessage[];
  updateMessage(sessionId: string, messageId: string, updates: { metadata?: CoworkMessageMetadata }): void;
};

type TurnTraceStats = {
  requests: number;
  completed: number;
  completedBilled?: number;
  unbilledFailed?: number;
};

type NormalizedTurnTraceStats = {
  requests: number;
  completedBilled: number;
  billableCandidates: number;
};

/** OpenClaw runs of a finished turn, used to bind IM/cron turns to their traces. */
export type NativeTurnRuns = {
  runIds: string[];
  /**
   * OpenClaw's start time of the run, when known. Earlier replies cannot belong
   * to it, which reveals a latest user message left over from an earlier turn.
   */
  startedAt?: number;
};

export type CoworkTurnUsageEvent = {
  sessionId: string;
  messageId: string;
  turnUsage: CoworkTurnUsage | null;
};

export type CoworkTurnUsageServiceDeps = {
  getStore: () => TurnUsageStore;
  fetchWithAuth: (url: string, init?: RequestInit) => Promise<Response>;
  hasAuthTokens: () => boolean;
  getSessionKey?: () => string | null;
  getEnterpriseId?: () => number | undefined;
  isTurnActive?: (sessionId: string, messageId: string) => boolean;
  /** Confirms a persisted trace belongs to the active account and server environment. */
  isTraceOwnedByCurrentAccount?: (message: CoworkMessage) => boolean;
  /** Absolute server URL for an API path (including the client query parameters). */
  buildServerUrl: (pathWithQuery: string) => string;
  /** Model requests the local token proxy forwarded for a trace. */
  getTraceStats: (traceId: string) => TurnTraceStats | null;
  emitTurnUsage: (event: CoworkTurnUsageEvent) => void;
  /** Capture account/session access once; the fence must stay valid across awaits. */
  captureSessionAccess?: (sessionId: string) => (() => boolean);
  /** Removes the traces and media tasks that IM/cron runs reported for these run ids. */
  claimNativeRunTurnUsage?: (runIds: string[]) => NativeRunTurnUsage | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** The ledger is written before each proxied stream ends; one retry covers a slow commit. */
const PARTIAL_RETRY_DELAY_MS = 1_500;
const SUMMARY_REQUEST_TIMEOUT_MS = 15_000;
/** Cancellation can reach the ledger after the local stream has already closed. */
const STOPPED_TURN_RETRY_DELAYS_MS = [PARTIAL_RETRY_DELAY_MS, 3_000, 5_000];
/** Conversation tail searched for replies that follow the user message being bound. */
const BIND_REPLY_CHECK_LIMIT = 40;
const MAX_SPEED_SAMPLES = 256;

type SettleMode = {
  /** Turn just finished: show a pending state and retry once if the ledger lags. */
  afterTurn: boolean;
  /** A newly finished request invalidates even an already running summary fetch. */
  afterRequest?: boolean;
  afterStop?: boolean;
  external?: ExternalUsageTicket;
  sessionTpsTenths?: number;
};

const UsageFetchOutcome = {
  Ready: 'ready',
  Empty: 'empty',
  Error: 'error',
} as const;
type UsageFetchResult =
  | { kind: typeof UsageFetchOutcome.Ready; usage: CoworkTurnUsage }
  | { kind: typeof UsageFetchOutcome.Empty }
  | { kind: typeof UsageFetchOutcome.Error };

type TurnUsageObservation = Pick<CoworkTurnUsage, 'observedCompletedRequests' | 'observedRequests'>;

/**
 * Settles the credits and token usage of a Cowork turn from the
 * lobsterai-server ledger and stores it on the turn's user message.
 */
export class CoworkTurnUsageService {
  private readonly inFlight = new Map<string, {
    promise: Promise<CoworkTurnUsage | null>;
    rerun: boolean;
    mode: SettleMode;
    isCurrent: () => boolean;
  }>();

  private readonly speeds = new Map<string, { at: number; tenths: number; hasAccess?: () => boolean }>();

  constructor(private readonly deps: CoworkTurnUsageServiceDeps) {}

  observeSessionStats(sessionId: string, stats: CoworkSessionStats | undefined): void {
    if (!stats || !(stats.decodeMs > 0 && stats.decodeTokens > 0)) return;
    const speed = stats.decodeTokens / (stats.decodeMs / 1_000);
    const tenths = speed >= 10 ? Math.round(speed) * 10 : Math.round(speed * 10);
    if (!Number.isSafeInteger(tenths) || tenths <= 0 || tenths > 2_147_483_647) return;
    this.speeds.delete(sessionId);
    this.speeds.set(sessionId, { at: Date.now(), tenths, hasAccess: this.deps.captureSessionAccess?.(sessionId) });
    if (this.speeds.size > MAX_SPEED_SAMPLES) this.speeds.delete(this.speeds.keys().next().value!);
  }

  /** Runs when a turn completes or fails; turns without package-model requests are skipped. */
  async settleLatestTurn(sessionId: string, nativeRuns?: NativeTurnRuns): Promise<void> {
    const isCurrent = this.deps.captureSessionAccess?.(sessionId) ?? (() => true);
    if (!isCurrent()) return;
    if (nativeRuns?.runIds.length) this.bindNativeRunUsage(sessionId, nativeRuns);
    const message = this.deps.getStore().getLatestUserMessage(sessionId);
    await this.settleFinishedTurn(sessionId, message, { afterTurn: true });
  }

  async settleStoppedTurn(sessionId: string, turn?: CoworkStoppedTurn): Promise<void> {
    if (turn?.runIds.length) this.bindNativeRunUsage(sessionId, turn, turn.userMessageId);
    const store = this.deps.getStore();
    // A stop owns the original turn even if history sync replaced its message
    // or the user has already submitted the next prompt.
    let message = turn?.userMessageId ? store.getMessage(sessionId, turn.userMessageId)
      : store.getLatestUserMessage(sessionId);
    if (turn?.traceId && getCoworkLlmTrace(message?.metadata)?.traceId !== turn.traceId) {
      message = store.findUserMessageByTrace(turn.traceId, sessionId)?.message ?? null;
    }
    await this.settleFinishedTurn(sessionId, message, { afterTurn: true, afterStop: true });
  }

  private async settleFinishedTurn(
    sessionId: string, message: CoworkMessage | null | undefined, mode: SettleMode,
  ): Promise<void> {
    const trace = getCoworkLlmTrace(message?.metadata);
    if (!message || !trace) return;
    const stats = this.getTurnTraceStats(trace);
    if ((!stats || stats.billableCandidates === 0) && !message.metadata?.turnMediaTaskIds?.length) {
      console.debug(
        `[TurnUsage] skipped session ${sessionId}: trace ${trace.traceId} made no billable LobsterAI model requests.`,
      );
      return;
    }
    const sample = this.speeds.get(sessionId);
    if (sample && sample.at >= trace.startedAt && sample.hasAccess?.() !== false) {
      // A late stop for an earlier turn must not consume the next turn's rate.
      const latest = mode.afterStop ? this.deps.getStore().getLatestUserMessage(sessionId) : message;
      if (getCoworkLlmTrace(latest?.metadata)?.traceId === trace.traceId) {
        mode.sessionTpsTenths = sample.tenths;
        this.speeds.delete(sessionId);
      }
    }
    await this.settle(sessionId, message.id, mode);
  }

  /**
   * OpenClaw starts IM and cron runs itself, so their synced user message has
   * no client trace. Give it the traces and media tasks the runs reported.
   */
  private bindNativeRunUsage(sessionId: string, nativeRuns: NativeTurnRuns, userMessageId?: string): void {
    const usage = this.deps.claimNativeRunTurnUsage?.(nativeRuns.runIds);
    if (!usage) return;
    const store = this.deps.getStore();
    const message = userMessageId ? store.getMessage(sessionId, userMessageId) : store.getLatestUserMessage(sessionId);
    // A desktop prompt in an IM session keeps the trace it was sent with.
    if (!message || getCoworkLlmTrace(message.metadata)) return;
    // The run's own message has not synced; never charge an earlier turn for it.
    if (nativeRuns.startedAt !== undefined && this.hasReplyBefore(sessionId, message.id, nativeRuns.startedAt)) {
      console.warn(
        `[TurnUsage] skipped native run trace ${usage.trace.traceId} for session ${sessionId}:`
        + ` latest user message ${message.id} belongs to an earlier turn.`,
      );
      return;
    }
    const mediaTaskIds = [...new Set([...(message.metadata?.turnMediaTaskIds ?? []), ...usage.mediaTaskIds])];
    store.updateMessage(sessionId, message.id, {
      metadata: {
        ...message.metadata,
        llmTrace: usage.trace,
        ...(mediaTaskIds.length > 0 ? { turnMediaTaskIds: mediaTaskIds } : {}),
        // Desktop turns stamp the selected preset on their messages; IM/cron runs resolve it in OpenClaw.
        ...(usage.modelPreset && !message.metadata?.modelPresetId ? usage.modelPreset : {}),
      },
    });
    console.debug(
      `[TurnUsage] bound native run trace ${usage.trace.traceId} (+${usage.trace.relatedTraceIds?.length ?? 0})`
      + ` to session ${sessionId} message ${message.id}.`,
    );
  }

  private hasReplyBefore(sessionId: string, userMessageId: string, timestamp: number): boolean {
    const messages = this.deps.getStore().getRecentConversationMessages(sessionId, BIND_REPLY_CHECK_LIMIT);
    const index = messages.findIndex(item => item.id === userMessageId);
    return index >= 0 && messages.slice(index + 1).some(item => item.type === 'assistant' && item.timestamp < timestamp);
  }

  /** Bind a generated task to the user message captured before the async tool request. */
  recordMediaTask(sessionId: string, userMessageId: string, taskId: unknown): void {
    const isCurrent = this.deps.captureSessionAccess?.(sessionId) ?? (() => true);
    if (!isCurrent()) return;
    const id = String(taskId ?? '');
    if (!/^[1-9]\d*$/.test(id)) return;
    const store = this.deps.getStore();
    const message = store.getMessage(sessionId, userMessageId);
    if (!message || message.type !== 'user') return;
    const ids = [...new Set([...(message.metadata?.turnMediaTaskIds ?? []), id])];
    store.updateMessage(sessionId, userMessageId, {
      metadata: { ...message.metadata, turnMediaTaskIds: ids },
    });
  }

  /** Renderer-triggered refresh, e.g. retrying a failed or partial summary. */
  refresh(sessionId: string, messageId: string): Promise<CoworkTurnUsage | null> {
    return this.settle(sessionId, messageId, { afterTurn: false });
  }

  /** A recovered terminal may have no in-memory proxy stats. Never infer its owner from the current login. */
  async settleExternalTurn(ticket: ExternalUsageTicket): Promise<void> {
    const owner = this.deps.getSessionKey?.();
    if (!owner || !this.deps.hasAuthTokens() || this.deps.captureSessionAccess?.(ticket.sessionId)() === false) return;
    const target = this.deps.getStore().findUserMessageByTrace(ticket.traceId, ticket.sessionId);
    if (!target || target.sessionId !== ticket.sessionId || !matchesExternalUsage(target.message, ticket)
      || !this.deps.isTraceOwnedByCurrentAccount?.(target.message)) return;
    await this.settle(ticket.sessionId, ticket.userMessageId, {
      afterTurn: true, afterStop: ticket.stopped, external: ticket,
    }, owner);
  }

  /** A background request can finish after a different user turn has started. */
  refreshExactTrace(origin: { traceId: string; sessionId: string; owner: string }): Promise<CoworkTurnUsage | null> {
    const hasAccess = this.deps.captureSessionAccess?.(origin.sessionId) ?? (() => true);
    if (!hasAccess() || this.deps.getSessionKey?.() !== origin.owner) return Promise.resolve(null);
    const target = this.deps.getStore().findUserMessageByTrace(origin.traceId, origin.sessionId);
    if (!target) return Promise.resolve(null);
    // Foreground steps get one summary at turn end. An already settled turn
    // remains refreshable even while a heartbeat or the next turn is running.
    if (!getCoworkTurnUsage(target.message.metadata)
      && this.deps.isTurnActive?.(origin.sessionId, target.message.id)
      && !this.inFlight.get(JSON.stringify([origin.owner, origin.sessionId, origin.traceId]))?.isCurrent()) return Promise.resolve(null);
    return this.settle(origin.sessionId, target.message.id, { afterTurn: true, afterRequest: true }, origin.owner);
  }

  private settle(
    sessionId: string,
    messageId: string,
    mode: SettleMode,
    owner = this.deps.getSessionKey?.(),
  ): Promise<CoworkTurnUsage | null> {
    const hasAccess = this.deps.captureSessionAccess?.(sessionId) ?? (() => true);
    const isCurrent = () => hasAccess() && this.deps.getSessionKey?.() === owner;
    if (!isCurrent()) return Promise.resolve(null);
    const message = this.deps.getStore().getMessage(sessionId, messageId);
    const trace = getCoworkLlmTrace(message?.metadata);
    if (!message || !trace) return Promise.resolve(null);
    const key = JSON.stringify([owner, sessionId, trace.traceId]);
    const existing = this.inFlight.get(key);
    if (existing?.isCurrent()) {
      // The completion event can join an outstanding ledger read. Share the
      // rate with that read without scheduling another network request.
      if (mode.sessionTpsTenths) existing.mode.sessionTpsTenths = mode.sessionTpsTenths;
      if (mode.external && existing.mode.external?.endSeq === mode.external.endSeq
          && existing.mode.external.attemptId === mode.external.attemptId) return existing.promise;
      if (mode.afterRequest || mode.afterStop || mode.external) {
        existing.rerun = true;
        existing.mode = { ...existing.mode, ...mode };
      }
      return existing.promise;
    }
    const state = { promise: Promise.resolve<CoworkTurnUsage | null>(null), rerun: false, mode, isCurrent };
    state.promise = (async () => {
      // The initial lookup and the start of settlement are synchronous. After
      // awaiting a request, resolve replacements and check account access again.
      let result = await this.runSettle(sessionId, message, state.mode, isCurrent);
      while (state.rerun && isCurrent()) {
        state.rerun = false;
        // Explicit manual refresh may target a fork copy. Only recovery of a
        // replaced message needs the stricter origin lookup used by callbacks.
        const store = this.deps.getStore();
        const original = store.getMessage(sessionId, messageId);
        const target = getCoworkLlmTrace(original?.metadata)?.traceId === trace.traceId ? original
          : store.findUserMessageByTrace(trace.traceId, sessionId)?.message;
        if (!target) return null;
        result = await this.runSettle(sessionId, target, state.mode, isCurrent);
      }
      return result;
    })().finally(() => {
      // An account change may already have replaced this request.
      if (this.inFlight.get(key) === state) this.inFlight.delete(key);
    });
    this.inFlight.set(key, state);
    return state.promise;
  }

  private async runSettle(
    sessionId: string, message: CoworkMessage, mode: SettleMode, hasSessionAccess: () => boolean,
  ): Promise<CoworkTurnUsage | null> {
    let isCurrent = hasSessionAccess;
    if (!isCurrent()) return null;
    const messageId = message.id;
    const trace = getCoworkLlmTrace(message.metadata);
    if (message.type !== 'user' || !trace) return null;

    const ticket = mode.external;
    if (ticket) {
      // A retry may extend the trace while the ledger request is in flight.
      isCurrent = () => {
        if (!hasSessionAccess()) return false;
        const latest = this.deps.getStore().getMessage(sessionId, messageId);
        return !!latest && matchesExternalUsage(latest, ticket) && !!this.deps.isTraceOwnedByCurrentAccount?.(latest);
      };
      if (!isCurrent()) return null;
    }
    let previous = getCoworkTurnUsage(message.metadata);
    const stats = this.getTurnTraceStats(trace);
    const observedCompletedRequests = stats === null ? previous?.observedCompletedRequests
      : Math.max(stats.completedBilled, previous?.observedCompletedRequests ?? 0);
    const stopRetryTarget = mode.afterStop && stats !== null
      && stats.billableCandidates > (observedCompletedRequests ?? 0)
      ? stats.billableCandidates : undefined;
    const observedRequests = mode.afterStop
      ? Math.max(stats?.billableCandidates ?? 0, previous?.observedRequests ?? 0)
      : previous?.observedRequests;
    const observation: TurnUsageObservation = {
      ...(observedCompletedRequests !== undefined ? { observedCompletedRequests } : {}),
      ...(observedRequests !== undefined ? { observedRequests } : {}),
    };
    const mediaTaskIds = message.metadata?.turnMediaTaskIds ?? [];
    const isZeroCompletionNonStop =
      !mode.afterStop
      && !ticket
      && !previous
      && stats !== null
      && stats.completedBilled === 0
      && mediaTaskIds.length === 0;
    // While waiting for a stopped stream to settle (e.g. enterprise cancel billing),
    // temporarily mark an earlier settled snapshot partial until stop retries finish.
    if (previous && stopRetryTarget !== undefined && previous.status === CoworkTurnUsageStatus.Settled
      && previous.requestCount < stopRetryTarget) {
      previous = {
        ...previous,
        ...observation,
        status: CoworkTurnUsageStatus.Partial,
      };
      this.persist(sessionId, messageId, previous);
      this.deps.emitTurnUsage({ sessionId, messageId, turnUsage: previous });
    }
    if (mode.afterTurn && !previous && !isZeroCompletionNonStop) {
      const pending = this.buildEmptyUsage(trace, CoworkTurnUsageStatus.Pending, observation);
      if (mode.sessionTpsTenths) pending.sessionTpsTenths = mode.sessionTpsTenths;
      this.persist(sessionId, messageId, pending);
      this.deps.emitTurnUsage({
        sessionId,
        messageId,
        turnUsage: pending,
      });
    }

    const fetchObservation = stopRetryTarget !== undefined
      ? { ...observation, expectedRequests: stopRetryTarget }
      : observation;
    let latestFetch = await this.fetchUsage(trace, fetchObservation, mediaTaskIds, isCurrent);
    if (!isCurrent()) return null;
    if (isZeroCompletionNonStop && latestFetch.kind !== UsageFetchOutcome.Ready) {
      console.debug(
        `[TurnUsage] skipped empty zero-completion turn for session ${sessionId} message ${messageId}`
        + ` trace ${trace.traceId}: fetch=${latestFetch.kind}.`,
      );
      return null;
    }
    let usage: CoworkTurnUsage | null = latestFetch.kind === UsageFetchOutcome.Ready ? latestFetch.usage : null;
    const retryDelays = mode.afterStop ? STOPPED_TURN_RETRY_DELAYS_MS : [PARTIAL_RETRY_DELAY_MS];
    for (const delay of mode.afterTurn ? retryDelays : []) {
      if (usage && usage.status !== CoworkTurnUsageStatus.Partial
        && !(mode.afterRequest && previous && usage.requestCount <= previous.requestCount)) break;
      if (mode.afterStop && usage && (!previous || usage.requestCount >= previous.requestCount)) {
        const resultMessageId = this.persist(sessionId, messageId, usage);
        if (!resultMessageId) return null;
        this.deps.emitTurnUsage({ sessionId, messageId: resultMessageId, turnUsage: usage });
      }
      await this.sleep(delay);
      // fetchUsage checks access on entry, including after the retry delay.
      const refreshedFetch = await this.fetchUsage(trace, fetchObservation, mediaTaskIds, isCurrent);
      if (!isCurrent()) return null;
      latestFetch = refreshedFetch;
      if (refreshedFetch.kind === UsageFetchOutcome.Ready
        && (!usage || refreshedFetch.usage.requestCount >= usage.requestCount)) {
        usage = refreshedFetch.usage;
      }
    }
    if (!isCurrent()) return null;

    // Once stop retries finish, converge against confirmed completed requests and
    // server ledger rows (matching /portal#/profile). Personal Protocol 1 does not
    // write api_call_logs rows for cancelled streams.
    if (usage && usage.status === CoworkTurnUsageStatus.Partial
      && usage.mediaPending !== true
      && usage.requestCount >= (observedCompletedRequests ?? 0)) {
      usage = { ...usage, status: CoworkTurnUsageStatus.Settled };
    }

    // Account switches and ledger delays must not replace a saved summary with fewer requests.
    const hasPreviousSummary = previous && previous.status !== CoworkTurnUsageStatus.Failed
      && previous.status !== CoworkTurnUsageStatus.Pending;
    if (hasPreviousSummary && usage && usage.requestCount < previous.requestCount) {
      usage = null;
    }
    if (!usage && !hasPreviousSummary && latestFetch.kind === UsageFetchOutcome.Empty
      && (observedCompletedRequests ?? 0) === 0 && mediaTaskIds.length === 0
      && (mode.afterTurn || this.deps.isTraceOwnedByCurrentAccount?.(message) === true)) {
      const clearedMessageId = this.clearPersisted(sessionId, messageId, trace.traceId, ticket);
      if (!clearedMessageId || !hasSessionAccess()) return null;
      this.deps.emitTurnUsage({ sessionId, messageId: clearedMessageId, turnUsage: null });
      console.log(
        `[TurnUsage] session ${sessionId} message ${clearedMessageId} trace ${trace.traceId}:`
        + ' confirmed empty ledger with zero completed requests; cleared turnUsage.',
      );
      return null;
    }
    const summary = usage
      ?? (hasPreviousSummary ? previous : this.buildEmptyUsage(trace, CoworkTurnUsageStatus.Failed, observation));
    if (!isCurrent()) return null;
    const sessionTpsTenths = previous?.sessionTpsTenths ?? mode.sessionTpsTenths;
    const result = sessionTpsTenths ? { ...summary, sessionTpsTenths } : summary;
    const confirmed = usage?.status === CoworkTurnUsageStatus.Settled && latestFetch.kind === UsageFetchOutcome.Ready;
    const resultMessageId = this.persist(sessionId, messageId, result, confirmed ? ticket : undefined);
    if (!resultMessageId || !hasSessionAccess()) return null;
    this.deps.emitTurnUsage({ sessionId, messageId: resultMessageId, turnUsage: result });
    const logLine = `[TurnUsage] session ${sessionId} message ${resultMessageId} trace ${trace.traceId}:`
      + ` status=${result.status} requests=${result.requestCount}`
      + ` observedCompleted=${observedCompletedRequests ?? 'unknown'} failed=${result.failedRequestCount} speedAvailable=${Boolean(result.sessionTpsTenths)}`
      + ` credits=${result.creditsUsed} totalTokens=${result.totalTokens} scope=${result.billingScope ?? 'unknown'}.`;
    if (result.status === CoworkTurnUsageStatus.Settled) {
      console.log(logLine);
    } else {
      console.warn(logLine);
    }
    return isCurrent() ? result : null;
  }

  private async fetchUsage(
    trace: CoworkLlmTrace,
    observation: TurnUsageObservation & { expectedRequests?: number },
    mediaTaskIds: string[],
    isCurrent: () => boolean,
  ): Promise<UsageFetchResult> {
    if (!isCurrent()) return { kind: UsageFetchOutcome.Error };
    if (!this.deps.hasAuthTokens()) {
      console.warn(`[TurnUsage] cannot fetch trace ${trace.traceId}: not signed in.`);
      return { kind: UsageFetchOutcome.Error };
    }
    const summaries: unknown[] = [];
    for (const [index, traceId] of getCoworkLlmTraceIds(trace).entries()) {
      // fetchTraceSummary rechecks access for each trace. Count media costs once.
      const summary = await this.fetchTraceSummary(traceId, trace.startedAt, index === 0 ? mediaTaskIds : [], isCurrent);
      if (!summary) return { kind: UsageFetchOutcome.Error };
      summaries.push(summary.data);
    }
    const usage = buildCoworkTurnUsage(mergeLlmTraceUsageSummaries(trace.traceId, summaries), {
      traceId: trace.traceId,
      ...observation,
      now: this.now(),
    });
    if (!usage) {
      console.warn(`[TurnUsage] summary response for trace ${trace.traceId} was not usable.`);
      return { kind: UsageFetchOutcome.Error };
    }
    // An empty ledger can belong to a different signed-in account or an unbilled
    // cancelled/failed turn. Let the caller decide whether to clear or preserve.
    if (usage.requestCount === 0 && usage.creditsUsed === 0 && usage.totalTokens === 0
      && !usage.modelUsage?.length && !usage.mediaPending) {
      return { kind: UsageFetchOutcome.Empty };
    }
    return { kind: UsageFetchOutcome.Ready, usage };
  }

  private async fetchTraceSummary(
    traceId: string,
    startedAt: number,
    mediaTaskIds: string[],
    isCurrent: () => boolean,
  ): Promise<{ data: unknown } | null> {
    if (!isCurrent()) return null;
    const params = new URLSearchParams({ since: String(Math.floor(startedAt)) });
    if (mediaTaskIds.length > 0) params.set('mediaTaskIds', mediaTaskIds.join(','));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SUMMARY_REQUEST_TIMEOUT_MS);
    const read = async (path: string) => {
      if (!isCurrent() || controller.signal.aborted) return null;
      const response = await this.deps.fetchWithAuth(this.deps.buildServerUrl(path), {
        method: 'GET',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
        signal: controller.signal,
      });
      if (!isCurrent()) return null;
      const body = await response.json() as { code?: number; message?: string; data?: unknown };
      if (!isCurrent()) return null;
      if (!response.ok || body.code !== 0) {
        console.warn(
          `[TurnUsage] summary request for trace ${traceId} failed: http=${response.status} code=${body.code ?? 'none'}.`,
        );
        return null;
      }
      return body.data;
    };
    try {
      const summary = await read(`${LLM_TRACE_USAGE_API_PATH}/${traceId}?${params}`);
      if (!summary || !isCurrent()) return null;
      const data = await completeTraceSummary(traceId, summary, () => this.deps.getEnterpriseId?.(), read)
        .catch(() => {
          console.warn(`[TurnUsage] Full ledger unavailable for trace ${traceId}, retaining trace summary.`);
          return summary;
        });
      return isCurrent() ? { data } : null;
    } catch (error) {
      console.warn(`[TurnUsage] summary request for trace ${traceId} errored.`, error);
      return null;
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }

  private getTurnTraceStats(trace: CoworkLlmTrace): NormalizedTurnTraceStats | null {
    let total: NormalizedTurnTraceStats | null = null;
    for (const traceId of getCoworkLlmTraceIds(trace)) {
      const stats = this.deps.getTraceStats(traceId);
      if (!stats) continue;
      const completedBilled = stats.completedBilled ?? stats.completed;
      const unbilledFailed = stats.unbilledFailed ?? 0;
      const billableCandidates = Math.max(completedBilled, stats.requests - unbilledFailed);
      total = {
        requests: (total?.requests ?? 0) + stats.requests,
        completedBilled: (total?.completedBilled ?? 0) + completedBilled,
        billableCandidates: (total?.billableCandidates ?? 0) + billableCandidates,
      };
    }
    return total;
  }

  /** Returns the id of the message that now holds the usage. */
  private persist(sessionId: string, messageId: string, turnUsage: CoworkTurnUsage, completed?: ExternalUsageTicket): string | null {
    const store = this.deps.getStore();
    // Re-read so a metadata write made while the request was in flight is kept.
    // IM history sync can replace the message meanwhile; its copy keeps the trace.
    const original = store.getMessage(sessionId, messageId);
    const latest = getCoworkLlmTrace(original?.metadata)?.traceId === turnUsage.traceId ? original
      : store.findUserMessageByTrace(turnUsage.traceId, sessionId)?.message;
    if (!latest) return null;
    if (getCoworkTurnUsage(latest.metadata) !== turnUsage) {
      store.updateMessage(sessionId, latest.id, {
        metadata: {
          ...latest.metadata, turnUsage,
          ...(completed && matchesExternalUsage(latest, completed) ? { externalUsagePending: undefined } : {}),
        } as CoworkMessageMetadata,
      });
    }
    return latest.id;
  }

  /** Removes a temporary Pending or unbilled Failed usage record while keeping llmTrace. */
  private clearPersisted(sessionId: string, messageId: string, traceId: string, completed?: ExternalUsageTicket): string | null {
    const store = this.deps.getStore();
    const original = store.getMessage(sessionId, messageId);
    const latest = getCoworkLlmTrace(original?.metadata)?.traceId === traceId ? original
      : store.findUserMessageByTrace(traceId, sessionId)?.message;
    if (!latest) return null;
    if (completed && !matchesExternalUsage(latest, completed)) return null;
    if (latest.metadata && ('turnUsage' in latest.metadata || completed)) {
      store.updateMessage(sessionId, latest.id, {
        metadata: {
          ...latest.metadata, turnUsage: undefined, ...(completed ? { externalUsagePending: undefined } : {}),
        } as CoworkMessageMetadata,
      });
    }
    return latest.id;
  }

  private buildEmptyUsage(
    trace: CoworkLlmTrace,
    status: CoworkTurnUsage['status'],
    observation: TurnUsageObservation,
  ): CoworkTurnUsage {
    return {
      traceId: trace.traceId,
      status,
      requestCount: 0,
      failedRequestCount: 0,
      models: [],
      creditsUsed: 0,
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      ...observation,
      updatedAt: this.now(),
    };
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private sleep(ms: number): Promise<void> {
    return this.deps.sleep?.(ms) ?? new Promise(resolve => setTimeout(resolve, ms));
  }
}
