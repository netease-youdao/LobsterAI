import { PortraitAsset } from '../../shared/desktopCompanion/portraitAnimation';
import { MediaTaskStatus, TERMINAL_MEDIA_TASK_STATUSES } from '../../shared/media/constants';
import type { MediaTaskStore } from '../libs/mediaTaskStore';
import { MEDIA_INTENT_RETRY_WINDOW_MS } from '../libs/mediaTaskStore';
import { type DesignRecords, portraitOrigin } from '../skins/designRecords';
import type { SkinWorkflowSessionState } from '../skins/skinWorkflowRegistry';

export const ConceptStage = {
  New: 'new', Pending: 'pending', Ready: 'ready_for_review', Reviewing: 'reviewing',
  Revise: 'revision_requested', Retry: 'retry_confirmation_required', Approved: 'approved', Unavailable: 'unavailable',
} as const;
type ConceptStage = typeof ConceptStage[keyof typeof ConceptStage];

export interface ConceptScope { ownerAccountKey: string; serverBaseUrl: string }
export interface ConceptOrder {
  callId: string;
  turnId: string;
  submittedAt?: number;
  scope?: ConceptScope;
  taskId?: string;
  taskStatus?: string;
  reason?: string;
  revisionRequested?: boolean;
  feedback?: string;
  referencePath?: string;
}

export interface ConceptStatus {
  stage: ConceptStage;
  next: string;
  taskId?: string;
  sourcePath?: string;
  feedback?: string;
  referencePath?: string;
  reason?: string;
}

interface TaskEvidence { taskId?: string; status?: string; reason?: string; recovering?: boolean; unavailable?: boolean }
export type LookupConceptTask = (ownerId: string, state: SkinWorkflowSessionState) => TaskEvidence;
type TaskRows = (sessionId: string, callId: string, taskId: string) => Array<{ metadata: Record<string, unknown> }>;

const failed = (status?: string) => !!status && status !== MediaTaskStatus.Succeeded && TERMINAL_MEDIA_TASK_STATUSES.has(status);

/** Old workflows only saved a call ID. Read the same order and its persisted result, including after a restart. */
export function lookupConceptTask(ownerId: string, state: SkinWorkflowSessionState, media: MediaTaskStore,
  scope: ConceptScope | undefined, rows: TaskRows): TaskEvidence {
  const order = state.conceptOrder;
  if (!order) return {};
  if (!scope || (order.scope && (scope.ownerAccountKey !== order.scope.ownerAccountKey || scope.serverBaseUrl !== order.scope.serverBaseUrl))) {
    return { unavailable: true };
  }
  const matches = (item: ReturnType<MediaTaskStore['intents']>[number] | ReturnType<MediaTaskStore['tasks']>[number]) =>
    item.designAsset?.designId === state.designId && item.designAsset.revision === order.callId
    && item.designAsset.role === PortraitAsset.Concept;
  const owns = (item: { ownerAccountKey: string; serverBaseUrl?: string }) =>
    scope.ownerAccountKey === item.ownerAccountKey && scope.serverBaseUrl === item.serverBaseUrl;
  const intent = media.intents().find(matches);
  const tracker = media.tasks().find(matches);
  if ((intent && !owns(intent)) || (tracker && !owns(tracker))) return { unavailable: true };
  let taskId = order.taskId ?? intent?.taskId ?? tracker?.taskId;
  if (intent?.rejected || failed(order.taskStatus)) return { taskId, status: MediaTaskStatus.Failed, reason: order.reason };
  let status = order.taskStatus;
  // A local polling error is not a provider failure. Only trust terminal server task details for this order.
  for (const { metadata } of rows(intent?.sessionId ?? tracker?.sessionId ?? ownerId, order.callId, taskId ?? order.callId)) {
    const detail = (metadata.mediaStatusDetails ?? metadata.toolResultDetails) as Record<string, unknown> | undefined;
    if (detail?.taskId == null || (taskId && String(detail.taskId) !== taskId)) continue;
    taskId = String(detail.taskId);
    const observed = detail.generationStatus ?? detail.status;
    if (typeof observed !== 'string') continue;
    status = observed;
    if (failed(status)) return { taskId, status, reason: typeof detail.errorMessage === 'string' ? detail.errorMessage : undefined };
  }
  return { taskId, status, recovering: Boolean(intent?.hasRequestBody) };
}

export function conceptStatus(ownerId: string, state: SkinWorkflowSessionState,
  records?: DesignRecords, lookup?: LookupConceptTask): ConceptStatus {
  const order = state.conceptOrder;
  if (!order) return { stage: ConceptStage.New, next: 'Generate one concept.' };
  const task = lookup?.(ownerId, state) ?? {};
  if (task.unavailable) return { stage: ConceptStage.Unavailable, next: 'Return to the account and environment that placed this order.' };
  if (state.reviewing) return { stage: ConceptStage.Reviewing, next: 'Wait for the open concept review.' };
  if (state.approvedConcept) return { stage: ConceptStage.Approved, sourcePath: state.approvedConcept, next: 'Use the approved concept for the action sheets.' };
  const revision = { feedback: order.feedback, referencePath: order.referencePath };
  if (order.revisionRequested) return { stage: ConceptStage.Revise, ...revision,
    next: 'Use the previous look as a reference and the user’s changes from the card or chat to draw one revised concept. Ask what to change if needed.' };
  const output = records?.latest(portraitOrigin(state, PortraitAsset.Concept));
  if (output) return { stage: ConceptStage.Ready, ...output, next: 'Show this saved concept and call review_companion_concept with its sourcePath.' };
  const taskId = task.taskId ?? order.taskId;
  if (failed(task.status ?? order.taskStatus)) return { stage: ConceptStage.Retry, taskId, ...revision, reason: task.reason ?? order.reason,
    next: 'No concept was delivered. Explain the failure. A replacement order requires the user to confirm the new charge.' };
  if (!taskId && !task.recovering && (!order.submittedAt || Date.now() - order.submittedAt > MEDIA_INTENT_RETRY_WINDOW_MS)) {
    return { stage: ConceptStage.Retry, ...revision, next: 'The previous submission could not be verified. Explain this before offering a new paid order.' };
  }
  return { stage: ConceptStage.Pending, taskId,
    next: taskId ? 'Poll this same image task until its concept is saved. Do not order another image.' : 'The original submission is being reconciled. Check design status again without placing a new order.' };
}

export function reserveConcept(state: SkinWorkflowSessionState, status: ConceptStatus, callId: string, turnId: string,
  scope: ConceptScope, confirmedRetryOf?: string): void {
  const previous = state.conceptOrder;
  const canRetry = status.stage === ConceptStage.Retry && previous && confirmedRetryOf === previous.callId;
  if (callId === previous?.callId || (status.stage !== ConceptStage.New && status.stage !== ConceptStage.Revise && !canRetry)) {
    throw new Error([status.next, status.taskId, status.sourcePath].filter(Boolean).join(' '));
  }
  state.conceptOrder = { callId, turnId, submittedAt: Date.now(), scope,
    feedback: previous?.feedback, referencePath: previous?.referencePath };
}
