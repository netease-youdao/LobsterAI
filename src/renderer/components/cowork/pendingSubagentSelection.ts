import type { SubagentSessionSummary } from '../../types/cowork';
import { CoworkUiEvent } from './constants';

let pendingSubagentSelection: SubagentSessionSummary | null = null;

export function subagentSelectionForSession(
  selection: SubagentSessionSummary | null,
  sessionId: string | null | undefined,
): SubagentSessionSummary | null {
  return selection?.parentSessionId === sessionId ? selection : null;
}

export function requestSubagentSelection(subagent: SubagentSessionSummary): void {
  pendingSubagentSelection = subagent;
  window.dispatchEvent(new CustomEvent<SubagentSessionSummary>(CoworkUiEvent.SelectSubagent, {
    detail: subagent,
  }));
}

export function consumePendingSubagentSelection(parentSessionId: string): SubagentSessionSummary | null {
  const match = subagentSelectionForSession(pendingSubagentSelection, parentSessionId);
  if (match) pendingSubagentSelection = null;
  return match;
}

export function clearPendingSubagentSelection(): void {
  pendingSubagentSelection = null;
}
