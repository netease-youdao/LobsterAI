import { createHash, randomUUID } from 'crypto';
import { isAbsolute } from 'path';

import { type RemoteAdmissionProgress, type RemoteOwner,RemoteSyncErrorCode, RemoteSyncErrorMessage } from '../../shared/remote/constants';
import type { RetentionState } from '../../shared/remote/retention';
import { parseRemoteSyncTarget, type RemoteSyncTargetIdentity } from '../../shared/remote/syncTarget';
import { payloadHash, sameOwner, stableJson } from './canonical';
import { prunePristineExcludedRemoteSyncRows } from './remoteCloudSyncPolicy';
import { RemoteDeletionSyncKind } from './remoteDeletionSyncPolicy';
import { FILE_DELIVERY_PREFIX } from './remoteDeliveredFiles';
import { FILE_DELIVERY_OUTCOME_PREFIX } from './remoteDeliveryOutcome';
import { type AdmissionStateRow, hasPristineSyncRowHeader, stateIdentitySql } from './remoteDisplayHealthAdmission';
import { migrateVerifiedRemoteTargetCatalogRouting, migrateVerifiedRemoteTargetFileRouting } from './remoteEnvironmentMigration';
import { materializeRemotePreparedInputSources } from './remotePreparedInputSnapshots';
import { remotePublicationAllowed,RemotePublicationKind, RemotePublicationOrigins } from './remotePublicationOrigins';
import { isRemoteSyncArchiveDamagedError, RemoteSyncStateError, retentionSequence } from './remoteRetention';
import type { RemoteStore, SyncRow } from './remoteStore';
import { AdmissionJobPhase, RemoteSessionAdmission, RemoteSyncAdmissionBudgetError, RemoteSyncAdmissionStore } from './remoteSyncAdmission';
import { prepareCached } from './sqliteStmtCache';

type Store = Pick<RemoteStore, 'db'> & Partial<Pick<RemoteStore, 'reconcileDeletionSync'>>;
type Row = Record<string, string | number | null>;
interface StateRow { key: string; value: string }
export const RemoteSyncTargetActivationKind = { Unchanged: 'unchanged', Claimed: 'claimed', Created: 'created', Restored: 'restored' } as const;
export interface StoredRemoteSyncTarget {
  targetId: string; owner: RemoteOwner; deviceId: string; syncTarget: RemoteSyncTargetIdentity | null; epoch: number;
}
export interface RemoteSyncTargetActivation {
  owner: RemoteOwner; deviceId: string; syncTarget: RemoteSyncTargetIdentity; targetId?: string;
  /** Set only by explicit registration recovery; separates the new device from retained execution state. */
  registrationScope?: string;
  /** An independently identified data space authorizes a fresh working set. */
  bootstrap?: boolean; legacyStates?: RetentionState[]; allowPartialLegacy?: boolean;
}
export interface RemoteSyncTargetActivationResult extends StoredRemoteSyncTarget {
  kind: typeof RemoteSyncTargetActivationKind[keyof typeof RemoteSyncTargetActivationKind];
}
const tables = {
  remote_sync: 'local_id', remote_outbox: 'session_id', remote_projection: 'session_id', remote_object_state: 'session_id',
  remote_reply_contents: 'session_id', remote_reply_chunks: 'session_id', remote_projection_publications: 'session_id',
  remote_projection_failures: 'session_id', remote_dirty: 'session_id', remote_content_dirty: 'session_id',
} as const;
const sessionKeys = ['import', 'syncFailure', 'snapshotEpoch', 'snapshotReason', 'workspace', 'inputModel', 'syncTargetHistory'];
const sessionPrefixes = ['replyContentVersion:', 'fileTerminalBoundary:', FILE_DELIVERY_PREFIX];
const accountKeys = ['settings', 'controlQueue', 'namePending', 'agentCatalogFailure', 'questionCapability', 'agentCapabilities', 'dualApprovalCapability'];
const ownSessions = "SELECT session_id FROM cowork_session_ownership WHERE owner_user_id=? AND owner_scope_key=? AND ownership_status='confirmed'";
const VALIDATING_BATCH_LIMIT = 25;
const VALIDATING_BATCH_BUDGET_MS = 15;
const hasArchives = (store: Store): boolean => !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='remote_sync_target_archives'").get();

export function remoteSyncTargetId(target: RemoteSyncTargetIdentity, owner: RemoteOwner, registrationScope?: string): string {
  return payloadHash([target.dataSpaceId, target.dataGeneration, owner.userId, owner.scopeKey, ...(registrationScope ? [registrationScope] : [])]);
}

export function activeRemoteSyncTargetContext(store: Store, owner: RemoteOwner): { targetId: string; epoch: number } | null {
  if (!store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='remote_sync_target_active'").get()) return null;
  const row = store.db.prepare('SELECT target_id,epoch FROM remote_sync_target_active WHERE owner_user_id=? AND owner_scope_key=?')
    .get(owner.userId, owner.scopeKey) as { target_id: string; epoch: number } | undefined;
  return row ? { targetId: row.target_id, epoch: row.epoch } : null;
}

/** Archive references remain live even while their service is disconnected. */
export function archivedRemoteSyncReferences(store: Store, projectionOnly = false): { paths: Set<string>; importFileSets: Set<string> } {
  const paths = new Set<string>(), importFileSets = new Set<string>();
  if (!hasArchives(store)) return { paths, importFileSets };
  const visit = (value: unknown, name = ''): void => {
    if (typeof value === 'string') {
      if (name === 'fileSet') importFileSets.add(value);
      if (name === 'path' || name === 'filePath' || name === 'cacheDirectory') paths.add(value);
    } else if (Array.isArray(value)) for (const item of value) visit(item);
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) visit(item, key);
  };
  const visitArchive = (table: string, value: any): void => {
    if (table === 'remote_state') { visit(JSON.parse(value.value)); return; }
    if (!value || typeof value.path !== 'string' || !isAbsolute(value.path)) {
      throw new RemoteSyncStateError('Synchronization archive publication path is invalid');
    }
    visit(value);
  };
  const referencedTables = projectionOnly ? "'remote_projection_publications'" : "'remote_state','remote_projection_publications'";
  let bytes = 0;
  for (const row of store.db.prepare(`SELECT table_name,row_json FROM remote_sync_target_archives WHERE table_name IN (${referencedTables})`).iterate() as Iterable<{ table_name: string; row_json: string }>) {
    bytes += Buffer.byteLength(row.row_json);
    if (bytes > 32 * 1024 * 1024) throw new RemoteSyncStateError('Synchronization archive reference scan exceeds budget');
    const value = JSON.parse(row.row_json);
    visitArchive(row.table_name, value);
  }
  if (store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='remote_sync_admission_evidence'").get()) {
    for (const row of store.db.prepare(`SELECT table_name,row_json FROM remote_sync_admission_evidence WHERE table_name IN (${referencedTables})`).iterate() as Iterable<{ table_name: string; row_json: string }>) {
      bytes += Buffer.byteLength(row.row_json);
      if (bytes > 32 * 1024 * 1024) throw new RemoteSyncStateError('Synchronization admission reference scan exceeds budget');
      const saved = JSON.parse(row.row_json);
      // Unreadable evidence blocks cleanup rather than allowing deletion of an unknown live reference.
      visitArchive(row.table_name, saved);
    }
  }
  return { paths, importFileSets };
}

