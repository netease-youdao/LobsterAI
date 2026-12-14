import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

import { serverPayloadHash, stableJson } from './canonical';
import type { AvailabilityContext } from './remoteAvailabilityPublisher';
import type { AvailabilitySession, RemoteAvailabilityStore } from './remoteAvailabilityStore';
import { HistoryItem, historyLedger, type HistoryRow, type Scan } from './remoteHistoryBackfill';
import { historySource } from './remoteHistoryDiscovery';
import type { HistoryInventory } from './remoteHistoryInventory';
import { HistoryMode, HistoryProtocol, HistoryStatus } from './remoteHistoryProtocol';
import { isLiveIdentityValid } from './remoteLiveMetadata';

const RepairReasons = new Set(['missing', 'older', 'upgrade']);
const Differences = new Set([...RepairReasons, 'conflict', 'newer', 'deleted', 'unavailable', 'deletion_pending']);
const PageSize = 32;
const ProgressMs = 30_000;
const Blocked = 'blocked';
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const decimal = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/u.test(value);
export const historyRepairPaused = (context: AvailabilityContext): boolean =>
  context.recoveryCapabilities?.includes(HistoryProtocol.RepairPaused) === true;
export const supportsHistory = (context: AvailabilityContext): boolean => context.supported &&
  context.publicationResolutionSupported === true && context.recoveryCapabilities?.includes(HistoryProtocol.Capability) === true;

interface Proof {
  id: string;
  serial: number;
  controlEpoch: string;
  factSeq: string;
  through: number;
  offset: number;
  digest: string;
  lastKind: string;
  lastId: string;
  state: string;
  manifest?: string;
  snapshot?: string;
  readerGeneration?: string;
  readSeq?: string;
  differences?: number;
  next?: number;
}
function proofOf(stats: HistoryInventory): Proof | null {
  if (!stats.proof) return null;
  try {
    const row = JSON.parse(stats.proof) as Proof;
    if (row?.state === HistoryStatus.Verified && (!digest(row.manifest) || !digest(row.digest)
      || !decimal(row.snapshot) || !decimal(row.readSeq) || !decimal(row.readerGeneration))) return null;
    if (row && isLiveIdentityValid(row.id) && isLiveIdentityValid(row.controlEpoch) && decimal(row.factSeq) && Number.isSafeInteger(row.serial) && Number.isSafeInteger(row.offset)
      && Number.isSafeInteger(row.through) && typeof row.state === 'string' && typeof row.lastId === 'string'
      && typeof row.lastKind === 'string' && (row.digest === '' || digest(row.digest))) return row;
  } catch { /* Losing an optional checkpoint requires a new metadata scan. */ }
  return null;
}
function prepare(db: Database.Database) {
  historyLedger(db);
  const inventory = `SELECT * FROM availability_history_items WHERE scope=? AND local_id=?
    AND outcome IN ('complete','desktop_only','deleted')`;
  return {
    stats: db.prepare('SELECT * FROM availability_history_checks WHERE scope=? AND local_id=?'),
    save: db.prepare('UPDATE availability_history_checks SET proof=? WHERE scope=? AND local_id=? AND serial=?'),
    page: db.prepare(inventory + ' AND (kind,object_id)>(?,?) ORDER BY kind,object_id LIMIT ?'),
    changed: db.prepare('SELECT * FROM availability_history_items WHERE scope=? AND local_id=? AND serial>? ORDER BY serial LIMIT ?'),
    probes: db.prepare(`SELECT * FROM availability_history_items WHERE scope=? AND local_id=?
      AND expected='compare' ORDER BY kind,object_id LIMIT ?`),
    compared: db.prepare(`UPDATE availability_history_items SET outcome=?,expected=?,expected_snapshot=?
      WHERE ticket=? AND revision=? AND expected='compare' AND payload_hash=?`),
    match: db.prepare(`SELECT 1 FROM availability_history_items WHERE ticket=? AND revision=? AND outcome=?
      AND payload_hash=? AND expected IS NULL`),
    difference: db.prepare('UPDATE availability_history_items SET expected=?,expected_snapshot=? WHERE ticket=? AND revision=?'),
    promote: db.prepare(`UPDATE availability_history_items SET
      outcome=CASE WHEN expected='blocked' THEN 'gap' ELSE 'pending' END,
      expected=CASE WHEN expected='blocked' THEN NULL ELSE expected END
      WHERE ticket IN (SELECT ticket FROM availability_history_items WHERE scope=? AND local_id=?
        AND expected IS NOT NULL AND expected<>'compare' AND outcome<>'pending' ORDER BY ticket LIMIT ?)`),
    unresolved: db.prepare(`SELECT 1 FROM availability_requests WHERE scope=? AND local_id=? AND lane='live' AND resolution_receipt IS NULL LIMIT 1`),
  };
}
type Prepared = ReturnType<typeof prepare>;
const queries = new WeakMap<Database.Database, Prepared>();
type Body = Record<string, any>;
export interface HistoryCheck {
  body: Body;
  accept(result: Body): HistoryRow[] | undefined;
}

