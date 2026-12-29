import type { ScheduleAccessChange } from '@shared/remote/desktopSchedules';

export function loadScheduleAccess(change?: ScheduleAccessChange) {
  const api = window.electron.desktopSchedules;
  return change ? api.change(change) : api.access();
}
