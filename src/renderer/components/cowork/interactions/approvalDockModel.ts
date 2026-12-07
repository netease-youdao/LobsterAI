import {
  ASK_USER_QUESTION_TOOL_NAME,
  SESSION_AGNOSTIC_PERMISSION_SESSION_ID,
} from '../../../../shared/cowork/constants';
import { OpenClawQuestion } from '../../../../shared/cowork/openclawQuestion';
import { isDshApprovalRequestId } from '../../../../shared/dshEngine/hostConstants';
import type { CoworkPermissionRequest } from '../../../types/cowork';
import { isQuestionDockRequest } from './questionDockModel';

export const ApprovalCardVariant = {
  Dock: 'dock',
  Modal: 'modal',
} as const;
export type ApprovalCardVariant = typeof ApprovalCardVariant[keyof typeof ApprovalCardVariant];

export interface ApprovalDecisionLockState {
  expiresAt: string | null;
  decisionDisabled: boolean;
  phaseMessage: string | undefined;
}

/**
 * True when a pending permission request is a session-scoped tool approval
 * that should render in the non-blocking `ApprovalDock` above the session
 * composer (mirroring DSH, Codex, and Claude Code so the conversation history
 * stays scrollable while reviewing even destructive commands).
 *
 * Session-agnostic requests and question tools stay out of `ApprovalDock`:
 * questions use `QuestionDock` (or their modal fallback for secret inputs),
 * and session-agnostic requests use the global modal so they surface anywhere.
 */
export function isApprovalDockRequest(permission: CoworkPermissionRequest): boolean {
  if (!permission.sessionId || permission.sessionId === SESSION_AGNOSTIC_PERMISSION_SESSION_ID) {
    return false;
  }
  if (
    permission.toolName === OpenClawQuestion.ToolName
    || permission.toolName === ASK_USER_QUESTION_TOOL_NAME
  ) {
    return false;
  }
  return true;
}

/**
 * True when the active session's inline dock (`QuestionDock` or `ApprovalDock`)
 * presents this request instead of the global blocking modal.
 */
export function isInlineDockedPermission(permission: CoworkPermissionRequest): boolean {
  return isQuestionDockRequest(permission) || isApprovalDockRequest(permission);
}

/** Return session-scoped approval requests belonging to `sessionId`. */
export function getSessionApprovalDockRequests(
  permissions: readonly CoworkPermissionRequest[],
  sessionId: string,
): CoworkPermissionRequest[] {
  if (!sessionId) return [];
  return permissions.filter(
    (permission) => permission.sessionId === sessionId && isApprovalDockRequest(permission),
  );
}

/**
 * Resolve remote/desktop approval expiration and submission lock state.
 * For native DSH approvals, `expiresAt` only bounds remote mobile submission;
 * desktop stays actionable until the user decides or cancels the turn.
 */
export function resolveApprovalDecisionLock(
  permission: CoworkPermissionRequest,
  deadlineReached: boolean,
  t: (key: string) => string,
): ApprovalDecisionLockState {
  const expiresAt = isDshApprovalRequestId(permission.requestId)
    ? null
    : (permission.approval?.expiresAt ?? null);
  const phase = permission.approval?.resolution.phase;
  const decisionDisabled = Boolean(
    permission.submissionState
    || deadlineReached
    || (permission.approval && (permission.approval.status !== 'pending' || phase !== 'idle')),
  );
  const phaseMessage = phase === 'unknown' || permission.submissionState === 'unknown'
    ? t('coworkApprovalUnknown')
    : phase === 'submitting' || permission.submissionState === 'submitting'
      ? t('coworkApprovalSubmitting')
      : deadlineReached
        ? t('coworkApprovalExpired')
        : permission.submissionError;
  return { expiresAt, decisionDisabled, phaseMessage };
}

/** True when a legacy local plugin explicitly allows only persistent approval. */
export function allowsOnlyPersistentDecision(toolInput: unknown): boolean {
  if (!toolInput || typeof toolInput !== 'object') return false;
  const allowedDecisions = (toolInput as Record<string, unknown>).allowedDecisions;
  return (
    Array.isArray(allowedDecisions)
    && !allowedDecisions.includes('allow-once')
    && allowedDecisions.includes('allow-always')
  );
}
