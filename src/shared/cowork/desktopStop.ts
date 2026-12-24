export const DesktopStopAction = {
  Inspect: 'inspect', Resume: 'resume', Restart: 'restart', EndCommand: 'endCommand',
} as const;
export type DesktopStopAction = typeof DesktopStopAction[keyof typeof DesktopStopAction];

export const DesktopStopStage = {
  Sending: 'sending', Received: 'received', Cancelling: 'cancelling', Draining: 'draining',
  Disconnected: 'disconnected', Restarting: 'restarting', RestartFailed: 'restartFailed',
  Stopped: 'stopped', Interrupted: 'interrupted',
} as const;
export type DesktopStopStage = typeof DesktopStopStage[keyof typeof DesktopStopStage];

export interface DesktopStopTarget {
  runId?: string;
  userMessageId?: string;
}

export interface DesktopCommand {
  id: string;
  startedAt: number;
  label: string;
  stopping: boolean;
}

export interface DesktopStopControl extends DesktopStopTarget {
  sessionId: string;
  action: DesktopStopAction;
  command?: Pick<DesktopCommand, 'id' | 'startedAt'>;
}

export interface DesktopStopSnapshot {
  runId?: string;
  stage?: DesktopStopStage;
  pending?: boolean;
  canRestart?: boolean;
  commands?: DesktopCommand[];
  foreground?: number;
}

export const DesktopStopTiming = {
  Delivery: 2_000, Details: 5_000, Recovery: 18_000, MaxBackoff: 60_000,
} as const;
