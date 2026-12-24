import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

// A missing header alone is not proof of deletion. Old desktop builds
// recorded completed deletions in SQLite but left the workspace slot behind.
// A retained journal also has files_pending=0, so check the directory too.
export async function confirmedWorkspaceDeletions(registry) {
  const home = process.env.DSH_HOME;
  if (!home || path.basename(home) !== 'dsh-profile') return new Set();
  const { pinnedSessionIds, archivedSessionIds } = registry.requireState();
  const missing = new Set([...pinnedSessionIds, ...archivedSessionIds].filter(id => !registry.headers.has(id)));
  for (const [, record] of registry.requireTable().entries()) {
    for (const id of record.sessionIds) if (!registry.headers.has(id)) missing.add(id);
  }
  if (!missing.size) return missing;

  const database = path.join(path.dirname(home), 'lobsterai.sqlite');
  try {
    if (!(await lstat(database)).isFile()) return new Set();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      const deleted = db.prepare(`
        SELECT dsh_session_id FROM local_dsh_session_deletions
        WHERE files_pending = 0 AND dsh_session_id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (
          SELECT 1 FROM cowork_sessions WHERE claude_session_id = 'dsh:' || dsh_session_id COLLATE NOCASE
        )
      `).all(JSON.stringify([...missing]));
      missing.clear();
      for (const row of deleted) missing.add(row.dsh_session_id);
    } finally {
      db.close();
    }
    if (!missing.size) return missing;
    const sessions = path.join(home, 'sessions');
    for (const project of await readdir(sessions, { withFileTypes: true })) {
      if (project.isSymbolicLink()) return new Set();
      if (!project.isDirectory()) continue;
      const names = new Set(await readdir(path.join(sessions, project.name)));
      for (const id of missing) {
        if (names.has(id) || names.has(encodeURIComponent(id))) missing.delete(id);
      }
      if (!missing.size) break;
    }
    return missing;
  } catch {
    // An unavailable database or an incomplete scan cannot establish deletion.
    return new Set();
  }
}

// Use the domain's write chain, including for hidden members. The normal
// Workspace.detachSession() prunes *all* currently unindexable siblings.
export async function forgetWorkspaceSessions(registry, deleted) {
  if (!deleted.size) return;
  const keep = id => !deleted.has(id);
  const table = registry.requireTable();
  // Entity.attachSession writes on the storage domain queue, independently
  // of the registry queue. Drain earlier writes before inspecting membership.
  await table.host.enqueue(() => {});
  for (const [id, record] of table.entries()) {
    if (!record.sessionIds.some(sid => deleted.has(sid))) continue;
    const next = await table.update(id, current => ({
      ...current,
      sessionIds: current.sessionIds.filter(keep),
      updatedAt: new Date().toISOString(),
    }));
    const entity = registry.entities.get(id);
    if (entity) entity.record = next;
  }
  const state = registry.requireState();
  const pinnedSessionIds = state.pinnedSessionIds.filter(keep);
  const archivedSessionIds = state.archivedSessionIds.filter(keep);
  if (pinnedSessionIds.length !== state.pinnedSessionIds.length || archivedSessionIds.length !== state.archivedSessionIds.length) {
    await registry.setState({ ...state, pinnedSessionIds, archivedSessionIds });
  }
  for (const id of deleted) {
    registry.headers.delete(id);
    registry.sessionPaths.delete(id);
    registry.missingSessionPaths.delete(id);
    registry.invalidSessionPaths.delete(id);
    registry.host?.deferredMembership?.delete(id);
  }
}
