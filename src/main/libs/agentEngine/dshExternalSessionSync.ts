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
import type { ExternalStreamRow } from '../dsh/dshTranscriptPageRows';
import { missingChunks } from '../dsh/dshTurnRecovery';
import type { DshTypertClient } from '../dsh/dshTypertClient';
import { type ExternalUsageTicket, externalUsageTicket } from '../dsh/externalTurnUsage';
import {
  LocalDshExcludedReason,
  type LocalDshSessionBindingStore,
} from '../dsh/localDshSessionBindingStore';
import {
  asDshReplayMessage,
  buildExternalDshMessageId,
  deriveExternalSessionTitle,
  DshDurableEventType,
  DshExternalMessagePartKind,
  DshExternalRetry,
  type DshExternalSessionSummaryLike,
  DshSessionOrigin,
  type DshWireImageRef,
  externalAgentCandidates,
  type ExternalCwdAgentCandidate,
  externalTurnStepKey,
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
  getUserBefore?(sessionId: string, dshSessionId: string, beforeSeq: number): CoworkMessage | null;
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
  findExternalAssistant(sessionId: string, dshSessionId: string, seq: number, thinking: boolean):
    Pick<CoworkMessage, 'id' | 'content'> | undefined;
  readExternalStreamRows(sessionId: string, dshSessionId: string): ExternalStreamRow[];
  deleteMessage(sessionId: string, messageId: string): boolean;
  pendingExternalUsage?(): ExternalUsageTicket[];
  runSessionTransaction<T>(operation: () => T): T;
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
  settleExternalTurnUsage?(coworkSessionId: string, ticket: ExternalUsageTicket): void | Promise<void>;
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

interface StreamPart {
  id: string;
  text: string;
  streaming: boolean;
}

interface ReplayState {
  dshSessionId: string;
  coworkSessionId: string | null;
  abortController?: AbortController;
  end?: ExternalTurnEnd;
  through?: number;
  checkpoint?: number;
  ingested?: boolean;
}

interface PassiveFollowState extends ReplayState {
  abortController: AbortController;
  startedAfterSeq?: number;
  turnStep?: string;
  attemptId?: string;
  thinking?: StreamPart;
  assistant?: StreamPart;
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
    void this.resumeExternalUsage(client).catch(error => {
      console.warn('[DshExternalSync] Could not recover external usage', error);
    });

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
    const state: ReplayState = { dshSessionId, coworkSessionId: this.resolveCoworkSessionId(dshSessionId) };
    while (this.client === client && !this.disposed) {
      const id = state.coworkSessionId;
      if (this.runtimeBridge.isInternalDshSession(dshSessionId) || this.passiveFollowers.has(dshSessionId)
        || (id ? this.runtimeBridge.isLocallyActiveTurn(id) : this.bindingStore.isExcludedSession(dshSessionId))) return;
      const saved = this.bindingStore.getByDshSessionId(dshSessionId)?.syncedSeq ?? -1;
      if (state.checkpoint !== undefined && state.checkpoint !== saved) return;
      const after = state.through ?? saved;
      const checkTail = opening && after >= 0 && (summary?.projections?.asOfSeq ?? -1) <= after;
      const batch = await this.fetchEventsAfterSeq(client, dshSessionId, after, checkTail);
      if (!batch?.events.length) return;

      if (this.pendingRollbackBindings.size) await this.waitForRollbackBindings(dshSessionId, id);
      if (this.client !== client || this.disposed || this.runtimeBridge.isInternalDshSession(dshSessionId)
        || this.passiveFollowers.has(dshSessionId)) return;
      const owner = this.resolveCoworkSessionId(dshSessionId);
      if (owner !== id || (this.bindingStore.getByDshSessionId(dshSessionId)?.syncedSeq ?? -1) !== saved) {
        // Ownership changed while the RPC was pending. Discard the entire old replay context.
        state.coworkSessionId = owner;
        state.through = state.checkpoint = state.end = undefined;
        state.ingested = false;
        opening = false;
        continue;
      }
      if (owner && this.runtimeBridge.isLocallyActiveTurn(owner)) return;
      await this.replayBatch(client, state, summary, batch.events, batch.hasNewer);
      if (!batch.hasNewer || state.through === undefined || state.through <= after) return;
      opening = false;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  // Both follow snapshots and cold history page backwards. Only the final batch
  // can prove that a candidate turn/end was not followed by another turn/start.
  private async replayBatch(
    client: DshExternalSyncClient,
    state: ReplayState,
    summary: DshExternalSessionSummaryLike | undefined,
    rawEvents: Record<string, unknown>[],
    hasNewer: boolean,
  ): Promise<void> {
    const { dshSessionId } = state;
    let { coworkSessionId } = state;
    const binding = this.bindingStore.getByDshSessionId(dshSessionId);
    const syncedSeq = state.through ?? binding?.syncedSeq ?? -1;
    const translatedEvents = rawEvents.map(ev => translateDshDurableEvent(dshSessionId, ev));
    if (coworkSessionId && syncedSeq < 0 && this.suppressLegacyReimport(dshSessionId, translatedEvents, coworkSessionId)) return;
    const maxObservedSeq = translatedEvents.reduce((max, ev) => Math.max(max, ev.seq), syncedSeq);
    if (!coworkSessionId) {
      if (!translatedEvents.some(item => item.kind === 'messages' && item.messages.length > 0)) return;
      if (summary?.origin === DshSessionOrigin.Side && summary.isSeeded === undefined && Number(rawEvents[0].seq) <= 1) {
        summary = { ...summary, isSeeded: findInheritedForkSeedEndSeq(rawEvents) !== null };
      }
      coworkSessionId = this.createExternalCoworkSession(dshSessionId, summary, translatedEvents);
      if (!coworkSessionId) return;
      state.coworkSessionId = coworkSessionId;
    }
    const preMigrationCutoffTs = syncedSeq < 0 && binding !== null
      ? this.coworkStore.getMaxMessageTimestamp?.(coworkSessionId) ?? null
      : null;

    let ingestedAny = false;
    const hasStreamRows = this.coworkStore.readExternalStreamRows(coworkSessionId, dshSessionId).length > 0;
    let latestTitle: Extract<TranslatedDshDurableEvent, { kind: 'title' }> | null = null;
    for (const item of translatedEvents) {
      if (item.seq <= syncedSeq) continue;
      if (hasStreamRows) this.reconcileStreamRows(coworkSessionId, dshSessionId, item);
      if (item.kind === DshExternalRetry) {
        state.end = undefined;
        this.recordExternalRetry(dshSessionId, coworkSessionId, item);
        continue;
      }
      if (item.kind === 'title') {
        latestTitle = item;
        continue;
      }
      if (item.kind === 'turnStart' || item.kind === 'turnEnd') {
        state.end = item.kind === 'turnEnd' ? item : undefined;
        continue;
      }
      if (item.kind !== 'messages') continue;
      if (item.messages.some(msg => msg.type === 'user')) state.end = undefined;
      for (const msg of item.messages) {
        if (this.shouldSkipTranslatedMessage(dshSessionId, msg, preMigrationCutoffTs)) continue;
        const persisted = await this.persistExternalMessage(client, dshSessionId, coworkSessionId, msg);
        if (persisted) state.ingested = true;
        if (persisted?.created) {
          ingestedAny = true;
          this.runtimeBridge.emitMessage(coworkSessionId, asDshReplayMessage(persisted.created));
        }
      }
    }
    if (this.client !== client || this.disposed || state.abortController?.signal.aborted
      || this.runtimeBridge.isLocallyActiveTurn(coworkSessionId)
      || (!state.abortController && this.passiveFollowers.has(dshSessionId))
      || this.resolveCoworkSessionId(dshSessionId) !== coworkSessionId
      || (this.bindingStore.getByDshSessionId(dshSessionId)?.syncedSeq ?? -1) !== (binding?.syncedSeq ?? -1)) return;
    if (latestTitle) {
      const isBaseline = this.isInheritedForkTitleEvent(coworkSessionId, latestTitle.seq, rawEvents, syncedSeq, binding !== null);
      this.handleTitleProjection(dshSessionId, latestTitle.title, { isBaseline, seq: latestTitle.seq });
    }
    const running = this.summaryCache.get(dshSessionId)?.running ?? summary?.running;
    const eligible = state.ingested || syncedSeq >= 0
      || this.coworkStore.getSession(coworkSessionId, 0)?.status === CoworkSessionStatusValue.Running;
    let committed = false;
    if (state.end && !hasNewer && (state.abortController || !running) && eligible) {
      const addedError = this.applyExternalTurnEnd(dshSessionId, coworkSessionId, state.end, maxObservedSeq, { touchUpdatedAt: false });
      if (addedError) ingestedAny = true;
      state.end = undefined;
      committed = true;
    }
    // Keep an undecided terminal replayable even if the process dies before the
    // next page. The in-memory read offset can progress beyond the durable one.
    const checkpoint = state.end && eligible ? state.end.seq - 1 : maxObservedSeq;
    if (!committed && checkpoint > (binding?.syncedSeq ?? -1)) this.bindingStore.advanceSyncedSeq(dshSessionId, checkpoint);
    state.through = maxObservedSeq;
    state.checkpoint = checkpoint;
    if (ingestedAny) this.runtimeBridge.notifySessionsChanged([coworkSessionId]);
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
  ): CoworkMessage | null {
    const errorText = end.error?.trim();
    if (!errorText) return null;
    const messageId = buildExternalDshMessageId(dshSessionId, end.seq, DshExternalMessagePartKind.TurnError);
    if (this.coworkStore.hasStoredMessage?.(messageId)) return null;
    return this.coworkStore.addMessage(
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
  }

  private applyExternalTurnEnd(
    dshSessionId: string,
    sessionId: string,
    end: ExternalTurnEnd,
    throughSeq: number,
    options?: { touchUpdatedAt?: boolean },
  ): boolean {
    const runStatus = end.error ? RemoteRunStatus.Failed
      : end.aborted ? RemoteRunStatus.Cancelled : RemoteRunStatus.Succeeded;
    const status = terminalSessionStatus[runStatus];
    const { errorMessage, ticket } = this.coworkStore.runSessionTransaction(() => {
      const message = this.persistExternalTurnError(dshSessionId, sessionId, end);
      this.coworkStore.updateSession(sessionId, { status }, options);
      const ticket = this.markExternalUsage(sessionId, dshSessionId, end);
      this.bindingStore.advanceSyncedSeq(dshSessionId, throughSeq);
      return { errorMessage: message, ticket };
    });
    if (ticket) void this.settleExternalUsage(ticket);
    if (errorMessage) this.runtimeBridge.emitMessage(sessionId, errorMessage);
    this.runtimeBridge.emitSessionStatus(sessionId, status);
    this.runtimeBridge.emitExternalRunTerminated(sessionId, runStatus);
    return Boolean(errorMessage);
  }

  private markExternalUsage(sessionId: string, dshSessionId: string, end: ExternalTurnEnd): ExternalUsageTicket | undefined {
    const user = this.userBefore(sessionId, dshSessionId, end.seq);
    const ticket = externalUsageTicket(user, sessionId, dshSessionId, end.seq, end.aborted);
    if (!user || !ticket || user.metadata?.externalUsageAttempt === ticket.attemptId) return;
    this.coworkStore.updateMessageContent(sessionId, user.id, user.content, {
      ...user.metadata, externalUsageAttempt: ticket.attemptId, externalUsagePending: ticket,
    });
    return ticket;
  }

  private async settleExternalUsage(ticket: ExternalUsageTicket): Promise<void> {
    try {
      await this.runtimeBridge.settleExternalTurnUsage?.(ticket.sessionId, ticket);
    } catch (error) {
      console.warn('[DshExternalSync] External usage refresh deferred', error);
    }
  }

  private async resumeExternalUsage(client: DshExternalSyncClient): Promise<void> {
    for (const ticket of this.coworkStore.pendingExternalUsage?.() ?? []) {
      if (this.disposed || this.client !== client) return;
      if (this.bindingStore.getByDshSessionId(ticket.dshSessionId)?.coworkSessionId !== ticket.sessionId) continue;
      await this.settleExternalUsage(ticket);
    }
  }

  private async fetchEventsAfterSeq(
    client: DshExternalSyncClient,
    dshSessionId: string,
    afterSeq: number,
    checkTail: boolean,
    throughSeq?: number,
  ): Promise<{ events: Array<Record<string, unknown>>; hasNewer: boolean } | null> {
    const pages: Array<Array<Record<string, unknown>>> = [];
    let beforeSeq: number | undefined;

    // A reopened, synchronized task normally has no unseen events. Use the
    // smallest native page, without relying on the cached list as proof.
    let hasNewer = false;
    const pagesAllowed = MAX_EXTERNAL_HISTORY_PAGES + 1;
    for (let pageIndex = 0; pageIndex < pagesAllowed; pageIndex += 1) {
      if (this.client !== client || this.disposed) return null;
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
        return null;
      }

      const rawRecords = Array.isArray(page.records) ? page.records : [];
      const events = rawRecords
        .map((entry) => record(record(entry).event))
        .filter((ev) => typeof ev.seq === 'number');
      if (events.length === 0 || events.length !== rawRecords.length) return null;

      const firstSeq = events[0].seq as number;
      const lastSeq = events[events.length - 1].seq as number;
      if (beforeSeq !== undefined && (firstSeq >= beforeSeq || lastSeq !== beforeSeq - 1)) return null;
      if (beforeSeq === undefined && throughSeq !== undefined && lastSeq !== throughSeq) return null;
      if (pageIndex === 0 && page.hasMore && firstSeq > afterSeq + 1) {
        // DSH pages backwards. For a large gap, anchor the first batch near
        // the saved position so the page limit never discards older events.
        const windowEnd = afterSeq + EXTERNAL_EVENT_PAGE_LIMIT * MAX_EXTERNAL_HISTORY_PAGES;
        const cursor = throughSeq ?? (typeof page.cursor === 'number' ? page.cursor : lastSeq);
        hasNewer = cursor > windowEnd;
        throughSeq = Math.min(cursor, windowEnd);
        if (tail || hasNewer) continue;
      }
      pages.push(events.filter((ev) => (ev.seq as number) > afterSeq));
      if (!page.hasMore || firstSeq <= afterSeq + 1) {
        return { events: pages.reverse().flat(), hasNewer };
      }
      beforeSeq = firstSeq;
    }
    // A stalled or truncated read cannot acknowledge any part of the suffix.
    return null;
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
  private userBefore(sessionId: string, dshSessionId: string, seq: number): CoworkMessage | null | undefined {
    return this.coworkStore.getUserBefore
      ? this.coworkStore.getUserBefore(sessionId, dshSessionId, seq)
      : this.coworkStore.getLatestUserMessage?.(sessionId);
  }

  private recordExternalRetry(
    dshSessionId: string, sessionId: string, retry: Extract<TranslatedDshDurableEvent, { kind: typeof DshExternalRetry }>,
  ) {
    if (this.knownLocalRpcIds.get(dshSessionId)?.has(retry.rpcId)
      || this.bindingStore.getByDshSessionId(dshSessionId)?.coworkSessionId !== sessionId) return;
    const user = this.userBefore(sessionId, dshSessionId, retry.seq);
    if (!user || user.timestamp > retry.timestamp) return;
    const metadata = record(user.metadata);
    if (metadata.dshSessionId && metadata.dshSessionId !== dshSessionId) return;
    if (typeof metadata.seq === 'number' && metadata.seq >= retry.seq) return;
    const trace = getCoworkLlmTrace(metadata);
    if (!trace || !user.metadata?.llmTrace || getCoworkLlmTraceIds(trace).includes(retry.traceId)) return;
    const relatedTraceIds = [...(trace.relatedTraceIds ?? []), retry.traceId];
    const next = { ...user.metadata, llmTrace: { ...user.metadata.llmTrace, relatedTraceIds } };
    // Re-arm previously completed work before the next terminal. A crash here
    // must not strand a retry behind the old attempt's successful settlement.
    const ticket = next.externalUsageAttempt
      ? externalUsageTicket({ ...user, metadata: next }, sessionId, dshSessionId, retry.seq, false)
      : undefined;
    this.coworkStore.updateMessageContent(sessionId, user.id, user.content, {
      ...next, ...(ticket ? { externalUsagePending: ticket } : {}),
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
  ): Promise<{ created?: CoworkMessage } | null> {
    const imageAttachmentPreviews = msg.imageRefs
      ? await this.resolveImageAttachments(client, dshSessionId, msg.imageRefs)
      : [];
    if (this.coworkStore.hasStoredMessage?.(msg.id)
      || (msg.imageRefs && (
        this.runtimeBridge.isInternalDshSession(dshSessionId)
        || !this.coworkStore.getSession(coworkSessionId, 0)
      ))) return null;
    if (msg.type === DshExternalMessagePartKind.Assistant) {
      const streamed = this.coworkStore.findExternalAssistant(
        coworkSessionId, dshSessionId, msg.dshSeq, msg.metadata.isThinking === true,
      );
      if (streamed) {
        // The committed body is authoritative even if streaming stopped mid-delta.
        if (streamed.content !== msg.content) {
          this.coworkStore.updateMessageContent(coworkSessionId, streamed.id, msg.content, msg.metadata);
          this.runtimeBridge.emitMessageUpdate(coworkSessionId, streamed.id, msg.content, msg.metadata);
        }
        return {};
      }
    }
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
    return { created: persisted };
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

  // Until the Host commits a sequence the row belongs to the first assistant
  // event after its cursor, never to a later turn with coincidentally similar text.
  private reconcileStreamRows(
    sessionId: string,
    dshSessionId: string,
    event?: TranslatedDshDurableEvent,
  ): void {
    if (event?.kind === 'title' || (event?.kind === 'ignore' && !event.discardStream)) return;
    // A concurrent follow may have committed a row while replay awaited an attachment.
    const rows = this.coworkStore.readExternalStreamRows(sessionId, dshSessionId)
      .filter(row => !event || row.afterSeq < event.seq);
    if (!rows.length) return;
    const messages = event?.kind === 'messages' ? event.messages : [];
    const turnStep = event?.kind === 'messages' ? event.turnStep : undefined;
    const cleared: Record<string, unknown> = { isStreaming: false, dshStreamAfterSeq: undefined, dshStreamTurnStep: undefined };
    const changes = this.coworkStore.runSessionTransaction(() => rows.map(row => {
      const msg = messages.find(m => (!row.turnStep || !turnStep || row.turnStep === turnStep)
        && m.type === DshExternalMessagePartKind.Assistant
        && (m.metadata.isThinking === true) === row.thinking);
      if (msg && !this.coworkStore.hasStoredMessage?.(msg.id)
        && !this.coworkStore.findExternalAssistant(sessionId, dshSessionId, msg.dshSeq, row.thinking)) {
        const metadata = { ...msg.metadata, ...cleared };
        this.coworkStore.updateMessageContent(sessionId, row.id, msg.content, metadata);
        return { row, content: msg.content, metadata };
      }
      if (!this.coworkStore.deleteMessage(sessionId, row.id)) throw new Error('Failed to retire external stream row');
      return { row, content: '', metadata: cleared };
    }));
    const state = this.passiveFollowers.get(dshSessionId);
    for (const { row, content, metadata } of changes) {
      const kind = row.thinking ? DshExternalMessagePartKind.Thinking : DshExternalMessagePartKind.Assistant;
      if (state?.[kind]?.id === row.id) state[kind] = undefined;
      this.runtimeBridge.emitMessageUpdate(sessionId, row.id, content, metadata);
    }
    if (changes.some(change => !change.content)) this.runtimeBridge.notifySessionsChanged([sessionId]);
  }

  // Reasoning can finish before the first text delta, when there is no seq yet.
  // Keep both row IDs until the commit so a restart can match both parts.
  private finishPassiveStream(state: PassiveFollowState, seq?: number, keepPending = false): void {
    const sessionId = state.coworkSessionId;
    if (!sessionId) return;
    const updates = [state.thinking, state.assistant].flatMap(part => {
      if (!part || (!part.streaming && seq === undefined)) return [];
      return [{ part, metadata: {
        ...(part === state.thinking ? { isThinking: true } : {}),
        isStreaming: false,
        dshSessionId: state.dshSessionId,
        externalSource: CoworkSessionSource.DshExternal,
        ...(seq !== undefined ? { seq, dshStreamAfterSeq: undefined, dshStreamTurnStep: undefined } : {}),
      } }];
    });
    if (updates.length) {
      this.coworkStore.runSessionTransaction(() => {
        for (const { part, metadata } of updates) {
          this.coworkStore.updateMessageContent(sessionId, part.id, part.text, metadata);
        }
      });
      for (const { part, metadata } of updates) {
        part.streaming = false;
        this.runtimeBridge.emitMessageUpdate(sessionId, part.id, part.text, metadata);
      }
    }
    if (!keepPending) {
      state.startedAfterSeq = undefined;
      state.turnStep = undefined;
      state.attemptId = undefined;
      state.thinking = undefined;
      state.assistant = undefined;
    }
  }

  private async consumePassiveFollow(
    client: DshExternalSyncClient,
    state: PassiveFollowState,
    stream: AsyncGenerator<Record<string, unknown>, void, void>,
  ): Promise<void> {
    const { dshSessionId } = state;
    const finish = () => {
      try {
        this.finishPassiveStream(state);
      } catch (error) {
        console.warn('[DshExternalSync] Failed to finalize external stream:', error);
      }
    };
    // Stop the animation before a replacement connection can adopt these IDs.
    state.abortController.signal.addEventListener('abort', finish, { once: true });
    let turnEnded = false;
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
          const attempt = record(record(frame.assistantStream).activeAttempt);
          if (attempt.attemptId && !state.abortController.signal.aborted && !this.disposed) {
            this.handlePassiveAssistantStreamFrame(state, { frame: { ...attempt, type: 'start' } });
            for (const chunk of missingChunks(attempt, 0)) this.handlePassiveAssistantStreamFrame(state, chunk);
          }
          continue;
        }

        if (frame.type === 'assistant-stream') {
          this.handlePassiveAssistantStreamFrame(state, frame);
          continue;
        }

        if (frame.type === 'event' || (typeof frame.type === 'string' && frame.type.includes('/'))) {
          const ev = (frame.type === 'event' ? frame.event : frame) as Record<string, unknown> | undefined;
          if (!ev || typeof ev !== 'object') continue;
          turnEnded = await this.handlePassiveDurableEvent(client, state, ev);
          if (turnEnded) break;
        }
      }
    } catch (error) {
      if (!state.abortController.signal.aborted) {
        console.debug('[DshExternalSync] Passive follow stream ended:', error);
      }
    } finally {
      state.abortController.signal.removeEventListener('abort', finish);
      if (this.passiveFollowers.get(dshSessionId) === state) {
        finish();
        this.passiveFollowers.delete(dshSessionId);
        // An idle notification during follow was deferred to its terminal
        // frame. If the stream closed first, retry from the last durable row.
        const summary = this.summaryCache.get(dshSessionId);
        if (!turnEnded && summary?.running === false && this.client === client && !state.abortController.signal.aborted) {
          void this.reconcileDshSession(client, dshSessionId, summary).catch(error => {
            console.debug('[DshExternalSync] Deferred idle reconciliation failed:', error);
          });
        }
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
      running: this.summaryCache.get(state.dshSessionId)?.running ?? true,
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
    if (!state.coworkSessionId) {
      state.coworkSessionId = this.resolveCoworkSessionId(state.dshSessionId);
    }
    if (frame.hasMore) {
      // Pin reads to the event before the snapshot. A later page may already
      // include live frames queued behind this snapshot on the same stream.
      let position = this.bindingStore.getByDshSessionId(state.dshSessionId)?.syncedSeq ?? -1;
      if (!events.length) throw new Error('Missing DSH follow snapshot');
      const throughSeq = (events[0].seq as number) - 1;
      while (position < throughSeq) {
        const batch = await this.fetchEventsAfterSeq(client, state.dshSessionId, position, false, throughSeq);
        if (!batch?.events.length) throw new Error('Incomplete DSH follow history');
        if (state.abortController.signal.aborted || this.client !== client
          || this.runtimeBridge.isInternalDshSession(state.dshSessionId)
          || this.resolveCoworkSessionId(state.dshSessionId) !== state.coworkSessionId
          || (state.coworkSessionId && this.runtimeBridge.isLocallyActiveTurn(state.coworkSessionId))) {
          state.abortController.abort();
          return;
        }
        await this.replayBatch(client, state, mergedSummary, batch.events, true);
        position = batch.events[batch.events.length - 1].seq as number;
      }
    }
    await this.replayBatch(client, state, mergedSummary, events, false);
    const snapshotTitle = extractSessionTitleFromSummary(mergedSummary);
    if (snapshotTitle && state.coworkSessionId) {
      this.handleTitleProjection(state.dshSessionId, snapshotTitle, { isBaseline: true, seq: mergedSummary.projections?.asOfSeq });
    }
  }

  private handlePassiveAssistantStreamFrame(
    state: PassiveFollowState,
    frame: Record<string, unknown>,
  ): void {
    if (!state.coworkSessionId) return;
    const inner = record(frame.frame);
    const innerType = typeof inner.type === 'string' ? inner.type : '';
    if (innerType === 'start') {
      state.startedAfterSeq = typeof inner.startedAfterSeq === 'number' ? inner.startedAfterSeq : undefined;
      state.turnStep = externalTurnStepKey(inner);
      state.attemptId = typeof inner.attemptId === 'string' ? inner.attemptId : undefined;
      return;
    }
    if (inner.attemptId && state.attemptId && inner.attemptId !== state.attemptId) return;
    if (innerType === 'end') {
      if (isExternalFailedAssistantOutcome(inner.outcome)) {
        this.reconcileStreamRows(state.coworkSessionId, state.dshSessionId);
        this.finishPassiveStream(state);
        return;
      }
      const outcome = record(inner.outcome);
      const seq = typeof outcome.seq === 'number' ? outcome.seq : undefined;
      this.finishPassiveStream(state, seq, seq === undefined);
      return;
    }
    if (innerType !== 'chunk') return;
    const chunk = record(inner.chunk);
    const delta = extractExternalStreamChunkDelta(chunk);
    if (!delta) return;
    const thinking = chunk.type === 'reasoning-delta' || chunk.type === 'thinking-delta';
    if (!thinking && chunk.type !== 'text-delta') return;
    if (!thinking && state.thinking?.streaming) this.finishPassiveStream(state, undefined, true);

    const kind = thinking ? DshExternalMessagePartKind.Thinking : DshExternalMessagePartKind.Assistant;
    state.startedAfterSeq ??= this.bindingStore.getByDshSessionId(state.dshSessionId)?.syncedSeq ?? -1;
    const metadata = {
      ...(thinking ? { isThinking: true } : {}),
      isStreaming: true,
      dshStreamAfterSeq: state.startedAfterSeq,
      dshStreamTurnStep: state.turnStep,
      dshSessionId: state.dshSessionId,
      externalSource: CoworkSessionSource.DshExternal,
    };
    let part = state[kind];
    if (!part) {
      const previous = this.coworkStore.readExternalStreamRows(state.coworkSessionId, state.dshSessionId)
        .find(row => row.thinking === thinking && row.afterSeq === state.startedAfterSeq
          && (!row.turnStep || !state.turnStep || row.turnStep === state.turnStep));
      const msg = previous ?? this.coworkStore.addMessage(state.coworkSessionId, { type: 'assistant', content: '', metadata });
      part = state[kind] = { id: msg.id, text: '', streaming: true };
      if ('content' in msg) this.runtimeBridge.emitMessage(state.coworkSessionId, msg);
    }
    part.streaming = true;
    part.text += delta;
    this.coworkStore.updateMessageContent(state.coworkSessionId, part.id, part.text, metadata);
    this.runtimeBridge.emitMessageUpdate(state.coworkSessionId, part.id, part.text, metadata);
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

    // A delayed control frame from an older turn must not terminate the active follow.
    if (translated.seq <= syncedSeq) return false;
    this.reconcileStreamRows(state.coworkSessionId, state.dshSessionId, translated);
    if (translated.kind === DshExternalRetry) {
      this.recordExternalRetry(state.dshSessionId, state.coworkSessionId, translated);
      this.bindingStore.advanceSyncedSeq(state.dshSessionId, translated.seq);
      return false;
    }

    if (translated.kind === 'turnStart') {
      this.finishPassiveStream(state);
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
      this.finishPassiveStream(state);
      this.applyExternalTurnEnd(state.dshSessionId, state.coworkSessionId, translated, translated.seq);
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

    if (translated.kind === 'messages') {
      this.finishPassiveStream(state, ev.type === DshDurableEventType.AssistantMessage ? translated.seq : undefined);
      for (const msg of translated.messages) {
        if (this.shouldSkipTranslatedMessage(state.dshSessionId, msg, null)) continue;
        const persisted = await this.persistExternalMessage(client, state.dshSessionId, state.coworkSessionId, msg);
        if (persisted?.created) {
          this.runtimeBridge.emitMessage(state.coworkSessionId, persisted.created);
          if (persisted.created.type === 'user') {
            this.runtimeBridge.notifySessionsChanged([state.coworkSessionId]);
          }
        }
      }
    }

    this.bindingStore.advanceSyncedSeq(state.dshSessionId, translated.seq);
    return false;
  }
}

export { buildExternalDshMessageId, DshExternalMessagePartKind };
