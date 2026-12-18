import type { CoworkMessage } from '../../types/cowork';

export const SESSION_RECOVERY_NOTICE_HIGHLIGHT_EVENT = 'cowork:highlightSessionRecoveryNotice';

export const SessionRecoveryNoticeKey = {
  LegacyContinuation: 'coworkLegacyContinuationNotice',
  HistoryRecovery: 'coworkHistoryRecoveryNotice',
} as const;
export type SessionRecoveryNoticeKey =
  typeof SessionRecoveryNoticeKey[keyof typeof SessionRecoveryNoticeKey];

export interface SessionRecoveryPresentation {
  hasLegacyContinuation: boolean;
  hasHistoryRecovery: boolean;
  hasAnyRecovery: boolean;
  primaryNoticeKey: SessionRecoveryNoticeKey | null;
}

export interface ResolveSessionRecoveryPresentationInput {
  legacyContinuationToken?: string | null;
  historyRecoveryToken?: string | null;
}

export function resolveSessionRecoveryPresentation(
  input: ResolveSessionRecoveryPresentationInput,
): SessionRecoveryPresentation {
  const hasLegacyContinuation = typeof input.legacyContinuationToken === 'string'
    && input.legacyContinuationToken.length > 0;
  const hasHistoryRecovery = typeof input.historyRecoveryToken === 'string'
    && input.historyRecoveryToken.length > 0;
  const hasAnyRecovery = hasLegacyContinuation || hasHistoryRecovery;

  const primaryNoticeKey: SessionRecoveryNoticeKey | null = hasLegacyContinuation
    ? SessionRecoveryNoticeKey.LegacyContinuation
    : hasHistoryRecovery
      ? SessionRecoveryNoticeKey.HistoryRecovery
      : null;

  return {
    hasLegacyContinuation,
    hasHistoryRecovery,
    hasAnyRecovery,
    primaryNoticeKey,
  };
}

/**
 * Returns true when the current tail of the conversation already contains a
 * `recoveryRequired` system error card (with no newer user/assistant turn after it),
 * preventing repeated send retries from stacking identical error cards.
 */
export function hasTrailingRecoveryRequiredMessage(messages: readonly CoworkMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.type === 'system') {
      if (message.metadata?.recoveryRequired === true) return true;
      continue;
    }
    return false;
  }
  return false;
}
