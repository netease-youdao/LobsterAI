import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import { COWORK_TEMP_DIR_NAME, COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME } from '../../shared/cowork/constants';
import type { LiveDeliveryOrigin } from './desktopDeliveryEvidence';
import { hasTableCached, prepareCached } from './sqliteStmtCache';

export const REMOTE_DELIVERY_RECEIPTS_TABLE = 'remote_delivery_receipts' as const;
export const MAX_RECEIPTS_PER_RUN = 32;
export const MAX_RECEIPT_AGE_MS = 24 * 60 * 60_000;

export const DeliveryReceiptSource = {
  DeliverTool: 'deliver_tool',
  HookCreate: 'hook_create',
  HookEdit: 'hook_edit',
  ShellWitness: 'shell_witness',
} as const;
export type DeliveryReceiptSource = typeof DeliveryReceiptSource[keyof typeof DeliveryReceiptSource];

export const DeliverySyncEligibility = {
  Eligible: 'eligible',
  NeedsConfirmation: 'needs_confirmation',
  Disabled: 'disabled',
} as const;
export type DeliverySyncEligibility = typeof DeliverySyncEligibility[keyof typeof DeliverySyncEligibility];

export type StoredDeliverySyncEligibility =
  | typeof DeliverySyncEligibility.Eligible
  | typeof DeliverySyncEligibility.NeedsConfirmation;

export interface DeliveryReceiptRecord {
  receiptId: string;
  sessionId: string;
  runId: string;
  callId: string;
  ownerHash: string;
  origin: LiveDeliveryOrigin;
  /** Stored strictly in local SQLite; never projected to cloud payloads or diagnostic logs. */
  filePath: string;
  pathHash: string;
  fileIdentity: string;
  sizeBytes: number;
  sha256: string;
  sourceKind: DeliveryReceiptSource;
  syncEligibility: StoredDeliverySyncEligibility;
  createdAt: number;
}

export interface RecordDeliveryReceiptInput {
  receiptId: string;
  sessionId: string;
  runId: string;
  callId: string;
  ownerHash: string;
  origin: LiveDeliveryOrigin;
  filePath: string;
  fileIdentity: string;
  sizeBytes: number;
  sha256: string;
  sourceKind: DeliveryReceiptSource;
  syncEligibility: StoredDeliverySyncEligibility;
  createdAt?: number;
}

interface ReceiptRow {
  receipt_id: string;
  session_id: string;
  run_id: string;
  call_id: string;
  owner_hash: string;
  origin: LiveDeliveryOrigin;
  file_path: string;
  path_hash: string;
  file_identity: string;
  size_bytes: number;
  sha256: string;
  source_kind: DeliveryReceiptSource;
  sync_eligibility: StoredDeliverySyncEligibility;
  created_at: number;
}

const VALID_SOURCES = new Set<string>(Object.values(DeliveryReceiptSource));
const VALID_ELIGIBILITIES = new Set<string>([
  DeliverySyncEligibility.Eligible,
  DeliverySyncEligibility.NeedsConfirmation,
]);

export function normalizeDeliveryPathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.replace(/\\/gu, '/').toLowerCase() : resolved;
}

export function deliveryPathHash(filePath: string): string {
  return createHash('sha256').update(normalizeDeliveryPathKey(filePath)).digest('hex').slice(0, 32);
}

export function isClaimedByAnotherTask(db: Database.Database, sessionId: string, filePath: string): boolean {
  if (!hasTableCached(db, 'library_local_artifacts')) return false;
  const key = normalizeDeliveryPathKey(filePath);
  // Older Windows restores used lowercase native paths. Check both native
  // spellings and the current library key without scanning the path_key index.
  const keys = process.platform === 'win32' ? [key, path.normalize(key), path.resolve(filePath)] : [key];
  const placeholders = keys.map(() => '?').join(',');
  return Boolean(prepareCached(db, `
    SELECT 1 FROM library_local_artifacts a
    JOIN library_artifact_sessions r ON r.artifact_id = a.id
    WHERE r.session_id <> ? AND a.path_key IN (${placeholders})
    LIMIT 1
  `).get(sessionId, ...keys));
}

