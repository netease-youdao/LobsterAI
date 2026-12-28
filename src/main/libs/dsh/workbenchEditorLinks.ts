import { createHash } from 'node:crypto';

import type Database from 'better-sqlite3';
import type { SafeStorage } from 'electron';

import { isSettingsEncryptionAvailable } from '../agentSettings/storage';

const TTL_MS = 30 * 60_000;
const MAX_LINKS = 128;

interface Receipt {
  key: string;
  url: string;
  expires: number;
}

// The signed link on an immutable tool result can become stale after the editor
// saves. Keep only the replacement supplied by that editor, scoped to the
// verified source, editor namespace and local binding.
export class WorkbenchEditorLinks {
  private readonly recent = new Map<string, Receipt>();
  private initialized = false;

  constructor(
    private readonly db?: Database.Database,
    private readonly protection?: SafeStorage,
  ) {}

  private localStore() {
    if (!this.db || !this.protection || !isSettingsEncryptionAvailable(this.protection)) return;
    if (!this.initialized) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS local_dsh_editor_links (
          link_key TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES cowork_sessions(id) ON DELETE CASCADE,
          encrypted BLOB NOT NULL,
          expires_at INTEGER NOT NULL
        )
      `);
      this.initialized = true;
    }
    return { db: this.db, protection: this.protection };
  }

  private key(sessionId: string, evidence: string) {
    return createHash('sha256').update(JSON.stringify([sessionId, evidence])).digest('hex');
  }

  remember(sessionId: string, evidence: string, url: string) {
    const key = this.key(sessionId, evidence);
    const receipt = { key, url, expires: Date.now() + TTL_MS };
    this.recent.delete(key);
    this.recent.set(key, receipt);
    if (this.recent.size > MAX_LINKS) {
      const first = this.recent.keys().next();
      if (!first.done) this.recent.delete(first.value);
    }
    try {
      const store = this.localStore();
      if (!store) return;
      const encrypted = store.protection.encryptString(JSON.stringify(receipt));
      store.db.prepare(`
        INSERT OR REPLACE INTO local_dsh_editor_links(link_key, session_id, encrypted, expires_at)
        SELECT ?, cowork_session_id, ?, ? FROM local_dsh_session_bindings WHERE dsh_session_id = ?
      `).run(key, encrypted, receipt.expires, sessionId);
      store.db.prepare(`
        DELETE FROM local_dsh_editor_links WHERE expires_at <= ? OR link_key IN
          (SELECT link_key FROM local_dsh_editor_links ORDER BY expires_at DESC, rowid DESC LIMIT -1 OFFSET ?)
      `).run(Date.now(), MAX_LINKS);
    } catch {
      // Failure to cache a new link must not turn a successful save into a retry.
      console.warn('[DshWorkbench] Editor link is available in memory only');
    }
  }

  latest(sessionId: string, evidence: string) {
    const key = this.key(sessionId, evidence);
    const cached = this.recent.get(key);
    if (cached && cached.expires > Date.now()) return cached.url;
    this.recent.delete(key);
    try {
      const store = this.localStore();
      if (!store) return;
      const row = store.db.prepare(`
        SELECT e.encrypted FROM local_dsh_editor_links e JOIN local_dsh_session_bindings b
          ON b.cowork_session_id = e.session_id
        WHERE e.link_key = ? AND e.expires_at > ? AND b.dsh_session_id = ?
      `).get(key, Date.now(), sessionId) as { encrypted: Buffer } | undefined;
      if (!row) return;
      const receipt = JSON.parse(store.protection.decryptString(row.encrypted)) as Receipt;
      if (receipt.key === key && receipt.expires > Date.now() && typeof receipt.url === 'string') return receipt.url;
    } catch {
      // Expired, corrupt or moved profile. The Host can still validate the original link.
      return;
    }
  }
}
