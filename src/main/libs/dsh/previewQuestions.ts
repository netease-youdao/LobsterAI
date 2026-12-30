import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type { PreviewQuestion } from '../../../shared/dshEngine/workbench';
import { record } from './dshSubagentHistory';
import { PreviewRpc } from './previewPolicy';

interface Pending {
  requestId: string;
  sessionId: string;
  toolName: string;
  toolUseId?: string | null;
  toolInput: Record<string, unknown>;
}

// The same event ID is delivered to the native client and the desktop
// adapter. A card cannot authorize other events, even in the same session.
export function nativeQuestionRequests(
  pending: Pending[], localId: string, localOnly: (requestId: string) => boolean,
) {
  return pending.filter(item => item.sessionId === localId
    && item.requestId.startsWith(DSH_QUESTION_REQUEST_ID_PREFIX)
    && item.toolName === ASK_USER_QUESTION_TOOL_NAME && localOnly(item.requestId));
}

export function matchesQuestion(item: Pending, card: PreviewQuestion) {
  const questions = item.toolInput.questions;
  return (item.toolUseId ?? record(item.toolInput.wait).callId) === card.callId
    && Array.isArray(questions) && questions.length === card.ids.length
    && questions.every((question, i) => record(question).id === card.ids[i]);
}

export function questionRequestAllowed(
  items: Pending[], sessionId: string, method: string, args: Record<string, unknown>,
) {
  if (method === PreviewRpc.Hold) {
    return args.agentId === sessionId && typeof args.id === 'string' && !!args.id
      && items.some(item => record(item.toolInput.timeout).id === args.id);
  }
  if (method !== PreviewRpc.EventResult || typeof args.eventId !== 'string' || !args.eventId) return false;
  const item = items.find(entry => entry.requestId === DSH_QUESTION_REQUEST_ID_PREFIX + args.eventId);
  const outcome = record(args.outcome);
  const answers = record(outcome.value).answers;
  const questions = item?.toolInput.questions;
  if (!item || outcome.kind !== 'result' || !Array.isArray(answers) || !answers.length
    || !Array.isArray(questions) || answers.length !== questions.length) return false;
  return answers.every((answer, i) => {
    const { id, selected } = record(answer);
    const question = record(questions[i]);
    if (!id || id !== question.id) return false;
    const intent = record(question.intent);
    if (intent.kind !== 'approval') return true;
    const remember = record(intent.remember);
    return Array.isArray(selected) && selected.length === 1 && typeof selected[0] === 'string'
      && [intent.approve, intent.reject, remember.approve, remember.reject].includes(selected[0]);
  });
}
