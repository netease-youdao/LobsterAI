// Kept separate from analytics codes. An interrupted journal cannot attest
// either success or cancellation, even when a stop was requested.
export const ToolOutcome = {
  Succeeded: 'succeeded',
  Cancelled: 'cancelled',
  Interrupted: 'interrupted',
  NotStarted: 'not_started',
  Failed: 'failed',
  Incomplete: 'incomplete',
} as const;
export type ToolOutcome = typeof ToolOutcome[keyof typeof ToolOutcome];