export function initializeDeliveryReceipts(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${REMOTE_DELIVERY_RECEIPTS_TABLE} (
      receipt_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      call_id TEXT NOT NULL,
      owner_hash TEXT NOT NULL,
      origin TEXT NOT NULL,
      file_path TEXT NOT NULL,
      path_hash TEXT NOT NULL,
      file_identity TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      sync_eligibility TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(session_id, run_id, path_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_delivery_receipts_run
      ON ${REMOTE_DELIVERY_RECEIPTS_TABLE}(session_id, run_id);
  `);
}

function hasReceiptsTable(db: Database.Database): boolean {
  return Boolean(
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='${REMOTE_DELIVERY_RECEIPTS_TABLE}'`).get(),
  );
}

function mapRow(row: ReceiptRow): DeliveryReceiptRecord | null {
  if (!VALID_SOURCES.has(row.source_kind) || !VALID_ELIGIBILITIES.has(row.sync_eligibility)) return null;
  if (!/^[a-f0-9]{64}$/u.test(row.sha256) || !Number.isSafeInteger(row.size_bytes) || row.size_bytes < 1) return null;
  return {
    receiptId: row.receipt_id,
    sessionId: row.session_id,
    runId: row.run_id,
    callId: row.call_id,
    ownerHash: row.owner_hash,
    origin: row.origin,
    filePath: row.file_path,
    pathHash: row.path_hash,
    fileIdentity: row.file_identity,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    sourceKind: row.source_kind,
    syncEligibility: row.sync_eligibility,
    createdAt: row.created_at,
  };
}

const SAFE_RUN_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u;

export function resolveRunArtifactsDir(cwd: string, runId: string): string | null {
  if (!cwd || !path.isAbsolute(cwd) || !SAFE_RUN_ID_RE.test(runId)) return null;
  return path.join(path.resolve(cwd), COWORK_TEMP_DIR_NAME, COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME, runId);
}

/**
 * Remove the per-run staging directory only when it exists as a plain empty directory.
 * Non-empty directories stay intact for user-confirmed cleanup via `coworkTempJanitor`.
 */
export async function cleanupEmptyRunArtifactsDir(cwd: string | undefined, runId: string): Promise<void> {
  if (!cwd) return;
  const target = resolveRunArtifactsDir(cwd, runId);
  if (!target) return;
  try {
    const resolvedCwd = await fs.promises.realpath(cwd);
    const tempRoot = path.join(resolvedCwd, COWORK_TEMP_DIR_NAME);
    const artifactsRoot = path.join(tempRoot, COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME);
    const runDir = path.join(artifactsRoot, runId);
    for (const dir of [tempRoot, artifactsRoot, runDir]) {
      const stat = await fs.promises.lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    }
    await fs.promises.rmdir(runDir);
    await fs.promises.rmdir(artifactsRoot).catch((): void => undefined);
  } catch { /* Missing, non-empty, or inaccessible staging directories are ignored. */ }
}

export function deleteDeliveryReceiptsForSessions(db: Database.Database, sessionIds: readonly string[]): number {
  if (!sessionIds.length || !hasReceiptsTable(db)) return 0;
  const placeholders = sessionIds.map(() => '?').join(',');
  return db.prepare(`DELETE FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE} WHERE session_id IN (${placeholders})`)
    .run(...sessionIds).changes;
}

/** Bounded, run-scoped local ledger of host-witnessed file deliveries and native mutations. */
export class RemoteDeliveryLedger {
  constructor(private readonly db: Database.Database) {}

  private ensureReady(): boolean {
    return hasReceiptsTable(this.db);
  }

