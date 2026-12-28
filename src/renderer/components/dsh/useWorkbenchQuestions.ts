import { useEffect, useState } from 'react';

import type { CoworkPermissionRequest } from '../../types/cowork';
import { computerUseQuestion } from '../cowork/interactions/computerUseQuestion';
import type { CommandAccess } from './WorkbenchCommandContext';
import { workbenchQuestions } from './workbenchInteractions';

// The adapter and WebUI receive independent waterfall notifications. Give
// the native card time to claim its request, including a lost first signal.
// If it never does, detach the native view for this request so there is only
// one answer path. Never hold unrelated approvals or an unmounted session.
const CUA_CARD_WAIT_MS = 1000;

export function useWorkbenchQuestions(pending: CoworkPermissionRequest[], sessionId: string, mounted: CommandAccess | null) {
  const [fallback, setFallback] = useState<string>();
  const state = workbenchQuestions(pending, sessionId, mounted?.question);
  const local = pending.filter(item => item.sessionId === sessionId);
  const cua = local.find(item => computerUseQuestion(item));
  const waiting = cua && local.length === 1 && state.compatible && !state.native && mounted?.viewId
    && fallback !== cua.requestId ? cua.requestId : undefined;

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setFallback(waiting), CUA_CARD_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  if (!cua) return state;
  if (!mounted?.viewId || !state.compatible || local.length !== 1 || fallback === cua.requestId) {
    return { compatible: false, native: false };
  }
  return { compatible: true, native: true };
}
