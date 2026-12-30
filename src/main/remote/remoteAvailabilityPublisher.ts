import { randomUUID } from 'crypto';

import { type RemoteOwner, RemoteRunStatus, type RemoteSyncLanes, RemoteSyncLaneStatus } from '../../shared/remote/constants';
import { RemoteDeletion } from '../../shared/remote/deletions';
import { getLanguage } from '../i18n';
import { payloadHash, sameOwner, serverPayloadHash, stableJson } from './canonical';
import { annotationRepairCandidates } from './remoteAnnotationRepair';
import { RemoteAnnotationDisplayVersion } from './remoteAnnotationText';
import { type AvailabilityRecoveryIdentity, AvailabilityRecoveryLane, availabilityRecoveryMetadataValid, RemoteAvailabilityAutoRecovery } from './remoteAvailabilityAutoRecovery';
import { acknowledgeAvailabilityDeletion, AvailabilityDeletion, availabilityDeletion, mirrorAvailabilityDeletionIdentity, rememberAvailabilityDeletionBinding } from './remoteAvailabilityDeletion';
import { AvailabilityHealthBatch, availabilitySourceHealth, recordAvailabilityObjectHealth } from './remoteAvailabilityHealth';
import { type ControlReconciliationPage,RemoteAvailabilityReconcile } from './remoteAvailabilityReconcile';
import { AvailabilityIdle, AvailabilityPriority, AvailabilityTurn, historyDiscoveryPaused } from './remoteAvailabilityScheduling';
import { availabilityControlSnapshot, type ControlSnapshot, markAvailabilityControl, touchAvailabilityControl } from './remoteAvailabilitySource';
import { AvailabilityReadState, type AvailabilityRequest, type AvailabilitySession, RemoteAvailabilityStore, ReplyModelDisplayVersion } from './remoteAvailabilityStore';
import { shouldSuppressRemoteUpload } from './remoteCloudSyncPolicy';
import { connectionRetryAfterMs } from './remoteConnectionRecovery';
import { RemoteDeletionProtocol, RemoteDeletionSyncKind } from './remoteDeletionSyncPolicy';
import { hasRemoteDeletionAdoption, matchesRemoteDeletionAdoption, readRemoteDeletionSync, reconcileRemoteDeletionSync, rememberRemoteDeletionAdoption, type RemoteDeletionSyncContext } from './remoteDeletionSyncState';
import { ensureDesktopInputJobs } from './remoteDesktopInputJobs';
import { HistoryItem, priorProjectionRevision, RemoteHistoryBackfill } from './remoteHistoryBackfill';
import { historyRepairPaused, RemoteHistoryCoverage, supportsHistory } from './remoteHistoryCoverage';
import { inventoryHealth } from './remoteHistoryInventory';
import { HistoryProtocol, HistoryStatus } from './remoteHistoryProtocol';
import { type HistoryContext, type HistoryOperation,HistoryPreparation } from './remoteHistoryStore';
import { type InputExpiry, inputExpiryKey, prepareInputExpiry, readyInputIds } from './remoteInputExpiry';
import { recentLiveCandidates } from './remoteLiveCandidates';
import { LiveFinalizations } from './remoteLiveFinalization';
import { RemoteLiveEncoderVersion, RemoteLiveEncodingError } from './remoteLiveMetadata';
import { RemoteLiveProjectionJob } from './remoteLiveProjectionJob';
import { assertLiveReceipt, receivedRepresentation, submittedRepresentation } from './remoteLiveReceipt';
import { type RecoveryCandidate,RemoteLiveRecovery } from './remoteLiveRecovery';
import { LiveConflict, liveConflict, RemoteLiveWait } from './remoteLiveWait';
import { remotePerformance, RemotePerformanceStage } from './remotePerformanceLog';
import { unsafePublication } from './remotePublicationPrivacy';
import { recoveryEvents, recoveryRequired, recoverySourceManifest } from './remoteRecoveryProof';
import { replyModelPresetNames } from './remoteReplyModel';
import type { RemoteSecurityCommit } from './remoteSecurityJournal';
import { startupHistoryDeferred } from './remoteStartup';
import type { CoreRemoteBinding, RemoteStore } from './remoteStore';
import { RemoteAvailabilityDiagnosticError, remoteDiagnosticLog, RemoteRepairDiagnostic, remoteSyncErrorMetadata } from './remoteSyncLog';
import type { RemoteRecoveryLimiter } from './remoteSyncRecoveryLedger';
import { recoveryFailure } from './remoteSyncRecoveryPolicy';
import { type RemoteSyncRepairCandidate, RemoteSyncRepairKind, RemoteSyncRepairReason } from './remoteSyncRepair';
import { activeRemoteSyncTargetContext } from './remoteSyncTargetStore';
import { observeSyncCommit, SyncTelemetry } from './remoteSyncTelemetry';
import { hasTaskCreditsSnapshot, isInheritedTaskUsage, taskUsageForkAt } from './remoteTaskCredits';
import { captureRemoteTelemetry } from './remoteTelemetry';

export interface AvailabilityContext { environment?: string; targetId?: string; routeEpoch?: number; scope: string; owner: RemoteOwner; deviceId: string; generation: string; supported: boolean; controlDeletionSupported?: boolean; taskCreditsSupported?: boolean; turnDetailsSupported?: boolean; replyModelLabelSupported?: boolean; historySupported?: boolean; checkpointPagesSupported?: boolean; publicationResolutionSupported?: boolean; recoveryCapabilities?: readonly string[]; recoveryDependencyEpoch?: number | null }
export const HistoryOwnership = { Owned: 'owned', Unowned: 'unowned', Unavailable: 'unavailable' } as const;
export type HistoryOwnershipResult = { state: typeof HistoryOwnership.Owned | typeof HistoryOwnership.Unowned }
  | { state: typeof HistoryOwnership.Unavailable; dependency: 'control_ledger' | 'context'; error: unknown };
interface Dependencies {
  store: RemoteStore;
  context(): AvailabilityContext | null;
  admitted(localId: string): boolean;
  recoveryLimiter?: RemoteRecoveryLimiter;
  backgroundRetryAt?: () => number;
  request(path: string, method: string, body: unknown, version: number, timeoutMs?: number): Promise<any>;
  onLiveObjectAcknowledged?(localId: string, objectKind: 'message' | 'tool', objectId: string): void;
}
const LIVE_MAX_SENT_PER_TURN = 2;
const LIVE_MAX_SENT_PER_SESSION = 1;
const LIVE_MAX_ENCODED_PER_TURN = 4;
const LIVE_BACKLOG_RESCHEDULE_MS = 150;
const recordKey = (record: { eventType: string; payload: Record<string, any> }): string => `${record.eventType}:${record.payload.run?.runId
  || record.payload.messageId || record.payload.approval?.approvalId || record.payload.question?.questionId || record.payload.session?.sessionId || ''}`;
// Session-wide controlVersion increments on unrelated control edits; excluding it from local
// dedupe hashes prevents O(N^2) re-publication of unchanged historical runs and decisions.
const recordHash = (record: { eventType: string; payload: Record<string, any> }): string => {
  if (record.eventType === 'run.updated' || record.eventType === 'approval.updated' || record.eventType === 'question.updated') {
    const { controlVersion: _controlVersion, ...payload } = record.payload;
    return payloadHash({ eventType: record.eventType, payload });
  }
  return payloadHash(record);
};
const CONTROL_TURN_YIELDED = 'REMOTE_CONTROL_TURN_YIELDED';
const SEALED_HISTORY_RUN_MISSING = 'REMOTE_SEALED_HISTORY_RUN_MISSING';
const BOOTSTRAP_RUN_SET_STALE = RemoteAvailabilityDiagnosticError.BootstrapRunSetStale;
const RUN_PROBE_DELAYS = [60_000, 300_000, 1_800_000, 3_600_000];
const CONTEXT_CHANGED = 'REMOTE_AVAILABILITY_CONTEXT_CHANGED';
const CONTROL_WIRE_BUDGET_BYTES = 64 * 1024;
const NON_ACTIONABLE_BACKOFF_MS = 30 * 60_000;
const publisherEpoch = Symbol('publisherEpoch');
const recoveredBootstrapReceipt = Symbol('recoveredBootstrapReceipt');
const backgroundDeferred = Symbol('backgroundDeferred');
const silentControlErrors = new Set<string>([
  RemoteAvailabilityDiagnosticError.ControlCheckpointBudget,
  RemoteAvailabilityDiagnosticError.ControlFactObjectBudget,
  RemoteAvailabilityDiagnosticError.ControlFactBatchBudget,
  RemoteAvailabilityDiagnosticError.ControlRequestBudget,
  RemoteAvailabilityDiagnosticError.ControlCoreSessionMissing,
  RemoteAvailabilityDiagnosticError.ControlCoreSessionClosed,
  RemoteAvailabilityDiagnosticError.ControlCoreRunMissing,
  RemoteAvailabilityDiagnosticError.ControlDecisionEvidenceMissing,
  RemoteAvailabilityDiagnosticError.ControlReconciliationInvalid,
  RemoteAvailabilityDiagnosticError.DeletionBindingUnresolved,
  RemoteAvailabilityDiagnosticError.DeletionIdentityConflict,
  RemoteAvailabilityDiagnosticError.CreditsRecoveryEvidenceMissing,
  RemoteAvailabilityDiagnosticError.PrivacyCoverageInvalid,
]);
const silentLiveErrors = new Set<string>([
  RemoteAvailabilityDiagnosticError.PublicationPrivacyRebuild,
  RemoteLiveEncodingError.RawMetadataBudget,
  RemoteLiveEncodingError.MetadataBudget,
  RemoteLiveEncodingError.MetadataInvalid,
  RemoteLiveEncodingError.MetadataStructureBudget,
  RemoteLiveEncodingError.IdentityInvalid,
  RemoteLiveEncodingError.ToolIdentityUnsupported,
  RemoteLiveEncodingError.ContentSizeUnknown,
  RemoteLiveEncodingError.ToolIdentityMissing,
]);
function isSilentDataError(lane: string | undefined, error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (lane === 'control') return silentControlErrors.has(error.message);
  if (lane === 'live') return silentLiveErrors.has(error.message);
  return false;
}
type CapturedContext = AvailabilityContext & { [publisherEpoch]?: number };
const backoff = [1000, 3000, 10000, 30000, 60000];
const historyRateLimitBackoff = [30_000, 60_000, 120_000, 300_000, 600_000];
function retryAfterHint(error: unknown): number {
  return connectionRetryAfterMs((error ?? {}) as Parameters<typeof connectionRetryAfterMs>[0]);
}

