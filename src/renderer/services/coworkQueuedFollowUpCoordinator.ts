import { formatCoworkImageAttachmentLimit } from '../../shared/cowork/imageAttachments';
import {
  type CoworkPendingSteer,
  CoworkSteerDelivery,
  CoworkSteerRejectReason,
  type CoworkSteerRequest,
  type CoworkSteerResponse,
  CoworkSteerStatus,
  CoworkStopPhase,
} from '../../shared/cowork/steer';
import { buildCoworkContinuationSystemPrompt } from '../components/cowork/skillSystemPrompt';
import type { AppDispatch, RootState } from '../store';
import {
  beginStopRequest,
  markStopUnconfirmed,
  removePendingSteer,
  removeRejectedSteer,
  setDraftKitIds,
  setDraftSkillIds,
  setSteerDelivery,
  updateSteerStatus,
} from '../store/slices/coworkSlice';
import { clearActiveKits } from '../store/slices/kitSlice';
import { clearActiveSkills } from '../store/slices/skillSlice';
import type { CoworkContinueOptions, CoworkSessionStatus } from '../types/cowork';
import { CoworkSessionStatusValue } from '../types/cowork';
import {
  CoworkPromptPayloadFailureCode,
  prepareCoworkPromptPayload,
} from './coworkPromptPayload';
import { displayedStopTarget } from './desktopStop';
import { i18nService } from './i18n';
import { activeTurnMessage, getNextTurnReason, hasUnsettledMedia, selectQueuedFollowUp } from './queuedFollowUpSelection';

// Allow the runtime's 5s cancellation check to settle before giving up on IPC.
const STOP_REPLY_TIMEOUT_MS = 8000;
const STOP_EVENT_TIMEOUT_MS = 3000;

export const CoworkQueuedFollowUpTrigger = {
  Completed: 'completed',
  Click: 'click',
} as const;
export type CoworkQueuedFollowUpTrigger =
  typeof CoworkQueuedFollowUpTrigger[keyof typeof CoworkQueuedFollowUpTrigger];

interface CoworkQueuedFollowUpCoordinatorDependencies {
  getState: () => RootState;
  dispatch: AppDispatch;
  continueSession: (options: CoworkContinueOptions) => Promise<boolean>;
  submitSteer: (options: CoworkSteerRequest) => Promise<CoworkSteerResponse>;
  stopSession: (sessionId: string, requestId: number) => Promise<boolean>;
  log: (level: 'debug' | 'warn' | 'error', message: string, error?: unknown) => void;
  preparePromptPayload?: typeof prepareCoworkPromptPayload;
}

interface QueuedFollowUpOperation {
  steerId: string;
  cancelled: boolean;
  steering: boolean;
  completed: boolean;
  waitingForStop?: () => void;
  cancelStopWait?: () => void;
}

export const isQueuedSteerAccountCurrent = (
  queuedSteer: Pick<CoworkPendingSteer, 'ownerAccountKey' | 'accountGeneration'>,
  authState: Pick<RootState['auth'], 'ownerAccountKey' | 'accountGeneration'>,
): boolean => (
  queuedSteer.ownerAccountKey === authState.ownerAccountKey
  && queuedSteer.accountGeneration === authState.accountGeneration
);

export class CoworkQueuedFollowUpCoordinator {
  private readonly inFlightBySessionId = new Map<string, QueuedFollowUpOperation>();
  private readonly startingQueuedTurnSessionIds = new Set<string>();
  private readonly pausedAfterStop = new Set<string>();
  private stopSequence = 0;

  constructor(private readonly dependencies: CoworkQueuedFollowUpCoordinatorDependencies) {}

  handleSessionRunning(sessionId: string, newTurn = false): void {
    if (newTurn) {
      this.pausedAfterStop.delete(sessionId);
      if (this.inFlightBySessionId.get(sessionId)?.waitingForStop) this.cancelPendingClick(sessionId);
    }
    if (!this.startingQueuedTurnSessionIds.delete(sessionId)) return;
    this.dependencies.log(
      'debug',
      `queued follow-up turn entered running state; session=${sessionId}.`,
    );
  }

