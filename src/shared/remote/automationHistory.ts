export const HistoryKind = { Scheduled: 'scheduled', Im: 'im' } as const;
export type HistoryKind = typeof HistoryKind[keyof typeof HistoryKind];
export const HistoryWire = {
  Header: 'X-Remote-Automation-History',
  Capability: 'automation_history_v1',
  Read: 'automation_history_read_v1',
  Path: '/automation-history',
  FollowUp: 'automation_follow_up_v1',
  FollowUpPath: '/automation-history/follow-up',
} as const;
