import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { AgentId } from '../../../shared/agent/constants';
import { RemoteHistoryRestore, type RemoteOwner } from '../../../shared/remote/constants';
import { matchesPublicationSource, RemotePublicationKind } from '../../remote/remotePublicationOrigins';
import type { RemoteStore } from '../../remote/remoteStore';

interface Origin {
  kind: typeof RemotePublicationKind.Session | typeof RemotePublicationKind.Agent;
  local_id: string;
  route: string | null;
  data_space_id: string | null;
  owner_user_id: string | null;
  owner_scope_key: string | null;
}

// Older resets replaced every origin with an empty fence. The pre-reset database
// is evidence of the original destination, never a source of credentials.
function legacyOrigins(db: Database.Database, namespace: string, sessionId: string, agentId: string,
  owner: RemoteOwner, createdAt: number): Origin[] | null {
  if (!path.isAbsolute(db.name) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(namespace)) return null;
  const root = path.join(path.dirname(db.name), 'remote-restore-evidence');
  const file = path.join(root, namespace + '.sqlite');
  let backup: Database.Database | undefined;
  try {
    if (!fs.lstatSync(root).isDirectory() || !fs.lstatSync(file).isFile()) return null;
    backup = new Database(file, { readonly: true, fileMustExist: true, timeout: 250 });
    const original = backup.prepare(`
      SELECT 1 FROM cowork_session_ownership o JOIN cowork_sessions s ON o.session_id=s.id
      WHERE o.session_id=? AND o.owner_user_id=? AND o.owner_scope_key=? AND o.created_at=?
        AND o.ownership_status='confirmed' AND COALESCE(s.agent_id,?)=?
    `).get(sessionId, owner.userId, owner.scopeKey, createdAt, AgentId.Main, agentId);
    return original ? readOrigins(backup, sessionId, agentId) : null;
  } catch {
    // Missing or unreadable evidence cannot authorize a restore.
    return null;
  } finally {
    backup?.close();
  }
}

function readOrigins(db: Database.Database, sessionId: string, agentId: string): Origin[] {
  return db.prepare(`
    SELECT kind,local_id,route,data_space_id,owner_user_id,owner_scope_key FROM remote_publication_origins
    WHERE (kind=? AND local_id=?) OR (kind=? AND local_id=? AND local_id<>?) ORDER BY kind
  `).all(RemotePublicationKind.Session, sessionId, RemotePublicationKind.Agent, agentId, AgentId.Main) as Origin[];
}

export function resolveReadOnlyOrigins(remote: RemoteStore, sessionId: string, agentId: string,
  owner: RemoteOwner, namespace: string, createdAt: number): Origin[] | null {
  const current = remote.publicationOrigins.captureSource(owner);
  if (!current) return null;
  const origins = readOrigins(remote.db, sessionId, agentId);
  if (!origins.some(origin => origin.kind === RemotePublicationKind.Session)) return null;
  if (origins.some(origin => origin.route === '') && remote.get(RemoteHistoryRestore.OriginsPreserved) === null) {
    const previous = legacyOrigins(remote.db, namespace, sessionId, agentId, owner, createdAt);
    if (!previous) return null;
    for (const origin of origins) {
      if (origin.route !== '' || origin.data_space_id !== null) continue;
      const old = previous.find(item => item.kind === origin.kind && item.local_id === origin.local_id);
      if (!old || old.owner_user_id !== owner.userId || old.owner_scope_key !== owner.scopeKey) return null;
      origin.route = old.route;
      origin.data_space_id = old.data_space_id;
    }
  }
  return origins.every(origin => matchesPublicationSource(origin, owner, current)) ? origins : null;
}

/** Only repair a legacy empty fence with the exact destination verified above. */
export function restoreLegacyOrigins(remote: RemoteStore, origins: Origin[]): void {
  const restore = remote.db.prepare(`
    UPDATE remote_publication_origins SET route=?, data_space_id=?
    WHERE kind=? AND local_id=? AND owner_user_id=? AND owner_scope_key=? AND route='' AND data_space_id IS NULL
  `);
  for (const origin of origins) {
    restore.run(origin.route, origin.data_space_id, origin.kind, origin.local_id, origin.owner_user_id, origin.owner_scope_key);
  }
}
