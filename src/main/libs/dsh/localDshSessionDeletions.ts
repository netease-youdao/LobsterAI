import type Database from 'better-sqlite3';

import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';

/** Device-local deletion receipts survive both a host outage and a desktop restart. */
export class LocalDshSessionDeletions {
  private readonly inFlight = new Set<string>();

  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_dsh_session_deletions (
      dsh_session_id TEXT PRIMARY KEY, files_pending INTEGER NOT NULL DEFAULT 1
    )`);
  }

  /** Called inside the same transaction that deletes the Cowork rows. */
  record(sessionIds: string[]): void {
    this.db.prepare(`
      WITH targets AS (SELECT value AS id FROM json_each(@ids))
      INSERT OR IGNORE INTO local_dsh_session_deletions(dsh_session_id)
      SELECT substr(stored_id, @start) FROM (
        SELECT claude_session_id AS stored_id FROM cowork_sessions WHERE id IN (SELECT id FROM targets)
        UNION
        SELECT json_extract(snapshot_json, '$.storedSessionId') FROM cowork_message_versions
        WHERE session_id IN (SELECT id FROM targets) AND json_valid(snapshot_json)
      )
      WHERE stored_id GLOB @pattern AND NOT EXISTS (
        SELECT 1 FROM cowork_sessions WHERE claude_session_id = stored_id AND id NOT IN (SELECT id FROM targets)
      ) AND NOT EXISTS (
        SELECT 1 FROM cowork_message_versions WHERE session_id NOT IN (SELECT id FROM targets)
          AND CASE WHEN json_valid(snapshot_json) THEN json_extract(snapshot_json, '$.storedSessionId') END = stored_id
      )
    `).run({ ids: JSON.stringify(sessionIds), start: DSH_SESSION_ID_PREFIX.length + 1, pattern: DSH_SESSION_ID_PREFIX + '?*' });
  }

  has(sessionId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM local_dsh_session_deletions WHERE dsh_session_id = ?').get(sessionId));
  }

  private historyStillReferenced(id: string): boolean {
    // Windows and common macOS volumes resolve ASCII case aliases to the same directory.
    const storedId = DSH_SESSION_ID_PREFIX + id;
    return Boolean(this.db.prepare(`
      SELECT 1 FROM cowork_sessions WHERE claude_session_id = @storedId COLLATE NOCASE
      UNION ALL
      SELECT 1 FROM cowork_message_versions
      WHERE CASE WHEN json_valid(snapshot_json) THEN json_extract(snapshot_json, '$.storedSessionId') END
        = @storedId COLLATE NOCASE
      LIMIT 1
    `).get({ storedId }));
  }

  async cleanFiles(remove: (id: string) => Promise<Record<string, unknown>>): Promise<void> {
    const rows = this.db.prepare('SELECT dsh_session_id FROM local_dsh_session_deletions WHERE files_pending = 1')
      .all() as Array<{ dsh_session_id: string }>;
    const pending = rows.map(row => row.dsh_session_id).filter(id => {
      // The host operation accepts a single directory name.
      return !this.inFlight.has(id) && id === id.trim() && !id.endsWith('.') && !/[/\\:\0]/.test(id);
    });
    for (const id of pending) this.inFlight.add(id);
    for (const id of pending) {
      try {
        if (this.historyStillReferenced(id)) continue;
        const result = await remove(id);
        if (!result.skipped) {
          this.db.prepare('UPDATE local_dsh_session_deletions SET files_pending = 0 WHERE dsh_session_id = ?').run(id);
        }
      } catch (error) {
        console.warn('[DshSessionDeletion] Session file cleanup deferred', error);
      } finally {
        this.inFlight.delete(id);
      }
    }
  }
}
