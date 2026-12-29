export const DesktopScheduleWire = {
  Header: 'X-Remote-Desktop-Schedules',
  Capability: 'desktop_schedules_v1',
  Available: 'desktop-schedule.operations.available',
  Access: 'remote:desktopSchedules:access',
  ChangeAccess: 'remote:desktopSchedules:changeAccess',
} as const;

export const ScheduleAccess = { Off: 'off', View: 'view', Manage: 'manage' } as const;
export type ScheduleAccess = typeof ScheduleAccess[keyof typeof ScheduleAccess];

export interface ScheduleCandidate {
  mobileDeviceId: string;
  displayName: string;
  mode: ScheduleAccess;
  canManage: boolean;
  pending?: boolean;
  token: string;
  schedules: string[];
}
export interface ScheduleAccessPanel {
  desktop: string;
  account: string;
  online: boolean;
  items: ScheduleCandidate[];
}
export interface ScheduleAccessChange { token: string; mode: ScheduleAccess }
export interface ScheduleAccessApi {
  access(): Promise<ScheduleAccessPanel | null>;
  change(input: ScheduleAccessChange): Promise<ScheduleAccessPanel | null>;
}

export const ScheduleOperation = {
  List: 'list', Get: 'get', Runs: 'runs', Preview: 'preview', Create: 'create', Update: 'update',
  SetEnabled: 'setEnabled', RunNow: 'runNow', StopRun: 'stopRun', Delete: 'delete',
} as const;
export type ScheduleOperation = typeof ScheduleOperation[keyof typeof ScheduleOperation];
