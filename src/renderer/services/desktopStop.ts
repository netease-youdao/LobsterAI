import type { DesktopStopTarget } from '../../shared/cowork/desktopStop';
import type { CoworkSession } from '../types/cowork';

export function displayedStopTarget(session?: Pick<CoworkSession, 'messages'> | null): DesktopStopTarget {
  const messages = session?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const runId = message.metadata?.remoteRunId;
    if (typeof runId === 'string' && runId) return { runId };
    // An optimistic follow-up is a boundary. Never borrow an older run.
    if (message.type === 'user') return { userMessageId: message.id };
  }
  return {};
}
