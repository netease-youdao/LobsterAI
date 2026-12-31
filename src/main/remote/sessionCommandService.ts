import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import { resolve } from 'path';

import { classifyErrorKey, CoworkErrorI18nKey } from '../../common/coworkErrorClassify';
import { AgentId, AgentOwnerKind } from '../../shared/agent/constants';
import { explicitAgentModelSelection } from '../../shared/agent/modelSelection';
import type { ApprovalDecisionOutcome, ApprovalState } from '../../shared/cowork/approval';
import { CoworkSessionStatusValue, desktopRequestId } from '../../shared/cowork/constants';
import { isPlanCommandPrompt } from '../../shared/cowork/planMode';
import { type DshRemoteTurnUnknownReason, parseDshPermissionPreset } from '../../shared/dshEngine/hostConstants';
import { modelPresetModelId, parseModelPresetId, parseModelPresetModelId } from '../../shared/modelPresets/constants';
import { OpenClawProviderId } from '../../shared/providers/constants';
import { parseModelThinkingLevel } from '../../shared/providers/modelThinking';
import { RemoteCommandKind, type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import { RemoteInputOperationPhase, RemoteInputReason } from '../../shared/remote/input';
import { type QuestionDecisionOutcome, RemoteQuestion } from '../../shared/remote/questions';
import { RemoteTelemetryEvent } from '../../shared/remote/telemetry';
import type { CoworkStore } from '../coworkStore';
import { lookupTranslation, t } from '../i18n';
import { type CoworkModelOperationProof, type CoworkModelProjection, type CoworkRuntime, CoworkRuntimeDiagnosticEvent, type CoworkSessionRecoverySnapshot, type PermissionRequest } from '../libs/agentEngine/types';
import { canConfirmIdleChildren } from '../libs/dsh/dshDesktopChildRecovery';
import { inLocalGoalCommand, isGoalCommandPrompt, preparingLocalGoalCommand } from '../libs/dsh/dshGoalPrompt';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnStatus } from '../libs/dsh/dshRemoteTurnEvidence';
import { type OwnershipOperationGate, ownershipOperationGate } from '../ownershipOperationGate';
import { payloadHash, sameOwner } from './canonical';
import { closingDesktopTurn } from './desktopFollowUp';
import { inputOperationKey, type InputPreparationService, type LocalPreparedInput, preparedThinkingLevel } from './inputPreparationService';
import { classifyPersistedRunBinding, LegacyRunClassification, type PersistedGatewayRunBinding } from './legacyRunEvidence';
import { RemoteAgentError, remoteAgentFailure } from './remoteAgentCatalog';
import { RemoteApprovalError } from './remoteApproval';
import type { InboxEntry, RemoteCommand } from './remoteBridge';
import { remoteDiagnostics } from './remoteDiagnostics';
import { inspectRemoteInputPath, remoteInputPathMatches } from './remoteInputFiles';
import { RemoteInputError, type RemoteModelCatalog } from './remoteModelCatalog';
import { remotePublicationAllowed,RemotePublicationKind } from './remotePublicationOrigins';
import { RemoteQuestionError } from './remoteQuestionService';
import { RemoteRunRecovery } from './remoteRunRecovery';
import { LocalDispatchOrigin, LocalDispatchPhase } from './remoteStore';
import { remoteDiagnosticLog, remoteLogMessage } from './remoteSyncLog';
import { captureRemoteTelemetry } from './remoteTelemetry';

interface ExecutionContext { owner: RemoteOwner | null; preparedSessionId?: string; runId?: string; commandId?: string; commandType?: string; stillPermitted?: () => boolean; assertAgentBinding?: () => void; refreshAgentVersions?: (agentIds: string[]) => void; verifyFilesBeforeDispatch?: () => Promise<void> }
const context = new AsyncLocalStorage<ExecutionContext>();
const inputPreparationProcessId = randomUUID();
export const currentRemoteExecution = (): ExecutionContext | undefined => context.getStore();
export const assertRemoteExecutionPermit = (): void => {
  const active = context.getStore();
  if (active?.stillPermitted && !active.stillPermitted()) throw new Error('Remote execution permit expired or was revoked');
  active?.assertAgentBinding?.();
};
/** Call in the same synchronous dispatch section immediately before the first engine send. */
export const markRemoteExecutionDispatched = (): void => {
  assertRemoteExecutionPermit();
  const active = context.getStore();
  if (active) {
    active.stillPermitted = undefined; active.assertAgentBinding = undefined;
    if (active.commandType === 'create_session' || active.commandType === 'send_message') captureRemoteTelemetry({ remoteOwnerId: active.owner?.userId, ownerScopeId: active.owner?.scopeKey }).emit(RemoteTelemetryEvent.Dispatch, {
      localSessionId: active.preparedSessionId, runId: active.runId, commandId: active.commandId, phase: 'attempted', origin: 'remote', persistOutcome: 'committed',
    });
    remoteDiagnosticLog('desktop.run.dispatched', { localSessionId: active.preparedSessionId, runId: active.runId, commandId: active.commandId, result: 'success' }, 'info');
  }
};
export { DSH_REMOTE_BINDING_VERSION } from '../libs/dsh/dshRemoteTurnEvidence';
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

/**
 * Stall thresholds for the ghost-run watchdog. A non-terminal run that exceeds its
 * threshold and has lost its gateway binding (or has no live in-memory turn) means
 * the remote engine is gone but the event-driven reconcile never fired. Settle it.
 */
const GHOST_RUN_STALL_MS = { reconciling: 30 * 60 * 1000, live: 60 * 60 * 1000 } as const;
const GHOST_RUN_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
interface InputFence extends CoworkModelProjection {
  schemaVersion?: number;
  preparedProcessId?: string;
  operationId: string;
  phase: string;
  target?: Parameters<CoworkRuntime['patchSession']>[1];
  proof?: CoworkModelOperationProof;
  beforeVersion?: string;
  gatewayBootId?: string;
  gatewayProcessPid?: number;
  remoteRunId?: string;
  syncTargetId?: string;
}

interface RecoverySnapshotDiagnostic {
  runId: string | null;
  snapshotStatus: string;
  hasActiveRun?: boolean;
  activity?: CoworkSessionRecoverySnapshot['activity'];
  unknownReason: DshRemoteTurnUnknownReason | null;
  foreignSourceKinds: string[] | null;
}



/** All local/mobile submissions pass this account fence and per-session control lane. */
// Only send localized, public descriptions. Provider errors can contain paths,
// request data or credentials that belong on the desktop.
function remoteRunFailureMessage(failure?: string): string {
  const key = failure && classifyErrorKey(failure);
  if (key === CoworkErrorI18nKey.NetworkError) return t('remoteModelConnectionInterrupted');
  if (key) {
    const message = lookupTranslation(key);
    if (message && !message.includes('{')) return message;
  }
  return t('remoteExecutionFailed');
}

export class SessionCommandService {
  readonly recovery: RemoteRunRecovery;
  private readonly submitting = new Set<string>();
  private readonly pendingFollowUps = new Map<string, AbortController>();
  private readonly telemetryAcceptedRuns = new Set<string>();
  private readonly configurationLane = new Map<string, string>();
  private readonly recovering = new Map<string, Promise<boolean>>();
  private readonly observedRuns = new Map<string, { runId: string; status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'reconciling'; error?: string; gatewayRunId?: string }>();
  private readonly lastRecoveryDiagnostics = new Map<string, RecoverySnapshotDiagnostic>();
  private ghostWatchdog: ReturnType<typeof setInterval> | null = null;

  private recordRecoveryDiagnostic(sessionId: string, entry: RecoverySnapshotDiagnostic): void {
    if (!this.lastRecoveryDiagnostics.has(sessionId) && this.lastRecoveryDiagnostics.size >= 128) {
      this.lastRecoveryDiagnostics.delete(this.lastRecoveryDiagnostics.keys().next().value!);
    }
    this.lastRecoveryDiagnostics.set(sessionId, entry);
  }

  private observeRun(sessionId: string, status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'reconciling', error?: string, gatewayRunId?: string): void {
    if (inLocalGoalCommand(sessionId)) return;
    try {
      const run = this.store.remote.run(sessionId);
      if (!run || terminal.has(run.status)) return;
      // A passive DSH terminal has no native request ID. A reserved desktop or mobile
      // run may already own this session before its gateway binding has been created.
      if (gatewayRunId === '' && !this.store.remote.isPassiveRun(sessionId, run.runId)) {
        // A catch-up event is only a hint. Never apply its unbound outcome to a desktop request.
        if ((run.status === RemoteRunStatus.WaitingLocal || run.status === RemoteRunStatus.Running)
          && !this.store.remote.get(`inputFence:${sessionId}`) && this.store.remote.get(`runCommand:${sessionId}`) === null
          && this.runtime.isSessionActive?.(sessionId) === false) {
          void this.reconcileSession(sessionId).catch(error => {
            console.warn('[SessionCommand] Deferred desktop turn recovery after external end', error);
          });
        }
        return;
      }
      const mapping = this.store.remote.get<{ runId: string; remoteRunId: string; gatewayBootId?: string }>(`gatewayRun:${sessionId}`);
      if (gatewayRunId) {
        if (mapping?.runId !== gatewayRunId || mapping.remoteRunId !== run.runId) return;
      } else if (mapping?.gatewayBootId === DSH_REMOTE_BINDING_VERSION) {
        // DSH may emit a late UI completion or stop for an earlier turn in this native session.
        return;
      }
      // Dropping a retry hint never releases the durable run lock or permits replay.
      if (!this.observedRuns.has(sessionId) && this.observedRuns.size >= 128) this.observedRuns.delete(this.observedRuns.keys().next().value!);
      let telemetry: ReturnType<typeof captureRemoteTelemetry> | null = null;
      try {
        const owner = this.store.remote.owner(sessionId);
        const commandId = this.store.remote.get<string>(`runCommand:${sessionId}`);
        if (owner) telemetry = captureRemoteTelemetry({ remoteOwnerId: owner.userId, ownerScopeId: owner.scopeKey,
          localSessionId: sessionId, runId: run.runId, commandId, origin: commandId ? 'remote' : 'unknown' });
      } catch { /* Diagnostics cannot prevent the observed run state from being saved. */ }
      this.observedRuns.set(sessionId, { runId: run.runId, status, error, gatewayRunId });
      this.store.remote.updateRun(sessionId, status, error);
      this.observedRuns.delete(sessionId);
      if (terminal.has(status)) this.lastRecoveryDiagnostics.delete(sessionId);
      if (run.status !== status) this.store.remote.afterCommit(() => telemetry?.emit(terminal.has(status) ? RemoteTelemetryEvent.Terminal : RemoteTelemetryEvent.OutcomeUnknown, {
        phase: 'terminal', businessStatus: status, persistOutcome: 'committed',
      }));
      if (!this.store.remote.db.inTransaction) remoteDiagnosticLog(terminal.has(status) ? 'desktop.run.terminal' : 'desktop.run.outcome_unknown',
        { localSessionId: sessionId, runId: run.runId, status, result: terminal.has(status) ? 'success' : 'unknown' }, 'info');
    } catch {
      // The unchanged core run still blocks another turn. Retry only this observed write, never engine work.
      remoteDiagnosticLog('desktop.run.outcome_unknown', { localSessionId: sessionId, reason: 'EXECUTION_UNKNOWN' }, 'warn');
    }
  }

  /** A bounded local-Gateway reconciliation, never an HTTP/WS remote-control prerequisite. */
  reconcileSession(sessionId: string): Promise<boolean> {
    const observed = this.observedRuns.get(sessionId);
    if (observed) {
      if (this.store.remote.run(sessionId)?.runId === observed.runId) this.observeRun(sessionId, observed.status, observed.error, observed.gatewayRunId);
      else this.observedRuns.delete(sessionId);
    }
    const existing = this.recovering.get(sessionId);
    if (existing) return existing;
    const operation = this.reconcileSessionOnce(sessionId)
      .then((settled) => {
        if (settled) this.lastRecoveryDiagnostics.delete(sessionId);
        return settled;
      })
      .finally(() => {
        if (this.recovering.get(sessionId) === operation) this.recovering.delete(sessionId);
      });
    this.recovering.set(sessionId, operation);
    return operation;
  }

