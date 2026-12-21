import type Database from 'better-sqlite3';

import type { AvailabilitySession, RemoteAvailabilityStore } from './remoteAvailabilityStore';
import { HistoryKind, type HistoryPosition, historySource } from './remoteHistoryDiscovery';
import { installInventory } from './remoteHistoryInventory';
import { HistoryMode } from './remoteHistoryProtocol';
import { isLiveIdentityValid } from './remoteLiveMetadata';
import type { RecoveryCandidate } from './remoteLiveRecovery';
import { assertRemoteSidecarHeadroom } from './remoteSidecarHeadroom';

const MaxCandidates = 12;
const ResetPage = 128;
const RecheckMs = 24 * 60 * 60 * 1000;
export const HistoryItem = {
  Pending: 'pending', Complete: 'complete', DesktopOnly: 'desktop_only',
  Excluded: 'local_only', Deleted: 'deleted', Gap: 'gap',
} as const;
type ItemState = typeof HistoryItem[keyof typeof HistoryItem];
export interface Scan {
  retired_cursor: string | null;
  tool_cursor: string | null;
  session_id: string;
  writer_generation: string;
  position: number | null;
  created: number;
  message_id: string;
  scanned: number;
  change_id: number;
  next_check: number;
  ticket: number;
  supports_coverage: number;
}
export interface HistoryRow {
  ticket: number;
  kind: HistoryKind;
  object_id: string;
  revision: number;
  outcome: ItemState;
  payload_hash: string | null;
  expected: string | null;
  expected_snapshot: string | null;
}

/** Pre-coverage v3 receipts have no payload hash. They can guard an edit, never prove the current content. */
export function priorProjectionRevision(
  state: AvailabilitySession,
  item: Pick<RecoveryCandidate, 'kind' | 'object_id' | 'revision'>,
  ack: ReturnType<RemoteAvailabilityStore['object']>,
): string {
  if (!ack || !/^[1-9][0-9]*$/u.test(ack.sourceRevision)
    || !Number.isSafeInteger(item.revision) || Number(ack.sourceRevision) >= item.revision) return '0';
  const result = ack.result;
  return (result.state === 'accepted' || result.state === 'superseded' && result.reason === 'ALREADY_REPRESENTED')
    && result.sessionId === state.sessionId && result.writerGeneration === state.writerGeneration
    && result.objectKind === item.kind && result.objectId === item.object_id
    && result.sourceObjectRevision === ack.sourceRevision
    && typeof result.projectionRevision === 'string' && /^[1-9][0-9]*$/u.test(result.projectionRevision)
    ? result.projectionRevision : '0';
}

