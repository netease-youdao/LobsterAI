import { randomUUID } from 'node:crypto';

import type { RemoteOwner } from '../../shared/remote/constants';
import { normalizePublicationRoute } from './remotePublicationOrigins';
import { remoteStartupTarget, saveRemoteStartupPreference } from './remoteStartupPreference';
import type { RemoteStore } from './remoteStore';

export interface RemoteDisableIntent { owner: RemoteOwner; route: string; targetId: string | null }
export const disableIntentKey = (owner: RemoteOwner, route: string): string =>
  'pendingDisable:' + JSON.stringify([owner.userId, owner.scopeKey, route]);

/** A disabled installation can wake only for a concrete, durable revocation from this endpoint. */
export function readRemoteDisableIntent(store: RemoteStore, owner: RemoteOwner | null, route: string): RemoteDisableIntent | null {
  if (!owner) return null;
  const suffix = owner.userId + ':' + owner.scopeKey;
  const saved = store.get<{ id?: unknown; targetId?: unknown }>(disableIntentKey(owner, route));
  const targetId = saved?.targetId;
  if (saved && typeof saved.id === 'string' && (targetId === null || typeof targetId === 'string' && targetId)) {
    const queue = store.get<Array<{ id: string; enabled: boolean }>>('controlQueue:' + (targetId ? targetId + ':' : '') + suffix);
    const last = Array.isArray(queue) ? queue.at(-1) : null;
    if (last?.id === saved.id && last?.enabled === false) return { owner, route, targetId: typeof targetId === 'string' ? targetId : null };
  }
  // Older versions persisted the route beside pre-registration changes.
  const pending = store.get<{ route?: string; changes?: Array<{ enabled?: boolean }> }>('pendingConfiguration:' + suffix);
  const last = Array.isArray(pending?.changes) ? pending.changes.filter(change => typeof change?.enabled === 'boolean').at(-1) : null;
  const samePendingRoute = typeof pending?.route === 'string' && normalizePublicationRoute(pending.route) === normalizePublicationRoute(route);
  if (samePendingRoute && last?.enabled === true) return null;
  const { target } = remoteStartupTarget(store, owner, route);
  if (target) {
    const queue = store.get<Array<{ id: string; enabled: boolean }>>(`controlQueue:${target}:${suffix}`);
    const last = Array.isArray(queue) ? queue.at(-1) : null;
    if (typeof last?.id === 'string' && last.enabled === false) return { owner, route, targetId: target };
  }
  const queue = store.get<Array<{ enabled: boolean }>>('controlQueue:' + suffix);
  if (samePendingRoute && last?.enabled === false && Array.isArray(queue) && queue.at(-1)?.enabled === false) {
    return { owner, route, targetId: null };
  }
  return null;
}

/** Persist a local disable when credentials are unavailable. Only a known installation needs a cloud revocation. */
export function disableRemoteBeforeInitialization(store: RemoteStore, owner: RemoteOwner, route: string): void {
  store.transaction(() => {
    if (store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_grants'").get()) {
      store.db.prepare(`UPDATE automation_grants SET generation=generation+1,since=NULL
        WHERE json_extract(scope,'$[0]')=? AND json_extract(scope,'$[1]')=? AND since IS NOT NULL`)
        .run(owner.userId, owner.scopeKey);
    }
    if (store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_auto_sync'").get()) {
      store.db.prepare(`DELETE FROM automation_auto_sync
        WHERE json_extract(scope,'$[0]')=? AND json_extract(scope,'$[1]')=?`)
        .run(owner.userId, owner.scopeKey);
    }
    const { target } = remoteStartupTarget(store, owner, route);
    const suffix = (target ? target + ':' : '') + owner.userId + ':' + owner.scopeKey;
    const settingsKey = 'settings:' + suffix;
    const settings = store.get<Record<string, unknown>>(settingsKey);
    const existing = readRemoteDisableIntent(store, owner, route);
    saveRemoteStartupPreference(store, owner, route, false);
    if (settings) store.put(settingsKey, { ...settings, enabled: false, remoteControlEnabled: false });
    if (existing || !target) return;
    const queueKey = 'controlQueue:' + suffix;
    const queue = store.get<Array<{ id: string; enabled: boolean }>>(queueKey) ?? [];
    const id = randomUUID();
    const workspaces = Array.isArray(settings?.workspaces)
      ? settings.workspaces.map(({ workspaceId, name, available }) => ({ workspaceId, name, available })) : [];
    store.put(queueKey, [...queue, { id, enabled: false, workspaces, createSessionAvailable: false }]);
    store.put(disableIntentKey(owner, route), { id, targetId: target });
  });
}