/** Metadata only. Repair decisions are staged until the last page so our own writes cannot invalidate page two. */
export class RemoteHistoryCoverage {
  private readonly collecting = new Map<string, number>();
  constructor(private readonly ledger: RemoteAvailabilityStore) {}

  refreshVerified(state: AvailabilitySession): void {
    // A reader may have discovered a quarantined row since the last desktop change.
    const db = this.ledger.db;
    const sql = historyLedger(db);
    const current = db.prepare('SELECT proof FROM availability_history_checks WHERE scope=? AND local_id=?')
      .get(state.scope, state.localId) as HistoryInventory | undefined;
    if (current && proofOf(current)?.state === HistoryStatus.Verified) sql.audit.run(state.scope, state.localId);
  }

  next(core: Database.Database, state: AvailabilitySession, identity: Body): HistoryCheck | null {
    const db = this.ledger.db;
    let sql = queries.get(db);
    if (!sql) { sql = prepare(db); queries.set(db, sql); }
    const { scope, localId } = state;
    const scan = historyLedger(db).scan.get(scope, localId) as Scan | undefined;
    if (!scan || scan.supports_coverage === HistoryMode.Compatibility || scan.session_id !== state.sessionId || scan.writer_generation !== state.writerGeneration) return null;
    const stats = sql.stats.get(scope, localId) as HistoryInventory | undefined;
    if (!stats) return null;
    const prior = proofOf(stats);
    if (prior?.state === HistoryStatus.Apply) {
      // A bounded write per visit, including after a restart halfway through a large repair.
      if (sql.promote.run(scope, localId, PageSize).changes === 0) sql.save.run(null, scope, localId, stats.serial);
      return null;
    }
    const latestChange = () => (historySource(core).latest.get(localId) as { change_id: number } | undefined)?.change_id ?? -1;
    const latest = latestChange();
    const fullyScanned = !!scan.scanned && scan.retired_cursor === null && scan.tool_cursor === null && latest === scan.change_id;
    // Compare independent keys while the writer is busy or a different ID has an unknown outcome.
    const probes = sql.probes.all(scope, localId, PageSize) as HistoryRow[];
    const key = state.writerGeneration;
    if (probes.length && !this.collecting.has(key)) {
      if (this.collecting.size >= 1024) this.collecting.delete(this.collecting.keys().next().value!);
      this.collecting.set(key, Date.now() + 2_000);
    }
    const probe = probes.length > 0 && (probes.length >= 8 || fullyScanned && stats.pending < 8
      || Date.now() >= (this.collecting.get(key) ?? 0));
    if (probe || !probes.length) this.collecting.delete(key);
    const ready = fullyScanned && stats.pending === 0 && !probes.length && !sql.unresolved.get(scope, localId);
    const same = prior?.serial === stats.serial && prior.through === scan.change_id
      && prior.controlEpoch === state.controlEpoch && prior.factSeq === state.factSeq;
    if (ready && same && (prior.state === HistoryStatus.Verified || prior.state === HistoryStatus.Partial)) return null;
    if (!probe && !ready && (prior?.state === HistoryStatus.Verified || (prior?.next ?? 0) > Date.now() || (same && prior.state === HistoryStatus.Syncing))) return null;
    const fresh = (): Proof => ({ id: randomUUID(), serial: stats.serial, controlEpoch: state.controlEpoch, factSeq: state.factSeq, through: scan.change_id, offset: 0,
      digest: '', lastKind: '', lastId: '', state: HistoryStatus.Checking });
    const proof = ready && same && prior.state === HistoryStatus.Checking ? prior : fresh();
    let base: string | undefined;
    let rows: HistoryRow[] = probe ? probes : [];
    if (ready) {
      if (prior?.state === HistoryStatus.Verified && digest(prior.manifest) && !stats.gaps && !stats.desktop_only
        && prior.controlEpoch === state.controlEpoch && prior.serial <= stats.serial && prior.through <= scan.change_id) {
        const delta = sql.changed.all(scope, localId, prior.serial, PageSize + 1) as HistoryRow[];
        if ((delta.length || prior.serial === stats.serial) && delta.length <= PageSize && delta.every(row => row.outcome === HistoryItem.Complete)) {
          rows = delta.sort((a, b) => (a.kind + ':' + a.object_id < b.kind + ':' + b.object_id ? -1 : 1));
          base = prior.manifest;
          proof.id = serverPayloadHash({ base, serial: stats.serial, through: scan.change_id, factSeq: state.factSeq });
        }
      }
      if (!base) rows = sql.page.all(scope, localId, proof.lastKind, proof.lastId, PageSize) as HistoryRow[];
    }
    const total = stats.messages + stats.tools + stats.deletions;
    const last = probe || Boolean(base) || proof.offset + rows.length === total;
    const objects = rows.map(row => {
      if (!isLiveIdentityValid(row.object_id) || (row.outcome !== HistoryItem.Deleted && !digest(row.payload_hash)))
        throw new Error('REMOTE_HISTORY_INVENTORY_INVALID');
      return { objectKind: row.kind, objectId: row.object_id, sourceObjectRevision: String(row.revision),
        representation: row.outcome, ...(row.outcome === HistoryItem.Deleted ? {} : { payloadHash: row.payload_hash }) };
    });
    const body: Body = { ...identity, policyVersion: HistoryProtocol.Version, coverageId: proof.id, sourceThrough: String(scan.change_id),
      counts: probe ? {
        messages: String(rows.filter(row => row.kind === 'message').length), tools: String(rows.filter(row => row.kind === 'tool').length),
        gapCount: '0', desktopOnlyCount: String(rows.filter(row => row.outcome === HistoryItem.DesktopOnly).length), deletions: '0',
      } : { messages: String(stats.messages), tools: String(stats.tools), deletions: String(stats.deletions),
        gapCount: String(stats.gaps), desktopOnlyCount: String(stats.desktop_only) },
      ...(ready || probe ? { action: probe ? HistoryProtocol.Probe : HistoryProtocol.Verify, offset: String(proof.offset), previousDigest: proof.digest, objects,
        finalPage: last, ...(base ? { baseManifestVersion: base } : {}) }
        : { action: HistoryProtocol.Progress, confirmedMessages: '0', confirmedTools: '0', blocked: false }) };
    // Persist the ID before sending. A lost response repeats the exact page, including its predecessor digest.
    const checkpoint = probe || base ? stats.proof : stableJson(proof);
    if (checkpoint !== stats.proof) sql.save.run(checkpoint, scope, localId, stats.serial);
    const { mode: _mode, connectionGeneration: _generation, ...business } = body;
    const requestHash = serverPayloadHash(business);
    return { body, accept: result => db.transaction(() => {
      const current = sql.stats.get(scope, localId) as HistoryInventory | undefined;
      const cursor = historyLedger(db).scan.get(scope, localId) as Scan | undefined;
      if (!current || !cursor || cursor.session_id !== state.sessionId || cursor.writer_generation !== state.writerGeneration
        || current.proof !== checkpoint || cursor.supports_coverage !== scan.supports_coverage
        || !probe && (current.serial !== stats.serial || cursor.change_id !== scan.change_id)
        || ready && latestChange() !== scan.change_id) return;
      const invalid = (): never => { throw new Error('REMOTE_HISTORY_RECEIPT_INVALID'); };
      if (!result || result.coverageId !== proof.id || result.sessionId !== state.sessionId || result.requestHash !== requestHash
        || result.writerGeneration !== state.writerGeneration || !decimal(result.readSeq)
        || !decimal(result.snapshotVersion) || result.snapshotVersion === '0' || !decimal(result.readerGeneration)) invalid();
      const save = (next: Proof | null) => sql.save.run(next && stableJson(next), scope, localId, stats.serial);
      if (result.state === HistoryStatus.Restart) { if (!probe) save(null); return; }
      if (!ready && !probe) {
        if (result.state !== HistoryStatus.Syncing) invalid();
        save({ ...proof, state: HistoryStatus.Syncing, next: Date.now() + ProgressMs });
        return;
      }
      if (proof.offset > 0 && (proof.snapshot !== result.snapshotVersion || proof.readSeq !== result.readSeq
        || proof.readerGeneration !== result.readerGeneration)) invalid();
      const expectedDigest = serverPayloadHash({ previous: base ?? proof.digest, offset: String(proof.offset), objects });
      const offset = proof.offset + rows.length;
      if (result.nextDigest !== expectedDigest || result.offset !== String(offset) || !Array.isArray(result.differences)
        || (probe ? result.state !== HistoryStatus.Compared : last ? result.state !== HistoryStatus.Verified && result.state !== HistoryStatus.Partial
          : result.state !== HistoryStatus.Checking)) invalid();
      if (result.state === HistoryStatus.Verified && (stats.gaps || stats.desktop_only || result.differences.length
        || result.manifestVersion !== serverPayloadHash({ session: state.sessionId, writer: state.writerGeneration,
          snapshot: result.snapshotVersion, seq: result.readSeq, readerGeneration: result.readerGeneration,
          through: body.sourceThrough, policy: body.policyVersion, counts: body.counts, digest: expectedDigest }))) invalid();
      const differences = (proof.differences ?? 0) + result.differences.length;
      if (result.state === HistoryStatus.Verified && differences > 0) invalid();
      const seen = new Set<number>();
      for (const diff of result.differences) {
        const row = rows.find(item => item.kind === diff?.objectKind && item.object_id === diff?.objectId);
        if (!row || !decimal(diff.projectionRevision) || !Differences.has(diff.reason) || seen.has(row.ticket)) return invalid();
        seen.add(row.ticket);
        const writable = scan.supports_coverage === HistoryMode.Repair && RepairReasons.has(diff.reason) && row.outcome !== HistoryItem.Deleted
          && (diff.reason === 'missing' || row.outcome === HistoryItem.Complete);
        if (probe) {
          sql.compared.run(writable ? HistoryItem.Pending : HistoryItem.Gap, writable ? diff.projectionRevision : null,
            writable ? result.snapshotVersion : null, row.ticket, row.revision, row.payload_hash);
        } else sql.difference.run(writable ? diff.projectionRevision : Blocked, writable ? result.snapshotVersion : null,
          row.ticket, row.revision);
      }
      for (const row of rows) {
        if (row.expected === null || seen.has(row.ticket)) continue;
        if (probe) sql.compared.run(row.outcome, null, null, row.ticket, row.revision, row.payload_hash);
        else sql.difference.run(null, null, row.ticket, row.revision);
      }
      const matches = rows.filter(row => !seen.has(row.ticket) && row.outcome !== HistoryItem.Deleted
        && (!probe || sql.match.get(row.ticket, row.revision, row.outcome, row.payload_hash)));
      if (probe) return matches;
      const tail = rows.at(-1);
      save({ ...proof, offset, differences, snapshot: result.snapshotVersion, readerGeneration: result.readerGeneration,
        readSeq: result.readSeq, digest: expectedDigest, lastKind: tail?.kind ?? '', lastId: tail?.object_id ?? '',
        state: result.state === HistoryStatus.Partial && differences > 0
          ? HistoryStatus.Apply : result.state,
        ...(result.state === HistoryStatus.Verified ? { manifest: result.manifestVersion } : {}) });
      return matches;
    })() };
  }
}
