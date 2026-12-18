import { AuthAccessPolicy } from '../../shared/auth/constants';
import { CloudSyncDefaultPolicy, RemoteHistoryRestore, type RemoteOwner } from '../../shared/remote/constants';
import {
  type CloudSyncStartupPreference,
  normalizeCloudSyncPreference,
  resolveCloudSyncStartupPreference,
} from '../libs/mobileRemoteStartup';
import { normalizePublicationRoute, remotePublicationTargetSpace } from './remotePublicationOrigins';
import type { RemoteStore } from './remoteStore';

const preferenceKey = (owner: RemoteOwner) => 'desktopStartup:' + JSON.stringify([owner.userId, owner.scopeKey]);
type StoredStartupEntry = boolean | { cloudSyncEnabled?: unknown; remoteControlEnabled?: unknown };

export interface ReadCloudSyncPreferenceOptions {
  authAccessPolicy?: AuthAccessPolicy;
  cloudSyncDefaultPolicy?: CloudSyncDefaultPolicy;
  defaultRemoteControlEnabled?: boolean;
}

const parseStoredStartupEntry = (
  entry: StoredStartupEntry | undefined,
): CloudSyncStartupPreference | null => {
  if (typeof entry === 'boolean') {
    return normalizeCloudSyncPreference(entry, entry);
  }
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    if (typeof entry.cloudSyncEnabled !== 'boolean') return null;
    const remote = typeof entry.remoteControlEnabled === 'boolean'
      ? entry.remoteControlEnabled
      : false;
    return normalizeCloudSyncPreference(entry.cloudSyncEnabled, remote);
  }
  return null;
};

export function hasExplicitCloudSyncStartupPreference(
  store: RemoteStore,
  owner: RemoteOwner | null,
  route: string,
): boolean {
  if (!owner) return false;
  const endpoint = normalizePublicationRoute(route);
  const preferences = store.get<Record<string, StoredStartupEntry>>(preferenceKey(owner));
  return Boolean(preferences && Object.hasOwn(preferences, endpoint) && parseStoredStartupEntry(preferences[endpoint]) !== null);
}

export function saveCloudSyncStartupPreference(
  store: Pick<RemoteStore, 'get' | 'put'>,
  owner: RemoteOwner,
  route: string,
  preference: CloudSyncStartupPreference,
): void {
  const key = preferenceKey(owner);
  const normalized = normalizeCloudSyncPreference(preference.cloudSyncEnabled, preference.remoteControlEnabled);
  store.put(key, {
    ...store.get<Record<string, StoredStartupEntry>>(key),
    [normalizePublicationRoute(route)]: normalized,
  });
}

export function saveRemoteStartupPreference(store: RemoteStore, owner: RemoteOwner, route: string, enabled: boolean): void {
  saveCloudSyncStartupPreference(store, owner, route, {
    cloudSyncEnabled: enabled,
    remoteControlEnabled: enabled,
  });
}