  private clearWaitingSteers(sessionId: string): void {
    // DSH owns admitted next-step inputs. Never replay them from the local FIFO.
    for (const item of this.dependencies.getState().cowork.pendingSteers[sessionId] ?? []) {
      if (item.delivery === CoworkSteerDelivery.Waiting) {
        this.dependencies.dispatch(removePendingSteer({ sessionId, steerId: item.id }));
      }
    }
  }

  handleSessionCompleted(sessionId: string): void {
    this.clearWaitingSteers(sessionId);
    this.inFlightBySessionId.get(sessionId)?.waitingForStop?.();
    // Stop may settle as natural completion. Late chunks and duplicate completions
    // from that turn must not start a queued follow-up.
    if (this.pausedAfterStop.has(sessionId)) return;
    const active = this.inFlightBySessionId.get(sessionId);
    if (active?.steering) {
      active.completed = true;
      return;
    }
    if (this.startingQueuedTurnSessionIds.has(sessionId)) {
      this.dependencies.log(
        'debug',
        `ignored stale completion while a queued follow-up turn is starting; session=${sessionId}.`,
      );
      return;
    }
    void this.submit(sessionId, undefined, CoworkQueuedFollowUpTrigger.Completed);
  }

  handleSessionError(sessionId: string): void {
    this.cancelPendingClick(sessionId);
    this.clearWaitingSteers(sessionId);
    this.startingQueuedTurnSessionIds.delete(sessionId);
  }

  // A lost or late admission response can leave the old click in the FIFO.
  // The durable draft now owns it. Do not touch unrelated queued messages.
  handleRecoveredSteers(sessionId: string, ids: string[]): void {
    const active = this.inFlightBySessionId.get(sessionId);
    if (active?.steering && ids.includes(active.steerId)) this.cancelPendingClick(sessionId);
    for (const steerId of ids) {
      this.dependencies.dispatch(removePendingSteer({ sessionId, steerId }));
      this.dependencies.dispatch(removeRejectedSteer({ sessionId, steerId }));
    }
  }

  handleSessionIdle(sessionId: string): void {
    this.clearWaitingSteers(sessionId);
    this.startingQueuedTurnSessionIds.delete(sessionId);
    const active = this.inFlightBySessionId.get(sessionId);
    if (active?.waitingForStop) active.waitingForStop();
    else this.cancelPendingClick(sessionId);
  }

  handleStopRequested(sessionId: string, runId?: string): number | undefined {
    return this.beginStop(sessionId, runId);
  }

  private beginStop(sessionId: string, runId?: string, continuation?: QueuedFollowUpOperation): number | undefined {
    if (this.dependencies.getState().cowork.stopRequests[sessionId]?.phase === CoworkStopPhase.Requesting) return;
    const id = ++this.stopSequence;
    this.dependencies.dispatch(beginStopRequest({ sessionId, id, runId }));
    // Also protect messages queued after the click but before the engine replies.
    this.pausedAfterStop.add(sessionId);
    if (!continuation) this.cancelPendingClick(sessionId);
    return id;
  }

  handleStopUnconfirmed(sessionId: string, id: number): boolean {
    if (this.dependencies.getState().cowork.stopRequests[sessionId]?.id !== id) return false;
    this.dependencies.dispatch(markStopUnconfirmed({ sessionId, id }));
    return true;
  }

  private cancelPendingClick(sessionId: string): void {
    const active = this.inFlightBySessionId.get(sessionId);
    if (active) {
      active.cancelled = true;
      active.cancelStopWait?.();
    }
  }

  clearSession(sessionId: string): void {
    this.handleSessionError(sessionId);
    this.pausedAfterStop.delete(sessionId);
    this.inFlightBySessionId.delete(sessionId);
  }

  submitSelected(sessionId: string, steerId: string, interruptTurnId?: string): Promise<boolean> {
    if (this.dependencies.getState().cowork.stopRequests[sessionId]) return Promise.resolve(false);
    const rejected = this.dependencies.getState().cowork.rejectedSteers[sessionId]?.find(item => item.id === steerId);
    if (rejected) {
      if (this.inFlightBySessionId.has(sessionId) || !this.isQueuedSteerCurrent(rejected)) return Promise.resolve(false);
      this.dependencies.dispatch(updateSteerStatus({ sessionId, steerId, status: CoworkSteerStatus.Pending }));
    }
    return this.submit(sessionId, steerId, CoworkQueuedFollowUpTrigger.Click, interruptTurnId);
  }

