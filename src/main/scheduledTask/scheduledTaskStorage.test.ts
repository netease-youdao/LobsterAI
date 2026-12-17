import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, test } from 'vitest';

import {
  RunDeliveryStatus,
  ScheduledTaskRetentionPolicy,
  ScheduleKind,
  TaskStatus,
} from '../../scheduledTask/constants';
import {
  DEFAULT_SCHEDULED_TASK_RETENTION_POLICY,
  isFinishedOneShotTask,
  LEGACY_SCHEDULED_TASK_RETENTION_POLICY,
} from '../../scheduledTask/retention';
import { AuthAccessPolicy, AuthAccessPolicyStoreKey } from '../../shared/auth/constants';
import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { CloudSyncDefaultPolicy, CloudSyncDefaultPolicyStoreKey } from '../../shared/remote/constants';
import { installHistoryLedger } from '../remote/automationHistoryLedger';
import {
  cleanupScheduledTaskStorage,
  cleanupScheduledTaskStorageAsync,
  loadScheduledTaskRetentionSettings,
  measureScheduledTaskStorage,
  resolveAndPersistScheduledTaskRetentionPolicy,
  runPendingSqliteVacuum,
  saveScheduledTaskRetentionSettings,
  ScheduledTaskCleanupMode,
} from './scheduledTaskStorage';

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-12-16T12:00:00.000Z');

