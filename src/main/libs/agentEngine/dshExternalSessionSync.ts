// Main-process ingestion adapter for sessions and turns created or driven
// directly on the local DSH Host by external DSH ecosystem clients (such as
// `dsh-pocket` mobile web, `dsh-media-desk`, or the `dsh` CLI).
//
// Architectural invariants:
// - Cowork SQLite is the cross-device product source of truth; `local_dsh_session_bindings`
//   is strictly device-local metadata (never synced to cloud).
// - External turns are ingested idempotently via monotonic `synced_seq` watermarks,
//   deterministic message IDs, and known local `rpcId` echo suppression.
// - Never runs concurrently with a locally active LobsterAI turn on the same session.
//
// Zero Electron imports — directly unit-testable under Node Vitest.

import { AgentId } from '../../../shared/agent/constants';
import {
  CoworkSessionSource,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../../../shared/cowork/constants';
import {
  buildCoworkImageAttachmentPreviews,
  type CoworkImageAttachmentPayload,
} from '../../../shared/cowork/imageAttachments';
import { getCoworkLlmTrace, getCoworkLlmTraceIds } from '../../../shared/cowork/llmTurnUsage';
import { DSH_SESSION_ID_PREFIX, DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkMessage } from '../../coworkStore';
import { dshSessionTitle } from '../dsh/dshSessionTitle';
import { record } from '../dsh/dshSubagentHistory';
import type { DshTypertClient } from '../dsh/dshTypertClient';
import {
  LocalDshExcludedReason,
  type LocalDshSessionBindingStore,
} from '../dsh/localDshSessionBindingStore';
import {
  asDshReplayMessage,
  buildExternalDshMessageId,
  deriveExternalSessionTitle,
  DshExternalMessagePartKind,
  DshExternalRetry,
  type DshExternalSessionSummaryLike,
  DshSessionOrigin,
  type DshWireImageRef,
  externalAgentCandidates,
  type ExternalCwdAgentCandidate,
  extractExternalStreamChunkDelta,
  extractSessionTitleFromSummary,
  findInheritedForkSeedEndSeq,
  isEligibleExternalDshSummary,
  isExternalFailedAssistantOutcome,
  isStandalonePluginSession,
  type TranslatedDshDurableEvent,
  type TranslatedExternalMessage,
  translateDshDurableEvent,
} from './dshExternalEventTranslator';

type ExternalTurnEnd = Extract<TranslatedDshDurableEvent, { kind: 'turnEnd' }>;
const terminalSessionStatus = {
  [RemoteRunStatus.Failed]: CoworkSessionStatusValue.Error,
  [RemoteRunStatus.Cancelled]: CoworkSessionStatusValue.Idle,
  [RemoteRunStatus.Succeeded]: CoworkSessionStatusValue.Completed,
} as const;

const MAX_TRACKED_LOCAL_RPC_IDS_PER_SESSION = 200;
const EXTERNAL_EVENT_PAGE_LIMIT = 100;
const MAX_EXTERNAL_HISTORY_PAGES = 10;
const ON_OPEN_RECONCILE_TIMEOUT_MS = 2_500;
const PRE_MIGRATION_TIMESTAMP_GRACE_MS = 1_000;
const MAX_INLINE_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function matchesStoredTitle(session: { title: string; source?: CoworkSessionSource | null }, title: string): boolean {
  return session.title === title || (
    (session.source ?? CoworkSessionSource.Desktop) === CoworkSessionSource.Desktop
    && dshSessionTitle(session.title) === title
  );
}

export interface DshExternalSyncCoworkStorePort {
  assertSessionAccess(sessionId: string): void;
  sessionExists?(sessionId: string): boolean;
  getLatestUserMessage?(sessionId: string): CoworkMessage | null;
  getSession(
    sessionId: string,
    messageLimit?: number,
  ): {
    id: string;
    title: string;
    claudeSessionId: string | null;
    status: CoworkSessionStatus;
    cwd: string;
    agentId: string;
    source?: CoworkSessionSource | null;
    parentSessionId?: string | null;
    forkedAt?: number | null;
  } | null | undefined;
  getSessionIdByClaudeSessionId?(claudeSessionId: string): string | null;
  createSession(
    title: string,
    cwd: string,
    systemPrompt?: string,
    executionMode?: 'auto' | 'local' | 'sandbox',
    activeSkillIds?: string[],
    agentId?: string,
    modelOverride?: string,
    options?: { source?: CoworkSessionSource; updatedAt?: number; permissionPreset?: DshPermissionPreset },
  ): { id: string; title: string; cwd: string; agentId: string };
  addMessage(
    sessionId: string,
    message: {
      type: CoworkMessage['type'];
      content: string;
      metadata?: Record<string, unknown>;
    },
    timestamp?: number,
    options?: { id?: string },
  ): CoworkMessage;
  updateMessageContent(
    sessionId: string,
    messageId: string,
    content: string,
    metadata?: Record<string, unknown>,
  ): void;
  updateSession(
    sessionId: string,
    updates: {
      title?: string;
      claudeSessionId?: string | null;
      status?: CoworkSessionStatus;
    },
    options?: { touchUpdatedAt?: boolean },
  ): void;
  hasStoredMessage?(messageId: string): boolean;
  suppressLegacyDshReimport?(dshSessionId: string, messageIds: readonly string[], coworkSessionId: string | null): boolean;
  getMaxMessageTimestamp?(sessionId: string): number | null;
  listAgents?(): ExternalCwdAgentCandidate[];
}

export interface DshExternalSyncRuntimeBridge {
  isLocallyActiveTurn(coworkSessionId: string): boolean;
  isInternalDshSession(dshSessionId: string): boolean;
  registerDshSessionMapping(dshSessionId: string, coworkSessionId: string): void;
  emitMessage(sessionId: string, message: CoworkMessage): void;
  emitMessageUpdate(
    sessionId: string,
    messageId: string,
    content: string,
    metadata?: Record<string, unknown>,
  ): void;
  emitSessionStatus(sessionId: string, status: CoworkSessionStatus): void;
  emitComplete(sessionId: string, claudeSessionId: string): void;
  emitError(sessionId: string, error: string): void;
  emitExternalRunTerminated(
    sessionId: string,
    status: keyof typeof terminalSessionStatus,
  ): void;
  notifySessionsChanged(sessionIds: string[]): void;
  registerExternalTurnUsageContext?(params: {
    traceId: string;
    coworkSessionId: string;
    userMessage: string;
    title?: string;
  }): void;
  settleExternalTurnUsage?(coworkSessionId: string): void;
  deleteSessionFiles?(dshSessionId: string): Promise<Record<string, unknown> | void>;
}

export type DshExternalSyncClient = Pick<
  DshTypertClient,
  'listSessions' | 'getSessionEvents' | 'followSession' | 'on' | 'off'
> & Partial<Pick<DshTypertClient, 'isConnected' | 'readSessionAttachment'>>;

export interface DshExternalSessionSyncDeps {
  coworkStore: DshExternalSyncCoworkStorePort;
  bindingStore: LocalDshSessionBindingStore;
  runtimeBridge: DshExternalSyncRuntimeBridge;
  getDefaultCwd: (agentId?: string) => string;
  getDefaultTitle: () => string;
  cleanDeletedSessionFiles?: () => Promise<void>;
}

interface PassiveFollowState {
  dshSessionId: string;
  coworkSessionId: string | null;
  abortController: AbortController;
  currentThinkingMessageId: string | null;
  currentThinkingText: string;
  currentAssistantMessageId: string | null;
  currentAssistantText: string;
  lastFinalizedThinkingMessageId: string | null;
  lastFinalizedThinkingText: string;
  lastFinalizedAssistantMessageId: string | null;
  lastFinalizedAssistantText: string;
  lastCommittedAssistantSeq: number | null;
  seenRunning: boolean;
}

function formatStoredDshSessionId(dshSessionId: string): string {
  return dshSessionId.startsWith(DSH_SESSION_ID_PREFIX)
    ? dshSessionId
    : `${DSH_SESSION_ID_PREFIX}${dshSessionId}`;
}

function stripDshSessionPrefix(raw: string): string {
  return raw.startsWith(DSH_SESSION_ID_PREFIX)
    ? raw.slice(DSH_SESSION_ID_PREFIX.length)
    : raw;
}

function parseSessionSummary(
  raw: unknown, cache: ReadonlyMap<string, DshExternalSessionSummaryLike>,
): DshExternalSessionSummaryLike | null {
  const rec = record(raw);
  const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : '';
  if (!sessionId) return null;
  const projRec = record(rec.projections);
  const valuesRec = record(projRec.values);
  // session/added and session/list can arrive after the follow header.
  // They omit the immutable seed flag, even for a seeded session.
  const isSeeded = typeof rec.isSeeded === 'boolean' ? rec.isSeeded : cache.get(sessionId)?.isSeeded;
  return {
    sessionId,
    ...(typeof rec.updatedAt === 'number' ? { updatedAt: rec.updatedAt } : {}),
    ...(typeof rec.running === 'boolean' ? { running: rec.running } : {}),
    ...(typeof rec.blank === 'boolean' ? { blank: rec.blank } : {}),
    ...(typeof rec.parentSessionId === 'string' && rec.parentSessionId.trim()
      ? { parentSessionId: rec.parentSessionId.trim() }
      : {}),
    ...(typeof rec.origin === 'string' && rec.origin.trim() ? { origin: rec.origin.trim() } : {}),
    ...(isSeeded !== undefined ? { isSeeded } : {}),
    ...(typeof rec.cwd === 'string' && rec.cwd.trim() ? { cwd: rec.cwd.trim() } : {}),
    ...(Object.keys(valuesRec).length > 0 || typeof projRec.asOfSeq === 'number'
      ? {
          projections: {
            ...(typeof projRec.asOfSeq === 'number' ? { asOfSeq: projRec.asOfSeq } : {}),
            values: valuesRec,
          },
        }
      : {}),
  };
}

export class DshExternalSessionSync {
  private readonly coworkStore: DshExternalSyncCoworkStorePort;
  private readonly bindingStore: LocalDshSessionBindingStore;
  private readonly runtimeBridge: DshExternalSyncRuntimeBridge;
  private readonly getDefaultCwd: (agentId?: string) => string;
  private readonly getDefaultTitle: () => string;

  private client: DshExternalSyncClient | null = null;
  private detachListeners: Array<() => void> = [];
  private readonly summaryCache = new Map<string, DshExternalSessionSummaryLike>();
  private readonly passiveFollowers = new Map<string, PassiveFollowState>();
  private readonly inFlightReconciles = new Map<string, Promise<void>>();
  private readonly pendingRollbackBindings = new Map<Promise<void>, string>();
  private readonly knownLocalRpcIds = new Map<string, Set<string>>();
  private readonly titleWrites = new Map<string, {
    tail: Promise<void>;
    deferred?: { seq: number; title: string };
  }>();
  private pendingFileCleanupDrain: Promise<void> | null = null;
  private pendingFileCleanupDirty = false;
  private disposed = false;

  private readonly cleanDeletedSessionFiles?: () => Promise<void>;

  constructor(deps: DshExternalSessionSyncDeps) {
    this.cleanDeletedSessionFiles = deps.cleanDeletedSessionFiles;
    this.coworkStore = deps.coworkStore;
    this.bindingStore = deps.bindingStore;
    this.runtimeBridge = deps.runtimeBridge;
    this.getDefaultCwd = deps.getDefaultCwd;
    this.getDefaultTitle = deps.getDefaultTitle;
  }

  /**
   * Wire live DSH remote session lifecycle listeners and trigger an initial
   * background reconciliation sweep. Safe to call repeatedly across reconnects.
   */
  attachClient(client: DshExternalSyncClient): void {
    if (this.disposed) return;
    if (this.client === client) {
      void this.reconcileAllSessions(client);
      return;
    }

    this.detachClient();
    this.client = client;

    const onAdded = (rawSummary: unknown) => {
      const summary = parseSessionSummary(rawSummary, this.summaryCache);
      if (!summary) return;
      this.summaryCache.set(summary.sessionId, summary);
      if (!isEligibleExternalDshSummary(summary)) return;
      if (this.runtimeBridge.isInternalDshSession(summary.sessionId)) return;
      const existingCoworkId = this.resolveCoworkSessionId(summary.sessionId);
      if (!existingCoworkId && this.bindingStore.isExcludedSession(summary.sessionId)) return;
      if (existingCoworkId && this.runtimeBridge.isLocallyActiveTurn(existingCoworkId)) return;
      if (summary.blank && !existingCoworkId) return;
      if (summary.running) {
        this.ensurePassiveFollow(client, summary.sessionId, existingCoworkId);
      } else {
        void this.reconcileDshSession(client, summary.sessionId, summary);
      }
    };

    const onStatus = (rawSessionId: unknown, rawRunning: unknown) => {
      const dshSessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
      const running = rawRunning === true;
      if (!dshSessionId) return;
      if (this.runtimeBridge.isInternalDshSession(dshSessionId)) return;
      const cached = this.summaryCache.get(dshSessionId);
      if (cached && !isEligibleExternalDshSummary(cached)) return;
      const summary = { ...cached, sessionId: dshSessionId, running };
      this.summaryCache.set(dshSessionId, summary);
      const coworkSessionId = this.resolveCoworkSessionId(dshSessionId);
      if (!coworkSessionId && this.bindingStore.isExcludedSession(dshSessionId)) return;
      if (coworkSessionId && this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)) {
        return;
      }
      if (running) {
        this.ensurePassiveFollow(client, dshSessionId, coworkSessionId);
      } else if (!this.passiveFollowers.has(dshSessionId)) {
        void this.reconcileDshSession(client, dshSessionId, summary);
      }
    };

    const onActivity = (rawSessionId: unknown, rawUpdatedAt: unknown) => {
      const dshSessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
      if (!dshSessionId) return;
      if (this.runtimeBridge.isInternalDshSession(dshSessionId)) return;
      const cached = this.summaryCache.get(dshSessionId);
      if (cached && !isEligibleExternalDshSummary(cached)) return;
      if (cached && typeof rawUpdatedAt === 'number') {
        this.summaryCache.set(dshSessionId, { ...cached, blank: false, updatedAt: rawUpdatedAt });
      }
      const coworkSessionId = this.resolveCoworkSessionId(dshSessionId);
      if (!coworkSessionId && this.bindingStore.isExcludedSession(dshSessionId)) return;
      if (coworkSessionId && this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)) {
        return;
      }
      if (this.passiveFollowers.has(dshSessionId)) return;
      void this.reconcileDshSession(client, dshSessionId, this.summaryCache.get(dshSessionId));
    };

    const onRemoved = (rawSessionId: unknown) => {
      const dshSessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
      if (!dshSessionId) return;
      this.summaryCache.delete(dshSessionId);
      this.stopPassiveFollow(dshSessionId);
    };

    const onConnected = () => {
      if (this.client === client) {
        void this.reconcileAllSessions(client);
      }
    };

    client.on('remote:api-session/added', onAdded);
    client.on('remote:api-session/status', onStatus);
    client.on('remote:api-session/activity', onActivity);
    client.on('remote:api-session/removed', onRemoved);
    client.on('connected', onConnected);

    this.detachListeners.push(() => {
      client.off('remote:api-session/added', onAdded);
      client.off('remote:api-session/status', onStatus);
      client.off('remote:api-session/activity', onActivity);
      client.off('remote:api-session/removed', onRemoved);
      client.off('connected', onConnected);
    });

    void this.reconcileAllSessions(client);
  }

  detachClient(): void {
    for (const stop of this.detachListeners) {
      try {
        stop();
      } catch {
        // Ignore listener teardown failures.
      }
    }
    this.detachListeners = [];
    this.stopAllPassiveFollows();
    this.client = null;
  }

  dispose(): void {
    this.disposed = true;
    this.detachClient();
    this.summaryCache.clear();
    this.inFlightReconciles.clear();
    this.titleWrites.clear();
    this.knownLocalRpcIds.clear();
  }

  // DSH announces a fork/create before returning its generated ID. Wait for the
  // desktop binding before importing an unbound journal observed in that gap.
  beginPendingBinding(sourceDshSessionId = ''): () => void {
    const normalized = stripDshSessionPrefix(sourceDshSessionId).trim();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.pendingRollbackBindings.set(promise, normalized);
    return () => {
      this.pendingRollbackBindings.delete(promise);
      resolve();
    };
  }

  beginRollbackBinding(sourceDshSessionId: string): () => void {
    return this.beginPendingBinding(sourceDshSessionId);
  }

  isDshHistoryStillReferenced(dshSessionId: string): boolean {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return false;
    return Boolean(
      this.coworkStore.getSessionIdByClaudeSessionId?.(formatStoredDshSessionId(sid))
      || this.bindingStore.isHistoryStillReferenced(sid),
    );
  }

  excludeDshSession(
    dshSessionId: string,
    reason: LocalDshExcludedReason,
    options?: { coworkSessionId?: string | null; needsFileCleanup?: boolean },
  ): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return;
    this.stopPassiveFollow(sid);
    this.knownLocalRpcIds.delete(sid);
    try {
      const needsFileCleanup = options?.needsFileCleanup === false
        ? false
        : !this.isDshHistoryStillReferenced(sid);
      this.bindingStore.recordExcludedSession(sid, reason, {
        ...options,
        needsFileCleanup,
      });
      this.bindingStore.deleteByDshSessionId(sid);
    } catch (error) {
      console.warn('[DshExternalSync] Failed to record excluded DSH session:', error);
    }
  }

  markExcludedFileCleanupCompleted(dshSessionId: string): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return;
    try {
      this.bindingStore.markFileCleanupCompleted(sid);
    } catch {
      // Best-effort cleanup watermark update.
    }
  }

  private async waitForRollbackBindings(dshSessionId: string, owner: string | null): Promise<void> {
    while (this.pendingRollbackBindings.size) {
      const pending: Promise<void>[] = [];
      for (const [promise, source] of this.pendingRollbackBindings) {
        if (!owner || source === dshSessionId) pending.push(promise);
      }
      if (!pending.length) return;
      await Promise.all(pending);
    }
  }

  recordLocalRequestId(dshSessionId: string, rpcId: string | null | undefined): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    const id = typeof rpcId === 'string' ? rpcId.trim() : '';
    if (!sid || !id) return;
    let set = this.knownLocalRpcIds.get(sid);
    if (!set) {
      set = new Set();
      this.knownLocalRpcIds.set(sid, set);
    }
    set.add(id);
    while (set.size > MAX_TRACKED_LOCAL_RPC_IDS_PER_SESSION) {
      const first = set.values().next().value;
      if (typeof first === 'string') set.delete(first);
      else break;
    }
  }

  recordLocalBinding(
    coworkSessionId: string,
    dshSessionId: string,
    origin: CoworkSessionSource = CoworkSessionSource.Desktop,
  ): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!coworkSessionId || !sid) return;
    try {
      this.bindingStore.upsertBinding({
        coworkSessionId,
        dshSessionId: sid,
        origin,
      });
    } catch (error) {
      console.warn('[DshExternalSync] Failed to record local binding:', error);
    }
  }

  recordCommittedSeq(dshSessionId: string, seq: number | undefined): void {
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0) return;
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return;
    try {
      this.bindingStore.advanceSyncedSeq(sid, seq);
    } catch {
      // Best-effort watermark update.
    }
  }

  stopPassiveFollow(dshSessionId: string): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    const active = this.passiveFollowers.get(sid);
    if (!active) return;
    this.passiveFollowers.delete(sid);
    active.abortController.abort();
  }

  stopAllPassiveFollows(): void {
    for (const [sid, state] of this.passiveFollowers.entries()) {
      this.passiveFollowers.delete(sid);
      state.abortController.abort();
    }
  }

  hasActivePassiveFollow(dshSessionId: string): boolean {
    return this.passiveFollowers.has(stripDshSessionPrefix(dshSessionId).trim());
  }

  hasActivePassiveFollowForCoworkSession(coworkSessionId: string): boolean {
    if (!coworkSessionId) return false;
    for (const state of this.passiveFollowers.values()) {
      if (state.coworkSessionId === coworkSessionId) {
        return true;
      }
    }
    return false;
  }

  handleCoworkSessionDeleted(coworkSessionId: string): void {
    if (!coworkSessionId) return;
    for (const [sid, state] of this.passiveFollowers.entries()) {
      if (state.coworkSessionId === coworkSessionId) {
        this.passiveFollowers.delete(sid);
        state.abortController.abort();
        this.knownLocalRpcIds.delete(sid);
      }
    }
    try {
      const binding = this.bindingStore.getByCoworkSessionId(coworkSessionId);
      if (binding) {
        this.stopPassiveFollow(binding.dshSessionId);
        this.knownLocalRpcIds.delete(binding.dshSessionId);
        this.bindingStore.deleteByCoworkSessionId(coworkSessionId);
      }
    } catch {
      // Best-effort cleanup when DB is unavailable or row already cascaded.
    }
    void this.runPendingFileCleanups();
  }

  async syncLocalTitle(coworkId: string, nativeId: string, rename: () => Promise<{ seq: number }>): Promise<void> {
    const previous = this.titleWrites.get(nativeId);
    const write = async () => {
      if (this.disposed || this.resolveCoworkSessionId(nativeId) !== coworkId) return;
      const { seq } = await rename();
      if (!this.disposed) this.bindingStore.recordTitleSeq(coworkId, nativeId, seq);
    };
    // Preserve local edit order even when an earlier RPC is still awaiting its receipt.
    const tail = (previous?.tail ?? Promise.resolve()).then(write, write);
    const state = previous ?? { tail };
    state.tail = tail;
    this.titleWrites.set(nativeId, state);
    try {
      await tail;
    } finally {
      if (this.titleWrites.get(nativeId)?.tail === tail) {
        this.titleWrites.delete(nativeId);
        const event = state.deferred;
        // A rejected local write still needs to replay any newer native edit.
        if (event && this.resolveCoworkSessionId(nativeId) === coworkId) {
          this.handleTitleProjection(nativeId, event.title, { seq: event.seq, isBaseline: false });
        }
      }
    }
  }

  /**
   * Sync title projection updates from DSH `session/control`.
   * On baseline frames, only fill missing/default titles so user-edited desktop
   * titles are preserved; on live incremental updates, apply the new title.
   */
  handleTitleProjection(
    dshSessionId: string,
    rawTitle: unknown,
    options: { isBaseline: boolean; seq?: number },
  ): void {
    if (typeof rawTitle !== 'string') return;
    const title = rawTitle.trim();
    if (!title) return;
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    const coworkSessionId = this.resolveCoworkSessionId(sid);
    if (!coworkSessionId) return;
    const session = this.coworkStore.getSession(coworkSessionId, 0);
    if (!session) return;
    const pending = this.titleWrites.get(sid);
    if (pending) {
      if (!options.isBaseline && options.seq !== undefined && options.seq > (pending.deferred?.seq ?? -1)) {
        pending.deferred = { seq: options.seq, title };
      }
      return;
    }
    if (options.seq !== undefined && options.seq <= this.bindingStore.getTitleSeq(sid)) return;
    if (matchesStoredTitle(session, title)) {
      if (!options.isBaseline && options.seq !== undefined) this.bindingStore.recordTitleSeq(coworkSessionId, sid, options.seq);
      return;
    }
    if (options.isBaseline) {
      const defaultTitle = this.getDefaultTitle();
      const isPlaceholderTitle = !session.title.trim() || session.title === defaultTitle;
      if (!isPlaceholderTitle && session.source !== CoworkSessionSource.DshExternal) {
        return;
      }
    }
    this.coworkStore.updateSession(coworkSessionId, { title }, { touchUpdatedAt: false });
    if (!options.isBaseline && options.seq !== undefined) {
      this.bindingStore.recordTitleSeq(coworkSessionId, sid, options.seq);
    }
    this.runtimeBridge.notifySessionsChanged([coworkSessionId]);
  }

  // A local snapshot may be used while the Host is busy starting. A known
  // newer, active or reassigned session still requires the regular open path.
  hasLocalHistory(id: string, nativeId: string | null): boolean {
    if (this.disposed || !this.client || this.pendingRollbackBindings.size || this.runtimeBridge.isLocallyActiveTurn(id)) return false;
    const binding = this.bindingStore.getByCoworkSessionId(id);
    if (!binding || binding.syncedSeq < 0 || binding.origin !== CoworkSessionSource.Desktop) return false;
    const sid = binding.dshSessionId;
    if (nativeId !== DSH_SESSION_ID_PREFIX + sid || this.bindingStore.getByDshSessionId(sid)?.coworkSessionId !== id
      || this.bindingStore.pendingAgentIds(id)
      || this.bindingStore.isExcludedSession(sid) || this.inFlightReconciles.has(sid)
      || this.runtimeBridge.isInternalDshSession(sid) || this.passiveFollowers.has(sid)) return false;
    const summary = this.summaryCache.get(sid);
    return !summary?.running && (summary?.projections?.asOfSeq ?? -1) <= binding.syncedSeq;
  }

  /**
   * Called when the user opens a Cowork session in the UI to catch up any
   * offline/missed external DSH events before returning messages.
   */
  async reconcileByCoworkSessionId(
    coworkSessionId: string,
    openingSequence?: (id: string) => Promise<number | undefined> | undefined,
  ): Promise<void> {
    if (this.disposed || !this.client) return;
    if (this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)) return;

    const binding = this.bindingStore.getByCoworkSessionId(coworkSessionId);
    let dshSessionId = binding?.dshSessionId ?? null;
    if (!dshSessionId) {
      const session = this.coworkStore.getSession(coworkSessionId, 0);
      if (session?.claudeSessionId?.startsWith(DSH_SESSION_ID_PREFIX)) {
        dshSessionId = stripDshSessionPrefix(session.claudeSessionId);
      }
    }
    if (!dshSessionId) return;
    if (this.passiveFollowers.has(dshSessionId)) return;

    const client = this.client;
    // A workbench selection already requested this session's live projection.
    // Never trust a cached header or an earlier navigation to skip catch-up.
    const pending = binding && binding.syncedSeq >= 0 && binding.origin === CoworkSessionSource.Desktop
      ? openingSequence?.(dshSessionId) : undefined;
    if (pending && binding) {
      const seq = await pending.catch((): undefined => undefined);
      if (this.disposed || this.client !== client || this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)) return;
      const fresh = this.bindingStore.getByCoworkSessionId(coworkSessionId);
      if (fresh?.dshSessionId !== dshSessionId) return;
      if (seq === binding.syncedSeq && seq === fresh.syncedSeq
        && this.hasLocalHistory(coworkSessionId, formatStoredDshSessionId(dshSessionId))) return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        this.reconcileDshSession(client, dshSessionId, this.summaryCache.get(dshSessionId), true),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ON_OPEN_RECONCILE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      console.debug('[DshExternalSync] On-open reconcile skipped:', error);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async runPendingFileCleanups(): Promise<void> {
    if (this.disposed) return;
    if (this.pendingFileCleanupDrain) {
      this.pendingFileCleanupDirty = true;
      return this.pendingFileCleanupDrain;
    }
    const run = (async () => {
      do {
        this.pendingFileCleanupDirty = false;
        if (this.cleanDeletedSessionFiles) {
          try {
            await this.cleanDeletedSessionFiles();
          } catch {
            // Retry on next connect/reconcile sweep.
          }
        }
        if (this.disposed) break;
        if (this.runtimeBridge.deleteSessionFiles) {
          await this.bindingStore.cleanExcludedFiles((sid) => {
            if (this.disposed) return Promise.resolve({ skipped: true });
            if (this.coworkStore.getSessionIdByClaudeSessionId?.(formatStoredDshSessionId(sid))) {
              return Promise.resolve({ skipped: true });
            }
            return this.runtimeBridge.deleteSessionFiles!(sid);
          });
        }
      } while (!this.disposed && this.pendingFileCleanupDirty);
    })().finally(() => {
      if (this.pendingFileCleanupDrain === run) {
        this.pendingFileCleanupDrain = null;
      }
    });
    this.pendingFileCleanupDrain = run;
    return run;
  }

  // Older imports already display under main, but still block continuation.
  // session/list omits isSeeded. Verify just the header without waking the
  // Agent or replaying history, including when the watermark is current.
  private async repairPendingPluginOwner(
    client: DshExternalSyncClient, id: string, summary: DshExternalSessionSummaryLike,
  ): Promise<void> {
    if (summary.origin !== DshSessionOrigin.Side || !this.bindingStore.pendingAgentIds(id)?.includes(AgentId.Main)) return;
    const { sessionId } = summary;
    let verified = summary;
    if (summary.isSeeded === undefined) {
      try {
        this.coworkStore.assertSessionAccess(id);
        const stream = client.followSession({
          address: { kind: 'session', sessionId }, maxMessages: 1, activate: false,
        }, AbortSignal.timeout(ON_OPEN_RECONCILE_TIMEOUT_MS));
        for await (const frame of stream) {
          const header = record(frame.header);
          if (header.id !== sessionId || header.origin !== summary.origin || header.parentSession || header.isSeeded !== false) return;
          verified = { ...summary, isSeeded: false };
          break;
        }
      } catch {
        return;
      }
    }
    if (this.disposed || this.client !== client || !isStandalonePluginSession(verified)
      || this.summaryCache.get(sessionId) !== summary || this.runtimeBridge.isLocallyActiveTurn(id)
      || this.runtimeBridge.isInternalDshSession(sessionId) || this.bindingStore.isExcludedSession(sessionId)) return;
    try {
      this.coworkStore.assertSessionAccess(id);
    } catch {
      return;
    }
    const task = this.coworkStore.getSession(id, 0);
    if (task?.source !== CoworkSessionSource.DshExternal || task.agentId !== AgentId.Main
      || !externalAgentCandidates(task.cwd, this.coworkStore.listAgents?.() ?? [], process.platform,
        this.getDefaultCwd(AgentId.Main)).includes(AgentId.Main)) return;
    if (this.bindingStore.confirmAgent(id, sessionId, AgentId.Main)) {
      this.runtimeBridge.notifySessionsChanged([id]);
    }
  }

  /**
   * Discover externally created DSH sessions and catch up any known bound
   * sessions that advanced while LobsterAI was disconnected.
   */
  async reconcileAllSessions(client: DshExternalSyncClient): Promise<void> {
    if (this.disposed) return;
    await this.runPendingFileCleanups();
    if (this.disposed || this.client !== client) return;

    let items: Array<Record<string, unknown>> = [];
    try {
      const response = await client.listSessions();
      items = Array.isArray(response?.items) ? response.items : [];
    } catch (error) {
      console.debug('[DshExternalSync] listSessions during reconcile failed:', error);
      return;
    }

    // Yield cooperatively across large session lists (e.g. 3k+ DSH sessions) so
    // main-thread IPC, streaming, and UI events are never starved during boot reconcile.
    let sliceStartedAt = performance.now();
    let itemsInSlice = 0;
    for (const rawItem of items) {
      if (this.disposed || this.client !== client) break;
      if (itemsInSlice >= 32 || (itemsInSlice > 0 && performance.now() - sliceStartedAt >= 8)) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (this.disposed || this.client !== client) break;
        sliceStartedAt = performance.now();
        itemsInSlice = 0;
      }
      itemsInSlice += 1;
      const summary = parseSessionSummary(rawItem, this.summaryCache);
      if (!summary) continue;
      this.summaryCache.set(summary.sessionId, summary);
      if (!isEligibleExternalDshSummary(summary)) continue;
      if (this.runtimeBridge.isInternalDshSession(summary.sessionId)) continue;

      const existingCoworkId = this.resolveCoworkSessionId(summary.sessionId);
      if (!existingCoworkId && this.bindingStore.isExcludedSession(summary.sessionId)) {
        continue;
      }
      if (existingCoworkId && this.runtimeBridge.isLocallyActiveTurn(existingCoworkId)) {
        continue;
      }
      if (!existingCoworkId && summary.blank) {
        continue;
      }

      if (summary.running) {
        this.ensurePassiveFollow(client, summary.sessionId, existingCoworkId);
        continue;
      }

      if (existingCoworkId && summary.origin === DshSessionOrigin.Side) {
        await this.repairPendingPluginOwner(client, existingCoworkId, summary);
        if (this.disposed || this.client !== client) break;
      }
      const binding = this.bindingStore.getByDshSessionId(summary.sessionId);
      const asOfSeq = summary.projections?.asOfSeq;
      if (
        existingCoworkId
        && binding
        && binding.syncedSeq >= 0
        && typeof asOfSeq === 'number'
        && asOfSeq <= binding.syncedSeq
      ) {
        // Projection watermark confirms no new durable events exist since last sync.
        const projectedTitle = extractSessionTitleFromSummary(summary);
        if (projectedTitle) {
          this.handleTitleProjection(summary.sessionId, projectedTitle, { isBaseline: true, seq: asOfSeq });
        }
        continue;
      }

      await this.reconcileDshSession(client, summary.sessionId, summary);
    }
  }

  private resolveCoworkSessionId(dshSessionId: string): string | null {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return null;
    const binding = this.bindingStore.getByDshSessionId(sid);
    if (binding) {
      const exists = this.coworkStore.sessionExists
        ? this.coworkStore.sessionExists(binding.coworkSessionId)
        : Boolean(this.coworkStore.getSession(binding.coworkSessionId, 0));
      if (exists) {
        this.runtimeBridge.registerDshSessionMapping(sid, binding.coworkSessionId);
        return binding.coworkSessionId;
      }
      this.bindingStore.deleteByDshSessionId(sid);
    }
    const storedId = this.coworkStore.getSessionIdByClaudeSessionId?.(formatStoredDshSessionId(sid)) ?? null;
    if (storedId) {
      this.bindingStore.upsertBinding({
        coworkSessionId: storedId,
        dshSessionId: sid,
        origin: CoworkSessionSource.Desktop,
      });
      this.runtimeBridge.registerDshSessionMapping(sid, storedId);
      return storedId;
    }
    if (binding) {
      // Stale binding pointed to a deleted Cowork session and no live session
      // owns this DSH ID; exclude it so it cannot resurrect as dsh-external.
      this.bindingStore.recordExcludedSession(sid, LocalDshExcludedReason.SessionDeleted, {
        coworkSessionId: binding.coworkSessionId,
        needsFileCleanup: !this.bindingStore.isHistoryStillReferenced(sid),
      });
    }
    return null;
  }

  private reconcileDshSession(
    client: DshExternalSyncClient,
    dshSessionId: string,
    summary?: DshExternalSessionSummaryLike,
    opening = false,
  ): Promise<void> {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return Promise.resolve();
    const existingInFlight = this.inFlightReconciles.get(sid);
    if (existingInFlight) return existingInFlight;

    const task = this.doReconcileDshSession(client, sid, summary, opening).finally(() => {
      if (this.inFlightReconciles.get(sid) === task) {
        this.inFlightReconciles.delete(sid);
      }
    });
    this.inFlightReconciles.set(sid, task);
    return task;
  }

  private async doReconcileDshSession(
    client: DshExternalSyncClient,
    dshSessionId: string,
    summary?: DshExternalSessionSummaryLike,
    opening = false,
  ): Promise<void> {
    if (this.disposed) return;
    if (this.runtimeBridge.isInternalDshSession(dshSessionId)) return;

    let coworkSessionId = this.resolveCoworkSessionId(dshSessionId);
    if (!coworkSessionId && this.bindingStore.isExcludedSession(dshSessionId)) return;
    if (coworkSessionId && this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)) return;

    const binding = coworkSessionId ? this.bindingStore.getByCoworkSessionId(coworkSessionId) : null;
    const syncedSeq = binding?.syncedSeq ?? -1;

    const checkTail = opening && syncedSeq >= 0 && (summary?.projections?.asOfSeq ?? -1) <= syncedSeq;
    const rawEvents = await this.fetchEventsAfterSeq(client, dshSessionId, syncedSeq, checkTail);
    if (rawEvents.length === 0) return;

    // Re-check after async RPC in case LobsterAI took over or created the session concurrently.
    if (this.pendingRollbackBindings.size) await this.waitForRollbackBindings(dshSessionId, coworkSessionId);
    if (this.client !== client || this.runtimeBridge.isInternalDshSession(dshSessionId)) return;
    const ownerBeforeFetch = coworkSessionId;
    coworkSessionId = this.resolveCoworkSessionId(dshSessionId);
    if (!coworkSessionId && this.bindingStore.isExcludedSession(dshSessionId)) return;
    if (ownerBeforeFetch !== coworkSessionId) {
      // Re-read the new owner's watermark before importing any inherited events.
      return this.doReconcileDshSession(client, dshSessionId, summary);
    }
    if (coworkSessionId && this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)) return;

    const translatedEvents = rawEvents.map((ev) => translateDshDurableEvent(dshSessionId, ev));
    if (coworkSessionId && syncedSeq < 0 && this.suppressLegacyReimport(dshSessionId, translatedEvents, coworkSessionId)) return;
    const maxObservedSeq = rawEvents.reduce(
      (max, ev) => (typeof ev.seq === 'number' && ev.seq > max ? ev.seq : max),
      syncedSeq,
    );

    if (!coworkSessionId) {
      const hasDisplayableMessage = translatedEvents.some(
        (item) => item.kind === 'messages' && item.messages.length > 0,
      );
      if (!hasDisplayableMessage) {
        return;
      }
      // Cold session lists have no seed flag. A complete replay includes the
      // inherited prefix marker for a fork, even when it has no parent ID.
      if (summary?.origin === DshSessionOrigin.Side && summary.isSeeded === undefined && Number(rawEvents[0].seq) <= 1) {
        summary = { ...summary, isSeeded: findInheritedForkSeedEndSeq(rawEvents) !== null };
      }
      coworkSessionId = this.createExternalCoworkSession(dshSessionId, summary, translatedEvents);
      if (!coworkSessionId) return;
    }

    const preMigrationCutoffTs =
      syncedSeq < 0 && binding !== null
        ? this.coworkStore.getMaxMessageTimestamp?.(coworkSessionId) ?? null
        : null;

    let ingestedMessage = false;
    let ingestedAny = false;
    let latestTitle: Extract<TranslatedDshDurableEvent, { kind: 'title' }> | null = null;
    let lastTurnEnd: ExternalTurnEnd | null = null;

    for (const item of translatedEvents) {
      if (item.seq <= syncedSeq) continue;
      if (item.kind === DshExternalRetry) {
        this.recordExternalRetry(dshSessionId, coworkSessionId, item);
        continue;
      }

      if (item.kind === 'title') {
        latestTitle = item;
        continue;
      }
      if (item.kind === 'turnStart' || item.kind === 'turnEnd') {
        lastTurnEnd = item.kind === 'turnEnd' ? item : null;
        continue;
      }
      if (item.kind !== 'messages') continue;

      for (const msg of item.messages) {
        if (this.shouldSkipTranslatedMessage(dshSessionId, msg, preMigrationCutoffTs)) {
          continue;
        }
        const persisted = await this.persistExternalMessage(client, dshSessionId, coworkSessionId, msg);
        if (persisted) {
          ingestedMessage = true;
          ingestedAny = true;
          this.runtimeBridge.emitMessage(coworkSessionId, asDshReplayMessage(persisted));
        }
      }
    }

    if (maxObservedSeq > syncedSeq) {
      this.bindingStore.advanceSyncedSeq(dshSessionId, maxObservedSeq);
    }

    if (latestTitle) {
      const isInheritedForkTitle = this.isInheritedForkTitleEvent(
        coworkSessionId,
        latestTitle.seq,
        rawEvents,
        syncedSeq,
        binding !== null,
      );
      this.handleTitleProjection(dshSessionId, latestTitle.title, {
        isBaseline: isInheritedForkTitle,
        seq: latestTitle.seq,
      });
    }

    const running = this.summaryCache.get(dshSessionId)?.running ?? summary?.running;
    if (lastTurnEnd && !running && !this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)) {
      const current = this.coworkStore.getSession(coworkSessionId, 0);
      if (ingestedMessage || syncedSeq >= 0 || current?.status === CoworkSessionStatusValue.Running) {
        if (lastTurnEnd.error && this.persistExternalTurnError(dshSessionId, coworkSessionId, lastTurnEnd)) {
          ingestedAny = true;
        }
        // Replaying an external turn must not replace its prompt time with the import time.
        this.applyExternalTurnEnd(coworkSessionId, lastTurnEnd, { touchUpdatedAt: false });
      }
      if (ingestedMessage) {
        this.runtimeBridge.settleExternalTurnUsage?.(coworkSessionId);
      }
    }

    if (ingestedAny) {
      this.runtimeBridge.notifySessionsChanged([coworkSessionId]);
    }
  }

  private isInheritedForkTitleEvent(
    coworkSessionId: string,
    titleSeq: number,
    rawEvents: readonly Record<string, unknown>[],
    syncedSeq: number,
    hasExistingBinding: boolean,
  ): boolean {
    const inheritedEndSeedSeq = findInheritedForkSeedEndSeq(rawEvents);
    if (inheritedEndSeedSeq !== null && titleSeq <= inheritedEndSeedSeq) {
      return true;
    }
    if (syncedSeq >= 0 || !hasExistingBinding) {
      return false;
    }
    const session = this.coworkStore.getSession(coworkSessionId, 0);
    if (!session?.parentSessionId && session?.forkedAt == null) {
      return false;
    }
    if (typeof session.forkedAt !== 'number') {
      return true;
    }
    const titleEvent = rawEvents.find((ev) => ev.seq === titleSeq);
    const eventTime = typeof titleEvent?.time === 'number' ? titleEvent.time : null;
    return eventTime === null || eventTime <= session.forkedAt;
  }

  private persistExternalTurnError(
    dshSessionId: string,
    coworkSessionId: string,
    end: ExternalTurnEnd,
  ): boolean {
    const errorText = end.error?.trim();
    if (!errorText) return false;
    const messageId = buildExternalDshMessageId(dshSessionId, end.seq, DshExternalMessagePartKind.TurnError);
    if (this.coworkStore.hasStoredMessage?.(messageId)) return false;
    const created = this.coworkStore.addMessage(
      coworkSessionId,
      {
        type: 'system',
        content: '',
        metadata: {
          error: errorText,
          seq: end.seq,
          dshSessionId,
          externalSource: CoworkSessionSource.DshExternal,
        },
      },
      end.timestamp,
      { id: messageId },
    );
    this.runtimeBridge.emitMessage(coworkSessionId, created);
    return true;
  }

  private applyExternalTurnEnd(
    sessionId: string,
    end: ExternalTurnEnd,
    options?: { touchUpdatedAt?: boolean },
  ): void {
    const runStatus = end.error ? RemoteRunStatus.Failed
      : end.aborted ? RemoteRunStatus.Cancelled : RemoteRunStatus.Succeeded;
    const status = terminalSessionStatus[runStatus];
    this.coworkStore.updateSession(sessionId, { status }, options);
    this.runtimeBridge.emitSessionStatus(sessionId, status);
    this.runtimeBridge.emitExternalRunTerminated(sessionId, runStatus);
  }

  private async fetchEventsAfterSeq(
    client: DshExternalSyncClient,
    dshSessionId: string,
    afterSeq: number,
    checkTail: boolean,
  ): Promise<Array<Record<string, unknown>>> {
    const pages: Array<Array<Record<string, unknown>>> = [];
    let throughSeq: number | undefined;
    let beforeSeq: number | undefined;

    // A reopened, synchronized task normally has no unseen events. Use the
    // smallest native page, without relying on the cached list as proof.
    const pagesAllowed = MAX_EXTERNAL_HISTORY_PAGES + (checkTail ? 1 : 0);
    for (let pageIndex = 0; pageIndex < pagesAllowed; pageIndex += 1) {
      const tail = checkTail && pageIndex === 0;
      let page: Record<string, unknown>;
      try {
        page = await client.getSessionEvents(
          { kind: 'session', sessionId: dshSessionId },
          {
            maxMessages: tail ? 1 : EXTERNAL_EVENT_PAGE_LIMIT,
            ...(throughSeq !== undefined ? { throughSeq } : {}),
            ...(beforeSeq !== undefined ? { beforeSeq } : {}),
          },
        );
      } catch {
        break;
      }

      const rawRecords = Array.isArray(page.records) ? page.records : [];
      const events = rawRecords
        .map((entry) => record(record(entry).event))
        .filter((ev) => typeof ev.seq === 'number');
      if (events.length === 0) break;

      const firstSeq = events[0].seq as number;
      if (tail && page.hasMore && firstSeq > afterSeq + 1) {
        // Do not ingest a partial tail. Retry the original page size at this
        // log cut so a failed read cannot advance the watermark over a gap.
        if (typeof page.cursor === 'number') throughSeq = page.cursor;
        continue;
      }
      const filtered = events.filter((ev) => (ev.seq as number) > afterSeq);
      pages.push(filtered);

      if (!page.hasMore || firstSeq <= afterSeq + 1) break;
      if (beforeSeq !== undefined && firstSeq >= beforeSeq) break;
      beforeSeq = firstSeq;
      if (typeof page.cursor === 'number' && throughSeq === undefined) {
        throughSeq = page.cursor;
      }
    }

    const merged = pages.reverse().flat();
    merged.sort((a, b) => (a.seq as number) - (b.seq as number));
    return merged;
  }

  private suppressLegacyReimport(
    dshSessionId: string,
    translatedEvents: readonly TranslatedDshDurableEvent[],
    coworkSessionId: string | null,
  ): boolean {
    if (!this.coworkStore.suppressLegacyDshReimport) return false;
    const messageIds = translatedEvents.flatMap(event => event.kind === 'messages' ? event.messages.map(message => message.id) : []);
    if (!this.coworkStore.suppressLegacyDshReimport(dshSessionId, messageIds, coworkSessionId)) return false;
    this.stopPassiveFollow(dshSessionId);
    if (coworkSessionId) this.runtimeBridge.notifySessionsChanged([coworkSessionId]);
    console.debug('[DshExternalSync] Suppressed re-import of a detached DSH journal');
    return true;
  }

  private createExternalCoworkSession(
    dshSessionId: string,
    summary: DshExternalSessionSummaryLike | undefined,
    translatedEvents: readonly TranslatedDshDurableEvent[],
  ): string | null {
    if (this.runtimeBridge.isInternalDshSession(dshSessionId)
      || this.bindingStore.isExcludedSession(dshSessionId)
      || this.suppressLegacyReimport(dshSessionId, translatedEvents, null)) return null;
    const agents = this.coworkStore.listAgents?.() ?? [];
    const candidates = externalAgentCandidates(
      summary?.cwd,
      agents,
      process.platform,
      this.getDefaultCwd(AgentId.Main),
    );
    const standalone = isStandalonePluginSession(summary);
    const directoryAgent = candidates.length === 1 ? candidates[0] : undefined;
    const agentId = standalone ? AgentId.Main : directoryAgent ?? AgentId.Main;
    const cwd = summary?.cwd?.trim() || this.getDefaultCwd(agentId);
    const title = deriveExternalSessionTitle({
      summary,
      translatedEvents,
      fallbackTitle: this.getDefaultTitle(),
    });
    // DSH lists sessions by last prompt time. Older snapshots can omit the summary.
    const firstMessage = translatedEvents.find(event => event.kind === 'messages' && event.messages.length > 0);
    const updatedAt = summary?.updatedAt ?? (firstMessage?.kind === 'messages' ? firstMessage.messages[0].timestamp : undefined);
    const created = this.coworkStore.createSession(
      title,
      cwd,
      '',
      'local',
      [],
      agentId,
      '',
      {
        source: CoworkSessionSource.DshExternal, updatedAt,
        // Choosing main automatically must not grant a shared or specialist
        // directory the desktop's default write permissions.
        ...(standalone && directoryAgent !== AgentId.Main && { permissionPreset: DshPermissionPreset.ReadOnly }),
      },
    );
    this.coworkStore.updateSession(
      created.id,
      {
        claudeSessionId: formatStoredDshSessionId(dshSessionId),
        status: summary?.running ? CoworkSessionStatusValue.Running : CoworkSessionStatusValue.Completed,
      },
      { touchUpdatedAt: false },
    );
    this.bindingStore.upsertBinding({
      coworkSessionId: created.id,
      dshSessionId,
      syncedSeq: -1,
      origin: CoworkSessionSource.DshExternal,
      ...(!standalone && candidates.length > 1 && { pendingAgentIds: candidates }),
    });
    this.runtimeBridge.registerDshSessionMapping(dshSessionId, created.id);
    this.runtimeBridge.notifySessionsChanged([created.id]);
    return created.id;
  }

  // A manual retry starts a new chargeable attempt on the same user message.
  // Preserve the primary trace for settlement and group only verified retries.
  private recordExternalRetry(
    dshSessionId: string, sessionId: string, retry: Extract<TranslatedDshDurableEvent, { kind: typeof DshExternalRetry }>,
  ) {
    if (this.knownLocalRpcIds.get(dshSessionId)?.has(retry.rpcId)
      || this.bindingStore.getByDshSessionId(dshSessionId)?.coworkSessionId !== sessionId) return;
    const user = this.coworkStore.getLatestUserMessage?.(sessionId);
    if (!user || user.timestamp > retry.timestamp) return;
    const metadata = record(user.metadata);
    if (metadata.dshSessionId && metadata.dshSessionId !== dshSessionId) return;
    if (typeof metadata.seq === 'number' && metadata.seq >= retry.seq) return;
    const trace = getCoworkLlmTrace(metadata);
    if (!trace || getCoworkLlmTraceIds(trace).includes(retry.traceId)) return;
    const relatedTraceIds = [...(trace.relatedTraceIds ?? []), retry.traceId];
    this.coworkStore.updateMessageContent(sessionId, user.id, user.content, {
      ...metadata, llmTrace: { ...record(metadata.llmTrace), relatedTraceIds },
    });
    this.runtimeBridge.registerExternalTurnUsageContext?.({
      traceId: retry.traceId, coworkSessionId: sessionId, userMessage: user.content,
    });
  }

  private shouldSkipTranslatedMessage(
    dshSessionId: string,
    msg: TranslatedExternalMessage,
    preMigrationCutoffTs: number | null,
  ): boolean {
    if (msg.rpcId && this.knownLocalRpcIds.get(dshSessionId)?.has(msg.rpcId)) {
      return true;
    }
    if (this.coworkStore.hasStoredMessage?.(msg.id)) {
      return true;
    }
    if (
      preMigrationCutoffTs !== null
      && msg.timestamp <= preMigrationCutoffTs + PRE_MIGRATION_TIMESTAMP_GRACE_MS
    ) {
      return true;
    }
    return false;
  }

  private async resolveImageAttachments(
    client: DshExternalSyncClient,
    dshSessionId: string,
    imageRefs: readonly DshWireImageRef[] | undefined,
  ): Promise<ReturnType<typeof buildCoworkImageAttachmentPreviews>> {
    if (!imageRefs || imageRefs.length === 0) return [];
    const resolved: CoworkImageAttachmentPayload[] = [];

    for (const ref of imageRefs) {
      const mimeType = ref.mediaType || 'image/png';
      const name = ref.name || 'image';
      if (ref.data) {
        const base64 = ref.data.replace(/^data:[^;]+;base64,/, '');
        resolved.push({
          name,
          mimeType,
          base64Data: base64,
        });
        continue;
      }
      if (ref.attachmentId && typeof client.readSessionAttachment === 'function') {
        try {
          const result = await client.readSessionAttachment(dshSessionId, ref.raw);
          if (
            result
            && typeof result.data === 'string'
            && result.data.length > 0
            && result.data.length <= Math.ceil((MAX_INLINE_IMAGE_ATTACHMENT_BYTES * 4) / 3)
          ) {
            const actualMime = typeof result.attachment?.mediaType === 'string'
              ? result.attachment.mediaType
              : mimeType;
            resolved.push({
              name: typeof result.attachment?.name === 'string' ? result.attachment.name : name,
              mimeType: actualMime,
              base64Data: result.data,
            });
          }
        } catch {
          // Non-fatal: keep text content even if attachment read fails.
        }
      }
    }

    return buildCoworkImageAttachmentPreviews(resolved);
  }

  private async persistExternalMessage(
    client: DshExternalSyncClient,
    dshSessionId: string,
    coworkSessionId: string,
    msg: TranslatedExternalMessage,
  ): Promise<CoworkMessage | null> {
    const imageAttachmentPreviews = msg.imageRefs
      ? await this.resolveImageAttachments(client, dshSessionId, msg.imageRefs)
      : [];
    if (this.coworkStore.hasStoredMessage?.(msg.id)
      || (msg.imageRefs && (
        this.runtimeBridge.isInternalDshSession(dshSessionId)
        || !this.coworkStore.getSession(coworkSessionId, 0)
      ))) return null;
    const metadata: Record<string, unknown> = {
      ...msg.metadata,
      ...(imageAttachmentPreviews.length > 0 ? { imageAttachmentPreviews } : {}),
    };
    const persisted = this.coworkStore.addMessage(
      coworkSessionId,
      {
        type: msg.type,
        content: msg.content,
        metadata,
      },
      msg.timestamp,
      { id: msg.id },
    );
    if (persisted.type === 'user') {
      const llmTrace = record(persisted.metadata?.llmTrace);
      const traceId = typeof llmTrace.traceId === 'string' ? llmTrace.traceId : '';
      if (traceId) {
        const session = this.coworkStore.getSession(coworkSessionId, 0);
        this.runtimeBridge.registerExternalTurnUsageContext?.({
          traceId,
          coworkSessionId,
          userMessage: persisted.content,
          ...(session?.title ? { title: session.title } : {}),
        });
      }
    }
    return persisted;
  }

  private ensurePassiveFollow(
    client: DshExternalSyncClient,
    dshSessionId: string,
    existingCoworkSessionId: string | null,
  ): void {
    if (this.disposed) return;
    if (this.passiveFollowers.has(dshSessionId)) return;
    if (this.runtimeBridge.isInternalDshSession(dshSessionId)) return;
    if (!existingCoworkSessionId && this.bindingStore.isExcludedSession(dshSessionId)) return;
    if (existingCoworkSessionId && this.runtimeBridge.isLocallyActiveTurn(existingCoworkSessionId)) {
      return;
    }

    const abortController = new AbortController();
    const state: PassiveFollowState = {
      dshSessionId,
      coworkSessionId: existingCoworkSessionId,
      abortController,
      currentThinkingMessageId: null,
      currentThinkingText: '',
      currentAssistantMessageId: null,
      currentAssistantText: '',
      lastFinalizedThinkingMessageId: null,
      lastFinalizedThinkingText: '',
      lastFinalizedAssistantMessageId: null,
      lastFinalizedAssistantText: '',
      lastCommittedAssistantSeq: null,
      seenRunning: true,
    };
    this.passiveFollowers.set(dshSessionId, state);

    if (existingCoworkSessionId) {
      this.coworkStore.updateSession(existingCoworkSessionId, { status: CoworkSessionStatusValue.Running });
      this.runtimeBridge.emitSessionStatus(existingCoworkSessionId, CoworkSessionStatusValue.Running);
    }

    const stream = client.followSession<Record<string, unknown>>(
      {
        address: { kind: 'session', sessionId: dshSessionId },
        assistantStream: true,
      },
      abortController.signal,
    );
    void this.consumePassiveFollow(client, state, stream);
  }

  private finalizePassiveThinking(state: PassiveFollowState, seq?: number): void {
    if (!state.coworkSessionId || !state.currentThinkingMessageId) return;
    const msgId = state.currentThinkingMessageId;
    const finalText = state.currentThinkingText;
    const meta: Record<string, unknown> = {
      isThinking: true,
      isStreaming: false,
      dshSessionId: state.dshSessionId,
      externalSource: CoworkSessionSource.DshExternal,
      ...(seq !== undefined ? { seq } : {}),
    };
    this.coworkStore.updateMessageContent(state.coworkSessionId, msgId, finalText, meta);
    this.runtimeBridge.emitMessageUpdate(state.coworkSessionId, msgId, finalText, meta);
    state.lastFinalizedThinkingMessageId = msgId;
    state.lastFinalizedThinkingText = finalText;
    state.currentThinkingMessageId = null;
    state.currentThinkingText = '';
  }

  private finalizePassiveAssistant(state: PassiveFollowState, seq?: number): void {
    if (!state.coworkSessionId || !state.currentAssistantMessageId) return;
    const msgId = state.currentAssistantMessageId;
    const finalText = state.currentAssistantText;
    const meta: Record<string, unknown> = {
      isStreaming: false,
      dshSessionId: state.dshSessionId,
      externalSource: CoworkSessionSource.DshExternal,
      ...(seq !== undefined ? { seq } : {}),
    };
    this.coworkStore.updateMessageContent(state.coworkSessionId, msgId, finalText, meta);
    this.runtimeBridge.emitMessageUpdate(state.coworkSessionId, msgId, finalText, meta);
    state.lastFinalizedAssistantMessageId = msgId;
    state.lastFinalizedAssistantText = finalText;
    state.currentAssistantMessageId = null;
    state.currentAssistantText = '';
  }

  private ensurePassiveStreamingMessage(
    state: PassiveFollowState,
    kind: 'thinking' | 'assistant',
  ): string | null {
    if (!state.coworkSessionId) return null;
    if (kind === 'thinking') {
      if (!state.currentThinkingMessageId) {
        const msg = this.coworkStore.addMessage(state.coworkSessionId, {
          type: 'assistant',
          content: '',
          metadata: {
            isThinking: true,
            isStreaming: true,
            dshSessionId: state.dshSessionId,
            externalSource: CoworkSessionSource.DshExternal,
          },
        });
        state.currentThinkingMessageId = msg.id;
        state.currentThinkingText = '';
        this.runtimeBridge.emitMessage(state.coworkSessionId, msg);
      }
      return state.currentThinkingMessageId;
    }
    if (!state.currentAssistantMessageId) {
      const msg = this.coworkStore.addMessage(state.coworkSessionId, {
        type: 'assistant',
        content: '',
        metadata: {
          isStreaming: true,
          dshSessionId: state.dshSessionId,
          externalSource: CoworkSessionSource.DshExternal,
        },
      });
      state.currentAssistantMessageId = msg.id;
      state.currentAssistantText = '';
      this.runtimeBridge.emitMessage(state.coworkSessionId, msg);
    }
    return state.currentAssistantMessageId;
  }

  private async consumePassiveFollow(
    client: DshExternalSyncClient,
    state: PassiveFollowState,
    stream: AsyncGenerator<Record<string, unknown>, void, void>,
  ): Promise<void> {
    const { dshSessionId } = state;
    try {
      for await (const frame of stream) {
        if (this.pendingRollbackBindings.size) {
          await this.waitForRollbackBindings(dshSessionId, state.coworkSessionId);
          if (this.runtimeBridge.isInternalDshSession(dshSessionId)) break;
          state.coworkSessionId = this.resolveCoworkSessionId(dshSessionId);
          if (!state.coworkSessionId && this.bindingStore.isExcludedSession(dshSessionId)) break;
        }
        if (state.abortController.signal.aborted || this.disposed) break;
        if (state.coworkSessionId && this.runtimeBridge.isLocallyActiveTurn(state.coworkSessionId)) {
          break;
        }

        if (frame.type === 'snapshot') {
          await this.handlePassiveSnapshot(client, state, frame);
          continue;
        }

        if (frame.type === 'assistant-stream') {
          this.handlePassiveAssistantStreamFrame(state, frame);
          continue;
        }

        if (frame.type === 'event' || (typeof frame.type === 'string' && frame.type.includes('/'))) {
          const ev = (frame.type === 'event' ? frame.event : frame) as Record<string, unknown> | undefined;
          if (!ev || typeof ev !== 'object') continue;
          const turnEnded = await this.handlePassiveDurableEvent(client, state, ev);
          if (turnEnded) break;
        }
      }
    } catch (error) {
      if (!state.abortController.signal.aborted) {
        console.debug('[DshExternalSync] Passive follow stream ended:', error);
      }
    } finally {
      this.finalizePassiveThinking(state);
      this.finalizePassiveAssistant(state);
      if (this.passiveFollowers.get(dshSessionId) === state) {
        this.passiveFollowers.delete(dshSessionId);
      }
    }
  }

  private async handlePassiveSnapshot(
    client: DshExternalSyncClient,
    state: PassiveFollowState,
    frame: Record<string, unknown>,
  ): Promise<void> {
    const header = record(frame.header);
    if (header.origin === DshSessionOrigin.Subagent || (typeof header.parentSession === 'string' && header.parentSession.trim())) {
      state.abortController.abort();
      return;
    }

    const headerCwd = typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd.trim() : undefined;
    const projections = record(frame.projections);
    const projValues = record(projections.values);
    const mergedSummary: DshExternalSessionSummaryLike = {
      ...(this.summaryCache.get(state.dshSessionId) ?? { sessionId: state.dshSessionId }),
      ...(headerCwd ? { cwd: headerCwd } : {}),
      ...(typeof header.origin === 'string' ? { origin: header.origin } : {}),
      ...(typeof header.isSeeded === 'boolean' ? { isSeeded: header.isSeeded } : {}),
      running: true,
      ...(Object.keys(projValues).length > 0 ? { projections: {
        values: projValues,
        asOfSeq: typeof projections.asOfSeq === 'number' ? projections.asOfSeq : undefined,
      } } : {}),
    };
    this.summaryCache.set(state.dshSessionId, mergedSummary);

    const rawRecords = Array.isArray(frame.records) ? frame.records : [];
    const events = rawRecords
      .map((entry) => record(record(entry).event))
      .filter((ev) => typeof ev.seq === 'number');
    const translated = events.map((ev) => translateDshDurableEvent(state.dshSessionId, ev));

    if (!state.coworkSessionId) {
      state.coworkSessionId = this.resolveCoworkSessionId(state.dshSessionId);
    }
    if (!state.coworkSessionId) {
      const hasDisplayable = translated.some((item) => item.kind === 'messages' && item.messages.length > 0);
      if (hasDisplayable) {
        state.coworkSessionId = this.createExternalCoworkSession(state.dshSessionId, mergedSummary, translated);
      }
    }
    if (!state.coworkSessionId) return;

    const binding = this.bindingStore.getByCoworkSessionId(state.coworkSessionId);
    const syncedSeq = binding?.syncedSeq ?? -1;
    const preMigrationCutoffTs =
      syncedSeq < 0 && binding !== null
        ? this.coworkStore.getMaxMessageTimestamp?.(state.coworkSessionId) ?? null
        : null;

    let maxSeq = syncedSeq;
    let ingestedAny = false;
    let latestTitle: Extract<TranslatedDshDurableEvent, { kind: 'title' }> | null = null;
    for (const item of translated) {
      if (item.seq > maxSeq) maxSeq = item.seq;
      if (item.seq <= syncedSeq) continue;
      if (item.kind === DshExternalRetry) {
        this.recordExternalRetry(state.dshSessionId, state.coworkSessionId, item);
        continue;
      }
      if (item.kind === 'title') {
        latestTitle = item;
        continue;
      }
      if (item.kind !== 'messages') continue;
      for (const msg of item.messages) {
        if (this.shouldSkipTranslatedMessage(state.dshSessionId, msg, preMigrationCutoffTs)) {
          continue;
        }
        const persisted = await this.persistExternalMessage(client, state.dshSessionId, state.coworkSessionId, msg);
        if (persisted) {
          ingestedAny = true;
          this.runtimeBridge.emitMessage(state.coworkSessionId, asDshReplayMessage(persisted));
        }
      }
    }
    if (maxSeq > syncedSeq) {
      this.bindingStore.advanceSyncedSeq(state.dshSessionId, maxSeq);
    }
    if (latestTitle) {
      const isInheritedForkTitle = this.isInheritedForkTitleEvent(
        state.coworkSessionId,
        latestTitle.seq,
        events,
        syncedSeq,
        binding !== null,
      );
      this.handleTitleProjection(state.dshSessionId, latestTitle.title, {
        isBaseline: isInheritedForkTitle,
        seq: latestTitle.seq,
      });
    }
    const snapshotTitle = extractSessionTitleFromSummary(mergedSummary);
    if (snapshotTitle) {
      this.handleTitleProjection(state.dshSessionId, snapshotTitle, { isBaseline: true, seq: mergedSummary.projections?.asOfSeq });
    }
    if (ingestedAny) {
      this.runtimeBridge.notifySessionsChanged([state.coworkSessionId]);
    }
  }

  private handlePassiveAssistantStreamFrame(
    state: PassiveFollowState,
    frame: Record<string, unknown>,
  ): void {
    if (!state.coworkSessionId) return;
    const inner = record(frame.frame);
    const innerType = typeof inner.type === 'string' ? inner.type : '';
    if (innerType === 'chunk') {
      const chunk = record(inner.chunk);
      const deltaText = extractExternalStreamChunkDelta(chunk);
      if (!deltaText) return;
      if (chunk.type === 'text-delta') {
        if (state.currentThinkingMessageId) {
          this.finalizePassiveThinking(state);
        }
        const msgId = this.ensurePassiveStreamingMessage(state, 'assistant');
        if (!msgId) return;
        state.currentAssistantText += deltaText;
        const meta = {
          isStreaming: true,
          dshSessionId: state.dshSessionId,
          externalSource: CoworkSessionSource.DshExternal,
        };
        this.coworkStore.updateMessageContent(state.coworkSessionId, msgId, state.currentAssistantText, meta);
        this.runtimeBridge.emitMessageUpdate(state.coworkSessionId, msgId, state.currentAssistantText, meta);
      } else if (chunk.type === 'reasoning-delta' || chunk.type === 'thinking-delta') {
        const msgId = this.ensurePassiveStreamingMessage(state, 'thinking');
        if (!msgId) return;
        state.currentThinkingText += deltaText;
        const meta = {
          isThinking: true,
          isStreaming: true,
          dshSessionId: state.dshSessionId,
          externalSource: CoworkSessionSource.DshExternal,
        };
        this.coworkStore.updateMessageContent(state.coworkSessionId, msgId, state.currentThinkingText, meta);
        this.runtimeBridge.emitMessageUpdate(state.coworkSessionId, msgId, state.currentThinkingText, meta);
      }
      return;
    }

    if (innerType === 'end') {
      if (isExternalFailedAssistantOutcome(inner.outcome)) {
        state.currentThinkingMessageId = null;
        state.currentThinkingText = '';
        state.currentAssistantMessageId = null;
        state.currentAssistantText = '';
        return;
      }
      const outcome = record(inner.outcome);
      const seq = typeof outcome.seq === 'number' ? outcome.seq : undefined;
      this.finalizePassiveThinking(state, seq);
      this.finalizePassiveAssistant(state, seq);
      state.lastCommittedAssistantSeq = seq ?? null;
    }
  }

  private async handlePassiveDurableEvent(
    client: DshExternalSyncClient,
    state: PassiveFollowState,
    ev: Record<string, unknown>,
  ): Promise<boolean> {
    const translated = translateDshDurableEvent(state.dshSessionId, ev);
    if (translated.seq < 0) return false;

    if (!state.coworkSessionId) {
      state.coworkSessionId = this.resolveCoworkSessionId(state.dshSessionId);
    }
    if (!state.coworkSessionId && translated.kind === 'messages' && translated.messages.length > 0) {
      state.coworkSessionId = this.createExternalCoworkSession(
        state.dshSessionId,
        this.summaryCache.get(state.dshSessionId),
        [translated],
      );
    }
    if (!state.coworkSessionId) return false;

    const binding = this.bindingStore.getByCoworkSessionId(state.coworkSessionId);
    const syncedSeq = binding?.syncedSeq ?? -1;

    if (translated.kind === DshExternalRetry) {
      if (translated.seq > syncedSeq) {
        this.recordExternalRetry(state.dshSessionId, state.coworkSessionId, translated);
        this.bindingStore.advanceSyncedSeq(state.dshSessionId, translated.seq);
      }
      return false;
    }

    if (translated.kind === 'turnStart') {
      state.lastFinalizedThinkingMessageId = null;
      state.lastFinalizedThinkingText = '';
      state.lastFinalizedAssistantMessageId = null;
      state.lastFinalizedAssistantText = '';
      state.lastCommittedAssistantSeq = null;
      this.coworkStore.updateSession(state.coworkSessionId, { status: CoworkSessionStatusValue.Running });
      this.runtimeBridge.emitSessionStatus(state.coworkSessionId, CoworkSessionStatusValue.Running);
      this.bindingStore.advanceSyncedSeq(state.dshSessionId, translated.seq);
      return false;
    }

    if (translated.kind === 'title') {
      this.handleTitleProjection(state.dshSessionId, translated.title, { isBaseline: false, seq: translated.seq });
      this.bindingStore.advanceSyncedSeq(state.dshSessionId, translated.seq);
      return false;
    }

    if (translated.kind === 'turnEnd') {
      this.finalizePassiveThinking(state);
      this.finalizePassiveAssistant(state);
      this.bindingStore.advanceSyncedSeq(state.dshSessionId, translated.seq);
      if (translated.error) {
        this.persistExternalTurnError(state.dshSessionId, state.coworkSessionId, translated);
      }
      this.applyExternalTurnEnd(state.coworkSessionId, translated);
      // A previously imported room may have been running during startup.
      // Its follow snapshot already supplies the header, so no extra RPC.
      const summary = this.summaryCache.get(state.dshSessionId);
      if (summary && isStandalonePluginSession(summary)) {
        await this.repairPendingPluginOwner(client, state.coworkSessionId, summary);
      }
      if (translated.error) {
        this.runtimeBridge.emitError(state.coworkSessionId, translated.error);
      } else if (!translated.aborted) {
        this.runtimeBridge.emitComplete(state.coworkSessionId, formatStoredDshSessionId(state.dshSessionId));
      }
      this.runtimeBridge.notifySessionsChanged([state.coworkSessionId]);
      return true;
    }

    if (translated.seq <= syncedSeq) return false;

    if (translated.kind === 'messages') {
      const isAssistantEvent = ev.type === 'assistant/message';
      if (isAssistantEvent) {
        this.applyPassiveAssistantEvent(state, translated.seq, translated.messages);
      } else {
        this.finalizePassiveThinking(state);
        this.finalizePassiveAssistant(state);
        state.lastFinalizedThinkingMessageId = null;
        state.lastFinalizedAssistantMessageId = null;
        state.lastCommittedAssistantSeq = null;
        for (const msg of translated.messages) {
          if (this.shouldSkipTranslatedMessage(state.dshSessionId, msg, null)) {
            continue;
          }
          const persisted = await this.persistExternalMessage(client, state.dshSessionId, state.coworkSessionId, msg);
          if (persisted) {
            this.runtimeBridge.emitMessage(state.coworkSessionId, persisted);
            if (persisted.type === 'user') {
              this.runtimeBridge.notifySessionsChanged([state.coworkSessionId]);
            }
          }
        }
      }
    }

    this.bindingStore.advanceSyncedSeq(state.dshSessionId, translated.seq);
    return false;
  }

  private applyPassiveAssistantEvent(
    state: PassiveFollowState,
    seq: number,
    messages: readonly TranslatedExternalMessage[],
  ): void {
    if (!state.coworkSessionId) return;
    const thinkingMsg = messages.find((m) => m.metadata.isThinking === true);
    const assistantMsg = messages.find((m) => m.metadata.isThinking !== true);

    if (thinkingMsg) {
      if (state.currentThinkingMessageId) {
        if (!state.currentThinkingText) state.currentThinkingText = thinkingMsg.content;
        this.finalizePassiveThinking(state, seq);
      } else if (state.lastFinalizedThinkingMessageId) {
        if (
          thinkingMsg.content !== state.lastFinalizedThinkingText
          || seq !== state.lastCommittedAssistantSeq
        ) {
          const meta: Record<string, unknown> = {
            ...thinkingMsg.metadata,
            isThinking: true,
            isStreaming: false,
            seq,
          };
          this.coworkStore.updateMessageContent(
            state.coworkSessionId,
            state.lastFinalizedThinkingMessageId,
            thinkingMsg.content,
            meta,
          );
          this.runtimeBridge.emitMessageUpdate(
            state.coworkSessionId,
            state.lastFinalizedThinkingMessageId,
            thinkingMsg.content,
            meta,
          );
        }
      } else if (!this.coworkStore.hasStoredMessage?.(thinkingMsg.id)) {
        const persisted = this.coworkStore.addMessage(
          state.coworkSessionId,
          { type: 'assistant', content: thinkingMsg.content, metadata: thinkingMsg.metadata },
          thinkingMsg.timestamp,
          { id: thinkingMsg.id },
        );
        this.runtimeBridge.emitMessage(state.coworkSessionId, persisted);
      }
    } else if (state.currentThinkingMessageId) {
      this.finalizePassiveThinking(state, seq);
    }

    if (assistantMsg) {
      if (state.currentAssistantMessageId) {
        if (!state.currentAssistantText) state.currentAssistantText = assistantMsg.content;
        this.finalizePassiveAssistant(state, seq);
      } else if (state.lastFinalizedAssistantMessageId) {
        if (
          assistantMsg.content !== state.lastFinalizedAssistantText
          || seq !== state.lastCommittedAssistantSeq
        ) {
          const meta: Record<string, unknown> = {
            ...assistantMsg.metadata,
            isStreaming: false,
            seq,
          };
          this.coworkStore.updateMessageContent(
            state.coworkSessionId,
            state.lastFinalizedAssistantMessageId,
            assistantMsg.content,
            meta,
          );
          this.runtimeBridge.emitMessageUpdate(
            state.coworkSessionId,
            state.lastFinalizedAssistantMessageId,
            assistantMsg.content,
            meta,
          );
        }
      } else if (!this.coworkStore.hasStoredMessage?.(assistantMsg.id)) {
        const persisted = this.coworkStore.addMessage(
          state.coworkSessionId,
          { type: 'assistant', content: assistantMsg.content, metadata: assistantMsg.metadata },
          assistantMsg.timestamp,
          { id: assistantMsg.id },
        );
        this.runtimeBridge.emitMessage(state.coworkSessionId, persisted);
      }
    } else if (state.currentAssistantMessageId) {
      this.finalizePassiveAssistant(state, seq);
    }

    state.lastFinalizedThinkingMessageId = null;
    state.lastFinalizedThinkingText = '';
    state.lastFinalizedAssistantMessageId = null;
    state.lastFinalizedAssistantText = '';
    state.lastCommittedAssistantSeq = null;
  }
}

export { buildExternalDshMessageId, DshExternalMessagePartKind };