  private async stopForContinuation(sessionId: string, turnId: string, operation: QueuedFollowUpOperation): Promise<boolean> {
    const { currentSession, stopRequests, compactingSessionIds, contextMaintenanceSessionIds, pendingPermissions } =
      this.dependencies.getState().cowork;
    const trace = `session=${sessionId}; id=${operation.steerId}; turn=${turnId}`;
    if (currentSession?.id !== sessionId || currentSession.status !== CoworkSessionStatusValue.Running
      || activeTurnMessage(currentSession)?.id !== turnId || stopRequests[sessionId]
      || compactingSessionIds.includes(sessionId) || contextMaintenanceSessionIds.includes(sessionId)
      || pendingPermissions.some(item => item.sessionId === sessionId) || hasUnsettledMedia(currentSession.messages)) {
      this.dependencies.log('debug', `stop skipped after rechecking turn and permissions; ${trace}.`);
      return false;
    }

    // The stream transition can arrive before or after the IPC acknowledgement.
    const id = this.beginStop(sessionId, displayedStopTarget(currentSession).runId, operation);
    if (id === undefined) return false;
    const observed = new Promise<boolean>(resolve => { operation.waitingForStop = () => resolve(true); });
    const cancelled = new Promise<boolean>(resolve => { operation.cancelStopWait = () => resolve(false); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitFor = (signal: Promise<boolean>, timeout: number) => {
      clearTimeout(timer);
      const expired = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeout); });
      return Promise.race([signal, cancelled, expired]);
    };
    try {
      const accepted = await waitFor(this.dependencies.stopSession(sessionId, id), STOP_REPLY_TIMEOUT_MS);
      const stopped = accepted && await waitFor(observed, STOP_EVENT_TIMEOUT_MS);
      const state = this.dependencies.getState().cowork;
      const session = state.currentSession;
      const ready = stopped && !operation.cancelled && session?.id === sessionId && !state.stopRequests[sessionId]
        && activeTurnMessage(session)?.id === turnId && !hasUnsettledMedia(session.messages)
        && (session.status === CoworkSessionStatusValue.Idle || session.status === CoworkSessionStatusValue.Completed);
      this.dependencies.log(ready || operation.cancelled ? 'debug' : 'warn',
        `stop for queued input; ${trace}; request=${id}; accepted=${accepted}; observed=${stopped}; ready=${ready}.`);
      return ready;
    } catch (error) {
      this.dependencies.log('warn', `stop failed; queued input retained; ${trace}; request=${id}.`, error);
      return false;
    } finally {
      clearTimeout(timer);
      operation.waitingForStop = undefined;
      operation.cancelStopWait = undefined;
      if (this.dependencies.getState().cowork.stopRequests[sessionId]?.phase === CoworkStopPhase.Requesting) {
        this.handleStopUnconfirmed(sessionId, id);
      }
    }
  }

  private async submit(
    sessionId: string,
    requestedSteerId: string | undefined,
    trigger: CoworkQueuedFollowUpTrigger,
    interruptTurnId?: string,
  ): Promise<boolean> {
    if (this.inFlightBySessionId.has(sessionId)) {
      this.dependencies.log(
        'debug',
        `ignored queued follow-up submit because another item is in flight; `
        + `session=${sessionId}; activeId=${this.inFlightBySessionId.get(sessionId)?.steerId}.`,
      );
      return false;
    }

    const state = this.dependencies.getState();
    const queuedSteer = selectQueuedFollowUp(
      state.cowork.pendingSteers[sessionId] ?? [],
      requestedSteerId,
    );
    if (!queuedSteer) {
      if (requestedSteerId) {
        this.dependencies.log(
          'warn',
          `ignored queued follow-up submit because the item is missing; `
          + `session=${sessionId}; id=${requestedSteerId}; trigger=${trigger}.`,
        );
      }
      return false;
    }
    if (!this.isQueuedSteerCurrent(queuedSteer)) {
      this.removeQueuedSteerIfUnchanged(queuedSteer);
      this.dependencies.log(
        'warn',
        `discarded queued follow-up because the authenticated account changed; `
        + `session=${sessionId}; id=${queuedSteer.id}; trigger=${trigger}.`,
      );
      return false;
    }

    const steering = trigger === CoworkQueuedFollowUpTrigger.Click
      && this.getSessionStatus(sessionId) === CoworkSessionStatusValue.Running;
    const session = state.cowork.currentSession;
    const turn = steering && session?.id === sessionId ? activeTurnMessage(session) : undefined;
    const interrupt = steering && getNextTurnReason(queuedSteer, turn);
    if (queuedSteer.delivery || (steering && this.pausedAfterStop.has(sessionId))) return false;
    if ((interrupt && !interruptTurnId) || (steering && interruptTurnId && turn?.id !== interruptTurnId)) {
      this.dependencies.log('debug', `ignored stale direction change; session=${sessionId}; id=${queuedSteer.id}.`);
      return false;
    }
    if (trigger === CoworkQueuedFollowUpTrigger.Click) this.pausedAfterStop.delete(sessionId);
    const steerId = queuedSteer.id;
    const operation: QueuedFollowUpOperation = { steerId, cancelled: false, steering, completed: false };
    this.inFlightBySessionId.set(sessionId, operation);
    this.dependencies.dispatch(setSteerDelivery({ sessionId, steerId, delivery: CoworkSteerDelivery.Sending }));
    this.dependencies.log(
      'debug',
      `preparing queued follow-up; session=${sessionId}; id=${queuedSteer.id}; `
      + `trigger=${trigger}; steering=${steering}; restart=${interrupt || false}; attachments=${queuedSteer.attachments?.length ?? 0}.`,
    );

    try {
      const preparePayload = this.dependencies.preparePromptPayload ?? prepareCoworkPromptPayload;
      const prepared = await preparePayload({
        basePrompt: queuedSteer.text,
        attachments: queuedSteer.attachments ?? [],
        selectedTextSnippets: queuedSteer.selectedTextSnippets ?? [],
        modelSupportsImage: queuedSteer.modelSupportsImage === true,
        readFileAsDataUrl: async (path) => {
          try {
            const result = await window.electron.dialog.readFileAsDataUrl(path);
            if (!result.success || !result.dataUrl) {
              this.dependencies.log(
                'warn',
                `could not rehydrate queued image attachment; `
                + `session=${sessionId}; id=${queuedSteer.id}.`,
              );
            }
            return result;
          } catch (error) {
            this.dependencies.log(
              'warn',
              `queued image attachment rehydration failed; `
              + `session=${sessionId}; id=${queuedSteer.id}.`,
            );
            throw error;
          }
        },
        fileLabel: i18nService.t('inputFileLabel'),
        folderLabel: i18nService.t('inputFolderLabel'),
      });
      if (operation.cancelled) {
        this.dependencies.log(
          'debug',
          `cancelled queued follow-up because its session was cleared during preparation; `
          + `session=${sessionId}; id=${queuedSteer.id}.`,
        );
        return false;
      }
      if (!this.isQueuedSteerCurrent(queuedSteer)) {
        this.removeQueuedSteerIfUnchanged(queuedSteer);
        this.dependencies.log(
          'warn',
          `discarded queued follow-up because the authenticated account changed during preparation; `
          + `session=${sessionId}; id=${queuedSteer.id}.`,
        );
        return false;
      }
      if (!prepared.success) {
        this.rejectPreparationFailure(queuedSteer, prepared.failure);
        return false;
      }

      const stillQueued = selectQueuedFollowUp(
        this.dependencies.getState().cowork.pendingSteers[sessionId] ?? [],
        queuedSteer.id,
      );
      if (!stillQueued) {
        this.dependencies.log(
          'warn',
          `cancelled queued follow-up submit because the item was removed during preparation; `
          + `session=${sessionId}; id=${queuedSteer.id}.`,
        );
        return false;
      }
      if (
        stillQueued.ownerAccountKey !== queuedSteer.ownerAccountKey
        || stillQueued.accountGeneration !== queuedSteer.accountGeneration
        || !this.isQueuedSteerCurrent(queuedSteer)
      ) {
        this.removeQueuedSteerIfUnchanged(queuedSteer);
        return false;
      }

      const { finalPrompt, mediaReferences, ...input } = prepared.payload;
      const content = {
        imageAttachments: input.imageAttachments ?? queuedSteer.imageAttachments,
        stagedAttachments: input.stagedAttachments ?? queuedSteer.stagedAttachments,
        selectedTextSnippets: input.selectedTextSnippets,
        browserAnnotations: queuedSteer.browserAnnotations,
      };
      if (interrupt && interruptTurnId && !operation.completed) {
        if (!await this.stopForContinuation(sessionId, interruptTurnId, operation)) return false;
        if (!this.isQueuedSteerCurrent(queuedSteer) || operation.cancelled
          || !selectQueuedFollowUp(this.dependencies.getState().cowork.pendingSteers[sessionId] ?? [], steerId)) return false;
        operation.steering = false;
        this.pausedAfterStop.delete(sessionId);
      }
      if (operation.steering && !operation.completed) {
        // A media reference changes the bound media context and needs ordinary submission.
        if (mediaReferences?.length) return false;
        const result = await this.dependencies.submitSteer({
          ...content, sessionId, clientSteerId: steerId, text: finalPrompt, activeOnly: true,
        });
        this.dependencies.log('debug', `steer reply; session=${sessionId}; id=${steerId}; `
          + `status=${result.status}; reason=${result.reason ?? ''}; awaitingStep=${!!result.awaitingStep}.`);
        if (!this.isQueuedSteerCurrent(queuedSteer)) {
          this.removeQueuedSteerIfUnchanged(queuedSteer);
          return false;
        }
        if (result.success && result.status === CoworkSteerStatus.Accepted) {
          if (result.awaitingStep && !operation.cancelled && !operation.completed) {
            this.dependencies.dispatch(setSteerDelivery({ sessionId, steerId, delivery: CoworkSteerDelivery.Waiting }));
          } else {
            this.dependencies.dispatch(removePendingSteer({ sessionId, steerId }));
          }
          return true;
        }
        if (operation.cancelled) return false;
        if (result.reason === CoworkSteerRejectReason.StopPending) {
          if (this.getSessionStatus(sessionId) === CoworkSessionStatusValue.Running) {
            const id = this.handleStopRequested(sessionId);
            if (id !== undefined) this.handleStopUnconfirmed(sessionId, id);
          }
          return false;
        }
        if (result.reason !== CoworkSteerRejectReason.NoActiveTurn) {
          this.dependencies.dispatch(updateSteerStatus({
            sessionId, steerId, status: CoworkSteerStatus.Rejected, error: result.error, reason: result.reason,
          }));
          return false;
        }
      }
      // A stop or a new running turn must not turn a late click into a second submission.
      if (operation.steering && this.getSessionStatus(sessionId) !== CoworkSessionStatusValue.Completed) return false;

      operation.steering = false;
      this.startingQueuedTurnSessionIds.add(sessionId);
      const sent = await this.dependencies.continueSession({
        sessionId,
        prompt: finalPrompt,
        ...(queuedSteer.collaborationMode ? { collaborationMode: queuedSteer.collaborationMode } : {}),
        systemPrompt: buildCoworkContinuationSystemPrompt(
          queuedSteer.skillPrompt,
          this.dependencies.getState().cowork.config.systemPrompt,
        ),
        activeSkillIds: queuedSteer.activeSkillIds,
        runtimeSkillIds: queuedSteer.runtimeSkillIds,
        kitIds: queuedSteer.kitIds,
        kitReferences: queuedSteer.kitReferences,
        resolvedKitCapabilities: queuedSteer.resolvedKitCapabilities,
        ...content,
        localInput: input.localInput,
        mediaSelection: queuedSteer.mediaSelection,
        mediaReferences,
      });
      if ((operation.cancelled && !sent) || !this.isQueuedSteerCurrent(queuedSteer)) {
        this.startingQueuedTurnSessionIds.delete(sessionId);
        if (!this.isQueuedSteerCurrent(queuedSteer)) {
          this.removeQueuedSteerIfUnchanged(queuedSteer);
        }
        return false;
      }
      if (!sent) {
        this.startingQueuedTurnSessionIds.delete(sessionId);
        this.dependencies.dispatch(updateSteerStatus({
          sessionId,
          steerId: queuedSteer.id,
          status: CoworkSteerStatus.Rejected,
          error: i18nService.t('coworkSteerRejected'),
          reason: CoworkSteerRejectReason.RuntimeRejected,
        }));
        return false;
      }

      this.dependencies.dispatch(removePendingSteer({ sessionId, steerId: queuedSteer.id }));
      if ((queuedSteer.selectedSkillIds?.length ?? 0) > 0 || (queuedSteer.kitIds?.length ?? 0) > 0) {
        this.dependencies.dispatch(setDraftSkillIds({ draftKey: sessionId, skillIds: [] }));
        this.dependencies.dispatch(setDraftKitIds({ draftKey: sessionId, kitIds: [] }));
        if (this.dependencies.getState().cowork.currentSession?.id === sessionId) {
          this.dependencies.dispatch(clearActiveSkills());
          this.dependencies.dispatch(clearActiveKits());
        }
      }
      this.dependencies.log(
        'debug',
        `submitted queued follow-up; session=${sessionId}; id=${queuedSteer.id}; trigger=${trigger}.`,
      );
      return true;
    } catch (error) {
      this.startingQueuedTurnSessionIds.delete(sessionId);
      this.dependencies.log(
        'error',
        `failed to submit queued follow-up; session=${sessionId}; id=${queuedSteer.id}; trigger=${trigger}.`,
        error,
      );
      if (!this.isQueuedSteerCurrent(queuedSteer)) {
        this.removeQueuedSteerIfUnchanged(queuedSteer);
        return false;
      }
      if (operation.cancelled) return false;
      this.dependencies.dispatch(updateSteerStatus({
        sessionId,
        steerId: queuedSteer.id,
        status: CoworkSteerStatus.Rejected,
        error: error instanceof Error ? error.message : i18nService.t('coworkSteerRejected'),
        reason: CoworkSteerRejectReason.Unknown,
      }));
      return false;
    } finally {
      if (this.inFlightBySessionId.get(sessionId) === operation) {
        this.inFlightBySessionId.delete(sessionId);
        const pending = this.dependencies.getState().cowork.pendingSteers[sessionId]?.find(item => item.id === steerId);
        if (pending?.delivery === CoworkSteerDelivery.Sending && this.isQueuedSteerCurrent(pending)) {
          this.dependencies.dispatch(setSteerDelivery({ sessionId, steerId }));
        }
        if (operation.steering && operation.completed && !operation.cancelled
          && this.getSessionStatus(sessionId) === CoworkSessionStatusValue.Completed) {
          this.handleSessionCompleted(sessionId);
        }
      }
    }
  }

  private getSessionStatus(sessionId: string): CoworkSessionStatus | undefined {
    const state = this.dependencies.getState().cowork;
    if (state.currentSession?.id === sessionId) {
      return state.currentSession.status;
    }
    return state.sessions.find(session => session.id === sessionId)?.status;
  }

  private isQueuedSteerCurrent(queuedSteer: CoworkPendingSteer): boolean {
    return isQueuedSteerAccountCurrent(
      queuedSteer,
      this.dependencies.getState().auth,
    );
  }

  private removeQueuedSteerIfUnchanged(queuedSteer: CoworkPendingSteer): void {
    const current = selectQueuedFollowUp(
      this.dependencies.getState().cowork.pendingSteers[queuedSteer.sessionId] ?? [],
      queuedSteer.id,
    );
    if (
      !current
      || current.ownerAccountKey !== queuedSteer.ownerAccountKey
      || current.accountGeneration !== queuedSteer.accountGeneration
    ) {
      return;
    }
    this.dependencies.dispatch(removePendingSteer({
      sessionId: queuedSteer.sessionId,
      steerId: queuedSteer.id,
    }));
  }

  private rejectPreparationFailure(
    queuedSteer: CoworkPendingSteer,
    failure: { code: string; attachmentName: string; maxBytes?: number },
  ): void {
    const error = failure.code === CoworkPromptPayloadFailureCode.ImageTooLarge
      ? i18nService.t('coworkImageAttachmentTooLarge')
        .replace('{name}', failure.attachmentName)
        .replace('{limit}', formatCoworkImageAttachmentLimit(failure.maxBytes))
      : i18nService.t('coworkImageAttachmentPreviewFailed')
        .replace('{name}', failure.attachmentName);
    this.dependencies.dispatch(updateSteerStatus({
      sessionId: queuedSteer.sessionId,
      steerId: queuedSteer.id,
      status: CoworkSteerStatus.Rejected,
      error,
      reason: CoworkSteerRejectReason.Unknown,
    }));
    this.dependencies.log(
      'warn',
      `rejected queued follow-up during payload preparation; `
      + `session=${queuedSteer.sessionId}; id=${queuedSteer.id}; code=${failure.code}.`,
    );
  }
}
