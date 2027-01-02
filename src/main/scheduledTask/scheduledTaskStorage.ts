import fs from 'node:fs';

import type Database from 'better-sqlite3';

import {
  RunDeliveryStatus,
  SCHEDULED_TASK_RETENTION_KV_KEY,
  ScheduledTaskRetentionPolicy,
  TaskStatus,
} from '../../scheduledTask/constants';
import {
  DEFAULT_SCHEDULED_TASK_RETENTION_POLICY,
  getRetentionPolicyDays,
  isFinishedOneShotTask,
  isScheduledTaskRetentionPolicy,
  LEGACY_SCHEDULED_TASK_RETENTION_POLICY,
  MANUAL_FOREVER_FALLBACK_RUN_DAYS,
  SUCCESS_NOTICE_RETENTION_DAYS,
} from '../../scheduledTask/retention';
import type {
  Schedule,
  ScheduledTaskRetentionSettings,
  ScheduledTaskStorageCleanResult,
  ScheduledTaskStorageSummary,
  TaskState,
} from '../../scheduledTask/types';
import { AgentId } from '../../shared/agent/constants';
import { AuthAccessPolicy, AuthAccessPolicyStoreKey } from '../../shared/auth/constants';
import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import {
  CloudSyncDefaultPolicy,
  CloudSyncDefaultPolicyStoreKey,
  type RemoteOwner,
} from '../../shared/remote/constants';
import { scopedSessionVisibilitySql } from '../agentOwnership';
import {
  detectLegacyInstallationInSqlite,
  parseAuthAccessPolicy,
  type ResolveAuthAccessPolicyResult,
} from '../libs/authAccessPolicy';
import {
  parseCloudSyncDefaultPolicy,
  type ResolveCloudSyncDefaultPolicyResult,
} from '../libs/cloudSyncDefaultPolicy';
import { withAutomationLocalEviction } from '../remote/automationHistoryLedger';
import { type AutomationOwnershipPort, scheduledAutomationSourceId } from '../remote/automationOwnership';
import { prepareCached } from '../remote/sqliteStmtCache';

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTO_VACUUM_INCREMENTAL_MODE = 2;
const FULL_VACUUM_MIN_FREELIST_BYTES = 256 * 1024;
const FULL_VACUUM_MAX_LIVE_DB_BYTES = 64 * 1024 * 1024;
const PASSIVE_INCREMENTAL_VACUUM_PAGES = 512;
const MANUAL_INCREMENTAL_VACUUM_PAGES = 512;
const INCREMENTAL_VACUUM_YIELD_MS = 4;
const WAL_TRUNCATE_MAX_BYTES = 16 * 1024 * 1024;
const PENDING_VACUUM_KV_KEY = 'scheduledTask.pendingVacuum.v1';

export const ScheduledTaskCleanupMode = {
  Automatic: 'automatic',
  Manual: 'manual',
} as const;
export type ScheduledTaskCleanupMode =
  typeof ScheduledTaskCleanupMode[keyof typeof ScheduledTaskCleanupMode];

export interface ScheduledTaskStorageOptions {
  actor?: RemoteOwner | null;
  ownership?: AutomationOwnershipPort;
  canViewSession?: (sessionId: string) => boolean;
  nowMs?: number;
}

export interface ScheduledTaskCleanupOptions extends ScheduledTaskStorageOptions {
  mode: ScheduledTaskCleanupMode;
  evictSessions: (sessionIds: string[]) => string[] | void;
  hasRunningTasks?: () => boolean;
  includeExpiredOneShotTasks?: boolean;
  settings?: ScheduledTaskRetentionSettings;
  /** Override for the largest legacy (`auto_vacuum = NONE`) database vacuumed synchronously on manual clean. */
  maxLiveVacuumBytes?: number;
}

interface SessionByteRow {
  id: string;
  bytes: number;
}

interface TaskCandidateRow {
  id: string;
  enabled: number;
  schedule_json: string;
  state_json: string;
  agent_id: string | null;
}

interface DataCleanupCounts {
  deletedArchiveSessions: number;
  deletedOrphanSessions: number;
  prunedRuns: number;
  prunedNotices: number;
  deletedExpiredOneShotTasks: number;
  evictedSessionIds: string[];
}

function yieldToEventLoop(delayMs = INCREMENTAL_VACUUM_YIELD_MS): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, delayMs));
}

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  if (!hasTable(db, table)) return false;
  const rows = db.pragma(`table_info(${table})`) as { name: string }[];
  return rows.some(row => row.name === column);
}

