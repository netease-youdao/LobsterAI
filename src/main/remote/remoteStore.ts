import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'crypto';

import { isConversationArtifactFileName } from '../../shared/artifactPreview/displayPolicy';
import { parseModelPresetId } from '../../shared/modelPresets/constants';
import { OWNERSHIP_MANUAL_SOURCE } from '../../shared/ownership/constants';
import { REMOTE_MESSAGE_BYTES, type RemoteAgentSummary, RemoteHistoryRestore, type RemoteOwner, RemoteRunStatus, type RemoteRunStatusValue } from '../../shared/remote/constants';
import { type DeletionGuard, RemoteDeletion } from '../../shared/remote/deletions';
import { RemoteFileReason } from '../../shared/remote/files';
import { type LocalQuestionState, RemoteQuestion, type RemoteQuestionState } from '../../shared/remote/questions';
import { RemoteReply, RemoteReplyBlockType, type RemoteReplyContentRef, type RemoteReplyFormat, type RemoteReplyUpload } from '../../shared/remote/reply';
import { RemoteRetention } from '../../shared/remote/retention';
import { getLanguage, t } from '../i18n';
import { inLocalGoalCommand } from '../libs/dsh/dshGoalPrompt';
import { payloadHash, remoteError, sameOwner, stableJson } from './canonical';
import type { DesktopInputRun } from './desktopInputMetadata';
import { classifyPersistedRunBinding, LegacyRunClassification, type PersistedGatewayRunBinding, RemoteCommandStatus, RemoteInboxState } from './legacyRunEvidence';
import { type RemoteArtifactProjection,remoteArtifactReasons } from './remoteArtifactProjection';
import { initializeAvailabilityProjectionSources, initializeAvailabilitySource, markAvailabilityControl, touchAvailabilityControl } from './remoteAvailabilitySource';
import type { InboxEntry } from './remoteBridge';
import { isCloudSyncExcludedOwnershipSource, isCloudSyncExcludedSession, preserveImOrigins, prunePristineExcludedRemoteSyncRows, shouldSuppressRemoteUpload } from './remoteCloudSyncPolicy';
import { replaceCoreTrigger } from './remoteCoreTriggers';
import { REMOTE_EXECUTION_HEALTH_TABLES, RemoteDatabaseHealth } from './remoteDatabaseHealth';
import { RemoteDeletionSyncKind } from './remoteDeletionSyncPolicy';
import { hasRemoteDeletionAdoption, initializeRemoteDeletionSync, isRemoteDeletionSettled, reconcileRemoteDeletionSync, type RemoteDeletionSyncContext } from './remoteDeletionSyncState';
import { initializeDeliveryReceipts } from './remoteDeliveryLedger';
import { matchesProjectedArtifact } from './remoteDeliveryOutcome';
import { ensureRecentDesktopInputJobs } from './remoteDesktopInputJobs';
import { samePersistedRemoteEnvironment } from './remoteEnvironmentMigration';
import { RemoteHistoryStore } from './remoteHistoryStore';
import { liveRunFinished } from './remoteLiveFinalization';
import { acknowledgeRemoteSessionDeletion } from './remoteLocalGc';
import { remotePerformance, RemotePerformanceStage } from './remotePerformanceLog';
import { RemoteProjectionCoordinator } from './remoteProjectionCoordinator';
import { finishProjectionFault, grantProjectionProbe, initializeProjectionFaults, projectionFault, recordProjectionFault } from './remoteProjectionFaults';
import { initializeRemoteProjectionSchema } from './remoteProjectionSchema';
import type { ProjectionWork } from './remoteProjectionWorker';
import { hasNoRemotePublicationAuthority } from './remotePublicationEvidence';
import { RemotePublicationKind, RemotePublicationOrigins } from './remotePublicationOrigins';
import { type QuestionEvidenceAuthenticator,questionIdSql,questionSessionSql, RemoteQuestionEvidence, remoteQuestionEvidenceDigest } from './remoteQuestionEvidence';
import { replyInputModel, replyMessageModelLabel, type ReplyModelPresetNames,replyModelPresetNames } from './remoteReplyModel';
import { isPublicReplyMessage, redactReplyText, replyAppendDelta, replyBlockId, replyBlocks, replyChunks, replyToolCallId, replyToolState, replyUserText, streamingReplyPrefix, trimTrailingUnsafeReplyText } from './remoteReplyProjection';
import { RemoteSyncStateError, retentionEventId, retentionSequence, safeSourceSequence } from './remoteRetention';
import type { RemoteSecurityCommit } from './remoteSecurityJournal';
import { fitExpertSessionPreview, SessionTitlePrefix, syncedSessionTitle } from './remoteSessionPreview';
import { remoteDiagnosticLog, remoteLogMessage, remoteSyncErrorMetadata } from './remoteSyncLog';
import { type RemoteSyncRepairCandidate, RemoteSyncRepairKind } from './remoteSyncRepair';
import { activeRemoteSyncTargetContext } from './remoteSyncTargetStore';
import { hasTaskUsageRunOrigin, isInheritedTaskUsage, readTaskUsageState, remoteTaskUsage, remoteTurnUsage, taskUsageForkAt, taskUsageVisible } from './remoteTaskCredits';
import { RemoteTaskDataError } from './remoteTaskSyncState';

export interface ProjectionRecord { eventType: string; payload: Record<string, any> }
export interface RemoteEvent extends ProjectionRecord { eventId: string; sourceSeq: string; occurredAt: string }
export interface CoreRemoteBinding {
  local_id: string; session_id: string; device_id: string; sync_environment: string | null; migration_frozen: number;
}
export interface SyncRow extends CoreRemoteBinding {
  local_id: string; session_id: string; device_id: string; source_seq: number; ack_seq: number;
  server_seq: string; needs_snapshot: number;
  sync_environment: string | null; sync_protocol_version: number; stream_epoch: string | null; source_purge_seq: string; event_purge_seq: string; migration_frozen: number;
}
export interface RemoteRun {
  runId: string; status: RemoteRunStatusValue; statusVersion: string;
  startedAt: string | null; finishedAt: string | null; error: ReturnType<typeof remoteError> | null;
}
export interface SessionOwnershipRecord {
  session_id: string; owner_user_id: string; owner_scope_key: string;
  ownership_status: string; source: string; created_at: number;
}
export const LocalDispatchPhase = { Prepared: 'prepared', Dispatching: 'dispatching', NotDispatched: 'known_not_dispatched' } as const;
export const LocalDispatchOrigin = { Local: 'local', Mobile: 'mobile', Im: 'im', Cron: 'cron', Unknown: 'unknown' } as const;
interface MobileOriginEvidence { inboxKey: string; deviceId: string; targetId: string | null; claimId: string; claimTokenHash: string; journal: RemoteSecurityCommit; operation: { owner: RemoteOwner; commandId: string; requestHash: string; sessionId: string; runId: string; phase: string; inboxKey: string } }
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const projectionModeKey = (environment: string, owner: RemoteOwner, deviceId: string): string =>
  `projectionMode:${JSON.stringify([environment, owner.userId, owner.scopeKey, deviceId])}`;

// A legacy restore can retain a dispatch or history row without its remote-to-local mapping.
// Keep lookups bounded even while unrelated sessions are writing. Invalid current rows still block absence proofs.
const executionStateRange = "(key GLOB 'run:*' OR key GLOB 'runHistory:*' OR key GLOB 'gatewayRun:*')";
const executionStateRunId = `CASE WHEN octet_length(value)<=1048576 AND json_valid(value) THEN CASE
  WHEN key GLOB 'gatewayRun:*' THEN json_extract(value,'$.remoteRunId')
  WHEN json_type(value,'$.runId')='text' THEN json_extract(value,'$.runId') END END`;
// Keep the immutable command identity searchable after a later turn replaces the dispatch row.
const executionCommandId = `CASE WHEN octet_length(evidence_json)<=1048576 AND json_valid(evidence_json)
  THEN CASE WHEN length(json_extract(evidence_json,'$.mobile.operation.commandId')) BETWEEN 1 AND 128
    THEN json_extract(evidence_json,'$.mobile.operation.commandId') END END`;
const pendingApprovalSql = `(key GLOB 'approval:*' OR key GLOB 'localApprovalBlocker:*')
  AND CASE WHEN json_valid(value) THEN json_extract(value,'$.status') END='pending'`;
const preview = (text: string): string => trimTrailingUnsafeReplyText(Buffer.from(text).subarray(0, 3000).toString('utf8').replace(/\uFFFD$/u, ''));
const iso = (value: number): string => new Date(value).toISOString();
const publicMessage = (row: any): boolean => {
  if (!['user', 'assistant', 'tool_use', 'tool_result'].includes(row.type)) return false;
  try { return JSON.parse(row.metadata || '{}').isThinking !== true; } catch { return row.type === 'user'; }
};
const shortName = (value: unknown): string => trimTrailingUnsafeReplyText(String(value || '').slice(0, 128));
const publicText = (value: unknown): string => redactReplyText(String(value || '').replace(/<think(?:ing)?>[\s\S]*?(<\/think(?:ing)?>|$)/gi, '').replace(/(?:file|lobster-artifact):\/\/[^\s)]+/gi, '[desktop file]'));

const desktopInputReason = (job: { reason?: unknown; snapshot?: unknown }, captureReason?: unknown): string => {
  for (const reason of [job.reason, captureReason]) {
    if (typeof reason !== 'string') continue;
    if (remoteArtifactReasons.has(reason)) return reason;
    if (reason === 'ASSET_MISSING') return 'FILE_MISSING';
    if (reason === 'ASSET_FILE_CHANGED') return RemoteFileReason.Source;
  }
  return job.snapshot ? RemoteFileReason.Transfer : RemoteFileReason.Source;
};

/** Native SQLite transactions commit synchronously; no deferred persistence is allowed here. */
export class RemoteStore {
  readonly history: RemoteHistoryStore;
  readonly questionEvidence: RemoteQuestionEvidence;
  private controlAdmission: (() => boolean) | null = null;
  private independentControlReady: ((sessionId: string) => boolean) | null = null;
  setIndependentControlReady(check: (sessionId: string) => boolean): void { this.independentControlReady = check; }
  isIndependentControlReady(sessionId: string): boolean {
    try { return this.independentControlReady?.(sessionId) ?? false; } catch { return false; }
  }
  private taskAdmission: ((id: string) => boolean) | null = null;
  private taskProjectionEligibility: ((id: string) => boolean) | null = null;
  private projectionCandidateOffset = 0;
  private projectionPriorityIds: string[] = [];
  private readonly mobileCreates = new Map<string, { owner: RemoteOwner; until: number;
    published?: { work: ProjectionWork; revision: number; sourceSeq: number; epoch: number; sessionId: string } }>();
  interactivePrioritySessionIds(owner: RemoteOwner): string[] {
    const decisions = this.decisionPrioritySessionIds(owner);
    if (decisions.length) return decisions;
    const recent: string[] = [];
    for (const [id, task] of this.mobileCreates) {
      if (task.until <= Date.now()) this.mobileCreates.delete(id);
      else if (sameOwner(owner, task.owner)) recent.push(id);
    }
    return recent;
  }
  private readonly recentDecisions = new Map<string, number>();
  decisionPrioritySessionIds(owner: RemoteOwner): string[] {
    const now = Date.now();
    for (const [id, until] of this.recentDecisions) if (until <= now) this.recentDecisions.delete(id);
    // An approval may wait through several imports. Its first snapshot keeps
    // priority across retries and restarts until the decision closes or the first snapshot is acknowledged.
    const pending = this.db.prepare(`WITH approvals AS (
      SELECT key,substr(key,instr(key,':')+1) AS session_and_request,json_extract(value,'$.runId') AS run_id
      FROM remote_state INDEXED BY idx_remote_pending_approval WHERE ${pendingApprovalSql}
    ) SELECT DISTINCT s.local_id FROM approvals a
      JOIN remote_sync s ON s.local_id=substr(a.session_and_request,1,instr(a.session_and_request,':')-1)
      JOIN cowork_session_ownership o ON o.session_id=s.local_id
      JOIN remote_state r ON r.key='run:'||s.local_id
      LEFT JOIN remote_decision_bindings b ON b.key=a.key
      WHERE s.needs_snapshot=1 AND s.ack_seq=0 AND s.server_seq='0'
        AND o.ownership_status='confirmed' AND o.owner_user_id=? AND o.owner_scope_key=?
        AND (b.key IS NULL OR (b.owner_hash=? AND b.run_id=a.run_id))
        AND CASE WHEN json_valid(r.value) THEN json_extract(r.value,'$.runId')=a.run_id
          AND json_extract(r.value,'$.status') NOT IN (SELECT value FROM json_each(?)) END`)
      .all(owner.userId, owner.scopeKey, payloadHash(owner), JSON.stringify([...terminal])) as Array<{ local_id: string }>;
    return [...new Set([...this.recentDecisions.keys(), ...pending.map(row => row.local_id)])];
  }
  private prioritizeDecision(id: string): void {
    this.recentDecisions.delete(id);
    this.recentDecisions.set(id, Date.now() + 60_000);
    if (this.recentDecisions.size > 16) this.recentDecisions.delete(this.recentDecisions.keys().next().value!);
    this.projectionCandidateOffset = 0;
  }
  private readonly projectionFaultEpochs = new WeakMap<ProjectionWork, string | null>();
  setControlAdmission(check: () => boolean): void { this.controlAdmission = check; }
  areControlsAdmitted(): boolean { try { return this.controlAdmission?.() ?? true; } catch { return false; } }
  setTaskAdmission(check: (id: string) => boolean): void { this.taskAdmission = check; }
  isTaskAdmitted(id: string): boolean { try { return !this.isRunIsolated(id) && (this.taskAdmission?.(id) ?? true); } catch { return false; } }
  setTaskProjectionEligibility(check: (id: string) => boolean): void { this.taskProjectionEligibility = check; }
  private canProjectTask(id: string): boolean {
    try { return !this.hasIndependentHistoryFence(id) && !shouldSuppressRemoteUpload(this.db, id) && this.isTaskAdmitted(id) && (this.taskProjectionEligibility?.(id) ?? true); } catch { return false; }
  }
  private securityRecoveryRequired = false;
  private ownershipSigner: ((sessionId: string, userId: string, scopeKey: string, operationId: string) => string) | null = null;
  setSecurityRecoveryRequired(required: boolean): void {
    this.securityRecoveryRequired = required || this.hasUnclassifiedRunCorruption() || !this.questionEvidence.healthy();
  }
  private hasUnclassifiedRunCorruption(): boolean {
    for (const row of this.db.prepare("SELECT key,value FROM remote_corrupt_state WHERE key LIKE 'run:%'").iterate() as Iterable<{ key: string; value: string }>) {
      const isolated = this.db.prepare('SELECT corrupt_hash FROM remote_run_isolation WHERE session_id=?').get(row.key.slice(4)) as { corrupt_hash: string } | undefined;
      const current = this.db.prepare('SELECT value FROM remote_state WHERE key=?').get(row.key) as { value: string } | undefined;
      if (!isolated || isolated.corrupt_hash !== payloadHash(row.value) || current?.value !== row.value) return true;
    }
    return false;
  }
  isRunIsolated(sessionId: string): boolean {
    return !!this.isRunIsolatedStmt.get(sessionId);
  }
  /** Only called after physical health, external journal and ownership signatures were verified. */
  classifyRunCorruption(verifyOwner: (sessionId: string, owner: RemoteOwner) => boolean, after = '', verifyCommit?: (record: RemoteSecurityCommit) => boolean): string | null {
    const rows = this.db.prepare("SELECT key,value FROM remote_corrupt_state WHERE key LIKE 'run:%' AND key>? ORDER BY key LIMIT 32").all(after) as Array<{ key: string; value: string }>;
    for (const row of rows) {
      const sessionId = row.key.slice(4);
      try {
        const owner = this.owner(sessionId);
        if (!owner || !verifyOwner(sessionId, owner)) continue;
        const dispatch = this.db.prepare('SELECT run_id,origin,owner_hash FROM local_execution_dispatch WHERE session_id=?').get(sessionId) as { run_id: string; origin: string; owner_hash: string } | undefined;
        if (!dispatch || dispatch.owner_hash !== payloadHash(owner)) continue;
        const fact = this.db.prepare('SELECT origin,owner_hash,evidence_json FROM local_execution_origin WHERE session_id=? AND run_id=?').get(sessionId, dispatch.run_id) as { origin: string; owner_hash: string; evidence_json: string } | undefined;
        if (!fact || fact.origin !== dispatch.origin || fact.owner_hash !== dispatch.owner_hash) continue;
        const evidence = JSON.parse(fact.evidence_json) as { requestHash?: string; sourceId?: string; gatewayRunId?: string; mobile?: MobileOriginEvidence };
        if (fact.origin === LocalDispatchOrigin.Local) {
          if (!/^[a-f0-9]{64}$/u.test(evidence.requestHash || '') || this.get(`runCommand:${sessionId}`) !== null) continue;
        } else if (fact.origin === LocalDispatchOrigin.Im || fact.origin === LocalDispatchOrigin.Cron) {
          if (!evidence.sourceId || !evidence.gatewayRunId || !sameOwner(owner, this.sourceOwner(evidence.sourceId)) || this.get(`runCommand:${sessionId}`) !== null) continue;
          const mapping = this.get<{ runId: string; remoteRunId: string }>(`gatewayRun:${sessionId}`);
          if (mapping?.runId !== evidence.gatewayRunId || mapping.remoteRunId !== dispatch.run_id) continue;
        } else if (fact.origin === LocalDispatchOrigin.Mobile) {
          if (!evidence.mobile || !verifyCommit?.(evidence.mobile.journal) || !this.mobileOriginMatches(sessionId, dispatch.run_id, owner, evidence.mobile)) continue;
        } else continue; // Legacy evidence never turns absence into proof of local execution.
        const history = this.get<RemoteRun>(`runHistory:${sessionId}:${dispatch.run_id}`);
        if (!history || history.runId !== dispatch.run_id || !/^[1-9][0-9]*$/u.test(history.statusVersion)) continue;
        const current = this.db.prepare('SELECT value FROM remote_state WHERE key=?').get(row.key) as { value: string } | undefined;
        if (current?.value !== row.value) continue;
        this.db.prepare('INSERT OR REPLACE INTO remote_run_isolation VALUES (?,?,?,?)').run(sessionId, dispatch.run_id, payloadHash(row.value), fact.origin);
      } catch { /* Missing or conflicting positive evidence keeps the shared fence. */ }
    }
    return rows.length === 32 ? rows.at(-1)!.key : null;
  }
  needsSecurityRecovery(): boolean { return this.securityRecoveryRequired; }
  setOwnershipSigner(signer: NonNullable<RemoteStore['ownershipSigner']>): void { this.ownershipSigner = signer; }
  private signOwnership(sessionId: string, owner: RemoteOwner): void {
    const operationId = randomUUID();
    if (this.ownershipSigner) {
      try {
        const signature = this.ownershipSigner(sessionId, owner.userId, owner.scopeKey, operationId);
        this.put(`ownershipProof:${sessionId}`, { operationId, signature });
        return;
      } catch (error) {
        // The authenticated local owner is core data. An unavailable remote signer cannot discard it.
        console.warn('[RemoteSecurity] Ownership signing deferred', error);
      }
    }
    let databaseId: string | null = null;
    try { databaseId = this.get<string>('databaseInstance'); } catch { /* Preserve invalid installation evidence for remote recovery. */ }
    this.db.prepare('INSERT OR REPLACE INTO remote_ownership_pending VALUES (?,?,?,?,?)').run(sessionId, owner.userId, owner.scopeKey, operationId, databaseId);
  }
  private readonly dispatchBootId = randomUUID();
  private recoveringRuns = false;
  private runRecovery: Promise<void> = Promise.resolve();
  private runtimeTouchedSessions = new Set<string>();
  private depth = 0;
  private readonly commitObservers: Array<() => void> = [];
  private changeVersion = 0;
  private publishing = false;
  private artifactTracking = false;
  private deletionProjectionSupported = false;
  private approvalProjectionSupported = false;
  private questionProjectionSupported = false;
  private inputProjectionSupported = false;
  private permissionSupported = false;
  private permissionDefault?: string;

  get projectedPermissionDefault(): string | undefined {
    return this.permissionSupported ? this.permissionDefault : undefined;
  }

  setPermissionProjectionSupported(enabled: boolean): void {
    const key = `permissionProjectionMode:${this.projectionIdentity?.key || 'default'}`;
    const previous = this.get<string>(key) || null;
    const next = enabled ? this.permissionDefault ?? null : null;
    this.permissionSupported = enabled;
    if (previous !== next) {
      this.transaction(() => {
        const inherited = previous && next
          ? this.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=? AND permission_preset IS NULL') : null;
        for (const { session_id } of this.projectionSessions()) {
          if (inherited) {
            if (inherited.get(session_id)) this.permissionChanged(session_id);
          } else {
            this.markProjectionDirty(session_id);
            touchAvailabilityControl(this.db, session_id);
          }
        }
        this.put(key, next);
      });
    }
  }

  setPermissionDefault(preset: string): void {
    if (this.permissionDefault === preset) return;
    this.permissionDefault = preset;
    if (this.permissionSupported) {
      this.setPermissionProjectionSupported(true);
      // There may be no inherited sessions to dirty on a new desktop.
      this.afterCommit(() => this.wake(true));
    }
  }

  permissionChanged(sessionId: string): void {
    this.bumpControl(sessionId);
  }
  private replyModelLabelSupported = false;
  private modelPresetNames?: ReplyModelPresetNames;
  private fileProjectionSupported = false;
  private replyProjectionSupported = false;
  private taskCreditsProjectionSupported = false;
  private turnDetailsSupported = false;
  private taskCreditsSourceVersion: string | undefined;
  private projectionIdentity: { key: string; environment: string; owner: RemoteOwner; deviceId: string } | null = null;
  private fileEnvironment: string | null = null;
  private fileTerminalBoundary: ((sessionId: string, runId: string, userStopped?: boolean) => void) | null = null;
  private artifactProjection: ((sessionId: string, messageId: string) => RemoteArtifactProjection[]) | null = null;
  private approvalLifecycle: { expire(now: number): void; close(sessionId: string, runId: string, status: string): void } | null = null;
  private advanceCheckpoint: (() => number) | null = null;
  private enabledOwner: RemoteOwner | null = null;
  private wake: (urgent?: boolean, localId?: string) => void = () => undefined;
  private urgentReplyChange = false;
  private agentSummary: ((sessionId: string, owner: RemoteOwner) => RemoteAgentSummary | null) | null = null;

