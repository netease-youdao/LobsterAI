import { RemoteHistoryRestore, type RemoteOwner } from '../../shared/remote/constants';
import { mobileRemoteStartupEnabled } from '../libs/mobileRemoteStartup';
import { normalizePublicationRoute, remotePublicationTargetSpace } from './remotePublicationOrigins';
import type { RemoteStore } from './remoteStore';

const preferenceKey = (owner: RemoteOwner) => 'desktopStartup:' + JSON.stringify([owner.userId, owner.scopeKey]);

export function saveRemoteStartupPreference(store: RemoteStore, owner: RemoteOwner, route: string, enabled: boolean): void {
  const key = preferenceKey(owner);
  store.put(key, { ...store.get<Record<string, boolean>>(key), [normalizePublicationRoute(route)]: enabled });
}

/** Read only local, route-proven settings before opening credentials or registering a device. */
export function readRemoteStartupPreference(store: RemoteStore, owner: RemoteOwner | null, route: string): boolean {
  if (!owner) return false;
  const endpoint = normalizePublicationRoute(route);
  const preferences = store.get<Record<string, boolean>>(preferenceKey(owner));
  if (preferences && Object.hasOwn(preferences, endpoint)) return preferences[endpoint] === true;
  const requiresExplicit = !!store.get(RemoteHistoryRestore.NamespaceKey);
  const { target, hasRoutes } = remoteStartupTarget(store, owner, route);
  const suffix = owner.userId + ':' + owner.scopeKey;
  if (target) {
    const saved = store.get(`settings:${target}:${suffix}`);
    if (saved !== null) return mobileRemoteStartupEnabled(owner, saved, requiresExplicit);
    return !requiresExplicit && !preferences;
  }
  if (preferences || hasRoutes || requiresExplicit) return false;
  // Before target negotiation, only a pending edit tagged with this endpoint can grant a legacy startup.
  const pending = store.get<{ route?: string }>('pendingConfiguration:' + suffix);
  if (pending && pending.route !== route) return false;
  const saved = store.get<{ enabled?: unknown }>('settings:' + suffix);
  if (!pending && saved?.enabled === true) return false;
  return mobileRemoteStartupEnabled(owner, saved);
}

export function remoteStartupTarget(store: RemoteStore, owner: RemoteOwner, route: string): { target: string | null; hasRoutes: boolean } {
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