export interface ResolveScheduledTaskRetentionPolicyOptions {
  userDataDir?: string;
  authAccessPolicyResult?: ResolveAuthAccessPolicyResult;
  cloudSyncDefaultPolicyResult?: ResolveCloudSyncDefaultPolicyResult;
  nowMs?: number;
}

export interface ResolveScheduledTaskRetentionPolicyResult {
  settings: ScheduledTaskRetentionSettings;
  alreadyPersisted: boolean;
  detectedLegacy: boolean;
}

function hasAnyRow(db: Database.Database, table: string): boolean {
  if (!hasTable(db, table)) return false;
  return Boolean(db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
}

function readKvJson(db: Database.Database, key: string): unknown {
  if (!hasTable(db, 'kv')) return undefined;
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
    | { value?: string }
    | undefined;
  if (!row?.value) return undefined;
  try {
    return JSON.parse(row.value) as unknown;
  } catch {
    return undefined;
  }
}

export function parseScheduledTaskRetentionSettings(
  raw: string | undefined,
): ScheduledTaskRetentionSettings | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { policy?: unknown };
    if (!isScheduledTaskRetentionPolicy(parsed?.policy)) return null;
    return { policy: parsed.policy, takeEffectFrom: null };
  } catch {
    return null;
  }
}

function readPersistedRetentionSettings(
  db: Database.Database,
): ScheduledTaskRetentionSettings | null {
  if (!hasTable(db, 'kv')) return null;
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(SCHEDULED_TASK_RETENTION_KV_KEY) as
    | { value?: string }
    | undefined;
  return parseScheduledTaskRetentionSettings(row?.value);
}

function hasLegacyRetentionSignals(
  db: Database.Database,
  options: Omit<ResolveScheduledTaskRetentionPolicyOptions, 'nowMs'> = {},
): boolean {
  const authResult = options.authAccessPolicyResult;
  const cloudSyncResult = options.cloudSyncDefaultPolicyResult;
  const persistedAuthPolicy = parseAuthAccessPolicy(readKvJson(db, AuthAccessPolicyStoreKey.Policy));
  const persistedCloudSyncPolicy = parseCloudSyncDefaultPolicy(
    readKvJson(db, CloudSyncDefaultPolicyStoreKey.Policy),
  );
  return Boolean(
    authResult?.alreadyPersisted
    || authResult?.detectedLegacy
    || authResult?.policy === AuthAccessPolicy.LegacyOptional
    || (!authResult && persistedAuthPolicy !== null)
    || persistedAuthPolicy === AuthAccessPolicy.LegacyOptional
    || cloudSyncResult?.alreadyPersisted
    || cloudSyncResult?.detectedLegacy
    || cloudSyncResult?.policy === CloudSyncDefaultPolicy.LegacyDefaultOff
    || (!cloudSyncResult && persistedCloudSyncPolicy !== null)
    || persistedCloudSyncPolicy === CloudSyncDefaultPolicy.LegacyDefaultOff
    || hasAnyRow(db, 'remote_state')
    || hasAnyRow(db, 'lobster_scheduled_task_runs')
    || detectLegacyInstallationInSqlite({ db, userDataDir: options.userDataDir }),
  );
}

