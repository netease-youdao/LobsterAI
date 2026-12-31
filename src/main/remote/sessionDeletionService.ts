import { type RemoteOwner, RemoteRunStatus, type RemoteRunStatusValue } from '../../shared/remote/constants';
import { RemoteDeletion } from '../../shared/remote/deletions';
import { RemoteTelemetryEvent as TelemetryEvent } from '../../shared/remote/telemetry';
import type { CoworkStore } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { sameOwner } from './canonical';
import {
  classifyPersistedRunBinding,
  LegacyRunClassification,
  type PersistedGatewayRunBinding,
} from './legacyRunEvidence';
import { LocalDispatchOrigin, LocalDispatchPhase } from './remoteStore';
import { captureRemoteTelemetry } from './remoteTelemetry';
import { assertStopTarget, canRecoverDispatchedTurn, settleConfirmedStop } from './stopRecovery';

/** Shared local record deletion; remote authorization belongs to the deletion control lane. */
const CleanupPrefix = 'deletionCleanup:';
const terminal = new Set<RemoteRunStatusValue>([
  RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Cancelled, RemoteRunStatus.Interrupted,
]);
export class SessionDeletionService {
  private cleanupCursor = '';
  constructor(private readonly store: CoworkStore, private readonly runtime: CoworkRuntime,
    private readonly cleanup: (sessionId: string) => void, private readonly getOwner: () => RemoteOwner | null,
    private readonly getAccountEpoch?: () => string | number,
    private readonly reconcileSession?: (sessionId: string) => Promise<boolean>,
    private readonly requestMobileStop?: (sessionId: string) => Promise<boolean>) {
    const timer = setInterval(() => {
      try {
        const rows = this.store.remote.entries<{ sessionId: string }>(CleanupPrefix, this.cleanupCursor, 10);
        for (const row of rows) { this.cleanupCursor = row.key; this.finishCleanup(row.value.sessionId); }
        if (rows.length < 10) this.cleanupCursor = '';
      }
      catch { /* Store shutdown or local maintenance must not affect running tasks. */ }
    }, 30000);
    timer.unref?.();
  }

  async deleteLocal(sessionId: string): Promise<void> { await this.deleteLocalBatch([sessionId]); }

  private hasMobileDispatch(id: string, runId: string): boolean {
    const { remote } = this.store;
    const dispatch = remote.getDispatchSummary(id, runId);
    if (dispatch?.origin !== LocalDispatchOrigin.Mobile || dispatch.phase !== LocalDispatchPhase.Dispatching) return false;
    const binding = remote.get<PersistedGatewayRunBinding>(`gatewayRun:${id}`);
    return typeof binding?.runId === 'string'
      && classifyPersistedRunBinding(binding, runId, this.store.getSession(id, 0)?.claudeSessionId, true)
        === LegacyRunClassification.ActiveDshBinding
      && remote.matchesReturnedInputOrigin(id, runId, binding.runId, dispatch.origin);
  }