  readonly publicationOrigins: RemotePublicationOrigins;
  private readonly databaseHealth: RemoteDatabaseHealth | null;
  private projector: RemoteProjectionCoordinator | null = null;
  private readonly projectionTargetContexts = new WeakMap<ProjectionWork, string>();
  private readonly getStmt: Database.Statement;
  private readonly hasStateKeyStmt: Database.Statement;
  private readonly executionEvidenceStmt: Database.Statement;
  private readonly mobileCommandEvidenceStmt: Database.Statement;
  private readonly ownerStmt: Database.Statement;
  private readonly ownershipRecordStmt: Database.Statement;
  private readonly controlBindingStmt: Database.Statement;
  private readonly syncStmt: Database.Statement;
  private readonly isRunIsolatedStmt: Database.Statement;
  constructor(readonly db: Database.Database, private readonly options: { deferredProjection?: boolean; restoreRuns?: boolean; projectionWorkerPath?: string; deferSynchronization?: boolean; canReadAnonymousSession?(id: string, actor: RemoteOwner | null): boolean } = {}) {
    this.publicationOrigins = new RemotePublicationOrigins(db);
    this.history = new RemoteHistoryStore(this);
    this.databaseHealth = options.deferredProjection && db.name !== ':memory:' && options.restoreRuns !== false
      ? new RemoteDatabaseHealth(db.name, { tables: REMOTE_EXECUTION_HEALTH_TABLES }) : null;
    // Core ownership, execution, ACK/identity and source revisions migrate atomically.
    // A failed core migration must never leave an apparently usable half-upgraded store.
    db.transaction(() => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS remote_corrupt_state(key TEXT PRIMARY KEY,value TEXT NOT NULL,detected_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS local_execution_dispatch(session_id TEXT PRIMARY KEY,run_id TEXT NOT NULL,origin TEXT NOT NULL,
        owner_hash TEXT NOT NULL,boot_id TEXT NOT NULL,phase TEXT NOT NULL,version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS local_execution_origin(session_id TEXT NOT NULL,run_id TEXT NOT NULL,origin TEXT NOT NULL,
        owner_hash TEXT NOT NULL,evidence_json TEXT NOT NULL,PRIMARY KEY(session_id,run_id));
      CREATE TABLE IF NOT EXISTS remote_run_isolation(session_id TEXT PRIMARY KEY,run_id TEXT NOT NULL,corrupt_hash TEXT NOT NULL,origin TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_decision_bindings(key TEXT PRIMARY KEY,session_id TEXT NOT NULL,run_id TEXT NOT NULL,
        owner_hash TEXT NOT NULL,body_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_session_revisions(session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, dirty_at INTEGER NOT NULL, clean_revision INTEGER NOT NULL DEFAULT 0);

      CREATE TABLE IF NOT EXISTS remote_ownership_pending(session_id TEXT PRIMARY KEY,owner_user_id TEXT NOT NULL,owner_scope_key TEXT NOT NULL,operation_id TEXT NOT NULL,database_id TEXT);
      CREATE TABLE IF NOT EXISTS remote_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_remote_pending_approval ON remote_state(key) WHERE ${pendingApprovalSql};
      CREATE INDEX IF NOT EXISTS idx_remote_dispatch_run ON local_execution_dispatch(run_id);
      CREATE INDEX IF NOT EXISTS idx_remote_origin_run ON local_execution_origin(run_id);
      CREATE INDEX IF NOT EXISTS idx_remote_mobile_command ON local_execution_origin(${executionCommandId}) WHERE origin='mobile';
      CREATE INDEX IF NOT EXISTS idx_remote_isolated_run ON remote_run_isolation(run_id);
      CREATE INDEX IF NOT EXISTS idx_remote_execution_state ON remote_state(${executionStateRunId},key) WHERE ${executionStateRange};
      CREATE TABLE IF NOT EXISTS remote_write_context (id INTEGER PRIMARY KEY CHECK(id=1), trusted INTEGER NOT NULL);
      INSERT OR IGNORE INTO remote_write_context VALUES (1,0);
      CREATE TABLE IF NOT EXISTS cowork_session_ownership (
        session_id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, owner_scope_key TEXT NOT NULL,
        ownership_status TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_cowork_session_ownership_owner
        ON cowork_session_ownership(owner_user_id, owner_scope_key, ownership_status, session_id);

      CREATE TABLE IF NOT EXISTS remote_sync (
        local_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, device_id TEXT NOT NULL DEFAULT '',
        source_seq INTEGER NOT NULL DEFAULT 0, ack_seq INTEGER NOT NULL DEFAULT 0,
        server_seq TEXT NOT NULL DEFAULT '0', needs_snapshot INTEGER NOT NULL DEFAULT 1);
      CREATE INDEX IF NOT EXISTS idx_remote_sync_session_id ON remote_sync(session_id);

      CREATE TABLE IF NOT EXISTS remote_source_owner (source_id TEXT PRIMARY KEY, owner_json TEXT NOT NULL);
    `);
    if (this.sessionHasUpdatedAt()) {
      db.exec('CREATE INDEX IF NOT EXISTS idx_cowork_sessions_updated_at ON cowork_sessions(updated_at DESC, id)');
    }
    if (!(db.prepare('PRAGMA table_info(remote_session_revisions)').all() as Array<{ name: string }>).some(column => column.name === 'clean_revision')) db.exec('ALTER TABLE remote_session_revisions ADD COLUMN clean_revision INTEGER NOT NULL DEFAULT 0');
    const syncColumns = new Set((db.prepare('PRAGMA table_info(remote_sync)').all() as Array<{ name: string }>).map(column => column.name));
    for (const [name, declaration] of Object.entries({ sync_environment: 'TEXT', sync_protocol_version: 'INTEGER NOT NULL DEFAULT 1', stream_epoch: 'TEXT',
      source_purge_seq: "TEXT NOT NULL DEFAULT '0'", event_purge_seq: "TEXT NOT NULL DEFAULT '0'", migration_frozen: 'INTEGER NOT NULL DEFAULT 0' })) {
      if (!syncColumns.has(name)) db.exec(`ALTER TABLE remote_sync ADD COLUMN ${name} ${declaration}`);
    }
    initializeAvailabilitySource(db);
    initializeRemoteDeletionSync(db);
    initializeDeliveryReceipts(db);
    // Upgrade old triggers before any local mutation; optional projections must never own core writes.
    db.transaction(() => {
      for (const table of ['cowork_sessions', 'cowork_messages']) {
        const sid = table === 'cowork_sessions' ? 'id' : 'session_id';
        for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
          const ref = operation === 'DELETE' ? 'OLD' : 'NEW';
          replaceCoreTrigger(db, `CREATE TRIGGER remote_revision_${table}_${operation.toLowerCase()}
            AFTER ${operation} ON ${table} BEGIN
            INSERT INTO remote_session_revisions(session_id,revision,dirty_at) VALUES (${ref}.${sid},1,CAST(strftime('%s','now') AS INTEGER)*1000)
            ON CONFLICT(session_id) DO UPDATE SET dirty_at=CASE WHEN revision=clean_revision THEN excluded.dirty_at ELSE dirty_at END,revision=revision+1; END;`);
          db.exec(`DROP TRIGGER IF EXISTS remote_content_${table}_${operation.toLowerCase()}`);
          replaceCoreTrigger(db, `CREATE TRIGGER remote_${table}_${operation.toLowerCase()} AFTER ${operation} ON ${table} BEGIN
            UPDATE cowork_session_ownership SET ownership_status='quarantined'
            WHERE session_id=${ref}.${sid} AND (SELECT trusted FROM remote_write_context WHERE id=1)=0; END;`);
        }
      }
      this.artifactTracking = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='library_local_artifacts'").get();
      let artifactTriggersChanged = false;
      if (this.artifactTracking) for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
        const ref = operation === 'DELETE' ? 'OLD' : 'NEW';
        db.exec(`DROP TRIGGER IF EXISTS remote_content_library_relation_${operation.toLowerCase()};
          DROP TRIGGER IF EXISTS remote_content_library_artifact_${operation.toLowerCase()};
          `);
        const messageRefs = operation === 'UPDATE' ? ['OLD', 'NEW'] : [ref];
        // Verification timestamps change on ordinary index reads; only visible card changes dirty live messages.
        const relationGuard = operation === 'UPDATE'
          ? ' AND (OLD.artifact_id IS NOT NEW.artifact_id OR OLD.session_id IS NOT NEW.session_id OR OLD.last_message_id IS NOT NEW.last_message_id)' : '';
        const artifactGuard = operation === 'UPDATE'
          ? ' AND (OLD.file_name IS NOT NEW.file_name OR OLD.size_bytes IS NOT NEW.size_bytes OR OLD.availability IS NOT NEW.availability)' : '';
        const relationChanged = replaceCoreTrigger(db, `CREATE TRIGGER remote_library_relation_${operation.toLowerCase()} AFTER ${operation} ON library_artifact_sessions BEGIN
          INSERT INTO remote_session_revisions(session_id,revision,dirty_at) VALUES (${ref}.session_id,1,CAST(strftime('%s','now') AS INTEGER)*1000)
          ON CONFLICT(session_id) DO UPDATE SET revision=revision+1;
          INSERT INTO remote_live_revisions(session_id,object_id,revision,deleted)
          SELECT session_id,id,1,0 FROM cowork_messages WHERE (${messageRefs.map(value => `(session_id=${value}.session_id AND id=${value}.last_message_id)`).join(' OR ')})${relationGuard}
          ON CONFLICT(session_id,object_id) DO UPDATE SET revision=revision+1; END;`);
        const artifactChanged = replaceCoreTrigger(db, `CREATE TRIGGER remote_library_artifact_${operation.toLowerCase()} AFTER ${operation} ON library_local_artifacts BEGIN
          INSERT INTO remote_session_revisions(session_id,revision,dirty_at)
          SELECT session_id,1,CAST(strftime('%s','now') AS INTEGER)*1000 FROM library_artifact_sessions WHERE artifact_id=${ref}.id
          ON CONFLICT(session_id) DO UPDATE SET revision=revision+1;
          INSERT INTO remote_live_revisions(session_id,object_id,revision,deleted)
          SELECT m.session_id,m.id,1,0 FROM library_artifact_sessions r
          JOIN cowork_messages m ON m.session_id=r.session_id AND m.id=r.last_message_id WHERE r.artifact_id=${ref}.id${artifactGuard}
          ON CONFLICT(session_id,object_id) DO UPDATE SET revision=revision+1; END;`);
        artifactTriggersChanged ||= relationChanged || artifactChanged;
      }
      // Repair cards missed before this trigger upgrade, once. Read identity metadata only;
      // this neither discovers/uploads historical files nor re-executes a run.
      if (artifactTriggersChanged) db.exec(`INSERT INTO remote_live_revisions(session_id,object_id,revision,deleted)
        SELECT DISTINCT m.session_id,m.id,1,0 FROM library_artifact_sessions r
        JOIN cowork_messages m ON m.session_id=r.session_id AND m.id=r.last_message_id WHERE r.last_message_id IS NOT NULL
        ON CONFLICT(session_id,object_id) DO UPDATE SET revision=revision+1;`);
    })();
    db.prepare('UPDATE remote_write_context SET trusted=0 WHERE id=1').run();
    })();
    this.getStmt = db.prepare('SELECT value FROM remote_state WHERE key=?');
    this.hasStateKeyStmt = db.prepare('SELECT 1 FROM remote_state WHERE key=?');
    this.mobileCommandEvidenceStmt = db.prepare(`SELECT 1 FROM local_execution_origin INDEXED BY idx_remote_mobile_command
      WHERE origin='mobile' AND ${executionCommandId}=@commandId AND owner_hash=@ownerHash
        AND (session_id=@sessionId OR CASE WHEN json_valid(evidence_json) THEN json_extract(evidence_json,'$.mobile.deviceId') END=@deviceId)
      LIMIT 1`);
    this.executionEvidenceStmt = db.prepare(`SELECT 1 FROM local_execution_dispatch WHERE run_id=@runId
      UNION ALL SELECT 1 FROM local_execution_origin WHERE run_id=@runId
      UNION ALL SELECT 1 FROM remote_run_isolation WHERE run_id=@runId
      UNION ALL SELECT 1 FROM remote_state INDEXED BY idx_remote_execution_state
        WHERE ${executionStateRange} AND ${executionStateRunId}=@runId
      UNION ALL SELECT 1 FROM remote_state INDEXED BY idx_remote_execution_state
        WHERE ${executionStateRange} AND ${executionStateRunId} IS NULL
          AND ((@requireHistory AND key GLOB 'run:*') OR (key GLOB 'runHistory:*' AND substr(key,-length(@runId)-1)=':'||@runId))
      LIMIT 1`);
    this.ownerStmt = db.prepare("SELECT owner_user_id,owner_scope_key FROM cowork_session_ownership WHERE session_id=? AND ownership_status='confirmed'");
    this.ownershipRecordStmt = db.prepare('SELECT * FROM cowork_session_ownership WHERE session_id=?');
    this.controlBindingStmt = db.prepare('SELECT local_id,session_id,device_id,sync_environment,migration_frozen FROM remote_sync WHERE local_id=?');
    this.syncStmt = db.prepare('SELECT * FROM remote_sync WHERE local_id=?');
    this.isRunIsolatedStmt = db.prepare('SELECT 1 FROM remote_run_isolation WHERE session_id=?');
    this.questionEvidence = new RemoteQuestionEvidence(this);
    preserveImOrigins(db);
    try { prunePristineExcludedRemoteSyncRows(db); }
    catch (error) { console.warn('[RemoteSync] Pristine automation sync pruning deferred', error); }
    if (!options.deferSynchronization) {
      try { this.initializeSynchronization(); }
      catch (error) { console.warn('[RemoteSync] Optional synchronization initialization deferred', error); }
    }
    // Large histories are reconciled in bounded pages after the shell can start.
    if (options.restoreRuns !== false) {
      if (options.deferredProjection) {
        this.recoveringRuns = true;
        this.runRecovery = new Promise(resolve => {
          let cursor = 'run:';
          const step = (): void => {
            if (!db.open) { this.recoveringRuns = false; resolve(); return; }
            try {
              const rows = db.prepare("SELECT key,value FROM remote_state WHERE key>? AND key<'run;' ORDER BY key LIMIT 50").all(cursor) as Array<{ key: string; value: string }>;
              this.recoverRunRows(rows);
              if (rows.length === 50) { cursor = rows.at(-1)!.key; setImmediate(step); return; }
            } catch { this.securityRecoveryRequired = true; }
            this.recoveringRuns = false; this.runtimeTouchedSessions.clear(); resolve();
          };
          setImmediate(step);
        });
      } else this.recoverRunRows(this.db.prepare("SELECT key,value FROM remote_state WHERE key LIKE 'run:%'").all() as Array<{ key: string; value: string }>);
    }
  }
  private synchronizationReady = false;
  private synchronizationClosed = false;
  private approvalExpiryCursor: string | undefined;
  private readonly messageBindings = new Map<string, { runId: string; commandId: string | null; owner: RemoteOwner | null }>();
  initializeSynchronization(): void {
    if (this.synchronizationReady) return;
    this.db.transaction(() => {
      RemoteHistoryStore.initializeCore(this.db);
      // Display/projection preferences can quarantine malformed old values. This optional
      // repair is deliberately outside construction of the desktop execution store.
      this.replyProjectionSupported = this.get<boolean>('replyProjectionMode') === true;
      this.questionProjectionSupported = this.get<boolean>('questionProjectionMode:default') === true;
      initializeAvailabilityProjectionSources(this.db);
      initializeRemoteProjectionSchema(this.db);
      // Old reply chunks and immutable events can contain pre-redaction text. Record
      // affected sessions without reading message bodies or changing assigned sequences.
      if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_privacy_rebuilds'").get()) {
        this.db.exec(`CREATE TABLE remote_privacy_rebuilds(session_id TEXT PRIMARY KEY, revision INTEGER);
          INSERT INTO remote_privacy_rebuilds(session_id) SELECT local_id FROM remote_sync`);
      }
      initializeProjectionFaults(this.db);
      this.db.exec('CREATE TABLE IF NOT EXISTS remote_projection_worker_budget(session_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,attempts INTEGER NOT NULL,window_start INTEGER NOT NULL,next_retry INTEGER NOT NULL)');
      if ((this.db.prepare("SELECT type FROM sqlite_master WHERE name='remote_projection_worker_budget'").get() as { type: string } | undefined)?.type !== 'table') throw new Error('REMOTE_PROJECTION_SCHEMA_INVALID');
      if (this.options.deferredProjection && this.options.restoreRuns !== false) this.projector ??= new RemoteProjectionCoordinator(this, this.options.projectionWorkerPath);
    })();
    this.synchronizationReady = true;
  }
  /** Rebuild only scheduling hints from atomic revisions. No ACK or immutable request is changed. */
  refreshProjectionHints(): void {
    if (!this.synchronizationReady) return;
    this.db.transaction(() => {
      const preferred = this.enabledOwner ? this.interactivePrioritySessionIds(this.enabledOwner) : [];
      const priority = preferred.length ? 'CASE WHEN r.session_id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END,' : '';
      const rows = this.db.prepare(`SELECT r.session_id,r.revision FROM remote_session_revisions r
        LEFT JOIN remote_projection_scan s ON s.session_id=r.session_id
        WHERE s.session_id IS NULL OR r.revision>s.revision ORDER BY ${priority}r.dirty_at,r.session_id LIMIT 128`)
        .all(...(preferred.length ? [JSON.stringify(preferred)] : [])) as Array<{ session_id: string; revision: number }>;
      for (const row of rows) {
        if (this.canProjectDeletion(row.session_id) && !this.isSyncClosed(row.session_id)) {
          this.db.prepare('INSERT OR IGNORE INTO remote_dirty VALUES (?)').run(row.session_id);
          this.db.prepare('INSERT OR IGNORE INTO remote_content_dirty VALUES (?)').run(row.session_id);
        }
        this.db.prepare(`INSERT INTO remote_projection_scan VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision`)
          .run(row.session_id, row.revision);
      }
    })();
  }
  private canProjectDeletion(sessionId: string): boolean {
    if (!this.db.prepare("SELECT 1 FROM remote_state WHERE key='localGcDeleted:'||?").get(sessionId)) return true;
    return reconcileRemoteDeletionSync(this, sessionId).kind === RemoteDeletionSyncKind.LegacyDelete;
  }
  private markProjectionDirty(sessionId: string): void {
    if (this.isSyncClosed(sessionId)) return;
    this.touchProjection(sessionId);
  }
  /** Core writers never require the optional projection schema. */
  clearProjectionHints(sessionId: string): void {
    if (!this.synchronizationReady) return;
    this.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run(sessionId);
    this.db.prepare('DELETE FROM remote_content_dirty WHERE session_id=?').run(sessionId);
  }
  private recoverRunRows(rows: Array<{ key: string; value: string }>): void {
    for (const row of rows) {
      const sessionId = row.key.slice('run:'.length);
      if (this.runtimeTouchedSessions.has(sessionId)) continue;
      try {
        const run = JSON.parse(row.value) as RemoteRun;
        if (!run || typeof run.runId !== 'string' || typeof run.status !== 'string' || !/^[1-9][0-9]*$/u.test(run.statusVersion)) throw new Error('Invalid run evidence');
        if (!terminal.has(run.status)) this.updateRun(sessionId, 'reconciling');
      } catch {
        this.db.prepare('INSERT OR IGNORE INTO remote_corrupt_state VALUES (?,?,?)').run(row.key, row.value, Date.now());
        this.securityRecoveryRequired = true;
        remoteDiagnosticLog('remote.record.quarantined', { localSessionId: sessionId, lane: 'control', reason: 'RECORD_INVALID' }, 'warn');
      }
    }
  }
  waitRunRecovery(): Promise<void> { return this.runRecovery; }

  private touchProjection(sessionId: string): void {
    this.db.prepare(`INSERT INTO remote_session_revisions(session_id,revision,dirty_at) VALUES (?,1,?)
      ON CONFLICT(session_id) DO UPDATE SET dirty_at=CASE WHEN revision=clean_revision THEN excluded.dirty_at ELSE dirty_at END,revision=revision+1`).run(sessionId, Date.now());
  }
  projectionRevision(sessionId: string): number {
    return (this.db.prepare('SELECT revision FROM remote_session_revisions WHERE session_id=?').get(sessionId) as { revision: number } | undefined)?.revision || 0;
  }
  projectionPublishing(sessionId: string): boolean { return !!this.db.prepare('SELECT 1 FROM remote_projection_publications WHERE session_id=?').get(sessionId); }
  retryProjections(): void { this.db.prepare('DELETE FROM remote_projection_failures').run(); }
  requestProjectionRecheck(sessionId: string): { accepted: boolean; reason?: string } {
    if (!this.synchronizationReady || this.isRunIsolated(sessionId) || this.hasIndependentHistoryFence(sessionId)) return { accepted: false, reason: 'REMOTE_PROJECTION_NOT_READY' };
    const failure = this.db.prepare('SELECT reason FROM remote_projection_failures WHERE session_id=?').get(sessionId) as { reason: string } | undefined;
    if (this.db.prepare('SELECT 1 FROM remote_projection_worker_budget WHERE session_id=? AND next_retry>?').get(sessionId, Date.now())) return { accepted: false, reason: 'REMOTE_PROJECTION_WORKER_COOLDOWN' };
    if (failure?.reason === 'REMOTE_PROJECTION_PUBLICATION_INVALID') {
      const publication = this.db.prepare('SELECT * FROM remote_projection_publications WHERE session_id=?').get(sessionId) as
        { path: string; source_seq: number; revision: number; digest: string } | undefined;
      try {
        const epoch = this.get<number>(`snapshotEpoch:${sessionId}`) ?? 0;
        const sync = this.sync(sessionId);
        if (!publication || !sync || !Number.isSafeInteger(epoch) || epoch < 0 || epoch >= Number.MAX_SAFE_INTEGER
          || !Number.isSafeInteger(publication.source_seq) || publication.source_seq < 0 || publication.source_seq > sync.source_seq
          || !Number.isSafeInteger(publication.revision) || publication.revision < 0
          || typeof publication.path !== 'string' || !publication.path || typeof publication.digest !== 'string' || !publication.digest) return { accepted: false, reason: failure.reason };
      } catch { return { accepted: false, reason: failure.reason }; }
    }
    if (!this.sync(sessionId) || this.isSyncClosed(sessionId)) return { accepted: false, reason: 'REMOTE_PROJECTION_NOT_READY' };
    this.db.transaction(() => {
      grantProjectionProbe(this.db, sessionId);
      this.db.prepare('UPDATE remote_projection_failures SET retry_at=? WHERE session_id=?').run(Date.now(), sessionId);
      this.db.prepare('INSERT OR IGNORE INTO remote_dirty VALUES (?)').run(sessionId);
    })();
    this.afterCommit(() => this.wake(true));
    return { accepted: true };
  }
  async closeSynchronization(): Promise<void> {
    this.synchronizationClosed = true;
    this.enabledOwner = null;
    try { await Promise.all([this.projector?.close(), this.databaseHealth?.close()]); }
    finally { this.history.dispose(); }
  }
  flushProjections(): Promise<void> {
    if (this.synchronizationClosed) return Promise.resolve();
    this.initializeSynchronization(); this.refreshProjectionHints();
    return this.projector?.flush() || Promise.resolve();
  }
  /** A working set must not move while the worker is publishing it in bounded batches. */
  async pauseSyncTargetProjection(): Promise<void> {
    this.enabledOwner = null;
    await this.projector?.settled();
  }
  configureDetachedProjection(work: ProjectionWork): void {
    this.permissionSupported = !!work.permissionDefault;
    this.permissionDefault = work.permissionDefault;
    this.modelPresetNames = work.modelPresetNames;
    this.replyModelLabelSupported = work.replyModelLabelSupported === true;
    this.taskCreditsProjectionSupported = work.taskCredits === true;
    this.turnDetailsSupported = work.turnDetails === true;
    this.taskCreditsSourceVersion = work.taskCreditsSourceVersion;
    this.enabledOwner = work.owner; this.approvalProjectionSupported = work.approval; this.questionProjectionSupported = work.questions; this.inputProjectionSupported = work.input;
    this.fileProjectionSupported = work.files; this.replyProjectionSupported = work.reply; this.fileEnvironment = work.environment; this.deletionProjectionSupported = work.deletions === true;
  }
  configureQuestionEvidence(authenticator: QuestionEvidenceAuthenticator): void { this.questionEvidence.configure(authenticator); }
  questionEvidenceHealthy(sessionId?: string, currentRunId?: string): boolean {
    const healthy = this.questionEvidence.healthy(sessionId, currentRunId);
    if (!healthy) this.securityRecoveryRequired = true;
    return healthy;
  }
  /** In-memory ordering only; all ownership, retry and publication guards remain intact. */
  prioritizeProjections(sessionIds: string[]): void {
    this.projectionPriorityIds = [...new Set(sessionIds)];
    this.projectionCandidateOffset = 0;
  }
  private hasSessionUpdatedAtColumn = false;
  private sessionHasUpdatedAt(): boolean {
    if (this.hasSessionUpdatedAtColumn) return true;
    const cols = this.db.prepare('PRAGMA table_info(cowork_sessions)').all() as Array<{ name: string }>;
    this.hasSessionUpdatedAtColumn = cols.some(col => col.name === 'updated_at');
    return this.hasSessionUpdatedAtColumn;
  }
  nextProjectionWork(): ProjectionWork | null {
    if (!this.questionEvidenceHealthy()) return null;
    if (!this.enabledOwner || !this.options.deferredProjection || this.securityRecoveryRequired) return null;
    const preferred = this.projectionPriorityIds.length ? this.projectionPriorityIds : this.interactivePrioritySessionIds(this.enabledOwner);
    const priority = preferred.length ? 'CASE WHEN d.session_id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END,' : '';
    const useUpdatedAt = this.sessionHasUpdatedAt();
    const query = this.db.prepare(`SELECT d.session_id FROM (
      SELECT session_id FROM remote_dirty UNION SELECT session_id FROM remote_projection_publications
    ) d JOIN cowork_session_ownership o ON o.session_id=d.session_id
      JOIN remote_sync s ON s.local_id=d.session_id LEFT JOIN remote_projection_failures f ON f.session_id=d.session_id
      LEFT JOIN remote_session_revisions r ON r.session_id=d.session_id
      ${useUpdatedAt ? 'LEFT JOIN cowork_sessions c ON c.id=d.session_id' : ''}
      WHERE o.ownership_status='confirmed' AND o.owner_user_id=? AND o.owner_scope_key=? AND s.migration_frozen=0
        AND NOT EXISTS (SELECT 1 FROM remote_projection_worker_budget b WHERE b.session_id=d.session_id AND b.next_retry>?)
        AND (f.session_id IS NULL OR (f.reason NOT IN ('REMOTE_PROJECTION_BUDGET','REMOTE_PROJECTION_PUBLICATION_INVALID') AND f.revision<>r.revision) OR f.retry_at<=?)
      ORDER BY ${priority}
        r.dirty_at,${useUpdatedAt ? 'COALESCE(c.updated_at,0) DESC,' : ''}d.session_id LIMIT 50 OFFSET ?`);
    const readCandidates = (offset: number): Array<{ session_id: string }> => query.all(this.enabledOwner!.userId, this.enabledOwner!.scopeKey,
      Date.now(), Date.now(), ...(priority ? [JSON.stringify(preferred)] : []), offset) as Array<{ session_id: string }>;
    let page = readCandidates(this.projectionCandidateOffset);
    if (!page.length && this.projectionCandidateOffset > 0) {
      this.projectionCandidateOffset = 0;
      page = readCandidates(0);
    }
    // A mobile task can become eligible again after its initial migration unfreezes.
    // The background cursor must still advance when every preferred task is blocked.
    const priorityHead = preferred.length && this.projectionCandidateOffset > 0
      ? readCandidates(0).filter(row => preferred.includes(row.session_id) && !page.some(item => item.session_id === row.session_id)) : [];
    const candidates = [...priorityHead, ...page];
    let skipped = 0;
    for (const { session_id: id } of candidates) {
      if (shouldSuppressRemoteUpload(this.db, id)) {
        this.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run(id);
        this.db.prepare('DELETE FROM remote_content_dirty WHERE session_id=?').run(id);
        skipped++;
        continue;
      }
      if (this.initialProjectionHeld(id) || !this.canProjectTask(id)) { skipped++; continue; }
      const publication = this.db.prepare('SELECT * FROM remote_projection_publications WHERE session_id=?').get(id) as
        { path: string; source_seq: number; revision: number; digest: string } | undefined;
      try {
        if (!this.canProjectDeletion(id)) { skipped++; continue; }
        if (this.isSyncClosed(id)) {
          this.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run(id);
          this.db.prepare('DELETE FROM remote_content_dirty WHERE session_id=?').run(id);
          if (publication) skipped++;
          continue;
        }
        const sync = this.sync(id)!;
        if (publication) {
          // Only this admitted task may reconcile an interrupted publication. A corrupt
          // epoch/evidence row must retain both its reserved sequences and original spool.
          const epoch = this.get<number>(`snapshotEpoch:${id}`) ?? 0;
          if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch >= Number.MAX_SAFE_INTEGER
            || !Number.isSafeInteger(publication.source_seq) || publication.source_seq < 0 || publication.source_seq > sync.source_seq
            || !Number.isSafeInteger(publication.revision) || publication.revision < 0
            || typeof publication.path !== 'string' || !publication.path || typeof publication.digest !== 'string' || !publication.digest) throw new Error('REMOTE_PROJECTION_PUBLICATION_INVALID');
          this.db.transaction(() => {
            this.requireSnapshot(id, 'publication_interrupted');
            this.db.prepare('INSERT OR IGNORE INTO remote_dirty VALUES (?)').run(id);
            this.db.prepare('DELETE FROM remote_projection_publications WHERE session_id=?').run(id);
          })();
        }
        if (this.deletionProjectionSupported) this.deletionGuard(id);
        if (!this.questionEvidenceHealthy(id)) return null;
        const work: ProjectionWork = { annotationLanguage: getLanguage(), modelPresetNames: replyModelPresetNames(), questionEvidenceDigest: remoteQuestionEvidenceDigest(this.db), database: this.db.name, target: '', sessionId: id, owner: { ...this.enabledOwner },
          deviceId: this.projectionIdentity?.deviceId || sync.device_id, environment: this.fileEnvironment || this.projectionIdentity?.environment || null,
          agent: this.agentSummary?.(id, this.enabledOwner) || null, approval: this.approvalProjectionSupported, questions: this.questionProjectionSupported,
          permissionDefault: this.projectedPermissionDefault, replyModelLabelSupported: this.replyModelLabelSupported, input: this.inputProjectionSupported, files: this.fileProjectionSupported, reply: this.replyProjectionSupported, taskCredits: this.taskCreditsProjectionSupported, turnDetails: this.turnDetailsSupported, deletions: this.deletionProjectionSupported };
        this.projectionTargetContexts.set(work, stableJson(activeRemoteSyncTargetContext(this, work.owner)));
        this.projectionFaultEpochs.set(work, projectionFault(this.db, id)?.epoch ?? null);
        // Rotate after service: a continuously dirty old task must not monopolize
        // the single projection worker. Explicit quit priority keeps its existing order.
        this.projectionCandidateOffset = preferred.includes(id) ? 0 : this.projectionCandidateOffset + Math.max(0, skipped - priorityHead.length) + 1;
        return work;
      } catch (error) {
        if (typeof (error as { code?: unknown })?.code === 'string' && /^SQLITE_(?:CORRUPT|NOTADB|FULL|IOERR)/u.test(String((error as { code: string }).code))) throw error;
        const reason = publication ? 'REMOTE_PROJECTION_PUBLICATION_INVALID' : error instanceof Error ? error.message : 'REMOTE_PROJECTION_FAILED';
        this.recordProjectionFailure(id, reason);
        // The history lane reports the failure for this task, even if the interrupted
        // publisher crashed after removing its former dirty marker.
        this.db.prepare('INSERT OR IGNORE INTO remote_dirty VALUES (?)').run(id);
        remoteDiagnosticLog('remote.record.quarantined', { localSessionId: id, lane: 'history', reason: 'RECORD_INVALID', error }, 'warn');
      }
    }
    this.projectionCandidateOffset = page.length < 50 ? 0 : this.projectionCandidateOffset + Math.max(0, skipped - priorityHead.length);
    return null;
  }
  projectionWorkCurrent(work: ProjectionWork): boolean {
    return !this.synchronizationClosed && (!this.projectionFaultEpochs.has(work) || this.projectionFaultEpochs.get(work) === (projectionFault(this.db, work.sessionId)?.epoch ?? null))
      && (!this.projectionTargetContexts.has(work) || this.projectionTargetContexts.get(work) === stableJson(activeRemoteSyncTargetContext(this, work.owner)))
      && this.canProjectTask(work.sessionId) && !this.isSyncClosed(work.sessionId) && sameOwner(work.owner, this.enabledOwner) && sameOwner(this.owner(work.sessionId), work.owner)
      && (!work.annotationLanguage || work.annotationLanguage === getLanguage())
      && (!work.modelPresetNames || stableJson(work.modelPresetNames) === stableJson(replyModelPresetNames()))
      && work.permissionDefault === this.projectedPermissionDefault && work.approval === this.approvalProjectionSupported && work.questions === this.questionProjectionSupported && work.input === this.inputProjectionSupported
      && (work.replyModelLabelSupported === true) === this.replyModelLabelSupported
      && (work.taskCredits === true) === this.taskCreditsProjectionSupported
      && (work.turnDetails === true) === this.turnDetailsSupported
      && work.files === this.fileProjectionSupported && work.reply === this.replyProjectionSupported && (work.deletions === true) === this.deletionProjectionSupported
      && work.deviceId === (this.projectionIdentity?.deviceId || this.sync(work.sessionId)?.device_id)
      && work.environment === (this.fileEnvironment || this.projectionIdentity?.environment || null);
  }
  projectIsolatedForTest(sessionId: string): void {
    try {
      this.db.transaction(() => {
        this.project(sessionId); this.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run(sessionId);
        this.db.prepare('DELETE FROM remote_content_dirty WHERE session_id=?').run(sessionId);
      })();
    } catch (error) { this.recordProjectionFailure(sessionId, error instanceof Error ? error.message : 'REMOTE_PROJECTION_FAILED'); }
  }
  recordProjectionFailure(sessionId: string, reason: string): void {
    recordProjectionFault(this.db, sessionId, reason, this.projectionRevision(sessionId),
      ['REMOTE_PROJECTION_BUDGET', 'REMOTE_PROJECTION_PUBLICATION_INVALID'].includes(reason) ? Number.MAX_SAFE_INTEGER : Date.now() + 30_000);
  }
  private readonly initialProjectionHolds = new Set<string>();
  holdInitialProjection(id: string): void { this.initialProjectionHolds.add(id); }
  releaseInitialProjection(id: string): void { this.initialProjectionHolds.delete(id); }
  initialProjectionHeld(id: string): boolean { return this.initialProjectionHolds.has(id); }

  rememberInitialProjection(work: ProjectionWork, revision: number, sourceSeq: number, epoch: number): void {
    const task = this.mobileCreates.get(work.sessionId);
    if (!task || task.until <= Date.now()) return;
    const row = this.sync(work.sessionId);
    if (row?.needs_snapshot && row.ack_seq === 0 && row.server_seq === '0' && !row.stream_epoch && row.source_seq === sourceSeq) {
      task.published = { work, revision, sourceSeq, epoch, sessionId: row.session_id };
    }
  }
  /** A completed publication is a consistent prefix even while the model writes its next revision.
   * Only the new mobile task can use it, under the same ownership, privacy and projection configuration. */
  initialMobileProjection(id: string): { revision: number } | null {
    const task = this.mobileCreates.get(id), cut = task?.published;
    if (!task || task.until <= Date.now() || !cut) return null;
    const row = this.sync(id);
    if (!row?.needs_snapshot || row.ack_seq || row.server_seq !== '0' || row.stream_epoch || row.migration_frozen
      || row.session_id !== cut.sessionId || row.source_seq !== cut.sourceSeq || this.projectionPublishing(id)
      || (this.get<number>(`snapshotEpoch:${id}`) || 0) !== cut.epoch || this.needsPrivacyRebuild(id)
      || !this.projectionWorkCurrent(cut.work) || !sameOwner(task.owner, this.owner(id))
      || stableJson(cut.work.agent) !== stableJson(this.currentAgentSummary(id))
      || !this.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(id)) return null;
    return { revision: cut.revision };
  }
  finishProjection(work: ProjectionWork, revision: number): void {
    this.db.prepare('DELETE FROM remote_privacy_rebuilds WHERE session_id=? AND revision<=?').run(work.sessionId, revision);
    finishProjectionFault(this.db, work.sessionId, revision, this.projectionFaultEpochs.get(work) ?? null);
  }
  retainObjectIdentity(sessionId: string, row: { object_key: string; revision: number; record_json: string }): void {
    const record = JSON.parse(row.record_json) as ProjectionRecord;
    if (record.eventType === RemoteQuestion.Event) return; // The private decision fact already owns question versions and content.
    if (record.payload.message) {
      const { messageId, ordinal, revision, runId, commandId } = record.payload.message;
      record.payload.message = { messageId, ordinal, revision, runId, commandId };
    }
    this.db.prepare(`INSERT INTO remote_object_state VALUES (?,?,?,?) ON CONFLICT(session_id,object_key)
      DO UPDATE SET revision=excluded.revision,record_json=excluded.record_json WHERE excluded.revision>=remote_object_state.revision`)
      .run(sessionId, row.object_key, row.revision, stableJson(record));
  }
  setWake(listener: (urgent?: boolean, localId?: string) => void): void { this.wake = listener; }
  hintLiveSession(localId: string): void {
    this.afterCommit(() => this.wake(false, localId));
  }
  setFileTerminalBoundary(listener: NonNullable<RemoteStore['fileTerminalBoundary']>): void { this.fileTerminalBoundary = listener; }
  setFileEnvironment(environment: string): void { this.fileEnvironment = environment; }
  setArtifactProjectionResolver(resolver: NonNullable<RemoteStore['artifactProjection']>): void { this.artifactProjection = resolver; }
  markFilesDirty(sessionId: string): void {
    if (this.isSyncClosed(sessionId)) return;
    this.markProjectionDirty(sessionId);
    ensureRecentDesktopInputJobs(this, sessionId);
  }
  savedQuestionProjection(environment: string, owner: RemoteOwner, deviceId: string): boolean {
    return this.get<boolean>(`questionProjectionMode:${projectionModeKey(environment, owner, deviceId)}`) === true;
  }
  /** Called only after negotiation and registration confirm the exact projection identity. */
  setProjectionIdentity(environment: string, owner: RemoteOwner, deviceId: string): void {
    const key = projectionModeKey(environment, owner, deviceId);
    if (this.projectionIdentity?.key === key) return;
    this.projectionCandidateOffset = 0;
    this.projectionIdentity = { key, environment, owner: { ...owner }, deviceId };
    this.db.prepare(`UPDATE remote_sync SET sync_environment=? WHERE sync_environment IS NULL AND (device_id='' OR device_id=?)
      AND local_id IN (SELECT session_id FROM cowork_session_ownership WHERE owner_user_id=? AND owner_scope_key=?)`).run(environment, deviceId, owner.userId, owner.scopeKey);
    this.replyProjectionSupported = this.get<boolean>(key) ?? this.get<boolean>('replyProjectionMode') ?? false;
    this.questionProjectionSupported = this.get<boolean>(`questionProjectionMode:${key}`) ?? false;
    this.turnDetailsSupported = this.get<boolean>(`turnDetailsMode:${key}`) === true;
    this.taskCreditsProjectionSupported = this.get<boolean>(`taskCreditsProjectionMode:${key}`) ?? false;
    this.refreshForkTitles(key);
  }
  private forkParentColumn?: boolean;
  get hasForkParentColumn(): boolean {
    return this.forkParentColumn ??= (this.db.prepare('PRAGMA table_info(cowork_sessions)').all() as Array<{ name: string }>)
      .some(column => column.name === 'parent_session_id');
  }
  private refreshForkTitles(key: string): void {
    const migrationKey = `forkTitleV1:${key}`;
    if (!this.hasForkParentColumn || this.get<boolean>(migrationKey)) return;
    this.transaction(() => {
      const affected = this.db.prepare(`SELECT 1 FROM cowork_sessions WHERE id=?
        AND (trim(parent_session_id)<>'' OR substr(title,1,2) IN (?,?))`);
      for (const { session_id } of this.projectionSessions()) {
        if (affected.get(session_id, SessionTitlePrefix.Fork, SessionTitlePrefix.Literal)) this.bumpControl(session_id);
      }
      this.put(migrationKey, true);
    });
  }
  private projectionSessions(): Array<{ session_id: string }> {
    const owner = this.projectionIdentity?.owner || this.enabledOwner;
    if (!owner) return [];
    const rows = this.db.prepare(`SELECT o.session_id FROM cowork_session_ownership o JOIN remote_sync s ON s.local_id=o.session_id
      WHERE o.ownership_status='confirmed' AND o.owner_user_id=? AND o.owner_scope_key=?
      AND (?='' OR s.device_id='' OR s.device_id=?) AND (? IS NULL OR s.sync_environment IS NULL OR s.sync_environment=?)`).all(owner.userId, owner.scopeKey,
      this.projectionIdentity?.deviceId || '', this.projectionIdentity?.deviceId || '', this.projectionIdentity?.environment || null, this.projectionIdentity?.environment || null) as Array<{ session_id: string }>;
    return rows.filter(row => !this.isSyncClosed(row.session_id));
  }
  setFileProjectionSupported(supported: boolean): void {
    if (supported === this.fileProjectionSupported) return;
    this.fileProjectionSupported = supported;
    for (const { session_id } of this.projectionSessions()) this.markFilesDirty(session_id);
  }
  /** Changing the wire projection requires an atomic snapshot, never mixed-version replay. */
  setReplyProjectionSupported(supported: boolean): void {
    const modeKey = this.projectionIdentity?.key || 'replyProjectionMode';
    if (supported === this.replyProjectionSupported) { this.put(modeKey, supported); return; }
    this.replyProjectionSupported = supported;
    this.transaction(() => {
      this.put(modeKey, supported);
      for (const { session_id } of this.projectionSessions()) {
        this.requireSnapshot(session_id, 'projection_changed');
        this.markFilesDirty(session_id);
      }
    });
  }
  setTaskCreditsProjectionSupported(supported: boolean, details = false): void {
    const identity = this.projectionIdentity?.key || 'default';
    const key = `taskCreditsProjectionMode:${identity}`;
    const includeDetails = supported && details;
    const detailsOnly = supported === this.taskCreditsProjectionSupported;
    if (detailsOnly && includeDetails === this.turnDetailsSupported) return;
    this.transaction(() => {
      if (supported) this.put(`taskCreditsProjectionSeen:${identity}`, true);
      this.put(`turnDetailsMode:${identity}`, includeDetails);
      this.put(key, supported);
      // A details-only upgrade changes user messages, never tools, assistant replies or control totals.
      const invalidate = this.db.prepare(detailsOnly
        ? `UPDATE remote_live_revisions SET revision=revision+1 WHERE session_id=? AND deleted=0
            AND object_id IN (SELECT id FROM cowork_messages WHERE session_id=? AND type='user')`
        : 'UPDATE remote_live_revisions SET revision=revision+1 WHERE session_id=? AND deleted=0');
      for (const { session_id } of this.projectionSessions()) {
        if (detailsOnly) invalidate.run(session_id, session_id);
        else {
          invalidate.run(session_id);
          touchAvailabilityControl(this.db, session_id);
        }
        this.markProjectionDirty(session_id);
        this.requireSnapshot(session_id, 'projection_changed');
      }
    });
    this.turnDetailsSupported = includeDetails;
    this.taskCreditsProjectionSupported = supported;
    console.debug(`[RemoteStore] Usage projection changed credits=${supported} details=${includeDetails}`);
  }
  taskCreditsBackfillEnabled(sessionId: string): boolean {
    const owner = this.projectionIdentity?.owner || this.enabledOwner;
    return Boolean(owner && sameOwner(this.owner(sessionId), owner) && (this.taskCreditsProjectionSupported
      || this.get<boolean>(`taskCreditsProjectionSeen:${this.projectionIdentity?.key || 'default'}`) === true));
  }
  currentTaskUsage(sessionId: string) {
    const owner = this.projectionIdentity?.owner || this.enabledOwner;
    return this.taskCreditsProjectionSupported && owner && sameOwner(this.owner(sessionId), owner)
      ? remoteTaskUsage(this.db, sessionId, this.taskCreditsSourceVersion) : undefined;
  }
  private replyContent(sessionId: string, messageId: string, blockId: string, format: RemoteReplyFormat, text: string): RemoteReplyContentRef {
    const contentId = createHash('sha256').update(`${messageId}:${blockId}`).digest('hex');
    const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
    const previous = this.db.prepare('SELECT version,sha256 FROM remote_reply_contents WHERE session_id=? AND content_id=? ORDER BY version DESC LIMIT 1').get(sessionId, contentId) as { version: number; sha256: string } | undefined;
    const versionKey = `replyContentVersion:${sessionId}:${contentId}`;
    const version = previous?.sha256 === sha256 ? previous.version : Math.max(previous?.version || 0, this.get<number>(versionKey) || 0) + 1;
    this.put(versionKey, Math.max(version, this.get<number>(versionKey) || 0));
    if (previous?.sha256 !== sha256) {
      const chunks = replyChunks(text);
      for (const chunk of chunks) this.db.prepare('INSERT OR IGNORE INTO remote_reply_chunks VALUES (?,?,?,?)').run(sessionId, chunk.sha256, chunk.text, Number(chunk.sizeBytes));
      this.db.prepare('INSERT INTO remote_reply_contents VALUES (?,?,?,?,?,?,?,?,?)').run(sessionId, contentId, version, messageId, blockId, format, sha256, stableJson(chunks.map(({ sha256, sizeBytes }) => ({ sha256, sizeBytes }))), Buffer.byteLength(text));
    }
    return { contentId, version: String(version), sizeBytes: String(Buffer.byteLength(text)), sha256, format };
  }
  /** Resolve only locally persisted references, never caller-provided file paths. */
  replyContentUploads(sessionId: string, records: ProjectionRecord[]): RemoteReplyUpload[] {
    const uploads = new Map<string, RemoteReplyUpload>();
    for (const record of records) for (const block of record.payload.message?.blocks || []) {
      const ref = block.contentRef as RemoteReplyContentRef | undefined;
      if (!ref) continue;
      const row = this.db.prepare('SELECT * FROM remote_reply_contents WHERE session_id=? AND content_id=? AND version=?').get(sessionId, ref.contentId, ref.version) as any;
      if (!row || row.message_id !== record.payload.message.messageId || row.block_id !== block.blockId || row.sha256 !== ref.sha256 || String(row.size_bytes) !== ref.sizeBytes || row.format !== ref.format) throw new Error('Reply content reference has no matching durable local content');
      const chunks = (JSON.parse(row.chunks_json) as Array<{ sha256: string; sizeBytes: string }>).map(chunk => {
        const data = this.db.prepare('SELECT content,size_bytes FROM remote_reply_chunks WHERE session_id=? AND sha256=?').get(sessionId, chunk.sha256) as { content: string; size_bytes: number } | undefined;
        if (!data || String(data.size_bytes) !== chunk.sizeBytes || createHash('sha256').update(data.content, 'utf8').digest('hex') !== chunk.sha256) throw new Error('Reply content chunk is missing or corrupt');
        return { ...chunk, text: data.content };
      });
      uploads.set(`${ref.contentId}:${ref.version}`, { ...ref, messageId: row.message_id, blockId: row.block_id, chunks });
    }
    return [...uploads.values()];
  }
  /** Retain exact references held by projections, immutable outbox events and resumable imports. */
  pruneReplyContents(sessionId: string): void {
    if (this.options.deferredProjection && this.options.restoreRuns !== false) return;
    if (this.projectionPublishing(sessionId)) return;
    // A disk-backed import holds immutable references outside this database; keep its content versions until its terminal ACK/abort.
    if (this.get<{ fileSet?: string }>(`import:${sessionId}`)?.fileSet) return;
    const refs = new Set<string>();
    const visit = (value: any): void => {
      if (!value || typeof value !== 'object') return;
      if (value.contentRef?.contentId && value.contentRef?.version) refs.add(`${value.contentRef.contentId}:${value.contentRef.version}`);
      for (const child of Object.values(value)) if (child && typeof child === 'object') visit(child);
    };
    for (const row of this.db.prepare('SELECT record_json AS json FROM remote_projection WHERE session_id=? UNION ALL SELECT event_json AS json FROM remote_outbox WHERE session_id=?').all(sessionId, sessionId) as Array<{ json: string }>) visit(JSON.parse(row.json));
    visit(this.get(`import:${sessionId}`));
    const chunkRefs = new Set<string>();
    for (const row of this.db.prepare('SELECT content_id,version,chunks_json FROM remote_reply_contents WHERE session_id=?').all(sessionId) as Array<{ content_id: string; version: number; chunks_json: string }>) {
      if (refs.has(`${row.content_id}:${row.version}`)) for (const chunk of JSON.parse(row.chunks_json)) chunkRefs.add(chunk.sha256);
      else this.db.prepare('DELETE FROM remote_reply_contents WHERE session_id=? AND content_id=? AND version=?').run(sessionId, row.content_id, row.version);
    }
    for (const row of this.db.prepare('SELECT sha256 FROM remote_reply_chunks WHERE session_id=?').all(sessionId) as Array<{ sha256: string }>) {
      if (!chunkRefs.has(row.sha256)) this.db.prepare('DELETE FROM remote_reply_chunks WHERE session_id=? AND sha256=?').run(sessionId, row.sha256);
    }
  }
  setEnabledOwner(owner: RemoteOwner | null): void {
    if (!sameOwner(this.enabledOwner, owner)) this.projectionCandidateOffset = 0;
    this.enabledOwner = owner;
  }
  setApprovalProjectionSupported(supported: boolean): void { this.approvalProjectionSupported = supported; }
  setQuestionProjectionSupported(supported: boolean): void {
    const key = `questionProjectionMode:${this.projectionIdentity?.key || 'default'}`;
    if (supported === this.questionProjectionSupported) { this.put(key, supported); return; }
    this.questionProjectionSupported = supported;
    this.transaction(() => {
      this.put(key, supported);
      for (const { session_id } of this.projectionSessions()) {
        this.requireSnapshot(session_id, 'question_projection_changed');
        this.markFilesDirty(session_id);
      }
    });
  }
  /** Public projection is recoverable from the private decision fact after a cache write failure. */
  questionStates(sessionId: string, currentRunId?: string, questionIds?: readonly string[]): RemoteQuestionState[] {
    if (questionIds && (questionIds.length > 64 || questionIds.some(id => typeof id !== 'string' || !id))) throw new Error('REMOTE_QUESTION_SELECTION_INVALID');
    if (questionIds?.length === 0) return [];
    this.questionEvidenceHealthy(sessionId, currentRunId);
    let selectedBytes = 0;
    const selectedQuestion = (id: string): RemoteQuestionState | null => {
      const row = this.db.prepare('SELECT CASE WHEN length(CAST(value AS BLOB))<=32768 THEN value END AS value,length(CAST(value AS BLOB)) AS bytes FROM remote_state WHERE key=?')
        .get(`question:${sessionId}:${id}`) as { value: string | null; bytes: number } | undefined;
      if (!row) return null;
      selectedBytes += row.bytes;
      if (row.value === null || selectedBytes > 1024 * 1024) throw new Error('REMOTE_CONTROL_DECISION_BUDGET');
      return JSON.parse(row.value) as RemoteQuestionState;
    };
    const projected = questionIds ? questionIds.map(selectedQuestion).filter((value): value is RemoteQuestionState => value !== null)
      : currentRunId ? this.currentDecisionValues<RemoteQuestionState>(`question:${sessionId}:`, sessionId, currentRunId)
        : this.entries<RemoteQuestionState>(`question:${sessionId}:`).map(row => row.value);
    const values = new Map(projected.map(value => [value.questionId, value]));
    const selection = questionIds ? ` AND ${questionIdSql} IN (${questionIds.map(() => '?').join(',')})` : '';
    const facts = this.db.prepare(`SELECT s.key,CASE WHEN octet_length(s.value)<=32768 THEN s.value END AS value,
      octet_length(s.value) AS bytes FROM remote_state s
      WHERE s.key IN (SELECT key FROM remote_state WHERE key>='questionDecision:' AND key<'questionDecision;'
        AND ${questionSessionSql}=?${selection} UNION SELECT value FROM json_each(?))${questionIds ? ' LIMIT 65' : ''}`)
      .all(sessionId, ...(questionIds || []), JSON.stringify(this.questionEvidence.sessionKeys(sessionId))) as Array<{ key: string; value: string | null; bytes: number }>;
    if (questionIds && (facts.length > 64 || facts.some(row => row.value === null)
      || facts.reduce((sum, row) => sum + row.bytes, selectedBytes) > 1024 * 1024)) throw new Error('REMOTE_CONTROL_DECISION_BUDGET');
    for (const row of facts) {
      if (this.questionEvidence.skip(row.key, sessionId, currentRunId)) continue;
      if (row.value === null) throw new Error('REMOTE_CONTROL_DECISION_BUDGET');
      const value = JSON.parse(row.value);
      this.questionEvidence.verifyValue(row.key, value);
      const { state, binding } = value as { state: LocalQuestionState; binding: { owner: RemoteOwner | null } };
      if (currentRunId && state.runId !== currentRunId) continue;
      const owner = this.owner(sessionId);
      if (!binding || (binding.owner !== null || owner !== null) && !sameOwner(binding.owner, owner)) { values.delete(state.questionId); continue; }
      const { requestId: _requestId, sessionId: _sessionId, ...question } = state;
      const previous = values.get(question.questionId);
      if (!previous || BigInt(previous.questionVersion) <= BigInt(question.questionVersion)) values.set(question.questionId, question);
    }
    return [...values.values()];
  }
  updateQuestion(sessionId: string, question: RemoteQuestionState): void {
    this.transaction(() => {
      const key = `question:${sessionId}:${question.questionId}`;
      const previous = this.get<RemoteQuestionState>(key);
      if (previous && (BigInt(previous.questionVersion) >= BigInt(question.questionVersion)
        || previous.status !== 'pending' && question.status === 'pending')) return;
      this.prioritizeDecision(sessionId);
      this.put(key, question);
      if (!previous || previous.status !== question.status || previous.remoteAllowed !== question.remoteAllowed
        || previous.requiresLocalAction !== question.requiresLocalAction
        || previous.resolution.phase !== question.resolution.phase) this.bumpControl(sessionId);
      this.markProjectionDirty(sessionId);
      this.refreshApprovalRunState(sessionId);
    });
  }
  setApprovalLifecycle(lifecycle: { expire(now: number): void; close(sessionId: string, runId: string, status: string): void }): void { this.approvalLifecycle = lifecycle; }
  /** Private runtime decisions and their public event are committed in the same SQLite transaction. */
  updateApproval(sessionId: string, approval: Record<string, any>): void {
    this.transaction(() => {
      const key = `approval:${sessionId}:${approval.approvalId}`;
      const previous = this.get<any>(key);
      if (previous && (BigInt(previous.approvalVersion) >= BigInt(approval.approvalVersion))) return;
      if (previous && previous.status !== 'pending' && approval.status === 'pending') return;
      this.prioritizeDecision(sessionId);
      this.put(key, approval);
      const controlChanged = !previous || ['status', 'remoteAllowed', 'requiresLocalAction'].some(field => previous[field] !== approval[field])
        || previous.resolution?.phase !== approval.resolution?.phase;
      if (controlChanged) this.bumpControl(sessionId);
      this.markProjectionDirty(sessionId);
      this.refreshApprovalRunState(sessionId);
    });
  }
  updateLocalApprovalBlocker(sessionId: string, requestId: string, runId: string | null, pending: boolean): void {
    this.transaction(() => {
      const key = `localApprovalBlocker:${sessionId}:${requestId}`;
      this.prioritizeDecision(sessionId);
      if (pending) this.put(key, { runId, status: 'pending', requiresLocalAction: true });
      else this.remove(key);
      this.refreshApprovalRunState(sessionId);
    });
  }
  private currentDecisionValues<T>(prefix: string, sessionId: string, runId: string): T[] {
    const rows = this.db.prepare(`SELECT s.key,s.value,b.run_id,b.owner_hash FROM remote_state s
      LEFT JOIN remote_decision_bindings b ON b.key=s.key WHERE s.key>=? AND s.key<?`).all(prefix, `${prefix}\uffff`) as
      Array<{ key: string; value: string; run_id: string | null; owner_hash: string | null }>;
    const values: T[] = [];
    const closed = new Set<string>();
    const ownerHash = payloadHash(this.owner(sessionId));
    for (const row of rows) {
      if (row.run_id && row.run_id !== runId && row.owner_hash === ownerHash) {
        if (!closed.has(row.run_id)) {
          const previous = this.get<RemoteRun>(`runHistory:${sessionId}:${row.run_id}`);
          if (previous?.runId === row.run_id && terminal.has(previous.status)) closed.add(row.run_id);
        }
        // Immutable key binding plus authoritative termination revokes the old decision.
        // Its damaged body remains preserved and cannot be reused for the current run.
        if (closed.has(row.run_id)) continue;
      }
      const value = JSON.parse(row.value) as T & { runId?: unknown };
      if (!value || typeof value !== 'object' || typeof value.runId !== 'string') throw new Error('REMOTE_DECISION_EVIDENCE_INVALID');
      if (row.run_id && (row.run_id !== value.runId || row.owner_hash !== ownerHash)) throw new Error('REMOTE_DECISION_BINDING_CHANGED');
      if (value.runId === runId) values.push(value);
    }
    return values;
  }
  /** Approval completion alone never proves the engine has resumed its run. */
  /** Passive DSH runs have no submitted command or locally claimed dispatch. */
  isPassiveRun(sessionId: string, runId: string): boolean {
    return this.get(`runCommand:${sessionId}`) === null && !!this.db.prepare(
      'SELECT 1 FROM local_execution_dispatch WHERE session_id=? AND run_id=? AND origin=?',
    ).get(sessionId, runId, LocalDispatchOrigin.Unknown);
  }

  detachPriorDesktopRun(id: string, runId: string): void {
    this.transaction(() => {
      const run = this.run(id);
      if (run?.runId !== runId || run.status !== RemoteRunStatus.Reconciling || !this.isPriorDesktopDispatch(id, runId)) {
        throw new Error('Desktop recovery binding changed');
      }
      this.remove(`run:${id}`);
      this.remove(`gatewayRun:${id}`);
      this.db.prepare('DELETE FROM local_execution_dispatch WHERE session_id=? AND run_id=?').run(id, runId);
      this.bumpControl(id);
      this.markProjectionDirty(id);
    });
  }

  isPriorDesktopDispatch(sessionId: string, runId: string): boolean {
    return !!this.db.prepare(
      `SELECT 1 FROM local_execution_dispatch WHERE session_id=? AND run_id=? AND origin=?
        AND owner_hash=? AND phase=? AND boot_id<>?`,
    ).get(sessionId, runId, LocalDispatchOrigin.Local, payloadHash(this.owner(sessionId)), LocalDispatchPhase.Dispatching, this.dispatchBootId);
  }

  isPriorBootRun(sessionId: string, runId: string): boolean {
    const row = this.db.prepare(
      'SELECT run_id, boot_id, owner_hash FROM local_execution_dispatch WHERE session_id=?',
    ).get(sessionId) as { run_id: string; boot_id: string; owner_hash: string } | undefined;
    if (!row) return true;
    return row.run_id === runId
      && row.owner_hash === payloadHash(this.owner(sessionId))
      && row.boot_id !== this.dispatchBootId;
  }

  getDispatchSummary(sessionId: string, runId: string): { origin: string; phase: string; isPriorBoot: boolean } | null {
    const row = this.db.prepare(
      'SELECT run_id, origin, phase, boot_id, owner_hash FROM local_execution_dispatch WHERE session_id=?',
    ).get(sessionId) as { run_id: string; origin: string; phase: string; boot_id: string; owner_hash: string } | undefined;
    if (!row || row.run_id !== runId || row.owner_hash !== payloadHash(this.owner(sessionId))) return null;
    return {
      origin: row.origin,
      phase: row.phase,
      isPriorBoot: row.boot_id !== this.dispatchBootId,
    };
  }

  pendingDecisionStatus(sessionId: string, runId: string): RemoteRunStatusValue | null {
    const pending = [...this.currentDecisionValues<any>(`approval:${sessionId}:`, sessionId, runId), ...this.currentDecisionValues<any>(`localApprovalBlocker:${sessionId}:`, sessionId, runId)]
      .filter(approval => approval.runId === runId && approval.status === 'pending');
    const questions = this.questionStates(sessionId, runId).filter(question => question.status === 'pending');
    return pending.some(approval => approval.resolution?.phase === 'unknown') || questions.some(question => question.resolution.phase === 'unknown') ? RemoteRunStatus.Reconciling
      : pending.some(approval => approval.requiresLocalAction && (!approval.resolution || approval.resolution.phase === 'idle')) ? RemoteRunStatus.WaitingLocal
      : questions.length ? RemoteRunStatus.WaitingLocal : pending.length ? RemoteRunStatus.WaitingApproval : null;
  }

  refreshApprovalRunState(sessionId: string, engineRunning = false): void {
    const run = this.run(sessionId);
    if (!run || terminal.has(run.status)) return;
    const canMarkRunning = engineRunning && run.status !== RemoteRunStatus.Reconciling;
    const status = this.pendingDecisionStatus(sessionId, run.runId) ?? (canMarkRunning ? RemoteRunStatus.Running : null);
    if (status) this.updateRun(sessionId, status);
  }
  setAgentSummaryResolver(resolver: ((sessionId: string, owner: RemoteOwner) => RemoteAgentSummary | null) | null): void {
    if (Boolean(this.agentSummary) === Boolean(resolver)) { this.agentSummary = resolver; return; }
    this.agentSummary = resolver;
    if (resolver) for (const { session_id } of this.projectionSessions()) this.markProjectionDirty(session_id);
  }
  setInputProjectionSupported(supported: boolean): void {
    if (this.inputProjectionSupported === supported) return;
    this.inputProjectionSupported = supported;
    for (const { session_id } of this.projectionSessions()) this.markProjectionDirty(session_id);
  }
  setReplyModelLabelSupported(supported: boolean): void {
    if (this.replyModelLabelSupported === supported) return;
    this.replyModelLabelSupported = supported;
    for (const { session_id } of this.projectionSessions()) this.markProjectionDirty(session_id);
  }
  currentAgentSummary(sessionId: string): RemoteAgentSummary | null {
    const owner = this.owner(sessionId);
    return owner && this.agentSummary ? this.agentSummary(sessionId, owner) : null;
  }
  private sessionPresetColumn: boolean | undefined;
  inputVersion(sessionId: string): string {
    return this.transaction(() => {
      this.sessionPresetColumn ??= (this.db.prepare('PRAGMA table_info(cowork_sessions)').all() as Array<{ name: string }>).some(column => column.name === 'model_preset_id');
      const row = this.db.prepare(`SELECT model_override,thinking_level${this.sessionPresetColumn ? ',model_preset_id' : ''} FROM cowork_sessions WHERE id=?`)
        .get(sessionId) as { model_override: string; thinking_level: string; model_preset_id?: string | null } | undefined;
      if (!row) return '0';
      const presetId = parseModelPresetId(row.model_preset_id);
      // Keep old non-preset signatures stable; only actual preset selection adds identity.
      const signature = payloadHash({ model_override: row.model_override, thinking_level: row.thinking_level, ...(presetId ? { model_preset_id: presetId } : {}) });
      const previous = this.get<string>(`inputSignature:${sessionId}`);
      let version = this.get<string>(`inputVersion:${sessionId}`) || '0';
      if (previous !== signature) {
        if (previous !== null) { version = String(BigInt(version) + 1n); this.remove(`inputModel:${sessionId}`); }
        this.put(`inputSignature:${sessionId}`, signature); this.put(`inputVersion:${sessionId}`, version);
      }
      return version;
    });
  }
  /** Model catalog metadata can change without changing the local runtime configuration. */
  setInputModel(sessionId: string, model: Record<string, unknown> | null): string {
    return this.transaction(() => {
      const before = this.get<string>(`inputVersion:${sessionId}`) || '0';
      let version = this.inputVersion(sessionId);
      if (stableJson(this.get(`inputModel:${sessionId}`)) !== stableJson(model)) {
        // A configuration change observed in this transaction already advances the version.
        if (version === before) version = String(BigInt(version) + 1n);
        this.put(`inputVersion:${sessionId}`, version);
        this.put(`inputModel:${sessionId}`, model);
      }
      return version;
    });
  }
  hasMobileCommandEvidence(commandId: string, owner: RemoteOwner | null, sessionId: string | null, deviceId: string | null): boolean {
    return !!owner && !!this.mobileCommandEvidenceStmt.get({ commandId, ownerHash: payloadHash(owner), sessionId, deviceId });
  }
  hasExecutionEvidence(runId: string, requireHistory: boolean): boolean {
    return !!this.executionEvidenceStmt.get({ runId, requireHistory: requireHistory ? 1 : 0 });
  }
  hasStateKey(key: string): boolean {
    return !!this.hasStateKeyStmt.get(key);
  }
  get<T>(key: string): T | null {
    const row = this.getStmt.get(key) as { value: string } | undefined;
    if (!row) return null;
    try { return JSON.parse(row.value) as T; }
    catch (error) {
      if (!/^(?:replyProjectionMode$|projectionMode:|questionProjectionMode:|turnDetailsMode:|taskCreditsProjectionMode:|taskCreditsProjectionSeen:|syncFailure:|agentCatalogFailure:|lastSuccessfulSync:)/u.test(key)) throw error;
      // Only reconstructible/display-only keys have a fallback; run/approval/inbox/ownership facts never do.
      this.db.prepare('INSERT OR IGNORE INTO remote_corrupt_state VALUES (?,?,?)').run(key, row.value, Date.now());
      this.db.prepare('DELETE FROM remote_state WHERE key=?').run(key);
      if (key === 'replyProjectionMode' || key.startsWith('projectionMode:') || key.startsWith('questionProjectionMode:') || key.startsWith('turnDetailsMode:') || key.startsWith('taskCreditsProjectionMode:')) {
        // Only live tasks can be invalidated by projection capability changes. Deletion
        // intents retain their original protocol bytes and have an independent recovery path.
        this.db.prepare('UPDATE remote_sync SET needs_snapshot=1 WHERE local_id IN (SELECT id FROM cowork_sessions)').run();
      }
      return null;
    }
  }
  put(key: string, value: unknown): void {
    if (this.depth === 0 && (this.advanceCheckpoint || /^(approval|question|questionDecision|localApprovalBlocker):/u.test(key))) { this.transaction(() => this.put(key, value)); return; }
    const parts = key.split(':');
    if (parts[0] === 'questionDecision') this.questionEvidence.assertIdentity(key, value);
    if (parts[0] === 'run' && parts[1] && this.messageBindings.get(parts[1])?.runId !== (value as RemoteRun)?.runId) this.messageBindings.delete(parts[1]);
    if (parts[1] && ['deletionGuard', 'run', 'runHistory', 'control', 'approval', 'question', 'localApprovalBlocker', 'inputModel', 'inputVersion', 'inputSignature'].includes(parts[0])) {
      this.touchProjection(parts[1]); touchAvailabilityControl(this.db, parts[1]);
    }
    const encoded = stableJson(value);
    if (parts[1] && ['approval', 'question', 'localApprovalBlocker'].includes(parts[0])) {
      const runId = (value as { runId?: unknown })?.runId;
      if (typeof runId === 'string' && runId) {
        const existing = this.db.prepare('SELECT run_id,session_id FROM remote_decision_bindings WHERE key=?').get(key) as { run_id: string; session_id: string } | undefined;
        if (existing && (existing.run_id !== runId || existing.session_id !== parts[1])) throw new Error('REMOTE_DECISION_BINDING_CHANGED');
        this.db.prepare('INSERT INTO remote_decision_bindings VALUES (?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET body_hash=excluded.body_hash')
          .run(key, parts[1], runId, payloadHash(this.owner(parts[1])), payloadHash(value));
      }
    }
    this.db.prepare('INSERT INTO remote_state VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, encoded);
    if (parts[1] && ['run', 'runHistory', 'approval', 'question'].includes(parts[0])) {
      const object = value as Record<string, any>;
      const type = ['run', 'runHistory'].includes(parts[0]) ? 'run.updated' : `${parts[0]}.updated`;
      const id = object.runId && type === 'run.updated' ? object.runId : object.approvalId || object.questionId;
      if (id) markAvailabilityControl(this.db, parts[1], `${type}:${id}`);
    }
    if (parts[0] === 'questionDecision') {
      // Signed attribution is reconstructible. A full/broken optional table must
      // never turn a committed local answer into an apparent failed answer.
      this.questionEvidence.stageAttribution(key, value);
      this.afterCommit(() => this.questionEvidence.record(key, value));
      const sessionId = (value as { state?: { sessionId?: string } }).state?.sessionId;
      if (sessionId) { this.touchProjection(sessionId); touchAvailabilityControl(this.db, sessionId); this.markProjectionDirty(sessionId); }
    }
  }
  remove(key: string): void { this.db.prepare('DELETE FROM remote_state WHERE key=?').run(key); }
  countKeys(prefix: string, limit: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS count FROM (SELECT 1 FROM remote_state WHERE key>=? AND key<? LIMIT ?)')
      .get(prefix, `${prefix}\uffff`, Math.max(1, Math.min(1000, limit))) as { count: number }).count;
  }
  entries<T>(prefix: string, after?: string, limit?: number): Array<{ key: string; value: T }> {
    const upperBound = `${prefix}\uffff`;
    const rows = after !== undefined || limit !== undefined
      ? this.db.prepare('SELECT key,value FROM remote_state WHERE key>=? AND key<? AND key>? ORDER BY key LIMIT ?')
        .all(prefix, upperBound, after || '', Math.max(1, Math.min(200, Number.isFinite(limit) ? Math.floor(limit!) : 50)))
      : this.db.prepare('SELECT key,value FROM remote_state WHERE key>=? AND key<? ORDER BY key').all(prefix, upperBound);
    return (rows as any[])
      .map(row => ({ key: row.key, value: JSON.parse(row.value) as T }));
  }
  scanEntries<T>(prefix: string, options: { after?: string; limit?: number; validate?: (value: unknown) => value is T } = {}): {
    rows: Array<{ key: string; state: 'valid'; value: T } | { key: string; state: 'corrupt'; reason: string }>;
    nextCursor: string | null;
  } {
    const limit = Math.max(1, Math.min(100, Number.isSafeInteger(options.limit) ? options.limit! : 50));
    const rows = this.db.prepare(`SELECT key,length(CAST(value AS BLOB)) AS bytes,
      CASE WHEN length(CAST(value AS BLOB))<=1048576 THEN value ELSE NULL END AS value FROM remote_state
      WHERE key>=? AND key<? AND key>? ORDER BY key LIMIT ?`).all(prefix, `${prefix}\uffff`, options.after || '', limit) as Array<{ key: string; value: string | null; bytes: number }>;
    return { rows: rows.map(row => {
      if (row.value === null) return { key: row.key, state: 'corrupt' as const, reason: 'STATE_RECORD_BUDGET' };
      try {
        const value: unknown = JSON.parse(row.value);
        if (options.validate && !options.validate(value)) return { key: row.key, state: 'corrupt' as const, reason: 'STATE_RECORD_INVALID' };
        return { key: row.key, state: 'valid' as const, value: value as T };
      } catch { return { key: row.key, state: 'corrupt' as const, reason: 'STATE_RECORD_INVALID' }; }
    }), nextCursor: rows.length === limit ? rows.at(-1)!.key : null };
  }
  /** Best-effort diagnostics only; never part of commit success or execution permission. */
  afterCommit(observer: () => void): void {
    if (!this.db.inTransaction) { try { observer(); } catch { /* Isolated observer. */ } return; }
    if (this.depth > 0 && this.commitObservers.length < 256) this.commitObservers.push(observer);
  }
  transaction<T>(operation: () => T): T {
    if (this.depth > 0) {
      if (!this.db.inTransaction) throw new Error('Core transaction is no longer active');
      return operation();
    }
    return remotePerformance.sync(RemotePerformanceStage.CoreWrite, () => {
      const beforeChange = this.changeVersion;
      this.urgentReplyChange = false;
      let result: T;
      try { result = this.db.transaction(() => {
        const previousDepth = this.depth;
        this.depth++;
        try {
          this.db.prepare('UPDATE remote_write_context SET trusted=1 WHERE id=1').run();
          try {
            const value = operation();
            if (!this.db.inTransaction) throw new Error('Core transaction is no longer active');
            if (!this.publishing && !this.options.deferredProjection && this.synchronizationReady) { this.refreshProjectionHints(); this.captureDirty(); }
            if (this.advanceCheckpoint) this.put('databaseCheckpoint', this.advanceCheckpoint());
            return value;
          } finally {
            // SQLite may already have rolled back after a storage/trigger failure.
            if (this.db.inTransaction) this.db.prepare('UPDATE remote_write_context SET trusted=0 WHERE id=1').run();
          }
        } finally {
          // Neither trusted-marker SQL nor a failed rollback may poison the next transaction.
          this.depth = previousDepth;
        }
      })(); } catch (error) { this.commitObservers.length = 0; throw error; }
      const observers = this.commitObservers.splice(0);
      // An external SQLite transaction has not committed: never announce a savepoint as durable.
      if (!this.db.inTransaction) for (const observer of observers) { try { observer(); } catch { /* Isolated observer. */ } }
      if (this.options.deferredProjection || this.changeVersion !== beforeChange) {
        try { this.wake(this.urgentReplyChange); }
        catch { remoteDiagnosticLog('remote.record.quarantined', { lane: 'history', reason: 'DEPENDENCY_UNAVAILABLE' }, 'warn'); }
      }
      return result;
    });
  }
  owner(sessionId: string): RemoteOwner | null {
    const row = this.ownerStmt.get(sessionId) as any;
    return row ? { userId: row.owner_user_id, scopeKey: row.owner_scope_key } : null;
  }
  /** Absence is anonymous; quarantined rows must never be treated as anonymous. */
  ownershipRecord(sessionId: string): SessionOwnershipRecord | null {
    return this.ownershipRecordStmt.get(sessionId) as SessionOwnershipRecord | undefined ?? null;
  }
  associateHistorical(sessionId: string, owner: RemoteOwner, associatedAt: number, source: string = OWNERSHIP_MANUAL_SOURCE): void {
    if (!this.db.inTransaction || this.depth === 0) throw new Error('Historical association requires a trusted session transaction');
    if (!this.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(sessionId)
      || this.ownershipRecord(sessionId) || this.sync(sessionId)) {
      throw new Error('Only genuinely anonymous sessions can be associated');
    }
    this.db.prepare('INSERT INTO cowork_session_ownership VALUES (?,?,?,?,?,?)')
      .run(sessionId, owner.userId, owner.scopeKey, 'confirmed', source, associatedAt);
    this.signOwnership(sessionId, owner);
    if (!isCloudSyncExcludedSession(this.db, sessionId)) {
      this.publicationOrigins.associate(RemotePublicationKind.Session, sessionId, owner, hasNoRemotePublicationAuthority(this.db, sessionId));
      this.db.prepare('INSERT INTO remote_sync(local_id,session_id) VALUES (?,?)').run(sessionId, randomUUID());
      this.markProjectionDirty(sessionId);
    }
  }
  /** True when a session is locally isolated to `actor` (created while cloud sync was off) and not opted into cloud sync. */
  isLocalOnlyOwned(sessionId: string, actor: RemoteOwner | null): boolean {
    if (!actor) return false;
    const record = this.ownershipRecord(sessionId);
    return Boolean(
      record
      && record.ownership_status === 'confirmed'
      && record.owner_user_id === actor.userId
      && record.owner_scope_key === actor.scopeKey
      && !this.sync(sessionId)
      && !isCloudSyncExcludedSession(this.db, sessionId),
    );
  }
  /** Opt an already-owned local-only session into cloud sync without altering its account ownership record. */
  enableCloudSyncForOwned(sessionId: string, owner: RemoteOwner): void {
    if (!this.db.inTransaction || this.depth === 0) throw new Error('Cloud sync opt-in requires a trusted session transaction');
    if (isCloudSyncExcludedSession(this.db, sessionId)) {
      throw new Error('Automation sessions are excluded from cloud sync');
    }
    if (!this.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(sessionId)
      || !this.isLocalOnlyOwned(sessionId, owner)) {
      throw new Error('Only local-only sessions owned by the current account can enable cloud sync');
    }
    this.publicationOrigins.associate(RemotePublicationKind.Session, sessionId, owner, hasNoRemotePublicationAuthority(this.db, sessionId));
    this.db.prepare('INSERT INTO remote_sync(local_id,session_id) VALUES (?,?)').run(sessionId, randomUUID());
    this.markProjectionDirty(sessionId);
  }
  /** Restores a same-machine read-only history session back to confirmed local-only ownership for its original owner. */
  restoreReadOnlyOwnership(sessionId: string, owner: RemoteOwner): void {
    if (!this.db.inTransaction || this.depth === 0) throw new Error('Read-only history restore requires a trusted session transaction');
    const updated = this.db.prepare(`
      UPDATE cowork_session_ownership
      SET ownership_status='confirmed'
      WHERE session_id=? AND ownership_status=? AND owner_user_id=? AND owner_scope_key=?
    `).run(sessionId, RemoteHistoryRestore.ReadOnly, owner.userId, owner.scopeKey);
    if (updated.changes !== 1) throw new Error(t('coworkHistoryRecoveryChanged'));
    this.signOwnership(sessionId, owner);
  }
  /** Read-only restore records may only disclose local history to their original account and space. */
  assertHistoryReader(sessionId: string, actor: RemoteOwner | null): boolean {
    const row = this.ownershipRecord(sessionId);
    if (row?.ownership_status === RemoteHistoryRestore.ReadOnly && actor
      && row.owner_user_id === actor.userId && row.owner_scope_key === actor.scopeKey) return true;
    this.assertActor(sessionId, actor);
    return false;
  }
  assertActor(sessionId: string, actor: RemoteOwner | null): void {
    const row = this.ownershipRecord(sessionId);
    if (!row) {
      if (this.options.canReadAnonymousSession?.(sessionId, actor) === false) throw new Error(t('agentAccessUnavailable'));
      return;
    }
    const matches = actor && row.owner_user_id === actor.userId && row.owner_scope_key === actor.scopeKey;
    if (matches && row.ownership_status === RemoteHistoryRestore.ReadOnly) throw new Error(t('remoteRestoredHistoryReadOnly'));
    if (!matches || row.ownership_status !== 'confirmed') throw new Error('Session belongs to another account or requires local recovery');
  }
  /** Stop-only diagnostics from a dispatch witnessed in this process, never a recovery of ownership. */
  quarantinedStopCandidates(actor: RemoteOwner | null): Array<{ sessionId: string; runId: string }> {
    if (!actor) return [];
    const result: Array<{ sessionId: string; runId: string }> = [];
    for (const [sessionId, binding] of this.messageBindings) {
      try { this.assertQuarantinedStop(sessionId, binding.runId, actor); result.push({ sessionId, runId: binding.runId }); }
      catch { /* Corrupt or unverified tasks remain isolated; continue other candidates. */ }
    }
    return result;
  }
  assertQuarantinedStop(sessionId: string, runId: string, actor: RemoteOwner | null): void {
    const binding = this.messageBindings.get(sessionId), row = this.ownershipRecord(sessionId);
    if (!actor || !binding || binding.runId !== runId || !sameOwner(binding.owner, actor)
      || row?.ownership_status !== 'quarantined' || row.owner_user_id !== actor.userId || row.owner_scope_key !== actor.scopeKey)
      throw new Error('REMOTE_QUARANTINE_STOP_UNVERIFIED');
    const run = this.run(sessionId);
    if (!run || run.runId !== binding.runId || terminal.has(run.status)) throw new Error('REMOTE_QUARANTINE_STOP_UNVERIFIED');
  }
  assignNew(sessionId: string, owner: RemoteOwner | null, source: string, parentId?: string, publicationSourceId?: string, syncEnabled = true): void {
    if (owner && (!this.db.inTransaction || this.depth === 0)) throw new Error('Ownership must be recorded in the creation transaction');
    if (isCloudSyncExcludedOwnershipSource(source)) this.publicationOrigins.inheritAutomationSession(sessionId, publicationSourceId, owner);
    else if (!owner || syncEnabled || isCloudSyncExcludedSession(this.db, sessionId)) {
      this.publicationOrigins.capture(RemotePublicationKind.Session, sessionId, owner, parentId);
    }
    if (!owner) return;
    this.db.prepare('INSERT INTO cowork_session_ownership VALUES (?,?,?,?,?,?)').run(sessionId, owner.userId, owner.scopeKey, 'confirmed', source, Date.now());
    this.signOwnership(sessionId, owner);
    if (syncEnabled) {
      this.db.prepare('INSERT INTO remote_sync(local_id,session_id) VALUES (?,?)').run(sessionId, randomUUID());
      if (source === 'remote_command') this.afterCommit(() => {
        if (this.mobileCreates.size >= 16) this.mobileCreates.delete(this.mobileCreates.keys().next().value!);
        this.mobileCreates.set(sessionId, { owner: { ...owner }, until: Date.now() + 60_000 });
        this.projectionCandidateOffset = 0;
      });
    }
  }
  inheritNew(sessionId: string, parentId: string, syncEnabled?: boolean): void {
    const parentOwner = this.owner(parentId);
    const parentSynced = Boolean(parentOwner && this.sync(parentId));
    const effectiveSync = syncEnabled === undefined ? parentSynced : Boolean(parentSynced && syncEnabled);
    this.assignNew(sessionId, parentOwner, 'inherited_parent', parentId, undefined, effectiveSync);
  }
  /** Capture before asynchronous automation creation, so a service switch cannot relabel its source. */
  prepareSourceBinding(owner: RemoteOwner | null, parentSessionId?: string): (sourceId: string) => void {
    const actor = owner ? { ...owner } : null;
    const source = parentSessionId ? this.publicationOrigins.sourceFromSession(parentSessionId, actor) : this.publicationOrigins.captureSource(actor);
    return sourceId => this.db.transaction(() => {
      const existing = this.db.prepare('SELECT 1 FROM remote_source_owner WHERE source_id=?').get(sourceId);
      if (existing && !sameOwner(this.sourceOwner(sourceId), actor)) throw new Error('Automation belongs to another account');
      if (actor) this.db.prepare('INSERT OR IGNORE INTO remote_source_owner VALUES (?,?)').run(sourceId, stableJson(actor));
      this.publicationOrigins.bindAutomationSource(sourceId, actor, existing ? null : source, !!existing);
    })();
  }
  bindSource(sourceId: string, owner: RemoteOwner | null): void {
    this.prepareSourceBinding(owner)(sourceId);
  }
  sourceOwner(sourceId: string): RemoteOwner | null {
    const row = this.db.prepare('SELECT owner_json FROM remote_source_owner WHERE source_id=?').get(sourceId) as any;
    return row ? JSON.parse(row.owner_json) : null;
  }
  canUseSource(sourceId: string, actor: RemoteOwner | null): boolean {
    const bound = this.sourceOwner(sourceId);
    if (bound && !sameOwner(bound, actor)) return false;
    const origin = this.db.prepare('SELECT owner_user_id, owner_scope_key FROM remote_publication_origins WHERE kind=? AND local_id=?')
      .get(RemotePublicationKind.Source, sourceId) as { owner_user_id: string | null; owner_scope_key: string | null } | undefined;
    return !origin || (origin.owner_user_id === (bound?.userId ?? null) && origin.owner_scope_key === (bound?.scopeKey ?? null));
  }
  validateDatabaseInstance(instanceId: string, checkpoint = 0, advance?: () => number): void {
    const stored = this.get<string>('databaseInstance');
    if ((stored && stored !== instanceId) || (this.get<number>('databaseCheckpoint') || 0) !== checkpoint) {
      this.db.transaction(() => {
        this.db.prepare("UPDATE cowork_session_ownership SET ownership_status='quarantined'").run();
        this.db.prepare('DELETE FROM remote_outbox').run();
        this.db.prepare('DELETE FROM remote_source_owner').run();
        this.put('executionHistoryComplete', false);
        this.db.prepare("DELETE FROM remote_state WHERE key LIKE 'inbox:%' OR key LIKE 'import:%' OR key LIKE 'registration:%'").run();
      })();
    }
    this.put('databaseInstance', instanceId);
    this.put('databaseCheckpoint', checkpoint);
    this.advanceCheckpoint = advance || null;
  }
  async verifyExecutionDatabaseHealth(): Promise<boolean> {
    return this.databaseHealth ? this.databaseHealth.verify() : this.db.pragma('quick_check', { simple: true }) === 'ok';
  }
  hasCompleteExecutionHistory(): boolean {
    return !this.recoveringRuns && !this.securityRecoveryRequired
      && !this.db.prepare("SELECT 1 FROM remote_corrupt_state WHERE key LIKE 'run:%' LIMIT 1").get() && this.get<boolean>('executionHistoryComplete') !== false
      && (this.databaseHealth ? this.databaseHealth.current() : this.db.pragma('quick_check', { simple: true }) === 'ok');
  }
  markRunDispatched(sessionId: string): void {
    const run = this.run(sessionId);
    if (!run) return;
    this.transaction(() => {
      // Publishing a reserved run changes the summary from run=null to this run.
      // It must have a newer control version even if execution has not left starting yet.
      if (this.get<boolean>(`runPublished:${run.runId}`) === false) this.bumpControl(sessionId);
      this.put(`runPublished:${run.runId}`, true);
      this.markProjectionDirty(sessionId);
    });
    const commandId = this.get<string>(`runCommand:${sessionId}`);
    if (commandId !== null && typeof commandId !== 'string') throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
    if (this.messageBindings.size >= 1000) this.messageBindings.delete(this.messageBindings.keys().next().value!);
    if (!this.db.inTransaction) this.messageBindings.set(sessionId, { runId: run.runId, commandId, owner: this.owner(sessionId) });
    remoteDiagnosticLog('desktop.run.dispatch_started', { localSessionId: sessionId, runId: run.runId, commandId, result: 'success' }, 'info');
  }
  quarantineAll(): void {
    this.db.transaction(() => {
      this.db.prepare("UPDATE cowork_session_ownership SET ownership_status='quarantined'").run();
      this.db.prepare('DELETE FROM remote_outbox').run();
    })();
  }
  /** A copied history archive never becomes a live legacy writer after a cache or control-ledger restart. */
  hasIndependentHistoryFence(sessionId: string): boolean {
    return hasRemoteDeletionAdoption(this, sessionId) || !!this.db.prepare(`SELECT 1 FROM remote_history_migrations h JOIN remote_sync s ON s.local_id=h.local_id
      WHERE h.local_id=? AND json_extract(h.manifest_json,'$.context.sessionId')=s.session_id
      AND json_extract(h.manifest_json,'$.legacy.sync_environment') IS s.sync_environment LIMIT 1`).get(sessionId);
  }
  private requireLegacyHistoryWriter(sessionId: string): void {
    if (this.hasIndependentHistoryFence(sessionId)) throw new RemoteTaskDataError('REMOTE_LEGACY_WRITER_FENCED');
  }
  /** Atomic execution identity; this accessor never opens or decodes a history projection. */
  controlBinding(sessionId: string): CoreRemoteBinding | null {
    return this.controlBindingStmt.get(sessionId) as CoreRemoteBinding || null;
  }
  controlBindings(owner: RemoteOwner, limit?: number, offset = 0, order: 'identity' | 'recent' = 'identity'): CoreRemoteBinding[] {
    const bounded = limit !== undefined;
    const size = Number.isSafeInteger(limit) ? Math.min(128,Math.max(1,limit!)) : 32;
    const skip = Number.isSafeInteger(offset) ? Math.max(0,offset) : 0;
    const useRecent = order === 'recent' && this.sessionHasUpdatedAt();
    return this.db.prepare(`SELECT s.local_id,s.session_id,s.device_id,s.sync_environment,s.migration_frozen FROM remote_sync s
      JOIN cowork_session_ownership o ON o.session_id=s.local_id ${useRecent ? 'LEFT JOIN cowork_sessions c ON c.id=s.local_id' : ''}
      WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed' ORDER BY ${useRecent ? 'CASE WHEN c.id IS NULL THEN 1 ELSE 0 END DESC, COALESCE(c.updated_at,0) DESC,' : ''} s.local_id ${bounded ? 'LIMIT ? OFFSET ?' : ''}`)
      .all(owner.userId, owner.scopeKey,...(bounded ? [size,skip] : [])) as CoreRemoteBinding[];
  }
  sync(sessionId: string): SyncRow | null { return this.syncStmt.get(sessionId) as SyncRow || null; }
  sessions(owner: RemoteOwner): SyncRow[] {
    return this.db.prepare(`SELECT s.* FROM remote_sync s JOIN cowork_session_ownership o ON o.session_id=s.local_id
      WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed'`).all(owner.userId, owner.scopeKey) as SyncRow[];
  }
  localSessionId(remoteSessionId: string): string | null {
    return (this.db.prepare('SELECT local_id FROM remote_sync WHERE session_id=?').get(remoteSessionId) as any)?.local_id || null;
  }
  /** Repair hints never disambiguate a duplicate local binding by row order. */
  uniqueLocalSessionId(remoteSessionId: string): string | null {
    const rows = this.db.prepare('SELECT local_id FROM remote_sync WHERE session_id=? LIMIT 2')
      .all(remoteSessionId) as Array<{ local_id: string }>;
    return rows.length === 1 ? rows[0].local_id : null;
  }
  bindRemote(sessionId: string, remoteId: string, deviceId: string, environment?: string | null): void {
    const row = this.sync(sessionId);
    if (row?.sync_protocol_version === RemoteRetention.Version && (row.session_id !== remoteId || row.device_id !== deviceId)) throw new RemoteSyncStateError('Cannot rebind an active synchronization stream');
    this.db.prepare('UPDATE remote_sync SET session_id=?,device_id=?,sync_environment=COALESCE(sync_environment,?) WHERE local_id=?')
      .run(remoteId, deviceId, this.projectionIdentity?.environment || environment || null, sessionId);
  }
  setDeletionProjectionSupported(supported: boolean): void {
    if (this.deletionProjectionSupported === supported) return;
    this.deletionProjectionSupported = supported;
    for (const { session_id } of this.projectionSessions()) {
      if (supported) this.deletionGuard(session_id);
      this.markProjectionDirty(session_id);
    }
  }
  deletionGuard(sessionId: string): DeletionGuard {
    const key = `${RemoteDeletion.Guard}${sessionId}`;
    const saved = this.get<DeletionGuard>(key);
    if (saved) return saved;
    const guard = { version: '1', runId: this.run(sessionId)?.runId || null };
    this.put(key, guard);
    return guard;
  }
  assertNoDeletionEffect(sessionId: string): void {
    const fence = this.get<{ phase: string }>(`${RemoteDeletion.Fence}${sessionId}`);
    if (this.get(`${RemoteDeletion.Closed}${sessionId}`) || fence && [RemoteDeletion.EffectStarted, RemoteDeletion.Stopped, RemoteDeletion.Reconciling].some(phase => phase === fence.phase)) {
      throw new Error('REMOTE_SESSION_DELETION_IN_PROGRESS');
    }
  }
  /** Local deletion is global; its remote closure receipt closes only the original stream. */
  reconcileDeletionSync(sessionId: string, context?: RemoteDeletionSyncContext) {
    return reconcileRemoteDeletionSync(this, sessionId, context);
  }
  isExecutionDeletionClosed(sessionId: string): boolean {
    if (!this.get(`${RemoteDeletion.Closed}${sessionId}`)) return false;
    const row = this.sync(sessionId), owner = this.owner(sessionId);
    const deleted = this.get<{ owner: RemoteOwner; sessionId: string; deviceId: string; environment: string | null; streamEpoch: string | null }>(`localGcDeleted:${sessionId}`);
    if (!row || !owner || !deleted || !sameOwner(owner, deleted.owner)
      || this.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(sessionId)) return true;
    return row.session_id === deleted.sessionId && row.device_id === deleted.deviceId && row.stream_epoch === deleted.streamEpoch
      && (!row.sync_environment || !deleted.environment
        || samePersistedRemoteEnvironment(this, { owner, deviceId: row.device_id }, row.sync_environment, deleted.environment));
  }
  isSyncClosed(sessionId: string): boolean {
    if (this.hasStateKey(`localGcDeleted:${sessionId}`)
      && isRemoteDeletionSettled(this, sessionId)) return true;
    return this.isExecutionDeletionClosed(sessionId);
  }
  advanceDeletionGuard(sessionId: string, runId?: string | null): void {
    this.assertNoDeletionEffect(sessionId);
    const previous = this.deletionGuard(sessionId);
    this.put(`${RemoteDeletion.Guard}${sessionId}`, { version: String(BigInt(previous.version) + 1n), runId: runId === undefined ? previous.runId : runId });
  }
  run(sessionId: string): RemoteRun | null {
    if (this.isRunIsolated(sessionId)) throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
    const run = this.get<RemoteRun>(`run:${sessionId}`);
    if (run !== null && (!run || typeof run.runId !== 'string' || !run.runId || typeof run.status !== 'string'
      || !['starting', 'running', 'waiting_approval', 'waiting_local', 'cancelling', 'reconciling', ...terminal].includes(run.status)
      || typeof run.statusVersion !== 'string' || !/^[1-9][0-9]*$/u.test(run.statusVersion))) throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
    return run;
  }
  activeDecisionRun(sessionId: string): RemoteRun | null {
    const run = this.run(sessionId);
    return run && !terminal.has(run.status) ? run : null;
  }
  messageRunBinding(sessionId: string): { runId: string; commandId: string | null } | null {
    if (inLocalGoalCommand(sessionId)) return null;
    const binding = this.messageBindings.get(sessionId);
    if (binding) {
      const owner = this.owner(sessionId);
      if ((owner !== null || binding.owner !== null) && !sameOwner(owner, binding.owner)) throw new Error('REMOTE_RUN_OWNER_CHANGED');
      return binding;
    }
    const run = this.run(sessionId);
    if (!run) return null;
    const commandId = this.get<string>(`runCommand:${sessionId}`);
    if (commandId !== null && typeof commandId !== 'string') throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
    return { runId: run.runId, commandId };
  }
  controlVersion(sessionId: string): string { return this.get<string>(`control:${sessionId}`) || '0'; }
  beginRun(sessionId: string, runId: string = randomUUID(), commandId: string | null = null): RemoteRun {
    if (this.recoveringRuns) this.runtimeTouchedSessions.add(sessionId);
    this.assertNoDeletionEffect(sessionId);
    if (this.isRunIsolated(sessionId)) throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
    const previous = this.run(sessionId);
    if (previous && !terminal.has(previous.status)) throw new Error('REMOTE_SESSION_BUSY');
    const run: RemoteRun = { runId, status: 'starting', statusVersion: '1', startedAt: iso(Date.now()), finishedAt: null, error: null };
    this.transaction(() => {
      // The claim may predate a concurrent commit. Do not overwrite execution evidence when reserving a mobile run.
      const owner = this.owner(sessionId);
      if (commandId !== null && (this.get(`runCommand:${sessionId}`) === commandId || this.hasStateKey(`runPublished:${runId}`)
        || this.hasStateKey(`syncRunTarget:${runId}`) || this.hasStateKey(`runHistory:${sessionId}:${runId}`)
        || this.hasExecutionEvidence(runId, false)
        || this.hasMobileCommandEvidence(commandId, owner, sessionId, this.controlBinding(sessionId)?.device_id || null)))
        throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
      this.advanceDeletionGuard(sessionId, runId);
      this.remove(`gatewayRun:${sessionId}`);
      this.db.prepare('INSERT OR REPLACE INTO local_execution_dispatch VALUES (?,?,?,?,?,?,1)').run(
        sessionId, runId, commandId ? LocalDispatchOrigin.Mobile : LocalDispatchOrigin.Unknown,
        payloadHash(owner), this.dispatchBootId, LocalDispatchPhase.Prepared);
      this.afterCommit(() => this.prepareFileRunOrdinal(sessionId, runId));
      this.put(`run:${sessionId}`, run);
      this.put(`runHistory:${sessionId}:${runId}`, run);
      const target = owner && (commandId !== null || this.sync(sessionId)) ? activeRemoteSyncTargetContext(this, owner) : null;
      if (target) this.put(`syncRunTarget:${runId}`, target.targetId);
      this.put(`runCommand:${sessionId}`, commandId);
      this.put(`runPublished:${runId}`, commandId === null);
      this.hintLiveSession(sessionId);
      this.bumpControl(sessionId);
      this.markProjectionDirty(sessionId);
    });
    return run;
  }
  /** File capture is optional. Never roll back a text run because its counter is damaged. */
  private prepareFileRunOrdinal(sessionId: string, runId: string): void {
    try {
      this.transaction(() => {
        if (this.run(sessionId)?.runId !== runId) return;
        const previous = this.get<unknown>(`fileRunOrdinal:${sessionId}`);
        if (previous !== null && (typeof previous !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(previous) || previous.length > 30)) throw new Error('REMOTE_FILE_ORDINAL_INVALID');
        const ordinal = String(BigInt(previous as string || '0') + 1n);
        this.put(`fileRunOrdinal:${sessionId}`, ordinal);
        this.put(`fileRunOrdinal:${sessionId}:${runId}`, ordinal);
      });
    } catch {
      remoteDiagnosticLog('remote.record.quarantined', { localSessionId: sessionId, runId, lane: 'files', reason: 'RECORD_INVALID' }, 'warn');
    }
  }
  /** Only a live desktop submission may opt into same-boot never-dispatched recovery. */
  prepareLocalDispatch(sessionId: string, request?: unknown): void {
    const run = this.run(sessionId);
    if (!run || this.get(`runCommand:${sessionId}`) !== null) return;
    this.transaction(() => {
      const changed = this.db.prepare('UPDATE local_execution_dispatch SET origin=? WHERE session_id=? AND run_id=? AND boot_id=? AND phase=? AND owner_hash=?')
        .run(LocalDispatchOrigin.Local, sessionId, run.runId, this.dispatchBootId, LocalDispatchPhase.Prepared, payloadHash(this.owner(sessionId))).changes;
      if (changed && request !== undefined) this.db.prepare('INSERT OR IGNORE INTO local_execution_origin VALUES (?,?,?,?,?)').run(sessionId, run.runId,
        LocalDispatchOrigin.Local, payloadHash(this.owner(sessionId)), stableJson({ requestHash: payloadHash(request) }));
    });
  }
  bindExecutionSource(sessionId: string, sourceId: string): void {
    const owner = this.owner(sessionId);
    if (!owner || !sameOwner(owner, this.sourceOwner(sourceId)) || !/^(im|cron):/u.test(sourceId)) return;
    this.put(`executionSource:${sessionId}`, { sourceId, ownerHash: payloadHash(owner) });
  }
  recordExternalExecution(sessionId: string, gatewayRunId: string): boolean {
    const run = this.run(sessionId), owner = this.owner(sessionId);
    const source = this.get<{ sourceId: string; ownerHash: string }>(`executionSource:${sessionId}`);
    if (!run || !owner || !gatewayRunId || !source || source.ownerHash !== payloadHash(owner)
      || !sameOwner(owner, this.sourceOwner(source.sourceId)) || this.get(`runCommand:${sessionId}`) !== null) return false;
    const origin = source.sourceId.startsWith('im:') ? LocalDispatchOrigin.Im : source.sourceId.startsWith('cron:') ? LocalDispatchOrigin.Cron : null;
    if (!origin) return false;
    return this.transaction(() => {
      const changed = this.db.prepare('UPDATE local_execution_dispatch SET origin=?,phase=?,version=version+1 WHERE session_id=? AND run_id=? AND origin=?')
        .run(origin, LocalDispatchPhase.Dispatching, sessionId, run.runId, LocalDispatchOrigin.Unknown).changes;
      if (!changed) {
        return !!this.db.prepare('SELECT 1 FROM local_execution_origin WHERE session_id=? AND run_id=? AND origin=? AND evidence_json=?')
          .get(sessionId, run.runId, origin, stableJson({ sourceId: source.sourceId, gatewayRunId }));
      }
      this.db.prepare('INSERT OR IGNORE INTO local_execution_origin VALUES (?,?,?,?,?)').run(sessionId, run.runId, origin,
        payloadHash(owner), stableJson({ sourceId: source.sourceId, gatewayRunId }));
      return true;
    });
  }
  /** Missing publication or origin records alone never prove a mobile start was not dispatched. */
  hasPreparedMobileStart(entry: InboxEntry, deviceId: string): boolean {
    const { localSessionId: id, remoteSessionId, runId, command, owner } = entry;
    if (!id || !runId || !remoteSessionId || entry.state !== RemoteInboxState.Prepared || entry.result !== null
      || command.runId !== runId || command.sessionId !== remoteSessionId || command.request?.deviceId !== deviceId
      || this.uniqueLocalSessionId(remoteSessionId) !== id || this.sync(id)?.device_id !== deviceId
      || !sameOwner(owner, this.owner(id)) || this.isRunIsolated(id) || this.hasStateKey(`gatewayRun:${id}`)
      || this.get(`runCommand:${id}`) !== command.commandId || this.get(`runPublished:${runId}`) !== false
      || entry.targetId && this.get(`syncRunTarget:${runId}`) !== entry.targetId) return false;
    const run = this.run(id);
    return !!run && run.runId === runId && ['starting', 'reconciling'].includes(run.status)
      && stableJson(run) === stableJson(this.get(`runHistory:${id}:${runId}`))
      && !!this.db.prepare(`SELECT 1 FROM local_execution_dispatch d
        WHERE session_id=? AND run_id=? AND origin=? AND phase=? AND version=1 AND owner_hash=?
        AND NOT EXISTS (SELECT 1 FROM local_execution_origin o WHERE o.session_id=d.session_id AND o.run_id=d.run_id)`)
        .get(id, runId, LocalDispatchOrigin.Mobile, LocalDispatchPhase.Prepared, payloadHash(owner));
  }
  /** Only a fresh server permit may transfer an intact prior-boot reservation to this process. */
  resumePreparedMobileStart(entry: InboxEntry, deviceId: string): boolean {
    return this.transaction(() => this.hasPreparedMobileStart(entry, deviceId)
      && this.db.prepare('UPDATE local_execution_dispatch SET boot_id=? WHERE session_id=? AND run_id=? AND phase=? AND version=1')
        .run(this.dispatchBootId, entry.localSessionId, entry.runId, LocalDispatchPhase.Prepared).changes === 1);
  }
  private mobileOriginMatches(sessionId: string, runId: string, owner: RemoteOwner, fact: MobileOriginEvidence): boolean {
    return !!fact.operation && this.get(`runCommand:${sessionId}`) === fact.operation.commandId
      && !!this.mobileOriginEntry(sessionId, runId, owner, fact);
  }
  private mobileOrigin(sessionId: string, runId: string, owner: RemoteOwner): MobileOriginEvidence | null {
    const origin = this.db.prepare('SELECT evidence_json FROM local_execution_origin WHERE session_id=? AND run_id=? AND origin=? AND owner_hash=?')
      .get(sessionId, runId, LocalDispatchOrigin.Mobile, payloadHash(owner)) as { evidence_json: string } | undefined;
    return origin ? JSON.parse(origin.evidence_json)?.mobile ?? null : null;
  }
  private mobileOriginEntry(sessionId: string, runId: string, owner: RemoteOwner, fact: MobileOriginEvidence,
    readState: <T>(key: string) => T | null = key => this.get(key)): InboxEntry | null {
    const operation = fact.operation;
    if (!operation || operation.phase !== 'executing' || operation.sessionId !== sessionId || operation.runId !== runId
      || !operation.owner || !sameOwner(operation.owner, owner) || operation.inboxKey !== fact.inboxKey || !fact.inboxKey?.startsWith('inbox:')
      || operation.commandId !== fact.journal.operationId || payloadHash(operation) !== fact.journal.operationDigest) return null;
    const entry = readState<InboxEntry>(fact.inboxKey), binding = this.controlBinding(sessionId);
    return !!entry?.command && !!entry.owner && !!binding && !!fact.deviceId && binding.device_id === fact.deviceId && binding.session_id === entry.remoteSessionId
      && entry.localSessionId === sessionId && entry.runId === runId && sameOwner(entry.owner, owner)
      && entry.command.commandId === operation.commandId && entry.command.runId === runId
      && ['create_session', 'send_message'].includes(entry.command.type) && entry.command.request?.type === entry.command.type
      && entry.command.request?.commandId === operation.commandId && entry.command.requestHash === operation.requestHash
      && payloadHash(entry.command.request) === operation.requestHash && (entry.targetId || null) === fact.targetId
      && (!fact.targetId || readState(`syncRunTarget:${runId}`) === fact.targetId)
      && !!fact.claimId && entry.command.claimId === fact.claimId && typeof entry.command.claimToken === 'string'
      && payloadHash(entry.command.claimToken) === fact.claimTokenHash && Number.isFinite(Date.parse(entry.command.claimUntil || '')) ? entry : null;
  }
  // A verified legacy upgrade moves the inbox key and run routing, but cannot rewrite the signed operation.
  // Only the read-only repair path may compare the archived receipt with the migrated copy.
  private migratedAppliedReceipt(sessionId: string, run: RemoteRun, owner: RemoteOwner, targetId: string,
    candidate: RemoteSyncRepairCandidate, fact: MobileOriginEvidence): InboxEntry | null {
    const remoteSessionId = candidate.sessionId;
    const legacy = `legacy:${payloadHash([owner.userId, owner.scopeKey, fact.deviceId])}`;
    const { commandId } = fact.operation;
    if (!terminal.has(run.status) || fact.targetId !== legacy || fact.inboxKey !== `inbox:${legacy}:${commandId}`
      || this.hasStateKey(fact.inboxKey) || this.hasStateKey(`inbox:${commandId}`)) return null;
    const archive = `admission:${targetId}`;
    const verified = this.db.prepare(`SELECT 1 FROM remote_sync_session_admissions a
      JOIN remote_sync_target_active x ON x.target_id=a.target_id AND x.owner_user_id=a.owner_user_id AND x.owner_scope_key=a.owner_scope_key
      JOIN remote_sync r ON r.local_id=a.local_session_id AND r.session_id=a.remote_session_id AND r.device_id=a.device_id
        AND r.sync_environment=a.target_id AND r.migration_frozen=0
      JOIN remote_sync_targets t ON t.target_id=a.target_id AND t.device_id=a.device_id AND json_valid(t.sync_target_json)=1
      JOIN remote_sync_targets p ON p.target_id=a.origin_environment AND p.device_id=a.device_id AND p.sync_target_json IS NULL
      JOIN remote_sync_target_aliases m ON m.target_id=a.target_id AND m.environment=a.origin_environment
      WHERE a.target_id=? AND a.local_session_id=? AND a.remote_session_id=? AND a.device_id=? AND a.owner_user_id=? AND a.owner_scope_key=?
        AND a.origin_environment=? AND a.admission='verified' AND a.archive_id=?
        AND t.owner_user_id=a.owner_user_id AND t.owner_scope_key=a.owner_scope_key
        AND p.owner_user_id=a.owner_user_id AND p.owner_scope_key=a.owner_scope_key`)
      .get(targetId, sessionId, remoteSessionId, fact.deviceId, owner.userId, owner.scopeKey, legacy, archive);
    if (!verified) return null;
    const read = this.db.prepare(`SELECT row_json FROM remote_sync_admission_evidence
      WHERE archive_id=? AND table_name=? AND row_key=? AND octet_length(row_json)<=1048576`).pluck();
    const archived = <T>(table: string, key: string): T | null => {
      const raw = read.get(archive, table, key);
      if (typeof raw !== 'string') return null;
      try { return JSON.parse(raw); } catch { return null; }
    };
    const binding = archived<SyncRow>('remote_sync', sessionId);
    if (!binding || binding.migration_frozen !== 0 || binding.local_id !== sessionId || binding.session_id !== remoteSessionId
      || binding.device_id !== fact.deviceId || binding.sync_environment !== legacy) return null;
    const readState = <T>(key: string): T | null => {
      const row = archived<{ key: string; value: string }>('remote_state', key);
      if (row?.key !== key || typeof row.value !== 'string') return null;
      try { return JSON.parse(row.value); } catch { return null; }
    };
    if (readState(`runPublished:${run.runId}`) !== true
      || stableJson(readState(`runHistory:${sessionId}:${run.runId}`)) !== stableJson(run)) return null;
    const prior = this.mobileOriginEntry(sessionId, run.runId, owner, fact, readState);
    if (!prior || prior.state !== RemoteInboxState.Applied) return null;
    const moved = this.get<InboxEntry>(`inbox:${targetId}:${commandId}`);
    if (moved?.command?.status !== RemoteCommandStatus.Applied) return null;
    if (prior.command.status === RemoteCommandStatus.Applied)
      return stableJson(moved) === stableJson({ ...prior, targetId }) ? moved : null;

    // A local started result is saved before its ACK. Accept only that exact next server receipt
    // on the verified route, with the original signed request, claim and terminal history intact.
    type Receipt = InboxEntry['command'] & { result?: unknown; error?: unknown; updatedAt?: string; deviceId?: string; currentClaimId?: string };
    const before = prior.command as Receipt, after = moved.command as Receipt;
    if (candidate.kind !== RemoteSyncRepairKind.Starts || before.status !== RemoteCommandStatus.Received
      || before.result !== null || before.error !== null || before.detailState !== undefined
      || before.currentClaimId !== undefined && before.currentClaimId !== fact.claimId
      || before.deviceId !== fact.deviceId || before.request.deviceId !== fact.deviceId
      || before.type === 'send_message' && before.request.sessionId !== remoteSessionId
      || typeof before.statusVersion !== 'string' || !/^[1-9]\d{0,18}$/u.test(before.statusVersion)
      || BigInt(before.statusVersion) < 3n || String(BigInt(before.statusVersion) + 1n) !== candidate.statusVersion
      || typeof before.updatedAt !== 'string' || typeof after.updatedAt !== 'string'
      || !(Date.parse(after.updatedAt) >= Date.parse(before.updatedAt))
      || stableJson(prior.result ?? null) !== stableJson({ outcome: 'started' })) return null;
    const command = { ...before, status: RemoteCommandStatus.Applied, statusVersion: candidate.statusVersion,
      updatedAt: after.updatedAt, result: prior.result, ...(after.detailState === RemoteRetention.Compacted
        ? { detailState: RemoteRetention.Compacted, currentClaimId: fact.claimId } : {}) };
    return stableJson(moved) === stableJson({ ...prior, targetId, command }) ? moved : null;
  }
  /** The current dispatch row is replaced on each turn. Older starts must retain their own signed origin and terminal history. */
  repairableMobileRun(sessionId: string, targetId: string, deviceId: string,
    candidate: RemoteSyncRepairCandidate, verify: (record: RemoteSecurityCommit) => boolean): RemoteRun | null {
    const { commandId, runId, statusVersion } = candidate;
    const owner = this.owner(sessionId);
    if (!owner || !commandId || !runId || !statusVersion || !/^[1-9]\d{0,18}$/u.test(statusVersion)
      || this.needsSecurityRecovery() || !this.isTaskAdmitted(sessionId) || this.get(`runPublished:${runId}`) !== true
      || this.get(`syncRunTarget:${runId}`) !== targetId) return null;
    const current = this.run(sessionId);
    if (!current || this.get(`runPublished:${current.runId}`) !== true || this.get(`syncRunTarget:${current.runId}`) !== targetId) return null;
    const history = this.get<{ targetId: string; runIds: string[] }>(`syncTargetHistory:${sessionId}`);
    if (history && (history.targetId !== targetId || !Array.isArray(history.runIds)
      || history.runIds.includes(runId) || history.runIds.includes(current.runId))) return null;
    const run = this.get<RemoteRun>(`runHistory:${sessionId}:${runId}`);
    if (!run || run.runId !== runId || typeof run.statusVersion !== 'string' || !/^[1-9]\d{0,18}$/u.test(run.statusVersion)
      || BigInt(run.statusVersion) > 9223372036854775807n || typeof run.startedAt !== 'string'
      || Object.keys(run).some(key => !['runId', 'status', 'statusVersion', 'startedAt', 'finishedAt', 'error'].includes(key))
      || run.error !== null && (typeof run.error?.message !== 'string'
        || payloadHash(run.error) !== payloadHash(remoteError(47019, 'EXECUTION_FAILED', run.error.message)))) return null;
    const started = Date.parse(run.startedAt), finished = Date.parse(run.finishedAt || '');
    if (!Number.isFinite(started) || isInheritedTaskUsage(started, taskUsageForkAt(this.db, sessionId))
      || (terminal.has(run.status) ? !Number.isFinite(finished) || finished < started : run.finishedAt !== null)) return null;
    if (current.runId === runId) {
      const dispatch = this.getDispatchSummary(sessionId, runId);
      if (dispatch?.origin !== LocalDispatchOrigin.Mobile || dispatch.phase !== LocalDispatchPhase.Dispatching
        || this.get(`runCommand:${sessionId}`) !== commandId || payloadHash(run) !== payloadHash(current)) return null;
    } else if (!terminal.has(run.status) || !(finished <= Date.parse(current.startedAt || ''))
      || this.get(`runCommand:${sessionId}`) === commandId) return null;

    const fact = this.mobileOrigin(sessionId, runId, owner);
    if (!fact || fact.deviceId !== deviceId || fact.operation?.commandId !== commandId || !verify(fact.journal)) return null;
    const entry = fact.targetId === targetId ? this.mobileOriginEntry(sessionId, runId, owner, fact)
      : this.migratedAppliedReceipt(sessionId, run, owner, targetId, candidate, fact);
    if (!entry || entry.command.sessionId !== candidate.sessionId || entry.remoteSessionId !== candidate.sessionId) return null;
    if (entry.state === RemoteInboxState.Applied) {
      if (entry.result?.outcome !== 'started') return null;
    } else if ((entry.state !== RemoteInboxState.Executing && entry.state !== RemoteInboxState.Unknown)
      || entry.result !== null || current.runId !== runId || !this.nativeStartReceipt(sessionId, runId, commandId)) return null;
    // An ACK can be lost after the desktop durably saved its applied result. Never change that receipt here.
    const { status, statusVersion: observed } = entry.command;
    if (status === RemoteCommandStatus.Applied) return observed === statusVersion ? run : null;
    return (status === RemoteCommandStatus.Received || status === RemoteCommandStatus.Unknown)
      && typeof observed === 'string' && /^[1-9]\d{0,18}$/u.test(observed) && BigInt(observed) < BigInt(statusVersion) ? run : null;
  }
  private nativeStartReceipt(sessionId: string, runId: string, commandId: string): boolean {
    const binding = this.get<PersistedGatewayRunBinding & { acceptedCommandId?: string }>(`gatewayRun:${sessionId}`);
    if (!binding?.sessionKey || binding.remoteRunId !== runId || binding.acceptedCommandId !== commandId
      || binding.runId !== 'mobile-' + createHash('sha256').update(runId).digest('hex')) return false;
    const native = this.db.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id=?').pluck().get(sessionId) as string | null | undefined;
    return classifyPersistedRunBinding(binding, runId, native, true) === LegacyRunClassification.ActiveDshBinding;
  }
  /** A positive native receipt can outlive the process about to ACK it. */
  hasAcceptedMobileStart(entry: InboxEntry, deviceId: string, verify: (record: RemoteSecurityCommit) => boolean): boolean {
    const { localSessionId: sessionId, runId, command, owner } = entry;
    if (!sessionId || !runId || !deviceId || !['unknown', 'executing'].includes(entry.state)
      || !['create_session', 'send_message'].includes(command.type) || !sameOwner(owner, this.owner(sessionId))
      || this.isRunIsolated(sessionId) || this.needsSecurityRecovery()
      || command.sessionId !== entry.remoteSessionId || command.runId !== runId
      || this.get(`runPublished:${runId}`) !== true || this.run(sessionId)?.runId !== runId) return false;
    if (!this.nativeStartReceipt(sessionId, runId, command.commandId)) return false;
    const dispatch = this.getDispatchSummary(sessionId, runId);
    if (dispatch?.origin !== LocalDispatchOrigin.Mobile || dispatch.phase !== LocalDispatchPhase.Dispatching) return false;
    const fact = this.mobileOrigin(sessionId, runId, owner);
    return !!fact && fact.deviceId === deviceId && fact.operation?.commandId === command.commandId
      && fact.operation.requestHash === command.requestHash && fact.claimId === command.claimId
      && typeof command.claimToken === 'string' && payloadHash(command.claimToken) === fact.claimTokenHash
      && (entry.targetId ?? null) === fact.targetId && verify(fact.journal) && this.mobileOriginMatches(sessionId, runId, owner, fact);
  }
  /** Copy original execution evidence inside the same core commit, never infer it from missing inbox rows. */
  recordCommittedExecution(operationId: string, value: unknown, journal: RemoteSecurityCommit): void {
    const operation = value as MobileOriginEvidence['operation'];
    if (!operation || operation.phase !== 'executing' || typeof operation.inboxKey !== 'string' || !operation.inboxKey.startsWith('inbox:')
      || operation.commandId !== operationId || typeof operation.sessionId !== 'string' || typeof operation.runId !== 'string') return;
    const entry = this.get<InboxEntry>(operation.inboxKey), owner = this.owner(operation.sessionId), binding = this.controlBinding(operation.sessionId);
    if (!entry || !owner || !binding || !entry.command.claimId || !entry.command.claimToken) return;
    const fact: MobileOriginEvidence = { inboxKey: operation.inboxKey, operation, journal, deviceId: binding.device_id,
      targetId: entry.targetId || null, claimId: entry.command.claimId, claimTokenHash: payloadHash(entry.command.claimToken) };
    const dispatch = this.db.prepare('SELECT origin,run_id,owner_hash FROM local_execution_dispatch WHERE session_id=?').get(operation.sessionId) as { origin: string; run_id: string; owner_hash: string } | undefined;
    if (!dispatch || dispatch.origin !== LocalDispatchOrigin.Mobile || dispatch.run_id !== operation.runId || dispatch.owner_hash !== payloadHash(owner)
      || !this.mobileOriginMatches(operation.sessionId, operation.runId, owner, fact)) return;
    this.db.prepare('INSERT OR IGNORE INTO local_execution_origin VALUES (?,?,?,?,?)').run(operation.sessionId, operation.runId,
      LocalDispatchOrigin.Mobile, payloadHash(owner), stableJson({ mobile: fact }));
  }
  markExecutionDispatch(sessionId: string, expectedRunId: string): void {
    const run = this.run(sessionId);
    if (!run || run.runId !== expectedRunId || terminal.has(run.status)) throw new Error('REMOTE_RUN_CHANGED');
    const row = this.db.prepare('SELECT * FROM local_execution_dispatch WHERE session_id=?').get(sessionId) as
      { run_id: string; boot_id: string; phase: string; version: number; owner_hash: string } | undefined;
    if (!row) return; // Legacy runs never qualify for automatic never-dispatched settlement.
    if (row.run_id !== run.runId || row.boot_id !== this.dispatchBootId || row.owner_hash !== payloadHash(this.owner(sessionId))) throw new Error('REMOTE_RUN_CHANGED');
    if (row.phase === LocalDispatchPhase.Dispatching) return;
    if (row.phase !== LocalDispatchPhase.Prepared || this.db.prepare('UPDATE local_execution_dispatch SET phase=?,version=version+1 WHERE session_id=? AND run_id=? AND phase=? AND version=?')
      .run(LocalDispatchPhase.Dispatching, sessionId, run.runId, LocalDispatchPhase.Prepared, row.version).changes !== 1) throw new Error('REMOTE_RUN_CHANGED');
  }
  settleUndispatchedRun(sessionId: string, runId: string): boolean {
    return this.transaction(() => {
      const run = this.run(sessionId);
      if (!run || run.runId !== runId || this.get(`runCommand:${sessionId}`) !== null) return false;
      const changed = this.db.prepare('UPDATE local_execution_dispatch SET phase=?,version=version+1 WHERE session_id=? AND run_id=? AND boot_id=? AND origin=? AND phase=? AND version=1 AND owner_hash=?')
        .run(LocalDispatchPhase.NotDispatched, sessionId, runId, this.dispatchBootId, LocalDispatchOrigin.Local,
          LocalDispatchPhase.Prepared, payloadHash(this.owner(sessionId))).changes;
      if (changed !== 1) return false;
      this.updateRun(sessionId, 'interrupted');
      return true;
    });
  }
  /** Settles a local desktop reservation from a prior boot that provably never crossed beforeDispatch. */
  settlePriorUndispatchedLocalRun(sessionId: string, runId: string): boolean {
    return this.transaction(() => {
      if (!this.hasCompleteExecutionHistory()) return false;
      const run = this.run(sessionId);
      if (!run || run.runId !== runId || run.status !== RemoteRunStatus.Reconciling) return false;
      if (
        this.get(`runCommand:${sessionId}`) !== null
        || this.get(`inputFence:${sessionId}`) !== null
        || this.get(`pendingRunStop:${sessionId}`) !== null
        || this.get(`desktopStop:${sessionId}`) !== null
      ) {
        return false;
      }
      const binding = this.get<PersistedGatewayRunBinding>(`gatewayRun:${sessionId}`);
      if (classifyPersistedRunBinding(binding, runId) !== LegacyRunClassification.MissingGatewayBinding) {
        return false;
      }
      const changed = this.db.prepare(
        `UPDATE local_execution_dispatch SET phase=?,version=version+1
          WHERE session_id=? AND run_id=? AND boot_id<>? AND origin=? AND phase=? AND version=1 AND owner_hash=?`,
      ).run(
        LocalDispatchPhase.NotDispatched,
        sessionId,
        runId,
        this.dispatchBootId,
        LocalDispatchOrigin.Local,
        LocalDispatchPhase.Prepared,
        payloadHash(this.owner(sessionId)),
      ).changes;
      if (changed !== 1) return false;
      this.updateRun(sessionId, RemoteRunStatus.Interrupted);
      return true;
    });
  }
  updateRun(sessionId: string, status: RemoteRunStatusValue, error?: string): void {
    if (this.recoveringRuns) this.runtimeTouchedSessions.add(sessionId);
    const previous = this.run(sessionId);
    if (!previous || terminal.has(previous.status) || previous.status === status) return;
    this.transaction(() => {
      this.put(`run:${sessionId}`, { ...previous, status, statusVersion: String(BigInt(previous.statusVersion) + 1n),
        finishedAt: terminal.has(status) ? iso(Date.now()) : null,
        error: error ? remoteError(47019, 'EXECUTION_FAILED', error) : null });
      if (terminal.has(status)) {
        // Stop intents can be removed in this transaction. Keep the decision local to file delivery.
        // Malformed optional evidence must never roll back the terminal transition.
        const userStopped = status === RemoteRunStatus.Cancelled && (previous.status === RemoteRunStatus.Cancelling
          || !!this.db.prepare(`SELECT 1 FROM remote_state WHERE key IN (?,?)
            AND CASE WHEN json_valid(value) THEN json_extract(value,'$.runId') END=? LIMIT 1`)
            .get(`desktopStop:${sessionId}`, `pendingRunStop:${sessionId}`, previous.runId));
        this.put(`terminalCleanup:${sessionId}:${previous.runId}`, { sessionId, runId: previous.runId, status, userStopped });
        this.afterCommit(() => this.fileTerminalBoundary?.(sessionId, previous.runId, userStopped));
      }
      this.put(`runHistory:${sessionId}:${previous.runId}`, this.run(sessionId));
      this.hintLiveSession(sessionId);
      this.bumpControl(sessionId);
      this.markProjectionDirty(sessionId);
    });
  }
  private terminalCleanupCursor?: string;
  private retryTerminalCleanup(): void {
    const page = this.scanEntries<{ sessionId: string; runId: string; status: string; userStopped?: boolean; after?: string }>(
      'terminalCleanup:', { after: this.terminalCleanupCursor, limit: 8 });
    this.terminalCleanupCursor = page.nextCursor || undefined;
    for (const row of page.rows) {
      if (row.state !== 'valid') continue;
      const work = row.value;
      if (!work || typeof work.sessionId !== 'string' || typeof work.runId !== 'string' || !terminal.has(work.status)) continue;
      try {
        this.fileTerminalBoundary?.(work.sessionId, work.runId, work.userStopped);
        this.approvalLifecycle?.close(work.sessionId, work.runId, work.status);
        const approvals = this.scanEntries<Record<string, any>>(`approval:${work.sessionId}:`, { after: work.after, limit: 50 });
        this.transaction(() => {
          for (const approvalRow of approvals.rows) {
            if (approvalRow.state !== 'valid') continue;
            const approval = approvalRow.value;
            if (approval?.runId !== work.runId || approval.status !== 'pending' || approval.resolution
              || typeof approval.approvalVersion !== 'string' || !/^[1-9][0-9]*$/u.test(approval.approvalVersion)) continue;
            this.put(approvalRow.key, { ...approval, remoteAllowed: false, status: 'cancelled',
              approvalVersion: String(BigInt(approval.approvalVersion) + 1n), resolvedAt: iso(Date.now()) });
            this.bumpControl(work.sessionId); this.markProjectionDirty(work.sessionId);
          }
          if (approvals.nextCursor) this.put(row.key, { ...work, after: approvals.nextCursor });
          else this.db.prepare('DELETE FROM remote_state WHERE key=?').run(row.key);
        });
      } catch {
        remoteDiagnosticLog('remote.record.quarantined', { localSessionId: work.sessionId, runId: work.runId,
          lane: 'control', reason: 'DEPENDENCY_UNAVAILABLE' }, 'warn');
      }
    }
  }
  expireApprovals(now = Date.now()): void {
    if (!this.db.inTransaction) this.retryTerminalCleanup();
    try { this.approvalLifecycle?.expire(now); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      remoteDiagnosticLog('remote.record.quarantined', { lane: 'control', reason: 'RECORD_INVALID' }, 'warn');
    }
    const page = this.scanEntries<Record<string, any>>('approval:', { after: this.approvalExpiryCursor, limit: 50 });
    this.approvalExpiryCursor = page.nextCursor || undefined;
    for (const row of page.rows) {
      if (row.state === 'corrupt') {
        remoteDiagnosticLog('remote.record.quarantined', { lane: 'control', reason: 'RECORD_INVALID' }, 'warn');
        continue;
      }
      const approval = row.value;
      if (!approval || approval.status !== 'pending' || approval.resolution) continue;
      const sessionId = row.key.slice('approval:'.length, row.key.indexOf(':', 'approval:'.length));
      if (!sessionId || typeof approval.expiresAt !== 'string' || !Number.isFinite(Date.parse(approval.expiresAt))
        || typeof approval.approvalVersion !== 'string' || !/^[1-9][0-9]*$/u.test(approval.approvalVersion)) {
        remoteDiagnosticLog('remote.record.quarantined', { localSessionId: sessionId, lane: 'control', reason: 'RECORD_INVALID' }, 'warn');
        continue;
      }
      if (Date.parse(approval.expiresAt) > now) continue;
      try {
        this.transaction(() => {
          this.put(row.key, { ...approval, remoteAllowed: false, status: 'expired', resolvedAt: iso(now), approvalVersion: String(BigInt(approval.approvalVersion) + 1n) });
          this.bumpControl(sessionId);
          this.refreshApprovalRunState(sessionId);
          this.markProjectionDirty(sessionId);
        });
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof Error && error.message === 'REMOTE_RUN_EVIDENCE_INVALID')) throw error;
        remoteDiagnosticLog('remote.record.quarantined', { localSessionId: sessionId, lane: 'control', reason: 'RECORD_INVALID' }, 'warn');
      }
    }
  }
  private bumpControl(sessionId: string): void { this.put(`control:${sessionId}`, String(BigInt(this.controlVersion(sessionId)) + 1n)); }

  requireSnapshot(sessionId: string, reason = 'local_change'): void {
    if (!this.canProjectDeletion(sessionId)) return;
    if (this.isSyncClosed(sessionId)) return;
    this.put(`snapshotReason:${sessionId}`, reason);
    this.db.prepare('UPDATE remote_sync SET needs_snapshot=1 WHERE local_id=?').run(sessionId);
    this.put(`snapshotEpoch:${sessionId}`, (this.get<number>(`snapshotEpoch:${sessionId}`) || 0) + 1);
  }
  needsPrivacyRebuild(sessionId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM remote_privacy_rebuilds WHERE session_id=?').get(sessionId);
  }
  /** Newly encoded contents and reply chunks are authoritative only after full projection. */
  schedulePrivacySnapshot(sessionId: string): void {
    this.transaction(() => {
      const row = this.db.prepare('SELECT revision FROM remote_privacy_rebuilds WHERE session_id=?').get(sessionId) as { revision: number | null } | undefined;
      if (!row || row.revision !== null) return;
      this.requireSnapshot(sessionId, 'projection_changed');
      const sync = this.sync(sessionId);
      if (sync && sync.source_seq > sync.ack_seq) this.put(`privacySnapshotState:${sessionId}`, true);
      this.bumpControl(sessionId);
      this.markProjectionDirty(sessionId);
      this.db.prepare('UPDATE remote_privacy_rebuilds SET revision=? WHERE session_id=?').run(this.projectionRevision(sessionId), sessionId);
      this.db.prepare('INSERT OR IGNORE INTO remote_dirty VALUES(?)').run(sessionId);
      this.db.prepare('INSERT OR IGNORE INTO remote_content_dirty VALUES(?)').run(sessionId);
    });
  }
  /** Repair old run-publication events without rewriting their assigned source sequences. */
  requireRunMappingSnapshot(sessionId: string): void {
    this.transaction(() => {
      // A legacy null-run summary may already be committed at the current control version.
      this.bumpControl(sessionId);
      this.requireSnapshot(sessionId);
      this.markProjectionDirty(sessionId);
    });
  }
  private captureDirty(): void {
    this.publishing = true;
    try {
      const dirty = this.db.prepare('SELECT session_id FROM remote_dirty').all() as Array<{ session_id: string }>;
      let processed = false;
      for (const { session_id: id } of dirty) {
        if (!this.canProjectTask(id)) continue;
        if (this.isSyncClosed(id)) { this.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run(id); this.db.prepare('DELETE FROM remote_content_dirty WHERE session_id=?').run(id); continue; }
        if (this.sync(id)?.migration_frozen) continue;
        // Consume only this marker; frozen records survive commits and process restarts.
        const contentDirty = Boolean(this.db.prepare('SELECT 1 FROM remote_content_dirty WHERE session_id=?').get(id));
        this.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run(id);
        this.db.prepare('DELETE FROM remote_content_dirty WHERE session_id=?').run(id);
        processed = true;
        const owner = this.owner(id);
        if (!owner) {
          remoteLogMessage('debug', '[RemoteSync] Projection skipped', { localSessionId: id, reason: 'owner_not_confirmed' });
          continue;
        }
        const before = this.sync(id);
        if (!before) {
          remoteLogMessage('debug', '[RemoteSync] Projection skipped', { localSessionId: id, reason: 'local_only' });
          continue;
        }
        if (!sameOwner(owner, this.enabledOwner)) {
          remoteLogMessage('debug', '[RemoteSync] Snapshot required while synchronization disabled', { localSessionId: id });
          this.requireSnapshot(id);
          continue;
        }
        const hasAgentChanges = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_ownership_dirty'").get();
        const summaryOnly = !contentDirty && Boolean(hasAgentChanges && this.db.prepare(`SELECT 1 FROM cowork_sessions s JOIN agent_ownership_dirty a ON a.agent_id=s.agent_id WHERE s.id=?`).get(id));
        try {
          this.project(id, summaryOnly);
          if (!summaryOnly) this.db.prepare('DELETE FROM remote_privacy_rebuilds WHERE session_id=? AND revision<=?').run(id, this.projectionRevision(id));
        }
        catch (error) {
          remoteLogMessage('warn', '[RemoteSync] Local projection failed; transaction will roll back', { localSessionId: id, sessionId: before?.session_id ?? null,
            sourceSeq: before?.source_seq ?? null, ...remoteSyncErrorMetadata(error) });
          throw error;
        }
        const after = this.sync(id);
        if (after && after.source_seq !== before?.source_seq) remoteLogMessage('debug', '[RemoteSync] Local projection staged', {
          localSessionId: id, sessionId: after.session_id, sourceSeq: after.source_seq, previousSourceSeq: before?.source_seq ?? null,
          ackSourceSeq: after.ack_seq, serverSeq: after.server_seq, needsSnapshot: Boolean(after.needs_snapshot),
          controlVersion: this.controlVersion(id), runId: this.run(id)?.runId ?? null, runStatus: this.run(id)?.status ?? null, summaryOnly });
      }
      // Anonymous artifact triggers have no remote_dirty counterpart; they need no durable projection marker.
      this.db.prepare(`DELETE FROM remote_content_dirty WHERE NOT EXISTS (SELECT 1 FROM remote_dirty d WHERE d.session_id=remote_content_dirty.session_id)
        AND NOT EXISTS (SELECT 1 FROM cowork_session_ownership o JOIN remote_sync s ON s.local_id=o.session_id WHERE o.session_id=remote_content_dirty.session_id AND o.ownership_status='confirmed')`).run();
      if (processed) this.changeVersion++;
    } finally { this.publishing = false; }
  }
  private record(sessionId: string, key: string, record: ProjectionRecord): void {
    const old = this.db.prepare('SELECT hash,revision,record_json FROM remote_projection WHERE session_id=? AND object_key=?').get(sessionId, key) as any;
    if (old && record.payload.message) {
      const previous = JSON.parse(old.record_json).payload.message;
      if (previous) {
        record.payload.message.ordinal = previous.ordinal;
        record.payload.message.runId = previous.runId;
        record.payload.message.commandId = previous.commandId;
        const next = record.payload.message;
        // Backpressure only for growing body checkpoints. Final, rewritten, tool
        // and control records must always be projected, even without an ACK.
        if (this.replyProjectionSupported && next.role === 'assistant' && next.status === 'streaming'
          && previous.status === next.status && previous.blocks.length === 1 && next.blocks.length === 1
          && next.blocks[0].type === RemoteReplyBlockType.Markdown && typeof previous.blocks[0].text === 'string'
          && typeof next.blocks[0].text === 'string' && Buffer.byteLength(next.blocks[0].text) > RemoteReply.InlineBytes
          && next.blocks[0].text.length > previous.blocks[0].text.length && next.blocks[0].text.startsWith(previous.blocks[0].text)
          && this.db.prepare('SELECT 1 FROM remote_outbox WHERE session_id=? LIMIT 1').get(sessionId)) return;
      }
    }
    if (old && record.payload.tool) {
      const previous = JSON.parse(old.record_json).payload.tool;
      if (previous) { record.payload.tool.runId = previous.runId; record.payload.tool.startedAt = previous.startedAt; }
    }
    const hash = payloadHash(record);
    if (old?.hash === hash) return;
    const revision = (old?.revision || 0) + 1;
    const projected = JSON.parse(stableJson(record)) as ProjectionRecord;
    if (projected.payload.message) projected.payload.message.revision = String(revision);
    if (projected.payload.tool) projected.payload.tool.revision = String(revision);
    this.db.prepare(`INSERT INTO remote_projection VALUES (?,?,?,?,?) ON CONFLICT(session_id,object_key)
      DO UPDATE SET hash=excluded.hash,revision=excluded.revision,record_json=excluded.record_json`)
      .run(sessionId, key, hash, revision, stableJson(projected));
    const previousMessage = old ? JSON.parse(old.record_json).payload.message : undefined;
    const delta = this.replyProjectionSupported && projected.payload.message ? replyAppendDelta(previousMessage, projected.payload.message) : null;
    this.enqueue(sessionId, delta ? { eventType: RemoteReply.DeltaEvent, payload: delta } : projected);
  }
  private enqueue(sessionId: string, record: ProjectionRecord): void {
    const row = this.sync(sessionId);
    if (!row) return;
    if (this.replyProjectionSupported && ((record.eventType === 'run.updated' && terminal.has(record.payload.run?.status))
      || record.eventType === 'approval.updated' || record.eventType === RemoteQuestion.Event || (record.eventType === 'tool.upsert' && (record.payload.tool?.revision === '1' || terminal.has(record.payload.tool?.status))))) this.urgentReplyChange = true;
    if (row.migration_frozen) throw new Error('Remote migration projection is frozen');
    const sourceSeq = safeSourceSequence(String(row.source_seq + 1));
    const event: RemoteEvent = { ...record, eventId: row.sync_protocol_version === RemoteRetention.Version
      ? retentionEventId(row.device_id, row.session_id, row.stream_epoch || '', String(sourceSeq)) : randomUUID(), sourceSeq: String(sourceSeq), occurredAt: iso(Date.now()) };
    this.db.prepare('UPDATE remote_sync SET source_seq=? WHERE local_id=?').run(sourceSeq, sessionId);
    // A full snapshot supersedes unsent events only after its durable server commit.
    this.db.prepare('INSERT INTO remote_outbox VALUES (?,?,?)').run(sessionId, sourceSeq, stableJson(event));
    const size = this.db.prepare('SELECT count(*) AS n,sum(length(event_json)) AS bytes FROM remote_outbox WHERE session_id=?').get(sessionId) as any;
    if (size.n > 2000 || size.bytes > 16 * 1024 * 1024) {
      this.requireSnapshot(sessionId, 'outbox_limit');
      // Snapshot projection is durable; no assigned payload is rewritten or reused.
      this.db.prepare('DELETE FROM remote_outbox WHERE session_id=?').run(sessionId);
    }
  }
  private projectApproval(sessionId: string, approval: Record<string, any>): void {
    const { pendingDecision: _pending, resolution, ...legacy } = approval;
    let safe: Record<string, any> = this.approvalProjectionSupported ? { ...legacy, ...(resolution ? { resolution } : {}) } : { ...legacy, remoteAllowed: false };
    const prior = this.db.prepare('SELECT record_json FROM remote_projection WHERE session_id=? AND object_key=?').get(sessionId, `approval:${approval.approvalId}`) as { record_json: string } | undefined;
    const priorApproval = prior ? JSON.parse(prior.record_json).payload.approval : null;
    // Capability negotiation alone cannot change the immutable content of an already
    // published approval version (including a closed legacy item or an active reservation).
    if (priorApproval?.approvalVersion === approval.approvalVersion) safe = priorApproval;
    this.record(sessionId, `approval:${safe.approvalId}`, { eventType: 'approval.updated', payload: { approval: safe, controlVersion: this.controlVersion(sessionId) } });
  }
  private projectQuestion(sessionId: string, question: RemoteQuestionState): void {
    this.record(sessionId, `question:${question.questionId}`, { eventType: RemoteQuestion.Event, payload: { question, controlVersion: this.controlVersion(sessionId) } });
  }
  project(sessionId: string, summaryOnly = false): void {
    if (!this.canProjectDeletion(sessionId)) return;
    if (this.sync(sessionId)?.migration_frozen || this.isSyncClosed(sessionId)) return;
    const s = this.db.prepare('SELECT * FROM cowork_sessions WHERE id=?').get(sessionId) as any;
    if (!s) {
      if (!this.get<string>(`deletedAt:${sessionId}`)) this.requireSnapshot(sessionId);
      const original = this.db.prepare("SELECT record_json FROM remote_projection WHERE session_id=? AND object_key='deleted'").get(sessionId) as { record_json: string } | undefined;
      const originalDeletedAt = original ? (JSON.parse(original.record_json) as ProjectionRecord).payload.deletedAt : undefined;
      const deletedAt = this.get<string>(`deletedAt:${sessionId}`) || originalDeletedAt || iso(Date.now());
      this.put(`deletedAt:${sessionId}`, deletedAt);
      this.db.prepare("DELETE FROM remote_projection WHERE session_id=? AND object_key<>'deleted'").run(sessionId);
      this.record(sessionId, 'deleted', { eventType: 'session.deleted', payload: { deletedAt } });
      return;
    }
    const targetHistory = this.get<{ targetId?: string; runIds: string[] }>(`syncTargetHistory:${sessionId}`);
    const foreignRuns = new Set(targetHistory?.runIds || []);
    const storedRun = this.run(sessionId);
    const run = storedRun && !foreignRuns.has(storedRun.runId) && this.get<boolean>(`runPublished:${storedRun.runId}`) !== false ? storedRun : null;
    const previous = summaryOnly || this.replyProjectionSupported && run && !terminal.has(run.status)
      ? this.db.prepare("SELECT record_json FROM remote_projection WHERE session_id=? AND object_key='session'").get(sessionId) as { record_json: string } | undefined : undefined;
    summaryOnly = summaryOnly && Boolean(previous);
    const messages = summaryOnly ? [] : this.db.prepare('SELECT * FROM cowork_messages WHERE session_id=? ORDER BY sequence,created_at,id').all(sessionId) as any[];
    const visible = messages.filter(row => this.replyProjectionSupported ? isPublicReplyMessage(row) : publicMessage(row));
    const latest = visible.filter(m => ['user', 'assistant'].includes(m.type) && publicMessage(m)).at(-1);
    let latestText = latest?.content || '';
    if (latest?.type === 'user') {
      try {
        const metadata = JSON.parse(latest.metadata || '{}');
        const prepared = this.get<{ input: { text: string } }>(`inputRun:${metadata.remoteRunId}`);
        if (prepared) latestText = prepared.input.text;
        const desktopInput = this.get<DesktopInputRun>(`desktopInputRun:${metadata.remoteRunId}`);
        if (desktopInput && sameOwner(desktopInput.owner, this.owner(sessionId))) latestText = desktopInput.text;
      } catch { /* Legacy malformed metadata has no trusted prepared input. */ }
    }
    const approvals = this.entries<any>(`approval:${sessionId}:`).map(row => row.value).filter(approval => !foreignRuns.has(approval.runId));
    const questions = this.questionProjectionSupported ? this.questionStates(sessionId).filter(question => !foreignRuns.has(question.runId)) : [];
    const questionKeys = new Set(questions.filter(question => this.get<boolean>(`runPublished:${question.runId}`) !== false).map(question => `question:${question.questionId}`));
    for (const row of this.db.prepare("SELECT object_key FROM remote_projection WHERE session_id=? AND object_key LIKE 'question:%'").all(sessionId) as Array<{ object_key: string }>) {
      if (questionKeys.has(row.object_key)) continue;
      this.db.prepare('DELETE FROM remote_projection WHERE session_id=? AND object_key=?').run(sessionId, row.object_key);
      this.requireSnapshot(sessionId, 'question_projection_changed');
    }
    const publishedRunIds = new Set((this.db.prepare("SELECT object_key FROM remote_projection WHERE session_id=? AND object_key LIKE 'run:%'").all(sessionId) as Array<{ object_key: string }>).map(row => row.object_key.slice(4)));
    // A run terminal event may be the last event in an HTTP batch. Publish the executor's
    // exact approval closure first, so the server does not invent a competing cancellation.
    // Only close decisions ahead of their own current run. Historical closures must follow
    // the new summary, or they advance controlVersion before its run mapping is published.
    for (const approval of approvals) if (approval.status !== 'pending' && approval.runId === run?.runId && publishedRunIds.has(approval.runId)) this.projectApproval(sessionId, approval);
    for (const question of questions) if (question.status !== 'pending' && question.runId === run?.runId && publishedRunIds.has(question.runId)) this.projectQuestion(sessionId, question);
    const deferTerminal = this.replyProjectionSupported && !summaryOnly && run && terminal.has(run.status) && publishedRunIds.has(run.runId);
    const deferred: Array<{ key: string; record: ProjectionRecord }> = [];
    const recordState = (key: string, record: ProjectionRecord): void => { if (deferTerminal) deferred.push({ key, record }); else this.record(sessionId, key, record); };
    const taskUsage = this.currentTaskUsage(sessionId);
    const summary = fitExpertSessionPreview({
      sessionId: this.sync(sessionId)?.session_id, title: syncedSessionTitle(publicText(s.title), Boolean(s.parent_session_id?.trim())), origin: this.get(`origin:${sessionId}`) || 'desktop',
      workspaceId: this.get(`workspace:${sessionId}`), preview: summaryOnly ? redactReplyText(JSON.parse(previous!.record_json).payload.session.preview || '') : preview(publicText(latestText)), createdAt: iso(s.created_at), updatedAt: iso(s.updated_at),
      ...(this.deletionProjectionSupported ? { deletionGuard: this.deletionGuard(sessionId) } : {}),
      localStatus: s.status, controlVersion: this.controlVersion(sessionId), run,
      ...(taskUsage ? { taskUsage } : {}),
      ...(this.inputProjectionSupported ? { inputVersion: this.inputVersion(sessionId), inputModel: this.get(`inputModel:${sessionId}`) } : {}),
      ...(this.projectedPermissionDefault ? { permissionPreset: s.permission_preset || this.projectedPermissionDefault } : {}),
      ...(this.agentSummary && this.owner(sessionId) ? { agent: this.agentSummary(sessionId, this.owner(sessionId)!) } : {}),
    });
    // A streaming write also bumps the session clock. Do not duplicate every
    // append with a timestamp-only summary. Terminal and semantic updates always flow.
    if (this.replyProjectionSupported && run && !terminal.has(run.status) && !summaryOnly) {
      const previousSummary = previous && JSON.parse(previous.record_json).payload.session;
      if (previousSummary) {
        const priorUsage = previousSummary.taskUsage;
        // The ledger source revision also advances on assistant deltas. Reuse
        // the whole previous snapshot only when every business field matches.
        if (taskUsage && priorUsage && stableJson({ ...taskUsage, updatedAt: priorUsage.updatedAt,
          sourceVersion: priorUsage.sourceVersion }) === stableJson(priorUsage)) summary.taskUsage = priorUsage;
        if (stableJson({ ...summary, updatedAt: previousSummary.updatedAt }) === stableJson(previousSummary)) {
          summary.updatedAt = previousSummary.updatedAt;
        }
      }
    }
    recordState('session', { eventType: 'session.upsert', payload: { session: summary } });
    for (const { value: historicalRun } of this.entries<RemoteRun>(`runHistory:${sessionId}:`)) {
      if (foreignRuns.has(historicalRun.runId)) continue;
      const projectedRun = historicalRun.runId === run?.runId ? run : historicalRun;
      if (this.get<boolean>(`runPublished:${historicalRun.runId}`) !== false) recordState(`run:${historicalRun.runId}`, { eventType: 'run.updated', payload: { run: projectedRun, controlVersion: this.controlVersion(sessionId) } });
    }
    for (const approval of approvals) this.projectApproval(sessionId, approval);
    for (const question of questions) if (this.get<boolean>(`runPublished:${question.runId}`) !== false) this.projectQuestion(sessionId, question);
    // Agent metadata changes reuse the committed preview and never scan/re-upload conversation messages.
    if (summaryOnly) return;
    // Old rejected IDs may remain in cached snapshots. Replace them atomically through
    // a snapshot; never rewrite events that already have assigned source sequences.
    const repairedTools = this.db.prepare(`DELETE FROM remote_projection WHERE session_id=? AND object_key LIKE 'tool:%'
      AND (length(object_key) NOT BETWEEN 6 AND 69 OR substr(object_key,6) GLOB '*[^A-Za-z0-9_-]*')`).run(sessionId).changes;
    if (repairedTools > 0) {
      this.requireSnapshot(sessionId, 'tool_identity_changed');
      console.warn('[RemoteStore] Rebuilding legacy tool identities through a snapshot', { sessionId, count: repairedTools });
    }
    const liveKeys = new Set<string>();
    const tools = new Map<string, ProjectionRecord>();
    // Read catalog metadata only; never enumerate files or select file_path/path_key.
    const artifacts = this.artifactTracking ? this.db.prepare(`SELECT a.id,a.file_name,a.extension,a.size_bytes,a.availability,r.last_message_id
      FROM library_local_artifacts a JOIN library_artifact_sessions r ON r.artifact_id=a.id
      WHERE r.session_id=? AND r.last_message_id IS NOT NULL ORDER BY a.id`).all(sessionId) as any[] : [];
    for (const [displayIndex, m] of visible.entries()) {
      let metadata: any = {};
      try { metadata = JSON.parse(m.metadata || '{}') ?? {}; } catch { /* Legacy malformed metadata is not transmitted. */ }
      const command = targetHistory?.targetId && metadata.remoteCommandId && !metadata.remoteRunId
        ? this.get<{ targetId?: string }>(`inbox:${targetHistory.targetId}:${metadata.remoteCommandId}`) || this.get<{ targetId?: string }>(`inbox:${metadata.remoteCommandId}`) : null;
      const foreignHistory = foreignRuns.has(metadata.remoteRunId)
        || !!(targetHistory?.targetId && metadata.remoteCommandId && !metadata.remoteRunId && command?.targetId !== targetHistory.targetId);
      if (!foreignHistory && metadata.remoteRunId && this.get<boolean>(`runPublished:${metadata.remoteRunId}`) === false) continue;
      const isTool = m.type.startsWith('tool_');
      const toolId = replyToolCallId(String(metadata.toolUseId || metadata.toolCallId || m.id));
      const inputRun = this.get<{ input: { text: string; attachments: Array<{ assetId: string; version: string; fileName: string; mimeType: string; sizeBytes: string; intent: string }> }; inputModel: unknown; modelPresetId?: unknown }>(`inputRun:${metadata.remoteRunId}`);
      const desktopInput = this.get<DesktopInputRun & { inputModel?: unknown }>(`desktopInputRun:${metadata.remoteRunId}`);
      const ownDesktopInput = desktopInput && sameOwner(desktopInput.owner, this.owner(sessionId))
        && (foreignHistory || !desktopInput.attachments.some(source => source.preparedSource)) ? desktopInput : null;
      const rawContent = m.type === 'user' ? inputRun?.input.text ?? ownDesktopInput?.text ?? m.content : m.content;
      let content = this.replyProjectionSupported ? redactReplyText(rawContent || '') : publicText(rawContent);
      if (m.type === 'user' && !this.replyProjectionSupported) content = replyUserText(content, metadata);
      const previousTool = tools.get(toolId)?.payload.tool;
      const storedTool = this.db.prepare('SELECT record_json FROM remote_projection WHERE session_id=? AND object_key=?').get(sessionId, `tool:${toolId}`) as { record_json: string } | undefined;
      const knownTool = previousTool || (storedTool ? JSON.parse(storedTool.record_json).payload.tool : null);
      const toolName = shortName(metadata.toolName || knownTool?.name || 'tool');
      const blocks: any[] = this.replyProjectionSupported ? replyBlocks({ ...m, content }, metadata, isTool ? toolName : undefined)
        : isTool ? [{ type: 'tool', toolCallId: toolId }] : [{ type: m.type === 'user' ? 'text' : 'markdown', text: content }];
      if (m.type === 'user' && this.replyProjectionSupported) content = blocks.map(block => block.text).filter(Boolean).join('\n\n') || content;
      if (m.type === 'user' && inputRun) {
        for (const [index, asset] of inputRun.input.attachments.entries()) {
          if (foreignHistory && ownDesktopInput?.attachments.some(source => source.preparedSource?.attachmentIndex === index)) continue;
          blocks.push(this.inputProjectionSupported && !foreignHistory
            ? { type: 'attachment', assetId: asset.assetId, version: asset.version, name: asset.fileName, mimeType: asset.mimeType,
              sizeBytes: asset.sizeBytes, availability: 'ready', intent: asset.intent }
            : { type: 'text', text: `[Attachment: ${shortName(asset.fileName)}]` });
        }
      }
      if (m.type === 'user' && ownDesktopInput) {
        for (const [index, source] of ownDesktopInput.attachments.entries()) {
          const key = `desktopAsset:${m.id}:${index}`;
          let job = this.get<any>(key);
          if (!job) {
            job = { ...source, owner: ownDesktopInput.owner, localSessionId: sessionId, sessionId: this.sync(sessionId)?.session_id,
              messageId: m.id, uploadRequestId: randomUUID(), availability: 'desktop_only' };
            this.put(key, job);
          }
          blocks.push(this.inputProjectionSupported && job.availability === 'ready' && job.uploadedAsset
            && (!this.fileEnvironment || job.environment === this.fileEnvironment)
            ? { type: 'attachment', assetId: job.uploadedAsset.assetId, version: job.uploadedAsset.version, name: job.uploadedAsset.fileName,
              mimeType: job.uploadedAsset.mimeType, sizeBytes: job.uploadedAsset.sizeBytes, availability: 'ready', intent: job.uploadedAsset.intent }
            : { type: 'artifact', artifactId: job.uploadRequestId, name: source.fileName, mimeType: source.mimeType,
              sizeBytes: source.sizeBytes, availability: 'desktop_only',
              ...(this.fileProjectionSupported ? { reason: desktopInputReason(job, source.captureReason) } : {}) });
        }
      }
      const remoteArtifacts = this.fileProjectionSupported ? this.artifactProjection?.(sessionId, m.id) || [] : [];
      for (const artifact of artifacts.filter(a => a.last_message_id === m.id && isConversationArtifactFileName(a.file_name)
        && !matchesProjectedArtifact(remoteArtifacts, a))) blocks.push({ type: 'artifact', artifactId: artifact.id,
        name: String(artifact.file_name).split(/[\\/]/).pop()!.slice(0, 128),
        mimeType: ({ pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', csv: 'text/csv', html: 'text/html' } as Record<string, string>)[String(artifact.extension).replace(/^\./, '').toLowerCase()] || 'application/octet-stream',
        sizeBytes: Number.isSafeInteger(artifact.size_bytes) && artifact.size_bytes >= 0 ? String(artifact.size_bytes) : null,
        availability: artifact.availability === 'missing' ? 'missing' : 'desktop_only',
      });
      blocks.push(...remoteArtifacts.flatMap(value => value.block ? [value.block] : []));
      if (this.replyProjectionSupported) for (const [index, block] of blocks.entries()) if (typeof block.text === 'string' && !block.blockId) block.blockId = replyBlockId(m.id, `text:${index}`);
      let turnUsage;
      if (this.taskCreditsProjectionSupported && m.type === 'user' && !foreignHistory && !isInheritedTaskUsage(m.created_at, s.forked_at)) {
        try {
          if (taskUsageVisible(metadata, targetHistory, key => readTaskUsageState(this.db, key),
            id => hasTaskUsageRunOrigin(this.db, sessionId, id))) turnUsage = remoteTurnUsage(metadata, this.turnDetailsSupported);
        } catch { /* Corrupt optional attribution cannot expose a usage snapshot. */ }
      }
      const modelLabel = this.replyModelLabelSupported && !foreignHistory && (!desktopInput || sameOwner(desktopInput.owner, this.owner(sessionId)))
        ? replyMessageModelLabel(this.db, sessionId, m, metadata, this.modelPresetNames, inputRun?.modelPresetId, foreignRuns) : null;
      const activeRun = run && run.runId === metadata.remoteRunId;
      const streaming = metadata.isStreaming && (foreignHistory || !liveRunFinished(this.db, sessionId, metadata.remoteRunId));
      const message: any = { ...(modelLabel ? { modelLabel } : {}), ...(turnUsage ? { turnUsage } : {}), messageId: m.id, ordinal: String(Math.max(1, m.sequence || 1)), revision: '0',
        runId: foreignHistory ? null : metadata.remoteRunId || null, commandId: foreignHistory ? null : metadata.remoteCommandId || null,
        role: isTool ? 'tool' : this.replyProjectionSupported && m.type === 'system' ? 'notice' : m.type, status: streaming ? 'streaming' : 'complete', createdAt: iso(m.created_at),
        ...(this.replyProjectionSupported ? { projectionVersion: RemoteReply.ProjectionVersion, displayOrdinal: String(displayIndex + 1) } : {}),
        contentState: 'complete', preview: isTool ? '' : preview(content), originalContentBytes: String(Buffer.byteLength(stableJson(blocks))), blocks,
        ...(this.inputProjectionSupported && !foreignHistory && (inputRun || ownDesktopInput?.inputModel) ? { inputModel: replyInputModel(m.type, metadata, inputRun?.inputModel ?? ownDesktopInput?.inputModel ?? null, this.modelPresetNames, inputRun?.modelPresetId) } : {}) };
      if (this.replyProjectionSupported) {
        for (const block of blocks) if (typeof block.text === 'string' && Buffer.byteLength(block.text) > RemoteReply.InlineBytes) {
          if (streaming && activeRun && m.type === 'assistant') {
            block.text = streamingReplyPrefix(block.text, block.type);
          } else if (Buffer.byteLength(block.text) > RemoteReply.MaximumContentBytes) {
            // Keep the full source locally. The App receives an explicit overflow notice, never a silent truncation.
            message.contentState = 'desktop_only';
            message.contentUnavailableReason = 'CONTENT_LIMIT_EXCEEDED';
            // originalContentBytes and reason identify the omitted body; do not replace it with a summary.
          } else {
            block.contentRef = this.replyContent(sessionId, m.id, block.blockId, block.type === RemoteReplyBlockType.ToolInput ? 'json' : block.type === RemoteReplyBlockType.Markdown ? 'markdown' : 'text', block.text);
            delete block.text;
          }
        }
      }
      if (this.replyProjectionSupported) {
        if (message.contentState === 'desktop_only') message.blocks = [];
        else message.originalContentBytes = String(Buffer.byteLength(stableJson(blocks)));
      }
      if (Buffer.byteLength(stableJson(message)) > REMOTE_MESSAGE_BYTES - 128) { message.blocks = []; message.contentState = 'desktop_only'; if (this.replyProjectionSupported) message.contentUnavailableReason = 'CONTENT_LIMIT_EXCEEDED'; }
      this.record(sessionId, `message:${m.id}`, { eventType: 'message.upsert', payload: { message } });
      liveKeys.add(`message:${m.id}`);
      let toolStatus = this.replyProjectionSupported ? replyToolState(m.type, metadata) : m.type === 'tool_result' ? (metadata.isError ? 'failed' : 'succeeded') : 'running';
      if (this.replyProjectionSupported && knownTool && terminal.has(knownTool.status) && !terminal.has(toolStatus)) toolStatus = knownTool.status;
      if (isTool) tools.set(toolId, { eventType: 'tool.upsert', payload: { tool: {
        toolCallId: toolId, runId: foreignHistory ? null : metadata.remoteRunId || run?.runId || null, revision: '0', name: this.replyProjectionSupported ? toolName : shortName(metadata.toolName || 'tool'),
        status: toolStatus,
        summary: '', startedAt: knownTool?.startedAt || iso(m.created_at), finishedAt: ['succeeded', 'failed', 'cancelled'].includes(toolStatus) ? iso(m.created_at) : null, error: null,
      } } });
    }
    for (const [toolId, record] of tools) this.record(sessionId, `tool:${toolId}`, record);
    const existing = this.db.prepare("SELECT object_key,revision,record_json FROM remote_projection WHERE session_id=? AND object_key LIKE 'message:%'").all(sessionId) as any[];
    for (const p of existing) if (!liveKeys.has(p.object_key) && JSON.parse(p.record_json).eventType !== 'message.deleted') {
      const deleted = { eventType: 'message.deleted', payload: { messageId: p.object_key.slice(8), revision: String(p.revision + 1) } };
      this.enqueue(sessionId, deleted);
      this.db.prepare('UPDATE remote_projection SET hash=?,revision=?,record_json=? WHERE session_id=? AND object_key=?')
        .run(payloadHash(deleted), p.revision + 1, stableJson(deleted), sessionId, p.object_key);
    }
    for (const { key, record } of deferred) this.record(sessionId, key, record);
    if (this.replyProjectionSupported) {
      const cached = this.db.prepare('SELECT COALESCE(SUM(size_bytes),0) AS bytes FROM remote_reply_chunks WHERE session_id=?').get(sessionId) as { bytes: number };
      const queued = this.db.prepare('SELECT COUNT(*) AS n FROM remote_outbox WHERE session_id=?').get(sessionId) as { n: number };
      if (cached.bytes > 64 * 1024 * 1024 && queued.n > 100) {
        this.requireSnapshot(sessionId, 'reply_cache_limit');
        this.db.prepare('DELETE FROM remote_outbox WHERE session_id=?').run(sessionId);
        this.pruneReplyContents(sessionId);
      }
    }
  }
  snapshot(sessionId: string): { baseSourceSeq: string; snapshotEpoch: number; records: ProjectionRecord[] } {
    this.requireLegacyHistoryWriter(sessionId);
    return this.transaction(() => {
      if (this.projectionPublishing(sessionId)) throw new Error('REMOTE_PROJECTION_PUBLISHING');
      if (!this.options.deferredProjection) this.project(sessionId);
      let records = (this.db.prepare('SELECT record_json FROM remote_projection WHERE session_id=? ORDER BY object_key').all(sessionId) as any[]).map(row => JSON.parse(row.record_json));
      const deletion = records.find(record => record.eventType === 'session.deleted');
      if (deletion) records = [deletion];
      return { baseSourceSeq: String(this.sync(sessionId)!.source_seq), snapshotEpoch: this.get<number>(`snapshotEpoch:${sessionId}`) || 0, records };
    });
  }
  pending(sessionId: string): RemoteEvent[] {
    if (this.hasIndependentHistoryFence(sessionId)) return [];
    if (this.projectionPublishing(sessionId)) return [];
    const rows = this.db.prepare('SELECT event_json FROM remote_outbox WHERE session_id=? ORDER BY source_seq LIMIT 100').all(sessionId) as any[];
    const result: RemoteEvent[] = [];
    let bytes = 0;
    for (const row of rows) {
      const length = Buffer.byteLength(row.event_json);
      if (result.length && bytes + length > 240 * 1024) break;
      try { result.push(JSON.parse(row.event_json)); }
      catch { throw new RemoteTaskDataError('REMOTE_OUTBOX_JSON_INVALID'); }
      bytes += length;
    }
    return result;
  }
  freezeMigration(sessionId: string): void {
    this.db.prepare('UPDATE remote_sync SET migration_frozen=1 WHERE local_id=?').run(sessionId);
  }
  unfreezeMigration(sessionId: string): void {
    this.db.prepare('UPDATE remote_sync SET migration_frozen=0 WHERE local_id=?').run(sessionId);
  }
  applyRetentionAck(sessionId: string, result: { syncProtocolVersion: number; streamEpoch: string; sourcePurgeSeq: string; eventPurgeSeq: string }, activating = false): void {
    this.requireLegacyHistoryWriter(sessionId);
    const row = this.sync(sessionId);
    if (!row || result.syncProtocolVersion !== RemoteRetention.Version || !result.streamEpoch
      || (!activating && (row.sync_protocol_version !== RemoteRetention.Version || row.stream_epoch !== result.streamEpoch))
      || (row.stream_epoch && row.stream_epoch !== result.streamEpoch)) throw new RemoteSyncStateError('Remote stream ACK identity mismatch');
    const sourceFloor = retentionSequence(result.sourcePurgeSeq);
    const eventFloor = retentionSequence(result.eventPurgeSeq);
    if (sourceFloor > BigInt(row.source_seq)) throw new RemoteSyncStateError('Remote retention ACK outside durable bounds');
    this.db.prepare(`UPDATE remote_sync SET sync_protocol_version=?,stream_epoch=?,source_purge_seq=?,event_purge_seq=? WHERE local_id=?`)
      .run(RemoteRetention.Version, result.streamEpoch, String(sourceFloor > retentionSequence(row.source_purge_seq) ? sourceFloor : retentionSequence(row.source_purge_seq)),
        String(eventFloor > retentionSequence(row.event_purge_seq) ? eventFloor : retentionSequence(row.event_purge_seq)), sessionId);
  }
  acknowledge(sessionId: string, deviceId: string, remoteId: string, committedSourceSeq: string, committedSeq: string, snapshot = false, snapshotEpoch?: number): void {
    this.requireLegacyHistoryWriter(sessionId);
    this.transaction(() => {
      const row = this.sync(sessionId);
      const ack = BigInt(safeSourceSequence(committedSourceSeq));
      const server = retentionSequence(committedSeq);
      if (row && server < retentionSequence(row.server_seq)) throw new Error('Remote server ACK regressed');
      if (!row || row.session_id !== remoteId || row.device_id !== deviceId || ack < BigInt(row.ack_seq) || ack > BigInt(row.source_seq)) throw new Error('Remote ACK outside durable local bounds');
      const snapshotCurrent = snapshot && (snapshotEpoch === undefined || snapshotEpoch === (this.get<number>(`snapshotEpoch:${sessionId}`) || 0));
      this.db.prepare('UPDATE remote_sync SET ack_seq=?,server_seq=?,needs_snapshot=? WHERE local_id=?')
        .run(Number(ack), committedSeq, snapshotCurrent ? 0 : row.needs_snapshot, sessionId);
      if (snapshotCurrent) this.remove(`privacySnapshotState:${sessionId}`);
      this.db.prepare('DELETE FROM remote_outbox WHERE session_id=? AND source_seq<=?').run(sessionId, Number(ack));
      this.pruneReplyContents(sessionId);
      if (Number(ack) === row.source_seq && !this.db.prepare('SELECT 1 FROM remote_dirty WHERE session_id=?').get(sessionId)) this.db.prepare('UPDATE remote_session_revisions SET clean_revision=revision WHERE session_id=?').run(sessionId);
      try { acknowledgeRemoteSessionDeletion(this, sessionId); }
      catch (error) { remoteDiagnosticLog('remote.record.quarantined', { localSessionId: sessionId, lane: 'history', reason: 'STORAGE_UNAVAILABLE', error }, 'warn'); }
    });
  }
}