function prepare(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS availability_history_round(scope TEXT PRIMARY KEY,local_id TEXT);
    CREATE TABLE IF NOT EXISTS availability_history_queue(
      ticket INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,local_id TEXT NOT NULL,
      visit INTEGER NOT NULL DEFAULT 0,initial INTEGER NOT NULL DEFAULT 0,UNIQUE(scope,local_id));
    CREATE INDEX IF NOT EXISTS idx_availability_history_turn ON availability_history_queue(scope,initial DESC,ticket);
    CREATE TRIGGER IF NOT EXISTS availability_history_enqueue AFTER INSERT ON availability_sessions BEGIN
      INSERT INTO availability_history_queue(scope,local_id) VALUES(NEW.scope,NEW.local_id)
        ON CONFLICT(scope,local_id) DO NOTHING;
    END;
    CREATE TABLE IF NOT EXISTS availability_history_scans(
      scope TEXT NOT NULL, local_id TEXT NOT NULL, session_id TEXT NOT NULL, writer_generation TEXT NOT NULL,
      position INTEGER, created INTEGER, message_id TEXT, scanned INTEGER NOT NULL, change_id INTEGER NOT NULL,
      next_check INTEGER NOT NULL, ticket INTEGER NOT NULL DEFAULT 0,retired_cursor TEXT,tool_cursor TEXT,supports_coverage INTEGER NOT NULL,
      PRIMARY KEY(scope,local_id));
    CREATE TABLE IF NOT EXISTS availability_history_items(
      ticket INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, local_id TEXT NOT NULL,
      kind TEXT NOT NULL, object_id TEXT NOT NULL, revision INTEGER NOT NULL, outcome TEXT NOT NULL,
      payload_hash TEXT, expected TEXT, expected_snapshot TEXT, serial INTEGER NOT NULL DEFAULT 0, UNIQUE(scope,local_id,kind,object_id));
    CREATE INDEX IF NOT EXISTS idx_availability_history_pending ON availability_history_items(scope,local_id,outcome,ticket);`);
  installInventory(db);
  return {
    known: db.prepare(`SELECT i.outcome,i.expected FROM availability_history_items i
      JOIN availability_history_scans s USING(scope,local_id)
      WHERE i.scope=? AND i.local_id=? AND i.kind=? AND i.object_id=? AND i.revision=?
        AND s.session_id=? AND s.writer_generation=?`),
    round: db.prepare('SELECT local_id FROM availability_history_round WHERE scope=?'),
    seed: db.prepare('SELECT local_id FROM availability_sessions WHERE scope=? AND local_id>? ORDER BY local_id LIMIT 32'),
    enqueue: db.prepare('INSERT OR IGNORE INTO availability_history_queue(scope,local_id,initial) VALUES(?,?,1)'),
    front: db.prepare('SELECT ticket,local_id,visit FROM availability_history_queue WHERE scope=? ORDER BY initial DESC,ticket LIMIT 1'),
    serve: db.prepare(`UPDATE availability_history_queue SET initial=0,visit=(visit+1)%8,
      ticket=(SELECT MAX(ticket)+1 FROM availability_history_queue) WHERE ticket=?`),
    saveRound: db.prepare('INSERT OR REPLACE INTO availability_history_round VALUES(?,?)'),
    scan: db.prepare('SELECT * FROM availability_history_scans WHERE scope=? AND local_id=?'),
    save: db.prepare(`INSERT INTO availability_history_scans(scope,local_id,session_id,writer_generation,
      position,created,message_id,scanned,change_id,next_check,retired_cursor,tool_cursor,supports_coverage) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(scope,local_id) DO UPDATE SET session_id=excluded.session_id,writer_generation=excluded.writer_generation,
      position=excluded.position,created=excluded.created,message_id=excluded.message_id,
      scanned=excluded.scanned,change_id=excluded.change_id,next_check=excluded.next_check,
      retired_cursor=excluded.retired_cursor,tool_cursor=excluded.tool_cursor,supports_coverage=excluded.supports_coverage`),
    reset: db.prepare('INSERT OR REPLACE INTO availability_history_checks(scope,local_id) VALUES(?,?)'),
    audit: db.prepare('UPDATE availability_history_checks SET proof=NULL WHERE scope=? AND local_id=?'),
    invalidate: db.prepare('DELETE FROM availability_history_scans WHERE scope=? AND local_id=?'),
    any: db.prepare('SELECT 1 FROM availability_history_items WHERE scope=? AND local_id=? LIMIT 1'),
    forget: db.prepare(`DELETE FROM availability_history_items WHERE ticket IN (
      SELECT ticket FROM availability_history_items WHERE scope=? AND local_id=? LIMIT ?)`),
    add: db.prepare(`INSERT INTO availability_history_items(scope,local_id,kind,object_id,revision,outcome)
      VALUES(?,?,?,?,?,?) ON CONFLICT(scope,local_id,kind,object_id) DO UPDATE SET
      revision=excluded.revision,outcome=excluded.outcome,payload_hash=NULL,expected=NULL,expected_snapshot=NULL
      WHERE revision<>excluded.revision OR (excluded.outcome='deleted' AND outcome<>'deleted') OR (? AND outcome='gap')`),
    pending: db.prepare(`SELECT * FROM availability_history_items WHERE scope=? AND local_id=? AND outcome='pending'
      AND ticket>? ORDER BY ticket LIMIT ?`),
    rotate: db.prepare('UPDATE availability_history_scans SET ticket=? WHERE scope=? AND local_id=?'),
    settle: db.prepare('UPDATE availability_history_items SET outcome=?,payload_hash=?,expected=NULL,expected_snapshot=NULL WHERE ticket=? AND revision=?'),
    finish: db.prepare(`UPDATE availability_history_items SET outcome=?,payload_hash=?,expected_snapshot=NULL,expected=CASE WHEN ? IS NOT NULL THEN 'compare' END
      WHERE scope=? AND local_id=? AND kind=? AND object_id=? AND revision=? AND outcome='pending'`),
  };
}
const statements = new WeakMap<Database.Database, ReturnType<typeof prepare>>();
export function historyLedger(db: Database.Database): ReturnType<typeof prepare> {
  let sql = statements.get(db);
  if (!sql) { sql = prepare(db); statements.set(db, sql); }
  return sql;
}

/** Stable per-writer discovery, independent of the hot list and the legacy source/ACK stream. */
export class RemoteHistoryBackfill {
  private reserved?: { scope: string; local_id: string; visit: number };
  private readonly visits = new Map<string, number>();
  constructor(private readonly ledger: RemoteAvailabilityStore) {}

  // The hot set can also contain imported history. It must respect a completed comparison, a known gap
  // or a pending conditional write even when that key is outside the current ticket window.
  owns(state: AvailabilitySession, candidate: RecoveryCandidate): boolean {
    const row = historyLedger(this.ledger.db).known.get(state.scope, state.localId, candidate.kind,
      candidate.object_id, candidate.revision, state.sessionId, state.writerGeneration) as HistoryRow | undefined;
    return !!row && (row.outcome !== HistoryItem.Pending || row.expected !== null);
  }

  retry(state: AvailabilitySession): boolean {
    const db = this.ledger.db, sql = historyLedger(db);
    const { scope, localId } = state;
    const scan = sql.scan.get(scope, localId) as Scan | undefined;
    if (!scan || scan.writer_generation !== state.writerGeneration || scan.session_id !== state.sessionId) return false;
    return db.transaction(() => {
      const affected = db.prepare(`UPDATE availability_history_items SET outcome='pending',expected=NULL,expected_snapshot=NULL,payload_hash=NULL
        WHERE ticket IN (SELECT ticket FROM availability_history_items WHERE scope=? AND local_id=? AND outcome='gap'
          AND ticket>? ORDER BY ticket LIMIT 32)`).run(scope, localId, 0).changes;
      const audit = sql.audit.run(scope, localId);
      return affected > 0 || audit.changes > 0;
    })();
  }

  nextSession(scope: string): string | undefined {
    const db = this.ledger.db, sql = historyLedger(db);
    // Seed old mappings incrementally. The insert trigger appends new arrivals behind existing waiters.
    this.reserved = db.transaction(() => {
      const cursor = sql.round.get(scope) as { local_id: string | null } | undefined;
      if (cursor?.local_id !== null) {
        const rows = sql.seed.all(scope, cursor?.local_id ?? '') as { local_id: string }[];
        for (const row of rows) sql.enqueue.run(scope, row.local_id);
        sql.saveRound.run(scope, rows.length === 32 ? rows.at(-1)!.local_id : null);
      }
      const row = sql.front.get(scope) as { ticket: number; local_id: string; visit: number } | undefined;
      if (!row) return;
      sql.serve.run(row.ticket);
      return { scope, local_id: row.local_id, visit: row.visit };
    })();
    return this.reserved?.local_id;
  }

  turn(state: AvailabilitySession, useReservation = true): number {
    if (useReservation && this.reserved?.scope === state.scope && this.reserved.local_id === state.localId) return this.reserved.visit;
    const key = state.writerGeneration + ':' + state.localId;
    const visit = this.visits.get(key) ?? 0;
    if (this.visits.size >= 2048 && !this.visits.has(key)) this.visits.delete(this.visits.keys().next().value!);
    this.visits.set(key, (visit + 1) % 8);
    return visit;
  }

  private discover(core: Database.Database, state: AvailabilitySession, verify: boolean, auditOnly: boolean): Scan | undefined {
    const mode = auditOnly ? HistoryMode.AuditOnly : verify ? HistoryMode.Repair : HistoryMode.Compatibility;
    const { scope, localId, writerGeneration, sessionId } = state;
    const db = this.ledger.db, sql = historyLedger(db);
    const previous = sql.scan.get(scope, localId) as Scan | undefined;
    const source = historySource(core);
    let scan = previous?.session_id === sessionId && previous.writer_generation === writerGeneration
      && previous.supports_coverage === mode ? previous : undefined;
    const audit = !!scan?.scanned && scan.next_check <= Date.now();
    if (scan) {
      const latest = source.latest.get(localId) as { started: number; change_id: number } | undefined;
      if (!latest || latest.started > scan.change_id || latest.change_id < scan.change_id) scan = undefined;
      else if (latest.change_id === scan.change_id && scan.scanned && scan.retired_cursor === null && scan.tool_cursor === null && !audit) return scan;
    }
    if (!scan && (previous || sql.any.get(scope, localId))) {
      // Invalidate first, then discard old indexes a bounded page at a time. Absence of a scan
      // also fences in-flight replies and resumes cleanup after a restart or another mode change.
      const more = db.transaction(() => {
        sql.invalidate.run(scope, localId);
        sql.audit.run(scope, localId);
        return sql.forget.run(scope, localId, ResetPage).changes === ResetPage;
      })();
      if (more) return;
    }
    const cursor: HistoryPosition | null = scan && !audit && scan.position !== null
      ? { position: scan.position, created: scan.created, id: scan.message_id } : null;
    const page = source.read(localId, cursor, !audit && !!scan?.scanned, scan?.change_id ?? null,
      scan && !audit ? scan.retired_cursor : '', scan && !audit ? scan.tool_cursor : '');
    assertRemoteSidecarHeadroom(db.name, 4096 + page.objects.length * 512, 0);
    // Never advance a cursor separately from its work. Core revisions are idempotent if this WAL rolls back.
    db.transaction(() => {
      if (!scan) sql.reset.run(scope, localId);
      else if (audit) sql.audit.run(scope, localId);
      for (const item of page.objects) {
        const hidden = item.deleted && this.ledger.object(scope, localId, item.kind + ':' + item.objectId)?.result.state === HistoryItem.Excluded;
        // Nested legacy tool IDs follow the encoder's existing local-only policy. Never include them in a descriptor.
        const outcome = hidden ? HistoryItem.Excluded
          : item.kind === HistoryKind.Message && !isLiveIdentityValid(item.objectId) ? HistoryItem.Gap
            : item.deleted ? HistoryItem.Deleted : HistoryItem.Pending;
        sql.add.run(scope, localId, item.kind, item.objectId, item.revision, outcome, Number(verify && (audit || !scan?.scanned)));
      }
      sql.save.run(scope, localId, sessionId, writerGeneration, page.cursor?.position ?? null,
        page.cursor?.created ?? null, page.cursor?.id ?? null, Number(page.scanned), page.watermark,
        !audit && scan?.scanned ? scan.next_check : Date.now() + RecheckMs, page.retiredCursor, page.toolCursor, mode);
    })();
    return sql.scan.get(scope, localId) as Scan;
  }

  finish(state: AvailabilitySession, kind: HistoryKind, id: string, revision: string, outcome: ItemState, hash?: string): void {
    historyLedger(this.ledger.db).finish.run(outcome, hash ?? null, hash ?? null, state.scope, state.localId, kind, id, revision);
  }

  candidates(core: Database.Database, state: AvailabilitySession, verify = false, auditOnly = false): RecoveryCandidate[] {
    if (!verify && auditOnly) return [];
    const scan = this.discover(core, state, verify, auditOnly);
    if (!scan) return [];
    const { scope, localId } = state;
    const db = this.ledger.db, sql = historyLedger(db);
    return db.transaction(() => {
      let items = sql.pending.all(scope, localId, scan.ticket, MaxCandidates) as HistoryRow[];
      if (scan.ticket && !items.length) items = sql.pending.all(scope, localId, 0, MaxCandidates) as HistoryRow[];
      if (!items.length) return [];
      const candidates: RecoveryCandidate[] = [];
      for (const item of items) {
        const key = item.kind + ':' + item.object_id;
        const ack = this.ledger.object(scope, localId, key);
        if (item.expected === null && ack?.sourceRevision === String(item.revision)) {
          const result = ack.result;
          if (result.state === HistoryItem.Excluded) {
            sql.settle.run(HistoryItem.Excluded, null, item.ticket, item.revision);
            continue;
          }
          if (result.state === 'accepted' || (result.state === 'superseded' && result.reason === 'ALREADY_REPRESENTED')) {
            const representation = result.representation === HistoryItem.Complete ? HistoryItem.Complete
              : result.representation === HistoryItem.DesktopOnly ? HistoryItem.DesktopOnly : HistoryItem.Gap;
            const bound = result.sessionId === state.sessionId && result.writerGeneration === state.writerGeneration
              && result.objectKind === item.kind && result.objectId === item.object_id
              && result.sourceObjectRevision === String(item.revision);
            if (bound && /^[a-f0-9]{64}$/u.test(result.payloadHash) && representation !== HistoryItem.Gap) {
              sql.settle.run(representation, result.payloadHash, item.ticket, item.revision);
              continue;
            }
            if (!verify) {
              sql.settle.run(HistoryItem.Gap, null, item.ticket, item.revision);
              continue;
            }
          }
          if (result.state === 'rejected' || (!verify && result.state === 'superseded' && result.reason !== 'ALREADY_REPRESENTED')) {
            sql.settle.run(HistoryItem.Gap, null, item.ticket, item.revision);
            continue;
          }
        }
        candidates.push({ kind: item.kind, object_id: item.object_id, revision: item.revision, position: 0,
          history: true, inventoryOnly: verify && item.expected === null,
          historyDigest: item.expected === null ? undefined : item.payload_hash ?? undefined,
          expectedSnapshotVersion: item.expected_snapshot ?? undefined,
          expectedProjectionRevision: item.expected ?? priorProjectionRevision(state, item, ack) });
      }
      const next = items.length === MaxCandidates ? items.at(-1)!.ticket : 0;
      if (next !== scan.ticket) sql.rotate.run(next, scope, localId);
      return candidates;
    })();
  }
}
