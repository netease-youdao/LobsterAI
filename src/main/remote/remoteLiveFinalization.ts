import type Database from 'better-sqlite3';

import { RemoteRunStatus } from '../../shared/remote/constants';
import { payloadHash } from './canonical';
import type { AvailabilityRequest, AvailabilitySession, RemoteAvailabilityStore } from './remoteAvailabilityStore';
import type { RemoteLiveCandidate } from './remoteLiveCandidates';
import { isLiveIdentityValid, RemoteLiveEncodingLimits } from './remoteLiveMetadata';

const terminal = new Set<string>([RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Cancelled, RemoteRunStatus.Interrupted]);
const PageSize = 16;

/** A different turn's status, a corrupt row or a missing run cannot finish this message. */
export function liveRunFinished(core: Database.Database, localId: string, runId: unknown): boolean {
  if (!isLiveIdentityValid(runId)) return false;
  const read = core.prepare(`SELECT CASE WHEN octet_length(value)<=32768 AND json_valid(value)
    THEN json_extract(value,'$.runId') END AS id, CASE WHEN octet_length(value)<=32768 AND json_valid(value)
    THEN json_extract(value,'$.status') END AS status FROM remote_state WHERE key=?`);
  const active = read.get(`run:${localId}`) as { id: string; status: string } | undefined;
  if (active?.id === runId) return terminal.has(active.status);
  if (active && !isLiveIdentityValid(active.id)) return false;
  const historical = read.get(`runHistory:${localId}:${runId}`) as { id: string; status: string } | undefined;
  return historical?.id === runId && terminal.has(historical.status);
}

