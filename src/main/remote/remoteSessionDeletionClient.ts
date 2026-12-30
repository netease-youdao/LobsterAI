import { randomUUID } from 'crypto';
import { performance } from 'perf_hooks';

import type { RemoteOwner } from '../../shared/remote/constants';
import { type DeletionClaim, type DeletionCompletion, type DeletionOperation, type DeletionPermit, type DeletionReceipt, RemoteDeletion } from '../../shared/remote/deletions';
import { RemoteTelemetryEvent as TelemetryEvent } from '../../shared/remote/telemetry';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { ownershipOperationGate } from '../ownershipOperationGate';
import { payloadHash, sameOwner } from './canonical';
import { isRemoteDeletionSettled, remoteDeletionTombstoneForBinding } from './remoteDeletionSyncState';
import { matchesRemoteDeletionTargetScope, samePersistedRemoteEnvironment } from './remoteEnvironmentMigration';
import { remoteFileTelemetryReason } from './remoteFileTelemetry';
import { acknowledgeRemoteDeletionCompletion } from './remoteLocalGc';
import type { RemoteStore } from './remoteStore';
import { classifyTaskSyncFailure, isSharedSyncFailure } from './remoteTaskSyncPolicy';
import { captureRemoteTelemetry } from './remoteTelemetry';
import type { SessionDeletionService } from './sessionDeletionService';

interface Context { owner: RemoteOwner; environment: string; deviceId: string; generation: string | null; enabled: boolean; routeEpoch?: number }
interface Report { reportId: string; result: Record<string, unknown> }
interface DeletionInbox extends DeletionClaim {
  phase: string; localFenceId: string; requestHash: string; permit?: DeletionPermit; permitRequest?: Record<string, unknown>; permitRequestPending?: boolean;
  report?: Report; receipt?: DeletionReceipt; completionReceipt?: DeletionCompletion;
  settlementReportId?: string; stopStatus?: string; journalRevision?: string;
}
export interface SessionDeletionDependencies {
  store: RemoteStore; service: SessionDeletionService; runtime: CoworkRuntime;
  context(): Context | null;
  controlsAdmitted?(): boolean;
  onCancelled?(localId: string, sessionId: string): void;
  request(path: string, method?: string, body?: unknown): Promise<any>;
  security?: { commit<T>(operationId: string, operation: unknown, apply: () => T): Promise<T> };
  reconcileStop(sessionId: string, runId: string, current: () => boolean): Promise<boolean>;
}
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const terminalOperations = new Set<string>([RemoteDeletion.Completed, RemoteDeletion.Cancelled]);
const Settled = 'settled';
const Received = 'received';

