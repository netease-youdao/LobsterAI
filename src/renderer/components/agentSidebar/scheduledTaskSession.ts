import { CoworkSessionStatusValue, type CoworkSessionSummary } from '../../types/cowork';

const LEGACY_SCHEDULED_TASK_TITLE_RE = /^(\[(?:定时|cron)\])\s+/i;

export const hasLegacyScheduledTaskTitle = (title: string): boolean => {
  return LEGACY_SCHEDULED_TASK_TITLE_RE.test(title);
};

export const isScheduledTaskSession = (
  scheduledTaskId: string | null | undefined,
  title: string,
  parentSessionId?: string | null,
): boolean => {
  if (parentSessionId?.trim()) return false;
  return Boolean(scheduledTaskId?.trim()) || hasLegacyScheduledTaskTitle(title);
};

export const getScheduledTaskDisplayTitle = (title: string): string => {
  if (!hasLegacyScheduledTaskTitle(title)) return title;
  const displayTitle = title.replace(LEGACY_SCHEDULED_TASK_TITLE_RE, '').trim();
  return displayTitle || title;
};

// Only a persisted task binding proves a conversation belongs to the scheduler.
// Legacy title prefixes alone can also be entered by users.
export const isAgentSidebarSessionVisible = (session: CoworkSessionSummary): boolean => (
  !session.scheduledTaskId?.trim()
  || Boolean(session.parentSessionId?.trim())
  || session.pinned
  || session.status === CoworkSessionStatusValue.Running
);
