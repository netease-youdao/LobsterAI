import type Database from 'better-sqlite3';

import { HistoryStatus } from './remoteHistoryProtocol';

export interface HistoryInventory {
  serial: number;
  pending: number;
  messages: number;
  tools: number;
  deletions: number;
  desktop_only: number;
  gaps: number;
  proof: string | null;
}

/** Read only scalar evidence. Can also run in the read-only health worker before the first live turn. */
export function inventoryHealth(db: Database.Database, scope: string, localId: string, sessionId: string, writer: string,
  controlEpoch: unknown, factSeq: unknown) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='availability_history_checks'").get())
    return { pending: true, gap: false, desktopOnly: false };
  const stats = db.prepare(`SELECT s.scanned, s.retired_cursor, s.tool_cursor, c.pending, c.gaps, c.desktop_only, c.serial, s.change_id,
    CASE WHEN length(c.proof)<=2048 AND json_valid(c.proof) THEN c.proof END AS proof
    FROM availability_history_checks c JOIN availability_history_scans s USING(scope,local_id)
    WHERE c.scope=? AND c.local_id=? AND s.session_id=? AND s.writer_generation=? AND s.supports_coverage>0`).get(scope, localId, sessionId, writer) as
    (HistoryInventory & { scanned: number; change_id: number; retired_cursor: string | null; tool_cursor: string | null }) | undefined;
  const proof = stats?.proof && JSON.parse(stats.proof);
  const checked = stats && stats.scanned && stats.retired_cursor === null && stats.tool_cursor === null && !stats.pending
    && proof?.controlEpoch === controlEpoch && proof?.factSeq === factSeq && proof?.serial === stats.serial && proof.through === stats.change_id
    && (proof.state === HistoryStatus.Partial || proof.state === HistoryStatus.Verified
      && /^[a-f0-9]{64}$/u.test(proof.manifest) && /^[a-f0-9]{64}$/u.test(proof.digest));
  return { pending: !checked, gap: Boolean(stats?.gaps), desktopOnly: Boolean(stats?.desktop_only) };
}

// Counters and a per-key generation avoid counting or hashing a whole conversation on each live tick.
// This table is disposable along with the rest of the availability sidecar. It contains no display text.
export function installInventory(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS availability_history_checks(
      scope TEXT NOT NULL,local_id TEXT NOT NULL,serial INTEGER NOT NULL DEFAULT 0,
      pending INTEGER NOT NULL DEFAULT 0,messages INTEGER NOT NULL DEFAULT 0,tools INTEGER NOT NULL DEFAULT 0,
      deletions INTEGER NOT NULL DEFAULT 0,desktop_only INTEGER NOT NULL DEFAULT 0,gaps INTEGER NOT NULL DEFAULT 0,
      proof TEXT,PRIMARY KEY(scope,local_id));
    CREATE INDEX IF NOT EXISTS idx_availability_history_dirty ON availability_history_items(scope,local_id,serial);
    CREATE INDEX IF NOT EXISTS idx_availability_history_compare ON availability_history_items(scope,local_id,kind,object_id)
      WHERE expected='compare';
    CREATE INDEX IF NOT EXISTS idx_availability_history_diff ON availability_history_items(scope,local_id,ticket)
      WHERE expected IS NOT NULL AND outcome<>'pending';
    CREATE TRIGGER IF NOT EXISTS availability_history_retire AFTER DELETE ON availability_sessions BEGIN
      DELETE FROM availability_history_queue WHERE scope=OLD.scope AND local_id=OLD.local_id;
      DELETE FROM availability_history_items WHERE scope=OLD.scope AND local_id=OLD.local_id;
      DELETE FROM availability_history_scans WHERE scope=OLD.scope AND local_id=OLD.local_id;
      DELETE FROM availability_history_checks WHERE scope=OLD.scope AND local_id=OLD.local_id;
    END;`);
  const counters = (row: string): Record<string, string> => ({
    pending: `${row}.outcome='pending'`,
    messages: `${row}.kind='message' AND ${row}.outcome IN ('complete','desktop_only')`,
    tools: `${row}.kind='tool' AND ${row}.outcome IN ('complete','desktop_only')`,
    deletions: `${row}.outcome='deleted'`,
    desktop_only: `${row}.outcome='desktop_only'`,
    gaps: `${row}.outcome='gap'`,
  });
  const before = counters('OLD');
  for (const update of [false, true]) {
    const changes = Object.entries(counters('NEW')).map(([key, value]) =>
      `${key}=${key}+(${value})${update ? `-(${before[key]})` : ''}`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS availability_history_count_${update ? 'update' : 'insert'}
      AFTER ${update ? 'UPDATE OF revision,outcome,payload_hash' : 'INSERT'} ON availability_history_items
      ${update ? 'WHEN OLD.revision<>NEW.revision OR OLD.outcome<>NEW.outcome OR OLD.payload_hash IS NOT NEW.payload_hash' : ''} BEGIN
        UPDATE availability_history_checks SET serial=serial+1,${changes.join(',')}
          WHERE scope=NEW.scope AND local_id=NEW.local_id;
        UPDATE availability_history_items SET serial=(SELECT serial FROM availability_history_checks
          WHERE scope=NEW.scope AND local_id=NEW.local_id) WHERE ticket=NEW.ticket;
      END;`);
    // An ordinary live receipt, annotation repair or late publication resolution can repair a prior gap.
    db.exec(`CREATE TRIGGER IF NOT EXISTS availability_history_receipt_${update ? 'update' : 'insert'}
      AFTER ${update ? 'UPDATE OF result,source_revision' : 'INSERT'} ON availability_objects BEGIN
        UPDATE availability_history_items SET outcome='pending',expected=NULL,expected_snapshot=NULL,payload_hash=NULL
          WHERE scope=NEW.scope AND local_id=NEW.local_id AND kind=substr(NEW.object_id,1,instr(NEW.object_id,':')-1)
            AND object_id=substr(NEW.object_id,instr(NEW.object_id,':')+1) AND revision=NEW.source_revision
            AND outcome<>'deleted';
      END;`);
  }
}
