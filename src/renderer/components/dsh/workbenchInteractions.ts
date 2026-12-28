import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type { PreviewQuestion } from '../../../shared/dshEngine/workbench';
import { workbenchCommandName } from '../../../shared/dshEngine/workbenchCommands';
import type { CoworkPermissionRequest } from '../../types/cowork';

export function appendPluginDraft(current: string, draft: string) {
  if (!current.trim()) return draft;
  if (current === draft || current.endsWith('\n\n' + draft) || current.startsWith(draft + '\n\n')) return current;
  // DSH only resolves skill references at the beginning of a prompt.
  return workbenchCommandName(draft) ? draft + '\n\n' + current : current + '\n\n' + draft;
}

// Never hide an unrelated approval. If DSH has no elected card, the client
// disconnected or the interaction is ambiguous, the original dock stays usable.
export function workbenchQuestions(pending: CoworkPermissionRequest[], sessionId: string, card?: PreviewQuestion | null) {
  const local = pending.filter(item => item.sessionId === sessionId);
  const compatible = local.every(item => item.requestId.startsWith(DSH_QUESTION_REQUEST_ID_PREFIX)
    && item.toolName === ASK_USER_QUESTION_TOOL_NAME && !item.submissionState);
  if (!compatible || !card || local.length !== 1) return { compatible, native: false };
  const request = local[0];
  const questions = request.toolInput.questions;
  const wait = request.toolInput.wait as { callId?: unknown } | undefined;
  const native = (!card.requestId || card.requestId === request.requestId)
    && (request.toolUseId ?? wait?.callId) === card.callId && Array.isArray(questions)
    && questions.length > 0 && questions.length === card.ids.length
    && questions.every((item, index) => item?.id === card.ids[index]);
  return { compatible, native };
}