function writeRetentionSettings(
  db: Database.Database,
  settings: ScheduledTaskRetentionSettings,
  nowMs: number,
): void {
  if (!hasTable(db, 'kv')) return;
  db.prepare(
    'INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  ).run(SCHEDULED_TASK_RETENTION_KV_KEY, JSON.stringify(settings), nowMs);
}

function isPendingVacuum(db: Database.Database): boolean {
  if (!hasTable(db, 'kv')) return false;
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(PENDING_VACUUM_KV_KEY) as
    | { value?: string }
    | undefined;
  return row?.value === '1';
}

function setPendingVacuum(db: Database.Database, pending: boolean, nowMs = Date.now()): void {
  if (!hasTable(db, 'kv')) return;
  if (pending) {
    db.prepare(
      'INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    ).run(PENDING_VACUUM_KV_KEY, '1', nowMs);
  } else {
    db.prepare('DELETE FROM kv WHERE key = ?').run(PENDING_VACUUM_KV_KEY);
  }
}

/**
 * Resolve and persist the initial per-installation scheduled task retention policy once.
 *
 * Brand-new installations default to 30 days (`days_30`). All existing installations —
 * including upgrades that already persisted `auth_access_policy` or
 * `cloud_sync_default_policy` before this setting existed — default to `forever` so
 * upgrading never silently deletes existing records.
 */
export function resolveAndPersistScheduledTaskRetentionPolicy(
  db: Database.Database,
  options: ResolveScheduledTaskRetentionPolicyOptions = {},
): ResolveScheduledTaskRetentionPolicyResult {
  const existing = readPersistedRetentionSettings(db);
  if (existing) {
    return {
      settings: existing,
      alreadyPersisted: true,
      detectedLegacy: existing.policy === LEGACY_SCHEDULED_TASK_RETENTION_POLICY,
    };
  }
  const detectedLegacy = hasLegacyRetentionSignals(db, options);
  const policy = detectedLegacy
    ? LEGACY_SCHEDULED_TASK_RETENTION_POLICY
    : DEFAULT_SCHEDULED_TASK_RETENTION_POLICY;
  const settings: ScheduledTaskRetentionSettings = { policy, takeEffectFrom: null };
  writeRetentionSettings(db, settings, options.nowMs ?? Date.now());
  console.log(
    `[ScheduledTaskStorage] initialized retention policy=${policy} (detectedLegacy=${detectedLegacy})`,
  );
  return {
    settings,
    alreadyPersisted: false,
    detectedLegacy,
  };
}

export function loadScheduledTaskRetentionSettings(
  db: Database.Database,
  nowMs = Date.now(),
  persistDefault = true,
): ScheduledTaskRetentionSettings {
  const persisted = readPersistedRetentionSettings(db);
  if (persisted) return persisted;
  const initial: ScheduledTaskRetentionSettings = {
    policy: hasLegacyRetentionSignals(db)
      ? LEGACY_SCHEDULED_TASK_RETENTION_POLICY
      : DEFAULT_SCHEDULED_TASK_RETENTION_POLICY,
    takeEffectFrom: null,
  };
  if (persistDefault) {
    writeRetentionSettings(db, initial, nowMs);
  }
  return initial;
}

export function saveScheduledTaskRetentionSettings(
  db: Database.Database,
  policy: ScheduledTaskRetentionPolicy,
  nowMs = Date.now(),
): ScheduledTaskRetentionSettings {
  if (!isScheduledTaskRetentionPolicy(policy)) {
    throw new Error(`Invalid scheduled task retention policy: ${String(policy)}`);
  }
  const next: ScheduledTaskRetentionSettings = { policy, takeEffectFrom: null };
  writeRetentionSettings(db, next, nowMs);
  return next;
}

function readDbFileBytes(db: Database.Database): number {
  const dbPath = db.name;
  if (!dbPath || dbPath === ':memory:') {
    const pageCount = Number(db.pragma('page_count', { simple: true }) ?? 0);
    const pageSize = Number(db.pragma('page_size', { simple: true }) ?? 0);
    return Math.max(0, pageCount * pageSize);
  }
  let total = 0;
  for (const filePath of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      total += fs.statSync(filePath).size;
    } catch {
      // Sidecar files may not exist when WAL is checkpointed or DB is freshly opened.
    }
  }
  return total;
}

function readWalFileBytes(db: Database.Database): number {
  const dbPath = db.name;
  if (!dbPath || dbPath === ':memory:') return 0;
  try {
    return fs.statSync(`${dbPath}-wal`).size;
  } catch {
    return 0;
  }
}

function readFreelistBytes(db: Database.Database): number {
  const freelistCount = Number(db.pragma('freelist_count', { simple: true }) ?? 0);
  const pageSize = Number(db.pragma('page_size', { simple: true }) ?? 0);
  return Math.max(0, freelistCount * pageSize);
}

function sessionVisibilityClause(
  db: Database.Database,
  actor: RemoteOwner | null | undefined,
): { sql: string; parameters: (string | number)[] } {
  if (!hasTable(db, 'cowork_session_ownership')) {
    return { sql: '1 = 1', parameters: [] };
  }
  const scoped = scopedSessionVisibilitySql(db, actor, 's', true);
  return { sql: scoped.sql, parameters: scoped.parameters };
}

function buildEvictableSessionGuardsSql(db: Database.Database): string {
  const clauses = [
    's.pinned = 0',
    's.parent_session_id IS NULL',
    `s.status <> '${CoworkSessionStatusValue.Running}'`,
    'NOT EXISTS (SELECT 1 FROM cowork_sessions c WHERE c.parent_session_id = s.id)',
  ];
  if (hasTable(db, 'library_artifact_sessions')) {
    clauses.push('NOT EXISTS (SELECT 1 FROM library_artifact_sessions las WHERE las.session_id = s.id)');
  }
  if (hasTable(db, 'remote_sync')) {
    clauses.push('NOT EXISTS (SELECT 1 FROM remote_sync rs WHERE rs.local_id = s.id)');
  }
  return clauses.join(' AND ');
}

function messageBytesSubquery(db: Database.Database): string {
  if (!hasTable(db, 'cowork_messages')) return '0';
  return 'COALESCE((SELECT SUM(octet_length(COALESCE(m.content, \'\')) + octet_length(COALESCE(m.metadata, \'\'))) FROM cowork_messages m WHERE m.session_id = s.id), 0)';
}

function canAccessTask(
  taskId: string,
  agentId: string | null,
  options: ScheduledTaskStorageOptions,
): boolean {
  const actor = options.actor ?? options.ownership?.remoteCreationOwner?.() ?? null;
  if (options.ownership?.remote && !options.ownership.remote.canUseSource(scheduledAutomationSourceId(taskId), actor)) {
    return false;
  }
  if (options.ownership?.agentOwnership?.canView(agentId || AgentId.Main, actor) === false) {
    return false;
  }
  return true;
}

function findDuplicateArchiveSessions(
  db: Database.Database,
  options: ScheduledTaskStorageOptions,
  cutoffMs?: number,
): SessionByteRow[] {
  if (!hasTable(db, 'cowork_sessions') || !hasTable(db, 'cowork_scheduled_session_archives')) {
    return [];
  }
  // Short-circuit when no archived scheduled sessions exist so automatic retention
  // sweeps never scan cowork_messages across large databases on the main thread.
  if (!prepareCached(db, 'SELECT 1 FROM cowork_scheduled_session_archives LIMIT 1').get()) {
    return [];
  }
  const actor = options.actor !== undefined ? options.actor : (options.ownership?.remoteCreationOwner?.() ?? null);
  const access = sessionVisibilityClause(db, actor);
  const guards = buildEvictableSessionGuardsSql(db);
  const params: (string | number)[] = [...access.parameters];
  const ageSql = cutoffMs !== undefined ? ' AND s.updated_at < ?' : '';
  if (cutoffMs !== undefined) params.push(cutoffMs);
  const rows = db.prepare(`
    SELECT s.id, ${messageBytesSubquery(db)} AS bytes
    FROM cowork_sessions s
    INNER JOIN cowork_scheduled_session_archives a ON a.session_id = s.id
    INNER JOIN cowork_sessions retained ON retained.id = a.conversation_id
    WHERE ${access.sql} AND ${guards}${ageSql}
  `).all(...params) as SessionByteRow[];
  return options.canViewSession ? rows.filter(row => options.canViewSession!(row.id)) : rows;
}

function findOrphanScheduledSessions(
  db: Database.Database,
  options: ScheduledTaskStorageOptions,
  excludeIds: ReadonlySet<string>,
  cutoffMs?: number,
): SessionByteRow[] {
  if (!hasColumn(db, 'cowork_sessions', 'scheduled_task_id') || !hasTable(db, 'lobster_scheduled_tasks')) {
    return [];
  }
  const actor = options.actor !== undefined ? options.actor : (options.ownership?.remoteCreationOwner?.() ?? null);
  const access = sessionVisibilityClause(db, actor);
  const guards = buildEvictableSessionGuardsSql(db);
  const params: (string | number)[] = [...access.parameters];
  const ageSql = cutoffMs !== undefined ? ' AND s.updated_at < ?' : '';
  if (cutoffMs !== undefined) params.push(cutoffMs);
  const rows = db.prepare(`
    SELECT s.id, ${messageBytesSubquery(db)} AS bytes
    FROM cowork_sessions s
    WHERE NULLIF(TRIM(s.scheduled_task_id), '') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM lobster_scheduled_tasks t WHERE t.id = s.scheduled_task_id)
      AND ${access.sql} AND ${guards}${ageSql}
  `).all(...params) as SessionByteRow[];
  return rows.filter(row => !excludeIds.has(row.id) && options.canViewSession?.(row.id) !== false);
}

function findPrunableRunIds(
  db: Database.Database,
  options: ScheduledTaskStorageOptions,
  cutoffMs: number,
): string[] {
  if (!hasTable(db, 'lobster_scheduled_task_runs') || !hasTable(db, 'lobster_scheduled_tasks')) {
    return [];
  }
  const cutoffIso = new Date(cutoffMs).toISOString();
  const rows = db.prepare(`
    SELECT r.id, r.task_id AS taskId, t.agent_id AS agentId
    FROM lobster_scheduled_task_runs r
    INNER JOIN lobster_scheduled_tasks t ON t.id = r.task_id
    WHERE r.status <> ? AND r.started_at < ?
  `).all(TaskStatus.Running, cutoffIso) as { id: string; taskId: string; agentId: string | null }[];
  return rows.filter(row => canAccessTask(row.taskId, row.agentId, options)).map(row => row.id);
}

function findExpiredOneShotTaskIds(
  db: Database.Database,
  options: ScheduledTaskStorageOptions,
  nowMs: number,
  cutoffMs?: number,
): string[] {
  if (!hasTable(db, 'lobster_scheduled_tasks')) return [];
  const rows = db.prepare(
    'SELECT id, enabled, schedule_json, state_json, agent_id FROM lobster_scheduled_tasks WHERE enabled = 0',
  ).all() as TaskCandidateRow[];
  const result: string[] = [];
  for (const row of rows) {
    if (!canAccessTask(row.id, row.agent_id, options)) continue;
    let schedule: Schedule;
    let state: TaskState;
    try {
      schedule = JSON.parse(row.schedule_json) as Schedule;
      state = JSON.parse(row.state_json) as TaskState;
    } catch {
      continue;
    }
    if (!isFinishedOneShotTask({ schedule, enabled: row.enabled === 1, state }, nowMs)) continue;
    if (cutoffMs !== undefined && schedule.kind === 'at') {
      const activityMs = state.lastRunAtMs ?? Date.parse(schedule.at);
      if (!Number.isFinite(activityMs) || activityMs >= cutoffMs) continue;
    }
    result.push(row.id);
  }
  return result;
}

function measureScheduledMessagesBytes(
  db: Database.Database,
  options: ScheduledTaskStorageOptions,
): number {
  if (!hasColumn(db, 'cowork_sessions', 'scheduled_task_id') || !hasTable(db, 'cowork_messages')) {
    return 0;
  }
  const actor = options.actor !== undefined ? options.actor : (options.ownership?.remoteCreationOwner?.() ?? null);
  const access = sessionVisibilityClause(db, actor);
  const rows = db.prepare(`
    SELECT s.id, ${messageBytesSubquery(db)} AS bytes
    FROM cowork_sessions s
    WHERE NULLIF(TRIM(s.scheduled_task_id), '') IS NOT NULL AND ${access.sql}
  `).all(...access.parameters) as SessionByteRow[];
  return rows
    .filter(row => options.canViewSession?.(row.id) !== false)
    .reduce((sum, row) => sum + Number(row.bytes || 0), 0);
}

export function measureScheduledTaskStorage(
  db: Database.Database,
  options: ScheduledTaskStorageOptions = {},
): ScheduledTaskStorageSummary {
  const nowMs = options.nowMs ?? Date.now();
  const settings = loadScheduledTaskRetentionSettings(db, nowMs, false);
  const runDays = getRetentionPolicyDays(settings.policy) ?? MANUAL_FOREVER_FALLBACK_RUN_DAYS;
  const duplicates = findDuplicateArchiveSessions(db, options);
  const duplicateIds = new Set(duplicates.map(row => row.id));
  const orphans = findOrphanScheduledSessions(db, options, duplicateIds);
  const prunableRuns = findPrunableRunIds(db, options, nowMs - runDays * DAY_MS);
  const expiredOneShots = findExpiredOneShotTaskIds(db, options, nowMs);
  const duplicateArchiveBytes = duplicates.reduce((sum, row) => sum + Number(row.bytes || 0), 0);
  const orphanSessionBytes = orphans.reduce((sum, row) => sum + Number(row.bytes || 0), 0);
  const rawFreelistBytes = readFreelistBytes(db);
  const autoVacuum = Number(db.pragma('auto_vacuum', { simple: true }) ?? 0);
  const canReclaimFreelist =
    autoVacuum === AUTO_VACUUM_INCREMENTAL_MODE || rawFreelistBytes >= FULL_VACUUM_MIN_FREELIST_BYTES;
  const reclaimableDbBytes = canReclaimFreelist ? rawFreelistBytes : 0;
  const pendingVacuum =
    autoVacuum !== AUTO_VACUUM_INCREMENTAL_MODE
    && reclaimableDbBytes >= FULL_VACUUM_MIN_FREELIST_BYTES
    && isPendingVacuum(db);
  return {
    databaseBytes: readDbFileBytes(db),
    reclaimableDbBytes,
    scheduledMessagesBytes: measureScheduledMessagesBytes(db, options),
    duplicateArchiveCount: duplicates.length,
    duplicateArchiveBytes,
    orphanSessionCount: orphans.length,
    orphanSessionBytes,
    prunableRunsCount: prunableRuns.length,
    expiredOneShotCount: expiredOneShots.length,
    cleanableBytes: duplicateArchiveBytes + orphanSessionBytes + (pendingVacuum ? 0 : reclaimableDbBytes),
    pendingVacuum,
  };
}

function performDataCleanup(
  db: Database.Database,
  options: ScheduledTaskCleanupOptions,
  nowMs: number,
  effectiveRunDays: number | null,
): DataCleanupCounts {
  const isAutomatic = options.mode === ScheduledTaskCleanupMode.Automatic;
  let deletedArchiveSessions = 0;
  let deletedOrphanSessions = 0;
  let prunedRuns = 0;
  let prunedNotices = 0;
  let deletedExpiredOneShotTasks = 0;
  const evictedSessionIds: string[] = [];

  if (effectiveRunDays !== null) {
    const cutoffMs = nowMs - effectiveRunDays * DAY_MS;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const sessionCutoff = isAutomatic ? cutoffMs : undefined;
    const duplicates = findDuplicateArchiveSessions(db, options, sessionCutoff);
    const duplicateIds = new Set(duplicates.map(row => row.id));
    const orphans = findOrphanScheduledSessions(db, options, duplicateIds, sessionCutoff);
    const sessionIdsToEvict = [...duplicates.map(row => row.id), ...orphans.map(row => row.id)];
    if (sessionIdsToEvict.length > 0) {
      options.evictSessions(sessionIdsToEvict);
      deletedArchiveSessions = duplicates.length;
      deletedOrphanSessions = orphans.length;
      evictedSessionIds.push(...sessionIdsToEvict);
    }

    const prunableRunIds = findPrunableRunIds(db, options, cutoffMs);
    const expiredTaskIds = (isAutomatic || options.includeExpiredOneShotTasks)
      ? findExpiredOneShotTaskIds(db, options, nowMs, cutoffMs)
      : [];

    if (prunableRunIds.length > 0 || expiredTaskIds.length > 0 || hasTable(db, 'scheduled_run_notices')) {
      db.transaction(() => {
        withAutomationLocalEviction(db, () => {
          if (hasTable(db, 'scheduled_run_notices') && hasTable(db, 'lobster_scheduled_task_runs')) {
            const noticeRes = db.prepare(`
              DELETE FROM scheduled_run_notices
              WHERE run_id IN (
                SELECT r.id FROM lobster_scheduled_task_runs r
                WHERE r.status <> '${TaskStatus.Running}'
                  AND COALESCE(r.finished_at, r.started_at) < ?
              )
            `).run(cutoffIso);
            prunedNotices += noticeRes.changes;
          }
          if (prunableRunIds.length > 0) {
            const placeholders = prunableRunIds.map(() => '?').join(',');
            if (hasTable(db, 'scheduled_run_notices')) {
              prunedNotices += db.prepare(
                `DELETE FROM scheduled_run_notices WHERE run_id IN (${placeholders})`,
              ).run(...prunableRunIds).changes;
            }
            prunedRuns += db.prepare(
              `DELETE FROM lobster_scheduled_task_runs WHERE id IN (${placeholders})`,
            ).run(...prunableRunIds).changes;
          }
          if (expiredTaskIds.length > 0) {
            const placeholders = expiredTaskIds.map(() => '?').join(',');
            if (hasTable(db, 'scheduled_run_notices') && hasTable(db, 'lobster_scheduled_task_runs')) {
              db.prepare(
                `DELETE FROM scheduled_run_notices WHERE run_id IN (SELECT id FROM lobster_scheduled_task_runs WHERE task_id IN (${placeholders}))`,
              ).run(...expiredTaskIds);
            }
            if (hasTable(db, 'lobster_scheduled_task_runs')) {
              db.prepare(
                `DELETE FROM lobster_scheduled_task_runs WHERE task_id IN (${placeholders})`,
              ).run(...expiredTaskIds);
            }
            deletedExpiredOneShotTasks += db.prepare(
              `DELETE FROM lobster_scheduled_tasks WHERE id IN (${placeholders})`,
            ).run(...expiredTaskIds).changes;
          }
        });
      })();
    }
  } else if (hasTable(db, 'scheduled_run_notices') && hasTable(db, 'lobster_scheduled_task_runs')) {
    const noticeCutoffIso = new Date(nowMs - SUCCESS_NOTICE_RETENTION_DAYS * DAY_MS).toISOString();
    prunedNotices += db.prepare(`
      DELETE FROM scheduled_run_notices
      WHERE run_id IN (
        SELECT r.id FROM lobster_scheduled_task_runs r
        WHERE r.status = '${TaskStatus.Success}'
          AND COALESCE(r.delivery_status, '') <> '${RunDeliveryStatus.NotDelivered}'
          AND COALESCE(r.delivery_error, '') = ''
          AND COALESCE(r.finished_at, r.started_at) < ?
      )
    `).run(noticeCutoffIso).changes;
  }

  return {
    deletedArchiveSessions,
    deletedOrphanSessions,
    prunedRuns,
    prunedNotices,
    deletedExpiredOneShotTasks,
    evictedSessionIds,
  };
}

/**
 * Lightweight synchronous space reclamation for periodic background sweeps.
 * Never executes a full blocking `VACUUM`.
 */
export function reclaimSqliteSpace(
  db: Database.Database,
): { bytesReclaimed: number; vacuumed: boolean } {
  if (!db.open || db.inTransaction) return { bytesReclaimed: 0, vacuumed: false };
  const beforeFree = readFreelistBytes(db);
  const beforeFile = readDbFileBytes(db);
  let vacuumed = false;
  try {
    db.pragma('wal_checkpoint(PASSIVE)');
    const autoVacuum = Number(db.pragma('auto_vacuum', { simple: true }) ?? 0);
    if (autoVacuum === AUTO_VACUUM_INCREMENTAL_MODE && beforeFree > 0) {
      db.pragma(`incremental_vacuum(${PASSIVE_INCREMENTAL_VACUUM_PAGES})`);
      vacuumed = beforeFree > readFreelistBytes(db);
    }
  } catch (error) {
    console.warn('[ScheduledTaskStorage] Failed to reclaim SQLite space:', error);
  }
  const afterFree = readFreelistBytes(db);
  const afterFile = readDbFileBytes(db);
  return {
    bytesReclaimed: Math.max(0, beforeFree - afterFree, beforeFile - afterFile),
    vacuumed,
  };
}

/**
 * Non-blocking space reclamation for user-initiated cleanup.
 * - For `auto_vacuum = INCREMENTAL`, frees pages in small chunks while yielding between chunks.
 * - For legacy `auto_vacuum = NONE`, runs a one-time `VACUUM` immediately only for small databases
 *   (`<= maxLiveVacuumBytes`); larger databases defer the one-time `VACUUM` until app quit so the
 *   main Electron thread never stalls with a spinning cursor.
 */
async function reclaimSqliteSpaceAsync(
  db: Database.Database,
  allowFullVacuum: boolean,
  nowMs: number,
  maxLiveVacuumBytes: number,
): Promise<{ bytesReclaimed: number; vacuumed: boolean; deferredVacuum: boolean }> {
  await yieldToEventLoop(0);
  if (!db.open || db.inTransaction) {
    return { bytesReclaimed: 0, vacuumed: false, deferredVacuum: false };
  }
  const beforeFree = readFreelistBytes(db);
  const beforeFile = readDbFileBytes(db);
  let vacuumed = false;
  let deferredVacuum = false;
  try {
    db.pragma('wal_checkpoint(PASSIVE)');
    const autoVacuum = Number(db.pragma('auto_vacuum', { simple: true }) ?? 0);
    if (autoVacuum === AUTO_VACUUM_INCREMENTAL_MODE) {
      while (db.open && !db.inTransaction) {
        const prev = readFreelistBytes(db);
        if (prev <= 0) break;
        db.pragma(`incremental_vacuum(${MANUAL_INCREMENTAL_VACUUM_PAGES})`);
        const next = readFreelistBytes(db);
        if (next >= prev) break;
        vacuumed = true;
        if (next > 0) {
          await yieldToEventLoop();
        }
      }
      if (db.open && !db.inTransaction) {
        setPendingVacuum(db, false, nowMs);
        db.pragma(
          vacuumed && readWalFileBytes(db) <= WAL_TRUNCATE_MAX_BYTES
            ? 'wal_checkpoint(TRUNCATE)'
            : 'wal_checkpoint(PASSIVE)',
        );
      }
    } else if (allowFullVacuum && beforeFree >= FULL_VACUUM_MIN_FREELIST_BYTES) {
      if (beforeFile <= maxLiveVacuumBytes) {
        db.pragma('auto_vacuum = INCREMENTAL');
        db.exec('VACUUM');
        db.pragma('wal_checkpoint(TRUNCATE)');
        setPendingVacuum(db, false, nowMs);
        vacuumed = true;
      } else {
        setPendingVacuum(db, true, nowMs);
        deferredVacuum = true;
      }
    }
  } catch (error) {
    console.warn('[ScheduledTaskStorage] Failed to reclaim SQLite space:', error);
  }
  if (!db.open) {
    return { bytesReclaimed: 0, vacuumed, deferredVacuum };
  }
  const afterFree = readFreelistBytes(db);
  const afterFile = readDbFileBytes(db);
  return {
    bytesReclaimed: Math.max(0, beforeFree - afterFree, beforeFile - afterFile),
    vacuumed,
    deferredVacuum,
  };
}

/**
 * Runs a previously deferred one-time `auto_vacuum = INCREMENTAL` + `VACUUM` right before
 * closing the database on app quit (when windows are hidden and background writers are stopped).
 */
export function runPendingSqliteVacuum(db: Database.Database): boolean {
  if (!db.open || db.inTransaction || !isPendingVacuum(db)) return false;
  try {
    const autoVacuum = Number(db.pragma('auto_vacuum', { simple: true }) ?? 0);
    if (autoVacuum !== AUTO_VACUUM_INCREMENTAL_MODE && readFreelistBytes(db) >= FULL_VACUUM_MIN_FREELIST_BYTES) {
      db.pragma('auto_vacuum = INCREMENTAL');
      db.exec('VACUUM');
      db.pragma('wal_checkpoint(TRUNCATE)');
      console.log('[ScheduledTaskStorage] Completed deferred SQLite vacuum on quit');
      return true;
    }
    return false;
  } catch (error) {
    console.warn('[ScheduledTaskStorage] Deferred SQLite vacuum failed on quit:', error);
    return false;
  } finally {
    if (db.open && !db.inTransaction) {
      try {
        setPendingVacuum(db, false);
      } catch {
        // Ignore cleanup errors while shutting down.
      }
    }
  }
}

export function cleanupScheduledTaskStorage(
  db: Database.Database,
  options: ScheduledTaskCleanupOptions,
): ScheduledTaskStorageCleanResult {
  const nowMs = options.nowMs ?? Date.now();
  const isAutomatic = options.mode === ScheduledTaskCleanupMode.Automatic;
  const settings = options.settings ?? loadScheduledTaskRetentionSettings(db, nowMs, true);
  const policyDays = getRetentionPolicyDays(settings.policy);
  const effectiveRunDays = isAutomatic
    ? policyDays
    : (policyDays ?? MANUAL_FOREVER_FALLBACK_RUN_DAYS);
  const beforeFreelist = readFreelistBytes(db);
  const beforeDbBytes = readDbFileBytes(db);

  const counts = performDataCleanup(db, options, nowMs, effectiveRunDays);
  const reclaimed = reclaimSqliteSpace(db);
  const afterFreelist = readFreelistBytes(db);
  const afterDbBytes = readDbFileBytes(db);
  const bytesReclaimed = Math.max(reclaimed.bytesReclaimed, beforeDbBytes - afterDbBytes, beforeFreelist - afterFreelist);

  return {
    ...counts,
    bytesReclaimed,
    vacuumed: reclaimed.vacuumed,
    deferredVacuum: false,
    summary: measureScheduledTaskStorage(db, options),
  };
}

export async function cleanupScheduledTaskStorageAsync(
  db: Database.Database,
  options: ScheduledTaskCleanupOptions,
): Promise<ScheduledTaskStorageCleanResult> {
  const nowMs = options.nowMs ?? Date.now();
  const isAutomatic = options.mode === ScheduledTaskCleanupMode.Automatic;
  const settings = options.settings ?? loadScheduledTaskRetentionSettings(db, nowMs, true);
  const policyDays = getRetentionPolicyDays(settings.policy);
  const effectiveRunDays = isAutomatic
    ? policyDays
    : (policyDays ?? MANUAL_FOREVER_FALLBACK_RUN_DAYS);
  const beforeFreelist = readFreelistBytes(db);
  const beforeDbBytes = readDbFileBytes(db);

  const counts = performDataCleanup(db, options, nowMs, effectiveRunDays);
  const allowFullVacuum = !isAutomatic && options.hasRunningTasks?.() !== true;
  const reclaimed = await reclaimSqliteSpaceAsync(
    db,
    allowFullVacuum,
    nowMs,
    options.maxLiveVacuumBytes ?? FULL_VACUUM_MAX_LIVE_DB_BYTES,
  );
  if (!db.open) {
    return {
      ...counts,
      bytesReclaimed: reclaimed.bytesReclaimed,
      vacuumed: reclaimed.vacuumed,
      deferredVacuum: reclaimed.deferredVacuum,
      summary: {
        databaseBytes: beforeDbBytes,
        reclaimableDbBytes: 0,
        scheduledMessagesBytes: 0,
        duplicateArchiveCount: 0,
        duplicateArchiveBytes: 0,
        orphanSessionCount: 0,
        orphanSessionBytes: 0,
        prunableRunsCount: 0,
        expiredOneShotCount: 0,
        cleanableBytes: 0,
      },
    };
  }
  const afterFreelist = readFreelistBytes(db);
  const afterDbBytes = readDbFileBytes(db);
  const bytesReclaimed = Math.max(reclaimed.bytesReclaimed, beforeDbBytes - afterDbBytes, beforeFreelist - afterFreelist);

  return {
    ...counts,
    bytesReclaimed,
    vacuumed: reclaimed.vacuumed,
    deferredVacuum: reclaimed.deferredVacuum,
    summary: measureScheduledTaskStorage(db, options),
  };
}
