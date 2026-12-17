import {
  ScheduledTaskRetentionPolicy,
  ScheduleKind,
} from './constants';
import type { ScheduledTask } from './types';

export const DEFAULT_SCHEDULED_TASK_RETENTION_POLICY: ScheduledTaskRetentionPolicy =
  ScheduledTaskRetentionPolicy.Days30;
export const LEGACY_SCHEDULED_TASK_RETENTION_POLICY: ScheduledTaskRetentionPolicy =
  ScheduledTaskRetentionPolicy.Forever;
export const MANUAL_FOREVER_FALLBACK_RUN_DAYS = 90;
export const SUCCESS_NOTICE_RETENTION_DAYS = 30;

const RETENTION_POLICY_DAYS: Record<ScheduledTaskRetentionPolicy, number | null> = {
  [ScheduledTaskRetentionPolicy.Days14]: 14,
  [ScheduledTaskRetentionPolicy.Days30]: 30,
  [ScheduledTaskRetentionPolicy.Days90]: 90,
  [ScheduledTaskRetentionPolicy.Forever]: null,
};

export const SCHEDULED_TASK_RETENTION_OPTIONS: readonly ScheduledTaskRetentionPolicy[] = [
  ScheduledTaskRetentionPolicy.Days14,
  ScheduledTaskRetentionPolicy.Days30,
  ScheduledTaskRetentionPolicy.Days90,
  ScheduledTaskRetentionPolicy.Forever,
];

export function isScheduledTaskRetentionPolicy(value: unknown): value is ScheduledTaskRetentionPolicy {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(RETENTION_POLICY_DAYS, value);
}

export function getRetentionPolicyDays(policy: ScheduledTaskRetentionPolicy): number | null {
  return RETENTION_POLICY_DAYS[policy];
}

/**
 * Returns true for a one-shot `at` task that has finished executing or whose
 * scheduled time has already passed while disabled. Future paused one-shot
 * tasks that have not run yet stay in the regular list so users can re-enable them.
 */
export function isFinishedOneShotTask(
  task: Pick<ScheduledTask, 'schedule' | 'enabled' | 'state'>,
  nowMs = Date.now(),
): boolean {
  if (task.schedule.kind !== ScheduleKind.At) return false;
  if (task.enabled || task.state.runningAtMs !== null) return false;
  if (task.state.lastRunAtMs !== null) return true;
  const scheduledMs = Date.parse(task.schedule.at);
  return Number.isFinite(scheduledMs) && scheduledMs <= nowMs;
}