  private async reconcileSessionOnce(sessionId: string): Promise<boolean> {
    const actor = this.getOwner();
    const generation = this.ownershipOptions.getGeneration?.();
    this.store.remote.assertActor(sessionId, actor);
    const fence = this.store.remote.get<InputFence>(`inputFence:${sessionId}`);
    const run = this.store.remote.run(sessionId);
    if (fence && !this.submitting.has(sessionId) && !this.configurationLane.has(sessionId) && this.clearPreparedInput(sessionId, fence.operationId)) {
      return !run || terminal.has(run.status);
    }
    // A completed desktop stream can request its next turn before the native receipt arrives.
    const session = !fence && (run?.status === RemoteRunStatus.Running || run?.status === RemoteRunStatus.WaitingLocal)
      ? this.store.getSession(sessionId, 0) : null;
    const confirmingCompletion = run?.status === RemoteRunStatus.Running && session?.status === CoworkSessionStatusValue.Completed;
    const confirmingStop = !!session && (run?.status === RemoteRunStatus.Running && session.status === CoworkSessionStatusValue.Idle
      || run?.status === RemoteRunStatus.WaitingLocal && !this.store.remote.pendingDecisionStatus(sessionId, run.runId))
      && this.store.remote.get<{ runId: string }>(`desktopStop:${sessionId}`)?.runId === run.runId;
    // After the live stream is lost, resolving a local question removes its blocker
    // but cannot establish that the original DSH request has finished.
    const recoveringDetached = !confirmingStop && !!session && (session.status === CoworkSessionStatusValue.Error || run?.status === RemoteRunStatus.WaitingLocal);
    if (!fence && run?.status !== RemoteRunStatus.Reconciling && !confirmingCompletion && !confirmingStop && !recoveringDetached) {
      return !run || terminal.has(run.status);
    }
    if (this.submitting.has(sessionId) || this.configurationLane.has(sessionId)) return false;
    if (fence?.gatewayBootId === DSH_REMOTE_BINDING_VERSION
      ? !this.runtime.queryModelOperation
      : !this.runtime.querySessionRecovery && !this.runtime.querySessionIdle) return false;
    const mapping = this.store.remote.get<{ runId: string; remoteRunId: string; gatewayBootId?: string; sessionKey?: string; localSteerIds?: string[] }>(`gatewayRun:${sessionId}`);
    const gatewayRunId = mapping?.remoteRunId === run?.runId ? mapping?.runId : undefined;
    const isDsh = mapping?.gatewayBootId === DSH_REMOTE_BINDING_VERSION;
    if ((confirmingCompletion || confirmingStop) && (!isDsh || !gatewayRunId)) return false;
    const inactiveDesktop = () => !!run && !!gatewayRunId && isDsh
      && this.runtime.isSessionActive?.(sessionId) === false
      && !this.runtime.getPendingQuestions?.().some(item => item.sessionId === sessionId)
      && !this.runtime.listPendingPermissions?.().some(item => item.sessionId === sessionId)
      && this.store.remote.get(`desktopStop:${sessionId}`) === null
      && classifyPersistedRunBinding(mapping, run.runId, this.store.getSession(sessionId, 0)?.claudeSessionId, true)
        === LegacyRunClassification.ActiveDshBinding;
    const canRecoverDetached = () => !!run && inactiveDesktop()
      && this.store.remote.get(`runCommand:${sessionId}`) === null
      && !this.store.remote.isPassiveRun(sessionId, run.runId)
      && this.store.remote.get(`pendingRunStop:${sessionId}`) === null
      && !this.store.remote.pendingDecisionStatus(sessionId, run.runId);
    if (recoveringDetached && !canRecoverDetached()) return false;
    const lane = randomUUID(); this.configurationLane.set(sessionId, lane);
    const assertCurrent = (): void => {
      if (generation !== this.ownershipOptions.getGeneration?.() || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)
        || this.store.remote.run(sessionId)?.runId !== run?.runId || payloadHash(this.store.remote.get(`gatewayRun:${sessionId}`)) !== payloadHash(mapping)) {
        throw new Error('Recovery authority changed');
      }
      this.store.remote.assertActor(sessionId, actor);
    };
    const assertQueryCurrent = (): void => {
      assertCurrent();
      if (recoveringDetached && (!canRecoverDetached() || this.store.remote.run(sessionId)?.statusVersion !== run?.statusVersion)) {
        throw new Error('Detached turn changed during recovery');
      }
      if (this.configurationLane.get(sessionId) !== lane ||
        this.store.remote.get<InputFence>(`inputFence:${sessionId}`)?.operationId !== fence?.operationId) throw new Error('Recovery attempt expired');
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let changed = false;
    try {
      if (fence?.gatewayBootId === DSH_REMOTE_BINDING_VERSION) {
        if (!fence.proof || !fence.target || !this.runtime.queryModelOperation || this.runtime.isSessionActive?.(sessionId)) return false;
        const confirmNotReceived = fence.schemaVersion === 2 && fence.phase === RemoteInputOperationPhase.Dispatched
          && !!fence.preparedProcessId && fence.preparedProcessId !== inputPreparationProcessId
          && !fence.syncTargetId && !fence.remoteRunId && !mapping && (!run || terminal.has(run.status))
          && this.store.remote.get(`runCommand:${sessionId}`) === null;
        const matched = await this.runtime.queryModelOperation(sessionId, fence.operationId, fence.proof, confirmNotReceived).catch(() => false);
        if (!matched || generation !== this.ownershipOptions.getGeneration?.()
          || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)
          || this.store.remote.run(sessionId)?.runId !== run?.runId
          || payloadHash(this.store.remote.get(`gatewayRun:${sessionId}`)) !== payloadHash(mapping)
          || this.store.remote.get<InputFence>(`inputFence:${sessionId}`)?.operationId !== fence.operationId) return false;
        const target = fence.target;
        this.store.runSessionTransaction(() => {
          assertQueryCurrent();
          if (payloadHash(this.store.remote.get(`inputFence:${sessionId}`)) !== payloadHash(fence)
            || this.runtime.isSessionActive?.(sessionId)) throw new Error('Model recovery authority changed');
          if (matched === RemoteInputOperationPhase.KnownNotApplied) {
            this.store.remote.put(inputOperationKey(fence.operationId, fence.syncTargetId), { phase: matched });
            this.store.remote.remove(`inputFence:${sessionId}`);
            if (!mapping && run && !terminal.has(run.status) && run.runId === fence.remoteRunId
              && this.store.remote.get(`runCommand:${sessionId}`) === fence.operationId) this.store.remote.updateRun(sessionId, 'interrupted');
            return;
          }
          this.store.updateSession(sessionId, {
            ...(target.model !== undefined ? { modelOverride: target.model ?? '',
              ...(fence.modelPresetId !== undefined ? { modelPresetId: fence.modelPresetId }
                : this.store.getSession(sessionId, 0)?.modelOverride !== target.model ? { modelPresetId: null } : {}) } : {}),
            ...(typeof matched === 'object' && matched.reasoningFallback ? { thinkingLevel: '' }
              : target.thinkingLevel !== undefined ? { thinkingLevel: parseModelThinkingLevel(target.thinkingLevel) || '' } : {}),
            ...(fence.contextWindowOverride !== undefined ? { contextWindowOverride: fence.contextWindowOverride,
              contextWindowOwnerKey: fence.contextWindowOwnerKey ?? null } : {}),
          }, { touchUpdatedAt: false });
          if (!fence.syncTargetId || fence.syncTargetId === this.input?.getTargetId?.()) this.recordCurrentInputModel(sessionId);
          this.store.remote.put(inputOperationKey(fence.operationId, fence.syncTargetId), { phase: 'reconciled',
            ...(fence.beforeVersion ? { beforeVersion: fence.beforeVersion } : {}), afterVersion: this.store.remote.inputVersion(sessionId) });
          this.store.remote.remove(`inputFence:${sessionId}`);
          if (!mapping && run && !terminal.has(run.status) && run.runId === fence.remoteRunId
            && this.store.remote.get(`runCommand:${sessionId}`) === fence.operationId) this.store.remote.updateRun(sessionId, 'interrupted');
        });
        try { this.ownershipOptions.onRecovered?.(sessionId); } catch { /* UI notification follows commit. */ }
        const current = this.store.remote.run(sessionId);
        return !current || terminal.has(current.status);
      }
      // Tier 1: Settle a prior-boot desktop reservation that provably never crossed beforeDispatch.
      if (!fence && run?.status === RemoteRunStatus.Reconciling && !gatewayRunId && this.runtime.isSessionActive?.(sessionId) !== true) {
        let settledPriorPrepared = false;
        this.store.runSessionTransaction(() => {
          assertQueryCurrent();
          if (this.runtime.isSessionActive?.(sessionId) === true) return;
          settledPriorPrepared = this.store.remote.settlePriorUndispatchedLocalRun(sessionId, run.runId);
          if (settledPriorPrepared) {
            this.store.finalizeStreamingMessages?.(sessionId);
            if (this.store.getSession(sessionId, 0)?.status === CoworkSessionStatusValue.Running) {
              this.store.updateSession(sessionId, { status: CoworkSessionStatusValue.Idle }, { touchUpdatedAt: false });
            }
          }
        });
        if (settledPriorPrepared) {
          remoteLogMessage('info', '[SessionCommand] Settled prior-boot undispatched desktop run', {
            sessionId,
            runId: run.runId,
          });
          remoteDiagnosticLog('desktop.run.terminal', {
            localSessionId: sessionId,
            runId: run.runId,
            status: RemoteRunStatus.Interrupted,
            result: 'success',
          }, 'info');
          try { this.ownershipOptions.onRecovered?.(sessionId); } catch { /* UI notification follows commit. */ }
          return true;
        }
      }
      // The desktop already consumed the completed stream. Only DSH recovery needs transcript replay.
      let queryFailed = false;
      let timedOut = false;
      const snapshot = this.runtime.querySessionRecovery
        ? await Promise.race([
          (isDsh && !confirmingCompletion
            ? this.runtime.querySessionRecovery(sessionId, gatewayRunId, fence?.gatewayProcessPid, assertQueryCurrent)
            : this.runtime.querySessionRecovery(sessionId, gatewayRunId, fence?.gatewayProcessPid)).catch((): null => {
            queryFailed = true;
            return null;
          }),
          new Promise<null>(resolve => {
            timeout = setTimeout(() => {
              timedOut = true;
              resolve(null);
            }, 4500);
          }),
        ])
        : null;
      if (timeout) {
        clearTimeout(timeout);
        timeout = undefined;
      }
      if (!snapshot) {
        // A joined desktop stop settles the original run in its own transaction.
        if (!fence && isDsh && run && gatewayRunId) {
          const current = this.store.remote.run(sessionId);
          if (current?.runId === run.runId && terminal.has(current.status)) {
            try { assertQueryCurrent(); } catch { return false; }
            try { this.ownershipOptions.onRecovered?.(sessionId); } catch { /* Already committed. */ }
            return true;
          }
        }
        // Retired OpenClaw local model-switch fences have no tool side effects and cannot be queried on DSH.
        if (fence && this.runtime.queryModelOperation && fence.gatewayBootId !== DSH_REMOTE_BINDING_VERSION
          && !fence.proof && !fence.syncTargetId && !fence.remoteRunId
          && (!run || terminal.has(run.status)) && !this.runtime.isSessionActive?.(sessionId)) {
          if (generation !== this.ownershipOptions.getGeneration?.()
            || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)) return false;
          this.store.remote.assertActor(sessionId, actor);
          this.store.runSessionTransaction(() => {
            assertQueryCurrent();
            if (payloadHash(this.store.remote.get(`inputFence:${sessionId}`)) !== payloadHash(fence)
              || this.runtime.isSessionActive?.(sessionId)) throw new Error('Legacy fence authority changed');
            if (fence.operationId) {
              this.store.remote.put(inputOperationKey(fence.operationId, fence.syncTargetId), {
                phase: 'reconciled', afterVersion: this.store.remote.inputVersion(sessionId),
              });
            }
            this.store.remote.remove(`inputFence:${sessionId}`);
            changed = true;
          });
          remoteDiagnostics.record('fence.released');
          try { this.ownershipOptions.onRecovered?.(sessionId); } catch { /* UI notification follows commit. */ }
          const current = this.store.remote.run(sessionId);
          return !this.store.remote.get(`inputFence:${sessionId}`) && (!current || terminal.has(current.status));
        }
        const sessionNativeId = this.store.getSession(sessionId, 0)?.claudeSessionId;
        const bindingKind = run
          ? classifyPersistedRunBinding(
            mapping as PersistedGatewayRunBinding | null,
            run.runId,
            sessionNativeId,
            typeof sessionNativeId === 'string',
          )
          : null;
        // Tier 2: Settle a non-mobile unbound reconciling run once the DSH Host proves the native session is idle.
        if (
          !fence
          && run?.status === RemoteRunStatus.Reconciling
          && bindingKind === LegacyRunClassification.MissingGatewayBinding
          && this.runtime.querySessionIdle
          && this.runtime.isSessionActive?.(sessionId) !== true
          && this.store.remote.get(`runCommand:${sessionId}`) === null
          && this.store.remote.get(`pendingRunStop:${sessionId}`) === null
          && this.store.remote.get(`desktopStop:${sessionId}`) === null
          && this.store.remote.hasCompleteExecutionHistory()
        ) {
          const isPriorBoot = this.store.remote.isPriorBootRun(sessionId, run.runId);
          let idleQueryFailed = false;
          let idleTimedOut = false;
          const idleProof = await Promise.race([
            this.runtime.querySessionIdle(sessionId, { allowOrphanedOpenTurn: isPriorBoot }, assertQueryCurrent).catch((): null => {
              idleQueryFailed = true;
              return null;
            }),
            new Promise<null>(resolve => {
              timeout = setTimeout(() => {
                idleTimedOut = true;
                resolve(null);
              }, 4500);
            }),
          ]);
          if (timeout) {
            clearTimeout(timeout);
            timeout = undefined;
          }
          if (idleProof?.idle === true) {
            if (generation !== this.ownershipOptions.getGeneration?.()
              || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)) return false;
            this.store.remote.assertActor(sessionId, actor);
            if (
              this.runtime.isSessionActive?.(sessionId) !== true
              && payloadHash(this.store.remote.run(sessionId)) === payloadHash(run)
              && payloadHash(this.store.remote.get(`gatewayRun:${sessionId}`)) === payloadHash(mapping)
              && this.store.remote.get(`inputFence:${sessionId}`) === null
              && this.store.remote.get(`runCommand:${sessionId}`) === null
              && this.store.remote.get(`pendingRunStop:${sessionId}`) === null
              && this.store.remote.get(`desktopStop:${sessionId}`) === null
            ) {
              this.store.runSessionTransaction(() => {
                assertQueryCurrent();
                const latestNativeId = this.store.getSession(sessionId, 0)?.claudeSessionId;
                const latestBindingKind = classifyPersistedRunBinding(
                  this.store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${sessionId}`),
                  run.runId,
                  latestNativeId,
                  typeof latestNativeId === 'string',
                );
                if (
                  this.runtime.isSessionActive?.(sessionId) === true
                  || payloadHash(this.store.remote.run(sessionId)) !== payloadHash(run)
                  || latestBindingKind !== LegacyRunClassification.MissingGatewayBinding
                  || this.store.remote.get(`inputFence:${sessionId}`) !== null
                  || this.store.remote.get(`runCommand:${sessionId}`) !== null
                  || this.store.remote.get(`pendingRunStop:${sessionId}`) !== null
                  || this.store.remote.get(`desktopStop:${sessionId}`) !== null
                ) {
                  throw new Error('Recovery authority changed');
                }
                this.store.remote.updateRun(sessionId, RemoteRunStatus.Interrupted);
                this.store.finalizeStreamingMessages?.(sessionId);
                if (this.store.getSession(sessionId, 0)?.status === CoworkSessionStatusValue.Running) {
                  this.store.updateSession(sessionId, { status: CoworkSessionStatusValue.Idle }, { touchUpdatedAt: false });
                }
                changed = true;
              });
              if (changed) {
                remoteLogMessage('info', '[SessionCommand] Settled unbound reconciling run via host idle proof', {
                  sessionId,
                  runId: run.runId,
                  reason: idleProof.reason ?? null,
                  lastTurnEndAt: idleProof.lastTurnEndAt ?? null,
                  isPriorBoot,
                });
                remoteDiagnosticLog('desktop.run.terminal', {
                  localSessionId: sessionId,
                  runId: run.runId,
                  status: RemoteRunStatus.Interrupted,
                  result: 'success',
                }, 'info');
                try { this.ownershipOptions.onRecovered?.(sessionId); } catch { /* UI notification follows commit. */ }
                return true;
              }
            }
          } else {
            remoteLogMessage('debug', '[SessionCommand] Unbound reconciling run not proven idle', {
              sessionId,
              runId: run.runId,
              reason: idleProof?.reason ?? null,
              lastTurnEndAt: idleProof?.lastTurnEndAt ?? null,
              isPriorBoot,
              idleQueryFailed,
              idleTimedOut,
            });
          }
        }
        this.lastRecoveryDiagnostics.delete(sessionId);
        remoteLogMessage('debug', '[SessionCommand] Recovery query returned no snapshot', {
          sessionId,
          runId: run?.runId ?? null,
          runStatus: run?.status ?? null,
          bindingKind,
          hasInputFence: Boolean(fence),
          queryFailed,
          timedOut,
        });
        return false;
      }
      if (generation !== this.ownershipOptions.getGeneration?.()
        || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)) return false;
      this.store.remote.assertActor(sessionId, actor);
      if (payloadHash(this.store.remote.run(sessionId)) !== payloadHash(run)
        || payloadHash(this.store.remote.get(`gatewayRun:${sessionId}`)) !== payloadHash(mapping)
        || this.store.remote.get<InputFence>(`inputFence:${sessionId}`)?.operationId !== fence?.operationId) return false;
      const locallyActive = this.runtime.isSessionActive?.(sessionId) === true;
      if (fence && !locallyActive && snapshot.hasActiveRun === false && snapshot.configuration) {
        const config = snapshot.configuration;
        const oldWriterStopped = Boolean(!isDsh && snapshot.gatewayBootId !== DSH_REMOTE_BINDING_VERSION
          && fence.gatewayProcessPid && snapshot.previousWriterStopped === true);
        if (oldWriterStopped) {
          this.store.runSessionTransaction(() => {
            this.store.updateSession(sessionId, { modelOverride: config.modelOverride,
              ...(this.store.getSession(sessionId, 0)?.modelOverride !== config.modelOverride ? { modelPresetId: null } : {}),
              thinkingLevel: parseModelThinkingLevel(config.thinkingLevel) || '' }, { touchUpdatedAt: false });
            this.store.remote.inputVersion(sessionId); this.recordCurrentInputModel(sessionId);
            this.store.remote.put(inputOperationKey(fence.operationId, fence.syncTargetId), { phase: 'reconciled', afterVersion: this.store.remote.inputVersion(sessionId) });
            this.store.remote.remove(`inputFence:${sessionId}`);
            changed = true;
            // This durable marker precedes dispatch and is removed before any engine send.
            if (!mapping && run?.status === 'reconciling' && fence.remoteRunId === run.runId
              && this.store.remote.get(`runCommand:${sessionId}`) === fence.operationId) this.store.remote.updateRun(sessionId, 'interrupted');
          });
        }
      }
      const confirmedCompletion = (terminal.has(snapshot.status) || snapshot.idleChildrenConfirmed === true)
        && (confirmingCompletion || recoveringDetached);
      if (run && gatewayRunId && snapshot.runId === gatewayRunId
        && (!isDsh || snapshot.gatewayBootId === DSH_REMOTE_BINDING_VERSION && snapshot.sessionKey === mapping?.sessionKey)
        && (run.status === RemoteRunStatus.Reconciling || confirmedCompletion)) {
        if (snapshot.status === RemoteRunStatus.Running) {
          // The stop worker owns cancellation. A late observation must not turn it back into a live run.
          const stopping = () => this.store.remote.get<{ runId: string }>(`desktopStop:${sessionId}`)?.runId === run.runId;
          if (!stopping()) {
            const observing = await (isDsh ? this.runtime.restoreSessionObservation?.(sessionId, run.runId, snapshot, assertCurrent)
              : this.runtime.restoreSessionObservation?.(sessionId, run.runId, snapshot));
            if (observing && !stopping() && payloadHash(this.store.remote.run(sessionId)) === payloadHash(run)) {
              assertQueryCurrent();
              this.store.remote.updateRun(sessionId, RemoteRunStatus.Running);
            }
          }
        } else if (snapshot.hasActiveRun === false && (terminal.has(snapshot.status) || snapshot.idleChildrenConfirmed)) {
          const idleChildren = snapshot.idleChildrenConfirmed === true;
          const canSettleChildren = () => !fence && (run.status === RemoteRunStatus.Reconciling || run.status === RemoteRunStatus.WaitingLocal
            || confirmingCompletion && this.store.getSession(sessionId, 0)?.status === CoworkSessionStatusValue.Completed)
            && snapshot.status === DshRemoteTurnStatus.Unknown && inactiveDesktop()
            && canConfirmIdleChildren(this.store.remote, sessionId, run.runId, gatewayRunId, this.ownershipOptions.recoveryTarget?.() ?? null, confirmingCompletion);
          if (idleChildren && locallyActive) return false;
          const terminalStatus = idleChildren ? RemoteRunStatus.Interrupted : snapshot.status as 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
          if (locallyActive && run.status === RemoteRunStatus.Reconciling && this.runtime.reconcileTerminalActiveTurn) {
            const released = await this.runtime.reconcileTerminalActiveTurn(
              sessionId,
              gatewayRunId,
              terminalStatus,
              () => {
                assertQueryCurrent();
                if (payloadHash(this.store.remote.run(sessionId)) !== payloadHash(run)) {
                  throw new Error('Recovery run state changed');
                }
              },
            );
            if (released) {
              changed = true;
            }
          }
          if (!changed && !locallyActive && this.runtime.isSessionActive?.(sessionId) !== true) {
            try {
              assertQueryCurrent();
            } catch {
              return false;
            }
            if (payloadHash(this.store.remote.run(sessionId)) === payloadHash(run)) {
              this.store.runSessionTransaction(() => {
                if (idleChildren) {
                  assertQueryCurrent();
                  if (!canSettleChildren()) return;
                  this.store.remote.remove(`pendingRunStop:${sessionId}`);
                }
                this.store.remote.updateRun(sessionId, terminalStatus);
                this.store.finalizeStreamingMessages?.(sessionId);
                this.store.updateSession(sessionId, { status: terminalStatus === 'succeeded' ? 'completed' : terminalStatus === 'failed' ? 'error' : 'idle' }, { touchUpdatedAt: false });
                changed = true;
              });
            }
          }
        }
      }
      if (changed) {
        try { this.ownershipOptions.onRecovered?.(sessionId); } catch { /* UI notification cannot undo confirmed local state. */ }
      }
      const current = this.store.remote.run(sessionId);
      const settled = !this.store.remote.get(`inputFence:${sessionId}`) && (!current || terminal.has(current.status));
      if (changed && snapshot.idleChildrenConfirmed && current?.status === RemoteRunStatus.Interrupted) {
        remoteLogMessage('info', '[SessionCommand] Recovered desktop session after child inactivity check', {
          sessionId, runId: current.runId, snapshotUnknownReason: snapshot.unknownReason,
          snapshotForeignSourceKinds: snapshot.foreignSourceKinds, runStatus: current.status,
        });
      }
      if (!settled) {
        const foreignSourceKinds = snapshot.foreignSourceKinds?.length ? [...snapshot.foreignSourceKinds] : null;
        this.recordRecoveryDiagnostic(sessionId, {
          runId: current?.runId ?? null,
          snapshotStatus: snapshot.status,
          hasActiveRun: snapshot.hasActiveRun,
          activity: snapshot.activity,
          unknownReason: snapshot.unknownReason ?? null,
          foreignSourceKinds,
        });
        remoteLogMessage('debug', '[SessionCommand] Recovery snapshot remained unsettled', {
          sessionId,
          runId: current?.runId ?? null,
          runStatus: current?.status ?? null,
          snapshotStatus: snapshot.status,
          snapshotHasActiveRun: snapshot.hasActiveRun ?? null,
          snapshotActivity: snapshot.activity ?? null,
          snapshotUnknownReason: snapshot.unknownReason ?? null,
          snapshotForeignSourceKinds: foreignSourceKinds,
          idleChildrenConfirmed: snapshot.idleChildrenConfirmed === true,
          gatewayRunIdMatched: Boolean(gatewayRunId && snapshot.runId === gatewayRunId),
          localSteerCount: Array.isArray(mapping?.localSteerIds) ? mapping.localSteerIds.length : 0,
          hasInputFence: Boolean(this.store.remote.get(`inputFence:${sessionId}`)),
        });
      }
      return settled;
    } finally {
      if (timeout) clearTimeout(timeout);
      if (this.configurationLane.get(sessionId) === lane) this.configurationLane.delete(sessionId);
    }
  }

  private recoveryBlockedMessage(sessionId: string, action: 'submit' | 'patchConfiguration'): string {
    const fence = this.store.remote.get<InputFence>(`inputFence:${sessionId}`);
    const run = this.store.remote.run(sessionId);
    const mapping = this.store.remote.get<{ gatewayBootId?: string; remoteRunId?: string; localSteerIds?: string[] }>(`gatewayRun:${sessionId}`);
    const sessionNativeId = this.store.getSession(sessionId, 0)?.claudeSessionId;
    const bindingKind = run
      ? classifyPersistedRunBinding(
        mapping as PersistedGatewayRunBinding | null,
        run.runId,
        sessionNativeId,
        typeof sessionNativeId === 'string',
      )
      : null;
    const dispatch = run ? this.store.remote.getDispatchSummary(sessionId, run.runId) : null;
    const diagnostic = this.lastRecoveryDiagnostics.get(sessionId);
    const matchedDiagnostic = diagnostic && diagnostic.runId === (run?.runId ?? null) ? diagnostic : null;
    console.warn('[SessionCommand] Blocked by pending recovery', {
      sessionId,
      action,
      hasInputFence: Boolean(fence),
      fenceBootId: fence?.gatewayBootId ?? null,
      fencePhase: fence?.phase ?? null,
      hasSyncTarget: Boolean(fence?.syncTargetId || fence?.remoteRunId),
      runId: run?.runId ?? null,
      runStatus: run?.status ?? null,
      runStartedAt: run?.startedAt ?? null,
      gatewayBootId: mapping?.gatewayBootId ?? null,
      bindingKind,
      localSteerCount: Array.isArray(mapping?.localSteerIds) ? mapping.localSteerIds.length : 0,
      hasRunCommand: this.store.remote.get(`runCommand:${sessionId}`) !== null,
      dispatchOrigin: dispatch?.origin ?? null,
      dispatchPhase: dispatch?.phase ?? null,
      snapshotStatus: matchedDiagnostic?.snapshotStatus ?? null,
      snapshotHasActiveRun: matchedDiagnostic?.hasActiveRun ?? null,
      snapshotActivity: matchedDiagnostic?.activity ?? null,
      snapshotUnknownReason: matchedDiagnostic?.unknownReason ?? null,
      snapshotForeignSourceKinds: matchedDiagnostic?.foreignSourceKinds ?? null,
    });
    if (fence) return t('remoteSessionRecoveryRequired');
    if (action === 'submit' && matchedDiagnostic?.hasActiveRun && terminal.has(matchedDiagnostic.snapshotStatus)) return t('remoteTurnStillActive');
    return t('remoteTurnRecoveryRequired');
  }

  /** Only a new-format fence written before the real dispatch boundary proves no RPC was sent. */
  private clearPreparedInput(sessionId: string, operationId: string, expected?: { syncTargetId: string | undefined }): boolean {
    const fence = this.store.remote.get<InputFence>(`inputFence:${sessionId}`);
    if (fence?.operationId !== operationId || fence.schemaVersion !== 2
      || expected && fence.syncTargetId !== expected.syncTargetId
      || fence.phase !== RemoteInputOperationPhase.Prepared || fence.gatewayProcessPid
      || fence.preparedProcessId !== inputPreparationProcessId) return false;
    this.store.remote.transaction(() => {
      this.store.remote.put(inputOperationKey(operationId, fence.syncTargetId), { phase: RemoteInputOperationPhase.KnownNotApplied });
      this.store.remote.remove(`inputFence:${sessionId}`);
    });
    remoteDiagnostics.record('fence.released');
    return true;
  }

  private input: { preparations: InputPreparationService; models: RemoteModelCatalog; getDefaultModel?(): string; getDeviceId(): string | undefined; getTargetId?(): string | null } | null = null;
  configureInput(input: NonNullable<SessionCommandService['input']>): void { this.input = input; }
  recordCurrentInputModel(sessionId: string): Record<string, unknown> | null {
    const actor = this.getOwner(); const deviceId = this.input?.getDeviceId();
    if (!actor || !deviceId || !sameOwner(this.store.remote.owner(sessionId), actor)) return null;
    try {
      const session = this.store.getSession(sessionId, 0);
      if (!session) return null;
      const agent = this.store.getAgent(session.agentId);
      const runtimeRef = session.modelOverride || explicitAgentModelSelection(agent)?.model || this.input?.getDefaultModel?.() || '';
      const physical = this.input!.models.resolveRuntime(actor, deviceId, runtimeRef).item;
      const presetId = parseModelPresetId(session.modelPresetId);
      const item = presetId ? this.input!.models.resolveRuntime(actor, deviceId, `${OpenClawProviderId.LobsteraiServer}/${modelPresetModelId(presetId)}`).item : physical;
      const actualThinking = session.thinkingLevel || physical.thinking?.default || null;
      const thinkingLevel = presetId ? actualThinking && item.thinking.options.includes(actualThinking) && physical.thinking.options.includes(actualThinking) ? actualThinking : null : session.thinkingLevel && (item.thinking?.options?.includes(session.thinkingLevel) ?? true) ? session.thinkingLevel : null;
      const summary = { modelRef: item.modelRef, version: item.version, source: item.source, displayName: item.displayName,
        providerLabel: item.providerLabel, thinkingLevel };
      this.store.remote.setInputModel(sessionId, summary); return summary;
    } catch { return null; }
  }
  private preparedInput(command: RemoteCommand, owner: RemoteOwner): LocalPreparedInput | null {
    if (command.request.inputSchemaVersion !== 2) return null;
    if (!this.input) throw new RemoteInputError(RemoteInputReason.Invalid);
    const prepared = this.input.preparations.read(command.request.payload.inputPreparationId, owner, this.input.getDeviceId() || '');
    if (prepared.inputDigest !== command.request.payload.inputDigest || payloadHash(command.request.payload.resolvedInput) !== prepared.inputDigest) throw new RemoteInputError(RemoteInputReason.Stale);
    return prepared;
  }
  private inputModel(prepared: LocalPreparedInput): Record<string, unknown> {
    const item = this.input!.models.resolve(prepared.owner, prepared.deviceId, prepared.resolvedInput.model.modelRef, prepared.resolvedInput.model.version).item;
    return { modelRef: item.modelRef, version: item.version, source: item.source, displayName: item.displayName, providerLabel: item.providerLabel,
      thinkingLevel: prepared.resolvedInput.options.thinkingLevel || null };
  }
  async reconcileLocalMode(sessionId: string): Promise<void> {
    const checkAccess = () => this.store.remote.assertActor(sessionId, this.getOwner());
    checkAccess();
    // Re-read the original journal before a mode change in a completed
    // desktop session. Never release a run solely on its visible UI status.
    const closing = closingDesktopTurn(this.store, this.runtime, sessionId);
    if (closing) await closing.wait(new AbortController().signal, () => this.reconcileSession(sessionId), checkAccess);
  }

  assertLocalGoalAvailable(sessionId: string, allowRunning = false): void {
    this.store.remote.assertNoDeletionEffect(sessionId);
    if (this.submitting.has(sessionId) || this.configurationLane.has(sessionId)
      || preparingLocalGoalCommand(sessionId) && !inLocalGoalCommand(sessionId) && !this.runtime.isSessionActive?.(sessionId)
      || this.store.remote.get(`inputFence:${sessionId}`)) {
      throw new Error(t('coworkSessionCommandBusy'));
    }
    const run = this.store.remote.activeDecisionRun(sessionId);
    if (!run) return;
    // A switch or status command may share a live, locally dispatched DSH
    // turn. It must never take over remote, passive or recovering work.
    const dispatch = allowRunning && run.status === RemoteRunStatus.Running
      ? this.store.remote.getDispatchSummary(sessionId, run.runId) : null;
    if (dispatch?.origin !== LocalDispatchOrigin.Local || dispatch.phase !== LocalDispatchPhase.Dispatching
      || dispatch.isPriorBoot || !this.runtime.isSessionActive?.(sessionId)
      || this.store.remote.get(`runCommand:${sessionId}`) !== null
      || this.store.remote.get(`desktopStop:${sessionId}`) !== null
      || this.store.remote.get(`pendingRunStop:${sessionId}`) !== null
      || classifyPersistedRunBinding(this.store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${sessionId}`),
        run.runId, this.store.getSession(sessionId, 0)?.claudeSessionId, true) !== LegacyRunClassification.ActiveDshBinding) {
      throw new Error(t('coworkSessionCommandBusy'));
    }
  }
  async patchConfiguration(sessionId: string, patch: Parameters<CoworkRuntime['patchSession']>[1],
    projection?: CoworkModelProjection): Promise<any> {
    const actor = this.getOwner();
    const generation = this.ownershipOptions.getGeneration?.();
    this.store.remote.assertActor(sessionId, actor);
    await this.reconcileSession(sessionId);
    if (generation !== this.ownershipOptions.getGeneration?.() || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)) throw new RemoteInputError(RemoteInputReason.Account);
    this.store.remote.assertActor(sessionId, actor);
    const run = this.store.remote.run(sessionId);
    if (this.submitting.has(sessionId) || this.configurationLane.has(sessionId) || preparingLocalGoalCommand(sessionId) || this.runtime.isSessionActive?.(sessionId)) throw new RemoteInputError(RemoteInputReason.Busy);
    if (this.store.remote.get(`inputFence:${sessionId}`) || run?.status === 'reconciling') {
      const error = new RemoteInputError(RemoteInputReason.Busy); error.message = this.recoveryBlockedMessage(sessionId, 'patchConfiguration'); throw error;
    }
    if (run && !terminal.has(run.status)) throw new RemoteInputError(RemoteInputReason.Busy);
    const token = randomUUID(); this.configurationLane.set(sessionId, token);
    const check = (): void => {
      if (generation !== this.ownershipOptions.getGeneration?.() || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)) throw new RemoteInputError(RemoteInputReason.Account);
      this.store.remote.assertActor(sessionId, actor);
    };
    try {
      check();
      this.store.remote.put(`inputFence:${sessionId}`, { schemaVersion: 2, preparedProcessId: inputPreparationProcessId, operationId: token,
        phase: RemoteInputOperationPhase.Prepared, beforeVersion: this.store.remote.inputVersion(sessionId), target: patch,
        ...projection, gatewayBootId: '', gatewayProcessPid: null });
      const result = this.runtime.queryModelOperation && this.runtime.patchRemoteSession && (patch.model !== undefined || patch.thinkingLevel !== undefined || patch.contextWindow !== undefined)
        ? await this.runtime.patchRemoteSession(sessionId, patch, proof => {
          check();
          const fence = this.store.remote.get<InputFence>(`inputFence:${sessionId}`);
          if (fence?.operationId !== token) throw new RemoteInputError(RemoteInputReason.Busy);
          this.store.remote.put(`inputFence:${sessionId}`, { ...fence, phase: RemoteInputOperationPhase.Dispatched, gatewayBootId: DSH_REMOTE_BINDING_VERSION, ...(proof ? { proof } : {}) });
        }, token, check, true)
        : await this.runtime.patchSession(sessionId, patch);
      check();
      this.store.runSessionTransaction(() => {
        this.store.updateSession(sessionId, {
          ...(patch.model !== undefined ? { modelOverride: result && typeof result.modelOverride === 'string' ? result.modelOverride : patch.model ?? '' } : {}),
          ...(patch.model !== undefined && result && result.thinkingLevel !== undefined ? { thinkingLevel: parseModelThinkingLevel(result.thinkingLevel) || '' }
            : patch.thinkingLevel !== undefined ? { thinkingLevel: parseModelThinkingLevel(patch.thinkingLevel) || '' } : {}),
          ...projection,
        }, { touchUpdatedAt: false });
        this.store.remote.inputVersion(sessionId); this.recordCurrentInputModel(sessionId);
        const fence = this.store.remote.get<InputFence>(`inputFence:${sessionId}`);
        if (fence?.operationId !== token) throw new RemoteInputError(RemoteInputReason.Busy);
        if (fence.proof) this.store.remote.put(inputOperationKey(token, fence.syncTargetId), {
          phase: 'model_applied', proof: fence.proof, beforeVersion: fence.beforeVersion!, afterVersion: this.store.remote.inputVersion(sessionId),
        });
        this.store.remote.remove(`inputFence:${sessionId}`);
      });
      return result;
    } catch (error) {
      // Never infer rejection from a timeout. A dispatched/legacy fence retains the recovery barrier.
      if (generation === this.ownershipOptions.getGeneration?.() && (actor ? sameOwner(actor, this.getOwner()) : this.getOwner() === null)) {
        this.store.remote.assertActor(sessionId, actor);
        this.clearPreparedInput(sessionId, token);
      }
      throw error;
    } finally { this.configurationLane.delete(sessionId); }
  }
  private observeControl(sessionId: string, persist: () => void): void {
    if (inLocalGoalCommand(sessionId)) return;
    try { persist(); }
    catch (error) {
      // Do not interrupt the runtime's later listeners. An unpersisted control event is unknown, never completion.
      this.observeRun(sessionId, 'reconciling');
      console.warn('[SessionCommand] Control observation requires recovery', error);
    }
  }
  /**
   * Reconcile is event-driven, so a run whose gateway silently disappeared never settles:
   * nothing reports the outcome and the durable run stays non-terminal forever, blocking
   * later input/model changes (and keeping any in-memory turn busy). This periodic sweep
   * settles such orphaned runs as failed and releases the stale in-memory turn.
   * Guards against false positives:
   *  - only runs older than GHOST_RUN_STALL_MS are considered;
   *  - a gatewayRun binding that matches the current run means the engine may still be alive;
   *  - passive runs and local goal commands never own a gateway binding;
   *  - a pending stop intent or in-flight input fence belongs to the normal recovery path.
   */
  private sweepGhostRuns(): void {
    try {
      const rows = this.store.remote.db
        .prepare("SELECT key FROM remote_state WHERE key LIKE 'run:%'")
        .all() as Array<{ key: string }>;
      for (const row of rows) {
        const sessionId = row.key.slice('run:'.length);
        if (!sessionId || inLocalGoalCommand(sessionId) || preparingLocalGoalCommand(sessionId)) continue;
        const run = this.store.remote.run(sessionId);
        if (!run || terminal.has(run.status)) continue;
        if (this.store.remote.isPassiveRun(sessionId, run.runId)) continue;
        if (this.store.remote.get(`pendingRunStop:${sessionId}`) !== null) continue;
        if (this.store.remote.get(`inputFence:${sessionId}`) !== null) continue;
        const stall = run.status === 'reconciling' ? GHOST_RUN_STALL_MS.reconciling : GHOST_RUN_STALL_MS.live;
        const startedAt = run.startedAt ? Date.parse(run.startedAt) : NaN;
        if (!Number.isFinite(startedAt) || Date.now() - startedAt < stall) continue;
        const mapping = this.store.remote.get<{ remoteRunId?: string }>(`gatewayRun:${sessionId}`);
        if (mapping?.remoteRunId === run.runId) continue;
        this.observeRun(sessionId, 'failed', t('remoteModelConnectionInterrupted'));
        remoteDiagnosticLog('desktop.run.ghost_settled', { localSessionId: sessionId, runId: run.runId, status: run.status }, 'info');
        try { this.runtime.stopSession(sessionId); } catch { /* The durable terminal state is already committed. */ }
      }
    } catch { /* A sweep failure must never interfere with normal command processing. */ }
  }
  private startHandler: ((options: any) => Promise<any>) | null = null;
  private continueHandler: ((options: any) => Promise<any>) | null = null;
  constructor(private readonly store: CoworkStore, private readonly runtime: CoworkRuntime, private readonly getOwner: () => RemoteOwner | null,
    private readonly ownershipOptions: { gate?: OwnershipOperationGate; getGeneration?: () => number | string; onRecovered?: (sessionId: string) => void; onInputConfigurationChanged?: (sessionId: string) => void; canRecover?: () => boolean; recoveryTarget?: () => string } = {}) {
    this.recovery = new RemoteRunRecovery(store, runtime, {
      owner: getOwner, generation: () => ownershipOptions.getGeneration?.(), targetId: () => ownershipOptions.recoveryTarget?.() ?? null,
      canRecover: () => ownershipOptions.canRecover?.() ?? false,
      reconcile: id => this.reconcileSession(id), changed: ownershipOptions.onRecovered,
    });
    runtime.on('sessionStatus', (id, status) => this.observeControl(id, () => {
      if (status !== 'running' || !store.remote.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(id)) return;
      // Anonymous tasks also need per-run approval identity; ownership still controls upload.
      const run = store.remote.run(id);
      if (!run || terminal.has(run.status)) store.remote.beginRun(id);
      store.remote.refreshApprovalRunState(id, true);
    }));
    runtime.on(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, (id, gatewayRunId) => {
      try {
        const accepted = store.remote.run(id), mapping = store.remote.get<{ runId: string; remoteRunId: string }>(`gatewayRun:${id}`);
        const owner = store.remote.owner(id), commandId = store.remote.get<string>(`runCommand:${id}`);
        if (owner && accepted && mapping?.runId === gatewayRunId && mapping.remoteRunId === accepted.runId && !this.telemetryAcceptedRuns.has(accepted.runId)) {
          if (this.telemetryAcceptedRuns.size >= 256) this.telemetryAcceptedRuns.delete(this.telemetryAcceptedRuns.values().next().value!);
          this.telemetryAcceptedRuns.add(accepted.runId);
          captureRemoteTelemetry({ remoteOwnerId: owner.userId, ownerScopeId: owner.scopeKey }).emit(RemoteTelemetryEvent.EngineAccepted, {
            localSessionId: id, runId: accepted.runId, commandId, phase: 'engine_accepted', origin: commandId ? 'remote' : 'unknown',
          });
        }
      } catch { /* Observation must not affect runtime admission or persistence. */ }
    });
    runtime.on('complete', id => this.observeRun(id, 'succeeded'));
    runtime.on('error', (id, error) => this.observeRun(id, /disconnect|gateway|connection|socket/i.test(error) ? 'reconciling' : 'failed', t('remoteExecutionFailed')));
    // The legacy stop event means local cleanup, not proven gateway termination.
    runtime.on('sessionStopped', id => {
      this.cancelPendingFollowUp(id);
      this.observeRun(id, 'reconciling');
    });
    runtime.on('runTermination', (id, gatewayRunId, status, failure) =>
      this.observeRun(id, status, status === 'failed' ? remoteRunFailureMessage(failure) : undefined, gatewayRunId));
    runtime.on(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, (id, requestId) => {
      this.observeRun(id, 'reconciling', undefined, requestId);
      this.recovery.requestReconciliation(id);
    });
    store.remote.setApprovalLifecycle({
      expire: now => runtime.expirePermissions?.(now),
      close: (sessionId, runId) => runtime.closeSessionPermissions?.(sessionId, runId, 'cancelled'),
    });
    runtime.on('permissionRequest', (id, request) => this.observeControl(id, () => this.permission(id, request)));
    runtime.on('permissionState', (id, state) => this.observeControl(id, () => this.permissionState(id, state)));
    // A legacy ID-only event proves neither the winning decision nor that the engine resumed.
    runtime.on('permissionResolved', (id, requestId) => this.observeControl(id, () => {
      const state = runtime.getPermissionState?.(requestId);
      if (state) this.permissionState(id, state);
      else store.remote.updateLocalApprovalBlocker(id, requestId, null, false);
    }));
    // The runtime may have reconstructed dispatching -> unknown before these listeners existed.
    for (const pending of runtime.listPendingPermissions?.() || []) this.observeControl(pending.sessionId, () => this.permission(pending.sessionId, pending.request));
    // Event-driven reconcile never fires when the engine vanishes silently; run a periodic watchdog to settle orphaned runs.
    this.ghostWatchdog = setInterval(() => this.sweepGhostRuns(), GHOST_RUN_SWEEP_INTERVAL_MS);
    this.ghostWatchdog.unref?.();
  }
  /** Releases the watchdog interval and pending recovery timers on shutdown/tests. */
  dispose(): void {
    if (this.ghostWatchdog) { clearInterval(this.ghostWatchdog); this.ghostWatchdog = null; }
    this.recovery.dispose();
  }
  configure(start: (options: any) => Promise<any>, resume: (options: any) => Promise<any>): void { this.startHandler = start; this.continueHandler = resume; }
  isSubmitting(id: string): boolean { return this.submitting.has(id) || this.recovering.has(id) || this.pendingFollowUps.has(id); }
  cancelPendingFollowUp(id: string): void { this.pendingFollowUps.get(id)?.abort(); }
  async submit(options: any, create: boolean, handler: (options: any) => Promise<any>): Promise<any> {
    const inherited = currentRemoteExecution();
    const actor = inherited ? inherited.owner : this.getOwner();
    const generation = this.ownershipOptions.getGeneration?.();
    const id = create ? inherited?.preparedSessionId : options.sessionId;
    const busy = () => ({ success: false, error: inherited ? 'REMOTE_SESSION_BUSY' : t('coworkSessionCommandBusy') });
    if (id) {
      this.store.remote.assertNoDeletionEffect(id);
      this.store.remote.assertActor(id, actor);
      if (!inherited) {
        const followUp = !create && !options.retryMessageId && !options.editRequest && typeof options.submissionId === 'string';
        if (followUp) {
          const prior = this.store.getMessage(id, options.submissionId);
          if (prior?.type === 'user' && prior.metadata?.requestId === desktopRequestId(options.submissionId)) return { success: true };
        }
        if (this.submitting.has(id) || this.pendingFollowUps.has(id) || preparingLocalGoalCommand(id)) return busy();
        const closing = followUp && closingDesktopTurn(this.store, this.runtime, id);
        if ((this.configurationLane.has(id) && !this.recovering.has(id)) || (!closing && this.runtime.isSessionActive?.(id))) return busy();
        const checkAccess = () => {
          if (generation !== this.ownershipOptions.getGeneration?.() || (actor ? !sameOwner(actor, this.getOwner()) : this.getOwner() !== null)) throw new RemoteInputError(RemoteInputReason.Account);
          this.store.remote.assertActor(id, actor);
          this.store.remote.assertNoDeletionEffect(id);
        };
        const pending = new AbortController();
        this.pendingFollowUps.set(id, pending);
        try {
          if (closing) await closing.wait(pending.signal, () => this.reconcileSession(id), checkAccess);
          else await this.reconcileSession(id);
          checkAccess();
          if (pending.signal.aborted) return { success: false, cancelled: true };
        } finally {
          this.pendingFollowUps.delete(id);
        }
        const status = this.store.remote.run(id)?.status;
        if (this.store.remote.get(`desktopStop:${id}`) && status && !terminal.has(status)) {
          return { success: false, error: t('dshStopAwaitingConfirmation'), recoveryRequired: true };
        }
        if (this.store.remote.get(`inputFence:${id}`) || status === RemoteRunStatus.Reconciling) {
          return { success: false, error: this.recoveryBlockedMessage(id, 'submit'), recoveryRequired: true };
        }
        if (closing && (!closing.current() || status !== RemoteRunStatus.Succeeded)) return busy();
        if (preparingLocalGoalCommand(id) || this.runtime.isSessionActive?.(id)) return busy();
      }
      if (this.submitting.has(id) || this.configurationLane.has(id) && this.configurationLane.get(id) !== inherited?.commandId || this.store.remote.get(`inputFence:${id}`)) return busy();
      const run = this.store.remote.run(id);
      if (run && !terminal.has(run.status) && run.runId !== inherited?.runId) return busy();
    }
    const agentId = create ? (options.agentId || AgentId.Main) : this.store.getSession(options.sessionId, 0)?.agentId;
    if (!agentId) throw remoteAgentFailure('NOT_SELECTABLE');
    const targetIds = (this.store.getAgent(agentId)?.subagentAllowAgentIds || [])
      .filter(target => this.store.agentOwnership.canView(target, actor));
    const agentIds = [...new Set([agentId, ...targetIds])];
    const release = (this.ownershipOptions.gate || ownershipOperationGate).beginOperation({ agentIds, sessionIds: id ? [id] : [] });
    if (!release) return busy();
    if (id) this.submitting.add(id);
    try {
      this.store.assertAgentAccess(agentId, actor);
      if (!this.store.getAgent(agentId)?.enabled) throw remoteAgentFailure('DISABLED');
      const versions = new Map(agentIds.map(target => [target, this.store.agentOwnership.get(target)?.version]));
      const inheritedBinding = inherited?.assertAgentBinding;
      const refreshAgentVersions = !inherited?.commandId
        ? (promotedAgentIds: string[]) => {
          for (const target of promotedAgentIds) {
            if (versions.has(target)) {
              versions.set(target, this.store.agentOwnership.get(target)?.version);
            }
          }
        }
        : undefined;
      return await context.run({ ...inherited, owner: actor, ...(refreshAgentVersions ? { refreshAgentVersions } : {}), assertAgentBinding: () => {
        inheritedBinding?.();
        if (generation !== this.ownershipOptions.getGeneration?.()
          || (actor === null ? this.getOwner() !== null : !sameOwner(actor, this.getOwner()))) throw new Error('Account changed');
        for (const target of agentIds) {
          this.store.assertAgentAccess(target, actor);
          if (this.store.agentOwnership.get(target)?.version !== versions.get(target)) throw remoteAgentFailure('VERSION_CHANGED');
        }
        if (id) this.store.remote.assertActor(id, actor);
        if (!this.store.getAgent(agentId)?.enabled) throw remoteAgentFailure('DISABLED');
      } }, async () => {
        if (actor && !sameOwner(actor, this.getOwner())) throw new Error('Account changed');
        return handler(options);
      });
    } finally { if (id) this.submitting.delete(id); release(); }
  }
  private validateAgent(agentId: string, owner: RemoteOwner, expectedVersion?: string, selectable = false, sessionId?: string): void {
    const targetId = this.input?.getTargetId?.();
    if (sessionId) {
      const session = this.store.getSession(sessionId, 0);
      if (!session || (session.agentId || AgentId.Main) !== agentId || !sameOwner(this.store.remote.owner(sessionId), owner)
        || !this.store.remote.isTaskAdmitted(sessionId)) throw remoteAgentFailure('NOT_SELECTABLE');
    }
    if (targetId && !remotePublicationAllowed(this.store.remote.db, sessionId ? RemotePublicationKind.Session : RemotePublicationKind.Agent,
      sessionId || agentId, owner, targetId)) throw remoteAgentFailure('NOT_SELECTABLE');
    const identity = this.store.agentOwnership.get(agentId);
    if (!identity || identity.deletedAt !== null) throw remoteAgentFailure('DELETED');
    try { this.store.assertAgentAccess(agentId, owner); } catch { throw remoteAgentFailure('NOT_SELECTABLE'); }
    if (selectable && (identity.ownerKind === AgentOwnerKind.Anonymous || identity.cloudSyncEnabled === false)) throw remoteAgentFailure('NOT_SELECTABLE');
    if (!this.store.getAgent(agentId)?.enabled) throw remoteAgentFailure('DISABLED');
    if (expectedVersion !== undefined && identity.version !== expectedVersion) throw new RemoteAgentError(47029, 'AGENT_VERSION_CONFLICT', 'VERSION_CHANGED');
  }
  async verifyPreparation(command: RemoteCommand, owner: RemoteOwner, workspace: string | null, check: () => void): Promise<() => void> {
    check();
    if (command.type !== 'create_session' && command.type !== 'send_message') return check;
    const prepared = this.preparedInput(command, owner);
    const sessionId = command.type === 'send_message' ? this.store.remote.localSessionId(command.request.sessionId || command.sessionId) : null;
    if (sessionId) this.store.remote.assertActor(sessionId, owner);
    const cwd = workspace || (sessionId ? this.store.getSession(sessionId, 0)?.cwd : null);
    if (!cwd) throw remoteAgentFailure('WORKSPACE_UNAVAILABLE');
    if (prepared) await this.input!.preparations.validatePaths(prepared, check);
    else {
      try { await inspectRemoteInputPath(cwd, true); } catch { check(); throw remoteAgentFailure('WORKSPACE_UNAVAILABLE'); }
    }
    const assertCurrent = (): void => {
      check();
      if (!sameOwner(owner, this.getOwner()) || sessionId && (this.store.remote.localSessionId(command.request.sessionId || command.sessionId) !== sessionId
        || this.store.getSession(sessionId, 0)?.cwd !== cwd || !sameOwner(this.store.remote.owner(sessionId), owner))) throw remoteAgentFailure('BINDING_MISMATCH');
      if (prepared) {
        this.input!.preparations.assertCurrentFiles(prepared, command.commandId);
        this.input!.preparations.validate(prepared, owner, prepared.deviceId, true);
      }
    };
    assertCurrent();
    return assertCurrent;
  }
  prepare(command: RemoteCommand, owner: RemoteOwner, workspace: string | null): { localSessionId: string; remoteSessionId: string; runId: string | null } {
    const request = command.request;
    const preparedInput = this.preparedInput(command, owner);
    const payload = preparedInput ? preparedInput.resolvedInput : request.payload;
    if ((command.type === 'create_session' || command.type === 'send_message')
      && typeof payload?.text === 'string'
      && (isGoalCommandPrompt(payload.text) || isPlanCommandPrompt(payload.text))) throw new RemoteInputError(RemoteInputReason.Invalid);
    if (preparedInput) this.input!.preparations.validate(preparedInput, owner, preparedInput.deviceId, true);
    let localId: string;
    const permissionPreset = parseDshPermissionPreset(request.initialPermissionPreset);
    if (request.initialPermissionPreset !== undefined && (!permissionPreset || command.type !== RemoteCommandKind.CreateSession)) {
      throw new RemoteInputError(RemoteInputReason.Invalid);
    }
    if (command.type === RemoteCommandKind.CreateSession) {
      if (!workspace) throw new Error('Workspace unavailable');
      const explicit = payload.agentId !== undefined || payload.expectedAgentVersion !== undefined;
      if (explicit && (typeof payload.agentId !== 'string' || typeof payload.expectedAgentVersion !== 'string'
        || !/^[1-9]\d*$/u.test(payload.expectedAgentVersion))) throw new RemoteAgentError(47019, 'COMMAND_INVALID', 'INVALID_AGENT_TARGET');
      const agentId = explicit ? payload.agentId : AgentId.Main;
      this.validateAgent(agentId, owner, explicit && !preparedInput ? payload.expectedAgentVersion : undefined, explicit);
      const config = this.store.getConfig();
      const session = this.store.createSession((payload.text.trim() || payload.attachments?.[0]?.fileName || t('coworkDefaultSessionTitle')).slice(0, 100), workspace, config.systemPrompt, 'local', [], agentId, preparedInput?.runtimeRef || '', { owner, syncEnabled: true, ownershipSource: 'remote_command', ...(permissionPreset ? { permissionPreset } : {}), ...(preparedInput ? { thinkingLevel: parseModelThinkingLevel(preparedThinkingLevel(preparedInput)) || '' } : {}) });
      localId = session.id;
      this.store.remote.put(`agentExecution:${command.commandId}`, { agentId, version: explicit ? payload.expectedAgentVersion : null,
        workspaceId: payload.workspaceId || null, cwd: resolve(workspace) });
      this.store.remote.put(`origin:${localId}`, 'mobile');
      this.store.remote.put(`workspace:${localId}`, payload.workspaceId || null);
      if (!command.sessionId) throw new Error('Server session mapping is required');
      const remoteId = command.sessionId;
      this.store.remote.bindRemote(localId, remoteId, '');
    } else {
      localId = this.store.remote.localSessionId(request.sessionId || command.sessionId) || '';
      if (!localId) throw new Error('Session unavailable');
      this.store.remote.assertActor(localId, owner);
      if (!sameOwner(this.store.remote.owner(localId), owner)) throw remoteAgentFailure('NOT_SELECTABLE');
      if (command.type === 'send_message') {
        const session = this.store.getSession(localId, 0);
        if (!session) throw remoteAgentFailure('DELETED');
        this.validateAgent(session.agentId || AgentId.Main, owner, undefined, false, localId);
      }
    }
    if (this.submitting.has(localId) || this.configurationLane.has(localId) || this.store.remote.get(`inputFence:${localId}`)) throw new Error('REMOTE_SESSION_BUSY');
    if (command.type === 'send_message' && (preparingLocalGoalCommand(localId) || this.runtime.isSessionActive?.(localId))) throw new Error('REMOTE_SESSION_BUSY');
    if (command.type === 'send_message' && request.expectedControlVersion !== this.store.remote.controlVersion(localId)) throw new Error('REMOTE_CONTROL_CONFLICT');
    if (preparedInput) {
      if (command.type === 'send_message' && request.expectedInputVersion !== this.store.remote.inputVersion(localId)) throw new RemoteInputError(RemoteInputReason.Version);
      this.input!.preparations.bind(preparedInput, command.commandId);
    }
    if (command.type === RemoteCommandKind.SetPermissionPreset) {
      if (request.sessionId !== command.sessionId || command.runId != null || !parseDshPermissionPreset(payload.permissionPreset)
        || request.expectedControlVersion !== this.store.remote.controlVersion(localId)) throw new Error('REMOTE_CONTROL_CONFLICT');
      return { localSessionId: localId, remoteSessionId: command.sessionId!, runId: null };
    }
    let runId = this.store.remote.run(localId)?.runId || null;
    if (['create_session', 'send_message'].includes(command.type)) {
      if (!command.runId) throw new Error('Server run mapping is required');
      runId = this.store.remote.beginRun(localId, command.runId, command.commandId).runId;
    }
    if (command.type === 'cancel_run' && payload.runId !== runId) {
      const previous = this.store.remote.get<{ runId: string; status: string }>(`runHistory:${localId}:${payload.runId}`);
      if (!previous || previous.runId !== payload.runId || !terminal.has(previous.status)) throw new Error('Run changed');
      runId = previous.runId;
    }
    if (['approval_response', RemoteQuestion.Command].includes(command.type) && payload.runId !== runId) throw new Error('Run changed');
    return { localSessionId: localId, remoteSessionId: this.store.remote.sync(localId)!.session_id, runId };
  }
  async execute(entry: InboxEntry, stillPermitted: () => boolean = () => false): Promise<any> {
    if (!entry.localSessionId || !sameOwner(entry.owner, this.getOwner())) throw new Error('Account changed');
    this.store.remote.assertActor(entry.localSessionId, entry.owner);
    const localId = entry.localSessionId;
    const request = entry.command.request;
    const preparedInput = this.preparedInput(entry.command, entry.owner);
    const payload = preparedInput ? preparedInput.resolvedInput : request.payload;
    const session = this.store.getSession(localId, 0);
    const startsRun = ['create_session', 'send_message'].includes(entry.command.type);
    const binding = this.store.remote.get<{ agentId: string; version: string | null; cwd: string; workspaceId: string | null }>(`agentExecution:${entry.command.commandId}`);
    const explicit = entry.command.type === 'create_session' && payload.agentId !== undefined;
    const fixedAgentId = session?.agentId || AgentId.Main;
    const fixedCwd = session?.cwd;
    const assertBinding = (): void => {
      if (!startsRun) return;
      if (preparedInput) this.input!.preparations.validate(preparedInput, entry.owner, preparedInput.deviceId, true);
      if (!session || !sameOwner(this.store.remote.owner(localId), entry.owner)) throw remoteAgentFailure('NOT_SELECTABLE');
      const current = this.store.getSession(localId, 0);
      if (!current || (current.agentId || AgentId.Main) !== fixedAgentId || current.cwd !== fixedCwd) throw remoteAgentFailure('BINDING_MISMATCH');
      if (entry.command.type === 'create_session') {
        const requested = payload.agentId || AgentId.Main;
        if (requested !== fixedAgentId || explicit && (!binding || binding.agentId !== requested
          || binding.version !== payload.expectedAgentVersion || binding.workspaceId !== payload.workspaceId || binding.cwd !== resolve(current.cwd))) throw remoteAgentFailure('BINDING_MISMATCH');
      }
      this.validateAgent(fixedAgentId, entry.owner, explicit && !preparedInput ? payload.expectedAgentVersion : undefined, explicit,
        entry.command.type === 'send_message' ? localId : undefined);
    };
    let bindingFailure: RemoteAgentError | undefined;
    const assertAgentBinding = (): void => {
      try { assertBinding(); } catch (error) { if (error instanceof RemoteAgentError) bindingFailure = error; throw error; }
    };
    // The path is a live OS resource. Recheck the same inode at native admission after
    // model/auth preparation, then synchronously revalidate the account and command grant.
    let executionDirectory: Awaited<ReturnType<typeof inspectRemoteInputPath>> | undefined;
    const verifyFilesBeforeDispatch = async (): Promise<void> => {
      if (!startsRun) return;
      const check = (): void => {
        if (!stillPermitted() || !sameOwner(entry.owner, this.getOwner())) throw new Error('Remote execution permit expired or was revoked');
        assertAgentBinding();
      };
      check();
      if (preparedInput) {
        await this.input!.preparations.validatePaths(preparedInput, check);
        this.input!.preparations.assertCurrentFiles(preparedInput, entry.command.commandId);
      }
      else if (fixedCwd && (explicit || entry.command.type === 'send_message' || binding)) {
        try {
          if (executionDirectory) {
            if (!await remoteInputPathMatches(fixedCwd, executionDirectory, true)) throw remoteAgentFailure('WORKSPACE_UNAVAILABLE');
          } else executionDirectory = await inspectRemoteInputPath(fixedCwd, true);
        } catch { check(); throw remoteAgentFailure('WORKSPACE_UNAVAILABLE'); }
      }
      check();
    };
    const release = (this.ownershipOptions.gate || ownershipOperationGate).beginOperation({ agentIds: [fixedAgentId], sessionIds: [localId] });
    if (!release) throw new Error('REMOTE_SESSION_BUSY');
    try {
    const result = await context.run({ owner: entry.owner, preparedSessionId: localId, runId: entry.runId || undefined, commandId: entry.command.commandId, commandType: entry.command.type, stillPermitted, assertAgentBinding, verifyFilesBeforeDispatch }, async () => {
      assertRemoteExecutionPermit();
      if (startsRun && !preparedInput) await verifyFilesBeforeDispatch();
      if (preparedInput) {
        if (this.configurationLane.has(localId) || this.submitting.has(localId) || preparingLocalGoalCommand(localId) || this.runtime.isSessionActive?.(localId) || this.store.remote.get(`inputFence:${localId}`)) throw new RemoteInputError(RemoteInputReason.Busy);
        const syncTargetId = entry.targetId ?? preparedInput.targetId ?? this.input!.getTargetId?.() ?? undefined;
        const sameInputTarget = (): boolean => this.input!.getDeviceId() === preparedInput.deviceId
          && (!this.input!.getTargetId || (this.input!.getTargetId() ?? undefined) === syncTargetId);
        if (!sameInputTarget()) throw new RemoteInputError(RemoteInputReason.Stale);
        this.configurationLane.set(localId, entry.command.commandId);
        try {
          const options = await this.input!.preparations.executionOptions(preparedInput, assertRemoteExecutionPermit);
          assertRemoteExecutionPermit();
          if (!sameInputTarget()) throw new RemoteInputError(RemoteInputReason.Stale);
          const inputModel = this.inputModel(preparedInput);
          const beforeVersion = this.store.remote.inputVersion(localId);
          if (entry.command.type === 'send_message' && request.expectedInputVersion !== beforeVersion) throw new RemoteInputError(RemoteInputReason.Version);
          if (entry.command.type === 'send_message') {
            const previousSession = this.store.getSession(localId, 0);
            const modelChanged = previousSession?.modelOverride !== options.modelOverride;
            const patch = { model: options.modelOverride, thinkingLevel: options.thinkingLevel || null,
              ...(modelChanged && previousSession?.modelPresetId ? { contextWindow: null } : {}) };
            this.store.remote.put(`inputFence:${localId}`, { schemaVersion: 2, preparedProcessId: inputPreparationProcessId, operationId: entry.command.commandId, phase: RemoteInputOperationPhase.Prepared, beforeVersion, remoteRunId: entry.runId,
              ...(syncTargetId ? { syncTargetId } : {}),
              target: patch, ...(patch.contextWindow === null ? { contextWindowOverride: null, contextWindowOwnerKey: null } : {}), gatewayBootId: '', gatewayProcessPid: null });
            if (this.runtime.patchRemoteSession) {
              await this.runtime.patchRemoteSession(localId, patch, proof => {
                assertRemoteExecutionPermit();
                if (!sameInputTarget()) throw new RemoteInputError(RemoteInputReason.Stale);
                const fence = this.store.remote.get<InputFence>(`inputFence:${localId}`);
                if (!fence || fence.operationId !== entry.command.commandId || fence.syncTargetId !== syncTargetId) {
                  throw new RemoteInputError(RemoteInputReason.Busy);
                }
                this.store.remote.put(`inputFence:${localId}`, { ...fence, phase: RemoteInputOperationPhase.Dispatched, gatewayBootId: DSH_REMOTE_BINDING_VERSION, ...(proof ? { proof } : {}) });
              }, entry.command.commandId, () => {
                assertRemoteExecutionPermit();
                if (!sameInputTarget()) throw new RemoteInputError(RemoteInputReason.Stale);
              });
            } else {
              await this.runtime.patchSession(localId, patch);
            }
            // A confirmed patch remains a fact even if the send permit expires during the await.
            if (!sameOwner(entry.owner, this.getOwner())) throw new Error('Account changed during model application');
            this.store.updateSession(localId, { modelOverride: options.modelOverride,
              ...(modelChanged ? { modelPresetId: null } : {}),
              thinkingLevel: parseModelThinkingLevel(options.thinkingLevel) || '' }, { touchUpdatedAt: false });
            // Notify only after the confirmed local configuration has been persisted.
            // A later send failure must not hide an already applied model change.
            try { this.ownershipOptions.onInputConfigurationChanged?.(localId); } catch { /* UI notification cannot undo confirmed local state. */ }
          }
          this.store.remote.transaction(() => {
            const afterVersion = sameInputTarget() ? this.store.remote.setInputModel(localId, inputModel) : this.store.remote.inputVersion(localId);
            if (entry.command.type === 'send_message') {
              const fence = this.store.remote.get<InputFence>(`inputFence:${localId}`);
              if (fence?.operationId !== entry.command.commandId || fence.syncTargetId !== syncTargetId) throw new RemoteInputError(RemoteInputReason.Busy);
              this.store.remote.remove(`inputFence:${localId}`);
            }
            this.store.remote.put(inputOperationKey(entry.command.commandId, syncTargetId), { phase: 'model_applied', beforeVersion, afterVersion,
              ...(preparedInput.presetBinding ? { presetApplication: { preparationId: preparedInput.preparationId, inputDigest: preparedInput.inputDigest,
                bindingHash: payloadHash(preparedInput.presetBinding), runtimeRef: options.modelOverride, thinkingLevel: options.thinkingLevel || null } } : {}) });
            // The gateway patch is a local fact; its old service references are not the new target's projection.
            if (sameInputTarget()) {
              // Freeze the selected tier before execution resolves its virtual route to a concrete model.
              const modelPresetId = preparedInput.presetBinding?.presetId
                ?? (inputModel.source === 'subscription' ? parseModelPresetModelId(preparedInput.runtimeRef) : null);
              this.store.remote.put(`inputRun:${entry.runId}`, { input: preparedInput.resolvedInput, inputModel, modelPresetId });
            }
            this.store.remote.db.prepare('INSERT OR IGNORE INTO remote_dirty VALUES (?)').run(localId);
          });
          if (!sameInputTarget() || !stillPermitted()) throw new RemoteInputError(RemoteInputReason.Expired);
          assertRemoteExecutionPermit();
          const submitted = entry.command.type === 'create_session'
            ? await this.startHandler!({ ...options, cwd: fixedCwd, agentId: fixedAgentId })
            : await this.continueHandler!({ ...options, sessionId: localId });
          return submitted;
        } catch (error) {
          if (sameOwner(entry.owner, this.getOwner())) {
            this.store.remote.assertActor(localId, entry.owner);
            this.clearPreparedInput(localId, entry.command.commandId, { syncTargetId });
          }
          throw error;
        } finally { this.configurationLane.delete(localId); }
      }
      if (entry.command.type === 'create_session') return this.startHandler!({ prompt: payload.text, cwd: fixedCwd, agentId: fixedAgentId });
      if (entry.command.type === 'send_message') return this.continueHandler!({ prompt: payload.text, sessionId: localId });
      if (entry.command.type === RemoteCommandKind.SetPermissionPreset) {
        const preset = parseDshPermissionPreset(payload.permissionPreset);
        if (!preset || !this.runtime.setSessionPermissionPreset) throw new Error('Permission preset unavailable');
        const check = (): void => {
          if (!session || request.expectedControlVersion !== this.store.remote.controlVersion(localId)) throw new RemoteInputError(RemoteInputReason.Version);
          assertRemoteExecutionPermit();
          this.store.remote.assertActor(localId, entry.owner);
          if (!sameOwner(this.getOwner(), entry.owner)) throw new Error('Account changed');
        };
        check();
        await this.runtime.setSessionPermissionPreset(preset, localId, check);
        try { this.ownershipOptions.onInputConfigurationChanged?.(localId); } catch { /* Already persisted. */ }
        return { success: true };
      }
      if (entry.command.type === 'cancel_run') {
        const telemetry = captureRemoteTelemetry({ remoteOwnerId: entry.owner.userId, ownerScopeId: entry.owner.scopeKey,
          commandId: entry.command.commandId, commandType: entry.command.type, runId: entry.runId, localSessionId: localId });
        const currentRun = this.store.remote.run(localId);
        if (!currentRun || currentRun.runId !== entry.runId) {
          const previous = this.store.remote.get<{ runId: string; status: string }>(`runHistory:${localId}:${entry.runId}`);
          if (previous?.runId === entry.runId && terminal.has(previous.status)) return { success: true, alreadyTerminal: true };
          throw new Error('Run evidence unavailable');
        }
        if (terminal.has(currentRun.status)) return { success: true, alreadyTerminal: true };
        if (!this.runtime.cancelSessionConfirmed) throw new Error('Cancellation unavailable');
        assertRemoteExecutionPermit();
        this.store.remote.updateRun(localId, 'cancelling');
        this.store.remote.afterCommit(() => telemetry.emit(RemoteTelemetryEvent.ActionDecided, { phase: 'decided', persistOutcome: 'committed' }));
        telemetry.emit(RemoteTelemetryEvent.ActionDispatched, { phase: 'attempted' });
        const confirmed = await this.recovery.requestStop(localId);
        telemetry.emit(RemoteTelemetryEvent.ActionReconciled, { phase: 'reconciled', outcome: confirmed ? 'confirmed' : 'unknown' });
        return { success: true };
      }
      if (entry.command.type === RemoteQuestion.Command) {
        const telemetry = captureRemoteTelemetry({ remoteOwnerId: entry.owner.userId, ownerScopeId: entry.owner.scopeKey,
          commandId: entry.command.commandId, commandType: entry.command.type, runId: entry.runId, localSessionId: localId });
        const state = this.runtime.getQuestionState?.(payload.questionId);
        if (!['answer', 'cancel'].includes(payload.action) || !state || state.sessionId !== localId
          || state.runId !== entry.runId || !this.runtime.respondToQuestionConfirmed) {
          throw new RemoteQuestionError({ kind: 'known_not_applied', reason: 'QUESTION_STALE' });
        }
        const outcome = await this.runtime.respondToQuestionConfirmed(payload.questionId, payload.action === 'answer'
          ? { behavior: 'allow', updatedInput: { answers: payload.answers } } : { behavior: 'deny', message: 'Cancelled from mobile' }, {
          submissionId: entry.command.commandId, source: 'mobile', expectedVersion: payload.questionVersion,
          operationDigest: payload.operationDigest, onDispatch: () => { markRemoteExecutionDispatched(); telemetry.emit(RemoteTelemetryEvent.ActionDecided, { phase: 'decided', persistOutcome: 'committed' }); telemetry.emit(RemoteTelemetryEvent.ActionDispatched, { phase: 'attempted' }); },
          beforeDispatch: () => {
            assertRemoteExecutionPermit();
            this.store.remote.assertActor(localId, entry.owner);
            if (!sameOwner(this.getOwner(), entry.owner) || !sameOwner(this.store.remote.owner(localId), entry.owner)
              || this.store.remote.run(localId)?.runId !== entry.runId) throw new Error('Question owner or run changed');
            const current = this.store.getSession(localId, 0);
            if (!current || current.agentId !== session?.agentId || current.cwd !== session?.cwd) throw new Error('Question binding changed');
            this.store.assertAgentAccess(current.agentId || AgentId.Main, entry.owner);
          },
        });
        telemetry.emit(RemoteTelemetryEvent.ActionReconciled, { phase: 'reconciled', outcome: outcome?.kind ?? 'unknown' });
        if (!outcome || outcome.kind !== 'confirmed') throw new RemoteQuestionError(outcome || { kind: 'unknown', reason: 'QUESTION_RESULT_UNKNOWN' });
        if (outcome.status !== (payload.action === 'answer' ? 'answered' : 'cancelled')) throw new RemoteQuestionError({ kind: 'unknown', reason: 'QUESTION_RESULT_UNKNOWN' });
        return { success: true };
      }
      if (entry.command.type === 'approval_response') {
        const telemetry = captureRemoteTelemetry({ remoteOwnerId: entry.owner.userId, ownerScopeId: entry.owner.scopeKey,
          commandId: entry.command.commandId, commandType: entry.command.type, runId: entry.runId, localSessionId: localId });
        const payload = request.payload;
        const state = this.runtime.getPermissionState?.(payload.approvalId);
        // The runtime owns CAS, versions and dispatch evidence. Do not mutate the original command
        // to match its incremented reservation version or infer a decision from an attempted click.
        if (!state || state.sessionId !== localId || state.runId !== entry.runId || !this.runtime.respondToPermissionConfirmed) {
          throw new RemoteApprovalError({ kind: 'known_not_applied', reason: 'APPROVAL_STALE' });
        }
        const outcome = await this.runtime.respondToPermissionConfirmed(payload.approvalId, payload.decision === 'approve'
          ? { behavior: 'allow', updatedInput: {} } : { behavior: 'deny', message: 'Denied from mobile' }, {
          submissionId: entry.command.commandId, source: 'mobile', expectedVersion: payload.approvalVersion,
          operationDigest: payload.operationDigest, onDispatch: () => { markRemoteExecutionDispatched(); telemetry.emit(RemoteTelemetryEvent.ActionDecided, { phase: 'decided', persistOutcome: 'committed' }); telemetry.emit(RemoteTelemetryEvent.ActionDispatched, { phase: 'attempted' }); },
          beforeDispatch: () => {
            assertRemoteExecutionPermit();
            this.store.remote.assertActor(localId, entry.owner);
            if (!sameOwner(this.getOwner(), entry.owner) || !sameOwner(this.store.remote.owner(localId), entry.owner)
              || this.store.remote.run(localId)?.runId !== entry.runId) throw new Error('Approval owner or run changed');
            const current = this.store.getSession(localId, 0);
            if (!current || current.agentId !== session?.agentId || current.cwd !== session?.cwd) throw new Error('Approval binding changed');
            this.store.assertAgentAccess(current.agentId || AgentId.Main, entry.owner);
          },
        });
        telemetry.emit(RemoteTelemetryEvent.ActionReconciled, { phase: 'reconciled', outcome: outcome?.kind ?? 'unknown' });
        if (!outcome || outcome.kind !== 'confirmed') throw new RemoteApprovalError(outcome || { kind: 'unknown', reason: 'RESULT_UNKNOWN' });
        return { success: true };
      }
      throw new Error('Unsupported command');
    });
    if (!result?.success) {
      if (bindingFailure) throw bindingFailure;
      // An explicit preflight refusal can be rejected only while the original reservation has never been published.
      if (entry.runId && ['create_session', 'send_message'].includes(entry.command.type)
        && this.store.remote.run(localId)?.runId === entry.runId
        && this.store.remote.get<boolean>(`runPublished:${entry.runId}`) === false) {
        throw new RemoteInputError(RemoteInputReason.Invalid);
      }
      throw new Error(result?.error || 'Task submission failed');
    }
    return { outcome: ['create_session', 'send_message'].includes(entry.command.type) ? 'started'
      : entry.command.type === 'cancel_run' ? (result.alreadyTerminal ? 'already_terminal' : 'cancel_requested')
      : entry.command.type === RemoteQuestion.Command ? 'question_applied'
        : entry.command.type === RemoteCommandKind.SetPermissionPreset ? 'permission_applied' : 'approval_applied' };
    } finally { release(); }
  }
  private permission(sessionId: string, request: PermissionRequest): void {
    if (this.runtime.getQuestionState?.(request.requestId)?.sessionId === sessionId) {
      this.store.remote.updateLocalApprovalBlocker(sessionId, request.requestId, null, false);
      return; // The question authority owns its projection and waiting state.
    }
    const state = request.approval || this.runtime.getPermissionState?.(request.requestId);
    if (state) this.permissionState(sessionId, state);
    else {
      // Unknown request kinds (including question forms) remain local; arbitrary toolInput
      // remoteSafe/publicSummary values are never an authorization adapter.
      this.store.remote.updateLocalApprovalBlocker(sessionId, request.requestId, this.store.remote.run(sessionId)?.runId || null, true);
    }
  }
  private permissionState(sessionId: string, state: ApprovalState): void {
    if (state.sessionId !== sessionId || !state.runId) return;
    // The server binds title and summary across versions. Never publish a
    // placeholder approval and then try to replace its immutable operation.
    if (state.deferProjection || !state.expiresAt || !Number.isFinite(Date.parse(state.expiresAt))) {
      this.store.remote.updateLocalApprovalBlocker(sessionId, state.requestId, state.runId, state.status === 'pending');
      return; // The v1 DTO requires a real deadline; never invent one for an unverified request.
    }
    this.store.remote.updateApproval(sessionId, {
      approvalId: state.requestId, runId: state.runId, approvalVersion: state.approvalVersion,
      title: state.title, summary: state.summary, operationDigest: state.operationDigest,
      remoteAllowed: state.remoteAllowed, requiresLocalAction: state.requiresLocalAction,
      expiresAt: state.expiresAt, status: state.status, resolvedAt: state.resolvedAt, resolution: state.resolution,
    });
  }
  private decisionInbox(entry: InboxEntry): InboxEntry | null {
    const commandId = entry.command.commandId;
    const scoped = entry.targetId ? this.store.remote.get<InboxEntry>(`inbox:${entry.targetId}:${commandId}`) : null;
    const saved = scoped ?? this.store.remote.get<InboxEntry>(`inbox:${commandId}`);
    return saved && saved.targetId === entry.targetId && saved.command.commandId === commandId
      && sameOwner(saved.owner, entry.owner) ? saved : null;
  }
  async reconcileApproval(entry: InboxEntry): Promise<ApprovalDecisionOutcome | null> {
    if (entry.command.type !== 'approval_response' || !entry.localSessionId) return null;
    // Receipt proof belongs to this exact original request/claim. A running task proves
    // nothing about whether one of its approvals has already been sent to the Gateway.
    const persisted = this.decisionInbox(entry);
    const canProveNeverDispatched = Boolean(persisted && entry.command.claimId && entry.command.claimToken
      && payloadHash(entry.command.request) === entry.command.requestHash
      && persisted.command.requestHash === entry.command.requestHash
      && persisted.command.claimId === entry.command.claimId && persisted.command.claimToken === entry.command.claimToken
      && persisted.localSessionId === entry.localSessionId && persisted.runId === entry.runId
      && sameOwner(persisted.owner, entry.owner) && this.store.remote.hasCompleteExecutionHistory());
    const outcome = await this.runtime.reconcileApprovalSubmission?.(entry.command.commandId, { canProveNeverDispatched })
      || this.runtime.getApprovalSubmission?.(entry.command.commandId) || null;
    if (!outcome && canProveNeverDispatched && persisted?.state === 'prepared') {
      // This inbox has never crossed the durable executing marker, so no local reservation
      // or Gateway send was possible. Close the original command instead of renewing its permit.
      return { kind: 'known_not_applied', reason: 'NEVER_DISPATCHED' };
    }
    return outcome;
  }
  async reconcileQuestion(entry: InboxEntry): Promise<QuestionDecisionOutcome | null> {
    if (entry.command.type !== RemoteQuestion.Command || !entry.localSessionId) return null;
    const outcome = await this.runtime.reconcileQuestionSubmission?.(entry.command.commandId) || null;
    if (outcome) return outcome;
    const persisted = this.decisionInbox(entry);
    // Only this exact durable prepared inbox proves that the authority was never invoked.
    // An executing marker, lost claim token, or missing history must remain unknown.
    if (persisted?.state === 'prepared' && entry.command.claimId && entry.command.claimToken
      && payloadHash(entry.command.request) === entry.command.requestHash
      && persisted.command.requestHash === entry.command.requestHash
      && persisted.command.claimId === entry.command.claimId && persisted.command.claimToken === entry.command.claimToken
      && persisted.localSessionId === entry.localSessionId && persisted.runId === entry.runId
      && sameOwner(persisted.owner, entry.owner) && this.store.remote.hasCompleteExecutionHistory()) {
      return { kind: 'known_not_applied', reason: 'NEVER_DISPATCHED' };
    }
    return null;
  }
  accountChanged(previous: RemoteOwner | null, current: RemoteOwner | null): void {
    if (!previous || sameOwner(previous, current)) return;
    // DSH model credentials are shared by the host. Fence old runs before syncing the new account's credentials.
    for (const row of this.store.remote.sessions(previous)) {
      const run = this.store.remote.run(row.local_id);
      if (run && !terminal.has(run.status)) {
        this.runtime.stopSession(row.local_id);
        this.store.remote.updateRun(row.local_id, 'reconciling');
      }
    }
  }
}