/** One active working set per account; archives never participate in normal delivery queries. */
export class RemoteSyncTargetStore {
  private readonly admissions: RemoteSyncAdmissionStore;
  private readonly origins: RemotePublicationOrigins;
  constructor(private readonly store: Store) {
    this.origins = new RemotePublicationOrigins(store.db);
    store.db.exec(`CREATE TABLE IF NOT EXISTS remote_sync_targets(
      target_id TEXT PRIMARY KEY,owner_user_id TEXT NOT NULL,owner_scope_key TEXT NOT NULL,device_id TEXT NOT NULL,sync_target_json TEXT);
      CREATE TABLE IF NOT EXISTS remote_sync_target_active(
        owner_user_id TEXT NOT NULL,owner_scope_key TEXT NOT NULL,target_id TEXT NOT NULL,epoch INTEGER NOT NULL,
        PRIMARY KEY(owner_user_id,owner_scope_key));
      CREATE TABLE IF NOT EXISTS remote_sync_target_archives(
        target_id TEXT NOT NULL,table_name TEXT NOT NULL,row_key INTEGER NOT NULL,row_json TEXT NOT NULL,
        PRIMARY KEY(target_id,table_name,row_key));
      CREATE TABLE IF NOT EXISTS remote_sync_target_archive_manifests(
        target_id TEXT PRIMARY KEY,row_count INTEGER NOT NULL,digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_sync_target_recovery_failures(
        target_id TEXT PRIMARY KEY,owner_user_id TEXT NOT NULL,owner_scope_key TEXT NOT NULL,
        reason TEXT NOT NULL,detected_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_sync_target_aliases(
        target_id TEXT NOT NULL,environment TEXT NOT NULL,PRIMARY KEY(target_id,environment));`);
    this.admissions = new RemoteSyncAdmissionStore(store);
  }
  active(owner: RemoteOwner): StoredRemoteSyncTarget | null {
    const row = prepareCached(this.store.db, `SELECT t.*,a.epoch FROM remote_sync_target_active a JOIN remote_sync_targets t ON t.target_id=a.target_id
      WHERE a.owner_user_id=? AND a.owner_scope_key=?`).get(owner.userId, owner.scopeKey) as Row | undefined;
    return row ? { targetId: String(row.target_id), owner: { ...owner }, deviceId: String(row.device_id),
      syncTarget: row.sync_target_json ? JSON.parse(String(row.sync_target_json)) : null, epoch: Number(row.epoch) } : null;
  }
  revocationTarget(owner: RemoteOwner, targetId: string): Pick<StoredRemoteSyncTarget, 'deviceId' | 'syncTarget'> | null {
    const row = prepareCached(this.store.db, 'SELECT device_id,sync_target_json FROM remote_sync_targets WHERE owner_user_id=? AND owner_scope_key=? AND target_id=?')
      .get(owner.userId, owner.scopeKey, targetId) as { device_id: string; sync_target_json: string | null } | undefined;
    return row ? { deviceId: row.device_id, syncTarget: row.sync_target_json ? JSON.parse(row.sync_target_json) : null } : null;
  }
  matchesEnvironment(targetId: string, environment: string | null | undefined): boolean {
    return environment === targetId || typeof environment === 'string'
      && !!prepareCached(this.store.db, 'SELECT 1 FROM remote_sync_target_aliases WHERE target_id=? AND environment=?').get(targetId, environment);
  }
  activateLegacy(input: { owner: RemoteOwner; deviceId: string; registrationScope?: string; legacyStates?: RetentionState[]; allowPartialLegacy?: boolean }): RemoteSyncTargetActivationResult {
    const active = this.active(input.owner);
    if (active?.syncTarget) throw new RemoteSyncStateError('An identified synchronization target cannot be downgraded');
    const targetId = `legacy:${payloadHash([input.owner.userId, input.owner.scopeKey, input.deviceId])}`;
    return this.activateInternal({ ...input, targetId, syncTarget: null });
  }
  activate(input: RemoteSyncTargetActivation): RemoteSyncTargetActivationResult {
    const target = parseRemoteSyncTarget(input.syncTarget);
    if (!target) throw new RemoteSyncStateError('Invalid synchronization target identity');
    const targetId = remoteSyncTargetId(target, input.owner, input.registrationScope);
    if (input.targetId && input.targetId !== targetId) throw new RemoteSyncStateError('Synchronization target identity mismatch');
    return this.activateInternal({ ...input, targetId, syncTarget: target });
  }
  clearArchiveRecoveryFailure(targetId: string): void {
    this.store.db.prepare('DELETE FROM remote_sync_target_recovery_failures WHERE target_id=?').run(targetId);
  }
  private assertArchiveRecoveryAllowed(targetId: string, owner: RemoteOwner): void {
    const failure = this.store.db.prepare('SELECT 1 FROM remote_sync_target_recovery_failures WHERE target_id=? AND owner_user_id=? AND owner_scope_key=?')
      .get(targetId, owner.userId, owner.scopeKey);
    if (failure) throw new RemoteSyncStateError(RemoteSyncErrorMessage.ArchiveDamaged, RemoteSyncErrorCode.ArchiveDamaged, 'previous_failure');
  }
  private rememberArchiveRecoveryFailure(targetId: string, owner: RemoteOwner, reason: string): void {
    this.store.db.prepare(`INSERT OR IGNORE INTO remote_sync_target_recovery_failures
      (target_id,owner_user_id,owner_scope_key,reason,detected_at) VALUES (?,?,?,?,?)`)
      .run(targetId, owner.userId, owner.scopeKey, reason, Date.now());
    console.warn('[RemoteSyncTargetStore] Recovery archive rejected', { targetId, owner: owner.userId, scope: owner.scopeKey, reason });
  }
  private rows(owner: RemoteOwner, selected?: ReadonlySet<string>): SyncRow[] {
    if (selected) {
      if (!selected.size) return [];
      return this.store.db.prepare(
        `SELECT * FROM remote_sync WHERE local_id IN (SELECT value FROM json_each(?)) AND local_id IN (${ownSessions})`,
      ).all(JSON.stringify([...selected]), owner.userId, owner.scopeKey) as SyncRow[];
    }
    return this.store.db.prepare(`SELECT * FROM remote_sync WHERE local_id IN (${ownSessions})`).all(owner.userId, owner.scopeKey) as SyncRow[];
  }
  private readSessionRunValues(localId: string): string[] {
    const values: string[] = [];
    const direct = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(`run:${localId}`) as { value: string } | undefined;
    if (direct) values.push(direct.value);
    for (const fact of this.store.db.prepare('SELECT value FROM remote_state WHERE key>=? AND key<?')
      .iterate(`runHistory:${localId}:`, `runHistory:${localId};`) as Iterable<{ value: string }>) {
      values.push(fact.value);
    }
    return values;
  }
  private state(): StateRow[] { return this.store.db.prepare('SELECT key,value FROM remote_state').all() as StateRow[]; }
  private canClaim(rows: SyncRow[], deviceId: string, states: RetentionState[]): boolean {
    const proof = new Map(states.map(value => [value.localSessionId, value]));
    return rows.every(row => {
      const pending = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(`import:${row.local_id}`) as { value: string } | undefined;
      const state = proof.get(row.local_id);
      if (state?.activeImport) {
        const original = pending && JSON.parse(pending.value);
        if (!original || original.beginAttempted === false || typeof state.activeImport.importId !== 'string'
          || !state.activeImport.importId || original.importId !== state.activeImport.importId) return false;
      }
      // Assigned source positions alone are local work, but any registered stream requires evidence.
      if (!row.device_id && !row.ack_seq && row.server_seq === '0' && row.sync_protocol_version === 1 && !row.stream_epoch && !pending) return true;
      return !!state && row.device_id === deviceId && state.deviceId === deviceId && state.sessionId === row.session_id
        && state.syncProtocolVersion === row.sync_protocol_version && state.streamEpoch === row.stream_epoch
        && retentionSequence(state.lastSourceSeq) >= BigInt(row.ack_seq) && retentionSequence(state.lastSourceSeq) <= BigInt(row.source_seq)
        && retentionSequence(state.lastSeq) >= retentionSequence(row.server_seq);
    });
  }
  private register(target: Omit<StoredRemoteSyncTarget, 'epoch'>): void {
    const previous = this.store.db.prepare('SELECT * FROM remote_sync_targets WHERE target_id=?').get(target.targetId) as Row | undefined;
    if (previous && (previous.owner_user_id !== target.owner.userId || previous.owner_scope_key !== target.owner.scopeKey || previous.device_id !== target.deviceId)) {
      throw new RemoteSyncStateError('Synchronization target device or owner changed');
    }
    this.store.db.prepare('INSERT OR IGNORE INTO remote_sync_targets VALUES (?,?,?,?,?)').run(target.targetId, target.owner.userId,
      target.owner.scopeKey, target.deviceId, target.syncTarget ? stableJson(target.syncTarget) : null);
  }
  private tagExecution(owner: RemoteOwner, targetId: string, verifiedSessions = new Set<string>(), selected?: Set<string>): void {
    if (selected && !selected.size) return;
    const sessions = new Map(this.rows(owner, selected).map(row => [row.local_id, row]));
    const ids = new Set(sessions.keys());
    const insertRunTarget = this.store.db.prepare('INSERT OR IGNORE INTO remote_state VALUES (?,?)');
    const updateState = this.store.db.prepare('UPDATE remote_state SET value=? WHERE key=?');
    const selectedJson = selected ? JSON.stringify([...selected]) : null;
    const inboxRows = selectedJson
      ? (this.store.db.prepare(
        `SELECT key,value FROM remote_state WHERE ${stateIdentitySql('localSessionId')} IN (SELECT value FROM json_each(?)) AND key>='inbox:' AND key<'inbox;'`,
      ).all(selectedJson) as StateRow[])
      : (this.store.db.prepare("SELECT key,value FROM remote_state WHERE key>='inbox:' AND key<'inbox;'").all() as StateRow[]);
    for (const row of inboxRows) {
      let value: any;
      try { value = JSON.parse(row.value); } catch (error) { if (selected) continue; throw error; }
      if (!value || typeof value !== 'object' || selected && !selected.has(value.localSessionId)) continue;
      const session = sessions.get(value.localSessionId);
      const remoteId = value.remoteSessionId || value.command?.sessionId;
      if (value.owner && sameOwner(value.owner, owner) && !value.targetId && verifiedSessions.has(value.localSessionId)
        && session && remoteId === session.session_id) {
        value.targetId = targetId;
        updateState.run(stableJson(value), row.key);
      }
    }
    for (const id of ids) {
      for (const raw of this.readSessionRunValues(id)) {
        const run = JSON.parse(raw);
        if (typeof run.runId === 'string') insertRunTarget.run(`syncRunTarget:${run.runId}`, JSON.stringify(targetId));
      }
    }
    const messageRuns = selectedJson
      ? (this.store.db.prepare(
        `SELECT DISTINCT session_id,json_extract(metadata,'$.remoteRunId') AS run_id FROM cowork_messages
         WHERE session_id IN (SELECT value FROM json_each(?)) AND session_id IN (${ownSessions})
           AND instr(metadata,'remoteRunId')>0 AND json_valid(metadata) AND json_type(metadata,'$.remoteRunId')='text'`,
      ).all(selectedJson, owner.userId, owner.scopeKey) as Array<{ session_id: string; run_id: string }>)
      : (this.store.db.prepare(
        `SELECT DISTINCT session_id,json_extract(metadata,'$.remoteRunId') AS run_id FROM cowork_messages
         WHERE session_id IN (${ownSessions}) AND instr(metadata,'remoteRunId')>0
           AND json_valid(metadata) AND json_type(metadata,'$.remoteRunId')='text'`,
      ).all(owner.userId, owner.scopeKey) as Array<{ session_id: string; run_id: string }>);
    for (const row of messageRuns) {
      insertRunTarget.run(`syncRunTarget:${row.run_id}`, JSON.stringify(targetId));
    }
  }
  private transportState(row: StateRow, ids: Set<string>): boolean {
    if ([...ids].some(id => sessionKeys.some(prefix => row.key === `${prefix}:${id}`)
      || sessionPrefixes.some(prefix => row.key.startsWith(`${prefix}${id}:`)))) return true;
    if (row.key.startsWith('desktopAsset:') || row.key.startsWith('fileOutput:') || row.key.startsWith(FILE_DELIVERY_OUTCOME_PREFIX)) {
      const value = JSON.parse(row.value);
      return ids.has(value.localSessionId);
    }
    return false;
  }
  private archive(targetId: string, owner: RemoteOwner): void {
    const ids = new Set(this.rows(owner).map(row => row.local_id));
    this.store.db.prepare('DELETE FROM remote_sync_target_archives WHERE target_id=?').run(targetId);
    const insert = this.store.db.prepare('INSERT INTO remote_sync_target_archives VALUES (?,?,?,?)');
    for (const [table, column] of Object.entries(tables)) {
      let index = 0, cursor = 0;
      while (true) {
        const rows = this.store.db.prepare(`SELECT rowid AS archive_cursor,* FROM ${table} WHERE rowid>? AND +${column} IN (${ownSessions}) ORDER BY rowid LIMIT 64`)
          .all(cursor, owner.userId, owner.scopeKey) as Array<Row & { archive_cursor: number }>;
        if (!rows.length) break;
        for (const { archive_cursor, ...row } of rows) { insert.run(targetId, table, index++, stableJson(row)); cursor = archive_cursor; }
      }
    }
    let index = 0;
    for (const row of this.state()) if (this.transportState(row, ids)) insert.run(targetId, 'remote_state', index++, stableJson(row));
    const manifest = this.archiveManifest(targetId);
    this.store.db.prepare('INSERT OR REPLACE INTO remote_sync_target_archive_manifests VALUES (?,?,?)').run(targetId, manifest.row_count, manifest.digest);
  }
  private archiveManifest(targetId: string): { row_count: number; digest: string } {
    const hash = createHash('sha256'); let row_count = 0;
    for (const row of this.store.db.prepare('SELECT table_name,row_key,row_json FROM remote_sync_target_archives WHERE target_id=? ORDER BY table_name,row_key').iterate(targetId)) {
      hash.update(stableJson(row)); hash.update('\n'); row_count++;
    }
    return { row_count, digest: hash.digest('hex') };
  }
  private clear(owner: RemoteOwner): void {
    const ids = new Set(this.rows(owner).map(row => row.local_id));
    for (const row of this.state()) if (this.transportState(row, ids)) this.store.db.prepare('DELETE FROM remote_state WHERE key=?').run(row.key);
    for (const [table, column] of Object.entries(tables)) this.store.db.prepare(`DELETE FROM ${table} WHERE ${column} IN (${ownSessions})`).run(owner.userId, owner.scopeKey);
    this.store.db.prepare(`UPDATE remote_session_revisions SET clean_revision=0 WHERE session_id IN (${ownSessions})`).run(owner.userId, owner.scopeKey);
  }
  private restore(targetId: string, owner: RemoteOwner): void {
    const expected = this.store.db.prepare('SELECT row_count,digest FROM remote_sync_target_archive_manifests WHERE target_id=?').get(targetId) as { row_count: number; digest: string } | undefined;
    if (!expected) throw new RemoteSyncStateError(RemoteSyncErrorMessage.ArchiveDamaged, RemoteSyncErrorCode.ArchiveDamaged, 'manifest_missing');
    const actualCount = this.store.db.prepare('SELECT COUNT(*) AS row_count FROM remote_sync_target_archives WHERE target_id=?').get(targetId) as { row_count: number };
    if (Number(actualCount.row_count) !== Number(expected.row_count)) {
      throw new RemoteSyncStateError(RemoteSyncErrorMessage.ArchiveDamaged, RemoteSyncErrorCode.ArchiveDamaged, 'row_count_mismatch');
    }
    const actual = this.archiveManifest(targetId);
    if (expected.digest !== actual.digest) throw new RemoteSyncStateError(RemoteSyncErrorMessage.ArchiveDamaged, RemoteSyncErrorCode.ArchiveDamaged, 'digest_mismatch');
    const owned = new Set((this.store.db.prepare(ownSessions).all(owner.userId, owner.scopeKey) as Array<{ session_id: string }>).map(row => row.session_id));
    for (const row of this.store.db.prepare("SELECT row_json FROM remote_sync_target_archives WHERE target_id=? AND table_name='remote_sync'").iterate(targetId) as Iterable<{ row_json: string }>) {
      if (!owned.has((JSON.parse(row.row_json) as SyncRow).local_id)) throw new RemoteSyncStateError('Archived synchronization ownership changed');
    }
    let cursor = 0;
    const tableColumns = new Map<string, Set<string>>();
    while (true) {
      const rows = this.store.db.prepare('SELECT rowid AS archive_cursor,table_name,row_json FROM remote_sync_target_archives WHERE target_id=? AND rowid>? ORDER BY rowid LIMIT 64')
        .all(targetId, cursor) as Array<{ archive_cursor: number; table_name: string; row_json: string }>;
      if (!rows.length) break;
      for (const saved of rows) {
        if (saved.table_name !== 'remote_state' && !Object.hasOwn(tables, saved.table_name)) throw new RemoteSyncStateError('Invalid synchronization archive table');
        const row = JSON.parse(saved.row_json) as Row;
        const columns = Object.keys(row);
        if (!tableColumns.has(saved.table_name)) tableColumns.set(saved.table_name,
          new Set((this.store.db.prepare(`PRAGMA table_info(${saved.table_name})`).all() as Array<{ name: string }>).map(column => column.name)));
        if (!columns.length || columns.some(column => !tableColumns.get(saved.table_name)!.has(column))) throw new RemoteSyncStateError('Invalid synchronization archive columns');
        const quotedColumns = columns.map(column => `"${column.replace(/"/gu, '""')}"`).join(',');
        this.store.db.prepare(`INSERT INTO ${saved.table_name} (${quotedColumns}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(row));
        cursor = saved.archive_cursor;
      }
    }
    this.store.db.prepare('DELETE FROM remote_sync_target_archives WHERE target_id=?').run(targetId);
    this.store.db.prepare('DELETE FROM remote_sync_target_archive_manifests WHERE target_id=?').run(targetId);
  }
  private history(owner: RemoteOwner, targetId: string, selected?: Set<string>): void {
    if (selected && !selected.size) return;
    const readOrigin = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?');
    const readMessageRuns = this.store.db.prepare(
      `SELECT DISTINCT json_extract(metadata,'$.remoteRunId') AS run_id FROM cowork_messages
       WHERE session_id=? AND instr(metadata,'remoteRunId')>0 AND json_valid(metadata) AND json_type(metadata,'$.remoteRunId')='text'`,
    );
    const upsertHistory = this.store.db.prepare('INSERT OR REPLACE INTO remote_state VALUES (?,?)');
    for (const row of this.rows(owner, selected)) {
      const runIds: string[] = [];
      for (const raw of this.readSessionRunValues(row.local_id)) {
        const run = JSON.parse(raw);
        const origin = readOrigin.get(`syncRunTarget:${run.runId}`) as { value: string } | undefined;
        if (origin && JSON.parse(origin.value) !== targetId) runIds.push(run.runId);
      }
      for (const message of readMessageRuns.iterate(row.local_id) as Iterable<{ run_id: string }>) {
        if (!message.run_id) continue;
        const origin = readOrigin.get(`syncRunTarget:${message.run_id}`) as { value: string } | undefined;
        if (origin && JSON.parse(origin.value) !== targetId) runIds.push(message.run_id);
      }
      upsertHistory.run(`syncTargetHistory:${row.local_id}`, stableJson({ targetId, runIds: [...new Set(runIds)] }));
    }
  }
  private claim(owner: RemoteOwner, targetId: string, verifiedStates: RetentionState[], previousId?: string, selected?: Set<string>): void {
    const claimedRows = this.rows(owner, selected);
    for (const row of claimedRows) if (!this.origins.claimSession(row.local_id, owner, targetId, verifiedStates.some(state => state.localSessionId === row.local_id)))
      throw new RemoteSyncStateError('Session publication origin does not match the service');
    const environments = new Set(claimedRows.map(row => row.sync_environment).filter((value): value is string => value !== null));
    if (previousId) environments.add(previousId);
    const device = this.store.db.prepare('SELECT device_id FROM remote_sync_targets WHERE target_id=?').get(targetId) as { device_id: string };
    // Follow only a previously persisted account/device-specific acceptance chain, never a hostname list.
    for (const environment of [...environments]) {
      const accepted = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?')
        .get(`remoteEnvironmentAliases:${JSON.stringify([environment, owner.userId, owner.scopeKey, device.device_id])}`) as { value: string } | undefined;
      const aliases: unknown = accepted ? JSON.parse(accepted.value) : [];
      if (!Array.isArray(aliases) || aliases.some(alias => typeof alias !== 'string')) throw new RemoteSyncStateError('Invalid persisted synchronization aliases');
      for (const alias of aliases as string[]) environments.add(alias);
    }
    if (previousId) for (const row of this.store.db.prepare('SELECT environment FROM remote_sync_target_aliases WHERE target_id=?').all(previousId) as Array<{ environment: string }>) environments.add(row.environment);
    for (const environment of environments) this.store.db.prepare('INSERT OR IGNORE INTO remote_sync_target_aliases VALUES (?,?)').run(targetId, environment);
    if (!selected || selected.size > 0) {
      migrateVerifiedRemoteTargetFileRouting(this.store, { owner, deviceId: device.device_id, targetId, legacyEnvironments: [...environments], localSessionIds: selected });
    }
    for (const row of claimedRows) this.store.db.prepare('UPDATE remote_sync SET sync_environment=? WHERE local_id=?').run(targetId, row.local_id);
    for (const environment of environments) for (const prefix of (selected ? ['projectionMode:', 'questionProjectionMode:projectionMode:'] : ['projectionMode:', 'questionProjectionMode:projectionMode:', 'retentionFence:'])) {
      const sourceKey = `${prefix}${JSON.stringify([environment, owner.userId, owner.scopeKey, device.device_id])}`;
      const targetKey = `${prefix}${JSON.stringify([targetId, owner.userId, owner.scopeKey, device.device_id])}`;
      const source = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(sourceKey) as { value: string } | undefined;
      if (!source) continue;
      const destination = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(targetKey) as { value: string } | undefined;
      if (destination && destination.value !== source.value) throw new RemoteSyncStateError('Conflicting synchronization protocol state');
      this.store.db.prepare('INSERT OR IGNORE INTO remote_state VALUES (?,?)').run(targetKey, source.value);
    }
    const suffix = `${owner.userId}:${owner.scopeKey}`;
    for (const prefix of accountKeys) for (const end of prefix === 'agentCatalogFailure' ? ['', `:${device.device_id}`] : ['']) {
      const keys = [...(previousId ? [`${prefix}:${previousId}:${suffix}${end}`] : []), `${prefix}:${suffix}${end}`];
      const source = keys.map(key => this.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(key) as { value: string } | undefined).find(Boolean);
      if (source) this.store.db.prepare('INSERT OR IGNORE INTO remote_state VALUES (?,?)').run(`${prefix}:${targetId}:${suffix}${end}`, source.value);
    }
    for (const environment of environments) for (const prefix of ['deviceConnection', 'deletionCapability']) for (const end of ['', ':supported']) {
      this.store.db.prepare('INSERT OR IGNORE INTO remote_state SELECT ?,value FROM remote_state WHERE key=?')
        .run(`${prefix}:${targetId}:${suffix}${end}`, `${prefix}:${environment}:${suffix}${end}`);
    }
    if (previousId && (!selected || selected.size > 0)) {
      const selectedCommands = new Set<string>();
      const selectedRuns = new Set<string>();
      if (selected) for (const localId of selected) {
        for (const raw of this.readSessionRunValues(localId)) {
          const value = JSON.parse(raw); if (typeof value.runId === 'string') selectedRuns.add(value.runId);
        }
      }
      const readState = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?');
      const upsertState = this.store.db.prepare('INSERT OR REPLACE INTO remote_state VALUES (?,?)');
      const deleteState = this.store.db.prepare('DELETE FROM remote_state WHERE key=?');
      const move = (source: StateRow, key: string, value: string): void => {
        const existing = readState.get(key) as { value: string } | undefined;
        if (key !== source.key && existing && existing.value !== value) throw new RemoteSyncStateError('Conflicting synchronization operation routing');
        upsertState.run(key, value);
        if (key !== source.key) deleteState.run(source.key);
      };
      const inboxRows = selected
        ? (this.store.db.prepare(
          `SELECT key,value FROM remote_state WHERE ${stateIdentitySql('localSessionId')} IN (SELECT value FROM json_each(?)) AND key>='inbox:' AND key<'inbox;'`,
        ).all(JSON.stringify([...selected])) as StateRow[])
        : (this.store.db.prepare("SELECT key,value FROM remote_state WHERE key>='inbox:' AND key<'inbox;'").all() as StateRow[]);
      for (const row of inboxRows) {
        let value: any;
        try { value = JSON.parse(row.value); } catch (error) { if (selected) continue; throw error; }
        if (selected && (!value || !selected.has(value.localSessionId))) continue;
        if (typeof value.command?.commandId === 'string') selectedCommands.add(value.command.commandId);
        if (value.targetId === previousId && sameOwner(value.owner, owner)) {
          value.targetId = targetId;
          const key = row.key.startsWith(`inbox:${previousId}:`) ? `inbox:${targetId}:${row.key.slice(`inbox:${previousId}:`.length)}` : row.key;
          move(row, key, stableJson(value));
        }
      }
      const runTargetRows: StateRow[] = selected
        ? [...selectedRuns].flatMap(runId => {
          const key = `syncRunTarget:${runId}`;
          const row = readState.get(key) as { value: string } | undefined;
          return row ? [{ key, value: row.value }] : [];
        })
        : (this.store.db.prepare("SELECT key,value FROM remote_state WHERE key>='syncRunTarget:' AND key<'syncRunTarget;'").all() as StateRow[]);
      for (const row of runTargetRows) {
        let value: any;
        try { value = JSON.parse(row.value); } catch (error) { if (selected) continue; throw error; }
        if (value === previousId) move(row, row.key, stableJson(targetId));
      }
      const opPrefix = `inputOperation:${previousId}:`;
      const inputOpRows: StateRow[] = selected
        ? [...selectedCommands].flatMap(commandId => {
          const key = `${opPrefix}${commandId}`;
          const row = readState.get(key) as { value: string } | undefined;
          return row ? [{ key, value: row.value }] : [];
        })
        : (this.store.db.prepare('SELECT key,value FROM remote_state WHERE key>=? AND key<?')
          .all(opPrefix, `inputOperation:${previousId};`) as StateRow[]);
      for (const row of inputOpRows) {
        move(row, `inputOperation:${targetId}:${row.key.slice(opPrefix.length)}`, row.value);
      }
      for (const session of claimedRows) {
        const key = `inputFence:${session.local_id}`;
        const fence = readState.get(key) as { value: string } | undefined;
        if (!fence) continue;
        const value = JSON.parse(fence.value);
        if (value.syncTargetId === previousId) move({ key, value: fence.value }, key, stableJson({ ...value, syncTargetId: targetId }));
      }
    }
    this.tagExecution(owner, targetId, new Set(verifiedStates.map(state => state.localSessionId)), selected);
    if (!selected) migrateVerifiedRemoteTargetCatalogRouting(this.store, { owner, deviceId: device.device_id, targetId, legacyEnvironments: [...environments] });
  }
  isAdmitted(owner: RemoteOwner, deviceId: string, targetId: string, localSessionId: string): boolean {
    if (this.admissions.ownerBlocked(owner)) return false;
    const active = this.active(owner);
    return active?.targetId === targetId && active.deviceId === deviceId && this.admissions.admitted(owner, deviceId, targetId, localSessionId);
  }
  hasPendingAdmissions(owner: RemoteOwner, targetId: string): boolean { return this.admissions.pending(owner, targetId); }
  pendingAdmissionSessionIds(owner: RemoteOwner, targetId: string, after = '', limit = 50): string[] {
    return this.admissions.pendingIds(owner, targetId, after, limit);
  }
  controlAdmissionBlocked(owner: RemoteOwner, targetId: string): boolean {
    return this.admissions.ownerBlocked(owner) || this.active(owner)?.targetId !== targetId || this.admissions.controlBlocked(targetId);
  }
  admissionProgress(owner: RemoteOwner, targetId: string): RemoteAdmissionProgress | null {
    const job = this.admissions.job(targetId);
    if (!job || job.owner_user_id !== owner.userId || job.owner_scope_key !== owner.scopeKey || job.phase === AdmissionJobPhase.Complete) {
      return null;
    }
    if (job.phase === AdmissionJobPhase.Archiving) {
      const total = Object.keys(tables).length + 1;
      return { phase: job.phase, processed: Math.min(job.table_index, total), total };
    }
    const totalRow = this.store.db.prepare(`SELECT count(*) AS n FROM remote_sync WHERE local_id IN (${ownSessions})`)
      .get(owner.userId, owner.scopeKey) as { n: number };
    const processedRow = this.store.db.prepare(
      `SELECT count(*) AS n FROM remote_sync_session_admissions
       WHERE target_id=? AND owner_user_id=? AND owner_scope_key=? AND local_session_id<=?`,
    ).get(targetId, owner.userId, owner.scopeKey, job.task_cursor) as { n: number };
    return {
      phase: job.phase,
      processed: Math.min(processedRow.n, totalRow.n),
      total: totalRow.n,
    };
  }
  /** One time-sliced resume step; the owner gate forbids remote writers until the final pointer commit. */
  resumeAdmission(input: { owner: RemoteOwner; deviceId: string; syncTarget: RemoteSyncTargetIdentity | null; registrationScope?: string }): RemoteSyncTargetActivationResult | null {
    const targetId = input.syncTarget ? remoteSyncTargetId(input.syncTarget, input.owner, input.registrationScope) : `legacy:${payloadHash([input.owner.userId, input.owner.scopeKey, input.deviceId])}`;
    const previous = this.active(input.owner);
    if (previous?.syncTarget && previous.targetId !== targetId) throw new RemoteSyncStateError('Incremental admission cannot replace an identified target');
    this.register({ ...input, targetId });
    const job = this.admissions.startJob(input.owner, targetId, input.deviceId, previous?.targetId || null, (previous?.epoch || 0) + 1);
    if (job.phase === AdmissionJobPhase.Archiving) { this.admissions.archivePage(job, tables); return null; }
    if (job.phase === AdmissionJobPhase.Complete) return { ...this.active(input.owner)!, kind: RemoteSyncTargetActivationKind.Claimed };
    return this.store.db.transaction(() => {
      const started = performance.now();
      const batch = this.store.db.prepare(`SELECT * FROM remote_sync s WHERE local_id IN (${ownSessions})
        AND (local_id>? OR NOT EXISTS(SELECT 1 FROM remote_sync_session_admissions a WHERE a.target_id=? AND a.local_session_id=s.local_id))
        ORDER BY local_id LIMIT ?`).all(input.owner.userId, input.owner.scopeKey, job.task_cursor, targetId, VALIDATING_BATCH_LIMIT) as SyncRow[];
      if (batch.length) {
        const insertUnverified = this.store.db.prepare('INSERT OR IGNORE INTO remote_sync_session_admissions VALUES(?,?,?,?,?,?,?,?,?)');
        const readAdmission = this.store.db.prepare('SELECT admission FROM remote_sync_session_admissions WHERE target_id=? AND local_session_id=?');
        const advanceCursor = this.store.db.prepare('UPDATE remote_sync_admission_jobs SET task_cursor=MAX(task_cursor,?) WHERE target_id=?');
        let processed = 0;
        for (const row of batch) {
          if (processed > 0 && performance.now() - started >= VALIDATING_BATCH_BUDGET_MS) break;
          insertUnverified.run(targetId, input.owner.userId, input.owner.scopeKey, input.deviceId, row.local_id, row.session_id,
            RemoteSessionAdmission.Unverified, row.sync_environment, `admission:${targetId}`);
          const admission = readAdmission.get(targetId, row.local_id) as { admission: string };
          try {
            this.store.db.transaction(() => {
              if (admission.admission !== RemoteSessionAdmission.Quarantined && hasPristineSyncRowHeader(row, targetId)) {
                const associated = this.admissions.collectAssociated(row, targetId);
                if (this.admissions.isPristine(row, targetId, associated)) {
                  this.admissions.validateAssociated(input.owner, input.deviceId, targetId, row, job.previous_target || undefined, associated);
                  const selected = new Set([row.local_id]);
                  this.claim(input.owner, targetId, [], job.previous_target || undefined, selected);
                  this.history(input.owner, targetId, selected);
                  this.admissions.set(input.owner, targetId, input.deviceId, row, RemoteSessionAdmission.Verified);
                }
              }
            })();
          } catch (error) {
            if (!(error instanceof RemoteSyncStateError) && !(error instanceof SyntaxError)) throw error;
            this.admissions.set(input.owner, targetId, input.deviceId, row, RemoteSessionAdmission.Quarantined);
          }
          advanceCursor.run(row.local_id, targetId);
          processed++;
        }
        return null;
      }
      this.claim(input.owner, targetId, [], job.previous_target || undefined, new Set());
      const rows = this.rows(input.owner);
      const verifiedIds = new Set((this.store.db.prepare(
        `SELECT local_session_id FROM remote_sync_session_admissions
         WHERE target_id=? AND owner_user_id=? AND owner_scope_key=? AND device_id=? AND admission=?`,
      ).all(targetId, input.owner.userId, input.owner.scopeKey, input.deviceId, RemoteSessionAdmission.Verified) as Array<{ local_session_id: string }>).map(item => item.local_session_id));
      for (const row of rows) {
        if (verifiedIds.has(row.local_id)) {
          this.restoreScheduling(row.local_id, { owner: input.owner, targetId, deviceId: input.deviceId });
        }
      }
      if (rows.every(row => verifiedIds.has(row.local_id)) && !this.admissions.controlBlocked(targetId)) {
        this.finalizeFullyVerifiedTarget({ owner: input.owner, deviceId: input.deviceId, targetId });
      }
      this.store.db.prepare('INSERT OR REPLACE INTO remote_sync_target_active VALUES(?,?,?,?)').run(input.owner.userId, input.owner.scopeKey, targetId, job.epoch);
      this.store.db.prepare("UPDATE remote_sync_admission_jobs SET phase='complete' WHERE target_id=? AND phase='validating'").run(targetId);
      return { ...input, targetId, epoch: job.epoch, kind: RemoteSyncTargetActivationKind.Claimed };
    })();
  }
  private finalizeFullyVerifiedTarget(input: { owner: RemoteOwner; deviceId: string; targetId: string }): void {
    // Account-wide protocol state can move only after every task and unscoped execution dependency is verified.
    const environments = this.store.db.prepare('SELECT environment FROM remote_sync_target_aliases WHERE target_id=?').all(input.targetId) as Array<{ environment: string }>;
    for (const { environment } of environments) {
      const sourceKey = `retentionFence:${JSON.stringify([environment, input.owner.userId, input.owner.scopeKey, input.deviceId])}`;
      const targetKey = `retentionFence:${JSON.stringify([input.targetId, input.owner.userId, input.owner.scopeKey, input.deviceId])}`;
      const source = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(sourceKey) as { value: string } | undefined;
      const target = this.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(targetKey) as { value: string } | undefined;
      if (source && target && source.value !== target.value) throw new RemoteSyncStateError('Conflicting synchronization protocol state');
      if (source) this.store.db.prepare('INSERT OR IGNORE INTO remote_state VALUES (?,?)').run(targetKey, source.value);
    }
    migrateVerifiedRemoteTargetCatalogRouting(this.store, { owner: input.owner, deviceId: input.deviceId, targetId: input.targetId, legacyEnvironments: environments.map(row => row.environment) });
    materializeRemotePreparedInputSources(this.store, input.owner, input.deviceId);
  }
  admitLegacySession(owner: RemoteOwner, deviceId: string, targetId: string, state: RetentionState): void {
    this.store.db.transaction(() => {
      const active = this.active(owner);
      if (active?.targetId !== targetId || active.deviceId !== deviceId) throw new RemoteSyncStateError('Synchronization admission target changed');
      const row = this.rows(owner).find(value => value.local_id === state.localSessionId);
      if (!row || !this.canClaim([row], deviceId, [state])) throw new RemoteSyncStateError('Task synchronization requires verified state before binding');
      const selected = new Set([row.local_id]);
      const previous = row.sync_environment?.startsWith('legacy:') ? row.sync_environment : undefined;
      this.admissions.validateAssociated(owner, deviceId, targetId, row, previous);
      this.claim(owner, targetId, [state], previous, selected);
      this.history(owner, targetId, selected);
      this.admissions.set(owner, targetId, deviceId, row, RemoteSessionAdmission.Verified);
    })();
  }
  private activatePartial(input: { owner: RemoteOwner; deviceId: string; targetId: string; syncTarget: RemoteSyncTargetIdentity | null; legacyStates?: RetentionState[] },
    previous: StoredRemoteSyncTarget | null, rows: SyncRow[], checkBudget: () => void): RemoteSyncTargetActivationResult {
    this.register(input);
    this.admissions.archive(input.owner, input.targetId, input.deviceId, rows, tables);
    checkBudget();
    // Device controls remain independently recoverable; no task authority is moved by this empty selection.
    this.claim(input.owner, input.targetId, [], previous?.targetId, new Set());
    for (const row of rows) {
      checkBudget();
      const proof = (input.legacyStates || []).filter(state => state.localSessionId === row.local_id);
      let associated: AdmissionStateRow[] | undefined;
      if (!proof.length) {
        if (!hasPristineSyncRowHeader(row)) continue;
        associated = this.admissions.collectAssociated(row, '');
        if (!this.admissions.isPristine(row, undefined, associated)) continue;
      }
      try {
        this.store.db.transaction(() => {
          if (!this.canClaim([row], input.deviceId, proof)) throw new RemoteSyncStateError('Task synchronization requires verified state before binding');
          this.admissions.validateAssociated(input.owner, input.deviceId, input.targetId, row, previous?.targetId, associated);
          const selected = new Set([row.local_id]);
          this.claim(input.owner, input.targetId, proof, previous?.targetId, selected);
          this.history(input.owner, input.targetId, selected);
          this.admissions.set(input.owner, input.targetId, input.deviceId, row, RemoteSessionAdmission.Verified);
        })();
      } catch (error) {
        if (error instanceof RemoteSyncAdmissionBudgetError || !(error instanceof RemoteSyncStateError) && !(error instanceof SyntaxError)) throw error;
        this.admissions.set(input.owner, input.targetId, input.deviceId, row, RemoteSessionAdmission.Quarantined);
      }
    }
    checkBudget();
    const verified = rows.filter(row => this.admissions.admitted(input.owner, input.deviceId, input.targetId, row.local_id));
    for (const row of verified) this.restoreScheduling(row.local_id, input);
    if (verified.length === rows.length && !this.admissions.controlBlocked(input.targetId)) {
      this.finalizeFullyVerifiedTarget(input);
    }
    const epoch = (previous?.epoch || 0) + 1;
    this.store.db.prepare('INSERT OR REPLACE INTO remote_sync_target_active VALUES (?,?,?,?)')
      .run(input.owner.userId, input.owner.scopeKey, input.targetId, epoch);
    return { owner: { ...input.owner }, deviceId: input.deviceId, targetId: input.targetId, syncTarget: input.syncTarget, epoch,
      kind: RemoteSyncTargetActivationKind.Claimed };
  }
  private activateInternal(input: { owner: RemoteOwner; deviceId: string; targetId: string; syncTarget: RemoteSyncTargetIdentity | null; registrationScope?: string; bootstrap?: boolean; legacyStates?: RetentionState[]; allowPartialLegacy?: boolean }): RemoteSyncTargetActivationResult {
    if (!input.deviceId || !input.owner.userId || !input.owner.scopeKey) throw new RemoteSyncStateError('Synchronization target requires an authenticated device and owner');
    const job = this.admissions.job(input.targetId);
    if (job && job.phase !== AdmissionJobPhase.Complete) throw new RemoteSyncAdmissionBudgetError(input.targetId);
    this.assertArchiveRecoveryAllowed(input.targetId, input.owner);
    try {
      return this.store.db.transaction(() => {
      this.origins.inferLegacy(input.owner);
      const active = this.active(input.owner);
      if (active?.targetId === input.targetId) {
        this.register(input);
        return { ...active, kind: RemoteSyncTargetActivationKind.Unchanged };
      }
      const known = this.store.db.prepare('SELECT * FROM remote_sync_targets WHERE target_id=?').get(input.targetId) as Row | undefined;
      if (!known && !active?.syncTarget) prunePristineExcludedRemoteSyncRows(this.store.db);
      const checkBudget = !known && !active?.syncTarget ? this.admissions.budget(input.owner, input.targetId, tables) : null;
      const rows = this.rows(input.owner);
      if (active && this.admissions.pending(input.owner, active.targetId)) throw new RemoteSyncStateError('Unverified synchronization history prevents changing the service target');
      const changedGeneration = input.syncTarget && this.store.db.prepare(`SELECT 1 FROM remote_sync_targets WHERE owner_user_id=? AND owner_scope_key=?
        AND json_extract(sync_target_json,'$.dataSpaceId')=? AND json_extract(sync_target_json,'$.dataGeneration')<>?`).get(
        input.owner.userId, input.owner.scopeKey, input.syncTarget.dataSpaceId, input.syncTarget.dataGeneration);
      if (changedGeneration) throw new RemoteSyncStateError('Synchronization data generation requires recovery');
      const replacingRegistration = Boolean(input.registrationScope && active && active.deviceId !== input.deviceId);
      if (!replacingRegistration && !known && !active?.syncTarget && input.allowPartialLegacy) return this.activatePartial(input, active, rows, checkBudget!);
      const claim = !replacingRegistration && !known && !active?.syncTarget && this.canClaim(rows, input.deviceId, input.legacyStates || []);
      if (!replacingRegistration && !claim && !known && (!input.bootstrap || !input.syncTarget || !active?.syncTarget)) throw new RemoteSyncStateError('Synchronization history requires verified state before binding');
      if (claim) return this.activatePartial(input, active, rows, checkBudget!);
      this.register(input);
      let kind: RemoteSyncTargetActivationResult['kind'];
      {
        const priorId = active?.targetId || `legacy:${payloadHash([input.owner.userId, input.owner.scopeKey, 'unconfirmed'])}`;
        if (!active && rows.length) this.register({ owner: input.owner, targetId: priorId, deviceId: '', syncTarget: null });
        this.tagExecution(input.owner, priorId, new Set(), new Set(rows.map(row => row.local_id)));
        if (active || rows.length) this.archive(priorId, input.owner);
        this.clear(input.owner);
        if (known) { this.restore(input.targetId, input.owner); kind = RemoteSyncTargetActivationKind.Restored; }
        else { kind = RemoteSyncTargetActivationKind.Created; }
        const available = this.store.db.prepare(`SELECT o.session_id FROM cowork_session_ownership o JOIN cowork_sessions s ON s.id=o.session_id
          WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed'
          AND NOT EXISTS(SELECT 1 FROM remote_state WHERE key='localGcDeleted:'||o.session_id OR key='deletionClosed:'||o.session_id)`).all(input.owner.userId, input.owner.scopeKey) as Array<{ session_id: string }>;
        for (const row of available.filter(row => this.origins.isEnabled()
          ? remotePublicationAllowed(this.store.db, RemotePublicationKind.Session, row.session_id, input.owner, input.targetId)
          : active?.syncTarget?.dataSpaceId === input.syncTarget?.dataSpaceId)) this.store.db.prepare('INSERT OR IGNORE INTO remote_sync(local_id,session_id,device_id,sync_environment) VALUES (?,?,?,?)')
          .run(row.session_id, randomUUID(), input.deviceId, input.targetId);
        this.store.db.prepare(`UPDATE remote_sync SET needs_snapshot=1 WHERE local_id IN (${ownSessions})
          AND local_id IN (SELECT id FROM cowork_sessions)`).run(input.owner.userId, input.owner.scopeKey);
      }
      this.history(input.owner, input.targetId);
      materializeRemotePreparedInputSources(this.store, input.owner, input.deviceId);
      for (const row of this.rows(input.owner)) this.restoreScheduling(row.local_id, input);
      const epoch = (active?.epoch || 0) + 1;
      this.store.db.prepare('INSERT OR REPLACE INTO remote_sync_target_active VALUES (?,?,?,?)').run(input.owner.userId, input.owner.scopeKey, input.targetId, epoch);
      return { owner: { ...input.owner }, deviceId: input.deviceId, targetId: input.targetId, syncTarget: input.syncTarget, epoch, kind };
      })();
    } catch (error) {
      if (isRemoteSyncArchiveDamagedError(error)) this.rememberArchiveRecoveryFailure(input.targetId, input.owner, error.reason || 'unknown');
      throw error;
    }
  }
  private restoreScheduling(localId: string, context: { owner: RemoteOwner; targetId: string; deviceId: string }): void {
    if (this.store.db.prepare("SELECT 1 FROM remote_state WHERE key='localGcDeleted:'||?").get(localId)) {
      const result = this.store.reconcileDeletionSync?.(localId, context);
      // The original legacy delete can resume; control deletes retain their sidecar operation.
      // Missing evidence must never produce a new projection or activation.
      if (!result || result.kind !== RemoteDeletionSyncKind.LegacyDelete) return;
    }
    for (const table of ['remote_dirty', 'remote_content_dirty']) this.store.db.prepare(`INSERT OR IGNORE INTO ${table} VALUES (?)`).run(localId);
  }
}
