import { ASK_USER_QUESTION_TOOL_NAME, PlanReviewProtocol } from '../../../../shared/cowork/constants';
import {
  OpenClawQuestion,
  OpenClawQuestionStatus,
  parseOpenClawQuestionRecord,
} from '../../../../shared/cowork/openclawQuestion';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../../shared/dshEngine/hostConstants';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../../types/cowork';

/**
 * Where a docked question comes from. The sources share the dock UI but
 * answer over different wire contracts:
 * - Dsh: an ordered batch of question IDs, selected labels and free text.
 * - Native: OpenClaw `ask_user`, answered as questionId -> string[] through
 *   `openclawQuestionController`. Every question must be answered; skipping
 *   is not part of the protocol.
 * - Plugin: the `AskUserQuestion` extension, answered as question text ->
 *   '|||'-joined labels plus an explicit `skippedQuestionIds` list.
 */
export const QuestionSource = { Native: 'native', Plugin: 'plugin', Dsh: 'dsh' } as const;
export type QuestionSource = typeof QuestionSource[keyof typeof QuestionSource];

export interface DockQuestionOption { id: string; label: string; description?: string }
export interface PlanReviewIntent {
  kind: typeof PlanReviewProtocol.IntentKind;
  approve: string;
  callId?: string;
}

export interface DockQuestion {
  id: string;
  title: string;
  /** Optional short display heading; title remains the plugin's answer key. */
  heading?: string;
  subtitle?: string;
  /** Optional long-form markdown body (used by DSH `exit_plan_mode` plan reviews). */
  detail?: string;
  /** Optional presentation intent (e.g. DSH `plan-review`). */
  intent?: PlanReviewIntent;
  options: DockQuestionOption[];
  multiSelect: boolean;
  /** Whether a typed answer is accepted next to (or instead of) the options. */
  allowFreeText: boolean;
  /** Legacy plugin questions allow skipping unless explicitly restricted. */
  allowSkip?: boolean;
}
export interface QuestionDraft {
  step: number;
  answers: Record<string, string[]>;
  freeText: Record<string, string>;
  skipped: string[];
  collapsed?: boolean;
  actionId?: string;
}
export interface DockRequest {
  key: string;
  sessionId: string;
  requestId: string;
  source: QuestionSource;
  questions: DockQuestion[];
  expiresAt?: number;
  permission: CoworkPermissionRequest;
}

export const emptyQuestionDraft = (): QuestionDraft => ({ step: 0, answers: {}, freeText: {}, skipped: [] });

const MULTI_ANSWER_SEPARATOR = '|||';

const parsePlanReviewIntent = (raw: unknown): PlanReviewIntent | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (rec.kind !== PlanReviewProtocol.IntentKind) return undefined;
  const approve = typeof rec.approve === 'string' && rec.approve.trim()
    ? rec.approve.trim()
    : PlanReviewProtocol.ApproveLabel;
  const callId = typeof rec.callId === 'string' && rec.callId.trim() ? rec.callId.trim() : undefined;
  return { kind: PlanReviewProtocol.IntentKind, approve, ...(callId ? { callId } : {}) };
};

/** Returns the plan-review question when a DSH dock request carries `intent: { kind: 'plan-review' }`. */
export const findPlanReviewQuestion = (request: DockRequest): DockQuestion | null => {
  if (request.source !== QuestionSource.Dsh || request.questions.length !== 1) return null;
  const question = request.questions[0];
  return question?.intent?.kind === PlanReviewProtocol.IntentKind ? question : null;
};

const pluginQuestionId = (question: Record<string, unknown>, index: number): string =>
  String(question.questionId ?? question.id ?? `question-${index + 1}`);

/**
 * Build the dock view of a permission request, or null when the request is
 * not a question the dock can render (approvals, secret prompts, malformed
 * payloads). Anything that returns null keeps using the global modal.
 */