  record(input: RecordDeliveryReceiptInput): DeliveryReceiptRecord | null {
    if (!input.receiptId || !input.sessionId || !input.runId || !input.callId || !input.ownerHash
      || !path.isAbsolute(input.filePath) || !/^[a-f0-9]{64}$/u.test(input.sha256)
      || !Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1) {
      return null;
    }
    if (!this.ensureReady()) initializeDeliveryReceipts(this.db);
    const filePath = path.resolve(input.filePath);
    const pathHash = deliveryPathHash(filePath);
    const createdAt = input.createdAt ?? Date.now();
    const record: DeliveryReceiptRecord = {
      receiptId: input.receiptId,
      sessionId: input.sessionId,
      runId: input.runId,
      callId: input.callId,
      ownerHash: input.ownerHash,
      origin: input.origin,
      filePath,
      pathHash,
      fileIdentity: input.fileIdentity,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
      sourceKind: input.sourceKind,
      syncEligibility: input.syncEligibility,
      createdAt,
    };
    const committed = this.db.transaction((): boolean => {
      const existing = this.db.prepare(
        `SELECT 1 FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE} WHERE session_id=? AND run_id=? AND path_hash=?`,
      ).get(record.sessionId, record.runId, record.pathHash);
      if (!existing) {
        const count = (this.db.prepare(
          `SELECT COUNT(*) AS count FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE} WHERE session_id=? AND run_id=?`,
        ).get(record.sessionId, record.runId) as { count: number }).count;
        if (count >= MAX_RECEIPTS_PER_RUN) return false;
      }
      this.db.prepare(`
        INSERT INTO ${REMOTE_DELIVERY_RECEIPTS_TABLE} (
          receipt_id, session_id, run_id, call_id, owner_hash, origin,
          file_path, path_hash, file_identity, size_bytes, sha256,
          source_kind, sync_eligibility, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, run_id, path_hash) DO UPDATE SET
          receipt_id = excluded.receipt_id,
          call_id = excluded.call_id,
          owner_hash = excluded.owner_hash,
          origin = excluded.origin,
          file_path = excluded.file_path,
          file_identity = excluded.file_identity,
          size_bytes = excluded.size_bytes,
          sha256 = excluded.sha256,
          source_kind = excluded.source_kind,
          sync_eligibility = excluded.sync_eligibility,
          created_at = excluded.created_at
      `).run(
        record.receiptId, record.sessionId, record.runId, record.callId, record.ownerHash, record.origin,
        record.filePath, record.pathHash, record.fileIdentity, record.sizeBytes, record.sha256,
        record.sourceKind, record.syncEligibility, record.createdAt,
      );
      return true;
    })();
    return committed ? record : null;
  }

  listForRun(sessionId: string, runId: string, ownerHash: string): DeliveryReceiptRecord[] {
    if (!this.ensureReady()) return [];
    const rows = this.db.prepare(`
      SELECT * FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE}
      WHERE session_id=? AND run_id=? AND owner_hash=?
      ORDER BY created_at ASC, receipt_id ASC
      LIMIT ?
    `).all(sessionId, runId, ownerHash, MAX_RECEIPTS_PER_RUN) as ReceiptRow[];
    return rows.flatMap(row => {
      const mapped = mapRow(row);
      return mapped ? [mapped] : [];
    });
  }

  getByPath(sessionId: string, runId: string, ownerHash: string, filePath: string): DeliveryReceiptRecord | null {
    if (!this.ensureReady() || !path.isAbsolute(filePath)) return null;
    const row = this.db.prepare(`
      SELECT * FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE}
      WHERE session_id=? AND run_id=? AND owner_hash=? AND path_hash=?
    `).get(sessionId, runId, ownerHash, deliveryPathHash(filePath)) as ReceiptRow | undefined;
    return row ? mapRow(row) : null;
  }

  hasExplicitDeliveries(sessionId: string, runId: string, ownerHash: string): boolean {
    if (!this.ensureReady()) return false;
    return Boolean(this.db.prepare(`
      SELECT 1 FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE}
      WHERE session_id=? AND run_id=? AND owner_hash=? AND source_kind=?
      LIMIT 1
    `).get(sessionId, runId, ownerHash, DeliveryReceiptSource.DeliverTool));
  }

  deleteForRun(sessionId: string, runId: string): number {
    if (!this.ensureReady()) return 0;
    return this.db.prepare(`DELETE FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE} WHERE session_id=? AND run_id=?`)
      .run(sessionId, runId).changes;
  }

  deleteForSession(sessionId: string): number {
    return deleteDeliveryReceiptsForSessions(this.db, [sessionId]);
  }

  pruneExpired(cutoffMs: number = Date.now() - MAX_RECEIPT_AGE_MS): number {
    if (!this.ensureReady()) return 0;
    return this.db.prepare(`DELETE FROM ${REMOTE_DELIVERY_RECEIPTS_TABLE} WHERE created_at<?`).run(cutoffMs).changes;
  }
}