/** A separate bounded control lane. Content/file uploads never gate execution or factual receipts. */
export class RemoteSessionDeletionClient {
  private busy = false;
  private nextPoll = 0;
  private retryAt = 0;
  private failureDelay = 2500;
  private cursor = '';
  private pollContext: Context | null = null;
  private lastContext: Context | null = null;
  constructor(private readonly deps: SessionDeletionDependencies) {}
  private telemetry(entry: DeletionInbox) {
    return captureRemoteTelemetry({ lane: 'control', operation_kind: 'deletion', operation_id: entry.operation.operationId,
      remote_owner_id: entry.target.userId, owner_scope_id: entry.target.scopeKey, device_id: entry.target.deviceId,
      local_session_id: entry.target.localSessionId, session_id: entry.target.sessionId });
  }
  wake(): void { this.nextPoll = 0; }
  retryDelay(): number { return Math.max(1000, Math.max(this.nextPoll, this.retryAt) - Date.now()); }
  private sameContext(left: Context | null, right: Context | null): boolean {
    return !!left && !!right && sameOwner(left.owner, right.owner) && left.environment === right.environment
      && left.deviceId === right.deviceId && left.generation === right.generation && left.enabled === right.enabled
      && left.routeEpoch === right.routeEpoch;
  }
  private current(context = this.pollContext): boolean { return this.sameContext(context, this.deps.context()); }
  private async request(path: string, method?: string, body?: unknown): Promise<any> {
    const context = this.pollContext;
    if (!this.current(context)) throw new Error('REMOTE_DELETION_CONTEXT_CHANGED');
    const result = await this.deps.request(path, method, body);
    if (!this.current(context)) throw new Error('REMOTE_DELETION_CONTEXT_CHANGED');
    return result;
  }
  private key(entry: DeletionInbox): string { return `${RemoteDeletion.Inbox}${entry.operation.operationId}:${entry.operation.deletionVersion}:${entry.claim.claimId}`; }
  private settlementKey(operationId: string, reportId: string): string {
    return 'deletionSettlement:' + payloadHash([operationId, reportId]);
  }
  private save(entry: DeletionInbox): void {
    this.deps.store.transaction(() => {
      const key = this.key(entry), pending = `${RemoteDeletion.Pending}${key}`;
      this.deps.store.put(key, entry);
      if (entry.phase === RemoteDeletion.Stopped && entry.settlementReportId) {
        this.deps.store.put(this.settlementKey(entry.operation.operationId, entry.settlementReportId), key);
      }
      if (terminalOperations.has(entry.phase)) this.deps.store.remove(pending);
      else this.deps.store.put(pending, { key });
    });
  }
  private notIssued(entry: DeletionInbox, response: any): boolean {
    const proof = response?.recoveryProof;
    if (!proof) return false;
    if (response.executionAllowed !== false || proof.permitIssued !== false || proof.claimId !== entry.claim.claimId
      || proof.localFenceId !== entry.localFenceId || proof.deletionVersion !== entry.operation.deletionVersion) throw new Error('Invalid deletion recovery proof');
    // This response also closes the server claim, fencing the delayed original HTTP request.
    entry.permitRequestPending = false; entry.phase = Settled; this.releaseFence(entry); this.save(entry); return true;
  }
  private matching(entry: DeletionInbox, context: Context | null): context is Context {
    return !!context && sameOwner(entry.target, context.owner) && entry.target.deviceId === context.deviceId
      && matchesRemoteDeletionTargetScope(this.deps.store, entry.target, context.environment);
  }
  private identity(entry: DeletionInbox): boolean {
    const store = this.deps.store, target = entry.target, row = store.sync(target.localSessionId);
    return this.matching(entry, this.deps.context()) && sameOwner(target, store.owner(target.localSessionId)) && !!row
      && row.device_id === target.deviceId && row.session_id === target.sessionId && row.stream_epoch === target.streamEpoch
      && row.sync_environment !== null && matchesRemoteDeletionTargetScope(store, target, row.sync_environment)
      && !row.migration_frozen && !store.needsSecurityRecovery();
  }
  private controlsAdmitted(): boolean {
    try { return this.deps.store.areControlsAdmitted() && this.deps.controlsAdmitted?.() !== false; } catch { return false; }
  }
  private executionAdmitted(entry: DeletionInbox): boolean {
    return this.controlsAdmitted() && this.deps.store.isTaskAdmitted(entry.target.localSessionId);
  }
  private guardMatches(entry: DeletionInbox): boolean {
    return payloadHash(this.deps.store.deletionGuard(entry.target.localSessionId)) === payloadHash(entry.operation.approvedGuard);
  }
  private localExists(id: string): boolean { return !!this.deps.store.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(id); }
  private ownsFence(entry: DeletionInbox, phase?: string): boolean {
    const fence = this.deps.store.get<{ operationId: string; deletionVersion: string; claimId?: string; localFenceId: string; phase: string }>(
      RemoteDeletion.Fence + entry.target.localSessionId);
    if (!fence || fence.operationId !== entry.operation.operationId || fence.deletionVersion !== entry.operation.deletionVersion
      || !fence.localFenceId || fence.localFenceId !== entry.localFenceId || phase !== undefined && fence.phase !== phase) return false;
    if (fence.claimId !== undefined) return fence.claimId === entry.claim.claimId;
    // Legacy fences lack claimId. Only their persisted in-flight phase can own them.
    const old = this.deps.store.get<DeletionInbox>(this.key(entry));
    return old?.phase === fence.phase && old.localFenceId === fence.localFenceId && old.claim?.claimId === entry.claim.claimId
      && old.operation?.operationId === fence.operationId && old.operation.deletionVersion === fence.deletionVersion
      && !!old.target && payloadHash(old.target) === payloadHash(entry.target);
  }
  private fence(entry: DeletionInbox, phase: string): void {
    const key = RemoteDeletion.Fence + entry.target.localSessionId;
    if (this.deps.store.hasStateKey(key) && !this.ownsFence(entry)) throw new Error('Deletion fence changed');
    entry.phase = phase;
    this.deps.store.put(key, {
      operationId: entry.operation.operationId, deletionVersion: entry.operation.deletionVersion, claimId: entry.claim.claimId, localFenceId: entry.localFenceId, phase,
    });
    this.save(entry);
  }
  private releaseFence(entry: DeletionInbox): void {
    const key = `${RemoteDeletion.Fence}${entry.target.localSessionId}`;
    if (this.ownsFence(entry)) this.deps.store.remove(key);
  }
  async poll(supported: boolean, available: boolean): Promise<void> {
    if (this.busy || !supported) return;
    const next = this.deps.context(); if (!next) return;
    const context = { ...next, owner: { ...next.owner } };
    if (!this.sameContext(this.lastContext, context)) { this.retryAt = 0; this.failureDelay = 2500; this.nextPoll = 0; this.cursor = ''; this.lastContext = context; }
    if (Date.now() < Math.max(this.nextPoll, this.retryAt)) return;
    this.pollContext = context;
    const telemetry = captureRemoteTelemetry({ lane: 'control', operation_kind: 'deletion', remote_owner_id: context.owner.userId, owner_scope_id: context.owner.scopeKey });
    let failed = false;
    this.busy = true; this.nextPoll = Date.now() + 30000;
    try {
      // Page durable work so terminal history never starves an unresolved operation.
      const cursorKey = `deletionScanCursor:${payloadHash([context.owner, context.environment, context.deviceId])}`;
      this.cursor = this.deps.store.get<string>(cursorKey) || '';
      const entries = this.deps.store.scanEntries<{ key: string }>(RemoteDeletion.Pending, { after: this.cursor, limit: 20,
        validate: (value): value is { key: string } => !!value && typeof value === 'object' && !Array.isArray(value)
          && typeof (value as { key?: unknown }).key === 'string' && (value as { key: string }).key.startsWith(RemoteDeletion.Inbox) });
      for (const item of entries.rows) {
        const faultKey = `deletionScanFault:${payloadHash(item.key)}`;
        const fault = this.deps.store.get<{ retryAt: number }>(faultKey);
        if (fault && fault.retryAt > Date.now()) continue;
        try {
          if (item.state !== 'valid') throw new Error(item.reason);
          const row = this.deps.store.scanEntries<DeletionInbox>(item.value.key, { limit: 1 }).rows[0];
          if (!row || row.key !== item.value.key || row.state !== 'valid' || !row.value?.target || !row.value.operation || !row.value.claim)
            throw new Error('DELETION_INBOX_RECORD_INVALID');
          const value = row.value;
          if (!this.matching(value, context) || terminalOperations.has(value.phase)) continue;
          // Settled observation receipts carry no executable work. A server wake still interrupts this wait.
          if (value.phase !== Settled) this.nextPoll = Math.min(this.nextPoll, Date.now() + 5000);
          await this.recover(value, available);
          if (!this.current(context)) return;
          this.deps.store.remove(faultKey);
        } catch (error) {
          if (!this.current(context)) return;
          if (isSharedSyncFailure(error) || classifyTaskSyncFailure(error).scope === 'service' || /^SQLITE_/u.test(String((error as { code?: unknown } | null)?.code || ''))) throw error;
          // Preserve original pending/inbox bytes and fences. A failure grants no deletion permission.
          this.deps.store.put(faultKey, { retryAt: Date.now() + 30000, reason: 'DELETION_RECONCILE_DEFERRED' });
          telemetry.emit(TelemetryEvent.SyncStage, { stage: 'reconcile', outcome: 'deferred', reason: remoteFileTelemetryReason(error) });
        }
      }
      if (!this.current(context)) return;
      this.cursor = entries.nextCursor || '';
      this.deps.store.put(cursorKey, this.cursor);
      const current = this.deps.context();
      if (!available || !this.controlsAdmitted() || !current?.enabled || !current.generation || !sameOwner(context.owner, current.owner)
        || !samePersistedRemoteEnvironment(this.deps.store, current, context.environment, current.environment)) return;
      const response = await this.request(`/devices/${encodeURIComponent(context.deviceId)}/session-deletions/claim`, 'POST', { connectionGeneration: current.generation, limit: 1 });
      if (!this.current(context)) return;
      for (const item of (response.items || []).slice(0, 1) as DeletionClaim[]) {
        if (!item.operation || !item.target || !item.claim || !this.matching({ ...item } as DeletionInbox, current)) continue;
        const entry: DeletionInbox = { ...item, phase: Received, localFenceId: randomUUID(), requestHash: payloadHash(item.target) };
        const existing = this.deps.store.get<DeletionInbox>(this.key(entry));
        if (existing && existing.claim.claimId === entry.claim.claimId && existing.phase !== Settled) {
          if (existing.claim.claimToken !== entry.claim.claimToken && !existing.permit && [Received, RemoteDeletion.Prepared].includes(existing.phase)) {
            // The server rotates only an expired claim with no issued permit. Keep the local fence identity.
            existing.claim = entry.claim; existing.operation = entry.operation;
            delete existing.permitRequest; delete existing.permitRequestPending; this.save(existing);
          }
          await this.recover(existing, available); continue;
        }
        if (existing && ![Settled, RemoteDeletion.Cancelled].includes(existing.phase)) continue;
        const resume = item.operation.resume;
        if (resume) {
          const previous = await this.previousStop(item, resume, context);
          if (!this.current(context)) return;
          if (!previous) { this.save(entry); await this.sendReport(entry, { kind: 'blocked', reason: 'LOCAL_RECOVERY_REQUIRED' }); continue; }
          entry.localFenceId = previous.localFenceId; entry.permit = previous.permit; entry.settlementReportId = previous.settlementReportId;
          entry.stopStatus = previous.stopStatus;
          if (previous.journalRevision !== undefined) entry.journalRevision = previous.journalRevision;
          entry.phase = RemoteDeletion.Stopped;
        }
        this.save(entry);
        this.telemetry(entry).emit(TelemetryEvent.SyncStage, { stage: 'received', outcome: 'succeeded' });
        await this.execute(entry, !!resume);
        if (!this.current(context)) return;
        this.nextPoll = Math.min(this.nextPoll, Date.now() + 5000);
      }
    } catch (error) {
      if (!this.current(context)) return;
      telemetry.emit(TelemetryEvent.SyncStage, { stage: 'reconcile', outcome: 'deferred', reason: remoteFileTelemetryReason(error) });
      // Credentials/results remain in the private SQLite inbox; never log tokens or task bodies.
      failed = true;
      this.failureDelay = Math.min(this.failureDelay * 2, 60000);
      const retryAfter = classifyTaskSyncFailure(error).retryAfterMs ?? 0;
      this.retryAt = Date.now() + Math.max(this.failureDelay + Math.floor(Math.random() * 500), retryAfter);
      this.nextPoll = this.retryAt;
    } finally {
      if (!failed) this.failureDelay = 2500;
      if (!this.current(context)) this.nextPoll = 0;
      this.pollContext = null; this.busy = false;
    }
  }
  private async previousStop(item: DeletionClaim, resume: NonNullable<DeletionOperation['resume']>, context: Context): Promise<DeletionInbox | null> {
    const prefix = RemoteDeletion.Inbox + item.operation.operationId + ':';
    const index = this.settlementKey(item.operation.operationId, resume.settlementReportId);
    const lookup = this.deps.store.get<string>(index);
    const matches = (value: DeletionInbox | null): value is DeletionInbox => !!value?.target && !!value.operation?.approvedGuard
      && value.operation.operationId === item.operation.operationId && value.permit?.permitId === resume.previousPermitId
      && value.settlementReportId === resume.settlementReportId && value.localFenceId === resume.localFenceId
      && !!value.stopStatus && terminal.has(value.stopStatus) && payloadHash(value.target) === payloadHash(item.target)
      && payloadHash(value.operation.approvedGuard) === payloadHash(item.operation.approvedGuard);
    if (typeof lookup === 'string' && lookup.startsWith(prefix)) {
      const saved = this.deps.store.get<DeletionInbox>(lookup);
      if (matches(saved)) return saved;
    }
    // Old installations have no index. More than 100 observation claims may precede the stop.
    let after: string | undefined;
    while (this.current(context)) {
      const page = this.deps.store.scanEntries<DeletionInbox>(prefix, { after, limit: 25 });
      for (const row of page.rows) {
        if (row.state !== 'valid' || !matches(row.value)) continue;
        this.deps.store.put(index, row.key);
        return row.value;
      }
      if (!page.nextCursor || page.nextCursor === after) break;
      after = page.nextCursor;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    return null;
  }
  private async sendReport(entry: DeletionInbox, result?: Record<string, unknown>): Promise<void> {
    const telemetry = this.telemetry(entry);
    if (result) { entry.report = { reportId: randomUUID(), result }; this.save(entry); }
    if (!entry.report || !this.current() || !this.matching(entry, this.deps.context())) return;
    const response = await this.request(`/session-deletions/${encodeURIComponent(entry.operation.operationId)}/reports`, 'POST', {
      ...entry.report, claimId: entry.claim.claimId, claimToken: entry.claim.claimToken,
      deletionVersion: entry.operation.deletionVersion, expectedStateVersion: entry.operation.stateVersion, mode: 'recovery',
    });
    if (!this.current()) return;
    const operation = (response.operation || response) as DeletionOperation & { completionReceipt?: DeletionCompletion };
    if (operation.operationId !== entry.operation.operationId) throw new Error('Deletion report identity changed');
    if (response.reportDisposition === 'conflict' || operation.sessionId !== entry.target.sessionId
      || operation.deviceId !== entry.target.deviceId) throw new Error('Deletion report evidence conflict');
    const resultKind = entry.report.result.kind;
    // A superseded observation can return the newer operation. Do not move the old claim to
    // a new deletionVersion or let it release another execution's fence.
    if (operation.deletionVersion !== entry.operation.deletionVersion || response.reportDisposition === 'superseded') {
      if (entry.permit || entry.receipt || !['needs_confirmation', 'blocked'].includes(String(resultKind))
        || response.reportDisposition !== 'superseded') throw new Error('Deletion report version changed');
      delete entry.report; entry.phase = Settled; this.releaseFence(entry); this.save(entry);
      return;
    }
    if (entry.receipt && operation.state !== RemoteDeletion.Completed) {
      // The server recorded this exact local receipt but has not accepted it for GC.
      // Retain the original report and its expected version. Re-keying would generate a new
      // observation at every poll, and updating the expected version would change its digest.
      return;
    }
    entry.operation = operation;
    if (operation.state === RemoteDeletion.Completed) {
      const completion = operation.completionReceipt || response.completionReceipt;
      if (!completion || !entry.receipt || !acknowledgeRemoteDeletionCompletion(this.deps.store, entry, completion)) throw new Error('Deletion completion receipt mismatch');
      entry.completionReceipt = completion; entry.phase = RemoteDeletion.Completed; this.releaseFence(entry);
    } else if (resultKind === 'stopped_before_delete') {
      entry.settlementReportId = entry.report.reportId;
      entry.phase = RemoteDeletion.Stopped; this.releaseFence(entry);
    } else if (resultKind === 'not_started' || resultKind === 'needs_confirmation' || resultKind === 'blocked') {
      entry.phase = Settled; this.releaseFence(entry);
    }
    delete entry.report; this.save(entry);
    telemetry.emit(TelemetryEvent.SyncStage, { stage: entry.phase === RemoteDeletion.Completed ? 'server_confirmed' : 'reconcile',
      outcome: entry.phase === RemoteDeletion.Completed ? 'succeeded' : 'deferred' });
  }
  private async recover(entry: DeletionInbox, available: boolean): Promise<void> {
    const telemetry = this.telemetry(entry);
    const remote = await this.request(`/session-deletions/${encodeURIComponent(entry.operation.operationId)}`) as DeletionOperation & { completionReceipt?: DeletionCompletion };
    if (!this.current()) return;
    if (remote.operationId !== entry.operation.operationId) throw new Error('Deletion recovery identity changed');
    if (remote.state === RemoteDeletion.Completed && remote.completionReceipt) {
      const proof = remote.completionReceipt;
      if (proof.proofKind === 'remote_execution' && !entry.receipt) {
        // A resumed claim may share the original localFenceId. Only the executing claim
        // can ACK its receipt or release its fence. Retire the old poll after that ACK.
        const { target } = entry;
        if ((entry.phase === Settled || entry.phase === RemoteDeletion.Stopped && entry.settlementReportId)
          && !entry.report && !entry.permitRequestPending && this.identity(entry)
          && remote.sessionId === target.sessionId && remote.deviceId === target.deviceId
          && proof.operationId === remote.operationId && proof.deletionVersion === remote.deletionVersion
          && BigInt(remote.deletionVersion) >= BigInt(entry.operation.deletionVersion)
          && proof.serviceScope === target.serviceScope && sameOwner(proof.owner, target)
          && isRemoteDeletionSettled(this.deps.store, target.localSessionId)
          && payloadHash(remoteDeletionTombstoneForBinding(this.deps.store, target.localSessionId)?.completionReceipt ?? null) === payloadHash(proof)) {
          this.deps.store.remove(RemoteDeletion.Pending + this.key(entry));
        }
        return;
      }
      if (entry.receipt) {
        if (!acknowledgeRemoteDeletionCompletion(this.deps.store, entry, proof)) throw new Error('Deletion recovery proof mismatch');
      } else if (!this.identity(entry) || this.localExists(entry.target.localSessionId)
        || !this.deps.store.get<{ ackAt?: number }>(`localGcDeleted:${entry.target.localSessionId}`)?.ackAt
        || !['desktop_source_delete', 'desktop_snapshot_delete'].includes(proof.proofKind)
        || !sameOwner(proof.owner, entry.target) || proof.deviceId !== entry.target.deviceId || proof.localSessionId !== entry.target.localSessionId
        || proof.sessionId !== entry.target.sessionId || proof.streamEpoch !== entry.target.streamEpoch || proof.serviceScope !== entry.target.serviceScope) return;
      entry.completionReceipt = proof; entry.phase = RemoteDeletion.Completed; this.releaseFence(entry); this.save(entry);
      telemetry.emit(TelemetryEvent.SyncStage, { stage: 'server_confirmed', outcome: 'succeeded', reconcile_trigger: 'receipt_missing' }); return;
    }
    if (remote.state === RemoteDeletion.Cancelled && !entry.permit && !entry.receipt) {
      entry.phase = RemoteDeletion.Cancelled; this.releaseFence(entry); this.save(entry);
      this.deps.onCancelled?.(entry.target.localSessionId, entry.target.sessionId);
      return;
    }
    if (entry.phase === Settled) {
      // Keep the immutable inbox record for reconciliation, retire only its obsolete polling marker.
      if (!entry.permit && !entry.report && !entry.receipt && !entry.permitRequestPending
        && remote.sessionId === entry.target.sessionId && remote.deviceId === entry.target.deviceId
        && /^[1-9]\d{0,18}$/u.test(remote.deletionVersion) && BigInt(remote.deletionVersion) > BigInt(entry.operation.deletionVersion)) {
        this.deps.store.remove(RemoteDeletion.Pending + this.key(entry));
      }
      return;
    }
    if (entry.permitRequestPending && entry.permitRequest) {
      // Replay the exact persisted request: changed generations/versions must not mint another permit.
      const recovered = await this.request(`/session-deletions/${encodeURIComponent(entry.operation.operationId)}/permit`, 'POST', entry.permitRequest);
      if (!this.current()) return;
      if (this.notIssued(entry, recovered)) return;
      entry.permit = recovered as DeletionPermit;
      if (!entry.permit.permitId || !entry.permit.permitToken) throw new Error('Invalid recovered deletion permit');
      if (entry.permit.stateVersion) entry.operation.stateVersion = entry.permit.stateVersion;
      entry.permitRequestPending = false; this.save(entry);
      if (entry.permitRequest.phase === RemoteDeletion.DeleteOnly) await this.reportStopped(entry); else await this.notStarted(entry); return;
    }
    if (entry.report) { await this.sendReport(entry); if (entry.report) return; }
    if (!this.current()) return;
    if (entry.receipt) {
      if (entry.phase !== RemoteDeletion.Completed) await this.sendReport(entry, entry.receipt as unknown as Record<string, unknown>);
      return;
    }
    if (entry.phase === Received || entry.phase === RemoteDeletion.Prepared) {
      if (available && !entry.permit) await this.execute(entry);
      else if (entry.permit) await this.notStarted(entry);
      return;
    }
    if (!this.identity(entry)) return;
    if (entry.phase === RemoteDeletion.EffectStarted || entry.phase === RemoteDeletion.Reconciling) {
      const id = entry.target.localSessionId, expected = entry.operation.approvedGuard?.runId;
      const context = this.pollContext;
      const current = (): boolean => {
        return this.current(context) && this.identity(entry) && this.guardMatches(entry) && this.deps.store.run(id)?.runId === expected
          && this.ownsFence(entry, entry.phase);
      };
      if (!expected || !entry.permit || !current()) return;
      if (!terminal.has(this.deps.store.run(id)!.status)) await this.deps.reconcileStop(id, expected, current);
      if (!current() || this.deps.runtime.isSessionActive?.(id) !== false) return;
      const run = this.deps.store.run(id);
      if (!run || !terminal.has(run.status) || run.runId !== expected) return;
      entry.stopStatus = run.status;
      this.deps.store.transaction(() => this.fence(entry, RemoteDeletion.Stopped));
    }
    if (entry.phase === RemoteDeletion.Stopped) {
      if (!entry.settlementReportId) await this.reportStopped(entry);
      if (available && entry.settlementReportId) await this.execute(entry, true);
    }
  }
  private evidence(entry: DeletionInbox, stopped: boolean): Record<string, unknown> {
    return { journalRevision: entry.journalRevision || '0', phase: stopped ? RemoteDeletion.Stopped : RemoteDeletion.Prepared,
      ...(stopped ? { stopStatus: entry.stopStatus } : { dispatchStarted: false }), deleteCommitted: false,
      executionSettlementDigest: payloadHash({ requestHash: entry.requestHash, localFenceId: entry.localFenceId, phase: entry.phase, journalRevision: entry.journalRevision || '0' }) };
  }
  private async notStarted(entry: DeletionInbox): Promise<void> {
    await this.sendReport(entry, { kind: 'not_started', permitId: entry.permit!.permitId, permitToken: entry.permit!.permitToken,
      localFenceId: entry.localFenceId, guard: entry.operation.approvedGuard, evidence: this.evidence(entry, false) });
  }
  private async reportStopped(entry: DeletionInbox): Promise<void> {
    await this.sendReport(entry, { kind: 'stopped_before_delete', permitId: entry.permit!.permitId, permitToken: entry.permit!.permitToken,
      localFenceId: entry.localFenceId, guard: entry.operation.approvedGuard, evidence: this.evidence(entry, true) });
  }
  private async execute(entry: DeletionInbox, deleteOnly = false): Promise<void> {
    if (!this.current()) return;
    const telemetry = this.telemetry(entry);
    const id = entry.target.localSessionId;
    if (!this.identity(entry)) { await this.sendReport(entry, { kind: 'blocked', reason: 'LOCAL_IDENTITY_MISSING' }); return; }
    if (!this.executionAdmitted(entry)) { await this.sendReport(entry, { kind: 'blocked', reason: 'LOCAL_RECOVERY_REQUIRED' }); return; }
    if (!this.localExists(id)) { await this.sendReport(entry, { kind: 'blocked', reason: 'LOCAL_RECOVERY_REQUIRED' }); return; }
    const release = ownershipOperationGate.tryAcquire({ agentIds: [], sessionIds: [id] });
    if (!release) return;
    let renewal: ReturnType<typeof setInterval> | undefined;
    try {
      const store = this.deps.store;
      const observedGuard = store.deletionGuard(id), run = store.run(id);
      const active = run && !terminal.has(run.status) || this.deps.runtime.isSessionActive?.(id) === true;
      if (deleteOnly && active) return;
      if (entry.claim.observationOnly || !this.guardMatches(entry) || active && entry.operation.action !== RemoteDeletion.StopAndDelete) {
        await this.sendReport(entry, { kind: 'needs_confirmation', ...(entry.claim.observationOnly ? { reason: 'AUTHORIZATION_CHANGED' } : {}), observedGuard, requiredAction: active ? RemoteDeletion.StopAndDelete : RemoteDeletion.Delete }); return;
      }
      if (store.get(`inputFence:${id}`) || store.projectionPublishing(id) || store.get(`import:${id}`)) {
        await this.sendReport(entry, { kind: 'blocked', reason: 'LOCAL_RECOVERY_REQUIRED' }); return;
      }
      const context = this.pollContext;
      if (!context?.enabled || !context.generation) return;
      const generation = context.generation;
      const phase = deleteOnly ? RemoteDeletion.DeleteOnly : RemoteDeletion.Execute;
      const prepare = (): void => {
        entry.journalRevision = String(BigInt(entry.journalRevision || '0') + 1n);
        this.fence(entry, deleteOnly ? RemoteDeletion.Stopped : RemoteDeletion.Prepared);
      };
      if (this.deps.security) await this.deps.security.commit(entry.operation.operationId, { target: entry.target, localFenceId: entry.localFenceId, phase: RemoteDeletion.Prepared }, prepare);
      else store.transaction(prepare);
      telemetry.emit(TelemetryEvent.SyncStage, { stage: 'prepared', outcome: 'succeeded' });
      if (!this.current(context) || !this.executionAdmitted(entry)) return;
      const started = performance.now();
      const permitRequest = {
        claimId: entry.claim.claimId, claimToken: entry.claim.claimToken, connectionGeneration: generation,
        deletionVersion: entry.operation.deletionVersion, expectedStateVersion: entry.operation.stateVersion,
        localFenceId: entry.localFenceId, phase, observedGuard,
        ...(deleteOnly ? { previousPermitId: entry.permit!.permitId, settlementReportId: entry.settlementReportId } : {}),
      };
      entry.permitRequest = permitRequest; entry.permitRequestPending = true; this.save(entry);
      const permit = await this.request(`/session-deletions/${encodeURIComponent(entry.operation.operationId)}/permit`, 'POST', permitRequest) as DeletionPermit;
      if (!this.current(context)) return;
      if (this.notIssued(entry, permit)) return;
      if (!permit.permitId || !permit.permitToken || !Number.isFinite(Date.parse(permit.permitUntil)) || !Number.isFinite(Date.parse(permit.serverTime))) throw new Error('Invalid deletion permit');
      entry.permit = permit; entry.permitRequestPending = false; delete entry.settlementReportId;
      if (permit.stateVersion) entry.operation.stateVersion = permit.stateVersion;
      this.save(entry);
      // Conservatively subtract the complete request duration; wall-clock changes cannot extend a permit.
      let serverTime = Date.parse(permit.serverTime), serverObservedAt = performance.now();
      let deadline = started + Math.min(30000, Math.max(0, Date.parse(permit.permitUntil) - serverTime));
      const permitted = (): boolean => permit.executionAllowed === true && (!permit.connectionGeneration || permit.connectionGeneration === generation) && this.identity(entry) && this.guardMatches(entry)
        && this.executionAdmitted(entry) && this.ownsFence(entry, entry.phase)
        && this.current(context) && performance.now() + 1000 < deadline;
      if (!permitted()) { if (deleteOnly) await this.reportStopped(entry); else await this.notStarted(entry); return; }
      const recordEffect = (): void => {
        entry.journalRevision = String(BigInt(entry.journalRevision || '0') + 1n);
        this.fence(entry, deleteOnly ? RemoteDeletion.Stopped : RemoteDeletion.EffectStarted);
      };
      if (this.deps.security) await this.deps.security.commit(entry.operation.operationId, { target: entry.target, localFenceId: entry.localFenceId, permitId: permit.permitId, phase }, recordEffect);
      else store.transaction(recordEffect);
      if (!permitted()) { if (deleteOnly) await this.reportStopped(entry); else await this.notStarted(entry); return; }
      let renewing = false;
      renewal = setInterval(() => {
        if (!permitted()) { deadline = 0; return; }
        if (renewing) return; renewing = true;
        const began = performance.now();
        void this.request(`/session-deletions/${encodeURIComponent(entry.operation.operationId)}/lease/renew`, 'POST', {
          claimId: entry.claim.claimId, claimToken: entry.claim.claimToken, permitId: permit.permitId, permitToken: permit.permitToken,
          deletionVersion: entry.operation.deletionVersion, connectionGeneration: generation, localPhase: RemoteDeletion.EffectStarted,
        }).then((result: DeletionPermit) => {
          if (!this.current(context)) return;
          if (result.permitId === permit.permitId && Number.isFinite(Date.parse(result.permitUntil)) && Number.isFinite(Date.parse(result.serverTime))) {
            serverTime = Date.parse(result.serverTime); serverObservedAt = performance.now();
            deadline = began + Math.min(30000, Math.max(0, Date.parse(result.permitUntil) - serverTime));
          }
        }).catch(() => { deadline = 0; }).finally(() => { renewing = false; });
      }, 10000);
      renewal.unref?.();
      let confirmedStop = false;
      if (active && !deleteOnly) {
        const confirmed = await this.deps.runtime.cancelSessionConfirmed?.(id);
        if (!confirmed) {
          this.deps.store.transaction(() => this.fence(entry, RemoteDeletion.Reconciling));
          await this.sendReport(entry, { kind: 'stop_unknown', permitId: permit.permitId, permitToken: permit.permitToken, localFenceId: entry.localFenceId, guard: observedGuard }); return;
        }
        confirmedStop = true;
        // A confirmed stop is a local fact even after routing changes; it grants no new delete/ACK permission.
        if (sameOwner(entry.target, store.owner(id)) && this.guardMatches(entry) && store.run(id)?.runId === observedGuard.runId) store.updateRun(id, 'cancelled');
      }
      entry.stopStatus = confirmedStop ? 'cancelled' : store.run(id)?.status || 'succeeded';
      this.deps.store.transaction(() => this.fence(entry, RemoteDeletion.Stopped));
      if (!permitted() || store.run(id) && !terminal.has(store.run(id)!.status) || this.deps.runtime.isSessionActive?.(id) === true) {
        await this.reportStopped(entry); return;
      }
      this.deps.service.deleteRemote(id, context.owner, () => {
        if (!permitted() || !this.localExists(id)) throw new Error('Deletion target changed before commit');
        const sync = store.sync(id)!;
        const receipt = { kind: RemoteDeletion.Deleted, permitId: permit.permitId, localReceiptId: randomUUID(), localFenceId: entry.localFenceId,
          sessionId: sync.session_id, localSessionId: id, deviceId: sync.device_id, streamEpoch: sync.stream_epoch!, guard: observedGuard,
          localDeletionRevision: String(store.projectionRevision(id) + 1), closedSourceHighWatermark: String(sync.source_seq), lastAcknowledgedSourceSeq: String(sync.ack_seq),
          deletedAt: new Date(serverTime + 1 + Math.max(0, performance.now() - serverObservedAt)).toISOString(), executionSettlementDigest: payloadHash(this.evidence(entry, true)) };
        entry.receipt = { ...receipt, permitToken: permit.permitToken, receiptDigest: payloadHash(receipt) };
        store.put(`${RemoteDeletion.Closed}${id}`, { operationId: entry.operation.operationId, deletionVersion: entry.operation.deletionVersion,
          receiptId: entry.receipt.localReceiptId, receiptDigest: entry.receipt.receiptDigest, sourceHighWatermark: sync.source_seq, ackSourceSeq: sync.ack_seq });
        this.fence(entry, RemoteDeletion.Deleted);
      });
      telemetry.emit(TelemetryEvent.SyncStage, { stage: 'local_commit', outcome: 'succeeded', persist_outcome: 'succeeded' });
      await this.sendReport(entry, entry.receipt as unknown as Record<string, unknown>);
    } catch (error) {
      telemetry.emit(TelemetryEvent.SyncStage, { stage: 'reconcile', outcome: 'unknown', reason: remoteFileTelemetryReason(error) }); throw error;
    } finally { if (renewal) clearInterval(renewal); release(); }
  }
}
