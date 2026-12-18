import { useMemo, useRef } from 'react';

import { coworkService } from '../../../services/cowork';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../../types/cowork';
import ApprovalCard from './ApprovalCard';
import {
  ApprovalCardVariant,
  getSessionApprovalDockRequests,
} from './approvalDockModel';
import { readInteractionDraft, saveInteractionDraft } from './interactionDraft';

interface ApprovalDockProps {
  sessionId: string;
  permissions: CoworkPermissionRequest[];
  onRespond?: (
    requestId: string,
    result: CoworkPermissionResult,
  ) => void | boolean | Promise<boolean>;
}

/**
 * Inline approval queue rendered above the session prompt input.
 * Keeps the conversation transcript scrollable while reviewing tool/command
 * permissions (including destructive actions), matching DSH, Codex, and
 * Claude Code.
 */
export default function ApprovalDock({
  sessionId,
  permissions,
  onRespond,
}: ApprovalDockProps) {
  const arrival = useRef(new Map<string, number>());

  const requests = useMemo(() => {
    const matched = getSessionApprovalDockRequests(permissions, sessionId);
    for (const permission of matched) {
      const key = `${permission.sessionId}:${permission.requestId}`;
      if (arrival.current.has(key)) continue;
      const storageKey = `approval-arrival:${key}`;
      const saved = readInteractionDraft<{ at: number }>(storageKey);
      const at = saved && Number.isFinite(saved.at)
        ? saved.at
        : Date.now() + arrival.current.size / 1000;
      arrival.current.set(key, at);
      saveInteractionDraft(storageKey, { at });
    }
    return [...matched].sort((a, b) => (
      (arrival.current.get(`${a.sessionId}:${a.requestId}`) ?? 0)
      - (arrival.current.get(`${b.sessionId}:${b.requestId}`) ?? 0)
    ));
  }, [permissions, sessionId]);

  const active = requests[0];
  if (!active) return null;

  const handleRespond = (result: CoworkPermissionResult) => (
    onRespond
      ? onRespond(active.requestId, result)
      : coworkService.respondToPermission(active.requestId, result)
  );

  return (
    <ApprovalCard
      key={active.requestId}
      permission={active}
      variant={ApprovalCardVariant.Dock}
      queueCount={requests.length}
      onRespond={handleRespond}
    />
  );
}
