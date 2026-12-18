import type Database from 'better-sqlite3';

const tableExists = (db: Database.Database, table: string): boolean => Boolean(db.prepare(
  "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const catalogItemsMentionOrInvalid = (items: unknown, agentId: string): boolean => {
  if (items === undefined) return false;
  if (!Array.isArray(items)) return true;
  for (const item of items) {
    if (!isRecord(item) || typeof item.agentId !== 'string' || !item.agentId) return true;
    if (item.agentId === agentId) return true;
  }
  return false;
};

const catalogMentionsOrInvalid = (raw: string, agentId: string): boolean => {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return true; }
  if (!isRecord(parsed)) return true;
  if (catalogItemsMentionOrInvalid(parsed.syncedItems, agentId)) return true;
  if (parsed.pending !== undefined && parsed.pending !== null) {
    if (!isRecord(parsed.pending)) return true;
    if (catalogItemsMentionOrInvalid(parsed.pending.items, agentId)) return true;
  }
  return false;
};

const workspaceKeyMentionsOrInvalid = (key: string, agentId: string): boolean => {
  let scope: unknown;
  try { scope = JSON.parse(key.slice('agentWorkspaces:'.length)); } catch { return true; }
  if (!Array.isArray(scope) || (scope.length !== 4 && scope.length !== 5)
    || scope.some(part => typeof part !== 'string' || !part)) return true;
  return scope[scope.length - 1] === agentId;
};

/** Absence of catalog/workspace publication authority permits a new explicit destination choice for an Agent. */
export function hasNoRemoteAgentPublicationAuthority(db: Database.Database, agentId: string): boolean {
  if (tableExists(db, 'remote_state')) {
    for (const row of db.prepare("SELECT value FROM remote_state WHERE key>='agentCatalog:' AND key<'agentCatalog;'")
      .all() as Array<{ value: string }>) {
      if (catalogMentionsOrInvalid(row.value, agentId)) return false;
    }
    for (const row of db.prepare("SELECT key FROM remote_state WHERE key>='agentWorkspaces:' AND key<'agentWorkspaces;'")
      .all() as Array<{ key: string }>) {
      if (workspaceKeyMentionsOrInvalid(row.key, agentId)) return false;
    }
  }
  for (const table of ['remote_sync_target_archives', 'remote_sync_admission_evidence']) {
    if (!tableExists(db, table)) continue;
    for (const row of db.prepare(`SELECT row_json FROM ${table} WHERE table_name='remote_state'`)
      .all() as Array<{ row_json: string }>) {
      let parsed: unknown;
      try { parsed = JSON.parse(row.row_json); } catch { return false; }
      if (!isRecord(parsed) || typeof parsed.key !== 'string' || typeof parsed.value !== 'string') return false;
      if (parsed.key.startsWith('agentCatalog:') && catalogMentionsOrInvalid(parsed.value, agentId)) return false;
      if (parsed.key.startsWith('agentWorkspaces:') && workspaceKeyMentionsOrInvalid(parsed.key, agentId)) return false;
    }
  }
  return true;
}