  async deleteLocalBatch(sessionIds: string[]): Promise<void> {
    const ids = [...new Set(sessionIds)], actor = this.getOwner();
    const accountEpoch = this.getAccountEpoch?.();
    const telemetry = captureRemoteTelemetry({ lane: 'control', operation_kind: 'deletion', remote_owner_id: actor?.userId, owner_scope_id: actor?.scopeKey });
    const targets = new Map(ids.map(id => {
      const readOnly = this.store.remote.assertHistoryReader(id, actor);
      return [id, {
        readOnly,
        guardVersion: readOnly ? null : this.store.remote.deletionGuard(id).version,
        runId: readOnly ? null : this.store.remote.run(id)?.runId ?? null,
      }];
    }));
    const assertCurrentTargets = (): void => {
      const currentActor = this.getOwner();
      if (accountEpoch !== this.getAccountEpoch?.()
        || (actor ? !sameOwner(actor, currentActor) : currentActor !== null)) throw new Error(t('sessionDeletionTargetChanged'));
      for (const [id, target] of targets) {
        const readOnly = this.store.remote.assertHistoryReader(id, currentActor);
        if (readOnly !== target.readOnly) throw new Error(t('sessionDeletionTargetChanged'));
        if (!readOnly && (this.store.remote.deletionGuard(id).version !== target.guardVersion
          || (this.store.remote.run(id)?.runId ?? null) !== target.runId)) throw new Error(t('sessionDeletionTargetChanged'));
      }
    };
    for (const sessionId of ids) {
      assertCurrentTargets();
      if (targets.get(sessionId)?.readOnly) {
        if (this.runtime.isSessionActive?.(sessionId) === true) {
          const confirmed = await this.runtime.cancelSessionConfirmed?.(sessionId);
          assertCurrentTargets();
          if (!confirmed) throw new Error(t('sessionDeletionStopUnconfirmed'));
        }
        continue;
      }
      let run = this.store.remote.run(sessionId);
      const bindingKindFor = (targetRun: typeof run) => targetRun
        ? classifyPersistedRunBinding(
          this.store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${sessionId}`),
          targetRun.runId,
        )
        : null;
      if (this.reconcileSession && run?.status === RemoteRunStatus.Reconciling
        && this.runtime.isSessionActive?.(sessionId) === false && this.store.remote.get(`runCommand:${sessionId}`) === null
        && bindingKindFor(run) === LegacyRunClassification.ActiveDshBinding) {
        await this.reconcileSession(sessionId).catch(() => false);
        assertCurrentTargets();
        run = this.store.remote.run(sessionId);
        if (run && !terminal.has(run.status) && this.store.remote.get<{ runId: string }>(`desktopStop:${sessionId}`)?.runId === run.runId) {
          throw new Error(t('sessionDeletionStopUnconfirmed'));
        }
      }
      if (this.runtime.isSessionActive?.(sessionId) === true || run && !terminal.has(run.status)) {
        const command = this.store.remote.get(`runCommand:${sessionId}`);
        // A pre-step cancellation can return the input to DSH. Persist the same
        // explicit stop as the phone before cancelling a verified mobile run.
        if (command !== null && this.requestMobileStop && run && !terminal.has(run.status) && this.hasMobileDispatch(sessionId, run.runId)) {
          const desktop = this.store.remote.get<{ runId: string; requestId: string }>(`desktopStop:${sessionId}`);
          const confirmed = desktop === null ? await this.requestMobileStop(sessionId)
            : desktop.runId === run.runId
              && desktop.requestId === this.store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${sessionId}`)?.runId
              && await this.runtime.stopDesktopSession?.(sessionId, assertCurrentTargets);
          assertCurrentTargets();
          const stopped = this.store.remote.run(sessionId);
          if (!confirmed || !stopped || !terminal.has(stopped.status) || this.runtime.isSessionActive(sessionId) !== false) {
            throw new Error(t('sessionDeletionStopUnconfirmed'));
          }
          continue;
        }
        const useDesktopStop = Boolean(
          this.runtime.stopDesktopSession
          && command === null
          && bindingKindFor(run) === LegacyRunClassification.ActiveDshBinding,
        );
        const confirmed = useDesktopStop
          ? await this.runtime.stopDesktopSession!(sessionId, assertCurrentTargets)
          : await this.runtime.cancelSessionConfirmed?.(sessionId);
        // A stop response must not mutate a replaced run or a later account generation.
        assertCurrentTargets();
        const currentRun = this.store.remote.run(sessionId);
        if (!confirmed || this.runtime.isSessionActive?.(sessionId) === true) {
          // A retired pre-DSH OpenClaw reconciling run cannot be queried or stopped on DSH.
          // When not active in this runtime, allow user-initiated deletion without forging a
          // synthetic Cancelled status on the historical run record.
          const bindingKind = bindingKindFor(currentRun);
          const retiredOpenClaw = Boolean(
            this.runtime.isSessionActive?.(sessionId) !== true
            && currentRun?.status === RemoteRunStatus.Reconciling
            && bindingKind === LegacyRunClassification.RetiredOpenClawBinding,
          );
          if (retiredOpenClaw) continue;
          if (
            this.reconcileSession
            && this.runtime.isSessionActive?.(sessionId) !== true
            && currentRun?.status === RemoteRunStatus.Reconciling
            && bindingKind === LegacyRunClassification.MissingGatewayBinding
            && this.store.remote.get(`runCommand:${sessionId}`) === null
          ) {
            await this.reconcileSession(sessionId).catch(() => false);
            assertCurrentTargets();
            const settledRun = this.store.remote.run(sessionId);
            if (this.runtime.isSessionActive?.(sessionId) !== true && (!settledRun || terminal.has(settledRun.status))) {
              continue;
            }
          }
          throw new Error(t('sessionDeletionStopUnconfirmed'));
        }
        if (currentRun && !terminal.has(currentRun.status)) this.store.remote.updateRun(sessionId, RemoteRunStatus.Cancelled);
      }
    }
    assertCurrentTargets();
    this.commit(ids);
    for (const localSessionId of ids) telemetry.emit(TelemetryEvent.SyncStage, { stage: 'local_commit', outcome: 'succeeded', local_session_id: localSessionId, origin: 'desktop' });
  }

  /** Stop-and-delete has its own short lease. Never persist it as a reusable phone stop. */
  async stopForRemoteDeletion(id: string, runId: string | null, checkPermit: () => void, checkIdentity: () => void): Promise<boolean> {
    const { remote } = this.store;
    const binding = remote.get<PersistedGatewayRunBinding>(`gatewayRun:${id}`);
    const dsh = !!runId && classifyPersistedRunBinding(binding, runId) === LegacyRunClassification.ActiveDshBinding;
    const check = () => {
      checkIdentity();
      checkPermit();
    };
    let targeted: string | undefined;
    const authorize = (requestId: string) => {
      check();
      if (!runId || !dsh || !canRecoverDispatchedTurn(remote, id, runId, requestId)) throw new Error('Deletion stop target changed');
      assertStopTarget(this.store, this.runtime, id, runId, requestId);
      targeted = requestId;
    };
    check();
    // The Host may already have admitted the prompt before the first running
    // event. Record this permit's stop before checking that exact native input.
    if (dsh && remote.run(id)?.status === RemoteRunStatus.Starting) remote.updateRun(id, RemoteRunStatus.Cancelling);
    let confirmed = await this.runtime.cancelSessionConfirmed?.(id, undefined, check, authorize);
    // A failed flush or a dropped receipt can be recovered within the original lease.
    // The adapter inspects the same request first, and never resends the prompt.
    if (!confirmed && dsh && remote.activeDecisionRun(id)?.runId === runId) {
      check();
      confirmed = await this.runtime.cancelSessionConfirmed?.(id, 5000, check, authorize);
    }
    checkIdentity();
    if (!confirmed || this.runtime.isSessionActive(id) !== false) return false;
    if (!runId || !remote.activeDecisionRun(id)) return true;
    return settleConfirmedStop(this.store, this.runtime, id, runId, () => targeted ? authorize(targeted) : checkIdentity(),
      () => {
        if (!targeted) return;
        // authorize just verified both intents against this deletion's target.
        remote.remove(`pendingRunStop:${id}`);
        remote.remove(`desktopStop:${id}`);
      });
  }

  deleteRemote(sessionId: string, owner: RemoteOwner, recordReceipt: () => void): void {
    this.store.remote.assertActor(sessionId, owner);
    this.commit([sessionId], recordReceipt);
  }

  private commit(sessionIds: string[], recordReceipt?: () => void): void {
    this.store.runSessionTransaction(() => {
      if (sessionIds.some(id => this.runtime.isSessionActive?.(id) === true)) throw new Error(t('sessionDeletionStopUnconfirmed'));
      recordReceipt?.();
      for (const sessionId of sessionIds) {
        this.store.deleteSession(sessionId);
        this.store.remote.put(`${CleanupPrefix}${sessionId}`, { sessionId });
      }
    });
    // Cleanup/notifications cannot roll back a committed deletion or lose its durable receipt.
    for (const sessionId of sessionIds) {
      try { if (this.store.remote.get(`${RemoteDeletion.Closed}${sessionId}`)) this.store.remote.clearProjectionHints(sessionId); }
      catch { /* Disposable scheduling hints cannot undo the committed deletion. */ }
      this.finishCleanup(sessionId);
    }
  }

  private finishCleanup(sessionId: string): void {
    // Retried cleanup records have no trusted owner after deletion; do not correlate them with the current account's session IDs.
    const telemetry = captureRemoteTelemetry({ lane: 'control', operation_kind: 'cleanup' });
    try { this.cleanup(sessionId); this.store.remote.remove(`${CleanupPrefix}${sessionId}`); }
    catch (error) { telemetry.emit(TelemetryEvent.SyncStage, { stage: 'cleanup', outcome: 'deferred', reason: 'LOCAL_IO_FAILED' }); console.warn('[SessionDeletion] Post-commit cleanup deferred', error); }
  }
}
