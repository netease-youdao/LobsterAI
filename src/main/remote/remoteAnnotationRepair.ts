import type Database from 'better-sqlite3';

import { RemoteAnnotationDisplayVersion } from './remoteAnnotationText';
import type { RemoteAvailabilityStore } from './remoteAvailabilityStore';
import type { RecoveryCandidate } from './remoteLiveRecovery';
import { assertRemoteSidecarHeadroom } from './remoteSidecarHeadroom';

const ScanLimit = 32;
const CandidateLimit = 4;

interface LedgerStatements {
  previous: Database.Statement;
  page: Database.Statement;
  upsert: Database.Statement;
  checked: Map<string, string>;
}

const ledgerStatements = new WeakMap<Database.Database, LedgerStatements>();
const coreSourceStatements = new WeakMap<Database.Database, Database.Statement>();

function getLedgerStatements(db: Database.Database): LedgerStatements {
  let cached = ledgerStatements.get(db);
  if (!cached) {
    cached = {
      previous: db.prepare('SELECT writer_generation,object_cursor FROM availability_annotation_scan WHERE scope=? AND local_id=?'),
      checked: new Map(),
      page: db.prepare(`SELECT object_id,source_revision,CASE WHEN json_valid(result) THEN json_extract(result,'$.annotationDisplayVersion') END AS version FROM availability_objects
        WHERE scope=? AND local_id=? AND object_id>? AND object_id<'message;' ORDER BY object_id LIMIT ?`),
      upsert: db.prepare(`INSERT INTO availability_annotation_scan VALUES(?,?,?,?) ON CONFLICT(scope,local_id)
        DO UPDATE SET writer_generation=excluded.writer_generation,object_cursor=excluded.object_cursor`),
    };
    ledgerStatements.set(db, cached);
  }
  return cached;
}

function getCoreSourceStatement(core: Database.Database): Database.Statement {
  let cached = coreSourceStatements.get(core);
  if (!cached) {
    cached = core.prepare(`SELECT r.revision,r.deleted,m.type,m.sequence FROM remote_live_revisions r
      JOIN cowork_messages m ON m.id=r.object_id AND m.session_id=r.session_id WHERE r.session_id=? AND r.object_id=?`);
    coreSourceStatements.set(core, cached);
  }
  return cached;
}

/** Inspect acknowledged identities only. Raw metadata is read later by the isolated encoder. */
export function annotationRepairCandidates(core: Database.Database, ledger: RemoteAvailabilityStore,
  scope: string, localId: string, writerGeneration: string): RecoveryCandidate[] {
  const ledgerDb = ledger.db;
  const stmts = getLedgerStatements(ledgerDb);
  const previous = stmts.previous.get(scope, localId) as { writer_generation: string; object_cursor: string } | undefined;
  const saved = previous?.writer_generation === writerGeneration && /^message:[A-Za-z0-9_-]{1,64}$/u.test(previous.object_cursor)
    ? previous.object_cursor : 'message:';
  const key = JSON.stringify([scope, localId, writerGeneration, saved]);
  const cursor = stmts.checked.get(key) || saved;
  const page = stmts.page.all(scope, localId, cursor, ScanLimit) as Array<{ object_id: string; source_revision: string; version: number | null }>;
  stmts.checked.delete(key);
  const result: RecoveryCandidate[] = [];
  let next = '';
  let verifiedUsers = 0;
  if (page.length) {
    const source = getCoreSourceStatement(core);
    for (const item of page) {
      next = item.object_id;
      const objectId = item.object_id.slice('message:'.length);
      if (!/^[A-Za-z0-9_-]{1,64}$/u.test(objectId)) continue;
      const row = source.get(localId, objectId) as { revision: number; deleted: number; type: string; sequence: number } | undefined;
      if (!row || row.deleted || row.type !== 'user') continue;
      if (item.version === RemoteAnnotationDisplayVersion && item.source_revision === String(row.revision)) {
        verifiedUsers += 1;
        continue;
      }
      result.push({ object_id: objectId, revision: row.revision, kind: 'message', position: row.sequence, annotationCheck: true });
      if (result.length === CandidateLimit) break;
    }
  }
  // Do not dirty the sidecar just to rotate over already checked pages.
  // Non-user rows (assistant/tool) never carry annotationDisplayVersion, so a page
  // whose user rows are all verified (or a steady-state rotation after a completed
  // durable pass) advances purely in memory without synchronous F_FULLFSYNC writes.
  // On eviction or restart we repeat a bounded scan from the durable cursor.
  const allVerifiedOnPage = verifiedUsers > 0
    || page.every(item => item.version === RemoteAnnotationDisplayVersion);
  const completedDurablePass = previous !== undefined
    && previous.writer_generation === writerGeneration
    && previous.object_cursor === '';
  if (page.length && !result.length && (allVerifiedOnPage || completedDurablePass)) {
    if (stmts.checked.size >= 2048) stmts.checked.delete(stmts.checked.keys().next().value!);
    stmts.checked.set(key, page.length === ScanLimit ? next : 'message:');
  } else if ((next || previous?.object_cursor) && (previous?.writer_generation !== writerGeneration || previous.object_cursor !== next)) {
    assertRemoteSidecarHeadroom(ledgerDb.name, 256, 0);
    stmts.upsert.run(scope, localId, writerGeneration, next);
  }
  return result;
}
