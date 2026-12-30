import { createHash, randomUUID } from 'node:crypto';

import type { ApprovalDecisionOptions, ApprovalDecisionOutcome, ApprovalReconcileOptions, ApprovalState, DualApprovalConfiguration } from '../../../shared/cowork/approval';
import { stableJson } from '../../remote/canonical';
import { remoteDiagnosticLog } from '../../remote/remoteSyncLog';
import type { ApprovalDescription } from './openclawApprovalAdapters';
import { APPROVAL_ADAPTER_VERSION } from './openclawApprovalAdapters';
import type { ApprovalDecision, PendingApprovalEntry } from './openclawApprovalBridge';
import type { PermissionRequest } from './types';

export interface ApprovalPersistence {
  get<T>(key: string): T | null;
  put(key: string, value: unknown): void;
  entries<T>(prefix: string): Array<{ key: string; value: T }>;
  scanEntries?<T>(prefix: string, options?: { after?: string; limit?: number; validate?: (value: unknown) => value is T }): {
    rows: Array<{ key: string; state: 'valid'; value: T } | { key: string; state: 'corrupt'; reason: string }>;
    nextCursor: string | null;
  };
  transaction<T>(operation: () => T): T;
}
export interface ApprovalBinding { runId: string | null; identity: unknown }
export interface ApprovalGateway {
  request: <T = Record<string, unknown>>(method: string, params?: unknown, options?: { timeoutMs?: number | null }) => Promise<T>;
}
export interface ApprovalGatewayContract { version: string; bootId: string; methods: string[] }
export interface ApprovalRegistration {
  pending: PendingApprovalEntry;
  rawRequest: Record<string, unknown>;
  permission: PermissionRequest;
  createdAtMs: number | null;
  expiresAtMs: number | null;
  description: ApprovalDescription;
  /** Host-validated settings proposal digest; never accepted from model arguments. */
  boundOperationDigest?: string;
}
interface Submission {
  id: string; source: ApprovalDecisionOptions['source']; decision: ApprovalDecision; contentHash: string;
  baseVersion: string; reservationVersion: string; phase: 'reserved' | 'dispatching' | 'unknown' | 'confirmed';
  dispatchedAt: string | null; applied: boolean | null;
}
interface RecordEntry extends ApprovalRegistration {
  formatVersion: 1;
  binding: ApprovalBinding;
  bindingHash: string;
  bootId: string | null;
  state: ApprovalState;
  submission: Submission | null;
  continuation: 'not_needed' | 'prepared' | 'dispatching' | 'confirmed' | 'unknown';
  conflict?: boolean;
  needsValidation?: boolean;
  continuationCancelled?: boolean;
}
interface SubmissionIndex { requestId: string; contentHash: string; outcome?: ApprovalDecisionOutcome }
interface Options {
  persistence: ApprovalPersistence;
  /** A DSH waterfall resolves natively. Confirmed decisions never need a continuation prompt. */
  native?: {
    ready(): boolean;
    /** True while the underlying native waterfall is still alive and awaiting a decision. */
    isLive(id: string): boolean;
    dispatch(id: string, decision: ApprovalDecision, submissionId: string): Promise<'applied' | 'stale' | 'unknown'>;
    reconcile(id: string, submissionId: string): Promise<boolean>;
  };
  getGateway: () => ApprovalGateway | null;
  getBinding: (sessionId: string) => ApprovalBinding | null;
  emitState: (sessionId: string, state: ApprovalState) => void;
  emitResolved: (sessionId: string, requestId: string) => void;
  emitRequest: (sessionId: string, request: PermissionRequest) => void;
  emitError: (sessionId: string, message: string) => void;
  continueSession: (sessionId: string, decision: 'approve' | 'deny', beforeDispatch: () => void) => Promise<void>;
  canContinue?: (sessionId: string) => boolean;
  isSessionActive: (sessionId: string) => boolean;
  isPolicyCurrent?: (registration: ApprovalRegistration) => boolean;
}
const prefix = 'approvalResolution:';
const digest = (value: unknown): string => createHash('sha256').update(stableJson(value)).digest('hex');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const nowIso = (): string => new Date().toISOString();
const publicDecision = (decision: ApprovalDecision): 'approve' | 'deny' => decision === 'deny' ? 'deny' : 'approve';
const invalidated = new Set<ApprovalState['status']>(['expired', 'cancelled', 'superseded']);
const outcome = (kind: ApprovalDecisionOutcome['kind'], record?: RecordEntry, reason?: string): ApprovalDecisionOutcome => ({
  kind, ...(record ? { state: clone(record.state) } : {}), ...(reason ? { reason } : {}),
  ...(record?.state.resolution.confirmedDecision ? { decision: record.state.resolution.confirmedDecision } : {}),
});