/** Read only local, route-proven dual-switch settings before opening credentials or registering a device. */
export function readCloudSyncStartupPreference(
  store: Pick<RemoteStore, 'get' | 'db'>,
  owner: RemoteOwner | null,
  route: string,
  options: ReadCloudSyncPreferenceOptions = {},
): CloudSyncStartupPreference {
  if (!owner) return { cloudSyncEnabled: false, remoteControlEnabled: false };
  const endpoint = normalizePublicationRoute(route);
  const preferences = store.get<Record<string, StoredStartupEntry>>(preferenceKey(owner));
  if (preferences && Object.hasOwn(preferences, endpoint)) {
    return parseStoredStartupEntry(preferences[endpoint]) ?? { cloudSyncEnabled: false, remoteControlEnabled: false };
  }
  const requiresExplicit = Boolean(
    store.get(RemoteHistoryRestore.NamespaceKey)
    || options.cloudSyncDefaultPolicy === CloudSyncDefaultPolicy.LegacyDefaultOff
    || options.authAccessPolicy === AuthAccessPolicy.LegacyOptional,
  );
  // Legacy installations and restored backups require an explicit user choice stored in `desktopStartup`.
  // Older remote builds wrote `settings:<target>:<suffix>` with `{ enabled: true }` automatically on boot
  // without user interaction, so never treat that legacy settings blob as explicit consent.
  if (requiresExplicit) {
    return { cloudSyncEnabled: false, remoteControlEnabled: false };
  }
  const defaultRemote = options.defaultRemoteControlEnabled ?? false;
  const { target, hasRoutes } = remoteStartupTarget(store, owner, route);
  const suffix = owner.userId + ':' + owner.scopeKey;
  if (target) {
    const saved = store.get(`settings:${target}:${suffix}`);
    if (saved !== null) {
      return resolveCloudSyncStartupPreference(owner, saved, {
        requiresExplicitEnable: false,
        defaultRemoteControlEnabled: defaultRemote,
      });
    }
    if (!preferences) {
      return normalizeCloudSyncPreference(true, defaultRemote);
    }
    return { cloudSyncEnabled: false, remoteControlEnabled: false };
  }
  if (preferences || hasRoutes) {
    return { cloudSyncEnabled: false, remoteControlEnabled: false };
  }
  // Before target negotiation, only a pending edit tagged with this endpoint can grant a legacy startup.
  const pending = store.get<{ route?: string }>('pendingConfiguration:' + suffix);
  if (pending && pending.route !== route) {
    return { cloudSyncEnabled: false, remoteControlEnabled: false };
  }
  const saved = store.get<{ enabled?: unknown; cloudSyncEnabled?: unknown; remoteControlEnabled?: unknown }>('settings:' + suffix);
  if (!pending && (saved?.enabled === true || saved?.cloudSyncEnabled === true)) {
    return { cloudSyncEnabled: false, remoteControlEnabled: false };
  }
  return resolveCloudSyncStartupPreference(owner, saved, {
    requiresExplicitEnable: false,
    defaultRemoteControlEnabled: defaultRemote,
  });
}

/** Read only local, route-proven settings before opening credentials or registering a device. */
export function readRemoteStartupPreference(
  store: RemoteStore,
  owner: RemoteOwner | null,
  route: string,
  options: ReadCloudSyncPreferenceOptions = {},
): boolean {
  return readCloudSyncStartupPreference(store, owner, route, options).cloudSyncEnabled;
}

export function remoteStartupTarget(store: Pick<RemoteStore, 'db'>, owner: RemoteOwner, route: string): { target: string | null; hasRoutes: boolean } {
  const endpoint = normalizePublicationRoute(route);
  const db = store.db;
  const routes = db.prepare('SELECT route,data_space_id FROM remote_publication_routes WHERE owner_user_id=? AND owner_scope_key=?')
    .all(owner.userId, owner.scopeKey) as { route: string; data_space_id: string }[];
  // A target can survive multiple routes, aliases and generations. Only an unambiguous local binding can supply consent.
  if (routes.length && db.prepare("SELECT 1 FROM sqlite_master WHERE name='remote_sync_targets'").get()) {
    const targets = db.prepare('SELECT target_id FROM remote_sync_targets WHERE owner_user_id=? AND owner_scope_key=?')
      .pluck().all(owner.userId, owner.scopeKey) as string[];
    const matching = targets.filter(target => {
      const space = remotePublicationTargetSpace(db, target);
      const mappings = routes.filter(row => row.data_space_id === space);
      return mappings.length === 1 && mappings[0].route === endpoint;
    });
    const active = db.prepare('SELECT target_id FROM remote_sync_target_active WHERE owner_user_id=? AND owner_scope_key=?')
      .pluck().get(owner.userId, owner.scopeKey) as string | undefined;
    return { target: active && matching.includes(active) ? active : matching.length === 1 ? matching[0] : null, hasRoutes: true };
  }
  return { target: null, hasRoutes: routes.length > 0 };
}