export function initializeFinalizations(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS availability_live_streams(
    scope TEXT NOT NULL,local_id TEXT NOT NULL,session_id TEXT NOT NULL,writer_generation TEXT NOT NULL,
    object_id TEXT NOT NULL,run_id TEXT NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(scope,local_id,session_id,writer_generation,object_id)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS availability_stream_scan(
    scope TEXT NOT NULL,local_id TEXT NOT NULL,session_id TEXT NOT NULL,writer_generation TEXT NOT NULL,
    cursor TEXT NOT NULL,upper_key TEXT NOT NULL,PRIMARY KEY(scope,local_id)) WITHOUT ROWID;`);
}

function remember(db: Database.Database, args: string[], id: string, run: string, revision: number): void {
  db.prepare(`INSERT INTO availability_live_streams VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(scope,local_id,session_id,writer_generation,object_id) DO UPDATE SET
    revision=excluded.revision,run_id=excluded.run_id WHERE revision<excluded.revision`)
    .run(...args, id, run, revision);
}

/** In the transaction sealing the original request or committing its receipt. */
export function trackLiveStream(db: Database.Database, request: AvailabilityRequest, confirmed = false): void {
  const { sessionId, writerGeneration, objectKind, objectId, sourceObjectRevision, payload } = request.body;
  if (request.lane !== 'live' || objectKind !== 'message' || !payload || !sessionId || !writerGeneration) return;
  const args = [request.scope, request.localId, sessionId, writerGeneration];
  if (payload.status === 'streaming' && isLiveIdentityValid(payload.runId))
    remember(db, args, objectId, payload.runId, Number(sourceObjectRevision));
  else if (confirmed && payload.status === 'complete')
    db.prepare(`DELETE FROM availability_live_streams WHERE scope=? AND local_id=? AND session_id=?
      AND writer_generation=? AND object_id=? AND revision<=?`).run(...args, objectId, sourceObjectRevision);
}

// Old receipts have no messageStatus. Recover only explicit, bounded run bindings in key order.
function upgrade(core: Database.Database, db: Database.Database, args: string[]): void {
  const cursor = db.prepare('SELECT cursor,upper_key FROM availability_stream_scan WHERE scope=? AND local_id=? AND session_id=? AND writer_generation=?')
    .get(...args) as { cursor: string; upper_key: string } | undefined;
  const [scope, localId] = args;
  if (cursor && cursor.cursor === cursor.upper_key) return;
  const upper = cursor?.upper_key ?? (db.prepare(`SELECT object_id FROM availability_objects WHERE scope=? AND local_id=?
    AND object_id>='message:' AND object_id<'message;' ORDER BY object_id DESC LIMIT 1`).pluck().get(scope, localId) as string | undefined ?? '');
  const rows = db.prepare(`SELECT object_id,source_revision,CASE WHEN json_valid(result) THEN json_extract(result,'$.messageStatus') END AS status
    FROM availability_objects WHERE scope=? AND local_id=? AND object_id>? AND object_id<=? ORDER BY object_id LIMIT ?`)
    .all(scope, localId, cursor?.cursor ?? 'message:', upper, PageSize) as Array<{ object_id: string; source_revision: string; status: string | null }>;
  const binding = core.prepare(`SELECT CASE WHEN octet_length(metadata)<=? AND json_valid(metadata)
    THEN CASE WHEN json_type(metadata,'$.isStreaming')='true' THEN json_extract(metadata,'$.remoteRunId') END END AS run
    FROM cowork_messages WHERE session_id=? AND id=?`).pluck();
  db.transaction(() => {
    for (const row of rows) {
      if (row.status || !Number.isSafeInteger(Number(row.source_revision))) continue;
      const id = row.object_id.slice('message:'.length);
      const run = binding.get(RemoteLiveEncodingLimits.RawMetadataBytes, localId, id);
      if (isLiveIdentityValid(run)) remember(db, args, id, run, Number(row.source_revision));
    }
    db.prepare('INSERT OR REPLACE INTO availability_stream_scan VALUES(?,?,?,?,?,?)')
      .run(...args, rows.length === PageSize ? rows.at(-1)!.object_id : upper, upper);
  })();
}

export class LiveFinalizations {
  private readonly cursors = new Map<string, string>();

  candidates(core: Database.Database, ledger: RemoteAvailabilityStore, state: AvailabilitySession): RemoteLiveCandidate[] {
    const { scope, localId, sessionId, writerGeneration } = state;
    const args = [scope, localId, sessionId, writerGeneration], key = JSON.stringify(args);
    const db = ledger.db;
    upgrade(core, db, args);
    const rows = db.prepare(`SELECT object_id,run_id,revision FROM availability_live_streams WHERE scope=? AND local_id=?
      AND session_id=? AND writer_generation=? AND object_id>? ORDER BY object_id LIMIT ?`)
      .all(...args, this.cursors.get(key) ?? '', PageSize) as Array<{ object_id: string; run_id: string; revision: number }>;
    if (this.cursors.size >= 1024) this.cursors.delete(this.cursors.keys().next().value!);
    if (rows.length === PageSize) this.cursors.set(key, rows.at(-1)!.object_id); else this.cursors.delete(key);
    if (!rows.length) return [];
    const result: RemoteLiveCandidate[] = [];
    for (const { object_id, run_id, revision } of rows) {
      const source = core.prepare('SELECT revision,deleted FROM remote_live_revisions WHERE session_id=? AND object_id=?')
        .get(localId, object_id) as { revision: number; deleted: number } | undefined;
      if (!source || source.revision < revision) continue;
      if (source.deleted) {
        const id = 'message.deleted:' + object_id;
        if (ledger.controlHashes(state, [id])[id] === payloadHash({ eventType: 'message.deleted',
          payload: { messageId: object_id, sourceObjectRevision: String(source.revision) } }))
          db.prepare(`DELETE FROM availability_live_streams WHERE scope=? AND local_id=? AND session_id=?
            AND writer_generation=? AND object_id=? AND revision=?`).run(...args, object_id, revision);
        continue;
      }
      if (source.revision === revision) {
        if (!liveRunFinished(core, localId, run_id)) continue;
        // Run termination is a genuine projection dependency. The CAS survives a lost
        // ACK or restart, and never promotes an unrelated or already newer revision.
        const touched = core.prepare(`UPDATE remote_live_revisions SET revision=revision+1 WHERE session_id=?
          AND object_id=? AND revision=? AND deleted=0`).run(localId, object_id, revision);
        if (!touched.changes) continue;
        source.revision++;
      }
      result.push({ kind: 'message', object_id, revision: source.revision, position: 0 });
    }
    return result;
  }
}