const recordStates = new Set(['pending', 'approved', 'denied', 'expired', 'cancelled', 'superseded']);
const resolutionPhases = new Set(['idle', 'submitting', 'unknown', 'finished']);
const submissionPhases = new Set(['reserved', 'dispatching', 'unknown', 'confirmed']);
const continuationPhases = new Set(['not_needed', 'prepared', 'dispatching', 'confirmed', 'unknown']);
const sources = new Set(['desktop', 'mobile', 'system', 'unknown']);
const decisions = new Set(['allow-once', 'allow-always', 'deny']);
const isObject = (value: unknown): value is Record<string, any> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const identifier = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;
const nullableId = (value: unknown): boolean => value === null || identifier(value);
const version = (value: unknown): boolean => typeof value === 'string' && /^[0-9]{1,32}$/u.test(value) && BigInt(value) > 0n;
const timestamp = (value: unknown): boolean => value === null || typeof value === 'string' && Number.isFinite(Date.parse(value));
const milliseconds = (value: unknown): boolean => value === null || typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8640000000000000;
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
class ApprovalRecordUnavailable extends Error {
  constructor() { super('Approval record integrity unavailable'); this.name = 'ApprovalRecordUnavailable'; }
}
/** The scanner/getter only supplies JSON values. Bound their shape before recursive hashing/cloning. */
function recordValid(value: unknown, key: string): value is RecordEntry {
  const pending = [{ value, depth: 0 }]; let count = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > 32768 || item.depth > 64) return false;
    if (item.value && typeof item.value === 'object') {
      for (const child of Object.values(item.value)) pending.push({ value: child, depth: item.depth + 1 });
    }
  }
  if (!isObject(value) || value.formatVersion !== 1 || !isObject(value.pending) || !isObject(value.state)
    || !isObject(value.state.resolution) || !isObject(value.binding) || !isObject(value.permission)
    || !isObject(value.description) || !isObject(value.rawRequest)) return false;
  const { state, binding, permission, description, submission } = value;
  const request = value.pending, resolution = state.resolution;
  if (!identifier(request.requestId) || !identifier(request.sessionId) || key !== `${prefix}${request.requestId}`
    || !['exec', 'plugin'].includes(request.kind) || request.allowAlways !== undefined && typeof request.allowAlways !== 'boolean'
    || request.allowedDecisions !== undefined && (!Array.isArray(request.allowedDecisions) || !request.allowedDecisions.every((d: unknown) => typeof d === 'string' && decisions.has(d)))) return false;
  if (state.requestId !== request.requestId || state.sessionId !== request.sessionId || state.runId !== binding.runId
    || !nullableId(binding.runId) || !hash(value.bindingHash) || value.bindingHash !== digest(binding)
    || !hash(state.operationDigest) || !version(state.approvalVersion) || !recordStates.has(state.status)
    || !resolutionPhases.has(resolution.phase) || resolution.source !== null && !sources.has(resolution.source)
    || ![null, 'approve', 'deny'].includes(resolution.confirmedDecision) || !timestamp(resolution.confirmedAt)
    || !timestamp(state.expiresAt) || !timestamp(state.resolvedAt) || typeof state.remoteAllowed !== 'boolean'
    || typeof state.requiresLocalAction !== 'boolean' || typeof state.title !== 'string' || typeof state.summary !== 'string') return false;
  if (permission.requestId !== request.requestId || typeof permission.toolName !== 'string' || !isObject(permission.toolInput)
    || typeof description.title !== 'string' || typeof description.summary !== 'string' || typeof description.remoteSafe !== 'boolean'
    || !nullableId(value.bootId) || !milliseconds(value.createdAtMs) || !milliseconds(value.expiresAtMs)
    || !continuationPhases.has(value.continuation)
    || ['conflict', 'needsValidation', 'continuationCancelled'].some(k => value[k] !== undefined && typeof value[k] !== 'boolean')) return false;
  if (submission !== null && (!isObject(submission) || !identifier(submission.id) || !sources.has(submission.source)
    || submission.source === 'unknown' || !decisions.has(submission.decision) || !hash(submission.contentHash)
    || !version(submission.baseVersion) || !version(submission.reservationVersion) || !submissionPhases.has(submission.phase)
    || !timestamp(submission.dispatchedAt) || ![null, true, false].includes(submission.applied))) return false;
  return true;
}

/** One durable arbiter for desktop, notification and mobile approval entrances. */
export class ApprovalDecisionService {
  private contract: ApprovalGatewayContract | null = null;
  private configuration: DualApprovalConfiguration = { enabled: false, projectionSupported: false };
  private readonly inFlight = new Map<string, Promise<ApprovalDecisionOutcome>>();
  private readonly recovery = new Set<string>();
  private readonly recovered = new Set<string>();
  private readonly reservedChecks = new Set<string>();
  private recoveryActive = 0;
  private readonly continuationTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private incompleteEvidence = false;
  private readonly unreadableSessions = new Set<string>();
  private pendingRecords: Map<string, RecordEntry> | null = null;

  constructor(private readonly options: Options) {
    const records = this.records();
    this.runTransaction(() => {
      for (const record of records) {
        if (record.state.status === 'pending' && record.state.resolution.phase === 'idle') {
          record.needsValidation = true;
          record.state.resolution.phase = 'unknown'; record.state.remoteAllowed = false;
          this.save(record, true);
        }
        if (record.continuation === 'dispatching') record.continuation = 'unknown';
        if (record.submission?.phase === 'dispatching') {
          record.submission.phase = 'unknown';
          if (record.state.status === 'pending') record.state.resolution.phase = 'unknown';
          this.save(record, true);
        } else this.save(record, false);
      }
    });
    const pending = new Map<string, RecordEntry>();
    for (const record of records) {
      if (record.state.status === 'pending') pending.set(record.pending.requestId, clone(record));
    }
    this.pendingRecords = pending;
  }

  supportsDualApproval(): boolean {
    if (this.options.native) return this.options.native.ready();
    const c = this.contract;
    return Boolean(c && c.version.replace(/^v/u, '') === '2026.8.1' && c.bootId
      && ['approval.get', 'approval.resolve', 'exec.approval.list', 'plugin.approval.list'].every(m => c.methods.includes(m)));
  }

