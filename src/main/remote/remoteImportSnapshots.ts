import fs from 'fs';
import path from 'path';

import { sameOwner, stableJson } from './canonical';
import { RemoteHistoryJob } from './remoteHistoryJob';
import type { ImportPartIndex, ImportSnapshotIdentity, ImportSnapshotPackage, ImportSnapshotWork } from './remoteImportSnapshotWorker';
import type { RemoteStore } from './remoteStore';
import { archivedRemoteSyncReferences } from './remoteSyncTargetStore';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

const fileSetPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
export const LEGACY_IMPORT_TAKEOVER_ARCHIVE_PREFIX = 'legacyImportTakeover:';

export class RemoteImportSnapshotError extends Error {}
/** Private immutable snapshot bodies. Only the manifest/index is persisted in the core database. */
export class RemoteImportSnapshots {
  private readonly root: string;
  private readonly encoder = new RemoteHistoryJob();
  private active: string | null = null;
  constructor(private readonly store: RemoteStore, private readonly workerPath = remoteWorkerPath(RemoteWorkerFile.ImportSnapshot)) {
    this.root = path.join(path.dirname(store.db.name), 'remote-import-snapshots');
  }
  private directory(fileSet: string): string {
    if (!fileSetPattern.test(fileSet)) throw new RemoteImportSnapshotError('REMOTE_IMPORT_PART_UNAVAILABLE');
    return path.join(this.root, fileSet);
  }
  cancel(): void { this.encoder.cancel(); }
  dispose(): Promise<void> { return this.encoder.dispose(); }
  private async work<T>(input: ImportSnapshotWork, current: () => boolean): Promise<T> {
    try {
      return await this.encoder.run<T>(this.workerPath, input, {
        timeoutMs: input.operation === 'build' ? 125_000 : 10_000, memoryMb: 128,
        keepAliveMs: 15_000, maxJobs: 32, current, prefix: 'REMOTE_IMPORT',
      });
    } catch (error) {
      throw new RemoteImportSnapshotError(error instanceof Error ? error.message : 'REMOTE_IMPORT_PART_UNAVAILABLE');
    }
  }
  identity(localSessionId: string, owner: ImportSnapshotIdentity['owner'], deviceId: string, environment: string, firstImport = false): ImportSnapshotIdentity {
    const row = this.store.sync(localSessionId);
    const published = firstImport ? this.store.initialMobileProjection(localSessionId) : null;
    if (!row || !sameOwner(owner, this.store.owner(localSessionId)) || this.store.projectionPublishing(localSessionId)
      || !published && (this.store.db.prepare('SELECT 1 FROM remote_dirty WHERE session_id=?').get(localSessionId)
        || this.store.db.prepare(`SELECT 1 FROM remote_session_revisions r LEFT JOIN remote_projection_scan s ON s.session_id=r.session_id
          WHERE r.session_id=? AND (s.revision IS NULL OR r.revision>s.revision)`).get(localSessionId))
      || row.device_id !== deviceId || row.sync_environment && row.sync_environment !== environment) throw new RemoteImportSnapshotError('REMOTE_IMPORT_CONTEXT_CHANGED');
    return { localSessionId, sessionId: row.session_id, owner: { ...owner }, deviceId, environment, sourceSeq: String(row.source_seq),
      snapshotEpoch: this.store.get<number>(`snapshotEpoch:${localSessionId}`) || 0,
      revision: published?.revision ?? this.store.projectionRevision(localSessionId), ...(published && { publishedPrefix: true }) };
  }
  matches(identity: ImportSnapshotIdentity): boolean {
    try { return stableJson(identity) === stableJson(this.identity(identity.localSessionId, identity.owner, identity.deviceId, identity.environment, identity.publishedPrefix)); }
    catch { return false; }
  }
  async create(fileSet: string, identity: ImportSnapshotIdentity, current: () => boolean): Promise<ImportSnapshotPackage> {
    this.active = fileSet;
    try {
      await this.collect();
      if (!current()) throw new RemoteImportSnapshotError('REMOTE_IMPORT_CONTEXT_CHANGED');
      const result = await this.work<ImportSnapshotPackage>({ operation: 'build', database: this.store.db.name, directory: this.directory(fileSet), fileSet, identity }, current);
      if (!this.matches(identity)) throw new RemoteImportSnapshotError('REMOTE_IMPORT_CONTEXT_CHANGED');
      return result;
    } catch (error) { await fs.promises.rm(this.directory(fileSet), { recursive: true, force: true }); throw error; }
    finally { this.active = null; }
  }
  async read(fileSet: string, part: ImportPartIndex, current: () => boolean): Promise<string> {
    return this.work<string>({ operation: 'read', directory: this.directory(fileSet), part }, current);
  }
  async exists(fileSet: string, parts: ImportPartIndex[]): Promise<boolean> {
    try {
      const directory = this.directory(fileSet), parent = await fs.promises.lstat(directory);
      if (!parent.isDirectory() || parent.isSymbolicLink()) return false;
      for (const part of parts) {
        if (!Number.isSafeInteger(part.partNo) || part.partNo < 0) return false;
        const stat = await fs.promises.lstat(path.join(directory, `${part.partNo}.json`));
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== part.byteSize) return false;
      }
      return true;
    } catch { return false; }
  }
  async release(fileSet: string): Promise<void> {
    const references = this.referenced();
    if (references === null || references.has(fileSet)) return;
    await fs.promises.rm(this.directory(fileSet), { recursive: true, force: true });
  }
  private referenced(): Set<string> | null {
    // Unknown receipts can still own files. Corrupt bookkeeping must never authorize cache deletion.
    const takeoverPattern = `${LEGACY_IMPORT_TAKEOVER_ARCHIVE_PREFIX}%`;
    if (this.store.db.prepare("SELECT 1 FROM remote_state WHERE (key LIKE 'import:%' OR key LIKE ?) AND NOT json_valid(value) LIMIT 1").get(takeoverPattern)) return null;
    let archived: ReturnType<typeof archivedRemoteSyncReferences>;
    try { archived = archivedRemoteSyncReferences(this.store); }
    catch (error) {
      // Preserve all spool files on uncertain evidence. Shared storage errors still propagate.
      if (typeof (error as { code?: unknown })?.code === 'string' && String((error as { code: string }).code).startsWith('SQLITE_')) throw error;
      return null;
    }
    const takeovers = this.store.db.prepare(`SELECT json_extract(value,'$.importId') AS import_id,
      json_type(value,'$.savedImport') AS saved_type,json_extract(value,'$.savedImport.importId') AS saved_id,
      json_type(value,'$.savedImport.fileSet') AS file_type,json_extract(value,'$.savedImport.fileSet') AS file_set
      FROM remote_state WHERE key LIKE ?`).iterate(takeoverPattern) as Iterable<{ import_id: unknown; saved_type: string; saved_id: unknown; file_type: string | null; file_set: unknown }>;
    for (const entry of takeovers) {
      if (entry.saved_type !== 'object' || typeof entry.import_id !== 'string' || entry.import_id !== entry.saved_id
        || entry.file_type !== null && (entry.file_type !== 'text' || typeof entry.file_set !== 'string' || !fileSetPattern.test(entry.file_set))) return null;
      if (typeof entry.file_set === 'string') archived.importFileSets.add(entry.file_set);
    }
    return new Set([...archived.importFileSets,
      ...(this.store.db.prepare("SELECT json_extract(value,'$.fileSet') AS file_set FROM remote_state WHERE key LIKE 'import:%' AND json_valid(value)").all() as Array<{ file_set: string | null }>).map(row => row.file_set).filter((value): value is string => typeof value === 'string')]);
  }
  async collect(): Promise<void> {
    await fs.promises.mkdir(this.root, { recursive: true, mode: 0o700 });
    const rootStat = await fs.promises.lstat(this.root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new RemoteImportSnapshotError('REMOTE_IMPORT_PART_UNAVAILABLE');
    const protectedSets = this.referenced(); if (this.active) protectedSets?.add(this.active);
    let total = 0;
    for (const entry of await fs.promises.readdir(this.root, { withFileTypes: true })) {
      if (!fileSetPattern.test(entry.name)) continue;
      const directory = this.directory(entry.name);
      if (protectedSets !== null && !protectedSets.has(entry.name)) { await fs.promises.rm(directory, { recursive: true, force: true }); continue; }
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      for (const file of await fs.promises.readdir(directory, { withFileTypes: true })) {
        if (!file.isFile()) continue;
        total += (await fs.promises.lstat(path.join(directory, file.name))).size;
      }
    }
    // Leave space for the next 256 MiB materialization under the shared 1 GiB spool budget.
    if (total > 768 * 1024 * 1024) throw new RemoteImportSnapshotError('REMOTE_IMPORT_BUDGET');
  }
}
