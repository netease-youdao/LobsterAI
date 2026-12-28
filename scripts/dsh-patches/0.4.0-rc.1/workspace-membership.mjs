// Only v2 records inferred membership from the physical directory. Record
// the new, verified destination before retiring a stale v2 slot. A shutdown
// between those writes leaves a duplicate handled by the normal repair.
export async function reconcileLegacyDirectories(registry, legacy, duplicates) {
  if (!legacy.size) return;
  const table = registry.requireTable();
  const roots = new Map();
  const headers = [];
  const origins = new Map();
  for (const [id, row] of table.entries()) {
    const root = registry.environments.mainDirectory(row.defaultEnvironmentId);
    roots.set(root, roots.has(root) ? undefined : id);
    if (!legacy.has(id)) continue;
    for (const sid of row.sessionIds) {
      const header = registry.headers.get(sid);
      if (header?.cwd && header.cwd !== root && !duplicates.has(sid)) {
        headers.push(header);
        origins.set(sid, id);
      }
    }
  }
  const locations = await registry.resolveSessionPaths(headers);
  const additions = new Map();
  for (const [sid, path] of locations) {
    const id = roots.get(path);
    if (id === undefined || id === origins.get(sid)) continue;
    if (!additions.has(id)) additions.set(id, []);
    additions.get(id).push(sid);
    duplicates.add(sid);
  }
  for (const [id, ids] of additions) {
    await table.update(id, row => ({
      ...row, sessionIds: [...ids, ...row.sessionIds], updatedAt: new Date().toISOString(),
    }));
  }
}

// Version 3 no longer identifies a workspace by cwd. Only old, conflicting
// claims need the old directory rule. Do not relocate any unambiguous member,
// even when the workspace resources or the session's working directory change.
export async function repairWorkspaceMembership(registry, duplicates, destination) {
  if (!duplicates.size) return;
  const { deferredMembership, deletedSessions } = registry.host;
  const table = registry.requireTable();
  const candidates = new Map();
  for (const [id, record] of table.entries()) {
    for (const sid of record.sessionIds) {
      if (!duplicates.has(sid)) continue;
      if (!candidates.has(sid)) candidates.set(sid, new Set());
      candidates.get(sid).add(id);
    }
  }

  const headers = [...candidates.keys()].map(id => registry.headers.get(id)).filter(Boolean);
  const paths = await registry.resolveSessionPaths(headers);
  const owners = new Map();
  for (const [sid, claims] of candidates) {
    const matching = [...claims].filter(id => {
      const row = table.get(id);
      return registry.environments.mainDirectory(row.defaultEnvironmentId) === paths.get(sid);
    });
    // Repeated ids inside a single record have no competing owner. A stale
    // mount or multiple workspaces with the same root cannot break a tie.
    const owner = claims.size === 1 ? [...claims][0] : matching.length === 1 ? matching[0] : undefined;
    if (destination !== undefined && (owner !== destination || matching.length !== 1 || deletedSessions.has(sid))) {
      throw new Error('Session cwd resolves to an ambiguous or different workspace');
    }
    if (owner === undefined) deferredMembership.add(sid);
    else owners.set(sid, owner);
  }
  for (const [id, record] of table.entries()) {
    const keep = ids => {
      const seen = new Set();
      return ids.filter(sid => {
        if (!duplicates.has(sid)) return true;
        if (seen.has(sid)) return false;
        seen.add(sid);
        return !owners.has(sid) || owners.get(sid) === id;
      });
    };
    if (keep(record.sessionIds).length === record.sessionIds.length) continue;
    const next = await table.update(id, current => ({
      ...current, sessionIds: keep(current.sessionIds), updatedAt: new Date().toISOString(),
    }));
    const entity = registry.entities.get(id);
    if (entity) entity.record = next;
  }
  for (const sid of owners.keys()) deferredMembership.delete(sid);
}