  setGatewayContract(contract: ApprovalGatewayContract | null): void {
    this.contract = contract;
    this.recovered.clear(); this.reservedChecks.clear();
    this.configure(this.configuration, true);
    if (!this.supportsDualApproval()) return;
    // Bounded recovery: no polling and at most four queries concurrently.
    const pending = this.records().filter(r => r.state.status === 'pending' || r.submission?.phase === 'unknown' || r.continuation === 'prepared');
    let next = 0;
    const worker = async () => {
      while (next < pending.length) {
        const record = pending[next++];
        await this.recoverRecord(record);
        const current = this.read(record.pending.requestId);
        if (current?.state.status === 'pending') this.options.emitRequest(current.pending.sessionId, { ...current.permission, approval: clone(current.state) });
      }
    };
    void Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker)).catch((): void => undefined);
  }

  configure(configuration: DualApprovalConfiguration, force = false): void {
    const changed = configuration.enabled !== this.configuration.enabled || configuration.projectionSupported !== this.configuration.projectionSupported;
    this.configuration = configuration;
    if (!changed && !force) return;
    this.runTransaction(() => {
      for (const record of this.records()) {
        if (record.state.status !== 'pending' || record.state.resolution.phase !== 'idle') continue;
        const allowed = this.refreshRemoteEligibility(record);
        const requireLocal = !allowed && this.isNativeLive(record.pending.requestId)
          && record.expiresAtMs !== null && record.expiresAtMs <= Date.now()
          ? true : record.state.requiresLocalAction;
        if (changed || allowed !== record.state.remoteAllowed || requireLocal !== record.state.requiresLocalAction) {
          record.state.remoteAllowed = allowed;
          record.state.requiresLocalAction = requireLocal;
          this.save(record, true);
        }
      }
    });
  }

  register(registration: ApprovalRegistration, { deferProjection = false }: { deferProjection?: boolean } = {}): ApprovalState | null {
    const binding = this.options.getBinding(registration.pending.sessionId);
    if (!binding) return null;
    const old = this.read(registration.pending.requestId);
    const operationDigest = registration.boundOperationDigest ?? digest({ binding, kind: registration.pending.kind, requestId: registration.pending.requestId,
      raw: registration.rawRequest, createdAt: registration.createdAtMs, expiresAt: registration.expiresAtMs,
      adapter: APPROVAL_ADAPTER_VERSION, description: registration.description });
    if (old) {
      // Gateway IDs are immutable; a conflicting reused ID never receives an old decision.
      if (old.state.operationDigest !== operationDigest) this.close(old, 'superseded');
      return clone(this.read(registration.pending.requestId)!.state);
    }
    const legacy = this.options.persistence.get<{ status?: string; approvalVersion?: string }>(`approval:${registration.pending.sessionId}:${registration.pending.requestId}`);
    if (legacy?.status && legacy.status !== 'pending') return null;
    const initialVersion = legacy?.approvalVersion && /^[0-9]+$/u.test(legacy.approvalVersion) ? String(BigInt(legacy.approvalVersion) + 1n) : '1';
    const record: RecordEntry = { ...clone(registration), formatVersion: 1, binding, bindingHash: digest(binding), bootId: this.contract?.bootId ?? null,
      submission: null, continuation: 'not_needed', state: {
        requestId: registration.pending.requestId, sessionId: registration.pending.sessionId, runId: binding.runId,
        approvalVersion: initialVersion, operationDigest, title: registration.description.title, summary: registration.description.summary,
        ...(deferProjection ? { deferProjection: true } : {}),
        expiresAt: registration.expiresAtMs !== null ? new Date(registration.expiresAtMs).toISOString() : null,
        remoteAllowed: false, requiresLocalAction: deferProjection || !registration.description.remoteSafe,
        status: 'pending', resolvedAt: null, resolution: { phase: 'idle', source: null, confirmedDecision: null, confirmedAt: null },
      } };
    record.state.remoteAllowed = !deferProjection && this.refreshRemoteEligibility(record);
    this.runTransaction(() => this.save(record, false));
    return clone(record.state);
  }

  getState(requestId: string): ApprovalState | null { const r = this.read(requestId); return r ? clone(r.state) : null; }
  getPending(requestId: string): PendingApprovalEntry | null { return this.read(requestId)?.pending ?? null; }
  listPending(): Array<{ sessionId: string; request: PermissionRequest }> {
    const pendingMap = this.getPendingRecordMap();
    const pending: Array<{ sessionId: string; request: PermissionRequest }> = [];
    for (const record of pendingMap.values()) {
      pending.push({ sessionId: record.pending.sessionId, request: { ...record.permission, approval: clone(record.state) } });
    }
    return pending;
  }
  getSubmission(submissionId: string): ApprovalDecisionOutcome | null {
    const index = this.options.persistence.get<SubmissionIndex>(`approvalSubmission:${submissionId}`);
    if (!index) return null;
    if (index.outcome) return clone(index.outcome);
    const record = this.read(index.requestId);
    if (!record || record.submission?.id !== submissionId) return { kind: 'unknown', reason: 'RESULT_UNKNOWN' };
    if (record.submission.applied === true) return outcome('confirmed', record);
    if (record.submission.applied === false) return outcome('known_not_applied', record, 'APPROVAL_STALE');
    return outcome('unknown', record, 'RESULT_UNKNOWN');
  }

  submit(requestId: string, decision: ApprovalDecision, options?: ApprovalDecisionOptions): Promise<ApprovalDecisionOutcome> {
    const opts = options ?? { submissionId: randomUUID(), source: 'desktop' as const };
    const hash = digest({ requestId, decision, source: opts.source, expectedVersion: opts.expectedVersion ?? null, operationDigest: opts.operationDigest ?? null });
    const index = this.options.persistence.get<SubmissionIndex>(`approvalSubmission:${opts.submissionId}`);
    if (index) {
      if (index.contentHash !== hash) return Promise.resolve({ kind: 'known_not_applied', reason: 'IDEMPOTENCY_CONFLICT' });
      if (index.outcome) return Promise.resolve(clone(index.outcome));
      return this.inFlight.get(opts.submissionId) ?? Promise.resolve(this.getSubmission(opts.submissionId)!);
    }
    let record = this.read(requestId);
    if (!record) return Promise.resolve({ kind: 'known_not_applied', reason: 'APPROVAL_STALE' });
    const failure = this.checkNewSubmission(record, opts);
    if (failure) return Promise.resolve(outcome('known_not_applied', this.read(requestId) ?? record, failure));
    this.runTransaction(() => {
      record = this.read(requestId)!;
      const baseVersion = record.state.approvalVersion;
      record.submission = { id: opts.submissionId, source: opts.source, decision, contentHash: hash,
        baseVersion, reservationVersion: String(BigInt(baseVersion) + 1n), phase: 'reserved', dispatchedAt: null, applied: null };
      record.state.resolution = { phase: 'submitting', source: opts.source, confirmedDecision: null, confirmedAt: null };
      record.state.remoteAllowed = false;
      this.options.persistence.put(`approvalSubmission:${opts.submissionId}`, { requestId, contentHash: hash });
      this.save(record, true);
    });
    const task = this.dispatch(record!, opts).finally(() => this.inFlight.delete(opts.submissionId));
    this.inFlight.set(opts.submissionId, task);
    return task;
  }

  private checkNewSubmission(record: RecordEntry, opts: ApprovalDecisionOptions): string | null {
    if (record.needsValidation || record.state.status !== 'pending' || record.state.resolution.phase !== 'idle' || record.submission) return 'APPROVAL_STALE';
    if (opts.expectedVersion !== undefined && opts.expectedVersion !== record.state.approvalVersion) return 'APPROVAL_STALE';
    if (opts.operationDigest !== undefined && opts.operationDigest !== record.state.operationDigest) return 'APPROVAL_STALE';
    if (record.expiresAtMs !== null && record.expiresAtMs <= Date.now()) {
      if (this.isNativeLive(record.pending.requestId)) {
        if (opts.source === 'mobile') { this.expireRemoteAccess(record); return 'APPROVAL_EXPIRED'; }
      } else {
        this.close(record, 'expired');
        return 'APPROVAL_EXPIRED';
      }
    }
    if (!this.bindingValid(record)) return 'APPROVAL_STALE';
    if (opts.source === 'mobile' && (!record.state.remoteAllowed || !opts.beforeDispatch || !opts.expectedVersion || !opts.operationDigest)) return 'REMOTE_APPROVAL_UNAVAILABLE';
    if (!this.options.native && !this.options.getGateway()) return 'GATEWAY_UNAVAILABLE';
    return null;
  }

  private async dispatch(initial: RecordEntry, options: ApprovalDecisionOptions): Promise<ApprovalDecisionOutcome> {
    const id = initial.pending.requestId;
    let sent = false;
    try {
      await options.beforeDispatch?.();
      let record = this.read(id)!;
      const sub = record.submission;
      const expired = record.expiresAtMs !== null && record.expiresAtMs <= Date.now()
        && (!this.isNativeLive(id) || options.source === 'mobile');
      if (!sub || sub.id !== options.submissionId || sub.phase !== 'reserved'
        || record.state.approvalVersion !== sub.reservationVersion || !this.bindingValid(record)
        || expired) return this.notSent(record, options.submissionId, 'APPROVAL_STALE');
      const client = this.options.getGateway();
      if (!client && !this.options.native) return this.notSent(record, options.submissionId, 'GATEWAY_UNAVAILABLE');
      if (options.source === 'mobile' && (!this.configuration.enabled || !this.configuration.projectionSupported || !this.supportsDualApproval() || record.bootId !== (this.contract?.bootId ?? null) || this.options.isPolicyCurrent?.(record) === false)) return this.notSent(record, options.submissionId, 'GATEWAY_CHANGED');
      options.onDispatch?.();
      this.runTransaction(() => {
        record = this.read(id)!;
        record.submission!.phase = 'dispatching'; record.submission!.dispatchedAt = nowIso();
        this.save(record, false);
      });
      sent = true;
      if (this.options.native) {
        const receipt = await this.options.native.dispatch(id, sub.decision, sub.id);
        if (receipt === 'unknown') throw new Error('DSH did not confirm the decision.');
        this.runTransaction(() => {
          record = this.read(id)!;
          if (record.submission?.id !== options.submissionId) return;
          record.submission.applied = receipt === 'applied';
          if (record.submission.applied) this.confirm(record, publicDecision(sub.decision), nowIso(), options.source);
          else this.close(record, 'superseded');
          this.saveInbox(record);
        });
      } else if (client && this.supportsDualApproval()) {
        const result = await client.request<{ applied: boolean; approval: unknown }>('approval.resolve', { id, kind: record.pending.kind, decision: sub.decision }, { timeoutMs: 5000 });
        const snapshot = this.parseSnapshot(record, result.approval);
        if (typeof result.applied !== 'boolean' || !snapshot || snapshot.status === 'pending') throw new Error('Unverified approval response');
        this.runTransaction(() => {
          record = this.read(id)!;
          if (record.submission?.id === options.submissionId) record.submission.applied = result.applied && snapshot.decision === publicDecision(record.submission.decision);
          this.mergeSnapshot(record, snapshot, record.submission?.applied ? options.source : 'unknown');
          this.saveInbox(record);
        });
      } else if (client) {
        // Older gateways remain local-only. A plain idempotent ACK proves the decision,
        // but cannot attribute it to this submission rather than another gateway client.
        const result = await client.request<{ ok: boolean }>(`${record.pending.kind}.approval.resolve`, { id, decision: sub.decision }, { timeoutMs: 5000 });
        if (result?.ok !== true) throw new Error('Unverified approval ACK');
        this.confirm(this.read(id)!, publicDecision(sub.decision), nowIso(), 'unknown');
      }
    } catch (error) {
      const record = this.read(id)!;
      if (!sent) return this.notSent(record, options.submissionId, 'BEFORE_DISPATCH_REJECTED');
      this.runTransaction(() => {
        if (record.submission?.id === options.submissionId && record.submission.applied === null) {
          record.submission.phase = 'unknown';
          if (record.state.status === 'pending') record.state.resolution.phase = 'unknown';
          this.save(record, true); this.saveInbox(record);
        }
      });
      // permissionState carries the uncertainty. A runtime error event would incorrectly fail the running task.
      console.warn('[ApprovalDecisionService] decision requires reconciliation', id, error instanceof Error ? error.message : String(error));
    }
    return this.getSubmission(options.submissionId) ?? outcome('unknown', this.read(id)!);
  }

  private notSent(record: RecordEntry, submissionId: string, reason: string): ApprovalDecisionOutcome {
    let result: ApprovalDecisionOutcome;
    this.runTransaction(() => {
      const index = this.options.persistence.get<SubmissionIndex>(`approvalSubmission:${submissionId}`);
      if (record.submission?.id === submissionId && record.submission.phase === 'reserved') {
        record.submission.applied = false;
        this.saveInbox(record);
        record.submission = null;
        if (record.state.status === 'pending') {
          const expired = record.expiresAtMs !== null && record.expiresAtMs <= Date.now();
          if (expired && !this.isNativeLive(record.pending.requestId)) this.close(record, 'expired');
          else {
            record.state.resolution = { phase: 'idle', source: null, confirmedDecision: null, confirmedAt: null };
            record.state.remoteAllowed = this.refreshRemoteEligibility(record);
            if (expired) record.state.requiresLocalAction = true;
            this.save(record, true);
          }
        } else this.save(record, false);
      }
      result = outcome('known_not_applied', record, reason);
      if (index) this.options.persistence.put(`approvalSubmission:${submissionId}`, { ...index, outcome: result });
    });
    return result!;
  }

  mergeResolved(requestId: string, decision: ApprovalDecision | null, ts: number | null, rawRequest: Record<string, unknown> | null): void {
    const record = this.read(requestId);
    if (!record || !decision || !rawRequest || digest(rawRequest) !== digest(record.rawRequest)
      || record.bootId !== (this.contract?.bootId ?? null) || ts === null || (record.createdAtMs !== null && ts < record.createdAtMs)) return;
    this.confirm(record, publicDecision(decision), new Date(ts).toISOString(), 'unknown');
  }

  async reconcileSubmission(submissionId: string, options: ApprovalReconcileOptions = {}): Promise<ApprovalDecisionOutcome | null> {
    const existing = this.getSubmission(submissionId);
    if (!existing || existing.kind !== 'unknown') return existing;
    const index = this.options.persistence.get<SubmissionIndex>(`approvalSubmission:${submissionId}`)!;
    const record = this.read(index.requestId);
    if (!record) return existing;
    if (this.options.native && record.submission?.dispatchedAt) {
      if (await this.options.native.reconcile(record.pending.requestId, submissionId)) {
        this.runTransaction(() => {
          const current = this.read(record.pending.requestId)!;
          if (current.submission?.id !== submissionId) return;
          current.submission.applied = true;
          this.confirm(current, publicDecision(current.submission.decision), nowIso(), current.submission.source);
          this.saveInbox(current);
        });
      }
      return this.getSubmission(submissionId);
    }
    if (this.options.native) {
      if (record.submission?.id === submissionId && record.submission.phase === 'reserved'
        && options.canProveNeverDispatched && !this.inFlight.has(submissionId)) {
        return this.notSent(record, submissionId, 'NEVER_DISPATCHED');
      }
      return existing;
    }
    if (record.submission?.phase === 'reserved' && options.canProveNeverDispatched && !this.reservedChecks.has(submissionId)) {
      this.reservedChecks.add(submissionId);
      if (await this.verifyPending(record)) {
      return this.notSent(this.read(record.pending.requestId)!, submissionId, 'NEVER_DISPATCHED');
      }
    }
    await this.recoverRecord(record);
    return this.getSubmission(submissionId);
  }

  private async verifyPending(record: RecordEntry): Promise<boolean> {
    if (!this.supportsDualApproval() || record.bootId !== (this.contract?.bootId ?? null) || (record.expiresAtMs ?? 0) <= Date.now()) return false;
    try {
      const result = await this.queryRecovery<unknown>(record, `${record.pending.kind}.approval.list`, {});
      return Array.isArray(result) && result.some(item => item && item.id === record.pending.requestId
        && item.createdAtMs === record.createdAtMs && item.expiresAtMs === record.expiresAtMs && digest(item.request) === digest(record.rawRequest));
    } catch { return false; }
  }

  private async recoverRecord(record: RecordEntry): Promise<void> {
    if (!this.supportsDualApproval() || record.bootId !== (this.contract?.bootId ?? null) || this.recovery.has(record.pending.requestId) || this.recovered.has(record.pending.requestId)) return;
    this.recovery.add(record.pending.requestId); this.recovered.add(record.pending.requestId);
    try {
      const result = await this.queryRecovery<{ approval: unknown }>(record, 'approval.get', { id: record.pending.requestId });
      const snapshot = this.parseSnapshot(record, result.approval);
      if (!snapshot) return;
      const current = this.read(record.pending.requestId)!;
      if (snapshot.status !== 'pending') this.mergeSnapshot(current, snapshot, 'unknown');
      else if (current.state.status === 'pending' && (current.state.resolution.phase === 'idle' || (current.needsValidation && !current.submission)) && await this.verifyPending(current)) {
        current.bootId = this.contract?.bootId ?? null;
        current.needsValidation = false; current.state.resolution.phase = 'idle';
        current.state.remoteAllowed = this.refreshRemoteEligibility(current);
        this.runTransaction(() => this.save(current, true));
      }
    } catch { /* Missing/expired request, timeout and unavailable query never prove non-execution. */ }
    finally { this.recovery.delete(record.pending.requestId); }
  }

  private async queryRecovery<T>(record: RecordEntry, method: string, params: unknown): Promise<T> {
    if (this.recoveryActive >= 4) throw new Error('Approval recovery busy');
    this.recoveryActive++;
    try {
      const remaining = (record.expiresAtMs ?? Date.now()) - Date.now();
      return await this.options.getGateway()!.request<T>(method, params, { timeoutMs: remaining > 0 ? Math.max(1, Math.min(5000, remaining)) : 5000 });
    } finally { this.recoveryActive--; }
  }

  private parseSnapshot(record: RecordEntry, value: unknown): { status: string; decision: 'approve' | 'deny' | null; confirmedAt: string } | null {
    if (!value || typeof value !== 'object') return null;
    const s = value as Record<string, any>;
    if (s.id !== record.pending.requestId || s.createdAtMs !== record.createdAtMs || s.expiresAtMs !== record.expiresAtMs
      || s.presentation?.kind !== record.pending.kind
      || (s.source?.sessionKey && s.source.sessionKey !== record.rawRequest.sessionKey)) return null;
    if (s.status === 'pending') return { status: 'pending', decision: null, confirmedAt: nowIso() };
    if (!Number.isSafeInteger(s.resolvedAtMs) || s.resolvedAtMs < (record.createdAtMs ?? 0) || !['allowed', 'denied', 'expired', 'cancelled'].includes(s.status)) return null;
    const decision = s.decision === 'deny' ? 'deny' : ['allow-once', 'allow-always'].includes(s.decision) ? 'approve' : null;
    if ((s.status === 'allowed' && decision !== 'approve') || (s.status === 'denied' && decision !== 'deny')) return null;
    return { status: s.status, decision, confirmedAt: new Date(s.resolvedAtMs).toISOString() };
  }

  private mergeSnapshot(record: RecordEntry, snapshot: { status: string; decision: 'approve' | 'deny' | null; confirmedAt: string }, source: ApprovalState['resolution']['source']): void {
    if (snapshot.decision) this.confirm(record, snapshot.decision, snapshot.confirmedAt, source);
    else if (snapshot.status === 'expired' || snapshot.status === 'cancelled') this.close(record, snapshot.status);
  }

  private confirm(record: RecordEntry, decision: 'approve' | 'deny', confirmedAt: string, source: ApprovalState['resolution']['source']): void {
    this.runTransaction(() => {
      const previous = record.state.resolution.confirmedDecision;
      if (previous && previous !== decision) {
        record.conflict = true;
        if (record.submission) record.submission.applied = null;
        this.save(record, false); this.saveInbox(record); return;
      }
      const closed = invalidated.has(record.state.status);
      const changed = !previous || (record.state.resolution.source === 'unknown' && source !== 'unknown');
      if (!closed) record.state.status = decision === 'approve' ? 'approved' : 'denied';
      record.state.resolvedAt ??= confirmedAt;
      record.state.remoteAllowed = false;
      record.state.resolution = { phase: 'finished', source: previous && source === 'unknown' ? record.state.resolution.source : source,
        confirmedDecision: decision, confirmedAt: record.state.resolution.confirmedAt ?? confirmedAt };
      if (record.submission) record.submission.phase = 'confirmed';
      if (!this.options.native && !closed && !record.continuationCancelled && record.pending.kind === 'exec' && !record.pending.allowAlways && record.continuation === 'not_needed') record.continuation = 'prepared';
      this.save(record, changed); this.saveInbox(record);
      if (!previous && !closed) this.options.emitResolved(record.pending.sessionId, record.pending.requestId);
    });
    if (record.continuation === 'prepared') this.scheduleContinuation(record.pending.requestId, 10);
  }

  private scheduleContinuation(requestId: string, retries: number): void {
    if (this.continuationTimers.has(requestId)) return;
    const run = () => {
      this.continuationTimers.delete(requestId);
      const record = this.read(requestId);
      if (!record || record.continuationCancelled || record.continuation !== 'prepared' || invalidated.has(record.state.status) || !this.bindingValid(record) || this.options.canContinue?.(record.pending.sessionId) === false) return;
      const records = this.records();
      if (!this.continuationEvidenceComplete(record.pending.sessionId) || records.some(r => r.pending.sessionId === record.pending.sessionId && r.state.status === 'pending')) return;
      if (this.options.isSessionActive(record.pending.sessionId)) {
        if (retries > 0) this.scheduleContinuation(requestId, retries - 1);
        return;
      }
      const laneKey = `approvalContinuationLane:${record.pending.sessionId}:${record.bindingHash}`;
      const lane = this.options.persistence.get<{ phase: string }>(laneKey);
      if (lane && lane.phase !== 'confirmed') return;
      const members = records.filter(r => r.pending.sessionId === record.pending.sessionId
        && r.bindingHash === record.bindingHash && r.continuation === 'prepared').map(r => r.pending.requestId);
      this.runTransaction(() => {
        this.options.persistence.put(laneKey, { phase: 'dispatching', bindingHash: record.bindingHash, members, dispatchedAt: nowIso() });
        for (const id of members) { const member = this.read(id)!; member.continuation = 'dispatching'; this.save(member, false); }
      });
      const beforeDispatch = () => {
        const current = this.read(requestId);
        const evidence = this.records();
        if (!current || current.continuationCancelled || !this.bindingValid(current) || this.options.canContinue?.(current.pending.sessionId) === false
          || !this.continuationEvidenceComplete(current.pending.sessionId)
          || evidence.some(r => r.pending.sessionId === current.pending.sessionId && r.state.status === 'pending')) throw new Error('Approval continuation binding changed');
      };
      void this.options.continueSession(record.pending.sessionId, record.state.resolution.confirmedDecision!, beforeDispatch).then(() => {
        this.runTransaction(() => {
          this.options.persistence.put(laneKey, { phase: 'confirmed', bindingHash: record.bindingHash, members });
          for (const id of members) { const member = this.read(id)!; member.continuation = 'confirmed'; this.save(member, false); }
        });
      }).catch(() => {
        this.runTransaction(() => {
          this.options.persistence.put(laneKey, { phase: 'unknown', bindingHash: record.bindingHash, members });
          for (const id of members) { const member = this.read(id)!; member.continuation = 'unknown'; this.save(member, false); }
        });
      });
    };
    const timer = setTimeout(() => {
      try { run(); }
      catch { remoteDiagnosticLog('remote.record.quarantined', { lane: 'control', reason: 'DEPENDENCY_UNAVAILABLE' }, 'warn'); }
    }, 1000); timer.unref?.(); this.continuationTimers.set(requestId, timer);
  }

  dispose(): void { for (const timer of this.continuationTimers.values()) clearTimeout(timer); this.continuationTimers.clear(); }

  expire(now = Date.now()): void {
    const pendingMap = this.getPendingRecordMap();
    if (pendingMap.size === 0) return;
    for (const cached of [...pendingMap.values()]) {
      const record = this.read(cached.pending.requestId);
      if (!record || record.state.status !== 'pending' || record.expiresAtMs === null || record.expiresAtMs > now || record.submission?.dispatchedAt) continue;
      if (this.isNativeLive(record.pending.requestId)) this.expireRemoteAccess(record);
      else this.close(record, 'expired');
    }
  }
  cancelRequest(id: string): void {
    const record = this.read(id);
    if (record && !record.submission?.dispatchedAt) this.close(record, 'cancelled');
  }

  closeSession(sessionId: string, runId: string | null, status: 'cancelled' | 'expired' | 'superseded' = 'cancelled'): void {
    for (const record of this.records()) {
      if (record.pending.sessionId !== sessionId || (runId !== null && record.binding.runId !== runId)) continue;
      if (['prepared', 'dispatching'].includes(record.continuation)) {
        record.continuationCancelled = true;
        this.runTransaction(() => this.save(record, false));
      }
      // A forwarded native response may already have taken effect. Its original receipt
      // decides the winner even if the run stops before the receipt reaches the desktop.
      if (this.options.native && record.submission?.dispatchedAt && record.submission.applied === null) continue;
      this.close(record, status);
    }
  }
  private isNativeLive(requestId: string): boolean {
    return Boolean(this.options.native?.isLive(requestId));
  }
  /** Live DSH approvals wait until the user decides or cancels; expiry only revokes remote submission. */
  private expireRemoteAccess(record: RecordEntry): void {
    if (record.state.status !== 'pending' || record.state.resolution.phase !== 'idle' || record.submission?.dispatchedAt) return;
    if (!record.state.remoteAllowed && record.state.requiresLocalAction) return;
    this.runTransaction(() => {
      const current = this.read(record.pending.requestId);
      if (!current || current.state.status !== 'pending' || current.state.resolution.phase !== 'idle' || current.submission?.dispatchedAt) return;
      if (!current.state.remoteAllowed && current.state.requiresLocalAction) return;
      current.state.remoteAllowed = false;
      current.state.requiresLocalAction = true;
      this.save(current, true);
    });
  }
  private close(record: RecordEntry, status: 'cancelled' | 'expired' | 'superseded'): void {
    if (record.state.status !== 'pending') return;
    this.runTransaction(() => {
      record.state.status = status; record.state.resolvedAt = nowIso(); record.state.remoteAllowed = false;
      record.state.resolution = { ...record.state.resolution, phase: 'finished', source: 'system' };
      this.save(record, true);
      this.options.emitResolved(record.pending.sessionId, record.pending.requestId);
    });
  }
  private refreshRemoteEligibility(record: RecordEntry): boolean {
    const allowed = !record.needsValidation && this.configuration.enabled && this.configuration.projectionSupported && this.supportsDualApproval()
      && record.bootId === (this.contract?.bootId ?? null) && record.description.remoteSafe && record.createdAtMs !== null
      && record.expiresAtMs !== null && record.expiresAtMs > Date.now() && record.expiresAtMs > record.createdAtMs
      && this.bindingValid(record);
    if (!allowed || !record.state.deferProjection) return allowed;
    // The first remote offer must still match the original live operation, even
    // when a desktop submission rolls back to idle during a control switch.
    if (!this.isNativeLive(record.pending.requestId) || this.options.isPolicyCurrent?.(record) !== true) return false;
    delete record.state.deferProjection;
    record.state.requiresLocalAction = false;
    console.debug('[ApprovalDecisionService] Restored pending approval after remote enable', { requestId: record.pending.requestId });
    return true;
  }
  private bindingValid(record: RecordEntry): boolean {
    const current = this.options.getBinding(record.pending.sessionId);
    return current !== null && digest(current) === record.bindingHash;
  }
  private read(id: string): RecordEntry | null {
    const key = `${prefix}${id}`;
    let record: unknown;
    try { record = this.options.persistence.get<unknown>(key); }
    catch (error) { if (error instanceof SyntaxError) throw new ApprovalRecordUnavailable(); throw error; }
    if (record === null) return null;
    if (!recordValid(record, key)) throw new ApprovalRecordUnavailable();
    return record;
  }
  private continuationEvidenceComplete(sessionId: string): boolean {
    return !this.incompleteEvidence && !this.unreadableSessions.has(sessionId);
  }
  private unavailable(key: string, value?: unknown): void {
    // Only a coherent v1 identity can limit the safety hold to one task. Opaque records
    // remain an unknown pending approval for automatic continuation, never an absence.
    const sessionId = isObject(value) && value.formatVersion === 1 && isObject(value.pending) && isObject(value.state)
      && identifier(value.pending.sessionId) && value.state.sessionId === value.pending.sessionId
      && value.state.requestId === value.pending.requestId && key === `${prefix}${value.pending.requestId}` ? value.pending.sessionId : null;
    if (sessionId) this.unreadableSessions.add(sessionId);
    else this.incompleteEvidence = true;
    remoteDiagnosticLog('remote.record.quarantined', { localSessionId: sessionId ?? undefined, lane: 'control', reason: 'RECORD_INVALID' }, 'warn');
  }
  private records(): RecordEntry[] {
    const result: RecordEntry[] = [];
    this.incompleteEvidence = false; this.unreadableSessions.clear();
    const accept = (key: string, value: unknown) => {
      if (recordValid(value, key)) result.push(value);
      else this.unavailable(key, value);
    };
    if (this.options.persistence.scanEntries) {
      let after: string | undefined;
      do {
        const page = this.options.persistence.scanEntries<unknown>(prefix, { after, limit: 50 });
        for (const row of page.rows) {
          if (row.state === 'valid') accept(row.key, row.value);
          else this.unavailable(row.key);
        }
        if (page.nextCursor === null) break;
        if (after !== undefined && page.nextCursor <= after) { this.incompleteEvidence = true; break; }
        after = page.nextCursor;
      } while (true);
    } else {
      // Compatibility for older persistence adapters. A failed bulk decode is unknown,
      // while database/transaction faults still propagate instead of becoming empty data.
      try { for (const row of this.options.persistence.entries<unknown>(prefix)) accept(row.key, row.value); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; this.unavailable(prefix); }
    }
    return result;
  }
  private runTransaction<T>(operation: () => T): T {
    try {
      return this.options.persistence.transaction(operation);
    } catch (error) {
      this.pendingRecords = null;
      throw error;
    }
  }
  private getPendingRecordMap(): Map<string, RecordEntry> {
    if (this.pendingRecords !== null) return this.pendingRecords;
    const next = new Map<string, RecordEntry>();
    for (const record of this.records()) {
      if (record.state.status === 'pending') next.set(record.pending.requestId, clone(record));
    }
    this.pendingRecords = next;
    return next;
  }
  private save(record: RecordEntry, increment: boolean): void {
    if (increment) record.state.approvalVersion = String(BigInt(record.state.approvalVersion) + 1n);
    this.options.persistence.put(`${prefix}${record.pending.requestId}`, record);
    if (this.pendingRecords !== null) {
      if (record.state.status === 'pending') this.pendingRecords.set(record.pending.requestId, clone(record));
      else this.pendingRecords.delete(record.pending.requestId);
    }
    this.options.emitState(record.pending.sessionId, clone(record.state));
  }
  private saveInbox(record: RecordEntry): void {
    const sub = record.submission;
    if (!sub || sub.source !== 'mobile') return;
    const key = `inbox:${sub.id}`;
    const entry = this.options.persistence.get<Record<string, any>>(key);
    if (!entry || entry.localSessionId !== record.pending.sessionId || entry.runId !== record.binding.runId) return;
    if (sub.applied === true) this.options.persistence.put(key, { ...entry, state: 'applied', result: { outcome: 'approval_applied' } });
    else if (sub.applied === false) this.options.persistence.put(key, { ...entry, state: 'rejected', result: { code: 47007, reason: 'APPROVAL_STALE', reasonDetail: 'NEVER_DISPATCHED', message: '审批已处理或未派发。', retryable: false, retryAfterMs: null } });
    else if (sub.dispatchedAt) this.options.persistence.put(key, { ...entry, state: 'unknown' });
  }
}
