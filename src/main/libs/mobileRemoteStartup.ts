import { AuthAccessPolicy } from '../../shared/auth/constants';
import { CloudSyncDefaultPolicy, type RemoteOwner } from '../../shared/remote/constants';

export interface CloudSyncStartupPreference {
  cloudSyncEnabled: boolean;
  remoteControlEnabled: boolean;
}

export function normalizeCloudSyncPreference(
  cloudSyncEnabled: boolean,
  remoteControlEnabled: boolean,
): CloudSyncStartupPreference {
  const sync = Boolean(cloudSyncEnabled);
  return {
    cloudSyncEnabled: sync,
    remoteControlEnabled: sync && Boolean(remoteControlEnabled),
  };
}

/** Interpret the last desktop preference without opening secure storage or starting a worker. */
export function mobileRemoteStartupEnabled(owner: RemoteOwner | null, savedSettings: unknown, requiresExplicitEnable = false): boolean {
  if (!owner) return false;
  if (savedSettings === null) return !requiresExplicitEnable;
  if (typeof savedSettings !== 'object' || Array.isArray(savedSettings)) return false;
  const { enabled } = savedSettings as { enabled?: unknown };
  return enabled === true || (enabled === undefined && !requiresExplicitEnable);
}

/**
 * Resolve dual-switch defaults (L1 cloud sync + L2 mobile remote control):
 * - New installations (`LoginRequired`, not backup-restored): cloud sync ON, remote control per `defaultRemoteControlEnabled`.
 * - Legacy installations (`LegacyOptional`) or backup-restored DBs: both OFF until explicitly enabled.
 * - Explicit saved preferences always take precedence while enforcing `remoteControlEnabled => cloudSyncEnabled`.
 */
export function resolveCloudSyncStartupPreference(
  owner: RemoteOwner | null,
  savedSettings: unknown,
  options: {
    requiresExplicitEnable?: boolean;
    authAccessPolicy?: AuthAccessPolicy;
    cloudSyncDefaultPolicy?: CloudSyncDefaultPolicy;
    defaultRemoteControlEnabled?: boolean;
  } = {},
): CloudSyncStartupPreference {
  if (!owner) return { cloudSyncEnabled: false, remoteControlEnabled: false };
  const explicitRequired = Boolean(
    options.requiresExplicitEnable
    || options.cloudSyncDefaultPolicy === CloudSyncDefaultPolicy.LegacyDefaultOff
    || options.authAccessPolicy === AuthAccessPolicy.LegacyOptional,
  );
  const defaultRemote = options.defaultRemoteControlEnabled ?? false;

  if (savedSettings === null) {
    if (explicitRequired) return { cloudSyncEnabled: false, remoteControlEnabled: false };
    return normalizeCloudSyncPreference(true, defaultRemote);
  }
  if (typeof savedSettings !== 'object' || Array.isArray(savedSettings)) {
    return { cloudSyncEnabled: false, remoteControlEnabled: false };
  }
  const record = savedSettings as {
    enabled?: unknown;
    cloudSyncEnabled?: unknown;
    remoteControlEnabled?: unknown;
  };
  const explicitCloud = typeof record.cloudSyncEnabled === 'boolean'
    ? record.cloudSyncEnabled
    : typeof record.enabled === 'boolean'
      ? record.enabled
      : undefined;
  const cloudSyncEnabled = explicitCloud !== undefined
    ? explicitCloud
    : record.enabled === undefined && record.cloudSyncEnabled === undefined && !explicitRequired;
  const explicitRemote = typeof record.remoteControlEnabled === 'boolean'
    ? record.remoteControlEnabled
    : typeof record.enabled === 'boolean'
      // Legacy persisted `enabled: true` represented explicit mobile remote opt-in.
      ? record.enabled
      : defaultRemote;
  return normalizeCloudSyncPreference(cloudSyncEnabled, explicitRemote);
}

/** An existing bridge may need to deliver a persisted disable even though new startup would be skipped. */
export function resumeMobileRemoteOnWake(ready: boolean, bridge: { start(onWake?: boolean): void } | null, startEnabled: () => void): void {
  if (!ready) return;
  if (bridge) bridge.start(true);
  else startEnabled();
}
