import { randomUUID } from 'node:crypto';

import { EventEmitter } from 'events';

import type { OpenClawSessionPatch } from '../../../common/openclawSession';
import { UsageOutcome } from '../../../shared/analytics/usage';
import type { ApprovalDecisionOptions, ApprovalDecisionOutcome, ApprovalReconcileOptions, ApprovalState, RemoteInteractionConfiguration } from '../../../shared/cowork/approval';
import type {
  CoworkBtwAbortResponse,
  CoworkBtwSubmitResponse,
} from '../../../shared/cowork/btw';
import type {
  CoworkGoalActionRequest,
  CoworkGoalActionResult,
  CoworkGoalCommandResult,
} from '../../../shared/cowork/goal';
import type { CoworkMessageEditRequest, CoworkMessageVersionSwitchRequest } from '../../../shared/cowork/messageEdit';
import { OpenClawQuestion } from '../../../shared/cowork/openclawQuestion';
import type {
  CoworkPlanState,
  CoworkSessionModesSnapshot,
  CoworkSetPlanModeResult,
} from '../../../shared/cowork/planMode';
import type { CoworkSteerResponse } from '../../../shared/cowork/steer';
import type { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import type { LocalQuestionState, QuestionAnswers, QuestionDecisionOptions, QuestionDecisionOutcome, QuestionStatus } from '../../../shared/remote/questions';
import { type QuestionRegistration, RemoteQuestionError } from '../../remote/remoteQuestionService';
import type { TaskUsageAnalytics } from '../usageAnalytics';
import type { CoworkSteerDispatch } from './types';
import type {
  CoworkAgentEngine,
  CoworkContextUsage,
  CoworkContinueOptions,
  CoworkForkCompactionSummary,
  CoworkRuntime,
  CoworkRuntimeEvents,
  CoworkSessionIdleProof,
  CoworkSessionPatchResult,
  CoworkSessionRecoverySnapshot,
  CoworkStartOptions,
  PermissionRequest,
  PermissionResult,
} from './types';
import { CoworkRuntimeDiagnosticEvent, CoworkRuntimeLifecycleEvent, ENGINE_SWITCHED_CODE } from './types';

type RouterDeps = {
  getCurrentEngine: () => CoworkAgentEngine;
  dshRuntime: CoworkRuntime;
  assertSessionAccess?: (sessionId: string) => void;
  analytics?: TaskUsageAnalytics;
};

export class CoworkEngineRouter extends EventEmitter implements CoworkRuntime {
  private readonly getCurrentEngine: () => CoworkAgentEngine;
  private readonly assertSessionAccess: (sessionId: string) => void;
  private readonly runtime: CoworkRuntime;
  private readonly sessionEngine = new Map<string, CoworkAgentEngine>();
  private readonly requestEngine = new Map<string, CoworkAgentEngine>();
  private readonly requestSession = new Map<string, string>();
  private currentEngine: CoworkAgentEngine;
  private readonly analytics?: TaskUsageAnalytics;

  constructor(deps: RouterDeps) {
    super();
    this.assertSessionAccess = deps.assertSessionAccess ?? (() => undefined);
    this.analytics = deps.analytics;
    this.getCurrentEngine = deps.getCurrentEngine;
    this.runtime = deps.dshRuntime;
    this.currentEngine = this.safeResolveEngine();

    this.bindRuntimeEvents('dsh', deps.dshRuntime);
  }

  override on<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.on(event, listener);
  }

  override off<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.off(event, listener);
  }

  async startSession(sessionId: string, prompt: string, options: CoworkStartOptions = {}): Promise<void> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    const analyticsStarted = this.analytics?.begin(sessionId, options, false);
    try {
      await this.runtime.startSession(sessionId, prompt, options);
    } catch (error) {
      if (analyticsStarted) this.analytics?.end(sessionId, UsageOutcome.Failed, error);
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      throw error;
    }
  }

  async continueSession(sessionId: string, prompt: string, options: CoworkContinueOptions = {}): Promise<void> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    const analyticsStarted = this.analytics?.begin(sessionId, options, true);
    try {
      await this.runtime.continueSession(sessionId, prompt, options);
    } catch (error) {
      if (analyticsStarted) this.analytics?.end(sessionId, UsageOutcome.Failed, error);
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      throw error;
    }
  }

  async setSessionPermissionPreset(preset: DshPermissionPreset, sessionId: string, checkAccess?: () => void): Promise<void> {
    if (!this.runtime.setSessionPermissionPreset) throw new Error('Session permission presets are unavailable.');
    this.assertSessionAccess(sessionId);
    await this.runtime.setSessionPermissionPreset(preset, sessionId, checkAccess, true);
  }

  async forkDshSession(
    sessionId: string,
    atSeq?: number,
    assertCurrent?: () => void,
  ): Promise<{ dshSessionId: string; storedSessionId: string; discard?: () => Promise<void> } | null> {
    if (!this.runtime.forkDshSession) return null;
    return this.runtime.forkDshSession(sessionId, atSeq, assertCurrent);
  }

  async updateQueuedMessage(
    sessionId: string,
    itemId: string,
    action: { kind: 'edit'; content: Array<{ type: 'text'; text: string }> } | { kind: 'remove' } | { kind: 'steer' },
  ): Promise<{ accepted: boolean }> {
    if (!this.runtime.updateQueuedMessage) {
      throw new Error('Queued message update is unavailable.');
    }
    return this.runtime.updateQueuedMessage(sessionId, itemId, action);
  }

  async submitSteer(sessionId: string, text: string, clientSteerId: string, dispatch?: CoworkSteerDispatch): Promise<CoworkSteerResponse> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.submitSteer) {
      throw new Error(`Steer is not supported by engine: ${engine}`);
    }
    return this.runtime.submitSteer(sessionId, text, clientSteerId, dispatch);
  }

  async editMessage(request: CoworkMessageEditRequest, options: CoworkContinueOptions): Promise<void> {
    if (!this.runtime.editMessage) throw new Error('Message editing is unavailable.');
    const started = this.analytics?.begin(request.sessionId, options, true);
    try {
      await this.runtime.editMessage(request, options);
    } catch (error) {
      if (started) this.analytics?.end(request.sessionId, UsageOutcome.Failed, error);
      throw error;
    }
  }

  async recoverMessageEdit(sessionId: string, operationId: string): Promise<void> {
    if (!this.runtime.recoverMessageEdit) throw new Error('Message edit recovery is unavailable.');
    await this.runtime.recoverMessageEdit(sessionId, operationId);
  }

  async switchMessageVersion(request: CoworkMessageVersionSwitchRequest): Promise<string | undefined> {
    if (!this.runtime.switchMessageVersion) throw new Error('Message versions are unavailable.');
    return this.runtime.switchMessageVersion(request);
  }

  async reconcileMessageVersionSwitch(sessionId: string): Promise<void> {
    await this.runtime.reconcileMessageVersionSwitch?.(sessionId);
  }

  hasPendingMessageEdit(sessionId: string): boolean {
    return this.runtime.hasPendingMessageEdit?.(sessionId) ?? false;
  }

  async submitBtw(sessionId: string, question: string, runId: string): Promise<CoworkBtwSubmitResponse> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.submitBtw) {
      throw new Error(`BTW side questions are not supported by engine: ${engine}`);
    }
    return this.runtime.submitBtw(sessionId, question, runId);
  }

  async abortBtw(sessionId: string, runId: string): Promise<CoworkBtwAbortResponse> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.abortBtw) {
      throw new Error(`Stopping BTW side questions is not supported by engine: ${engine}`);
    }
    return this.runtime.abortBtw(sessionId, runId);
  }

  async runGoalCommand(sessionId: string, command: string, checkAccess?: () => void): Promise<CoworkGoalCommandResult> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.runGoalCommand) {
      throw new Error(`Goal commands are not supported by engine: ${engine}`);
    }
    const assertAccess = () => { checkAccess?.(); this.assertSessionAccess(sessionId); };
    assertAccess();
    return this.runtime.runGoalCommand(sessionId, command, assertAccess);
  }

  async runGoalAction(request: CoworkGoalActionRequest, checkAccess?: () => void): Promise<CoworkGoalActionResult> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(request.sessionId, engine);
    if (!this.runtime.runGoalAction) {
      throw new Error(`Goal actions are not supported by engine: ${engine}`);
    }
    const assertAccess = () => { checkAccess?.(); this.assertSessionAccess(request.sessionId); };
    assertAccess();
    return this.runtime.runGoalAction(request, assertAccess);
  }

  async setPlanMode(sessionId: string, active: boolean, checkAccess?: () => void): Promise<CoworkSetPlanModeResult> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.setPlanMode) {
      throw new Error(`Plan mode is not supported by engine: ${engine}`);
    }
    const assertAccess = () => { checkAccess?.(); this.assertSessionAccess(sessionId); };
    assertAccess();
    return this.runtime.setPlanMode(sessionId, active, assertAccess);
  }

  async hydrateSessionModes(sessionId: string, checkAccess?: () => void): Promise<CoworkSessionModesSnapshot> {
    const assertAccess = () => { checkAccess?.(); this.assertSessionAccess(sessionId); };
    assertAccess();
    if (!this.runtime.hydrateSessionModes) {
      return { goal: null, plan: { active: false, pending: false }, live: false };
    }
    return this.runtime.hydrateSessionModes(sessionId, assertAccess);
  }

  getKnownPlanState(sessionId: string): CoworkPlanState | null {
    return this.runtime.getKnownPlanState?.(sessionId) ?? null;
  }

  async patchRemoteSession(...[sessionId, patch, beforeDispatch, operationId, check, localWhenUnbound]: Parameters<NonNullable<CoworkRuntime['patchRemoteSession']>>) {
    this.assertSessionAccess(sessionId);
    if (!this.runtime.patchRemoteSession) throw new Error('Confirmed model selection is unavailable.');
    return this.runtime.patchRemoteSession(sessionId, patch, beforeDispatch, operationId, () => { this.assertSessionAccess(sessionId); check(); }, localWhenUnbound);
  }

  async queryModelOperation(...args: Parameters<NonNullable<CoworkRuntime['queryModelOperation']>>) {
    this.assertSessionAccess(args[0]);
    return this.runtime.queryModelOperation?.(...args) ?? false;
  }

  async patchSession(sessionId: string, patch: OpenClawSessionPatch): Promise<CoworkSessionPatchResult | void> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.patchSession) {
      throw new Error(`Session patch is not supported by engine: ${engine}`);
    }
    return this.runtime.patchSession(sessionId, patch);
  }

  getRecoveryGatewayBootId(): string { return this.runtime.getRecoveryGatewayBootId?.() || ''; }

  getRecoveryGatewayProcessPid(): number | undefined { return this.runtime.getRecoveryGatewayProcessPid?.(); }

  async querySessionRecovery(sessionId: string, gatewayRunId?: string, writerPid?: number, beforeApply?: () => void): Promise<CoworkSessionRecoverySnapshot | null> {
    this.assertSessionAccess(sessionId);
    return this.runtime.querySessionRecovery?.(sessionId, gatewayRunId, writerPid, () => {
      this.assertSessionAccess(sessionId); beforeApply?.();
    }) ?? null;
  }

  async querySessionIdle(
    sessionId: string,
    options?: { allowOrphanedOpenTurn?: boolean },
    beforeApply?: () => void,
  ): Promise<CoworkSessionIdleProof | null> {
    this.assertSessionAccess(sessionId);
    return this.runtime.querySessionIdle?.(sessionId, options, () => {
      this.assertSessionAccess(sessionId); beforeApply?.();
    }) ?? null;
  }

  restoreSessionObservation(sessionId: string, remoteRunId: string, snapshot: CoworkSessionRecoverySnapshot, beforeApply?: () => void): boolean | Promise<boolean> {
    this.assertSessionAccess(sessionId);
    return this.runtime.restoreSessionObservation?.(sessionId, remoteRunId, snapshot, () => {
      this.assertSessionAccess(sessionId); beforeApply?.();
    }) ?? false;
  }

  async reconcileTerminalActiveTurn(
    sessionId: string,
    gatewayRunId: string,
    status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted',
    beforeApply?: () => void,
  ): Promise<boolean> {
    this.assertSessionAccess(sessionId);
    return this.runtime.reconcileTerminalActiveTurn?.(sessionId, gatewayRunId, status, () => {
      this.assertSessionAccess(sessionId); beforeApply?.();
    }) ?? false;
  }

  async getContextUsage(sessionId: string): Promise<CoworkContextUsage | null> {
    if (!this.runtime.getContextUsage) {
      return null;
    }
    return this.runtime.getContextUsage(sessionId);
  }

  async compactContext(sessionId: string, startedAt?: number): Promise<{ compacted: boolean; reason?: string; usage?: CoworkContextUsage | null }> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.compactContext) {
      throw new Error(`Context compaction is not supported by engine: ${engine}`);
    }
    return this.runtime.compactContext(sessionId, startedAt);
  }

  async resetSessionContext(
    sessionId: string,
  ): Promise<{ previousDshSessionId: string | null; nextDshSessionId: string | null }> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.resetSessionContext) {
      return { previousDshSessionId: null, nextDshSessionId: null };
    }
    return this.runtime.resetSessionContext(sessionId);
  }

  async getForkCompactionSummary(sessionId: string, beforeCreatedAt?: number): Promise<CoworkForkCompactionSummary | null> {
    if (!this.runtime.getForkCompactionSummary) {
      return null;
    }
    return this.runtime.getForkCompactionSummary(sessionId, beforeCreatedAt);
  }

  async cancelSessionConfirmed(sessionId: string, timeoutMs?: number, checkAccess?: () => void,
    checkReturnedInput?: (requestId: string) => void): Promise<boolean> {
    const check = () => { this.assertSessionAccess(sessionId); checkAccess?.(); };
    check();
    if (!this.runtime.cancelSessionConfirmed) return false;
    return this.runtime.cancelSessionConfirmed(sessionId, timeoutMs, check, checkReturnedInput);
  }

  async respondToPermissionConfirmed(requestId: string, result: PermissionResult, options?: ApprovalDecisionOptions): Promise<ApprovalDecisionOutcome> {
    const sessionId = this.runtime.getPermissionState?.(requestId)?.sessionId ?? this.requestSession.get(requestId);
    if (!sessionId) return { kind: 'known_not_applied', reason: 'APPROVAL_STALE' };
    this.assertSessionAccess(sessionId);
    if (!this.runtime.respondToPermissionConfirmed) throw new Error('Confirmed approval unavailable');
    const actual = options ?? { submissionId: randomUUID(), source: 'desktop' as const };
    return this.runtime.respondToPermissionConfirmed(requestId, result, { ...actual, beforeDispatch: async () => {
      this.assertSessionAccess(sessionId);
      await actual.beforeDispatch?.();
      this.assertSessionAccess(sessionId);
    }, onDispatch: () => {
      actual.onDispatch?.();
      this.analytics?.permissionResolved(sessionId, requestId, result.behavior);
    } });
  }

  registerQuestion(input: QuestionRegistration): LocalQuestionState | null { return this.runtime.registerQuestion?.(input) ?? null; }
  settleQuestion(id: string, result: { status: Exclude<QuestionStatus, 'pending'>; answers?: QuestionAnswers }): void { this.runtime.settleQuestion?.(id, result); }
  getQuestionState(id: string): LocalQuestionState | null { return this.runtime.getQuestionState?.(id) ?? null; }
  reconcileQuestionSubmission(id: string): Promise<QuestionDecisionOutcome | null> { return this.runtime.reconcileQuestionSubmission?.(id) ?? Promise.resolve(null); }
  async respondToQuestionConfirmed(id: string, result: PermissionResult, options?: QuestionDecisionOptions): Promise<QuestionDecisionOutcome> {
    const state = this.getQuestionState(id);
    if (!state || !this.runtime.respondToQuestionConfirmed) return { kind: 'known_not_applied', reason: 'QUESTION_UNAVAILABLE' };
    this.assertSessionAccess(state.sessionId);
    const actual = options ?? { submissionId: randomUUID(), source: 'desktop' as const };
    return this.runtime.respondToQuestionConfirmed(id, result, { ...actual, beforeDispatch: async () => {
      this.assertSessionAccess(state.sessionId); await actual.beforeDispatch?.(); this.assertSessionAccess(state.sessionId);
      this.analytics?.permissionResolved(state.sessionId, state.requestId, result.behavior);
    } });
  }

  getPermissionState(id: string): ApprovalState | null { return this.runtime.getPermissionState?.(id) ?? null; }
  getApprovalSubmission(id: string): ApprovalDecisionOutcome | null { return this.runtime.getApprovalSubmission?.(id) ?? null; }
  reconcileApprovalSubmission(id: string, options?: ApprovalReconcileOptions): Promise<ApprovalDecisionOutcome | null> { return this.runtime.reconcileApprovalSubmission?.(id, options) ?? Promise.resolve(null); }
  configureDualApproval(configuration: RemoteInteractionConfiguration): void { this.runtime.configureDualApproval?.(configuration); }
  supportsRemoteTurns(): boolean { return this.runtime.supportsRemoteTurns?.() ?? false; }
  supportsLocalTurnEvidence(): boolean { return this.runtime.supportsLocalTurnEvidence?.() ?? this.supportsRemoteTurns(); }
  supportsRemoteQuestions(): boolean { return this.runtime.supportsRemoteQuestions?.() ?? false; }
  probeRemoteDecisions(): Promise<boolean> { return this.runtime.probeRemoteDecisions?.() ?? Promise.resolve(false); }
  supportsDualApproval(): boolean { return this.runtime.supportsDualApproval?.() ?? false; }
  expirePermissions(now?: number): void { this.runtime.expirePermissions?.(now); }
  closeSessionPermissions(id: string, runId: string | null, status?: 'cancelled' | 'expired' | 'superseded'): void { this.runtime.closeSessionPermissions?.(id, runId, status); }
  isLocalOnlyInteraction(id: string): boolean { return this.runtime.isLocalOnlyInteraction?.(id) === true; }
  listPendingPermissions(): Array<{ sessionId: string; request: PermissionRequest }> { return this.runtime.listPendingPermissions?.() ?? []; }

  async stopDesktopSession(sessionId: string, checkAccess?: () => void): Promise<boolean> {
    if (this.runtime.stopDesktopSession) return this.runtime.stopDesktopSession(sessionId, checkAccess);
    this.stopSession(sessionId);
    return !this.runtime.isSessionActive(sessionId);
  }

  stopSession(sessionId: string): void {
    this.analytics?.end(sessionId, UsageOutcome.Cancelled);
    this.runtime.stopSession(sessionId);
    this.sessionEngine.delete(sessionId);
    this.clearRequestEngineBySession(sessionId);
  }

  stopAllSessions(): void {
    this.analytics?.stopAll();
    this.runtime.stopAllSessions();
    this.sessionEngine.clear();
    this.requestEngine.clear();
    this.requestSession.clear();
  }

  respondToPermission(requestId: string, result: PermissionResult): void | Promise<void> {
    if (this.getQuestionState(requestId)) {
      return this.respondToQuestionConfirmed(requestId, result).then(outcome => {
        if (outcome.kind !== 'confirmed') throw new RemoteQuestionError(outcome);
      });
    }
    const analyticsSession = this.requestSession.get(requestId);
    if (analyticsSession) this.assertSessionAccess(analyticsSession);
    if (analyticsSession) this.analytics?.permissionResolved(analyticsSession, requestId, result.behavior);
    if (requestId.startsWith(OpenClawQuestion.RequestIdPrefix)) {
      // Native answers must be acknowledged before the renderer dismisses the question.
      return this.runtime.respondToPermission(requestId, result);
    }
    const engine = this.requestEngine.get(requestId);
    if (engine) {
      const response = this.runtime.respondToPermission(requestId, result);
      if (result.behavior === 'allow' || result.behavior === 'deny') {
        this.requestEngine.delete(requestId);
        this.requestSession.delete(requestId);
      }
      return response;
    }

    return this.runtime.respondToPermission(requestId, result);
  }

  isSessionActive(sessionId: string): boolean {
    return this.runtime.isSessionActive(sessionId);
  }

  getTurnRunIds(sessionId: string): string[] {
    return this.runtime.getTurnRunIds?.(sessionId) ?? [];
  }

  getPendingQuestions() {
    return this.runtime.getPendingQuestions?.() ?? [];
  }

  getActiveSessionIds(): string[] {
    return Array.from(this.sessionEngine.keys())
      .filter((sessionId) => this.runtime.isSessionActive(sessionId));
  }

  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null {
    return this.runtime.getSessionConfirmationMode(sessionId);
  }

  async deleteSubagentSession(parentSessionId: string, runId: string): Promise<boolean> {
    if (!this.runtime.deleteSubagentSession) {
      return false;
    }
    return this.runtime.deleteSubagentSession(parentSessionId, runId);
  }

  onSessionDeleted(sessionId: string): void {
    this.sessionEngine.delete(sessionId);
    this.clearRequestEngineBySession(sessionId);
    this.runtime.onSessionDeleted?.(sessionId);
  }

  handleEngineConfigChanged(nextEngine: CoworkAgentEngine): void {
    if (nextEngine === this.currentEngine) {
      return;
    }

    this.currentEngine = nextEngine;
    const activeSessionIds = Array.from(this.sessionEngine.keys())
      .filter((sessionId) => this.runtime.isSessionActive(sessionId));
    this.stopAllSessions();

    activeSessionIds.forEach((sessionId) => {
      this.emit('error', sessionId, ENGINE_SWITCHED_CODE);
    });
  }

  private bindRuntimeEvents(engine: CoworkAgentEngine, runtime: CoworkRuntime): void {
    runtime.on(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, (id, requestId) => this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, id, requestId));
    runtime.on(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, (id, requestId) => this.emit(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, id, requestId));
    runtime.on(CoworkRuntimeLifecycleEvent.GatewayReady, () => this.emit(CoworkRuntimeLifecycleEvent.GatewayReady));
    runtime.on('permissionState', (id, state) => this.emit('permissionState', id, state));
    runtime.on('runTermination', (...args) => this.emit('runTermination', ...args));
    runtime.on('message', (sessionId, message, beforeMessageId) => {
      this.analytics?.message(sessionId, message);
      this.sessionEngine.set(sessionId, engine);
      this.emit('message', sessionId, message, beforeMessageId);
    });

    runtime.on('messageUpdate', (sessionId, messageId, content, metadata) => {
      this.analytics?.update(sessionId, messageId, metadata);
      this.sessionEngine.set(sessionId, engine);
      this.emit('messageUpdate', sessionId, messageId, content, metadata);
    });

    runtime.on('sessionStatus', (sessionId, status) => {
      if (status === 'running') {
        this.sessionEngine.set(sessionId, engine);
      }
      this.emit('sessionStatus', sessionId, status);
    });

    runtime.on('btwResult', (sessionId, result) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('btwResult', sessionId, result);
    });

    runtime.on('goalUpdate', (sessionId, goal) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('goalUpdate', sessionId, goal);
    });

    runtime.on('planUpdate', (sessionId, plan) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('planUpdate', sessionId, plan);
    });

    runtime.on('contextUsageUpdate', (sessionId, usage) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('contextUsageUpdate', sessionId, usage);
    });

    runtime.on('contextMaintenance', (sessionId, ...args) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('contextMaintenance', sessionId, ...args);
    });

    runtime.on('permissionRequest', (sessionId, request) => {
      this.analytics?.permission(sessionId, request);
      this.sessionEngine.set(sessionId, engine);
      this.requestEngine.set(request.requestId, engine);
      this.requestSession.set(request.requestId, sessionId);
      this.emit('permissionRequest', sessionId, request);
    });

    runtime.on('permissionResolved', (sessionId, requestId) => {
      this.analytics?.permissionResolved(sessionId, requestId);
      this.requestEngine.delete(requestId);
      this.requestSession.delete(requestId);
      this.emit('permissionResolved', sessionId, requestId);
    });

    runtime.on('complete', (sessionId, claudeSessionId, ...options) => {
      this.analytics?.end(sessionId, UsageOutcome.Completed);
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      this.emit('complete', sessionId, claudeSessionId, ...options);
    });

    runtime.on('error', (sessionId, error, ...options) => {
      this.analytics?.end(sessionId, UsageOutcome.Failed, error);
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      this.emit('error', sessionId, error, ...options);
    });

    runtime.on('sessionStopped', (sessionId, turn) => {
      this.analytics?.end(sessionId, UsageOutcome.Cancelled);
      this.emit('sessionStopped', sessionId, turn);
    });
  }

  private clearRequestEngineBySession(sessionId: string): void {
    for (const [requestId, requestSessionId] of this.requestSession.entries()) {
      if (requestSessionId !== sessionId) continue;
      this.requestSession.delete(requestId);
      this.requestEngine.delete(requestId);
    }
  }

  private safeResolveEngine(): CoworkAgentEngine {
    this.currentEngine = this.getCurrentEngine();
    return this.currentEngine;
  }
}
