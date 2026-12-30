import { useEffect, useRef } from 'react';
import { useSelector } from 'react-redux';

import { coworkService } from '../../services/cowork';
import type { RootState } from '../../store';
import type { ConversationTurn } from './messageDisplayUtils';
import { turnUsageRecoveryTargets } from './turnUsageDisplay';

// The DSH footer and local transcript share a single history window. The
// original user message may only be present as the leading usage anchor.
export function useHistoryTurnUsage(sessionId: string | undefined, turns: ConversationTurn[], streaming: boolean) {
  const signedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const owner = useSelector((state: RootState) => state.auth.ownerAccountKey);
  const entry = useRef({ turns, streaming });
  entry.current = { turns, streaming };
  useEffect(() => {
    if (!sessionId || !signedIn) return;
    const { turns, streaming } = entry.current;
    const targets = turnUsageRecoveryTargets(streaming ? turns.slice(0, -1) : turns, Date.now());
    let active = true;
    const recover = async () => {
      for (const messageId of targets) {
        if (!active) return;
        await coworkService.refreshTurnUsage(sessionId, messageId).catch(() => {
          console.warn('[TurnUsage] History recovery failed.');
        });
      }
    };
    void recover();
    return () => { active = false; };
  }, [sessionId, owner, signedIn]);
}