function createFixtureDb(filePath = ':memory:', incremental = false): Database.Database {
  const db = new Database(filePath);
  if (incremental) {
    db.pragma('auto_vacuum = INCREMENTAL');
  }
  db.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      scheduled_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      pinned INTEGER NOT NULL DEFAULT 0,
      parent_session_id TEXT,
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      content TEXT,
      metadata TEXT,
      created_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE cowork_scheduled_session_archives (
      session_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL
    );
    CREATE TABLE library_artifact_sessions (
      artifact_id TEXT NOT NULL,
      session_id TEXT NOT NULL
    );
    CREATE TABLE remote_sync (
      local_id TEXT PRIMARY KEY
    );
    CREATE TABLE lobster_scheduled_tasks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      schedule_json TEXT NOT NULL,
      state_json TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'main'
    );
    CREATE TABLE lobster_scheduled_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      session_id TEXT,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      delivery_status TEXT,
      delivery_error TEXT
    );
    CREATE TABLE scheduled_run_notices (
      run_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL
    );
  `);
  installHistoryLedger(db);
  return db;
}

describe('scheduledTaskStorage', () => {
  test('isFinishedOneShotTask distinguishes completed/past one-shot tasks from future or recurring tasks', () => {
    const baseState = {
      nextRunAtMs: null,
      runningAtMs: null,
      lastRunAtMs: null,
      lastStatus: null,
      lastError: null,
      lastDurationMs: null,
    };
    expect(
      isFinishedOneShotTask({
        schedule: { kind: ScheduleKind.At, at: new Date(now - 60_000).toISOString() },
        enabled: false,
        state: { ...baseState, lastRunAtMs: now - 60_000 },
      }, now),
    ).toBe(true);
    expect(
      isFinishedOneShotTask({
        schedule: { kind: ScheduleKind.At, at: new Date(now + 60_000).toISOString() },
        enabled: false,
        state: baseState,
      }, now),
    ).toBe(false);
    expect(
      isFinishedOneShotTask({
        schedule: { kind: ScheduleKind.At, at: new Date(now - 60_000).toISOString() },
        enabled: true,
        state: baseState,
      }, now),
    ).toBe(false);
    expect(
      isFinishedOneShotTask({
        schedule: { kind: ScheduleKind.Cron, expr: '0 8 * * *' },
        enabled: false,
        state: { ...baseState, lastRunAtMs: now - 60_000 },
      }, now),
    ).toBe(false);
  });

  test('retention settings default to 30 days for fresh installs and forever for upgrades', () => {
    expect(DEFAULT_SCHEDULED_TASK_RETENTION_POLICY).toBe(ScheduledTaskRetentionPolicy.Days30);
    expect(LEGACY_SCHEDULED_TASK_RETENTION_POLICY).toBe(ScheduledTaskRetentionPolicy.Forever);

    // Brand-new installation: auth & cloud sync policies were just written on this first launch.
    const freshDb = createFixtureDb();
    freshDb.prepare('INSERT INTO kv VALUES (?,?,?)')
      .run(AuthAccessPolicyStoreKey.Policy, JSON.stringify(AuthAccessPolicy.LoginRequired), now);
    freshDb.prepare('INSERT INTO kv VALUES (?,?,?)')
      .run(CloudSyncDefaultPolicyStoreKey.Policy, JSON.stringify(CloudSyncDefaultPolicy.FreshDefaultOn), now);
    const freshFirst = resolveAndPersistScheduledTaskRetentionPolicy(freshDb, {
      authAccessPolicyResult: { policy: AuthAccessPolicy.LoginRequired, alreadyPersisted: false, detectedLegacy: false },
      cloudSyncDefaultPolicyResult: { policy: CloudSyncDefaultPolicy.FreshDefaultOn, alreadyPersisted: false, detectedLegacy: false },
      nowMs: now,
    });
    expect(freshFirst).toEqual({
      settings: { policy: ScheduledTaskRetentionPolicy.Days30, takeEffectFrom: null },
      alreadyPersisted: false,
      detectedLegacy: false,
    });

    // Subsequent launch stays days_30 even after startup policies and user data exist.
    freshDb.prepare('INSERT INTO cowork_sessions(id) VALUES (?)').run('s1');
    const freshSecond = resolveAndPersistScheduledTaskRetentionPolicy(freshDb, {
      authAccessPolicyResult: { policy: AuthAccessPolicy.LoginRequired, alreadyPersisted: true, detectedLegacy: false },
      cloudSyncDefaultPolicyResult: { policy: CloudSyncDefaultPolicy.FreshDefaultOn, alreadyPersisted: true, detectedLegacy: false },
      nowMs: now + 1_000,
    });
    expect(freshSecond).toEqual({
      settings: { policy: ScheduledTaskRetentionPolicy.Days30, takeEffectFrom: null },
      alreadyPersisted: true,
      detectedLegacy: false,
    });
    expect(saveScheduledTaskRetentionSettings(freshDb, ScheduledTaskRetentionPolicy.Days90, now + 5_000)).toEqual({
      policy: ScheduledTaskRetentionPolicy.Days90,
      takeEffectFrom: null,
    });
    expect(saveScheduledTaskRetentionSettings(freshDb, ScheduledTaskRetentionPolicy.Forever, now + 10_000)).toEqual({
      policy: ScheduledTaskRetentionPolicy.Forever,
      takeEffectFrom: null,
    });
    expect(saveScheduledTaskRetentionSettings(freshDb, ScheduledTaskRetentionPolicy.Days14, now + 20_000)).toEqual({
      policy: ScheduledTaskRetentionPolicy.Days14,
      takeEffectFrom: null,
    });
    freshDb.close();

    // Upgrade from a prior release that already persisted login_required + fresh_default_on (even with no tasks).
    const upgradedDb = createFixtureDb();
    upgradedDb.prepare('INSERT INTO kv VALUES (?,?,?)')
      .run(AuthAccessPolicyStoreKey.Policy, JSON.stringify(AuthAccessPolicy.LoginRequired), now - DAY_MS);
    upgradedDb.prepare('INSERT INTO kv VALUES (?,?,?)')
      .run(CloudSyncDefaultPolicyStoreKey.Policy, JSON.stringify(CloudSyncDefaultPolicy.FreshDefaultOn), now - DAY_MS);
    expect(resolveAndPersistScheduledTaskRetentionPolicy(upgradedDb, {
      authAccessPolicyResult: { policy: AuthAccessPolicy.LoginRequired, alreadyPersisted: true, detectedLegacy: false },
      cloudSyncDefaultPolicyResult: { policy: CloudSyncDefaultPolicy.FreshDefaultOn, alreadyPersisted: true, detectedLegacy: false },
      nowMs: now,
    })).toEqual({
      settings: { policy: ScheduledTaskRetentionPolicy.Forever, takeEffectFrom: null },
      alreadyPersisted: false,
      detectedLegacy: true,
    });
    // Explicit user override is preserved on later launches.
    saveScheduledTaskRetentionSettings(upgradedDb, ScheduledTaskRetentionPolicy.Days30, now + 1_000);
    expect(loadScheduledTaskRetentionSettings(upgradedDb, now + 2_000)).toEqual({
      policy: ScheduledTaskRetentionPolicy.Days30,
      takeEffectFrom: null,
    });
    upgradedDb.close();

    // Legacy userDataDir marker classifies an otherwise empty DB as existing -> forever.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-sched-legacy-'));
    const markerDb = createFixtureDb();
    try {
      fs.mkdirSync(path.join(tmpDir, 'legacy-openclaw-backup'));
      expect(resolveAndPersistScheduledTaskRetentionPolicy(markerDb, {
        userDataDir: tmpDir,
        nowMs: now,
      })).toEqual({
        settings: { policy: ScheduledTaskRetentionPolicy.Forever, takeEffectFrom: null },
        alreadyPersisted: false,
        detectedLegacy: true,
      });
    } finally {
      markerDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Legacy remote_state row or pre-existing runs without a persisted key fail safe to forever
    // and never auto-delete old runs or finished one-shot tasks.
    const legacyRunsDb = createFixtureDb();
    legacyRunsDb.prepare('INSERT INTO lobster_scheduled_tasks VALUES (?,?,?,?,?,?)').run(
      'at-old', 'Old At', 0, JSON.stringify({ kind: ScheduleKind.At, at: new Date(now - 80 * DAY_MS).toISOString() }),
      JSON.stringify({ lastRunAtMs: now - 80 * DAY_MS, runningAtMs: null }), 'main',
    );
    legacyRunsDb.prepare('INSERT INTO lobster_scheduled_task_runs VALUES (?,?,?,?,?,?,?,?)').run(
      'run-old', 'at-old', null, TaskStatus.Success, new Date(now - 80 * DAY_MS).toISOString(), null, null, null,
    );
    expect(loadScheduledTaskRetentionSettings(legacyRunsDb, now, false)).toEqual({
      policy: ScheduledTaskRetentionPolicy.Forever,
      takeEffectFrom: null,
    });
    const sweep = cleanupScheduledTaskStorage(legacyRunsDb, {
      mode: ScheduledTaskCleanupMode.Automatic,
      nowMs: now,
      evictSessions: () => undefined,
    });
    expect(sweep.prunedRuns).toBe(0);
    expect(sweep.deletedExpiredOneShotTasks).toBe(0);
    expect(legacyRunsDb.prepare('SELECT COUNT(*) AS c FROM lobster_scheduled_task_runs').get()).toEqual({ c: 1 });
    legacyRunsDb.close();

    // Remote state alone is also treated as an existing installation.
    const remoteStateDb = createFixtureDb();
    remoteStateDb.exec('CREATE TABLE remote_state (key TEXT PRIMARY KEY, value TEXT)');
    remoteStateDb.prepare('INSERT INTO remote_state VALUES (?,?)').run('k', 'v');
    expect(loadScheduledTaskRetentionSettings(remoteStateDb, now, false)).toEqual({
      policy: ScheduledTaskRetentionPolicy.Forever,
      takeEffectFrom: null,
    });
    remoteStateDb.close();
  });

  test('automatic sweep cleans all records older than retention window without tombstoning cloud copies', () => {
    const db = createFixtureDb();
    saveScheduledTaskRetentionSettings(db, ScheduledTaskRetentionPolicy.Days30, now);

    db.prepare('INSERT INTO lobster_scheduled_tasks VALUES (?,?,?,?,?,?)').run(
      'daily', 'Daily', 1, JSON.stringify({ kind: ScheduleKind.Cron, expr: '0 8 * * *' }), JSON.stringify({ lastRunAtMs: now }), 'main',
    );
    const insertRun = db.prepare(
      'INSERT INTO lobster_scheduled_task_runs VALUES (?,?,?,?,?,?,?,?)',
    );
    // All runs older than 30 days should be cleaned, including legacy, unread error, and pending sync.
    insertRun.run('legacy', 'daily', 's1', TaskStatus.Success, new Date(now - 90 * DAY_MS).toISOString(), null, null, null);
    insertRun.run('err-old', 'daily', 's1', TaskStatus.Error, new Date(now - 45 * DAY_MS).toISOString(), null, null, null);
    db.prepare('INSERT INTO scheduled_run_notices VALUES (?,?)').run('err-old', '[null,null]');
    insertRun.run('verified-sync', 'daily', 's1', TaskStatus.Success, new Date(now - 50 * DAY_MS).toISOString(), null, null, null);
    db.prepare('INSERT INTO automation_objects(id,grant_id,local_id,session_id,generation,deleted,accepted,verified) VALUES (?,?,?,?,1,0,1,1)')
      .run('obj-verified', 'g1', 'verified-sync', 's1');
    // Recent run (< 30 days) and its unread error notice stay.
    insertRun.run('recent-ok', 'daily', 's1', TaskStatus.Success, new Date(now - 5 * DAY_MS).toISOString(), null, null, null);
    insertRun.run('recent-err', 'daily', 's1', TaskStatus.Error, new Date(now - 2 * DAY_MS).toISOString(), null, RunDeliveryStatus.NotDelivered, 'net');
    db.prepare('INSERT INTO scheduled_run_notices VALUES (?,?)').run('recent-err', '[null,null]');

    // Expired one-shot tasks older than 30 days are removed regardless of pre-existing timestamps.
    db.prepare('INSERT INTO lobster_scheduled_tasks VALUES (?,?,?,?,?,?)').run(
      'at-old', 'Old At', 0, JSON.stringify({ kind: ScheduleKind.At, at: new Date(now - 80 * DAY_MS).toISOString() }),
      JSON.stringify({ lastRunAtMs: now - 80 * DAY_MS, runningAtMs: null }), 'main',
    );
    db.prepare('INSERT INTO lobster_scheduled_tasks VALUES (?,?,?,?,?,?)').run(
      'at-recent', 'Recent At', 0, JSON.stringify({ kind: ScheduleKind.At, at: new Date(now - 5 * DAY_MS).toISOString() }),
      JSON.stringify({ lastRunAtMs: now - 5 * DAY_MS, runningAtMs: null }), 'main',
    );

    const result = cleanupScheduledTaskStorage(db, {
      mode: ScheduledTaskCleanupMode.Automatic,
      nowMs: now,
      evictSessions: () => undefined,
    });

    const remainingRunIds = new Set(
      (db.prepare('SELECT id FROM lobster_scheduled_task_runs').all() as { id: string }[]).map(r => r.id),
    );
    expect([...remainingRunIds].sort()).toEqual(['recent-err', 'recent-ok']);
    expect(db.prepare("SELECT deleted FROM automation_objects WHERE id='obj-verified'").get()).toEqual({ deleted: 0 });
    expect(db.prepare('SELECT run_id FROM scheduled_run_notices').all()).toEqual([{ run_id: 'recent-err' }]);
    expect(result.deletedExpiredOneShotTasks).toBe(1);
    expect(db.prepare("SELECT id FROM lobster_scheduled_tasks WHERE id='at-old'").get()).toBeUndefined();
    expect(db.prepare("SELECT id FROM lobster_scheduled_tasks WHERE id='at-recent'").get()).toBeDefined();
    db.close();
  });

  test('async manual cleanup spares pinned sessions and reclaims small legacy DB via VACUUM', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-sched-storage-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    const db = createFixtureDb(dbPath);
    try {
      db.prepare('INSERT INTO lobster_scheduled_tasks VALUES (?,?,?,?,?,?)').run(
        'daily', 'Daily', 1, JSON.stringify({ kind: ScheduleKind.Cron, expr: '0 8 * * *' }), JSON.stringify({}), 'main',
      );
      const insertSession = db.prepare(
        'INSERT INTO cowork_sessions(id, scheduled_task_id, status, pinned, parent_session_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      );
      const insertMsg = db.prepare(
        'INSERT INTO cowork_messages(id, session_id, content, created_at) VALUES (?,?,?,?)',
      );
      const bigBody = 'x'.repeat(200_000);

      insertSession.run('retained', 'daily', CoworkSessionStatusValue.Completed, 0, null, 1, 1);
      insertSession.run('dup-ok', 'daily', CoworkSessionStatusValue.Completed, 0, null, 1, 1);
      db.prepare('INSERT INTO cowork_scheduled_session_archives VALUES (?,?)').run('dup-ok', 'retained');
      insertMsg.run('m-dup-ok', 'dup-ok', bigBody, 1);
      insertSession.run('orphan-ok', 'deleted-task', CoworkSessionStatusValue.Completed, 0, null, 1, 1);
      insertMsg.run('m-orphan-ok', 'orphan-ok', bigBody, 1);
      insertSession.run('orphan-pinned', 'deleted-task', CoworkSessionStatusValue.Completed, 1, null, 1, 1);
      insertSession.run('orphan-running', 'deleted-task', CoworkSessionStatusValue.Running, 0, null, 1, 1);
      insertSession.run('orphan-fork-parent', 'deleted-task', CoworkSessionStatusValue.Completed, 0, null, 1, 1);
      insertSession.run('fork-child', null, CoworkSessionStatusValue.Completed, 0, 'orphan-fork-parent', 1, 1);
      insertSession.run('orphan-artifact', 'deleted-task', CoworkSessionStatusValue.Completed, 0, null, 1, 1);
      db.prepare('INSERT INTO library_artifact_sessions VALUES (?,?)').run('art-1', 'orphan-artifact');
      insertSession.run('orphan-remote', 'deleted-task', CoworkSessionStatusValue.Completed, 0, null, 1, 1);
      db.prepare('INSERT INTO remote_sync VALUES (?)').run('orphan-remote');

      const evicted: string[] = [];
      const result = await cleanupScheduledTaskStorageAsync(db, {
        mode: ScheduledTaskCleanupMode.Manual,
        nowMs: now,
        evictSessions: (ids) => {
          evicted.push(...ids);
          const placeholders = ids.map(() => '?').join(',');
          db.prepare(`DELETE FROM cowork_messages WHERE session_id IN (${placeholders})`).run(...ids);
          db.prepare(`DELETE FROM cowork_scheduled_session_archives WHERE session_id IN (${placeholders})`).run(...ids);
          db.prepare(`DELETE FROM cowork_sessions WHERE id IN (${placeholders})`).run(...ids);
        },
      });

      expect(evicted.sort()).toEqual(['dup-ok', 'orphan-ok']);
      expect(result.vacuumed).toBe(true);
      expect(result.deferredVacuum).toBe(false);
      expect(result.bytesReclaimed).toBeGreaterThan(200_000);
      expect(db.pragma('auto_vacuum', { simple: true })).toBe(2);
      expect(result.summary.pendingVacuum).toBe(false);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('async manual cleanup defers VACUUM on large legacy DB until quit and chunks incremental vacuum', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-sched-defer-'));
    const legacyPath = path.join(tmpDir, 'legacy.sqlite');
    const incPath = path.join(tmpDir, 'inc.sqlite');
    const legacy = createFixtureDb(legacyPath, false);
    const inc = createFixtureDb(incPath, true);
    try {
      const payload = 'y'.repeat(400_000);
      legacy.prepare('INSERT INTO cowork_sessions(id) VALUES (?)').run('s1');
      legacy.prepare('INSERT INTO cowork_messages(id, session_id, content) VALUES (?,?,?)').run('m1', 's1', payload);
      legacy.prepare("DELETE FROM cowork_messages WHERE id='m1'").run();

      const deferred = await cleanupScheduledTaskStorageAsync(legacy, {
        mode: ScheduledTaskCleanupMode.Manual,
        nowMs: now,
        maxLiveVacuumBytes: 1024,
        evictSessions: () => undefined,
      });
      expect(deferred.deferredVacuum).toBe(true);
      expect(deferred.vacuumed).toBe(false);
      expect(deferred.summary.pendingVacuum).toBe(true);
      expect(deferred.summary.cleanableBytes).toBe(0);
      expect(legacy.pragma('auto_vacuum', { simple: true })).toBe(0);

      expect(runPendingSqliteVacuum(legacy)).toBe(true);
      expect(legacy.pragma('auto_vacuum', { simple: true })).toBe(2);
      expect(measureScheduledTaskStorage(legacy, { nowMs: now }).pendingVacuum).toBe(false);
      expect(runPendingSqliteVacuum(legacy)).toBe(false);

      inc.prepare('INSERT INTO cowork_sessions(id) VALUES (?)').run('s1');
      inc.prepare('INSERT INTO cowork_messages(id, session_id, content) VALUES (?,?,?)').run('m1', 's1', payload);
      inc.prepare("DELETE FROM cowork_messages WHERE id='m1'").run();
      const incResult = await cleanupScheduledTaskStorageAsync(inc, {
        mode: ScheduledTaskCleanupMode.Manual,
        nowMs: now,
        maxLiveVacuumBytes: 1024,
        evictSessions: () => undefined,
      });
      expect(incResult.deferredVacuum).toBe(false);
      expect(incResult.vacuumed).toBe(true);
      expect(incResult.bytesReclaimed).toBeGreaterThan(200_000);
    } finally {
      legacy.close();
      inc.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
