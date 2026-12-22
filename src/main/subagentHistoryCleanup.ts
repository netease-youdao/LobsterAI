import type Database from 'better-sqlite3';

import { DSH_SESSION_ID_PREFIX } from '../shared/dshEngine/hostConstants';

/** Called inside the session deletion transaction. A promoted chat owns its own messages. */
export function deleteSubagentHistoryForSessions(db: Database.Database, ids: string[]): void {
  if (!ids.length) return;
  const tables = new Set((db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table'
    AND name IN ('subagent_runs', 'subagent_messages', 'dsh_subagent_agent_bindings', 'dsh_deleted_subagents')
  `).all() as { name: string }[]).map(row => row.name));
  const placeholders = ids.map(() => '?').join(', ');
  // Some older stores have only the run table. Do not depend on foreign key enforcement.
  if (tables.has('subagent_runs')) {
    if (tables.has('subagent_messages')) {
      db.prepare(`DELETE FROM subagent_messages WHERE run_id IN (
        SELECT id FROM subagent_runs WHERE parent_session_id IN (${placeholders})
      )`).run(...ids);
    }
    db.prepare(`DELETE FROM subagent_runs WHERE parent_session_id IN (${placeholders})`).run(...ids);
  }
  if (tables.has('dsh_subagent_agent_bindings')) {
    db.prepare(`DELETE FROM dsh_subagent_agent_bindings WHERE root_cowork_session_id IN (${placeholders})`).run(...ids);
  }
  if (tables.has('dsh_deleted_subagents')) {
    db.prepare(`DELETE FROM dsh_deleted_subagents WHERE parent_session_id IN (${placeholders})`).run(...ids);
  }
}

/** Older releases removed the parent and bindings but left native DSH runs behind.
 * Leave imported histories alone: their parent may not have been migrated yet. */
export function removeOrphanedDshRuns(db: Database.Database): number {
  const orphan = `session_key = id AND id GLOB ? AND parent_session_id <> ''
    AND NOT EXISTS (SELECT 1 FROM cowork_sessions s WHERE s.id = subagent_runs.parent_session_id)`;
  const pattern = DSH_SESSION_ID_PREFIX + '?*';
  return db.transaction(() => {
    db.prepare(`DELETE FROM subagent_messages WHERE run_id IN (
      SELECT id FROM subagent_runs WHERE ${orphan}
    )`).run(pattern);
    return db.prepare(`DELETE FROM subagent_runs WHERE ${orphan}`).run(pattern).changes;
  })();
}