export function permissionDockRequest(permission: CoworkPermissionRequest): DockRequest | null {
  const native = permission.toolName === OpenClawQuestion.ToolName;
  if (!native && permission.toolName !== ASK_USER_QUESTION_TOOL_NAME) return null;
  const record = native ? parseOpenClawQuestionRecord(permission.toolInput) : null;
  if (native && (!record || record.status !== OpenClawQuestionStatus.Pending)) return null;
  const raw: unknown = record?.questions ?? permission.toolInput?.questions;
  if (!Array.isArray(raw)) return null;
  const questions: DockQuestion[] = [];
  for (let index = 0; index < raw.length; index++) {
    const question = raw[index] as Record<string, unknown> | null;
    if (!question || typeof question.question !== 'string' || !question.question.trim()
      || question.isSecret || question.secretStore || question.inputType === 'password') return null;
    const id = pluginQuestionId(question, index);
    if (questions.some((previous) => previous.id === id)) return null;
    const options = (Array.isArray(question.options) ? question.options : [])
      .filter((option): option is { label: string; description?: string } => (
        !!option && typeof option === 'object' && typeof (option as { label?: unknown }).label === 'string'
      ))
      .map((option) => ({ id: option.label, label: option.label, description: option.description }));
    if (options.some((option, optionIndex) => options.findIndex((other) => other.id === option.id) !== optionIndex)) return null;
    const allowFreeText = native ? question.isOther === true || options.length === 0 : question.isOther !== false;
    if (!options.length && !allowFreeText) return null;
    const heading = typeof question.title === 'string' && question.title.trim()
      ? question.title.trim()
      : typeof question.header === 'string' && question.header.trim()
        ? question.header.trim()
        : undefined;
    const detail = typeof question.detail === 'string' && question.detail.trim()
      ? question.detail
      : undefined;
    const intent = parsePlanReviewIntent(question.intent);
    questions.push({
      id, title: question.question, multiSelect: question.multiSelect === true || question.multi_select === true, options, allowFreeText,
      ...(native || question.allowSkip === false ? { allowSkip: false } : {}),
      ...(heading ? { heading } : {}),
      ...(typeof question.subtitle === 'string' && question.subtitle.trim() ? { subtitle: question.subtitle } : {}),
      ...(detail ? { detail } : {}),
      ...(intent ? { intent } : {}),
    });
  }
  if (!questions.length) return null;
  return {
    key: `${permission.sessionId}:${permission.requestId}`,
    sessionId: permission.sessionId,
    requestId: permission.requestId,
    source: native ? QuestionSource.Native
      : permission.requestId.startsWith(DSH_QUESTION_REQUEST_ID_PREFIX) ? QuestionSource.Dsh : QuestionSource.Plugin,
    questions,
    ...(record ? { expiresAt: record.expiresAtMs } : {}),
    permission,
  };
}

/** True when the dock (not the global modal) presents this request. */
export const isQuestionDockRequest = (permission: CoworkPermissionRequest): boolean =>
  permissionDockRequest(permission) !== null;

export const questionResolved = (draft: QuestionDraft, id: string, question?: Pick<DockQuestion, 'allowFreeText' | 'allowSkip'>): boolean =>
  Boolean((question?.allowSkip !== false && draft.skipped.includes(id)) || draft.answers[id]?.length
    || (question?.allowFreeText !== false && draft.freeText[id]?.trim()));

/** Translate the dock draft into the wire shape each source expects. */
export function permissionDockAnswer(request: DockRequest, draft: QuestionDraft): CoworkPermissionResult {
  if (request.source === QuestionSource.Dsh) {
    const answers = request.questions.map(({ id, multiSelect }) => {
      if (draft.skipped.includes(id)) return { id, selected: [] };
      const custom = draft.freeText[id]?.trim();
      const selected = custom && !multiSelect ? [] : draft.answers[id] ?? [];
      return { id, selected, ...(custom ? { custom } : {}) };
    });
    return { behavior: 'allow', updatedInput: { answers } };
  }
  if (request.source === QuestionSource.Native) {
    // Same payload as CoworkNativeQuestionModal: a typed answer is one more value.
    const answers: Record<string, string[]> = {};
    for (const question of request.questions) {
      const extra = question.allowFreeText ? draft.freeText[question.id]?.trim() : undefined;
      answers[question.id] = [...(draft.answers[question.id] ?? []), ...(extra ? [extra] : [])];
    }
    return { behavior: 'allow', updatedInput: { answers } };
  }
  const answers: Record<string, string> = {};
  const skippedQuestionIds: string[] = [];
  for (const question of request.questions) {
    if (question.allowSkip !== false && draft.skipped.includes(question.id)) {
      skippedQuestionIds.push(question.id);
      continue;
    }
    const extra = question.allowFreeText ? draft.freeText[question.id]?.trim() : undefined;
    answers[question.title] = [...(draft.answers[question.id] ?? []), ...(extra ? [extra] : [])].join(MULTI_ANSWER_SEPARATOR);
  }
  return { behavior: 'allow', updatedInput: { ...request.permission.toolInput, answers, skippedQuestionIds } };
}
