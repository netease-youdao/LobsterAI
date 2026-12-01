import type { RemoteOwner } from '../../shared/remote/constants';

/** Interpret the last desktop preference without opening secure storage or starting a worker. */
export function mobileRemoteStartupEnabled(owner: RemoteOwner | null, savedSettings: unknown, requiresExplicitEnable = false): boolean {
  if (!owner) return false;
  if (savedSettings === null) return !requiresExplicitEnable;
  if (typeof savedSettings !== 'object' || Array.isArray(savedSettings)) return false;
  const { enabled } = savedSettings as { enabled?: unknown };
  return enabled === true || (enabled === undefined && !requiresExplicitEnable);
}

/** An existing bridge may need to deliver a persisted disable even though new startup would be skipped. */
export function resumeMobileRemoteOnWake(ready: boolean, bridge: { start(): void } | null, startEnabled: () => void): void {
  if (!ready) return;
  if (bridge) bridge.start();
  else startEnabled();
}
