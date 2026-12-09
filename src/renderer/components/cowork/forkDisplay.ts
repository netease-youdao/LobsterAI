import { stripGoalCommandPrefixForDisplay } from '../../../common/sessionTitle';
import { getScheduledTaskDisplayTitle } from '../agentSidebar/scheduledTaskSession';
import type { ConversationTurn } from './messageDisplayUtils';

export function isForkedSession(parentSessionId?: string | null): boolean {
  return Boolean(parentSessionId?.trim());
}

export function formatForkParentDisplayTitle(parentSessionTitle?: string | null): string | null {
  const raw = parentSessionTitle?.trim();
  if (!raw) return null;
  const withoutGoal = stripGoalCommandPrefixForDisplay(raw).trim() || raw;
  const withoutLegacyScheduled = getScheduledTaskDisplayTitle(withoutGoal).trim();
  return withoutLegacyScheduled || withoutGoal || raw;
}

function getTurnAnchorTimestamp(turn: ConversationTurn): number | null {
  let earliest: number | null = null;
  const consider = (timestamp: number | undefined): void => {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return;
    if (earliest === null || timestamp < earliest) {
      earliest = timestamp;
    }
  };

  consider(turn.userMessage?.timestamp);
  for (const item of turn.assistantItems) {
    if (item.type === 'tool_group') {
      consider(item.group.toolUse.timestamp);
      consider(item.group.toolResult?.timestamp);
    } else {
      consider(item.message.timestamp);
    }
  }
  return earliest;
}

/**
 * Locate the index of the last conversation turn inherited from the parent
 * session so a fork boundary divider can be rendered directly after it.
 *
 * Returns `-1` when the session is not a fork, has no loaded inherited turns
 * (e.g. a paginated tail window containing only post-fork turns), or when the
 * loaded window ends mid-inherited history while newer pages remain unloaded.
 */
export function findForkBoundaryTurnIndex(
  turns: readonly ConversationTurn[],
  options: {
    parentSessionId?: string | null;
    forkedAt?: number | null;
    hasNewerMessages?: boolean;
  },
): number {
  if (!isForkedSession(options.parentSessionId)) return -1;
  if (typeof options.forkedAt !== 'number' || !Number.isFinite(options.forkedAt)) return -1;
  if (turns.length === 0) return -1;

  let lastInheritedIndex = -1;
  for (let index = 0; index < turns.length; index += 1) {
    const anchorTimestamp = getTurnAnchorTimestamp(turns[index]);
    if (anchorTimestamp !== null && anchorTimestamp <= options.forkedAt) {
      lastInheritedIndex = index;
    }
  }

  if (lastInheritedIndex < 0) return -1;
  if (lastInheritedIndex === turns.length - 1 && options.hasNewerMessages) {
    return -1;
  }
  return lastInheritedIndex;
}