/** Independent control and current-content lanes. Legacy history errors never own either lane's retry clock. */
export class RemoteAvailabilityPublisher {
  readonly ledger: RemoteAvailabilityStore;
  private readonly encoder = new RemoteLiveProjectionJob();
  private readonly liveRecovery: RemoteLiveRecovery;
  private readonly autoRecovery: RemoteAvailabilityAutoRecovery;
  private readonly reconciliation: RemoteAvailabilityReconcile;
  private readonly reconciliationId = randomUUID();
  private controlWork: Promise<void> | null = null;
  private liveWork: Promise<void> | null = null;
  private historyWork: Promise<void> | null = null;
  // Physical slots survive invalidation until the HTTP/worker operation has actually exited.
  private controlSlot: Promise<void> | null = null;
  private liveSlot: Promise<void> | null = null;
  private historySlot: Promise<void> | null = null;
  private checkpointDeadline = 0;
  private readonly controlDeadlines = new Map<string, { until: number }>();
  private readonly pendingCursors = new Map<string, string>();
  private readonly taskCreditsCursors = new Map<string, string>();
  private checkpointRevision: { localId: string; revision: string } | null = null;
  private readonly historyRetry = new Map<string, number>();
  private readonly deferredLookups = new Map<string, number>();
  private readonly historyRateLimitCounts = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDue = 0;
  private timerEpoch = 0;
  private stopped = false;
  private readonly failures = new Map<string, { count: number; retryAt: number; silent?: boolean }>();
  private readonly liveScan = new Map<string, number>();
  private readonly backfill: RemoteHistoryBackfill;
  private readonly coverage: RemoteHistoryCoverage;
  private coverageWork: Promise<void> | null = null;
  private readonly coverageQueue = new Set<string>();
  private browsing: { localId: string; until: number } | null = null;
  private readonly scanOffsets = new Map<string, number>();
  private readonly idle = new AvailabilityIdle();
  private readonly priority = new AvailabilityPriority();
  private readonly contentRepresentations = new Map<string, string>();
  private readonly liveWait: RemoteLiveWait;
  private readonly finalizations = new LiveFinalizations();
  constructor(private readonly deps: Dependencies) {
    this.ledger = new RemoteAvailabilityStore(deps.store.db);
    this.liveWait = new RemoteLiveWait(this.ledger);
    this.liveRecovery = new RemoteLiveRecovery(this.ledger);
    this.backfill = new RemoteHistoryBackfill(this.ledger);
    this.coverage = new RemoteHistoryCoverage(this.ledger);
    this.autoRecovery = new RemoteAvailabilityAutoRecovery(action => action(this.ledger.db));
    this.reconciliation = new RemoteAvailabilityReconcile(this.ledger);
  }
  retryLive(localId?: string): boolean {
    const context = this.deps.context();
    if (!context || !this.current(context)) return false;
    const allowed = (id: string): boolean => {
      const binding = this.deps.store.controlBinding(id);
      return !!binding && !binding.migration_frozen && binding.device_id === context.deviceId
        && sameOwner(this.deps.store.owner(id), context.owner) && this.deps.admitted(id)
        && !this.deps.store.isSyncClosed(id) && !this.deps.store.get(`${AvailabilityDeletion.Prefix}${id}`)
        && availabilityRecoveryMetadataValid(this.ledger.db, context.scope, id);
    };
    const retriedFaults = this.liveRecovery.retry(context.scope, allowed, localId);
    const retriedAuto = this.autoRecovery.retryBlockedLive(
      context.scope,
      id => allowed(id) && this.ledger.session(context.scope, id)?.phase === 'active',
      localId,
    );
    if (retriedAuto.length) {
      this.failures.delete(`${context.scope}:live`);
      const objectKeys = new Set(retriedAuto.map(item => item.objectKey));
      const sessionPrefixes = [...new Set(retriedAuto.map(item => `${context.scope}:live:${item.localId}`))];
      for (const key of [...this.failures.keys()]) {
        if (objectKeys.has(key) || sessionPrefixes.some(prefix => key === prefix || key.startsWith(`${prefix}:`))) {
          this.failures.delete(key);
        }
      }
    }
    let history = false;
    if (localId && allowed(localId)) {
      const state = this.ledger.session(context.scope, localId);
      if (state && state.phase !== 'active') {
        history = this.retryControl(localId);
      } else if (state && supportsHistory(context)) {
        history = this.backfill.retry(state);
        this.failures.delete(context.scope + ':coverage:' + localId);
        this.failures.delete(context.scope + ':discovery:' + localId);
      }
    }
    const retried = retriedFaults + retriedAuto.length + Number(history);
    if (retried) { this.idle.reset(); this.wake(); }
    return retried > 0;
  }
  retryControl(localId?: string): boolean {
    const context = this.deps.context();
    if (!context || !this.current(context)) return false;
    let cleared = false;
    const scopeKey = `${context.scope}:control`;
    if (!localId) {
      if (this.failures.delete(scopeKey)) cleared = true;
      for (const key of [...this.failures.keys()]) {
        if (key.startsWith(`${scopeKey}:`)) {
          this.failures.delete(key);
          cleared = true;
        }
      }
      if (cleared) this.scanOffsets.delete(scopeKey);
    } else {
      const taskKey = `${scopeKey}:${localId}`;
      if (this.failures.delete(taskKey)) cleared = true;
      for (const key of [...this.failures.keys()]) {
        if (key.startsWith(`${taskKey}:`)) {
          this.failures.delete(key);
          cleared = true;
        }
      }
    }
    if (cleared) this.wake();
    return cleared;
  }
  private deferHistory(key: string, until: number): void {
    for (const [entry, expiry] of this.historyRetry) if (expiry <= Date.now()) this.historyRetry.delete(entry);
    if (this.historyRetry.size >= 1024 && !this.historyRetry.has(key)) this.historyRetry.delete(this.historyRetry.keys().next().value!);
    this.historyRetry.set(key, until);
  }
  start(): void { this.stopped = false; this.wake(); }
  stop(): void { this.stopped = true; this.invalidateContext(); }
  invalidateContext(): void {
    this.idle.reset();
    this.priority.reset();
    this.timerEpoch++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null; this.encoder.cancel();
    this.controlWork = null; this.liveWork = null; this.historyWork = null;
    this.browsing = null; this.coverageQueue.clear();
    this.checkpointDeadline = 0; this.checkpointRevision = null; this.controlDeadlines.clear();
    this.contentRepresentations.clear(); this.historyRetry.clear(); this.historyRateLimitCounts.clear(); this.pendingCursors.clear(); this.taskCreditsCursors.clear(); this.liveScan.clear();
    this.scanOffsets.clear(); this.liveRecovery.reset(); this.failures.clear(); this.deferredLookups.clear();
    this.wake();
  }
  dispose(): Promise<void> { this.stop(); this.ledger.dispose(); return this.encoder.dispose(); }
  ownsHistory(localId: string): boolean {
    const context = this.deps.context();
    return !!context && this.ledger.hasSession(context.scope, localId);
  }
  isMessageContextSynced(localId: string, messageId: string): boolean {
    const context = this.deps.context();
    if (!context || !this.current(context)) return false;
    try {
      const state = this.ledger.session(context.scope, localId);
      if (!state || state.phase !== 'active') return false;
      const acknowledged = this.ledger.object(context.scope, localId, `message:${messageId}`);
      if (!acknowledged) return false;
      return acknowledged.result.state === 'accepted'
        || acknowledged.result.state === 'superseded' && acknowledged.result.reason === 'ALREADY_REPRESENTED';
    } catch {
      return false;
    }
  }
  private historyOwnershipWithContext(context: AvailabilityContext | null, localId: string): HistoryOwnershipResult {
    if (!context) return { state: HistoryOwnership.Unavailable, dependency: 'context', error: new Error('REMOTE_AVAILABILITY_CONTEXT_CHANGED') };
    try {
      if (this.ledger.hasSession(context.scope, localId)) return { state: HistoryOwnership.Owned };
      const row = this.deps.store.controlBinding(localId);
      if (row && hasRemoteDeletionAdoption(this.deps.store, localId, this.deletionContext(context, row, null)))
        return { state: HistoryOwnership.Unavailable, dependency: 'control_ledger', error: new Error('REMOTE_CONTROL_ADOPTION_EVIDENCE_MISSING') };
      return { state: HistoryOwnership.Unowned };
    }
    catch (error) { return { state: HistoryOwnership.Unavailable, dependency: 'control_ledger', error }; }
  }
  historyOwnership(localId: string): HistoryOwnershipResult {
    return this.historyOwnershipWithContext(this.deps.context(), localId);
  }
  /** Capture availability context once for a synchronous scan pass so per-row checks avoid repeated context/settings reads. */
  createHistoryOwnershipChecker(): (localId: string) => HistoryOwnershipResult {
    const context = this.deps.context();
    return (localId: string): HistoryOwnershipResult => this.historyOwnershipWithContext(context, localId);
  }
  private legacyHistoryAllowedWithContext(context: AvailabilityContext | null, localId: string): boolean {
    if (!context || this.historyOwnershipWithContext(context, localId).state !== HistoryOwnership.Unowned) return false;
    if (!this.deps.store.get(`${AvailabilityDeletion.Prefix}${localId}`)) return true;
    const row = this.deps.store.controlBinding(localId);
    return !!row && readRemoteDeletionSync(this.deps.store, localId, this.deletionContext(context, row, null)).kind === RemoteDeletionSyncKind.LegacyDelete;
  }
  legacyHistoryAllowed(localId: string): boolean {
    return this.legacyHistoryAllowedWithContext(this.deps.context(), localId);
  }
  /** Capture availability context once for a synchronous candidate scan so per-row filtering avoids repeated context/settings reads. */
  createLegacyHistoryFilter(): (localId: string) => boolean {
    const context = this.deps.context();
    if (!context) return () => false;
    return (localId: string): boolean => this.legacyHistoryAllowedWithContext(context, localId);
  }
  /** Recovery may inspect a frozen legacy import, but may not create or replace its independent writer. */
  legacyImportTakeover(localId: string): { scope: string; sessionId: string; writerGeneration: string; controlEpoch: string } | null {
    const context = this.deps.context();
    if (!context || !context.generation || !this.current(context)) return null;
    const row = this.deps.store.controlBinding(localId), state = this.ledger.session(context.scope, localId);
    if (!row || !state || state.localId !== localId || state.sessionId !== row.session_id || state.scope !== context.scope
      || row.device_id !== context.deviceId || row.sync_environment !== context.targetId || !this.deps.admitted(localId)
      || !sameOwner(this.deps.store.owner(localId), context.owner) || this.deps.store.isSyncClosed(localId)
      || this.deps.store.get(`${AvailabilityDeletion.Prefix}${localId}`) || this.deps.store.get(`${RemoteDeletion.Fence}${localId}`)
      || !matchesRemoteDeletionAdoption(this.deps.store, localId, this.deletionContext(context, row, state),
        { scope: state.scope, sessionId: state.sessionId, deviceId: context.deviceId, writerGeneration: state.writerGeneration, controlEpoch: state.controlEpoch })) return null;
    return { scope: context.scope, sessionId: state.sessionId, writerGeneration: state.writerGeneration, controlEpoch: state.controlEpoch };
  }
  controlReady(localId: string): boolean {
    const context = this.deps.context();
    try { return !!context && !this.deps.store.get(`${AvailabilityDeletion.Prefix}${localId}`) && this.ledger.session(context.scope, localId)?.phase === 'active'; }
    catch { return false; /* Unknown control evidence never permits execution or a legacy writer. */ }
  }
  /** In-flight and retry state is already bounded in memory; never consult the context/store from display reads. */
  displayTransientHealth(scope: string | null): { pending: boolean; degraded: boolean; controlInFlight: boolean; controlBackoff: boolean; liveBackoff: boolean } {
    let controlBackoff = false, liveBackoff = false, controlInFlight = false;
    if (scope) {
      for (const [key, entry] of this.failures.entries()) {
        if (entry.silent) continue;
        if (key === `${scope}:control` || key.startsWith(`${scope}:control:`)) controlBackoff = true;
        if (key === `${scope}:live` || key.startsWith(`${scope}:live:`)) liveBackoff = true;
        if (controlBackoff && liveBackoff) break;
      }
      for (const key of this.controlDeadlines.keys()) if (key.startsWith(`${scope}:control:`)) { controlInFlight = true; break; }
    }
    const degraded = controlBackoff || liveBackoff;
    return { pending: degraded || controlInFlight, degraded, controlInFlight, controlBackoff, liveBackoff };
  }
  health(): { sessions: number; pendingSessions: number; degraded: boolean; oldest: number | null; lastSuccess: number | null; lanes: RemoteSyncLanes; countsTruncated: boolean } | null {
    const context = this.deps.context();
    if (!context) return null;
    const totals = this.ledger.health(context.scope), rows = this.ledger.db.prepare('SELECT local_id FROM availability_sessions WHERE scope=? ORDER BY local_id LIMIT 129')
      .all(context.scope) as Array<{ local_id: string }>;
    let pendingSessions = 0, degraded = totals.degraded, oldest: number | null = null;
    const lanes: RemoteSyncLanes = {};
    const rank = [RemoteSyncLaneStatus.Idle, RemoteSyncLaneStatus.Pending, RemoteSyncLaneStatus.InFlight, RemoteSyncLaneStatus.Backoff, RemoteSyncLaneStatus.Degraded, RemoteSyncLaneStatus.Unknown];
    for (const row of rows.slice(0, 128)) {
      const task = this.sessionHealth(row.local_id);
      if (!task) continue;
      if (task.pending) pendingSessions++;
      degraded ||= task.degraded;
      if (task.oldest !== null) oldest = oldest === null ? task.oldest : Math.min(oldest, task.oldest);
      for (const [lane, status] of Object.entries(task.lanes)) {
        const key = lane as keyof RemoteSyncLanes;
        if (!lanes[key] || rank.indexOf(status!) > rank.indexOf(lanes[key]!)) lanes[key] = status;
      }
    }
    const countsTruncated = rows.length > 128;
    const progress = this.ledger.db.prepare('SELECT MAX(ack_at) AS at FROM availability_progress WHERE scope=?').get(context.scope) as { at: number | null };
    return { sessions: totals.sessions, pendingSessions: Math.max(pendingSessions, totals.pendingSessions), degraded,
      oldest, lastSuccess: progress.at, lanes, countsTruncated };
  }
  sessionHealth(localId: string): { ready: boolean; pending: boolean; degraded: boolean; desktopOnly?: boolean; oldest: number | null; lanes: RemoteSyncLanes } | null {
    const context = this.deps.context();
    if (!context) return null;
    try {
      if (!this.ledger.hasSession(context.scope, localId)) return null;
      const state = this.ledger.session(context.scope, localId)!;
      const revision = this.deps.store.db.prepare('SELECT revision FROM remote_control_revisions WHERE session_id=?').get(localId) as { revision: number } | undefined;
      const requests = this.ledger.db.prepare(`SELECT lane,MIN(CASE WHEN json_valid(body) THEN json_extract(body,'$.createdAt') END) AS oldest FROM availability_requests WHERE scope=? AND local_id=? AND resolution_receipt IS NULL GROUP BY lane`)
        .all(context.scope, localId) as Array<{ lane: string; oldest: number | null }>;
      const deletion = this.deps.store.get<{ ackAt: number | null; deletedAt: number }>(`${AvailabilityDeletion.Prefix}${localId}`);
      const source = deletion ? { pending: 0, oldest: null, unavailable: false, desktopOnly: false } : availabilitySourceHealth(this.deps.store, context.scope, localId);
      const taskKeys = [`${context.scope}:control:${localId}`, `${context.scope}:live:${localId}`];
      const backoff = [...this.failures.entries()].some(([key, entry]) => !entry.silent && taskKeys.some(taskKey => key === taskKey || key.startsWith(`${taskKey}:`)));
      const faults = !!this.ledger.db.prepare('SELECT 1 FROM availability_faults WHERE scope=? AND local_id=? LIMIT 1').get(context.scope, localId);
      const controlPending = !deletion && (state.phase !== 'active' || state.controlRevision !== String(revision?.revision || 1)) || requests.some(row => row.lane === 'control');
      const lanes: RemoteSyncLanes = {
        control: this.controlDeadlines.has(`${context.scope}:control:${localId}`) ? RemoteSyncLaneStatus.InFlight : controlPending ? RemoteSyncLaneStatus.Pending : RemoteSyncLaneStatus.Idle,
        live: source.unavailable || faults ? RemoteSyncLaneStatus.Degraded : source.pending || requests.some(row => row.lane === 'live') ? RemoteSyncLaneStatus.Pending : RemoteSyncLaneStatus.Idle,
        deletion: deletion && !deletion.ackAt ? RemoteSyncLaneStatus.Pending : RemoteSyncLaneStatus.Idle,
        recovery: backoff ? RemoteSyncLaneStatus.Backoff : RemoteSyncLaneStatus.Idle,
      };
      if (context.historySupported && !deletion && state.phase === 'active') {
        try {
          const history = this.deps.store.history.status();
          if (!history.available || history.reason) lanes.history = RemoteSyncLaneStatus.Unknown;
          else {
            const identity = { scope: context.scope, localId, sessionId: state.sessionId, writerGeneration: state.writerGeneration, owner: context.owner, deviceId: context.deviceId };
            const historySession = this.deps.store.history.session(identity), metadata = this.deps.store.history.legacyMetadata(identity);
            lanes.history = !historySession ? RemoteSyncLaneStatus.Unknown : this.deps.store.history.pending(identity).length
              || BigInt(historySession.resolvedSourceSeq) < BigInt(metadata.sourceSeq) ? RemoteSyncLaneStatus.Pending : RemoteSyncLaneStatus.Idle;
          }
        } catch { lanes.history = RemoteSyncLaneStatus.Unknown; }
      }
      const inventory = supportsHistory(context) && !deletion && state.phase === 'active'
        ? inventoryHealth(this.ledger.db, context.scope, localId, state.sessionId, state.writerGeneration, state.controlEpoch, state.factSeq) : null;
      if (inventory?.gap) lanes.history = RemoteSyncLaneStatus.Degraded;
      else if (inventory?.pending && (!lanes.history || lanes.history === RemoteSyncLaneStatus.Idle)) lanes.history = RemoteSyncLaneStatus.Pending;
      const times = [source.oldest, ...requests.map(row => row.oldest), deletion && !deletion.ackAt ? deletion.deletedAt : null].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      return { ready: state.phase === 'active' && !deletion, pending: Object.values(lanes).some(status => status !== RemoteSyncLaneStatus.Idle),
        degraded: backoff || faults || !!inventory?.gap || source.unavailable || Object.values(lanes).includes(RemoteSyncLaneStatus.Unknown),
        desktopOnly: source.desktopOnly || !!inventory?.desktopOnly, oldest: times.length ? Math.min(...times) : null, lanes };
    } catch { return { ready: false, pending: true, degraded: true, oldest: null, lanes: { recovery: RemoteSyncLaneStatus.Unknown } }; }
  }
  wake(localId?: string): void {
    if (localId && !this.stopped) {
      this.priority.remember(localId);
      this.rescheduleSoon(LIVE_BACKLOG_RESCHEDULE_MS);
      return;
    }
    if (this.idle.wake()) this.rescheduleSoon(200);
    else this.schedule(200);
  }
  deletionCancelled(localId: string, sessionId: string): void {
    try {
      const context = this.deps.context();
      const state = context && this.ledger.session(context.scope, localId);
      if (state?.sessionId === sessionId && this.liveWait.cancelled(state)) this.rescheduleSoon(0);
    } catch { /* A committed cancellation remains valid. The bounded wait will expire. */ }
  }
  prioritizeHistory(sessionId: unknown): void {
    if (this.stopped || typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(sessionId)) return;
    try {
      const context = this.deps.context();
      if (!context || !supportsHistory(context)) return;
      const localId = this.deps.store.localSessionId(sessionId);
      const state = localId && this.ledger.session(context.scope, localId);
      if (!state || state.phase !== 'active' || state.sessionId !== sessionId || !this.recoveryCurrent(context, state.localId, state)) return;
      if (this.browsing?.localId === state.localId && this.browsing.until > Date.now()) return;
      this.browsing = { localId: state.localId, until: Date.now() + 15_000 };
      this.coverage.refreshVerified(state);
      this.rescheduleSoon(LIVE_BACKLOG_RESCHEDULE_MS);
    } catch { /* A scheduling hint is never permission to publish. */ }
  }
  private rescheduleSoon(delay: number): void {
    if (this.stopped) return;
    this.idle.wake();
    // A continuous stream must not keep postponing the first deadline.
    const remaining = this.timerDue - Date.now();
    if (this.timer && remaining >= 0 && remaining <= delay) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.schedule(delay);
  }
  private schedule(delay: number): void {
    if (this.stopped || this.timer) return;
    const epoch = this.timerEpoch;
    this.timerDue = Date.now() + delay;
    const timer = setTimeout(() => {
      if (this.stopped || this.timer !== timer || this.timerEpoch !== epoch) return;
      this.timer = null;
      this.tick();
    }, delay);
    this.timer = timer; timer.unref?.();
  }
  private current(context: AvailabilityContext): boolean {
    if (this.stopped || ((context as CapturedContext)[publisherEpoch] ?? this.timerEpoch) !== this.timerEpoch) return false;
    let next: AvailabilityContext | null;
    try { next = this.deps.context(); } catch { return false; }
    return next?.routeEpoch === context.routeEpoch && next?.scope === context.scope && next.deviceId === context.deviceId
      && next.environment === context.environment && next.targetId === context.targetId && sameOwner(next.owner, context.owner) && next.generation === context.generation
      && next.turnDetailsSupported === context.turnDetailsSupported && next.taskCreditsSupported === context.taskCreditsSupported && next.replyModelLabelSupported === context.replyModelLabelSupported
      && supportsHistory(next) === supportsHistory(context) && historyRepairPaused(next) === historyRepairPaused(context);
  }
  private capture(context: AvailabilityContext): CapturedContext {
    return (context as CapturedContext)[publisherEpoch] === undefined ? { ...context, owner: { ...context.owner }, [publisherEpoch]: this.timerEpoch } : context;
  }
  private assertCurrent(context: AvailabilityContext): void {
    if (!this.current(context)) throw new Error(CONTEXT_CHANGED);
  }
  private tick(): void {
    return remotePerformance.sync(RemotePerformanceStage.Availability, () => {
      let context: AvailabilityContext | null;
      try { context = this.deps.context(); } catch (error) { this.fail('context', error); this.wake(); return; }
      if (this.stopped || !context || !context.generation) { this.idle.reset(); this.priority.reset(); return; }
      context = this.capture(context);
      const turn = this.priority.next(!this.liveSlot && !this.controlSlot);
      // Reserve the next turn before any lane can synchronously wake the publisher.
      // Local scheduling only. Idle sessions generate no periodic HTTP traffic.
      this.schedule(this.priority.waiting ? LIVE_BACKLOG_RESCHEDULE_MS : 1000);
      if (!turn.priority && historyDiscoveryPaused(context) && !startupHistoryDeferred() && !this.failures.size
        && !this.controlSlot && !this.liveSlot && !this.historySlot) {
        if (this.idle.skip(context, this.deps.store, this.ledger, turn)) return;
      } else this.idle.wake();
      if (!this.controlWork && !this.controlSlot && this.eligible(`${context.scope}:control`)) {
        const work = remotePerformance.async(RemotePerformanceStage.AvailabilityControl, () => this.controls(context, turn)).then(() => { if (this.current(context)) this.failures.delete(`${context.scope}:control`); }).catch(error => { if (this.current(context)) this.fail(`${context.scope}:control`, error, context); }).finally(() => {
          if (this.controlWork === work) this.controlWork = null;
          if (this.controlSlot === work) this.controlSlot = null;
        });
        this.controlWork = work; this.controlSlot = work;
      }
      if (!this.liveWork && !this.liveSlot && this.eligible(`${context.scope}:live`)) {
        const work = remotePerformance.async(RemotePerformanceStage.AvailabilityLive, () => this.live(context, turn)).then(() => { if (this.current(context)) this.failures.delete(`${context.scope}:live`); }).catch(error => { if (this.current(context)) this.fail(`${context.scope}:live`, error, context); }).finally(() => {
          if (this.liveWork === work) this.liveWork = null;
          if (this.liveSlot === work) this.liveSlot = null;
        });
        this.liveWork = work; this.liveSlot = work;
      }
      if (!turn.priorityOnly && !this.historyWork && !this.historySlot && !startupHistoryDeferred()) {
        const work = remotePerformance.async(RemotePerformanceStage.AvailabilityHistory, () => this.history(context, turn)).catch(error => { if (this.current(context)) this.fail(`${context.scope}:history`, error, context); }).finally(() => {
          if (this.historyWork === work) this.historyWork = null;
          if (this.historySlot === work) this.historySlot = null;
        }); this.historyWork = work; this.historySlot = work;
      }
    });
  }
  private eligible(key: string): boolean { return (this.failures.get(key)?.retryAt || 0) <= Date.now(); }
  private fail(key: string, error: unknown, context?: AvailabilityContext, localSessionId?: string, operationLane?: 'control' | 'live' | 'history', stage?: 'local_classification'): void {
    if (context && !this.current(context)) return;
    const previous = this.failures.get(key), count = (previous?.count || 0) + 1;
    const retryAfter = retryAfterHint(error);
    const lane = operationLane || context && ['control', 'live', 'history'].find(value => key === `${context.scope}:${value}` || key.startsWith(`${context.scope}:${value}:`));
    const silent = Boolean(localSessionId) && isSilentDataError(lane, error);
    const baseDelay = silent && count >= 2 ? NON_ACTIONABLE_BACKOFF_MS : backoff[Math.min(count - 1, backoff.length - 1)];
    const delay = Math.max(baseDelay, retryAfter, (previous?.retryAt ?? 0) - Date.now());
    if (context && operationLane === 'history' && (error as { httpStatus?: number } | null)?.httpStatus === 429) {
      const until = Date.now() + Math.max(30_000, retryAfter) + Math.floor(Math.random() * 1000);
      const deferred = context.scope + ':coverage';
      this.deferHistory(deferred, Math.max(until, this.historyRetry.get(deferred) ?? 0));
    }
    if (this.failures.size >= 1024 && !this.failures.has(key)) this.failures.delete(this.failures.keys().next().value!);
    this.failures.set(key, { count, retryAt: Date.now() + delay, ...(silent ? { silent: true } : {}) });
    captureRemoteTelemetry().emit(SyncTelemetry.Event.Deferred, { stage: SyncTelemetry.Stage.Reconcile,
      outcome: SyncTelemetry.Outcome.Deferred, retryAfterMs: delay, failureCount: count,
      reason: error instanceof Error && /RECEIPT_INVALID$/u.test(error.message) ? SyncTelemetry.Reason.InvalidReceipt
        : error instanceof Error && /BUDGET$/u.test(error.message) ? SyncTelemetry.Reason.Budget : SyncTelemetry.Reason.RequestFailed });
    if (!previous || count === 3) remoteDiagnosticLog('remote.sync.task_deferred', { operationId: /^[A-Za-z0-9_-]{1,64}$/u.test(key) ? key : undefined,
      ...(context ? { routeEpoch: context.routeEpoch, targetId: context.targetId || payloadHash(context.scope), lane: lane || undefined, localSessionId } : {}),
      stage, error, retryAfterMs: delay, reason: 'REQUEST_FAILED' }, 'warn');
  }
  private body(context: AvailabilityContext, state: AvailabilitySession): Record<string, any> {
    return { owner: context.owner, deviceId: context.deviceId, sessionId: state.sessionId, localSessionId: state.localId,
      mode: 'online', writerGeneration: state.writerGeneration };
  }
  private controlWireBytes(context: AvailabilityContext, state: AvailabilitySession, payload: Record<string, unknown>): number {
    const generation = context.generation.length >= 32 ? context.generation : '9'.repeat(32);
    return Buffer.byteLength(stableJson({ ...this.body(context, state), ...payload, connectionGeneration: generation }));
  }
  private save(context: AvailabilityContext, state: AvailabilitySession, key: string, lane: 'control' | 'live', path: string,
    body: Record<string, any>, version: number, lookup: string | null, lookupVersion = version, method = 'POST', liveEncoderVersion?: number, annotationDisplayVersion?: number): AvailabilityRequest {
    this.assertCurrent(context);
    return this.ledger.saveRequest({ key, lane, scope: context.scope, localId: state.localId, method, pathname: path, version,
      body: { ...this.body(context, state), ...body }, lookup, lookupVersion, attempted: false, createdAt: Date.now(),
      ...(liveEncoderVersion === undefined ? {} : { liveEncoderVersion }),
      ...(annotationDisplayVersion === undefined ? {} : { annotationDisplayVersion }) });
  }
  private recoveryIdentity(context: AvailabilityContext, localId: string, lane: AvailabilityRecoveryLane, objectKey: string,
    operationKey: string, state: AvailabilitySession): AvailabilityRecoveryIdentity {
    return { scope: context.scope, localId, lane, objectKey, operationKey,
      contextKey: payloadHash([context.owner, context.targetId || context.environment || context.scope, context.deviceId,
        state.sessionId, state.writerGeneration, state.controlEpoch]) };
  }
  private recoveryCurrent(context: AvailabilityContext, localId: string, state: AvailabilitySession): boolean {
    if (!this.current(context)) return false;
    const row = this.deps.store.controlBinding(localId), current = this.ledger.session(context.scope, localId);
    return !!row && !!current && !row.migration_frozen && (!row.device_id || row.device_id === context.deviceId)
      && row.session_id === state.sessionId && (!context.targetId || row.sync_environment === context.targetId)
      && sameOwner(this.deps.store.owner(localId), context.owner) && this.deps.admitted(localId)
      && !this.deps.store.isSyncClosed(localId) && !this.deps.store.get(`${AvailabilityDeletion.Prefix}${localId}`)
      && !this.deps.store.get(`${RemoteDeletion.Fence}${localId}`)
      && current.sessionId === state.sessionId && current.writerGeneration === state.writerGeneration && current.controlEpoch === state.controlEpoch;
  }
  private recoveryDependencyEpoch(context: AvailabilityContext): number | null {
    if (!this.current(context)) return null;
    const current = this.deps.context();
    return current && current.recoveryDependencyEpoch !== undefined ? current.recoveryDependencyEpoch : current ? 0 : null;
  }
  private recoveryEvidence(context: AvailabilityContext, lane: AvailabilityRecoveryLane): unknown {
    const relevant = lane === AvailabilityRecoveryLane.History ? ['sync_recovery_v3']
      : lane === AvailabilityRecoveryLane.Control ? ['control_facts_v1', 'control_checkpoint_pages_v1']
        : ['live_projections_v3', 'reply_content_v1', 'input_schema_v2', 'input_attachments_v1'];
    return { capabilities: relevant.map(value => [value, context.recoveryCapabilities?.includes(value) === true]),
      supported: context.supported, ...(lane === AvailabilityRecoveryLane.History ? { history: context.historySupported === true } : {}) };
  }
  private async send(context: AvailabilityContext, request: AvailabilityRequest): Promise<any> {
    context = this.capture(context); this.assertCurrent(context);
    const state = this.ledger.session(context.scope, request.localId);
    if (!state) throw new Error('REMOTE_AVAILABILITY_STATE_MISSING');
    const operationKey = payloadHash([request.pathname, request.method, request.body]);
    const identity = this.recoveryIdentity(context, request.localId, request.lane, request.key, operationKey, state);
    if (this.autoRecovery.has(identity)) {
      const current = (): boolean => this.recoveryCurrent(context, request.localId, state)
        && payloadHash([request.pathname, request.method, this.ledger.request(request.key)?.body]) === operationKey;
      const durable = this.ledger.request(request.key)!;
      const parentMatch = /^\/control\/bootstrap\/([A-Za-z0-9_-]+)\/(parts\/\d+|commit|abort)$/u.exec(request.pathname);
      const parentBegin = parentMatch ? this.ledger.request(`${parentMatch[1]}:begin`) : null;
      const lookup = request.lookup || durable.lookup || (parentBegin ? `/control/operations/${parentMatch![1]}` : null);
      const query = new URLSearchParams({ deviceId: context.deviceId, sessionId: state.sessionId, localSessionId: state.localId,
        writerGeneration: state.writerGeneration, mode: 'online', connectionGeneration: context.generation });
      const recovered = await this.autoRecovery.probe(identity, this.recoveryEvidence(context, request.lane), this.deps.recoveryLimiter, current,
        () => this.deps.request(lookup || `/sync/state?${query}`, 'GET', undefined, lookup ? durable.lookupVersion : 3), result => {
          if (!lookup) throw new Error('REMOTE_AUTO_RECOVERY_EVIDENCE_INVALID');
          if (request.lane === AvailabilityRecoveryLane.Live) { assertLiveReceipt(request.body, result, true); return; }
          if (request.pathname === '/sync/mode-activations') {
            if (result?.operationId !== request.body.operationId || result.sessionId !== state.sessionId
              || result.writerGeneration !== state.writerGeneration || !['fenced', 'active'].includes(result.state))
              throw new Error('REMOTE_ACTIVATION_RECEIPT_INVALID');
          } else if (request.pathname === '/control/facts/batches') {
            const { coreRevision: _core, ackCoreRevision: _ack, knownCheckpointId: _checkpoint, controlReconciliation: _reconcile,
              mode: _mode, connectionGeneration: _generation, ...business } = request.body;
            if (result?.batchId !== request.body.batchId || result.sessionId !== state.sessionId || result.writerGeneration !== state.writerGeneration
              || result.controlEpoch !== state.controlEpoch || result.requestHash !== payloadHash(business)
              || !['committed', 'covered_by_checkpoint'].includes(result.state) || !/^(0|[1-9][0-9]*)$/u.test(String(result.lastFactSeq))
              || BigInt(result.lastFactSeq) < BigInt(request.body.lastFactSeq)) throw new Error('REMOTE_CONTROL_FACT_RECEIPT_INVALID');
          } else {
            const operationId = request.body.operationId || request.key.split(':')[0];
            const begin = this.ledger.request(`${operationId}:begin`);
            if (!begin) throw new Error('REMOTE_AUTO_RECOVERY_EVIDENCE_INVALID');
            this.validateBootstrapReceipt(result, begin);
            if (parentBegin && ['uploading', 'receiving'].includes(result.state)) {
              // The original accepted begin binds its immutable manifest. A state GET alone cannot grant a new part.
              const acceptedBegin = this.ledger.stepReceipt(parentBegin);
              const checkpoint = this.ledger.request(`${parentMatch![1]}:checkpoint`);
              if (!acceptedBegin || !checkpoint || checkpoint.body.manifestHash !== parentBegin.body.manifestHash
                || request.body.controlEpoch !== parentBegin.body.controlEpoch) throw new Error('REMOTE_AUTO_RECOVERY_EVIDENCE_INVALID');
              this.validateBootstrapReceipt(acceptedBegin, parentBegin);
              if (parentMatch![2].startsWith('parts/')) {
                const index = Number(parentMatch![2].slice(6));
                const original = checkpoint.body.parts?.[index], descriptor = checkpoint.body.pagedManifest?.pageManifest?.[index];
                if (!Array.isArray(request.body.records) || payloadHash(request.body.records) !== request.body.payloadHash)
                  throw new Error('REMOTE_AUTO_RECOVERY_EVIDENCE_INVALID');
                if (descriptor) {
                  const kinds = Object.fromEntries([...new Set(request.body.records.map((record: any) => record.eventType))]
                    .map(kind => [kind, request.body.records.filter((record: any) => record.eventType === kind).length]));
                  if (descriptor.partNo !== index || descriptor.payloadHash !== request.body.payloadHash
                    || descriptor.recordCount !== request.body.records.length || descriptor.bytes !== Buffer.byteLength(stableJson(request.body.records))
                    || payloadHash(descriptor.kindCounts) !== payloadHash(kinds)
                    || payloadHash(checkpoint.body.pagedManifest) !== parentBegin.body.manifestHash
                    || payloadHash(checkpoint.body.pagedManifest.pageManifest) !== payloadHash(parentBegin.body.pageManifest))
                    throw new Error('REMOTE_AUTO_RECOVERY_EVIDENCE_INVALID');
                } else if (!original || original.payloadHash !== request.body.payloadHash
                  || payloadHash(original.records) !== payloadHash(request.body.records)) throw new Error('REMOTE_AUTO_RECOVERY_EVIDENCE_INVALID');
              }
            }
          }
        }, () => this.recoveryDependencyEpoch(context));
      if (!current()) throw new Error(CONTEXT_CHANGED);
      if (parentMatch) {
        if (parentMatch[2].startsWith('parts/') && ['committed', 'aborted', 'expired', 'superseded'].includes(recovered.state))
          return { [recoveredBootstrapReceipt]: recovered };
        if (['uploading', 'receiving'].includes(recovered.state)) {
          // Continue the exact original step, never return a parent state as a part/commit ACK.
          try { return await this.sendImmutable(context, { ...request, lookup: null }); }
          catch (error) { if (this.current(context)) this.autoRecovery.record(identity, error); throw error; }
        }
      }
      return recovered;
    }
    try { return await this.sendImmutable(context, request); }
    catch (error) {
      if (this.current(context)) this.autoRecovery.record(identity, error);
      throw error;
    }
  }
  private async sendImmutable(context: AvailabilityContext, request: AvailabilityRequest): Promise<any> {
    context = this.capture(context);
    const epoch = this.timerEpoch;
    const assertCurrent = (): void => {
      if (epoch !== this.timerEpoch || !this.current(context)) throw new Error(CONTEXT_CHANGED);
    };
    const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
      deviceId: context.deviceId, localSessionId: request.localId, sessionId: request.body.sessionId, lane: request.lane,
      operationId: request.body.publicationId || request.body.batchId || request.body.operationId || request.key.split(':')[0],
      operationKind: request.lane === 'live' ? SyncTelemetry.Kind.Live : request.pathname === '/sync/mode-activations'
        ? SyncTelemetry.Kind.Activation : request.pathname === '/control/facts/batches' ? SyncTelemetry.Kind.Facts : SyncTelemetry.Kind.Bootstrap });
    assertCurrent();
    const turn = this.controlDeadlines.get(`${context.scope}:control:${request.localId}`);
    if (request.lane === 'control' && turn && Date.now() >= turn.until) throw new Error(CONTROL_TURN_YIELDED);
    const guard = (): void => { assertCurrent(); if (request.lane === 'control' && !turn) this.checkpointGuard(); };
    const timeout = request.lane === 'control' && !turn ? this.checkpointTimeout() : undefined;
    guard();
    if (request.attempted && request.lookup) {
      try {
        const result = await this.deps.request(request.lookup, 'GET', undefined, request.lookupVersion, timeout);
        guard();
        if (result) {
          telemetry.emit(SyncTelemetry.Event.Reconciled, { stage: SyncTelemetry.Stage.Reconcile, outcome: SyncTelemetry.Outcome.Pending,
            reconcileTrigger: 'receipt_missing', receiptState: result.state, persistOutcome: 'pending' });
          return result;
        }
      } catch (error) {
        guard();
        // Not found is not proof of failure: replay the same immutable operation, never allocate another ID.
        const failure = error as { httpStatus?: number; code?: number };
        if (failure.httpStatus !== 404 && failure.code !== 404) {
          telemetry.emit(SyncTelemetry.Event.Unknown, { stage: SyncTelemetry.Stage.Reconcile, phase: SyncTelemetry.Stage.Reconcile,
            publicationKind: request.lane === 'live' ? SyncTelemetry.Kind.Live : request.pathname === '/control/facts/batches'
              ? SyncTelemetry.Kind.Facts : SyncTelemetry.Kind.Bootstrap, businessStatus: 'unknown',
            outcome: SyncTelemetry.Outcome.Unknown, reason: SyncTelemetry.Reason.RequestFailed });
          throw error;
        }
        telemetry.emit(SyncTelemetry.Event.Reconciled, { stage: SyncTelemetry.Stage.Replay, outcome: SyncTelemetry.Outcome.Pending,
          reconcileTrigger: 'receipt_missing', reason: SyncTelemetry.Reason.Pending });
      }
    }
    guard();
    if (request.lane === 'live' && this.backgroundBusy()) return backgroundDeferred;
    if (request.lane === 'live' && (request.historyRepair || request.body.historyRepair) && historyRepairPaused(context))
      throw new Error(LiveConflict.Paused);
    if (request.lane === 'live' && request.body.expectedProjectionRevision !== undefined) {
      // A 404 lookup is not permission to replay content after an edit, revocation or deletion.
      const state = this.ledger.session(context.scope, request.localId);
      if (!state || !this.activeWriter(context, state) || state.writerGeneration !== request.body.writerGeneration
        || state.sessionId !== request.body.sessionId || !this.sourceMatches(request)) throw new Error(CONTEXT_CHANGED);
    }
    if (unsafePublication(request)) throw new Error('REMOTE_PUBLICATION_PRIVACY_REBUILD');
    this.ledger.attempted(request);
    const { coreRevision: _coreRevision, ackCoreRevision: _ackCoreRevision, knownCheckpointId: _knownCheckpointId, controlReconciliation: _reconciliation, ...body } = request.body;
    if (request.pathname.startsWith('/control/') && Buffer.byteLength(stableJson({ ...body, connectionGeneration: context.generation })) > CONTROL_WIRE_BUDGET_BYTES)
      throw new Error('REMOTE_CONTROL_REQUEST_BUDGET');
    guard();
    let result: any;
    try {
      result = await this.deps.request(request.pathname, request.method,
        { ...body, connectionGeneration: context.generation }, request.version, timeout);
    } catch (error) { guard(); throw error; }
    guard();
    return result;
  }
  private deletionContext(context: AvailabilityContext, row: CoreRemoteBinding, state: AvailabilitySession | null): RemoteDeletionSyncContext {
    const suffix = `:${context.owner.userId}:${context.owner.scopeKey}:${context.deviceId}`;
    return { owner: context.owner, deviceId: context.deviceId,
      targetId: context.targetId || row.sync_environment || (context.scope.endsWith(suffix) ? context.scope.slice(0, -suffix.length) : context.scope),
      scope: context.scope, adopted: !!state,
      ...(state ? { controlBinding: { scope: context.scope, sessionId: state.sessionId, deviceId: context.deviceId,
        writerGeneration: state.writerGeneration, controlEpoch: state.controlEpoch } } : {}) };
  }
  private deletionCandidate(context: AvailabilityContext, row: CoreRemoteBinding, lane: string): boolean {
    if (!this.deps.store.get(`${AvailabilityDeletion.Prefix}${row.local_id}`)) return !this.deps.store.isSyncClosed(row.local_id);
    if (lane !== 'control') return false;
    const state = this.ledger.session(context.scope, row.local_id);
    const classification = reconcileRemoteDeletionSync(this.deps.store, row.local_id, this.deletionContext(context, row, state));
    if (classification.kind === RemoteDeletionSyncKind.Blocked) throw new Error(classification.reason);
    if (classification.kind === RemoteDeletionSyncKind.ControlDelete) {
      if (this.deps.store.isExecutionDeletionClosed(row.local_id)) {
        // Remote execution deletion already closed this stream; await its completion receipt instead of sealing control_facts.
        this.failures.delete(`${context.scope}:control:${row.local_id}`);
        return false;
      }
      return true;
    }
    if (classification.kind === RemoteDeletionSyncKind.Settled || classification.kind === RemoteDeletionSyncKind.LegacyDelete) {
      if (classification.kind === RemoteDeletionSyncKind.Settled) {
        if (classification.protocol === RemoteDeletionProtocol.Execution) {
          if (state && state.sessionId === row.session_id) {
            this.ledger.retireDeletedSession(context.scope, row.local_id);
          }
          this.failures.delete(`${context.scope}:control:${row.local_id}`);
          return false;
        }
        if (classification.protocol === RemoteDeletionProtocol.Control && state) {
          // Core ACK can commit before sidecar cleanup. Finish that exact sealed operation after a restart.
          const pendingDelete = this.ledger.pending(context.scope, 'control', row.local_id)
            .find(request => request.pathname === '/control/facts/batches'
              && request.body.facts.some((fact: { eventType: string }) => fact.eventType === 'session.deleted'));
          if (pendingDelete) {
            if (this.ledger.stepReceipt(pendingDelete)) {
              this.failures.delete(`${context.scope}:control:${row.local_id}`);
            }
            return true;
          }
          if (state.sessionId === row.session_id) {
            this.ledger.retireDeletedSession(context.scope, row.local_id);
          }
        }
      }
      this.failures.delete(`${context.scope}:control:${row.local_id}`);
    }
    return false;
  }
  private candidates(context: AvailabilityContext, lane: AvailabilityRecoveryLane, budget = new AvailabilityTurn()): CoreRemoteBinding[] {
    this.assertCurrent(context);
    const hot = budget.priority && lane !== AvailabilityRecoveryLane.History
      ? this.deps.store.controlBinding(budget.priority) : null;
    if (budget.priorityOnly) {
      return hot && !hot.migration_frozen && (!hot.device_id || hot.device_id === context.deviceId) ? [hot] : [];
    }
    const key = `${context.scope}:${lane}`,offset = this.scanOffsets.get(key) || 0;
    const rows = budget.page(this.deps.store, context, offset);
    if (offset === 0) budget.first.add(lane);
    if (rows.length < 32) budget.finished.add(lane);
    this.scanOffsets.set(key,rows.length < 32 ? 0 : offset + rows.length);
    const turnKey = `${key}:turn`, turn = this.scanOffsets.get(turnKey) || 0; this.scanOffsets.set(turnKey,turn+1);
    // A page count divisible by the page size otherwise revisits the same first task forever.
    const pageTurnKey = `${key}:page:${offset}`, pageTurn = this.scanOffsets.get(pageTurnKey) || 0;
    this.scanOffsets.set(pageTurnKey, pageTurn + 1);
    const ordered = rows.length ? [...rows.slice(pageTurn % rows.length), ...rows.slice(0, pageTurn % rows.length)] : rows;
    const recent = lane === AvailabilityRecoveryLane.History ? []
      : budget.page(this.deps.store, context, 0).slice(0, 8);
    const priority = recent.length ? [recent[turn % recent.length], recent[0]] : [];
    const background: CoreRemoteBinding[] = [];
    if (lane === AvailabilityRecoveryLane.Control && ordered.length) background.push(ordered[0]);
    if (lane === AvailabilityRecoveryLane.Live && !this.backgroundBusy() && !historyDiscoveryPaused(context)) {
      const key = context.scope + ':discovery';
      if (this.eligible(key)) try {
        const reserved = this.backfill.nextSession(context.scope);
        const fair = reserved && this.deps.store.controlBinding(reserved);
        if (fair) background.push(fair);
        if (this.browsing && this.browsing.until > Date.now()) {
          const browsing = this.deps.store.controlBinding(this.browsing.localId);
          if (browsing) background.push(browsing);
        }
      } catch (error) { this.fail(key, error, context, undefined, 'history'); }
    }
    return [...new Map([...(hot ? [hot] : []), ...background, ...priority, ...ordered].map(row => [row.local_id, row])).values()]
      .filter(row => !row.migration_frozen && (!row.device_id || row.device_id === context.deviceId));
  }
  // A page can outlive a yield, an HTTP request or a change of session ownership.
  private bindingCurrent(context: AvailabilityContext, row: CoreRemoteBinding): boolean {
    const binding = this.deps.store.controlBinding(row.local_id);
    return !!binding && !binding.migration_frozen && binding.session_id === row.session_id
      && binding.device_id === row.device_id && binding.sync_environment === row.sync_environment
      && sameOwner(this.deps.store.owner(row.local_id), context.owner)
      && !shouldSuppressRemoteUpload(this.deps.store.db, row.local_id) && this.deps.admitted(row.local_id);
  }
  // Admission reads several SQLite tables. Charge even rejected rows to the lane's cooperative turn.
  private admitCandidate(context: AvailabilityContext, row: CoreRemoteBinding, lane: AvailabilityRecoveryLane): boolean {
    try {
      return this.bindingCurrent(context, row) && this.deletionCandidate(context, row, lane);
    } catch (error) {
      this.fail(`${context.scope}:${lane}:${row.local_id}`, error, context, row.local_id, undefined, 'local_classification');
      return false;
    }
  }
  private async controls(context: AvailabilityContext, budget = new AvailabilityTurn()): Promise<void> {
    context = this.capture(context);
    if (!this.current(context)) return;
    if (!this.eligible(`${context.scope}:control`)) return;
    const initialPause = budget.pause();
    if (initialPause) { await initialPause; if (!this.current(context)) return; }
    let cursor = 0;
    const roundDeadline = Date.now() + 2000, rows = this.candidates(context, AvailabilityRecoveryLane.Control, budget);
    // Two tasks may await I/O independently; reserve the third transport slot for commands.
    const worker = async (): Promise<void> => {
      while (cursor < rows.length && this.current(context) && Date.now() < roundDeadline) {
        const pause = budget.pause();
        if (pause) await pause;
        if (!this.current(context) || Date.now() >= roundDeadline || cursor >= rows.length) return;
        const row = rows[cursor++], key = `${context.scope}:control:${row.local_id}`;
        budget.charge();
        if (!this.admitCandidate(context, row, AvailabilityRecoveryLane.Control)) continue;
        const afterAdmission = budget.afterRead();
        if (afterAdmission) {
          await afterAdmission;
          if (!this.current(context) || Date.now() >= roundDeadline) return;
          if (!this.admitCandidate(context, row, AvailabilityRecoveryLane.Control)) continue;
        }
        if (!this.eligible(key) || this.controlDeadlines.has(key)) continue;
        const deadline = { until: Date.now() + 1000 };
        this.controlDeadlines.set(key, deadline);
        try { await this.controlSession(context, row); if (this.current(context)) this.failures.delete(key); }
        catch (error) {
          if (this.current(context)) {
            if (error instanceof Error && error.message === CONTROL_TURN_YIELDED) this.failures.delete(key);
            else this.fail(key, error, context, row.local_id);
          }
        } finally { if (this.controlDeadlines.get(key) === deadline) this.controlDeadlines.delete(key); }
      }
    };
    await Promise.all([worker(), worker()]);
    if (cursor < rows.length) budget.busy = true;
  }

  private async controlSession(context: AvailabilityContext, row: CoreRemoteBinding): Promise<void> {
    context = this.capture(context); this.assertCurrent(context);
    const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
      deviceId: context.deviceId, localSessionId: row.local_id, sessionId: row.session_id, lane: 'control' });
    let state = this.ledger.session(context.scope, row.local_id);
    const targetEnvironment = context.targetId || context.environment || null;
    const needsBinding = (!row.device_id || !row.sync_environment)
      && (!row.device_id || row.device_id === context.deviceId)
      && (!row.sync_environment || row.sync_environment === targetEnvironment);
    if (!state) {
      if (hasRemoteDeletionAdoption(this.deps.store, row.local_id, this.deletionContext(context, row, null)))
        throw new Error('REMOTE_CONTROL_ADOPTION_EVIDENCE_MISSING');
      if (this.deps.store.get(`${AvailabilityDeletion.Prefix}${row.local_id}`)) throw new Error('REMOTE_DELETION_BINDING_UNRESOLVED');
      if (!context.supported) return;
      if (needsBinding) {
        this.deps.store.bindRemote(row.local_id, row.session_id, context.deviceId, targetEnvironment);
      }
      // Fence locally BEFORE the uncertain activation request. Never resume a legacy writer after this point.
      state = { scope: context.scope, localId: row.local_id, sessionId: row.session_id, writerGeneration: randomUUID(),
        controlEpoch: randomUUID(), phase: 'activating', operationId: randomUUID(), pendingCommandIds: [], pendingRunIds: [],
        controlRevision: '0', factSeq: '0', records: {} };
      this.ledger.saveSession(state);
    } else if (state.phase === 'activating' && needsBinding && !this.deps.store.get(`${AvailabilityDeletion.Prefix}${row.local_id}`)) {
      this.deps.store.bindRemote(row.local_id, row.session_id, context.deviceId, targetEnvironment);
    }
    if (context.targetId || row.sync_environment) {
      const deletionContext = this.deletionContext(context, row, state);
      rememberRemoteDeletionAdoption(this.deps.store, row.local_id, deletionContext, deletionContext.controlBinding!);
    }
    if (state.phase === 'active' && context.taskCreditsSupported === false) {
      const pending = this.ledger.pending(context.scope, 'control', row.local_id)
        .find(request => request.pathname === '/control/facts/batches' && hasTaskCreditsSnapshot(request.body));
      if (pending && state.taskCreditsRecoveryBatchId !== pending.key) {
        // A new server may hide the feature while still accepting sealed requests.
        // Drain that receipt/replay path first. Only a definitive schema/capability
        // rejection starts checkpoint recovery; network uncertainty retains the request.
        try { await this.facts(context, state); return; }
        catch (error) {
          this.assertCurrent(context);
          if (![47019, 47017].includes((error as { code?: number }).code || 0)) throw error;
        }
        state.taskCreditsRecoveryBatchId = pending.key;
        state.phase = 'activating'; state.operationId = randomUUID();
        this.ledger.saveSession(state);
      }
    }
    if (state.phase === 'activating') {
      const delay = (state.bootstrapExpiry?.nextAt || 0) - Date.now();
      if (delay > 0 && delay <= NON_ACTIONABLE_BACKOFF_MS && !this.ledger.request(`${state.operationId}:activation`)
        && !this.deps.store.get(`${AvailabilityDeletion.Prefix}${row.local_id}`)) return;
      if (this.deps.store.get(`${AvailabilityDeletion.Prefix}${row.local_id}`) && !this.ledger.request(`${state.operationId}:activation`))
        throw new Error('REMOTE_DELETION_BINDING_UNRESOLVED');
      const request = this.save(context, state, `${state.operationId}:activation`, 'control', '/sync/mode-activations',
        { operationId: state.operationId }, 3, `/sync/mode-activations/${state.operationId}`);
      const result = await this.send(context, request);
      this.assertCurrent(context);
      if (result.writerGeneration !== state.writerGeneration || !['fenced', 'active'].includes(result.state)
        || result.operationId !== undefined && result.operationId !== state.operationId
        || result.sessionId !== undefined && result.sessionId !== state.sessionId
        || context.controlDeletionSupported && (result.sessionId !== state.sessionId || typeof result.streamEpoch !== 'string'
          || !/^[A-Za-z0-9_-]{1,128}$/u.test(result.streamEpoch))) throw new Error('REMOTE_ACTIVATION_RECEIPT_INVALID');
      state.pendingCommandIds = result.pendingCommandIds || [];
      state.requiredRunIds = result.pendingRunIds || [];
      state.pendingApprovalIds = result.pendingApprovalIds || []; state.pendingQuestionIds = result.pendingQuestionIds || [];
      for (const field of ['streamEpoch','historyGeneration','historyResolvedSourceSeq'] as const) if (typeof result[field] === 'string') state[field] = result[field];
      const claimed = (result.pendingCommands || []).filter((command: any) => command.runId && !(command.status === 'accepted' && command.claimId == null));
      state.pendingRunIds = [...new Set([...(result.pendingRunIds || []), ...claimed.map((command: any) => command.runId)])] as string[];
      // Preserve only the identities and versions needed for a read-only recheck, never command payloads.
      const pendingIds = new Set(state.pendingCommandIds);
      state.bootstrapObservation = { activationId: state.operationId, commands: claimed
        .filter((command: any) => pendingIds.has(command.id) && ['accepted', 'received', 'reconciling'].includes(command.status)
          && (typeof command.statusVersion === 'string' || Number.isSafeInteger(command.statusVersion))
          && /^\d{1,19}$/u.test(String(command.statusVersion)))
        .map((command: any) => ({ id: command.id, runId: command.runId, status: command.status,
          statusVersion: String(command.statusVersion), claimId: command.claimId ?? null })) };
      state.phase = 'bootstrap'; state.operationId = randomUUID();
      observeSyncCommit(telemetry, () => this.ledger.db.transaction(() => {
        this.ledger.saveSession(state!); this.ledger.complete(request.key);
      })(), { operationId: request.body.operationId, operationKind: SyncTelemetry.Kind.Activation });
      telemetry.emit(SyncTelemetry.Event.Acknowledged, { operationId: request.body.operationId,
        operationKind: SyncTelemetry.Kind.Activation, publicationKind: SyncTelemetry.Kind.Activation,
        stage: SyncTelemetry.Stage.Activation, phase: SyncTelemetry.Stage.LocalAck, outcome: SyncTelemetry.Outcome.Completed,
        businessStatus: result.state, writerGeneration: state.writerGeneration, persistOutcome: 'success' });
      this.deps.store.bindRemote(row.local_id, row.session_id, context.deviceId);
    }
    if (context.controlDeletionSupported && state.phase === 'bootstrap' && state.streamEpoch && !this.deps.store.get(`${AvailabilityDeletion.Prefix}${state.localId}`))
      mirrorAvailabilityDeletionIdentity(this.deps.store, context, state);
    rememberAvailabilityDeletionBinding(this.deps.store, context, state);
    if (state.phase === 'bootstrap') {
      if (await this.resumeBootstrapReplacement(context, state)) return;
      // Recheck the dependency before rebuilding a large unsealed checkpoint.
      // A local dispatch wakes it immediately, even during command probe backoff.
      const wait = state.bootstrapRunWait;
      if (wait && wait.nextAt > Date.now() && !this.ledger.request(`${state.operationId}:checkpoint`)
        && !this.ledger.request(`${state.operationId}:begin`)
        && state.pendingRunIds.some(id => !this.hasVisibleLocalRun(row.local_id, id))) return;
      try { await this.bootstrap(context, state); }
      catch (error) {
        this.assertCurrent(context);
        if (error instanceof Error && error.message === CONTROL_TURN_YIELDED) {
          const begin = this.ledger.request(`${state.operationId}:begin`);
          const receipt = begin && this.ledger.stepReceipt(begin);
          if (receipt && Date.parse(receipt.expiresAt) <= Date.now() + 60_000) this.priority.remember(state.localId);
          throw error;
        }
        if (error instanceof Error && (error.message === BOOTSTRAP_RUN_SET_STALE
          || error.message === RemoteAvailabilityDiagnosticError.ControlCoreRunMissing)
          && !this.ledger.request(`${state.operationId}:checkpoint`) && !this.ledger.request(`${state.operationId}:begin`)) {
          // Missing local history can fail inside snapshot capture, before assertDeclaredRuns.
          const missing = state.pendingRunIds.filter(id => !this.hasVisibleLocalRun(row.local_id, id));
          if (missing.length) {
            await this.waitForBootstrapRuns(context, state, missing);
            return;
          }
        }
        this.ledger.db.prepare('INSERT OR IGNORE INTO availability_bootstrap_rechecks VALUES(?)').run(state.operationId);
        const terminalReceipt = (error as { bootstrapReceipt?: { state?: string } }).bootstrapReceipt;
        if (terminalReceipt && ['aborted','expired','superseded'].includes(terminalReceipt.state || '')) {
          this.ledger.db.transaction(() => {
            this.ledger.archiveBootstrap(context.scope,state!.localId,state!.operationId,terminalReceipt);
            if (terminalReceipt.state === 'expired') {
              const count = Math.min(4, (state!.bootstrapExpiry?.count || 0) + 1);
              state!.bootstrapExpiry = { count, nextAt: Date.now() + [0, 60_000, 300_000, NON_ACTIONABLE_BACKOFF_MS][count - 1] };
            }
            state!.phase = 'activating'; state!.operationId = randomUUID(); this.ledger.saveSession(state!);
          })();
          return;
        }
        const failure = error as { httpStatus?: number; code?: number; data?: { reasonDetail?: string } };
        const detail = failure.data?.reasonDetail || '';
        const missingEvidence = failure.httpStatus === 409 && failure.code === 47003
          && ['PENDING_CONTROL_EVIDENCE_MISSING', 'CLAIMED_EXECUTION_EVIDENCE_MISSING'].includes(detail);
        if (missingEvidence) {
          const frozen = this.ledger.request(`${state.operationId}:checkpoint`)?.body.recordHashes;
          if (!frozen || !state.pendingRunIds.some(id => !Object.hasOwn(frozen, `run.updated:${id}`))) throw error;
          // Confirm the replacement can supply the declared records before fencing an immutable upload.
          const fresh = availabilityControlSnapshot(this.deps.store, state.localId, state.pendingRunIds, false,
            { approvalIds: state.pendingApprovalIds, questionIds: state.pendingQuestionIds },
            { paged: context.checkpointPagesSupported });
          this.assertDeclaredRuns(state, fresh);
        }
        if (missingEvidence || ['COMMAND_LEDGER_CHANGED', 'CONTROL_LEDGER_CHANGED'].includes(detail)) {
          const begin = this.ledger.request(`${state.operationId}:begin`);
          if (!begin) throw new Error('REMOTE_BOOTSTRAP_BEGIN_EVIDENCE_MISSING');
          if (await this.replaceBootstrap(context, state, begin) || missingEvidence) return;
        }
        throw error;
      }
      await this.repairDeletionIdentity(context, state);
      return;
    }
    rememberAvailabilityDeletionBinding(this.deps.store, context, state);
    await this.facts(context, state);
    await this.repairDeletionIdentity(context, state);
  }
  private async resumeBootstrapReplacement(context: AvailabilityContext, state: AvailabilitySession): Promise<boolean> {
    if (!this.ledger.request(`${state.operationId}:abort`)) {
      if (context.taskCreditsSupported !== false) return false;
      const checkpoint = this.ledger.request(`${state.operationId}:checkpoint`);
      const containsUsage = hasTaskCreditsSnapshot(checkpoint?.body) || this.ledger.db.prepare(`SELECT 1 FROM availability_requests
      WHERE scope=? AND local_id=? AND key LIKE ? AND (instr(body,'"taskUsage"')>0 OR instr(body,'"turnUsage"')>0) LIMIT 1`)
        .get(context.scope, state.localId, `${state.operationId}:part:%`);
      if (!containsUsage) return false;
    }
    const begin = this.ledger.request(`${state.operationId}:begin`);
    // A crash between sealing and constructing begin is safe to resume once; begin
    // itself carries no usage, and a subsequent attempt has its cancellation identity.
    if (!begin) return false;
    await this.replaceBootstrap(context, state, begin);
    return true;
  }
  /** Fence the immutable begin. Return true if the original operation had already committed. */
  private async replaceBootstrap(context: AvailabilityContext, state: AvailabilitySession, begin: AvailabilityRequest): Promise<boolean> {
    const { mode: _mode, connectionGeneration: _generation, ...business } = begin.body;
    const abort = this.save(context, state, `${state.operationId}:abort`, 'control', `/control/bootstrap/${state.operationId}/abort`,
      { controlEpoch: state.controlEpoch, beginRequestHash: payloadHash(business) }, 1, null);
    const receipt = await this.send(context, abort);
    this.assertCurrent(context);
    this.validateBootstrapReceipt(receipt, begin);
    if (receipt.state === 'committed') {
      this.ledger.db.prepare('INSERT OR IGNORE INTO availability_bootstrap_rechecks VALUES(?)').run(state.operationId);
      await this.bootstrap(context, state);
      return true;
    }
    if (!['aborted', 'expired', 'superseded'].includes(receipt.state)) throw new Error('REMOTE_BOOTSTRAP_ABORT_UNRESOLVED');
    this.ledger.db.transaction(() => {
      this.ledger.archiveBootstrap(context.scope, state.localId, state.operationId, receipt);
      state.phase = 'activating'; state.operationId = randomUUID(); this.ledger.saveSession(state);
    })();
    return false;
  }
  private async repairDeletionIdentity(context: AvailabilityContext, state: AvailabilitySession): Promise<void> {
    if (!context.controlDeletionSupported || state.phase !== 'active'
      || this.deps.store.get(`${AvailabilityDeletion.Prefix}${state.localId}`)) return;
    const key = `${context.scope}:deletion-identity:${state.localId}`;
    if (!this.eligible(key)) return;
    try {
      if (!state.streamEpoch) {
        const query = new URLSearchParams({ deviceId: context.deviceId, sessionId: state.sessionId, localSessionId: state.localId,
          writerGeneration: state.writerGeneration, mode: 'online', connectionGeneration: context.generation });
        const result = await this.deps.request(`/sync/state?${query}`, 'GET', undefined, 3);
        this.assertCurrent(context);
        if (result.sessionId !== state.sessionId || result.writerGeneration !== state.writerGeneration
          || result.controlEpoch !== state.controlEpoch || result.state !== 'active' || result.controlReady !== true
          || typeof result.streamEpoch !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(result.streamEpoch))
          throw new Error('REMOTE_DELETION_IDENTITY_UNRESOLVED');
        const current = this.ledger.session(context.scope, state.localId);
        if (!current || current.phase !== 'active' || current.sessionId !== state.sessionId
          || current.writerGeneration !== state.writerGeneration || current.controlEpoch !== state.controlEpoch)
          throw new Error('REMOTE_DELETION_IDENTITY_UNRESOLVED');
        current.streamEpoch = result.streamEpoch;
        this.ledger.saveSession(current); Object.assign(state, current);
      }
      this.assertCurrent(context);
      mirrorAvailabilityDeletionIdentity(this.deps.store, context, state);
      this.failures.delete(key);
    } catch (error) {
      // Missing deletion identity must not delay ordinary control facts or resume a legacy writer.
      this.fail(key, error, context, state.localId, 'control');
    }
  }
  private validateBootstrapReceipt(receipt: Record<string, any>, begin: AvailabilityRequest): void {
    const terminal = ['aborted', 'expired', 'superseded'].includes(receipt?.state);
    if (!receipt || receipt.operationId !== begin.body.operationId || receipt.sessionId !== begin.body.sessionId
      || !terminal && receipt.writerGeneration !== begin.body.writerGeneration
      || !['uploading', 'receiving', 'committed', 'aborted', 'expired', 'superseded'].includes(receipt.state))
      throw new Error('REMOTE_BOOTSTRAP_RECEIPT_INVALID');
    const committed = receipt.state === 'committed';
    for (const key of ['writerGeneration', 'controlEpoch', 'manifestHash', 'coreCheckpointId', 'throughFactSeq',
      'sourceManifestHash', 'frozenThroughSourceSeq', 'expectedResolvedSourceSeq']) {
      if ((committed && begin.body[key] !== undefined || receipt[key] !== undefined) && receipt[key] !== begin.body[key])
        throw new Error('REMOTE_BOOTSTRAP_RECEIPT_INVALID');
    }
    if (committed && receipt.controlReady !== true) throw new Error('REMOTE_BOOTSTRAP_RECEIPT_INVALID');
  }
  private async waitForBootstrapRuns(context: AvailabilityContext, state: AvailabilitySession, missing: string[]): Promise<void> {
    const { localId, operationId, bootstrapObservation: observation } = state;
    // A server-declared run still needs a real fact even when its command is no longer pending.
    const reservations = missing.filter(id => !state.requiredRunIds?.includes(id)).sort();
    const commands = observation?.commands.filter(command => reservations.includes(command.runId))
      .sort((a, b) => a.id.localeCompare(b.id));
    const ids = commands?.map(command => command.id) ?? [...state.pendingCommandIds].sort();
    const evidence = payloadHash([state.sessionId, state.writerGeneration, state.controlEpoch, [...missing].sort(), commands ?? ids]);
    const now = Date.now(), previous = state.bootstrapRunWait;
    if (previous && (now < previous.startedAt || previous.evidence === evidence
      && (previous.replacement || previous.nextAt > now || !ids.length || !reservations.length))) return;
    const current = (): AvailabilitySession | null => {
      if (!this.recoveryCurrent(context, localId, state) || shouldSuppressRemoteUpload(this.deps.store.db, localId)) return null;
      const latest = this.ledger.session(context.scope, localId);
      return latest?.phase === 'bootstrap' && latest.operationId === operationId && !this.ledger.request(`${operationId}:checkpoint`)
        && !this.ledger.request(`${operationId}:begin`) ? latest : null;
    };
    // Reserve one read before I/O. A restart or reconnect cannot reset the deadline.
    const retry = previous?.evidence === evidence ? previous : undefined;
    const probes = retry ? retry.probes + 1 : 0;
    const delay = RUN_PROBE_DELAYS[Math.min(probes, RUN_PROBE_DELAYS.length - 1)];
    const wait = { evidence, probes, startedAt: retry?.startedAt ?? now, nextAt: now + delay + Math.floor(Math.random() * delay / 10) };
    const reserved = this.ledger.db.transaction(() => {
      const latest = current();
      if (!latest || latest.bootstrapRunWait?.nextAt !== previous?.nextAt) return false;
      latest.bootstrapRunWait = wait;
      this.ledger.saveSession(latest);
      return true;
    })();
    if (!reserved) return;
    if (!retry) {
      remoteDiagnosticLog('remote.sync.task_deferred', { localSessionId: localId, operationId, lane: 'control',
        reason: BOOTSTRAP_RUN_SET_STALE, retryAfterMs: wait.nextAt - now }, 'warn');
      return;
    }
    const index = retry.probes % ids.length, id = ids[index], observed = commands?.[index];
    const command = await this.deps.request(`/commands/${id}`, 'GET', undefined, 1, 1000);
    // A command lookup cannot grant execution, drop a run or modify an immutable checkpoint.
    // Only a verified terminal rejection/expiry proves that this reservation left the pending set.
    if (command?.commandId !== id || command.sessionId !== state.sessionId || command.deviceId !== context.deviceId
      || !['create_session', 'send_message'].includes(command.type) || !['rejected', 'expired'].includes(command.status)
      || !reservations.includes(command.runId) || observed && observed.runId !== command.runId
      || typeof command.statusVersion !== 'string' || !/^\d{1,19}$/u.test(command.statusVersion)
      || BigInt(command.statusVersion) <= BigInt(observed?.statusVersion ?? '0')) return;
    this.ledger.db.transaction(() => {
      const latest = current();
      if (!latest || latest.bootstrapRunWait?.nextAt !== wait.nextAt || latest.bootstrapRunWait.evidence !== evidence
        || this.hasVisibleLocalRun(localId, command.runId)) return;
      latest.bootstrapRunWait.replacement = { ...(observation ? { activationId: observation.activationId } : {}), commandId: id,
        status: command.status, statusVersion: command.statusVersion };
      latest.phase = 'activating';
      latest.operationId = randomUUID();
      this.ledger.saveSession(latest);
    })();
  }

  private assertDeclaredRuns(state: AvailabilitySession, snapshot: ControlSnapshot, sealedHistory = false, allowStaleReset = false): void {
    if (!state.pendingRunIds.length) return;
    const included = new Set(snapshot.records.filter(record => record.eventType === 'run.updated')
      .map(record => record.payload.run.runId));
    const missing = state.pendingRunIds.filter(id => !included.has(id));
    if (!missing.length) return;
    // An already sealed history intent cannot gain a record on the next retry.
    if (sealedHistory) throw new Error(SEALED_HISTORY_RUN_MISSING);
    const run = this.deps.store.run(state.localId);
    // A phone command reserves its run before dispatch makes it publishable.
    if (missing.length === 1 && run?.runId === missing[0] && run.status === RemoteRunStatus.Starting
      && this.deps.store.get<boolean>(`runPublished:${run.runId}`) === false) throw new Error(CONTROL_TURN_YIELDED);
    throw new Error(allowStaleReset ? BOOTSTRAP_RUN_SET_STALE : 'REMOTE_CONTROL_CORE_RUN_MISSING');
  }

  private async bootstrap(context: AvailabilityContext, state: AvailabilitySession, options?: { snapshot: ControlSnapshot; extra: Record<string, unknown> }): Promise<void> {
    context = this.capture(context); this.assertCurrent(context);
    const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
      deviceId: context.deviceId, localSessionId: state.localId, sessionId: state.sessionId, operationId: state.operationId,
      operationKind: SyncTelemetry.Kind.Bootstrap, publicationKind: SyncTelemetry.Kind.Bootstrap, lane: 'control',
      writerGeneration: state.writerGeneration, controlEpoch: state.controlEpoch });
    const checkpointKey = `${state.operationId}:checkpoint`;
    let saved = this.ledger.request(checkpointKey);
    if (!saved) {
      const recoveryId = state.privacyRecoveryBatchId || state.taskCreditsRecoveryBatchId;
      const recovery = recoveryId ? this.ledger.request(recoveryId) : null;
      if (recoveryId && (!recovery || recovery.pathname !== '/control/facts/batches'
        || recovery.scope !== context.scope || recovery.localId !== state.localId
        || recovery.body.controlEpoch !== state.controlEpoch || recovery.body.writerGeneration !== state.writerGeneration))
        throw new Error('REMOTE_CREDITS_RECOVERY_EVIDENCE_MISSING');
      const events = recovery ? recovery.body.facts.map((fact: any) => ({ ...fact, sourceSeq: fact.factSeq })) : [];
      const required = recoveryRequired(events);
      const snapshot = options?.snapshot || availabilityControlSnapshot(this.deps.store, state.localId,
        [...new Set([...state.pendingRunIds, ...required.runIds])], false,
        { approvalIds: [...new Set([...(state.pendingApprovalIds || []), ...required.approvalIds])],
          questionIds: [...new Set([...(state.pendingQuestionIds || []), ...required.questionIds])], deletedMessageIds: required.deletedMessageIds },
        { paged: context.checkpointPagesSupported });
      this.assertDeclaredRuns(state, snapshot, options !== undefined, options === undefined);
      const through = [snapshot.revision, state.factSeq, recovery?.body.lastFactSeq || '0']
        .map(value => BigInt(value)).reduce((left, right) => left > right ? left : right).toString();
      const covered = recovery ? recoverySourceManifest(events, snapshot, through) : null;
      const privacyCoverage = recovery && state.privacyRecoveryBatchId === recovery.key ? {
        batchId: recovery.key, originalBodyHash: payloadHash(recovery.body), originalEvents: covered,
      } : undefined;
      // Size the envelope once. Each canonical array costs two brackets plus one comma per additional record.
      const envelope = this.controlWireBytes(context, state, { controlEpoch: state.controlEpoch, records: [], payloadHash: '0'.repeat(64) }) - 2;
      const limit = Math.min(60 * 1024, CONTROL_WIRE_BUDGET_BYTES - envelope);
      const parts: Array<{ records: typeof snapshot.records; payloadHash: string }> = [];
      const sizes: number[] = [];
      let records: typeof snapshot.records = [], bytes = 2;
      const seal = () => {
        parts.push({ records, payloadHash: payloadHash(records) });
        sizes.push(bytes);
        records = []; bytes = 2;
      };
      for (const record of snapshot.records) {
        const size = Buffer.byteLength(stableJson(record));
        if (records.length === 64 || records.length && bytes + size + 1 > limit) seal();
        bytes += size + Number(records.length > 0);
        records.push(record);
      }
      if (records.length) seal();
      const paged = snapshot.records.length > 64 || parts.length > 4;
      if (parts.length > (context.checkpointPagesSupported ? 256 : 4) || paged && !context.checkpointPagesSupported) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
      const descriptors = parts.map((part, partNo) => ({ partNo, payloadHash: part.payloadHash, recordCount: part.records.length }));
      const kindCounts = Object.fromEntries([...new Set(snapshot.records.map(record => record.eventType))]
        .map(type => [type, snapshot.records.filter(record => record.eventType === type).length]));
      const describe = (ids: string[]): { count: number; sortedIdsDigest: string } => ({ count: ids.length, sortedIdsDigest: payloadHash([...ids].sort()) });
      const pagedManifest = paged ? { checkpointFormat: 'paged_v1', captureControlRevision: snapshot.revision,
        totalRecords: snapshot.records.length, totalBytes: sizes.reduce((sum, size) => sum + size, 0),
        pageManifest: descriptors.map((descriptor, i) => ({ ...descriptor, bytes: sizes[i],
          kindCounts: Object.fromEntries([...new Set(parts[i].records.map(record => record.eventType))].map(type => [type, parts[i].records.filter(record => record.eventType === type).length])) })),
        requiredSets: { commands: describe(state.pendingCommandIds), runs: describe(state.requiredRunIds || state.pendingRunIds),
          approvals: describe(state.pendingApprovalIds || []), questions: describe(state.pendingQuestionIds || []) }, ...options?.extra } : null;
      if (pagedManifest && Buffer.byteLength(stableJson(pagedManifest.pageManifest)) > 48 * 1024) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
      // Freeze individual bounded requests and the manifest atomically before any network write.
      saved = this.ledger.db.transaction(() => {
        if (paged) for (let partNo = 0; partNo < parts.length; partNo++) this.save(context, state, `${state.operationId}:part:${partNo}`, 'control', `/control/bootstrap/${state.operationId}/parts/${partNo}`,
          { controlEpoch: state.controlEpoch, ...parts[partNo] }, 1, null, 1, 'PUT');
        return this.save(context, state, checkpointKey, 'control', '', { revision: snapshot.revision,
        throughFactSeq: through, ...(privacyCoverage ? { privacyCoverage } : {}), extra: options?.extra || {},
        recordHashes: Object.fromEntries(snapshot.records.map(record => [recordKey(record), recordHash(record)])),
        ...(paged ? { partCount: parts.length, pagedManifest } : { parts }),
        manifestHash: payloadHash(pagedManifest || descriptors), kindCounts }, 1, null);
      })();
    }
    const checkpoint = saved.body;
    const beginBody = {
      operationId: state.operationId, controlEpoch: state.controlEpoch, throughFactSeq: checkpoint.throughFactSeq, ...checkpoint.extra,
      coreCheckpointId: state.operationId, manifestHash: checkpoint.manifestHash,
      partCount: checkpoint.partCount || checkpoint.parts.length, kindCounts: checkpoint.kindCounts,
      pendingRunIds: state.pendingRunIds || [], pendingApprovalIds: state.pendingApprovalIds || [], pendingQuestionIds: state.pendingQuestionIds || [],
      pendingCommandIds: state.pendingCommandIds, pendingCommandIdsDigest: payloadHash([...state.pendingCommandIds].sort()),
      ...checkpoint.pagedManifest,
    };
    if (checkpoint.pagedManifest) for (const key of ['pendingRunIds', 'pendingApprovalIds', 'pendingQuestionIds', 'pendingCommandIds', 'pendingCommandIdsDigest']) delete (beginBody as Record<string, unknown>)[key];
    const begin = this.save(context, state, `${state.operationId}:begin`, 'control', checkpoint.pagedManifest ? '/control/bootstrap/paged' : '/control/bootstrap', beginBody, 1, `/control/operations/${state.operationId}`);
    const recheck = this.ledger.db.prepare('SELECT 1 FROM availability_bootstrap_rechecks WHERE operation_id=?').get(state.operationId);
    const began = (!recheck && this.ledger.stepReceipt(begin)) || await this.send(context, begin);
    this.assertCurrent(context);
    this.validateBootstrapReceipt(began, begin);
    this.ledger.db.prepare('DELETE FROM availability_bootstrap_rechecks WHERE operation_id=?').run(state.operationId);
    if (['uploading', 'receiving', 'committed'].includes(began.state)) this.ledger.confirmStep(begin, began);
    let receipt = began;
    if (began.state !== 'committed') {
      if (['aborted','expired','superseded'].includes(began.state)) throw Object.assign(new Error('REMOTE_BOOTSTRAP_TERMINAL'),{ httpStatus:409,bootstrapReceipt:began });
      for (let partNo = 0; partNo < (checkpoint.partCount || checkpoint.parts.length); partNo++) {
        const part = this.ledger.request(`${state.operationId}:part:${partNo}`) || this.save(context, state, `${state.operationId}:part:${partNo}`, 'control', `/control/bootstrap/${state.operationId}/parts/${partNo}`,
          { controlEpoch: state.controlEpoch, ...checkpoint.parts[partNo] }, 1, null, 1, 'PUT');
        if (unsafePublication(part)) {
          // Begin and abort contain only identities and manifest hashes. Already
          // uploaded parts must not be committed just because their receipts survived.
          const { mode: _mode, connectionGeneration: _generation, ...business } = begin.body;
          const abort = this.save(context, state, `${state.operationId}:abort`, 'control', `/control/bootstrap/${state.operationId}/abort`,
            { controlEpoch: state.controlEpoch, beginRequestHash: payloadHash(business) }, 1, null);
          const terminal = await this.send(context, abort);
          this.assertCurrent(context);
          this.validateBootstrapReceipt(terminal, begin);
          if (terminal.state === 'committed') { receipt = terminal; break; }
          if (['aborted', 'expired', 'superseded'].includes(terminal.state))
            throw Object.assign(new Error('REMOTE_BOOTSTRAP_TERMINAL'), { httpStatus: 409, bootstrapReceipt: terminal });
          throw new Error('REMOTE_BOOTSTRAP_ABORT_UNRESOLVED');
        }
        if (checkpoint.pagedManifest && this.ledger.db.prepare('SELECT 1 FROM availability_checkpoint_uploaded WHERE operation_id=? AND part_no=? AND payload_hash=?')
          .get(state.operationId, partNo, part.body.payloadHash)) continue;
        if (this.ledger.stepReceipt(part)) continue;
        const result = await this.send(context, part); // Preserve original request bytes until baseline commit.
        this.assertCurrent(context);
        if (result?.[recoveredBootstrapReceipt]) {
          receipt = result[recoveredBootstrapReceipt];
          this.validateBootstrapReceipt(receipt, begin);
          if (receipt.state === 'committed') break;
          throw Object.assign(new Error('REMOTE_BOOTSTRAP_TERMINAL'), { httpStatus: 409, bootstrapReceipt: receipt });
        }
        if (!result || typeof result !== 'object'
          || result.partNo !== undefined && result.partNo !== partNo
          || result.payloadHash !== undefined && result.payloadHash !== part.body.payloadHash
          || result.recordCount !== undefined && result.recordCount !== part.body.records.length) throw new Error('REMOTE_CONTROL_PART_RECEIPT_INVALID');
        if (checkpoint.pagedManifest) {
          if (result.partNo !== partNo || result.payloadHash !== part.body.payloadHash || result.recordCount !== part.body.records.length)
            throw new Error('REMOTE_CONTROL_PART_RECEIPT_INVALID');
          this.ledger.db.prepare('INSERT OR IGNORE INTO availability_checkpoint_uploaded VALUES(?,?,?)').run(state.operationId, partNo, part.body.payloadHash);
        }
        this.ledger.confirmStep(part, result);
      }
      if (receipt.state !== 'committed') {
        const commit = this.save(context, state, `${state.operationId}:commit`, 'control', `/control/bootstrap/${state.operationId}/commit`,
          { controlEpoch: state.controlEpoch, manifestHash: checkpoint.manifestHash }, 1, `/control/operations/${state.operationId}`);
        // A nonterminal operation query cannot substitute for the commit itself.
        commit.lookup = null;
        const result = await this.send(context, commit);
        this.assertCurrent(context);
        this.validateBootstrapReceipt(result, begin);
        if (['aborted','expired','superseded'].includes(result.state)) throw Object.assign(new Error('REMOTE_BOOTSTRAP_TERMINAL'), { httpStatus: 409, bootstrapReceipt: result });
        if (result.state !== 'committed' || result.controlReady !== true) throw new Error('REMOTE_BOOTSTRAP_RECEIPT_INVALID');
        receipt = result;
      }
    }
    observeSyncCommit(telemetry, () => this.ledger.db.transaction(() => {
      this.ledger.db.prepare('INSERT OR IGNORE INTO availability_receipts VALUES(?,?)').run(state.operationId, stableJson(receipt));
      if (checkpoint.privacyCoverage) {
        const proof = checkpoint.privacyCoverage;
        const original = this.ledger.request(proof.batchId);
        if (!original || state.privacyRecoveryBatchId !== original.key || payloadHash(original.body) !== proof.originalBodyHash
          || original.body.facts.some((fact: any) => fact.eventType === 'session.deleted')
          || BigInt(receipt.throughFactSeq) < BigInt(original.body.lastFactSeq)) throw new Error('REMOTE_PRIVACY_COVERAGE_INVALID');
        this.ledger.confirmStep(original, { coveredByCheckpoint: receipt.operationId, ...proof });
        this.ledger.complete(original.key);
        delete state.privacyRecoveryBatchId;
        if (state.taskCreditsRecoveryBatchId === original.key) delete state.taskCreditsRecoveryBatchId;
      }
      const currentState = this.ledger.session(context.scope,state.localId);
      if (!currentState || BigInt(currentState.factSeq) <= BigInt(checkpoint.throughFactSeq)) {
        state.phase = 'active'; state.factSeq = String(checkpoint.throughFactSeq); state.controlRevision = String(checkpoint.revision); state.records = checkpoint.recordHashes;
        delete state.bootstrapObservation;
        delete state.bootstrapRunWait;
        delete state.bootstrapExpiry;
        this.ledger.confirmControlHashes(state, checkpoint.recordHashes);
        this.ledger.saveSession(state);
      } else Object.assign(state,currentState);
      this.ledger.archiveBootstrap(context.scope, state.localId, state.operationId, receipt);
      this.ledger.recordProgress(context.scope, state.localId, 'control');
    })());
    rememberAvailabilityDeletionBinding(this.deps.store, context, state);
    telemetry.emit(SyncTelemetry.Event.Acknowledged, { stage: SyncTelemetry.Stage.Bootstrap, phase: SyncTelemetry.Stage.LocalAck,
      outcome: SyncTelemetry.Outcome.Completed, businessStatus: receipt.state, lastFactSeq: state.factSeq,
      partCount: checkpoint.partCount || checkpoint.parts.length, persistOutcome: 'success' });
    for (const objectKey of Object.keys(checkpoint.recordHashes)) this.deps.store.db.prepare('DELETE FROM remote_control_pending WHERE session_id=? AND object_key=? AND revision<=?').run(state.localId, objectKey, checkpoint.revision);
    if (this.deps.store.db.prepare('SELECT 1 FROM remote_control_pending WHERE session_id=? LIMIT 1').get(state.localId)) {
      state.controlRevision = '0'; this.ledger.saveSession(state);
    }
  }
  private async facts(context: AvailabilityContext, state: AvailabilitySession): Promise<void> {
    context = this.capture(context); this.assertCurrent(context);
    const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
      deviceId: context.deviceId, localSessionId: state.localId, sessionId: state.sessionId, lane: 'control',
      operationKind: SyncTelemetry.Kind.Facts, publicationKind: SyncTelemetry.Kind.Facts, writerGeneration: state.writerGeneration,
      controlEpoch: state.controlEpoch });
    let request = this.ledger.pending(context.scope, 'control', state.localId).find(value => value.pathname === '/control/facts/batches');
    if (request && !request.attempted) {
      const { coreRevision: _coreRevision, ackCoreRevision: _ackCoreRevision, knownCheckpointId: _knownCheckpointId, controlReconciliation: _reconciliation, ...wireBody } = request.body;
      if (Buffer.byteLength(stableJson({ ...wireBody, connectionGeneration: context.generation })) > CONTROL_WIRE_BUDGET_BYTES) {
        this.ledger.db.transaction(() => {
          const original = this.ledger.request(request!.key);
          if (!original || original.attempted || payloadHash(original) !== payloadHash(request)) return;
          this.ledger.confirmStep(original, { neverAttempted: true, oversizeWireBytes: true, originalBodyHash: payloadHash(original.body) });
          this.ledger.complete(original.key, false);
        })();
        request = undefined;
      }
    }
    if (request && unsafePublication(request) && !request.body.facts.some((fact: any) => fact.eventType === 'session.deleted')) {
      state.privacyRecoveryBatchId = request.key;
      state.phase = 'activating'; state.operationId = randomUUID();
      this.ledger.saveSession(state);
      return;
    }
    const deletion = !request || request.body.facts.some((fact: any) => fact.eventType === 'session.deleted')
      ? availabilityDeletion(this.deps.store, context, state, this.ledger.operationReceipt(state.operationId)) : null;
    if (deletion && this.deps.store.isExecutionDeletionClosed(state.localId)) return;
    if (!request && (deletion?.availabilityAck || deletion?.completionReceipt)) return;
    if (!request && deletion) {
      const batchId = randomUUID(), factSeq = String(BigInt(state.factSeq) + 1n);
      request = this.save(context, state, batchId, 'control', '/control/facts/batches', {
        batchId, controlEpoch: state.controlEpoch, firstFactSeq: factSeq, lastFactSeq: factSeq,
        facts: [{ eventType: 'session.deleted', eventId: deletion.deleteEventId, factSeq,
          occurredAt: new Date(deletion.deletedAt).toISOString(), payload: { deletedAt: new Date(deletion.deletedAt).toISOString() } }],
      }, 1, `/control/operations/${batchId}`);
      request.body.coreRevision = state.controlRevision; request.body.knownCheckpointId = state.operationId;
      this.ledger.updateRequest(request);
    }
    if (!request) {
      const coreRevision = (this.deps.store.db.prepare('SELECT revision FROM remote_control_revisions WHERE session_id=?').get(state.localId) as { revision: number } | undefined)?.revision || 1;
      const reconciliation = this.reconciliation.next(this.deps.store, state, `${this.reconciliationId}:${context.routeEpoch ?? 0}:${this.timerEpoch}`);
      if (!reconciliation && String(coreRevision) === state.controlRevision) return;
      const snapshot = availabilityControlSnapshot(this.deps.store, state.localId, reconciliation?.runIds || [], true,
        { approvalIds: reconciliation?.approvalIds, questionIds: reconciliation?.questionIds, deletedMessageIds: reconciliation?.deletedMessageIds }, { incremental: true });
      this.reconciliation.pruneForeignPending(this.deps.store, state.localId, snapshot.revision);
      const confirmed = this.ledger.controlHashes(state, snapshot.records.map(recordKey));
      const changed = snapshot.records.filter(record => confirmed[recordKey(record)] !== recordHash(record)
        // Message preview changes belong to the live lane; a scan alone must not invent a new control revision.
        && (record.eventType !== 'session.upsert' || snapshot.revision !== state.controlRevision));
      // Identical objects already have durable server receipts. Clear only the captured revisions,
      // including when this bounded page contains no new facts, so later dirty objects can progress.
      this.deps.store.db.transaction(() => {
        for (const record of snapshot.records) if (confirmed[recordKey(record)] === recordHash(record))
          this.deps.store.db.prepare('DELETE FROM remote_control_pending WHERE session_id=? AND object_key=? AND revision<=?')
            .run(state.localId, recordKey(record), snapshot.revision);
      })();
      const batchId = randomUUID(), occurredAt = new Date().toISOString();
      const records: typeof changed = [];
      const facts: Array<Record<string, any>> = [];
      for (const record of changed) {
        if (records.length >= 16) break;
        const fact = { ...record, factSeq: String(BigInt(state.factSeq) + BigInt(records.length + 1)), eventId: randomUUID(), occurredAt };
        const nextRecords = [...records, record];
        const nextFacts = [...facts, fact];
        if (Buffer.byteLength(stableJson(nextRecords)) > 60 * 1024
          || this.controlWireBytes(context, state, { batchId, controlEpoch: state.controlEpoch,
            firstFactSeq: nextFacts[0].factSeq, lastFactSeq: fact.factSeq, facts: nextFacts }) > CONTROL_WIRE_BUDGET_BYTES) break;
        records.push(record);
        facts.push(fact);
      }
      if (!records.length) {
        if (changed.length) throw new Error('REMOTE_CONTROL_FACT_OBJECT_BUDGET');
        this.ledger.db.transaction(() => {
          const reconciled = !reconciliation || this.reconciliation.advance(this.deps.store, state, reconciliation.page);
          if (reconciled && state.controlRevision !== snapshot.revision
            && !this.deps.store.db.prepare('SELECT 1 FROM remote_control_pending WHERE session_id=? LIMIT 1').get(state.localId)) {
            state.controlRevision = snapshot.revision;
            this.ledger.saveSession(state);
          }
        })();
        return;
      }
      if (records.length > 16 || Buffer.byteLength(stableJson(records)) > 60 * 1024) throw new Error('REMOTE_CONTROL_FACT_BATCH_BUDGET');
      request = this.save(context, state, batchId, 'control', '/control/facts/batches', {
        batchId, controlEpoch: state.controlEpoch, firstFactSeq: facts[0].factSeq, lastFactSeq: facts.at(-1)!.factSeq, facts,
      }, 1, `/control/operations/${batchId}`);
      // Keep source revision in a separate immutable local field, not the public hash.
      request.body.coreRevision = !reconciliation && records.length === changed.length ? snapshot.revision : state.controlRevision;
      request.body.ackCoreRevision = snapshot.revision;
      request.body.knownCheckpointId = state.operationId;
      if (reconciliation && records.length === changed.length && reconciliation.page.observedRevision === snapshot.revision)
        request.body.controlReconciliation = reconciliation.page;
      this.ledger.updateRequest(request);
    }
    const deletes = request.body.facts.some((fact: any) => fact.eventType === 'session.deleted');
    const result = (deletes && this.ledger.stepReceipt(request)) || await this.send(context, request);
    this.assertCurrent(context);
    if (!['committed', 'covered_by_checkpoint'].includes(result?.state)
      || !/^\d{1,19}$/u.test(String(result.lastFactSeq)) || BigInt(result.lastFactSeq) < BigInt(request.body.lastFactSeq)
      || result.operationId !== undefined && result.operationId !== request.body.batchId
      || ['batchId', 'sessionId', 'writerGeneration', 'controlEpoch', 'firstFactSeq']
        .some(field => result[field] !== undefined && result[field] !== request!.body[field]))
      throw new Error('REMOTE_CONTROL_FACT_RECEIPT_INVALID');
    if (deletes) {
      // The core ACK retains the validated response; the sealed sidecar request survives either commit failing.
      acknowledgeAvailabilityDeletion(this.deps.store, context, state, request, result);
      this.ledger.confirmStep(request, result);
    }
    let acknowledgedCurrentFacts = false;
    observeSyncCommit(telemetry, () => this.ledger.db.transaction(() => {
      const current = this.ledger.session(context.scope,state.localId)!;
      Object.assign(state,current);
      const newerCheckpoint = BigInt(current.factSeq) > BigInt(request!.body.lastFactSeq)
        || request!.body.knownCheckpointId && current.operationId !== request!.body.knownCheckpointId;
      state.factSeq = String([current.factSeq,result.lastFactSeq,request!.body.lastFactSeq].map(value => BigInt(value)).reduce((a,b) => a > b ? a : b));
      if (!newerCheckpoint && result.state === 'committed' && String(result.lastFactSeq) === request!.body.lastFactSeq) {
        acknowledgedCurrentFacts = true;
        state.controlRevision = request!.body.coreRevision;
        const hashes: Record<string, string> = {};
        for (const fact of request!.body.facts) hashes[recordKey(fact)] = recordHash({ eventType: fact.eventType, payload: fact.payload });
        Object.assign(state.records, hashes);
        this.ledger.confirmControlHashes(state, hashes, current.factSeq);
        if (request!.body.controlReconciliation && this.reconciliation.advance(this.deps.store, state, request!.body.controlReconciliation as ControlReconciliationPage))
          state.controlRevision = request!.body.controlReconciliation.revision;
      } else if (!newerCheckpoint) {
        // A covering baseline closes this operation, but its object bytes may differ.
        // Preserve dirty work and rebuild from the authoritative source.
        state.controlRevision = '0';
        state.records = {};
        this.ledger.confirmControlHashes(state, {});
      }
      if (state.taskCreditsRecoveryBatchId === request!.key) delete state.taskCreditsRecoveryBatchId;
      this.ledger.saveSession(state); this.ledger.complete(request!.key);
      if (deletes) this.ledger.retireDeletedSession(context.scope, state.localId);
      this.ledger.recordProgress(context.scope, state.localId, 'control');
    })());
    telemetry.emit(SyncTelemetry.Event.Acknowledged, { operationId: request.body.batchId,
      stage: SyncTelemetry.Stage.Facts, phase: SyncTelemetry.Stage.LocalAck, outcome: SyncTelemetry.Outcome.Completed,
      businessStatus: result.state, firstFactSeq: request.body.firstFactSeq, lastFactSeq: result.lastFactSeq,
      recordCount: request.body.facts.length, persistOutcome: 'success' });
    if (!acknowledgedCurrentFacts) return;
    for (const fact of request.body.facts) this.deps.store.db.prepare('DELETE FROM remote_control_pending WHERE session_id=? AND object_key=? AND revision<=?')
      .run(state.localId, recordKey(fact), request.body.ackCoreRevision || request.body.coreRevision);
    if (this.deps.store.db.prepare('SELECT 1 FROM remote_control_pending WHERE session_id=? LIMIT 1').get(state.localId)) {
      const latest = this.ledger.session(context.scope,state.localId)!; latest.controlRevision = '0'; this.ledger.saveSession(latest);
    }
  }
  /** History reconciliation is optional and independently scheduled; it never owns command or live retries. */
  private async history(context: AvailabilityContext, budget = new AvailabilityTurn()): Promise<void> {
    context = this.capture(context);
    if (!this.current(context)) return;
    if (!this.eligible(`${context.scope}:history`) || (this.historyRetry.get(`${context.scope}:history`) || 0) > Date.now()) return;
    const initialPause = budget.pause();
    if (initialPause) { await initialPause; if (!this.current(context)) return; }
    for (const row of this.candidates(context, AvailabilityRecoveryLane.History, budget)) {
      const pause = budget.pause();
      if (pause) await pause;
      if (!this.current(context)) return;
      budget.charge();
      if (!this.admitCandidate(context, row, AvailabilityRecoveryLane.History)) continue;
      const afterAdmission = budget.afterRead();
      if (afterAdmission) {
        await afterAdmission;
        if (!this.current(context)) return;
        if (!this.admitCandidate(context, row, AvailabilityRecoveryLane.History)) continue;
      }
      if (this.deps.store.hasStateKey(`${AvailabilityDeletion.Prefix}${row.local_id}`)) continue;
      if (!this.current(context)) return;
      const key = `${context.scope}:${row.local_id}`;
      let operation: HistoryOperation | undefined;
      const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
        deviceId: context.deviceId, localSessionId: row.local_id, sessionId: row.session_id, lane: 'history',
        operationKind: SyncTelemetry.Kind.History });
      try {
      const state = this.ledger.session(context.scope,row.local_id);
      if (!state || state.phase !== 'active') continue;
      if ((this.historyRetry.get(key) || 0) > Date.now()) continue;
      if (!this.ledger.objectRetryAllowed(context.scope,state.localId,'history-recovery')) continue;
      const historyContext: HistoryContext = { scope: context.scope, localId: state.localId, sessionId: state.sessionId,
        writerGeneration: state.writerGeneration, owner: context.owner, deviceId: context.deviceId };
        const history = this.deps.store.history;
        const prepared = history.prepareResult(historyContext);
        if (prepared.kind === HistoryPreparation.StorageDeferred) return;
        if (prepared.kind !== HistoryPreparation.Ready) {
          if (prepared.kind === HistoryPreparation.TaskBlocked) this.deferHistory(key, prepared.retryAt);
          continue;
        }
        const session = prepared.session;
        operation = history.pending(historyContext).find(item => item.kind === 'recovery');
        if (this.backgroundBusy()) {
          // A previously committed recovery still needs its local receipt, even while uploads are paused.
          if (operation && this.ledger.db.prepare('SELECT 1 FROM availability_receipts WHERE operation_id=?')
            .get((operation.request.checkpointState as AvailabilitySession).operationId)) {
            await this.recoverHistory(context, operation);
            this.releaseHistoryPayload(context, history.operation(historyContext, operation.id)!);
          }
          continue;
        }
        if (!operation) {
          if (!context.historySupported) continue;
          const metadata = history.legacyMetadata(historyContext);
          if (metadata.sourceSeq === metadata.exactAckSeq || BigInt(metadata.sourceSeq) <= BigInt(session.resolvedSourceSeq)) {
            this.deferHistory(key, Date.now() + 30 * 60_000); continue;
          }
          const query = new URLSearchParams({ deviceId: context.deviceId, sessionId: state.sessionId, localSessionId: state.localId,
            writerGeneration: state.writerGeneration, mode: 'online', connectionGeneration: context.generation });
          const stateRecovery = history.autoRecovery(historyContext);
          const stateIdentity = this.recoveryIdentity(context, state.localId, AvailabilityRecoveryLane.History,
            `history-state:${state.writerGeneration}`, payloadHash([state.sessionId, state.writerGeneration, 'history-state']), state);
          let server: Record<string, any>;
          try {
            server = stateRecovery.has(stateIdentity)
              ? await stateRecovery.probe(stateIdentity, this.recoveryEvidence(context, AvailabilityRecoveryLane.History), this.deps.recoveryLimiter,
                () => this.recoveryCurrent(context, state.localId, state), () => this.deps.request(`/sync/state?${query}`, 'GET', undefined, 3), result => {
                  if (!result || result.sessionId !== state.sessionId || result.writerGeneration !== state.writerGeneration
                    || result.controlEpoch !== state.controlEpoch || result.controlReady !== true || !result.streamEpoch
                    || !/^(0|[1-9][0-9]*)$/u.test(String(result.historyGeneration)) || !/^(0|[1-9][0-9]*)$/u.test(String(result.historyResolvedSourceSeq))
                    || BigInt(result.historyGeneration) < BigInt(session.historyGeneration)
                    || BigInt(result.historyResolvedSourceSeq) < BigInt(session.resolvedSourceSeq)
                    || BigInt(result.historyResolvedSourceSeq) > BigInt(metadata.sourceSeq)) throw new Error('REMOTE_HISTORY_STATE_INVALID');
                }, () => this.recoveryDependencyEpoch(context))
              : await this.deps.request(`/sync/state?${query}`, 'GET', undefined, 3);
          } catch (error) { if (this.current(context)) stateRecovery.record(stateIdentity, error); throw error; }
          if (!this.current(context)) return;
          const after = String(server.historyResolvedSourceSeq);
          if (!/^(0|[1-9][0-9]*)$/u.test(after) || !server.streamEpoch) throw new Error('REMOTE_HISTORY_STATE_INVALID');
          if (BigInt(after) >= BigInt(metadata.sourceSeq)) { this.deferHistory(key, Date.now() + 30 * 60_000); continue; }
          // At most 64 archived events / 512 KiB enter one attempt; unknown events stop only history.
          const rows = history.legacySourcePage(historyContext,after,metadata.sourceSeq,64);
          if (!rows.length) throw new Error('REMOTE_HISTORY_SOURCE_EVIDENCE_MISSING');
          const events = recoveryEvents(rows,after);
          const refreshKey = `${context.scope}:${state.localId}:history-refresh`;
          const refreshId = this.ledger.request(refreshKey)?.body.operationId || randomUUID();
          const recoveryId = `recovery_${payloadHash(refreshId).slice(0,32)}`, checkpointId = randomUUID();
          const original = history.operation(historyContext,recoveryId);
          if (original?.state === 'complete') {
            this.releaseHistoryPayload(context,original);
            this.historyRetry.delete(key); continue;
          }
          operation = await this.serialControl(context,async () => {
            const latest = this.ledger.session(context.scope,state.localId)!;
            this.checkpointRevision = { localId:state.localId,revision:String((this.deps.store.db.prepare('SELECT revision FROM remote_control_revisions WHERE session_id=?').get(state.localId) as { revision:number } | undefined)?.revision || 1) };
            // Resolve an older unknown fact receipt before sealing a newer baseline.
            if (this.ledger.pending(context.scope,'control',state.localId).some(item => item.pathname === '/control/facts/batches'))
              await this.facts(context,latest);
            const refresh = this.save(context,latest,refreshKey,'control','/sync/mode-activations',
              { operationId: refreshId },3,`/sync/mode-activations/${refreshId}`);
            const current = await this.send(context,refresh);
            this.assertCurrent(context);
            if (current.writerGeneration !== latest.writerGeneration || current.state !== 'active') throw new Error('REMOTE_RECOVERY_CONTROL_NOT_READY');
            const required = recoveryRequired(events);
            const checkpointState: AvailabilitySession = { ...latest, operationId: checkpointId,
              requiredRunIds: current.pendingRunIds || [],
              pendingCommandIds: current.pendingCommandIds || [], pendingApprovalIds: current.pendingApprovalIds || [], pendingQuestionIds: current.pendingQuestionIds || [],
              pendingRunIds: [...new Set([...(current.pendingRunIds || []), ...(current.pendingCommands || [])
                .filter((command: any) => command.runId && !(command.status === 'accepted' && command.claimId == null)).map((command: any) => command.runId)])] as string[] };
            const snapshot = availabilityControlSnapshot(this.deps.store,state.localId,
              [...new Set([...checkpointState.pendingRunIds,...required.runIds])],true,
              { approvalIds: [...new Set([...checkpointState.pendingApprovalIds!,...required.approvalIds])],
                questionIds: [...new Set([...checkpointState.pendingQuestionIds!,...required.questionIds])],deletedMessageIds: required.deletedMessageIds });
            this.assertDeclaredRuns(checkpointState, snapshot);
            this.checkpointRevision = { localId:state.localId,revision:snapshot.revision };
            const through = String(BigInt(snapshot.revision) > BigInt(latest.factSeq) ? BigInt(snapshot.revision) : BigInt(latest.factSeq));
            const sourceManifest = recoverySourceManifest(events,snapshot,through), frozen = events.at(-1)!.sourceSeq;
            const extra = { sourceManifestHash: payloadHash(sourceManifest), frozenThroughSourceSeq: frozen, expectedResolvedSourceSeq: after };
            // Persist both original business intents before the first checkpoint or recovery write.
            const intent = history.sealOperation({ id: recoveryId,context: historyContext,kind: 'recovery',request: {
              checkpointState, snapshot, extra,
              begin: { ...this.body(context,latest), recoveryId, recoveryMode: 'merge_recent',policyVersion: '1',streamEpoch: server.streamEpoch,
                expectedHistoryGeneration: String(server.historyGeneration),expectedResolvedSourceSeq: after,frozenThroughSourceSeq: frozen,
                sealedLocalRevision: checkpointId,controlCheckpointReceiptId: checkpointId,sourceManifest,objects: [] },
            } });
            this.ledger.complete(refresh.key);
            await this.bootstrap(context,checkpointState,{ snapshot,extra });
            return intent;
          });
        } else await this.serialControl(context,async () => {
          const checkpointState = operation!.request.checkpointState as AvailabilitySession;
          this.checkpointRevision = { localId:state.localId,revision:String((this.deps.store.db.prepare('SELECT revision FROM remote_control_revisions WHERE session_id=?').get(state.localId) as { revision:number } | undefined)?.revision || 1) };
          if (!this.ledger.db.prepare('SELECT 1 FROM availability_receipts WHERE operation_id=?').get(checkpointState.operationId))
            await this.bootstrap(context,checkpointState,{ snapshot: operation!.request.snapshot as ControlSnapshot,extra: operation!.request.extra as Record<string,unknown> });
        });
        await this.recoverHistory(context,operation);
        this.assertCurrent(context);
        this.releaseHistoryPayload(context,history.operation(historyContext,operation.id)!);
        this.historyRetry.delete(key);
        this.historyRateLimitCounts.delete(`${context.scope}:history`);
      } catch (error) {
        if (!this.current(context)) return;
        const status = (error as { httpStatus?: number }).httpStatus;
        const terminal = (error as { bootstrapReceipt?: Record<string, any> }).bootstrapReceipt;
        const checkpoint = operation?.request.checkpointState as AvailabilitySession | undefined;
        if (operation && error instanceof Error && error.message === SEALED_HISTORY_RUN_MISSING) {
          // No bootstrap request has been sent for this checkpoint. Fence the persisted recovery
          // before allowing history to capture a fresh intent under a new operation ID.
          try { await this.abortRecovery(context, operation); continue; } catch { /* Retry the same recovery on uncertainty. */ }
          if (!this.current(context)) return;
        }
        if (operation && checkpoint && terminal && ['aborted', 'expired', 'superseded'].includes(terminal.state)
          && terminal.operationId === checkpoint.operationId && terminal.sessionId === operation.context.sessionId
          && (terminal.writerGeneration === undefined || terminal.writerGeneration === operation.context.writerGeneration)) {
          try { await this.abortRecovery(context,operation); } catch { /* Unknown abort stays durable for reconciliation. */ }
          if (!this.current(context)) return;
        }
        telemetry.emit(operation ? SyncTelemetry.Event.HistoryDeferred : SyncTelemetry.Event.Stage, { operationId: operation?.id,
          publicationKind: SyncTelemetry.Kind.History, phase: SyncTelemetry.Stage.HistoryRecovery, businessStatus: 'pending',
          stage: SyncTelemetry.Stage.HistoryRecovery, outcome: SyncTelemetry.Outcome.Deferred,
          reason: SyncTelemetry.Reason.RequestFailed });
        // No service readiness/WS flag is changed by a history-only failure.
        remoteDiagnosticLog('remote.history.deferred', { localSessionId: row.local_id, lane: 'history', error, reason: 'REQUEST_FAILED' }, 'warn');
        if (error instanceof SyntaxError || (error instanceof Error && /REMOTE_(RECOVERY|HISTORY)_.*(EVIDENCE|UNCOVERED|CONFLICT|MISSING|INVALID)/u.test(error.message)))
          this.ledger.objectFault(context.scope,row.local_id,'history-recovery',payloadHash(remoteSyncErrorMetadata(error)));
        const retryAfterMs = retryAfterHint(error);
        if (status === 429) {
          const scopeKey = `${context.scope}:history`;
          const count = (this.historyRateLimitCounts.get(scopeKey) || 0) + 1;
          if (this.historyRateLimitCounts.size >= 128 && !this.historyRateLimitCounts.has(scopeKey)) {
            this.historyRateLimitCounts.delete(this.historyRateLimitCounts.keys().next().value!);
          }
          this.historyRateLimitCounts.set(scopeKey, count);
          const scopeDelay = Math.max(historyRateLimitBackoff[Math.min(count - 1, historyRateLimitBackoff.length - 1)], retryAfterMs);
          this.deferHistory(key, Date.now() + Math.max(60_000, scopeDelay));
          this.deferHistory(scopeKey, Date.now() + scopeDelay);
          return;
        }
        this.deferHistory(key,Date.now() + Math.max(recoveryFailure(error) ? 30_000 : status === 400 || status === 409 ? 30 * 60_000 : 60_000,retryAfterMs));
      }
    }
  }
  private async abortRecovery(context: AvailabilityContext, operation: HistoryOperation): Promise<void> {
    await this.serialControl(context,async () => {
      const state = operation.request.checkpointState as AvailabilitySession;
      const begin = this.ledger.request(`${state.operationId}:begin`);
      if (begin && !this.ledger.db.prepare('SELECT 1 FROM availability_receipts WHERE operation_id=?').get(state.operationId)) {
        const { mode: _mode,connectionGeneration: _generation,...business } = begin.body;
        const abort = this.save(context,state,`${state.operationId}:abort`,'control',`/control/bootstrap/${state.operationId}/abort`,
          { controlEpoch: state.controlEpoch,beginRequestHash: payloadHash(business) },1,null);
        const receipt = await this.send(context,abort);
        this.assertCurrent(context);
        if (receipt.state === 'committed') await this.bootstrap(context,state);
        else if (['aborted','expired','superseded'].includes(receipt.state)) this.ledger.archiveBootstrap(context.scope,state.localId,state.operationId,receipt);
        else throw new Error('REMOTE_HISTORY_CHECKPOINT_ABORT_UNKNOWN');
      }
      const request = operation.request.begin as Record<string,unknown>;
      const { mode: _mode,connectionGeneration: _generation,...business } = request;
      const result = await this.deps.request(`/sync/recoveries/${operation.id}/abort`,'POST',
        { ...this.body(context,state),connectionGeneration: context.generation,beginRequestHash: payloadHash(business) },3,this.checkpointTimeout());
      if (!this.current(context)) throw new Error('REMOTE_AVAILABILITY_CONTEXT_CHANGED');
      if (result.recoveryId !== operation.id || !['aborted','expired','committed'].includes(result.state)) throw new Error('REMOTE_HISTORY_ABORT_UNKNOWN');
      const previous = this.deps.store.history.session(operation.context)!;
      this.deps.store.history.completeOperation(operation.context,operation.id,result,result.state === 'committed'
        ? { historyGeneration: result.historyGeneration,resolvedSourceSeq: result.resolvedSourceSeq }
        : { historyGeneration: previous.historyGeneration,resolvedSourceSeq: previous.resolvedSourceSeq });
    });
  }
  private checkpointTimeout(): number | undefined {
    const deadline = this.checkpointDeadline;
    return deadline ? Math.max(1,deadline-Date.now()) : undefined;
  }
  private checkpointGuard(): void {
    if (!this.checkpointDeadline) return;
    const revision = this.checkpointRevision;
    const current = revision && this.deps.store.db.prepare('SELECT revision FROM remote_control_revisions WHERE session_id=?').get(revision.localId) as { revision: number } | null;
    if (Date.now() >= this.checkpointDeadline || revision && String(current?.revision || 1) !== revision.revision)
      throw new Error('REMOTE_HISTORY_CHECKPOINT_YIELDED');
  }
  private async serialControl<T>(context: AvailabilityContext, action: () => Promise<T>): Promise<T> {
    context = this.capture(context);
    while (this.controlSlot) { await this.controlSlot; this.assertCurrent(context); }
    this.assertCurrent(context);
    this.checkpointDeadline = Date.now() + 3000;
    const operation = action(), lock = operation.then(() => {},() => {});
    this.controlWork = lock; this.controlSlot = lock;
    try { const result = await operation; this.assertCurrent(context); return result; } finally {
      if (this.controlWork === lock) this.controlWork = null;
      if (this.controlSlot === lock) { this.controlSlot = null; this.checkpointDeadline = 0; this.checkpointRevision = null; }
    }
  }
  private releaseHistoryPayload(context: AvailabilityContext, operation: HistoryOperation): void {
    if (operation.state !== 'complete') return;
    const refreshKey = `${context.scope}:${operation.context.localId}:history-refresh`;
    const checkpoint = operation.request.checkpointState as { operationId?: string } | undefined;
    if (!checkpoint?.operationId) return;
    // The checkpoint's actual terminal receipt, not an inferred ACK, releases the bulky local snapshot.
    const terminal = this.ledger.db.prepare('SELECT result FROM availability_receipts WHERE operation_id=?').get(checkpoint.operationId) as { result: string } | undefined;
    if (!terminal || !['committed','aborted','expired','superseded'].includes(String(JSON.parse(terminal.result).state))) return;
    this.ledger.db.transaction(() => {
      const refresh = this.ledger.request(refreshKey);
      if (refresh && `recovery_${payloadHash(refresh.body.operationId).slice(0,32)}` === operation.id) this.ledger.complete(refreshKey);
    })();
    if (this.ledger.db.prepare('SELECT 1 FROM availability_requests WHERE key GLOB ? LIMIT 1').get(`${checkpoint.operationId}:*`)) return;
    // The two-ledger ordering is intentional: a crash here leaves full proof, never a dangling request.
    this.deps.store.history.compactCompletedOperation(operation.context,operation.id);
  }
  private async recoverHistory(context: AvailabilityContext, operation: HistoryOperation): Promise<void> {
    context = this.capture(context); this.assertCurrent(context);
    if (operation.state === 'complete') return;
    const state = this.ledger.session(context.scope, operation.context.localId);
    if (!state) throw new Error('REMOTE_AVAILABILITY_STATE_MISSING');
    const recovery = this.deps.store.history.autoRecovery(operation.context);
    const identity = this.recoveryIdentity(context, operation.context.localId, AvailabilityRecoveryLane.History,
      operation.id, operation.requestHash, state);
    let verified: Record<string, any> | undefined;
    if (recovery.has(identity)) {
      const current = (): boolean => this.recoveryCurrent(context, operation.context.localId, state)
        && this.deps.store.history.operation(operation.context, operation.id)?.requestHash === operation.requestHash;
      verified = await recovery.probe(identity, this.recoveryEvidence(context, AvailabilityRecoveryLane.History), this.deps.recoveryLimiter,
        current, () => this.deps.request(`/sync/recoveries/${operation.id}`, 'GET', undefined, 3), result => this.validateHistoryRecoveryReceipt(operation, result), () => this.recoveryDependencyEpoch(context));
    }
    try { await this.recoverHistoryImmutable(context, operation, verified); }
    catch (error) { if (this.current(context)) recovery.record(identity, error); throw error; }
  }
  private validateHistoryRecoveryReceipt(operation: HistoryOperation, receipt: Record<string, any>): void {
    const begin = operation.request.begin as Record<string, any>;
    const { mode: _mode, connectionGeneration: _generation, ...business } = begin;
    if (!receipt || receipt.recoveryId !== operation.id || receipt.sessionId !== operation.context.sessionId
      || receipt.requestHash !== payloadHash(business) || !['preparing', 'uploading', 'committed', 'expired', 'aborted'].includes(receipt.state))
      throw new Error('REMOTE_HISTORY_RECEIPT_INVALID');
    if (receipt.state === 'committed' && (receipt.streamEpoch !== begin.streamEpoch
      || receipt.resolvedSourceSeq !== begin.frozenThroughSourceSeq || receipt.controlCheckpointReceiptId !== begin.controlCheckpointReceiptId
      || !/^(0|[1-9][0-9]*)$/u.test(String(receipt.historyGeneration))
      || BigInt(receipt.historyGeneration) <= BigInt(begin.expectedHistoryGeneration))) throw new Error('REMOTE_HISTORY_RECEIPT_INVALID');
    if (['preparing', 'uploading'].includes(receipt.state) && (receipt.historyGeneration !== begin.expectedHistoryGeneration
      || receipt.resolvedSourceSeq !== begin.expectedResolvedSourceSeq)) throw new Error('REMOTE_HISTORY_RECEIPT_INVALID');
  }
  private async recoverHistoryImmutable(context: AvailabilityContext, operation: HistoryOperation, verified?: Record<string, any>): Promise<void> {
    context = this.capture(context); this.assertCurrent(context);
    if (operation.state === 'complete') return;
    const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
      deviceId: context.deviceId, localSessionId: operation.context.localId, sessionId: operation.context.sessionId,
      operationId: operation.id, operationKind: SyncTelemetry.Kind.History, lane: 'history' });
    const history = this.deps.store.history, begin = operation.request.begin as Record<string,any>;
    const state = this.ledger.session(context.scope,operation.context.localId)!;
    const prefix = `/sync/recoveries/${operation.id}`;
    let result: any = verified;
    try { if (!result) result = await this.deps.request(prefix,'GET',undefined,3); }
    catch (error) { if ((error as { httpStatus?: number }).httpStatus !== 404) throw error; }
    if (!this.current(context)) throw new Error('REMOTE_AVAILABILITY_CONTEXT_CHANGED');
    telemetry.emit(SyncTelemetry.Event.Reconciled, { stage: result ? SyncTelemetry.Stage.Reconcile : SyncTelemetry.Stage.Replay,
      outcome: SyncTelemetry.Outcome.Pending, reconcileTrigger: 'receipt_missing', receiptState: result?.state });
    if (this.backgroundBusy() && !['committed','aborted','expired'].includes(result?.state)) return;
    if (!result) result = await this.deps.request('/sync/recoveries','POST',{ ...begin,connectionGeneration: context.generation },3);
    if (!this.current(context)) throw new Error('REMOTE_AVAILABILITY_CONTEXT_CHANGED');
    if (['aborted','expired'].includes(result.state)) {
      const session = history.session(operation.context)!;
      history.completeOperation(operation.context,operation.id,result,{ historyGeneration: session.historyGeneration,resolvedSourceSeq: session.resolvedSourceSeq });
      return;
    }
    if (result.state !== 'committed') {
      if (this.backgroundBusy()) return;
      // Recent content already uses independent live publication. Empty merge preserves all healthy history and explicitly records the sealed gap.
      const objects: unknown[] = [], manifest = { parts: [{ partNo: 0,payloadHash: payloadHash(objects),bytes: 2,objectCount: 0 }],objectPlanHash: payloadHash(objects) };
      const manifestHash = payloadHash(manifest), common = { ...this.body(context,state),connectionGeneration: context.generation };
      await this.deps.request(`${prefix}/parts/0`,'PUT',{ ...common,objects,manifest,manifestHash },3);
      if (!this.current(context)) throw new Error('REMOTE_AVAILABILITY_CONTEXT_CHANGED');
      if (this.backgroundBusy()) return;
      result = await this.deps.request(`${prefix}/commit`,'POST',{ ...common,manifestHash },3);
    }
    if (!this.current(context)) throw new Error('REMOTE_AVAILABILITY_CONTEXT_CHANGED');
    if (result.state !== 'committed' || result.recoveryId !== operation.id || result.resolvedSourceSeq !== begin.frozenThroughSourceSeq)
      throw new Error('REMOTE_HISTORY_RECEIPT_INVALID');
    history.completeOperation(operation.context,operation.id,result,{ historyGeneration: result.historyGeneration,resolvedSourceSeq: result.resolvedSourceSeq });
    this.ledger.recordProgress(context.scope, operation.context.localId, 'history');
  }
  /** Scan index headers, never all history or metadata, to backfill usage outside the live tail. */
  private taskCreditsCandidates(context: AvailabilityContext, localId: string): RecoveryCandidate[] {
    if (!this.deps.store.taskCreditsBackfillEnabled(localId)) return [];
    const key = `${context.scope}:${localId}`;
    const db = this.deps.store.db;
    return db.transaction(() => {
      // The existing session index also orders rowids. Starting from core messages
      // discovers pre-upgrade history that has no remote_live_revisions row yet.
      const rows = db.prepare(`SELECT m.row_id,m.id AS object_id,m.type,m.sequence,r.revision,r.deleted FROM
        (SELECT rowid AS row_id,id,type,sequence FROM cowork_messages WHERE session_id=? AND rowid>? ORDER BY rowid LIMIT 64) m
        LEFT JOIN remote_live_revisions r ON r.session_id=? AND r.object_id=m.id ORDER BY m.row_id`)
        .all(localId, this.taskCreditsCursors.get(key) || '0', localId) as Array<{ row_id: number; object_id: string; revision: number | null; deleted: number | null; type: string; sequence: number | null }>;
      if (this.taskCreditsCursors.size >= 1024 && !this.taskCreditsCursors.has(key)) this.taskCreditsCursors.delete(this.taskCreditsCursors.keys().next().value!);
      this.taskCreditsCursors.set(key, rows.length === 64 ? String(rows.at(-1)!.row_id) : '0');
      const candidates: RecoveryCandidate[] = [];
      for (const row of rows) {
        if (row.type !== 'user' || row.deleted) continue;
        if (row.revision === null) db.prepare('INSERT OR IGNORE INTO remote_live_revisions VALUES(?,?,1,0)').run(localId, row.object_id);
        candidates.push({ object_id: row.object_id, revision: row.revision ?? 1, kind: 'message', position: row.sequence || 0 });
      }
      return candidates;
    })();
  }

  private activeWriter(context: AvailabilityContext, state: AvailabilitySession): boolean {
    return this.recoveryCurrent(context, state.localId, state)
      && this.ledger.session(context.scope, state.localId)?.phase === 'active'
      && !shouldSuppressRemoteUpload(this.deps.store.db, state.localId);
  }
  private sourceMatches({ body, localId }: AvailabilityRequest): boolean {
    const source = this.deps.store.db.prepare(body.objectKind === 'message'
      ? 'SELECT revision FROM remote_live_revisions WHERE session_id=? AND object_id=? AND deleted=0'
      : 'SELECT revision FROM remote_live_tools WHERE session_id=? AND tool_id=?')
      .get(localId, body.objectId) as { revision: number } | undefined;
    return !!source && String(source.revision) === body.sourceObjectRevision;
  }
  private backgroundBusy(): boolean {
    return (this.deps.backgroundRetryAt?.() ?? 0) > Date.now();
  }
  private historyAllowed(context: AvailabilityContext): boolean {
    return (this.historyRetry.get(context.scope + ':coverage') ?? 0) <= Date.now();
  }

  private checkHistory(context: AvailabilityContext, visited: AvailabilitySession): void {
    if (!supportsHistory(context) || !this.historyAllowed(context)) return;
    // A busy network slot must not repeatedly skip the same session. The FIFO carries identities only.
    if (this.coverageQueue.size < 2048) this.coverageQueue.add(visited.localId);
    if (this.coverageWork) return;
    const localId = this.coverageQueue.values().next().value;
    if (!localId) return;
    this.coverageQueue.delete(localId);
    const state = localId === visited.localId ? visited : this.ledger.session(context.scope, localId);
    const key = context.scope + ':coverage:' + localId;
    if (!state || !this.eligible(key) || !this.activeWriter(context, state) || this.liveWait.deleting(state)) return;
    const check = this.coverage.next(this.deps.store.db, state, this.body(context, state));
    if (!check) return;
    const work = this.deps.request(HistoryProtocol.Check, 'POST', { ...check.body, connectionGeneration: context.generation }, 3, 6000)
      .then(result => {
        if (!this.activeWriter(context, state)) return;
        const matches = check.accept(result);
        if (matches?.length) this.deps.store.db.transaction(() => {
          for (const row of matches) recordAvailabilityObjectHealth(this.deps.store, state.scope, state.localId,
            row.kind + ':' + row.object_id, String(row.revision), row.outcome);
        })();
        this.failures.delete(key);
        if (result.state === HistoryStatus.Checking || result.state === HistoryStatus.Partial || result.state === HistoryStatus.Restart)
          this.rescheduleSoon(LIVE_BACKLOG_RESCHEDULE_MS);
      }).catch(error => this.fail(key, error, context, state.localId, 'history'))
      .finally(() => {
        if (this.coverageWork === work) this.coverageWork = null;
        if (this.coverageQueue.size && this.current(context)) this.rescheduleSoon(LIVE_BACKLOG_RESCHEDULE_MS);
      });
    this.coverageWork = work;
  }

  private async live(context: AvailabilityContext, budget = new AvailabilityTurn()): Promise<void> {
    context = this.capture(context);
    if (!this.current(context)) return;
    if (!this.eligible(`${context.scope}:live`)) return;
    const epoch = this.timerEpoch, current = (): boolean => epoch === this.timerEpoch && this.current(context);
    const initialPause = budget.pause();
    if (initialPause) { await initialPause; if (!this.current(context)) return; }
    // A cooperative turn can interleave a deletion, admission change or writer replacement.
    const resumed = (row: CoreRemoteBinding, state: AvailabilitySession): boolean => {
      if (!this.bindingCurrent(context, row) || this.deps.store.isSyncClosed(row.local_id)
        || this.deps.store.get(`${AvailabilityDeletion.Prefix}${row.local_id}`)) return false;
      if (this.deps.store.hasStateKey(`${RemoteDeletion.Fence}${row.local_id}`)) return false;
      const next = this.ledger.session(context.scope, row.local_id);
      return next?.phase === 'active' && next.sessionId === state.sessionId && next.sessionId === row.session_id
        && next.writerGeneration === state.writerGeneration && next.controlEpoch === state.controlEpoch;
    };
    let sent = 0, encoded = 0, hasBacklog = false, waitingForEncoder = false;
    sessions: for (const row of this.candidates(context, AvailabilityRecoveryLane.Live, budget)) {
      const pause = budget.pause();
      if (pause) await pause;
      if (!current()) return;
      if (!this.admitCandidate(context, row, AvailabilityRecoveryLane.Live)) {
        budget.charge();
        continue;
      }
      const afterAdmission = budget.afterRead();
      if (afterAdmission) {
        await afterAdmission;
        if (!current()) return;
        if (!this.admitCandidate(context, row, AvailabilityRecoveryLane.Live)) continue;
      }
      if (this.deps.store.hasStateKey(`${AvailabilityDeletion.Prefix}${row.local_id}`)) continue;
      if (!current()) return;
      if (sent >= LIVE_MAX_SENT_PER_TURN || encoded >= LIVE_MAX_ENCODED_PER_TURN) { hasBacklog = true; break; }
      const taskKey = `${context.scope}:live:${row.local_id}`;
      const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
        deviceId: context.deviceId, localSessionId: row.local_id, sessionId: row.session_id, lane: 'live',
        operationKind: SyncTelemetry.Kind.Live });
      if (!this.eligible(taskKey)) continue;
      try {
        if (this.deps.store.hasStateKey(`${RemoteDeletion.Fence}${row.local_id}`)) continue;
        const state = this.ledger.session(context.scope, row.local_id);
        if (!state || state.phase !== 'active' || state.sessionId !== row.session_id) {
          telemetry.emit(SyncTelemetry.Event.Stage, { stage: SyncTelemetry.Stage.ProjectionQueue,
            outcome: SyncTelemetry.Outcome.Skipped, reason: SyncTelemetry.Reason.Guard });
          continue;
        }
        if (this.liveWait.deleting(state)) continue;
        const rowStart = sent;
        const busy = this.backgroundBusy();
        const tail = busy ? '' : this.idle.tail(context, this.deps.store, state);
        const finalizing = busy ? [] : this.finalizations.candidates(this.deps.store.db, this.ledger, state);
        const recent = tail === '' ? [] : recentLiveCandidates(this.deps.store.db, row.local_id);
        const afterRead = budget.pause();
        if (afterRead) {
          await afterRead;
          if (!current()) return;
          if (!resumed(row, state)) continue;
        }
        // Account for actual visits, not global ticks. Even page counts must not starve the second page.
        const paused = busy || historyDiscoveryPaused(context);
        const visit = this.backfill.turn(state, !paused), recoveryFirst = !busy && visit % 2 === 0, annotationFirst = visit % 4 === 0;
        let history: RecoveryCandidate[] = [];
        const backgroundKey = context.scope + ':discovery:' + row.local_id;
        if (!paused && !startupHistoryDeferred() && this.eligible(backgroundKey)) try {
          history = this.backfill.candidates(this.deps.store.db, state, supportsHistory(context), historyRepairPaused(context));
          this.failures.delete(backgroundKey);
          this.checkHistory(context, state);
        } catch (error) { this.fail(backgroundKey, error, context, row.local_id, 'history'); }
        const faults = recoveryFirst ? this.liveRecovery.candidates(this.deps.store.db, context.scope, row.local_id) : [];
        const annotations = recoveryFirst && context.publicationResolutionSupported === true
          ? annotationRepairCandidates(this.deps.store.db, this.ledger, context.scope, row.local_id, state.writerGeneration) : [];
        const credits = recoveryFirst ? this.taskCreditsCandidates(context, row.local_id) : [];
        const recovery = annotationFirst && visit !== 4 ? [...credits, ...annotations, ...faults] : [...faults, ...annotations, ...credits];
        // Give current work and old faults a turn each; neither an archived fault nor a busy tail can starve the other.
        const merged: RecoveryCandidate[] = [...finalizing];
        for (let index = 0; index < Math.max(recent.length, recovery.length); index++) {
          if (recovery[index]) merged.push(recovery[index]);
          if (recent[index]) merged.push(recent[index]);
        }
        const unique = new Map<string, RecoveryCandidate>();
        for (const candidate of merged) {
          const key = `${candidate.kind}:${candidate.object_id}`, previous = unique.get(key);
          unique.set(key, { ...candidate, ...(previous?.repair || candidate.repair ? { repair: true } : {}),
            ...(previous?.annotationCheck || candidate.annotationCheck ? { annotationCheck: true } : {}) });
        }
        const unseen = history.filter(item => {
          const key = item.kind + ':' + item.object_id, hot = unique.get(key);
          if (hot && (item.historyDigest || item.inventoryOnly
            && this.ledger.object(context.scope, state.localId, key)?.sourceRevision === String(item.revision))) {
            unique.set(key, { ...hot, ...item });
          }
          return !hot;
        });
        const historyFirst = visit % 4 === 2 || (visit === 1 && this.browsing?.localId === state.localId && this.browsing.until > Date.now());
        const candidates = historyFirst ? [...unseen, ...unique.values()] : [...unique.values(), ...unseen];
        // A fast answer can already exist on the first visit. Publish the new
        // turn's question before its output, even if the question is pending.
        // An old, already visible input being revised need not delay streaming.
        const input = recent.find(item => item.input);
        const first = input && !this.ledger.object(context.scope, row.local_id, `message:${input.object_id}`)
          && !this.ledger.hasObjectFault(context.scope, row.local_id, `message:${input.object_id}`) ? input : null;
        if (first) {
          const index = candidates.findIndex(item => item.kind === first.kind && item.object_id === first.object_id);
          if (index > 0) candidates.unshift(...candidates.splice(index, 1));
        }
        // Corrupt body bytes cannot hide the original operation or let a newer version bypass it.
        const page = this.ledger.scanPending(context.scope, 'live', row.local_id, this.pendingCursors.get(taskKey));
        if (page.nextCursor) budget.busy = true;
        if (!page.rows.length && !candidates.length) budget.charge();
        // A successful task scan clears only its earlier read/admission failure.
        // Object publication and any later fault-persistence failure keep their own evidence.
        this.failures.delete(taskKey);
        if (page.nextCursor) this.pendingCursors.set(taskKey, page.nextCursor); else this.pendingCursors.delete(taskKey);
        for (const item of page.rows) {
          if (!current()) break;
          // An unknown operation owns its ID, not all future opportunities for this session.
          if (visit % 4 === 2 && history.length) { hasBacklog = true; break; }
          if (sent > rowStart || sent >= LIVE_MAX_SENT_PER_TURN) { hasBacklog = true; break; }
          const pause = budget.pause();
          if (pause) {
            await pause;
            if (!current()) return;
            if (!resumed(row, state)) continue sessions;
          }
          budget.charge();
          if (item.state === AvailabilityReadState.Corrupt) {
            if (!this.backgroundBusy() && context.publicationResolutionSupported && this.eligible(item.key)) {
              sent++;
              try { await this.resolveLive(context, state, item.key); if (current()) this.failures.delete(item.key); }
              catch (error) { if (current()) this.fail(item.key, error, context, row.local_id, 'live'); }
            }
            telemetry.emit(SyncTelemetry.Event.Quarantined, { operationId: item.key, objectId: item.objectId,
              stage: SyncTelemetry.Stage.Reconcile, phase: SyncTelemetry.Stage.Reconcile, outcome: SyncTelemetry.Outcome.Blocked, failureScope: 'object',
              reason: SyncTelemetry.Reason.RecordInvalid });
            remoteDiagnosticLog('remote.record.quarantined', { localSessionId: row.local_id, operationId: item.key,
              objectId: item.objectId, lane: 'live', reason: item.reason }, 'warn');
            continue;
          }
          const request = item.value, key = `${taskKey}:${request.body.objectKind}:${request.body.objectId}`;
          if (!this.eligible(key) || !this.eligible(request.key) || request.historyRepair && !this.historyAllowed(context)) continue;
          if (this.backgroundBusy()) {
            if (this.liveWait.blocked(state, request, historyRepairPaused(context))) {
              this.liveWait.shareRunWait(state, request);
              continue;
            }
            if (request.attempted && request.lookup && (this.deferredLookups.get(request.key) ?? 0) <= Date.now()) {
              sent++;
              try { await this.publishLive(context, request); }
              catch (error) { if (current()) this.fail(key, error, context, row.local_id, 'live'); }
            }
            continue;
          }
          if (request.body.expectedProjectionRevision !== undefined && !this.sourceMatches(request)) {
            if (!this.activeWriter(context, state) || request.body.writerGeneration !== state.writerGeneration
              || request.body.sessionId !== state.sessionId) continue;
            if (!request.attempted) {
              this.ledger.db.transaction(() => {
                this.ledger.confirmStep(request, { neverAttempted: true, publicationId: request.key, originalBodyHash: payloadHash(request.body) });
                this.ledger.complete(request.key, false);
              })();
            } else if (context.publicationResolutionSupported) {
              sent++;
              try { await this.resolveLive(context, state, request.key); }
              catch (error) { if (current()) this.fail(key, error, context, row.local_id, 'history'); }
            }
            continue;
          }
          const { payload, payloadHash: sealedHash } = request.body;
          // An older writer hashed lower-case JSON control escapes. Retire its immutable
          // operation before rebuilding from the current source, even after a restart.
          const legacyHash = payload && typeof sealedHash === 'string'
            && sealedHash !== serverPayloadHash(payload) && sealedHash === payloadHash(payload);
          const staleRun = this.staleLiveRunRequest(row.local_id, request);
          const rebuild = unsafePublication(request) || legacyHash || staleRun;
          if (rebuild && !request.attempted) {
            if (!this.recoveryCurrent(context, state.localId, state)) continue;
            this.queueLiveReplacement(context, state, request, () => {
              const original = this.ledger.request(request.key);
              if (!original || original.attempted || payloadHash(original) !== payloadHash(request)) throw new Error('REMOTE_LIVE_RESOLUTION_IDENTITY_INVALID');
              this.ledger.confirmStep(original, { neverAttempted: true, publicationId: original.key, originalBodyHash: payloadHash(original.body) });
              this.ledger.complete(original.key, false);
            });
            continue;
          }
          if ((rebuild || request.body.payload?.modelLabel !== undefined && !context.replyModelLabelSupported) && !context.publicationResolutionSupported) continue;
          if (!rebuild && this.liveWait.blocked(state, request, historyRepairPaused(context))) {
            this.liveWait.shareRunWait(state, request);
            continue;
          }
          sent++;
          try {
            if (rebuild) await this.resolveLive(context, state, request.key, request);
            else if (request.body.payload?.modelLabel !== undefined && !context.replyModelLabelSupported) await this.resolveLive(context, state, request.key);
            else if (context.publicationResolutionSupported && (
              (context.taskCreditsSupported === false && hasTaskCreditsSnapshot(request.body))
              || (context.turnDetailsSupported === false && request.body.payload?.turnUsage?.details !== undefined)
            )) await this.resolveLive(context, state, request.key);
            else await this.publishLive(context, request);
            if (current()) { this.failures.delete(key); this.failures.delete(request.key); }
          } catch (error) { if (current()) this.fail(key, error, context, row.local_id, request.historyRepair ? 'history' : 'live'); }
        }
        let unchanged = 0;
        const health = new AvailabilityHealthBatch(this.deps.store);
        const pendingSent = sent - rowStart;
        const batch: AvailabilityRequest[] = [];
        let batchBytes = Buffer.byteLength(stableJson({ ...this.body(context, state), connectionGeneration: context.generation, publications: [] }));
        const batchKey = taskKey + ':historyBatch';
        for (const candidate of candidates) {
          if (this.backgroundBusy()) break;
          if (first && candidate.position > first.position && !candidate.history && !candidate.repair) continue;
          if (candidate.history && (!this.historyAllowed(context) || historyRepairPaused(context) && !candidate.inventoryOnly)
            || batch.length && !candidate.historyDigest) continue;
          if (batch.length >= 3) { hasBacklog = true; break; }
          if (!current()) break;
          if (pendingSent > 0 || sent - rowStart >= LIVE_MAX_SENT_PER_SESSION || sent >= LIVE_MAX_SENT_PER_TURN || encoded >= LIVE_MAX_ENCODED_PER_TURN) {
            hasBacklog = true;
            break;
          }
          const pause = budget.pause();
          if (pause) {
            health.flush();
            await pause;
            if (!current()) return;
            if (!resumed(row, state)) continue sessions;
          }
          budget.charge();
          const objectKey = `${candidate.kind}:${candidate.object_id}`, key = `${taskKey}:${objectKey}`;
          let fingerprint = payloadHash({ kind: candidate.kind, objectId: candidate.object_id, revision: String(candidate.revision) });
          let encoding = false;
          try {
            if (candidate.kind === 'message') {
              const revision = ensureDesktopInputJobs(this.deps.store, row.local_id, candidate.object_id);
              if (revision !== null) {
                candidate.revision = revision;
                fingerprint = payloadHash({ kind: candidate.kind, objectId: candidate.object_id, revision: String(revision) });
              }
            }
            if (!this.eligible(key) || !this.liveRecovery.canAttempt(context.scope, row.local_id, objectKey, fingerprint)) continue;
            // A streaming edit can arrive during the previous encode's one-second throttle.
            if ((this.liveScan.get(key) || 0) > Date.now()) {
              budget.busy = true;
              if (budget.priority === row.local_id
                && this.ledger.object(context.scope, row.local_id, objectKey)?.sourceRevision !== String(candidate.revision)) {
                this.priority.remember(row.local_id);
                hasBacklog = true;
              }
              continue;
            }
            const acknowledged = this.ledger.object(context.scope, row.local_id, objectKey);
            const sameSource = acknowledged?.sourceRevision === String(candidate.revision);
            const protectHot = !sameSource && !candidate.history && supportsHistory(context);
            if (protectHot && this.backfill.owns(state, candidate)) continue;
            const repairableMessage = sameSource && candidate.kind === 'message' && context.publicationResolutionSupported === true
              && (acknowledged.result.state === 'accepted' || acknowledged.result.state === 'superseded' && acknowledged.result.reason === 'ALREADY_REPRESENTED')
              && /^[1-9][0-9]*$/u.test(String(acknowledged.result.projectionRevision));
            let repairModelLabel = repairableMessage && (acknowledged.result.replyModelDisplayVersion !== ReplyModelDisplayVersion
              || context.replyModelLabelSupported === true && acknowledged.result.replyModelLabelChecked !== true);
            let repairAnnotation = repairableMessage && candidate.annotationCheck === true
              && acknowledged.result.annotationDisplayVersion !== RemoteAnnotationDisplayVersion;
            const repairTool = sameSource && candidate.kind === 'tool' && candidate.repair === true
              && context.publicationResolutionSupported === true
              && (acknowledged.result.state === 'accepted' || acknowledged.result.state === 'superseded' && acknowledged.result.reason === 'ALREADY_REPRESENTED')
              && /^[1-9][0-9]*$/u.test(String(acknowledged.result.projectionRevision));
            const fault = this.ledger.hasObjectFault(context.scope, row.local_id, objectKey);
            const retryRejected = sameSource && acknowledged.result.state === 'rejected' && fault;
            if (sameSource && !candidate.inventoryOnly && !candidate.historyDigest && !repairModelLabel && !repairAnnotation && !repairTool && !retryRejected) {
              const representation = acknowledged.result.representation
                || (acknowledged.result.state === 'local_only' ? 'local_only' : 'unknown');
              recordAvailabilityObjectHealth(this.deps.store, context.scope, row.local_id, objectKey, String(candidate.revision), representation, health);
              unchanged++;
              continue;
            }
            if (this.ledger.hasPendingObject(context.scope, row.local_id, candidate.kind, candidate.object_id)) continue;
            health.flush();
            // A cold process must not consume an upgrade retry or turn a pending
            // object into local_only. Re-read the latest candidate once ready.
            if (!this.encoder.ensureReady(this.deps.store.db, () => { if (current()) this.rescheduleSoon(0); })) {
              this.priority.remember(row.local_id);
              waitingForEncoder = true;
              break;
            }
            const recoveryPublication = protectHot || candidate.history || candidate.repair || repairAnnotation || !!fault;
            if (!this.liveRecovery.claim(context.scope, row.local_id, objectKey, fingerprint)) continue;
            encoding = true; encoded++;
            const projection = await this.encoder.project(this.deps.store.db, { database: this.deps.store.db.name, modelPresetNames: replyModelPresetNames(), annotationLanguage: getLanguage(),
              localId: row.local_id, sessionId: row.session_id, deviceId: context.deviceId, owner: context.owner,
              environment: context.environment, taskCreditsSupported: context.taskCreditsSupported, turnDetailsSupported: context.turnDetailsSupported, replyModelLabelSupported: context.replyModelLabelSupported, objectId: candidate.object_id, objectKind: candidate.kind, revision: String(candidate.revision) },
              () => current() && resumed(row, state));
            encoding = false;
            if (!current()) return;
            if (projection?.encodingStats) remoteDiagnosticLog('remote.record.probe', { localSessionId: row.local_id,
              objectId: candidate.object_id, revision: String(candidate.revision), lane: 'live',
              encoderVersion: RemoteLiveEncoderVersion, ...projection.encodingStats });
            if (!resumed(row, state)) continue sessions;
            const source = candidate.kind === 'message'
              ? this.deps.store.db.prepare('SELECT revision FROM remote_live_revisions WHERE session_id=? AND object_id=? AND deleted=0').get(row.local_id, candidate.object_id)
              : this.deps.store.db.prepare('SELECT revision FROM remote_live_tools WHERE session_id=? AND tool_id=?').get(row.local_id, candidate.object_id);
            if (!source || (source as { revision: number }).revision !== candidate.revision) {
              if (source) this.wake(row.local_id);
              continue;
            }
            if (projection?.toolSource) {
              if (candidate.kind !== 'message' || projection.toolSource.messageId !== candidate.object_id
                || projection.toolSource.sourceRevision !== String(candidate.revision)) throw new Error('REMOTE_LIVE_ENCODER_CONTEXT_CHANGED');
              this.liveRecovery.recordToolSource(this.deps.store.db, context.scope, row.local_id, projection.toolSource, {
                queueRefresh: !candidate.inventoryOnly && !candidate.history,
              });
            }
            if (this.liveScan.size >= 1024) this.liveScan.delete(this.liveScan.keys().next().value!);
            this.liveScan.set(key, Date.now() + 1000);
            if (repairModelLabel && (!projection?.resolvedModelLabel
              || (projection.payload.modelLabel ?? projection.payload.inputModel?.displayName) !== projection.resolvedModelLabel)) {
              this.ledger.markReplyModelDisplayChecked(context.scope, row.local_id, objectKey, String(candidate.revision), context.replyModelLabelSupported === true);
              repairModelLabel = false;
            }
            // A model-display inspection may discover annotations after an old pending request completes.
            // Reuse that bounded encoding rather than delaying a known repair behind the scan throttle.
            if (repairableMessage && projection?.hasAnnotationText
              && acknowledged.result.annotationDisplayVersion !== RemoteAnnotationDisplayVersion) repairAnnotation = true;
            if (repairAnnotation && !projection?.hasAnnotationText) {
              this.ledger.markAnnotationDisplayChecked(context.scope, row.local_id, objectKey, String(candidate.revision));
              repairAnnotation = false;
            }
            if (candidate.inventoryOnly && projection && !repairModelLabel && !repairAnnotation && !repairTool) {
              this.backfill.finish(state, candidate.kind, candidate.object_id, String(candidate.revision),
                projection.representation, projection.payloadHash);
              this.liveScan.delete(key);
              hasBacklog = true;
              continue;
            }
            if (candidate.historyDigest && projection && projection.payloadHash !== candidate.historyDigest) {
              // The bytes we compared are no longer the bytes we would send. Start with a new descriptor.
              this.backfill.finish(state, candidate.kind, candidate.object_id, String(candidate.revision),
                projection.representation, projection.payloadHash);
              continue;
            }
            if (sameSource && !candidate.inventoryOnly && !candidate.historyDigest && !repairModelLabel && !repairAnnotation && !repairTool && !retryRejected) continue;
            if (!projection) {
              this.ledger.skipObject(context.scope, row.local_id, objectKey, String(candidate.revision));
              recordAvailabilityObjectHealth(this.deps.store, context.scope, row.local_id, objectKey, String(candidate.revision), 'local_only');
              this.failures.delete(key);
              telemetry.emit(SyncTelemetry.Event.Stage, { stage: SyncTelemetry.Stage.Projection, outcome: SyncTelemetry.Outcome.Skipped,
                objectId: candidate.object_id, objectRevision: String(candidate.revision), reason: SyncTelemetry.Reason.LocalOnly });
              continue;
            }
            telemetry.emit(SyncTelemetry.Event.Stage, { stage: SyncTelemetry.Stage.Projection,
              outcome: SyncTelemetry.Outcome.Completed,
              objectId: candidate.object_id, objectRevision: String(candidate.revision), representation: projection.representation,
              contentUnavailableReason: projection.payload.contentUnavailableReason });
            const publicationId = randomUUID();
            // Encoder evidence and the format marker remain local. A same-source change uses the server's CAS repair.
            const { hasAnnotationText: _hasAnnotationText, resolvedModelLabel: _resolvedModelLabel, toolSource: _toolSource, encodingStats: _encodingStats, ...wireProjection } = projection;
            const draftRequest: AvailabilityRequest = { key: publicationId, lane: 'live', scope: context.scope, localId: state.localId,
              method: 'POST', pathname: '/sync/live-projections', version: 3, lookupVersion: 3, attempted: false, createdAt: Date.now(),
              lookup: `/sync/live-projections/${publicationId}?sessionId=${encodeURIComponent(row.session_id)}&writerGeneration=${encodeURIComponent(state.writerGeneration)}`,
              replyModelDisplayVersion: ReplyModelDisplayVersion, ...(context.replyModelLabelSupported ? { replyModelLabelChecked: true } : {}),
              ...(candidate.kind === 'message' ? { annotationDisplayVersion: RemoteAnnotationDisplayVersion } : {}),
              ...(repairAnnotation ? { annotationRepair: true } : {}),
              ...(candidate.history ? { historyRepair: true } : {}),
              ...(recoveryPublication || repairAnnotation ? { liveEncoderVersion: RemoteLiveEncoderVersion } : {}),
              body: { ...this.body(context, state), publicationId, ...wireProjection, policyVersion: '1',
                ...(protectHot ? { historyGuard: true, expectedProjectionRevision: priorProjectionRevision(state, candidate, acknowledged) } : {}),
                ...(candidate.history ? { expectedProjectionRevision: candidate.expectedProjectionRevision } : {}),
                ...(candidate.historyDigest && supportsHistory(context) ? { historyRepair: true,
                  expectedSnapshotVersion: candidate.expectedSnapshotVersion } : {}),
                ...(candidate.historyDigest && candidate.expectedProjectionRevision !== '0' ? { representation: 'repair' } : {}),
                ...(!candidate.historyDigest && (repairModelLabel || repairAnnotation || repairTool) ? { representation: 'repair', expectedProjectionRevision: acknowledged.result.projectionRevision } : {}) } };
            if (unsafePublication(draftRequest)) {
              encoding = true;
              throw new Error(RemoteAvailabilityDiagnosticError.PublicationPrivacyRebuild);
            }
            if (this.liveWait.blocked(state, draftRequest, historyRepairPaused(context))) {
              // Keep its identity even if the busy live window moves before the run is acknowledged.
              this.liveWait.shareRunWait(state, this.ledger.saveRequest(draftRequest));
              continue;
            }
            if (candidate.historyDigest && supportsHistory(context) && this.eligible(batchKey)) {
              const bytes = Buffer.byteLength(stableJson({ ...draftRequest.body, connectionGeneration: context.generation })) + 1;
              if (batchBytes + bytes <= HistoryProtocol.MaxBytes) {
                batchBytes += bytes;
                batch.push(draftRequest);
                continue;
              }
              if (batch.length) { hasBacklog = true; break; }
            }
            const request = this.ledger.saveRequest(draftRequest);
            remoteDiagnosticLog('remote.publication.sealed', { operationId: publicationId, localSessionId: row.local_id, objectId: candidate.object_id, lane: 'live' });
            sent++; await this.publishLive(context, request); if (current()) this.failures.delete(key);
          } catch (error) {
            if (!current()) return;
            const transientEncoding = error instanceof Error && (/^REMOTE_LIVE_ENCODER_(?:BUSY|BUDGET|TIMEOUT|CONTEXT_CHANGED|WORKER_EXIT)$/u.test(error.message)
              || /^(?:SQLITE_(?:BUSY|LOCKED)|EAGAIN|ENOMEM|EMFILE|ENFILE)/u.test(String((error as NodeJS.ErrnoException).code || '')));
            if (encoding && !transientEncoding) {
              telemetry.emit(SyncTelemetry.Event.Quarantined, { stage: SyncTelemetry.Stage.Projection,
                outcome: SyncTelemetry.Outcome.Failed, phase: SyncTelemetry.Stage.Projection, failureScope: 'object', objectId: candidate.object_id,
                objectRevision: String(candidate.revision), reason: SyncTelemetry.Reason.EncodingFailed });
              try {
                this.liveRecovery.fault(context.scope, row.local_id, objectKey, fingerprint);
                this.backfill.finish(state, candidate.kind, candidate.object_id, String(candidate.revision), HistoryItem.Gap);
              }
              catch (recordError) { this.fail(taskKey, recordError, context, row.local_id); }
              remoteDiagnosticLog('remote.record.quarantined', { localSessionId: row.local_id, objectId: candidate.object_id,
                revision: String(candidate.revision), encoderVersion: RemoteLiveEncoderVersion, lane: 'live', reason: 'ENCODING_FAILED', error }, 'warn');
            }
            this.fail(key, error, context, row.local_id, candidate.history ? 'history' : 'live');
          }
        }
        health.flush();
        if (tail && unchanged === candidates.length && !page.rows.length && current()) this.idle.acknowledge(row.local_id, tail, budget.paged);
        if (sent > rowStart && current() && (first || budget.priority === row.local_id)) {
          this.priority.remember(row.local_id);
          hasBacklog = true;
        }
        if (batch.length && current() && resumed(row, state)) {
          sent++;
          try {
            await this.publishHistory(context, state, batch);
            if (current()) this.failures.delete(batchKey);
          } catch (error) { if (current()) this.fail(batchKey, error, context, row.local_id, 'history'); }
        }
      } catch (error) { if (current()) this.fail(taskKey, error, context, row.local_id); }
    }
    if (hasBacklog || waitingForEncoder || sent || encoded) budget.busy = true;
    if (hasBacklog && !waitingForEncoder && current()) this.rescheduleSoon(LIVE_BACKLOG_RESCHEDULE_MS);
  }
  private async resolveLive(
    context: AvailabilityContext, state: AvailabilitySession, publicationId: string, rebuildRequest?: AvailabilityRequest,
    onResolved?: (receipt: Record<string, any>, complete: () => void) => void,
  ): Promise<void> {
    context = this.capture(context);
    const epoch = this.timerEpoch;
    const guard = (): void => {
      if (epoch !== this.timerEpoch || !this.current(context)) throw new Error(CONTEXT_CHANGED);
    };
    if (!context.publicationResolutionSupported || !/^[A-Za-z0-9_-]{1,64}$/u.test(publicationId)) throw new Error('REMOTE_LIVE_RESOLUTION_IDENTITY_INVALID');
    guard();
    let expectedOriginalRequestHash: string | undefined;
    if (rebuildRequest) {
      const { mode: _mode, connectionGeneration: _generation, ...business } = rebuildRequest.body;
      expectedOriginalRequestHash = serverPayloadHash(business);
    }
    const body = this.ledger.sealResolution(context.scope, state.localId, publicationId,
      { ...this.body(context, state), ...(expectedOriginalRequestHash ? { expectedOriginalRequestHash } : {}) });
    if (body.sessionId !== state.sessionId || body.writerGeneration !== state.writerGeneration || body.deviceId !== context.deviceId)
      throw new Error('REMOTE_LIVE_RESOLUTION_CONTEXT_INVALID');
    guard();
    let receipt: any;
    try {
      receipt = await this.deps.request(`/sync/live-projections/${publicationId}/resolve`, 'POST', { ...body, connectionGeneration: context.generation }, 3);
    } catch (error) { guard(); throw error; }
    guard();
    if (receipt.publicationId !== publicationId || receipt.sessionId !== state.sessionId || receipt.writerGeneration !== state.writerGeneration)
      throw new Error('REMOTE_LIVE_RESOLUTION_RECEIPT_INVALID');
    if (receipt.state === 'sealed_unpublished') {
      const resolution: Record<string, unknown> = { ...body, publicationId };
      const { mode: _mode, connectionGeneration: _generation, ...business } = resolution;
      if (!receipt.sealId || receipt.resolutionRequestHash !== serverPayloadHash(business)) throw new Error('REMOTE_LIVE_RESOLUTION_RECEIPT_INVALID');
    } else if (receipt.state === 'original_terminal') {
      if (expectedOriginalRequestHash && receipt.originalRequestHash !== expectedOriginalRequestHash
        || !/^[a-f0-9]{64}$/u.test(String(receipt.originalRequestHash)) || !['accepted', 'superseded', 'rejected'].includes(receipt.receipt?.state)
        || receipt.receipt.publicationId !== publicationId) throw new Error('REMOTE_LIVE_RESOLUTION_RECEIPT_INVALID');
      // An old terminal receipt may lack object kind; its authoritative original-ID outcome is still terminal.
    } else throw new Error('REMOTE_LIVE_RESOLUTION_RECEIPT_INVALID');
    const current = this.ledger.session(context.scope, state.localId);
    if (current?.writerGeneration !== state.writerGeneration || current.sessionId !== state.sessionId) throw new Error('REMOTE_LIVE_RESOLUTION_CONTEXT_INVALID');
    guard();
    const complete = (): void => this.ledger.completeResolution(context.scope, state.localId, publicationId, body, receipt);
    if ((onResolved || rebuildRequest) && !this.recoveryCurrent(context, state.localId, state)) throw new Error(CONTEXT_CHANGED);
    if (onResolved) onResolved(receipt, complete);
    else if (rebuildRequest) this.queueLiveReplacement(context, state, rebuildRequest, complete);
    else complete();
  }
  private queueLiveReplacement(context: AvailabilityContext, state: AvailabilitySession, original: AvailabilityRequest, retire: () => void): void {
    // The old head may already be committed. A crash before the sidecar commit
    // cannot advance the source twice because the update compares the old revision.
    const { objectKind, objectId, sourceObjectRevision } = original.body;
    if (objectKind === 'message') this.deps.store.db.prepare(`UPDATE remote_live_revisions SET revision=revision+1
      WHERE session_id=? AND object_id=? AND revision=? AND deleted=0`).run(state.localId, objectId, sourceObjectRevision);
    else if (objectKind === 'tool') this.deps.store.db.prepare('UPDATE remote_live_tools SET revision=revision+1 WHERE session_id=? AND tool_id=? AND revision=?')
      .run(state.localId, objectId, sourceObjectRevision);
    else throw new Error('REMOTE_LIVE_RESOLUTION_IDENTITY_INVALID');
    this.ledger.db.transaction(() => {
      this.ledger.objectFault(context.scope, state.localId, `${objectKind}:${objectId}`,
        payloadHash({ kind: objectKind, objectId, revision: sourceObjectRevision }));
      retire();
    })();
  }
  /** A candidate may wake an existing writer or dirty a proven run. It never enters the command inbox. */
  repairCandidate(candidate: RemoteSyncRepairCandidate, verify: (record: RemoteSecurityCommit) => boolean): boolean {
    const { store } = this.deps;
    const context = this.deps.context();
    if (!context?.supported || !context.targetId || !context.generation || !this.current(context)
      || activeRemoteSyncTargetContext(store, context.owner)?.targetId !== context.targetId
      || store.needsSecurityRecovery() || candidate.reason === RemoteSyncRepairReason.Expired) return false;
    // Aggregate by reason only. Diagnostic identifiers would otherwise be logged verbatim.
    const deferred = (reason: typeof RemoteRepairDiagnostic[keyof typeof RemoteRepairDiagnostic]): false => {
      if (candidate.kind === RemoteSyncRepairKind.Starts && candidate.reason === RemoteSyncRepairReason.Missing)
        remoteDiagnosticLog('remote.sync.task_deferred', { lane: 'control', reason }, 'warn');
      return false;
    };
    const localId = store.uniqueLocalSessionId(candidate.sessionId);
    if (!localId) return deferred(RemoteRepairDiagnostic.NoUniqueBinding);
    const state = this.ledger.session(context.scope, localId), row = store.sync(localId);
    const { targetId, deviceId } = context;
    if (!row || row.device_id !== deviceId || row.sync_environment !== targetId
      || row.session_id !== candidate.sessionId) return deferred(RemoteRepairDiagnostic.BindingMismatch);
    if (!store.isTaskAdmitted(localId)) return deferred(RemoteRepairDiagnostic.AdmissionUnconfirmed);
    if (!store.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(localId)) return deferred(RemoteRepairDiagnostic.BindingMismatch);
    const verifiedRun = () => {
      let journalUnverified = false;
      const run = store.repairableMobileRun(localId, targetId, deviceId, candidate, record => {
        const verified = verify(record);
        journalUnverified = !verified;
        return verified;
      });
      if (!run) deferred(journalUnverified ? RemoteRepairDiagnostic.JournalUnverified : RemoteRepairDiagnostic.RunUnverified);
      return run;
    };
    const deletion = this.deletionContext(context, row, state);
    const snapshot = candidate.reason === RemoteSyncRepairReason.Snapshot;
    if (candidate.kind === RemoteSyncRepairKind.Initial && !snapshot) return false;
    const anonymous = candidate.kind === RemoteSyncRepairKind.Initial && candidate.commandId === null
      && candidate.runId === null && candidate.statusVersion === null;
    if (!state) {
      // Match the existing never-published legacy case. A missing sidecar after adoption is not a fresh writer.
      if ((!anonymous && candidate.kind !== RemoteSyncRepairKind.Starts) || row.ack_seq !== 0 || row.server_seq !== '0'
        || row.sync_protocol_version !== 1 || row.stream_epoch || !row.needs_snapshot
        || !this.bindingCurrent(context, row) || store.isSyncClosed(localId)
        || store.hasStateKey(`${AvailabilityDeletion.Prefix}${localId}`) || store.hasStateKey(`${RemoteDeletion.Fence}${localId}`)
        || store.hasStateKey(`import:${localId}`) || hasRemoteDeletionAdoption(store, localId, deletion)
        || store.db.prepare('SELECT 1 FROM remote_history_migrations WHERE scope=? AND local_id=? LIMIT 1').get(context.scope, localId)
        || this.ledger.scanPending(context.scope, 'control', localId, '', 1).rows.length
        || this.ledger.scanPending(context.scope, 'live', localId, '', 1).rows.length
        || (anonymous ? (store.get(`origin:${localId}`) ?? 'desktop') !== 'desktop' || !!store.get(`runCommand:${localId}`)
          : !verifiedRun())) return false;
      this.wake(localId);
      return true;
    }
    if (state.sessionId !== candidate.sessionId) return deferred(RemoteRepairDiagnostic.BindingMismatch);
    if (!this.recoveryCurrent(context, localId, state)
      || shouldSuppressRemoteUpload(store.db, localId) || this.liveWait.deleting(state)
      || !matchesRemoteDeletionAdoption(store, localId, deletion, deletion.controlBinding!)) return false;

    const run = anonymous ? null : verifiedRun();
    if (!anonymous && !run) return false;
    if (state.phase !== 'active') {
      // Keep the existing operation, frozen request, evidence wait and retry clock intact.
      if (state.phase === 'bootstrap' && !snapshot && (!run || !state.pendingRunIds.includes(run.runId))) return false;
      this.wake(localId);
      return true;
    }
    if (!snapshot && (!run || (candidate.reason !== RemoteSyncRepairReason.Missing
      && (candidate.reason !== RemoteSyncRepairReason.Pending || !run.finishedAt)))) return false;
    if (snapshot) {
      // A catalog hint alone cannot create an active writer. Only its original checkpoint and
      // an intact local source may recover the missing baseline via a real session.upsert.
      if (store.hasStateKey(`import:${localId}`) || !this.ledger.db.prepare(`SELECT 1 FROM availability_receipts
        WHERE operation_id=? AND CASE WHEN json_valid(result) THEN json_extract(result,'$.state')='committed'
          AND json_extract(result,'$.operationId')=? AND json_extract(result,'$.sessionId')=?
          AND json_extract(result,'$.writerGeneration')=? AND json_extract(result,'$.controlEpoch')=? END`)
        .get(state.operationId, state.operationId, state.sessionId, state.writerGeneration, state.controlEpoch)) return false;
    }
    if (BigInt(state.controlRevision) > BigInt(this.reconciliation.revision(store, localId))) return false;
    // A lost ACK is resolved by the immutable batch/receipt path first, never by a parallel publication.
    if (this.ledger.scanPending(context.scope, 'control', localId, '', 1).rows.length) {
      this.wake(localId);
      return false;
    }
    const now = Date.now();
    const key = payloadHash([state.writerGeneration, state.controlEpoch, state.operationId, candidate.commandId,
      candidate.statusVersion, run?.runId ?? null, run?.statusVersion ?? null, snapshot]);
    const recent = Array.isArray(state.repairHints)
      ? state.repairHints.filter(hint => hint && hint.at <= now && hint.at > now - NON_ACTIONABLE_BACKOFF_MS) : [];
    if (recent.some(hint => hint.key === key)) return false;
    state.repairHints = [...recent.slice(-15), { key, at: now }];
    // Republish the real current summary before historical facts, at the original controlVersion.
    const summary = snapshot || store.run(localId)?.runId !== run?.runId;
    this.enqueueMissingControl(state, run?.runId, { summary });
    return true;
  }
  private hasVisibleLocalRun(localId: string, runId: string): boolean {
    const targetHistory = this.deps.store.get<{ runIds?: string[] }>(`syncTargetHistory:${localId}`);
    if (Array.isArray(targetHistory?.runIds) && targetHistory.runIds.includes(runId)) return false;
    if (this.deps.store.get<boolean>(`runPublished:${runId}`) === false) return false;
    return this.deps.store.run(localId)?.runId === runId || !!this.deps.store.get(`runHistory:${localId}:${runId}`);
  }
  private staleLiveRunRequest(localId: string, request: AvailabilityRequest): boolean {
    const runId = request.body.payload?.runId;
    if (typeof runId !== 'string' || !runId) return false;
    const targetHistory = this.deps.store.get<{ runIds?: string[] }>(`syncTargetHistory:${localId}`);
    if (Array.isArray(targetHistory?.runIds) && targetHistory.runIds.includes(runId)) return true;
    if (this.deps.store.get<boolean>(`runPublished:${runId}`) === false) return true;
    const own = this.deps.store.run(localId)?.runId === runId || !!this.deps.store.get(`runHistory:${localId}:${runId}`);
    if (own) return false;
    if (this.deps.store.get<boolean>(`liveUnownedRun:${localId}:${runId}`) === true) return true;
    const forkedAt = taskUsageForkAt(this.deps.store.db, localId);
    if (forkedAt == null) return false;
    const createdAt = request.body.objectKind === 'message'
      ? (this.deps.store.db.prepare('SELECT created_at FROM cowork_messages WHERE session_id=? AND id=?').get(localId, request.body.objectId) as { created_at: number } | undefined)?.created_at
      : (this.deps.store.db.prepare(`SELECT m.created_at FROM remote_live_tool_sources t JOIN cowork_messages m ON m.id=t.message_id AND m.session_id=t.session_id
        WHERE t.session_id=? AND t.tool_id=? ORDER BY m.sequence DESC LIMIT 1`).get(localId, request.body.objectId) as { created_at: number } | undefined)?.created_at;
    return createdAt !== undefined && isInheritedTaskUsage(createdAt, forkedAt);
  }
  private enqueueMissingControl(state: AvailabilitySession, runId: string | undefined, repair?: { summary: boolean }): void {
    const { localId } = state;
    const objectKey = runId && `run.updated:${runId}`;
    // Mark the source first. A failed core commit must not persist a repair cooldown or forget an ACK.
    if (objectKey) this.deps.store.db.transaction(() => {
      touchAvailabilityControl(this.deps.store.db, localId);
      markAvailabilityControl(this.deps.store.db, localId, objectKey);
    })();
    this.ledger.db.transaction(() => {
      if (repair?.summary) {
        this.ledger.forgetControlHash(state, `session.upsert:${state.sessionId}`);
        state.controlRevision = '0';
      }
      if (objectKey) this.ledger.forgetControlHash(state, objectKey);
      this.ledger.saveSession(state);
    })();
    this.wake(repair ? localId : undefined);
  }
  private async publishHistory(context: AvailabilityContext, state: AvailabilitySession, drafts: AvailabilityRequest[]): Promise<void> {
    const current = (): boolean => this.activeWriter(context, state) && this.historyAllowed(context) && !historyRepairPaused(context);
    if (!current()) return;
    if (this.backgroundBusy()) return;
    // Encoding another object may have yielded to an edit or deletion. Seal only the still-current revisions.
    const batch = drafts.filter(request => this.sourceMatches(request)
      && !this.ledger.hasPendingObject(context.scope, state.localId, request.body.objectKind, request.body.objectId));
    if (!batch.length) return;
    if (batch.length === 1) return this.publishLive(context, this.ledger.saveRequest(batch[0]));
    const withGeneration = (body: Record<string, unknown>) => ({ ...body, connectionGeneration: context.generation });
    const payload = withGeneration({ ...this.body(context, state), publications: batch.map(request => withGeneration(request.body)) });
    if (Buffer.byteLength(stableJson(payload)) > HistoryProtocol.MaxBytes) throw new Error('REMOTE_HISTORY_BATCH_BUDGET');
    const requests = this.ledger.db.transaction(() => batch.map(draft => {
      const request = this.ledger.saveRequest(draft);
      this.ledger.attempted(request);
      return request;
    }))();
    const reply = await this.deps.request(HistoryProtocol.Batch, 'POST', payload, 3, 8000);
    if (!current()) return;
    if (reply?.sessionId !== state.sessionId || reply.writerGeneration !== state.writerGeneration || !Array.isArray(reply.results)
      || reply.results.length !== requests.length) throw new Error('REMOTE_HISTORY_BATCH_RECEIPT_INVALID');
    for (const request of requests) {
      if (!current()) return;
      const results = reply.results.filter((r: { publicationId?: string }) => r?.publicationId === request.key);
      // Unknown/conflicting IDs remain individually queryable. Never credit the batch as a whole.
      if (results.length !== 1 || results[0].state === HistoryStatus.Reconcile) continue;
      try { await this.publishLive(context, request, results[0]); }
      catch (error) { this.fail(request.key, error, context, state.localId, 'history'); }
    }
  }

  private async resolveExpiredInput(context: AvailabilityContext, request: AvailabilityRequest): Promise<void> {
    const state = this.ledger.session(context.scope, request.localId);
    const current = () => !!state && state.sessionId === request.body.sessionId && state.writerGeneration === request.body.writerGeneration
      && this.activeWriter(context, state) && this.recoveryCurrent(context, request.localId, state);
    if (!state || !current()) throw new Error(CONTEXT_CHANGED);
    const store = this.deps.store;
    const key = inputExpiryKey(state.sessionId, context.deviceId, request.body.objectId);
    const previous = store.get<InputExpiry>(key);
    // Restart at resolution, even if the server sealed the original ID and the response was lost.
    if (previous?.resolving !== request.key) store.put(key, { resolving: request.key, handles: previous?.handles ?? [] });
    if (!context.publicationResolutionSupported) return;
    let terminal: Record<string, unknown> | undefined;
    let seal: (() => void) | undefined;
    await this.resolveLive(context, state, request.key, request, (receipt, complete) => {
      if (receipt.state === 'original_terminal') terminal = receipt.receipt;
      else seal = complete;
    });
    if (terminal) {
      assertLiveReceipt(request.body, terminal, true);
      await this.publishLive(context, request, terminal);
    } else if (seal) {
      const apply = await prepareInputExpiry(store, context, request,
        id => this.deps.request(`/input-assets/${id}`, 'GET', undefined, 1), current);
      if (!current()) throw new Error(CONTEXT_CHANGED);
      if (this.sourceMatches(request)) apply();
      this.queueLiveReplacement(context, state, request, seal);
    }
    if (current()) {
      const expiry = store.get<InputExpiry>(key);
      if (expiry?.resolving === request.key) store.put(key, { handles: expiry.handles });
    }
  }

  private async resolveToolConflict(context: AvailabilityContext, request: AvailabilityRequest): Promise<void> {
    const state = this.ledger.session(context.scope, request.localId);
    const { body } = request;
    if (!state || !this.activeWriter(context, state) || body.sessionId !== state.sessionId
      || body.writerGeneration !== state.writerGeneration || body.localSessionId !== state.localId
      || body.deviceId !== context.deviceId || !sameOwner(body.owner ?? null, context.owner)
      || request.scope !== context.scope || request.key !== body.publicationId || !body.payload
      || body.payload.toolCallId !== body.objectId || serverPayloadHash(body.payload) !== body.payloadHash)
      throw new Error(CONTEXT_CHANGED);

    // A GET receipt has no request digest. Resolve the ID without imposing the
    // current hash, then distinguish an exact replay from a different publication.
    let terminal: Record<string, unknown> | undefined;
    await this.resolveLive(context, state, request.key, undefined, (proof, complete) => {
      if (!this.activeWriter(context, state)) throw new Error(CONTEXT_CHANGED);
      if (proof.state === 'original_terminal') {
        assertLiveReceipt(body, proof.receipt, true);
        if ((proof.objectKind !== undefined && proof.objectKind !== body.objectKind)
          || (proof.objectId !== undefined && proof.objectId !== body.objectId))
          throw new Error('REMOTE_LIVE_RESOLUTION_RECEIPT_INVALID');
      }
      if (!this.sourceMatches(request)) return complete();
      const prior = this.ledger.object(context.scope, request.localId, `tool:${body.objectId}`);
      let base = prior && prior.sourceRevision === body.sourceObjectRevision ? prior.result : undefined;
      if (proof.state === 'original_terminal') {
        const { mode: _mode, connectionGeneration: _generation, ...business } = body;
        if (proof.originalRequestHash === serverPayloadHash(business)) {
          terminal = proof.receipt;
          return;
        }
        base = proof.receipt;
      }
      // A seal alone proves only non-publication. Use the bound receipt's
      // projection revision, never the source clock or an assumed cloud version.
      this.ledger.db.transaction(() => {
        complete();
        if (!base || receivedRepresentation(body, base) !== HistoryItem.Complete) {
          if (supportsHistory(context)) this.backfill.finish(state, 'tool', body.objectId,
            body.sourceObjectRevision, HistoryItem.Complete, body.payloadHash);
          else this.liveRecovery.fault(context.scope, request.localId, `tool:${body.objectId}`,
            payloadHash({ kind: 'tool', objectId: body.objectId, revision: body.sourceObjectRevision }));
          return;
        }
        assertLiveReceipt({ ...body, publicationId: base.publicationId }, base, true);
        const publicationId = randomUUID();
        this.save(context, state, publicationId, 'live', '/sync/live-projections', {
          publicationId, objectKind: 'tool', objectId: body.objectId, sourceObjectRevision: body.sourceObjectRevision,
          policyVersion: body.policyVersion, representation: 'repair', expectedProjectionRevision: base.projectionRevision,
          historyGuard: true, payload: body.payload, payloadHash: body.payloadHash,
        }, 3, `/sync/live-projections/${publicationId}?sessionId=${encodeURIComponent(state.sessionId)}&writerGeneration=${encodeURIComponent(state.writerGeneration)}`,
        3, 'POST', RemoteLiveEncoderVersion);
      })();
    });
    if (terminal) await this.publishLive(context, request, terminal);
  }

  private async publishLive(context: AvailabilityContext, request: AvailabilityRequest, receipt?: Record<string, unknown>): Promise<void> {
    context = this.capture(context); this.assertCurrent(context);
    const unguardedTool = !receipt && request.body.objectKind === 'tool' && request.body.representation === HistoryItem.Complete
      && request.body.expectedProjectionRevision === undefined && !request.body.historyRepair && !request.historyRepair;
    const verifyingRetry = unguardedTool && request.attempted && context.publicationResolutionSupported;
    if (verifyingRetry) {
      // Resume an interrupted resolution or an older client's stored conflict before any hashless GET.
      const state = this.ledger.session(context.scope, request.localId);
      const resolving = this.ledger.db.prepare(`SELECT 1 FROM availability_requests
        WHERE key=? AND resolution_body IS NOT NULL AND resolution_receipt IS NULL`).get(request.key);
      if (resolving || state && this.autoRecovery.hasPublicationConflict(
        this.recoveryIdentity(context, request.localId, request.lane, request.key,
          payloadHash([request.pathname, request.method, request.body]), state)))
        return this.resolveToolConflict(context, request);
    }
    const inputs = receipt ? [] : readyInputIds(request);
    if (inputs.length && this.deps.store.get<InputExpiry>(inputExpiryKey(request.body.sessionId, context.deviceId, request.body.objectId))
      ?.resolving === request.key) return this.resolveExpiredInput(context, request);
    const telemetry = captureRemoteTelemetry({ remoteOwnerId: context.owner.userId, ownerScopeId: context.owner.scopeKey,
      deviceId: context.deviceId, localSessionId: request.localId, sessionId: request.body.sessionId, lane: 'live',
      operationId: request.body.publicationId, operationKind: SyncTelemetry.Kind.Live, objectId: request.body.objectId,
      objectRevision: request.body.sourceObjectRevision });
    let result: any;
    try {
      result = receipt ?? await this.send(context, request);
      this.assertCurrent(context);
      if (result === backgroundDeferred) {
        // A missing receipt cannot be replayed during congestion. Give other operations a turn.
        const deadline = this.deps.backgroundRetryAt?.() ?? 0;
        if (request.attempted && request.lookup && deadline > Date.now()) {
          if (this.deferredLookups.size >= 1024) this.deferredLookups.delete(this.deferredLookups.keys().next().value!);
          this.deferredLookups.set(request.key, deadline);
        }
        return;
      }
      this.deferredLookups.delete(request.key);
    }
    catch (error) {
      this.assertCurrent(context);
      const failure = error as { httpStatus?: number; code?: number; data?: { reasonDetail?: unknown } };
      if (inputs.length && failure.httpStatus === 410 && failure.code === 47062)
        return this.resolveExpiredInput(context, request);
      const conflict = liveConflict(error);
      if (conflict) {
        const state = this.ledger.session(context.scope, request.localId);
        if (!state || state.sessionId !== request.body.sessionId || state.writerGeneration !== request.body.writerGeneration
          || !this.activeWriter(context, state)) throw error;
        if (conflict === LiveConflict.Run) {
          const runId = request.body.payload?.runId;
          if (typeof runId !== 'string' || !runId) throw error;
          if (!this.hasVisibleLocalRun(request.localId, runId)) {
            // Never manufacture execution evidence for a fork or a different target.
            if (context.publicationResolutionSupported) {
              this.deps.store.put(`liveUnownedRun:${request.localId}:${runId}`, true);
              await this.resolveLive(context, state, request.key, request);
              this.assertCurrent(context);
              return;
            }
            this.liveWait.defer(state, request, conflict, Math.max(NON_ACTIONABLE_BACKOFF_MS, retryAfterHint(error)));
            return;
          }
          this.enqueueMissingControl(state, runId);
        }
        this.liveWait.defer(state, request, conflict, retryAfterHint(error));
        return;
      }
      if (unguardedTool && context.publicationResolutionSupported && failure.httpStatus === 409 && failure.code === 47006)
        return this.resolveToolConflict(context, request);
      if ((request.body.representation !== 'repair' && request.body.expectedProjectionRevision === undefined)
        || !context.publicationResolutionSupported || failure.httpStatus !== 409 || (failure.code && failure.code !== 47006)) throw error;
      const state = this.ledger.session(context.scope, request.localId);
      if (!state) throw new Error('REMOTE_AVAILABILITY_STATE_MISSING');
      if (!this.activeWriter(context, state) || request.body.writerGeneration !== state.writerGeneration
        || request.body.sessionId !== state.sessionId) return;
      // A changed cloud head cannot justify rewriting this CAS request. Seal its original ID,
      // retain the bytes, and let a later source revision publish normally.
      await this.resolveLive(context, state, request.key);
      this.assertCurrent(context);
      if (request.body.expectedProjectionRevision !== undefined && request.annotationRepair !== true && request.liveEncoderVersion === RemoteLiveEncoderVersion) {
        if (!this.activeWriter(context, state) || !this.sourceMatches(request)) return;
        // Losing a CAS does not identify the winner. Ask the server to compare its current readable version.
        const quality = submittedRepresentation(request.body);
        if (supportsHistory(context) && (quality === HistoryItem.Complete || quality === HistoryItem.DesktopOnly))
          this.backfill.finish(state, request.body.objectKind, request.body.objectId, request.body.sourceObjectRevision, quality, request.body.payloadHash);
        else this.backfill.finish(state, request.body.objectKind, request.body.objectId, request.body.sourceObjectRevision, HistoryItem.Gap);
      }
      if (request.body.objectKind === 'tool' || request.annotationRepair === true) {
        this.liveRecovery.fault(context.scope, request.localId, `${request.body.objectKind}:${request.body.objectId}`,
          payloadHash({ kind: request.body.objectKind, objectId: request.body.objectId, revision: request.body.sourceObjectRevision }));
        if (request.body.objectKind === 'tool') throw error;
        // The persistent source-specific fault defers this annotation repair without blocking a real new revision.
        return;
      }
      this.ledger.markReplyModelDisplayChecked(context.scope, request.localId, `${request.body.objectKind}:${request.body.objectId}`, request.body.sourceObjectRevision, request.replyModelLabelChecked === true);
      return;
    }
    // A previous POST may have conflicted before its response reached this process.
    // A hashless GET cannot establish that the stored tool content belongs to this request.
    if (verifyingRetry) return this.resolveToolConflict(context, request);
    if (request.body.expectedProjectionRevision !== undefined) {
      const state = this.ledger.session(context.scope, request.localId);
      if (!state || !this.activeWriter(context, state) || state.writerGeneration !== request.body.writerGeneration
        || state.sessionId !== request.body.sessionId) return;
    }
    assertLiveReceipt(request.body, result, request.annotationRepair === true || request.liveEncoderVersion === RemoteLiveEncoderVersion);
    if (result.state === 'rejected') this.ledger.objectFault(context.scope, request.localId, `${request.body.objectKind}:${request.body.objectId}`,
      payloadHash({ kind: request.body.objectKind, objectId: request.body.objectId, revision: request.body.sourceObjectRevision }));
    if (result.state === 'rejected' && request.body.representation === 'complete' && request.body.objectKind === 'message'
      && (request.body.expectedProjectionRevision === undefined || this.sourceMatches(request))) {
      const state = this.ledger.session(context.scope, request.localId);
      if (!state) throw new Error('REMOTE_AVAILABILITY_STATE_MISSING');
      const payload = { ...request.body.payload, blocks: [], contentState: 'desktop_only', contentUnavailableReason: 'CONTENT_UNAVAILABLE' };
      const publicationId = randomUUID();
      observeSyncCommit(telemetry, () => this.ledger.db.transaction(() => {
        this.save(context, state, publicationId, 'live', '/sync/live-projections', { publicationId, objectKind: 'message',
          objectId: request.body.objectId, sourceObjectRevision: request.body.sourceObjectRevision, representation: 'desktop_only',
          ...(request.body.expectedProjectionRevision === undefined ? {} : { expectedProjectionRevision: request.body.expectedProjectionRevision }),
          ...(request.body.historyRepair ? { historyRepair: true, expectedSnapshotVersion: request.body.expectedSnapshotVersion } : {}),
          policyVersion: '1', payload, payloadHash: serverPayloadHash(payload) }, 3,
        `/sync/live-projections/${publicationId}?sessionId=${encodeURIComponent(state.sessionId)}&writerGeneration=${encodeURIComponent(state.writerGeneration)}`,
        3, 'POST', request.liveEncoderVersion, request.annotationDisplayVersion);
        this.ledger.completeObject(request, result);
      })());
      telemetry.emit(SyncTelemetry.Event.Acknowledged, { publicationKind: SyncTelemetry.Kind.Live,
        stage: SyncTelemetry.Stage.LocalAck, phase: SyncTelemetry.Stage.LocalAck, outcome: SyncTelemetry.Outcome.Completed,
        businessStatus: result.state, representation: request.body.representation, persistOutcome: 'success' });
      telemetry.emit(SyncTelemetry.Event.Sealed, { operationId: publicationId, publicationKind: SyncTelemetry.Kind.Live,
        stage: SyncTelemetry.Stage.Sealed, phase: SyncTelemetry.Stage.Sealed, outcome: SyncTelemetry.Outcome.Completed,
        representation: 'desktop_only', businessStatus: 'pending', persistOutcome: 'success' });
      return;
    }
    const recovered = result.state !== 'rejected' && !!this.ledger.db.prepare('SELECT 1 FROM availability_faults WHERE scope=? AND local_id=? AND object_key=?')
      .get(context.scope, request.localId, `${request.body.objectKind}:${request.body.objectId}`);
    this.ledger.completeObject(request, result);
    if (recovered) remoteDiagnosticLog('remote.record.recovered', { localSessionId: request.localId, operationId: request.key,
      objectId: request.body.objectId, revision: request.body.sourceObjectRevision, lane: 'live',
      encoderVersion: RemoteLiveEncoderVersion, result: result.state });
    const representation = receivedRepresentation(request.body, result);
    if (result.state !== 'rejected') recordAvailabilityObjectHealth(this.deps.store, context.scope, request.localId, `${request.body.objectKind}:${request.body.objectId}`, request.body.sourceObjectRevision, representation);
    if (result.state === 'accepted' && ['complete', 'desktop_only'].includes(representation)) {
      const key = `${context.scope}:${request.localId}:${request.body.objectKind}:${request.body.objectId}`;
      const previous = this.contentRepresentations.get(key);
      if (this.contentRepresentations.size >= 1024 && !this.contentRepresentations.has(key))
        this.contentRepresentations.delete(this.contentRepresentations.keys().next().value!);
      this.contentRepresentations.set(key, representation);
      if (representation === 'desktop_only' && previous !== representation || previous === 'desktop_only' && representation === 'complete')
        telemetry.emit(SyncTelemetry.Event.Content, { stage: SyncTelemetry.Stage.LocalAck,
          outcome: representation === 'desktop_only' ? SyncTelemetry.Outcome.Degraded : SyncTelemetry.Outcome.Recovered,
          businessStatus: result.state, representation, contentUnavailableReason: request.body.payload?.contentUnavailableReason });
    }
    remoteDiagnosticLog('remote.publication.acknowledged', { operationId: request.key, localSessionId: request.localId, objectId: request.body.objectId, lane: 'live', result: result.state });
    if (result.state === 'accepted' || result.state === 'superseded' && result.reason === 'ALREADY_REPRESENTED') {
      const objectKind = request.body.objectKind;
      const objectId = request.body.objectId;
      if ((objectKind === 'message' || objectKind === 'tool') && typeof objectId === 'string') {
        try { this.deps.onLiveObjectAcknowledged?.(request.localId, objectKind, objectId); }
        catch { /* Post-ack notification cannot fail a committed live publication. */ }
      }
    }
  }
}
