import Database from 'better-sqlite3';
import { describe, expect, test, vi } from 'vitest';

import { CoworkSessionSource, CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { CoworkMessageEditPhase } from '../../../shared/cowork/messageEdit';
import { DSH_SESSION_ID_PREFIX, DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import {
  ensureLocalDshSessionBindingsTable,
  LocalDshExcludedReason,
  LocalDshSessionBindingStore,
} from './localDshSessionBindingStore';
import {
  isDshHistoryStillReferenced,
  isPendingMessageEditDshSession,
  LocalDshSessionDeletions,
} from './localDshSessionDeletions';

function createTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      claude_session_id TEXT,
      scheduled_task_id TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL DEFAULT 0
    );
  `);
  ensureLocalDshSessionBindingsTable(db);
  return db;
}

describe('LocalDshSessionBindingStore', () => {
  test('only an idle ambiguous import can be confirmed once and always starts read-only', () => {
    const db = createTestDb();
    db.exec(`ALTER TABLE cowork_sessions ADD COLUMN agent_id TEXT;
      ALTER TABLE cowork_sessions ADD COLUMN source TEXT;
      ALTER TABLE cowork_sessions ADD COLUMN status TEXT;
      ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT;
      ALTER TABLE local_dsh_session_bindings DROP COLUMN pending_agent_ids;`);
    const local = 'local';
    const native = 'native';
    const origin = CoworkSessionSource.DshExternal;
    const choices = ['a', 'b'];
    db.prepare('INSERT INTO cowork_sessions(id, source, status, claude_session_id) VALUES(?, ?, ?, ?)')
      .run(local, origin, CoworkSessionStatusValue.Running, DSH_SESSION_ID_PREFIX + native);
    const store = new LocalDshSessionBindingStore(db);
    const binding = { coworkSessionId: local, dshSessionId: native, origin };
    store.upsertBinding({ ...binding, pendingAgentIds: choices });
    store.upsertBinding(binding);
    expect(store.pendingAgentIds(local)).toEqual(choices);
    expect(store.confirmAgent(local, native, choices[0])).toBe(false);
    db.prepare('UPDATE cowork_sessions SET status=?').run(CoworkSessionStatusValue.Completed);
    expect(store.confirmAgent(local, native, 'outsider')).toBe(false);
    expect(store.confirmAgent(local, 'old', choices[0])).toBe(false);
    expect(store.confirmAgent(local, native, choices[1])).toBe(true);
    expect(store.confirmAgent(local, native, choices[0])).toBe(false);
    store.upsertBinding({ ...binding, pendingAgentIds: choices });
    expect(store.pendingAgentIds(local)).toBeNull();
    expect(db.prepare('SELECT agent_id, permission_preset FROM cowork_sessions').get())
      .toEqual({ agent_id: choices[1], permission_preset: DshPermissionPreset.ReadOnly });
    db.close();
  });

  test('migrates an existing binding and scopes title receipts to its native session', () => {
    const db = createTestDb();
    db.prepare('INSERT INTO cowork_sessions (id) VALUES (?)').run('cw');
    const old = new LocalDshSessionBindingStore(db);
    old.upsertBinding({ coworkSessionId: 'cw', dshSessionId: 'native', syncedSeq: 3 });
    db.exec('ALTER TABLE local_dsh_session_bindings DROP COLUMN title_seq');
    const store = new LocalDshSessionBindingStore(db);
    expect(store.getTitleSeq('native')).toBe(-1);
    store.recordTitleSeq('cw', 'native', 9);
    store.recordTitleSeq('cw', 'native', 4);
    const reopened = new LocalDshSessionBindingStore(db);
    expect(reopened.getTitleSeq('native')).toBe(9);
    expect(reopened.getByCoworkSessionId('cw')?.syncedSeq).toBe(3);
    reopened.upsertBinding({ coworkSessionId: 'cw', dshSessionId: 'fork' });
    reopened.recordTitleSeq('cw', 'native', 12);
    expect(reopened.getTitleSeq('fork')).toBe(-1);
    db.close();
  });

  test('upserts bindings, strips dsh: prefix, and monotonically advances synced_seq', () => {
    const db = createTestDb();
    db.prepare('INSERT INTO cowork_sessions (id, updated_at) VALUES (?, ?)').run('cw-1', 1000);
    const store = new LocalDshSessionBindingStore(db);

    const created = store.upsertBinding({
      coworkSessionId: 'cw-1',
      dshSessionId: 'dsh:sess-alpha',
      origin: CoworkSessionSource.DshExternal,
    });
    expect(created.coworkSessionId).toBe('cw-1');
    expect(created.dshSessionId).toBe('sess-alpha');
    expect(created.syncedSeq).toBe(-1);
    expect(created.origin).toBe(CoworkSessionSource.DshExternal);

    expect(store.getByDshSessionId('dsh:sess-alpha')?.coworkSessionId).toBe('cw-1');
    expect(store.getByDshSessionId('sess-alpha')?.coworkSessionId).toBe('cw-1');

    expect(store.advanceSyncedSeq('sess-alpha', 0)).toBe(true);
    expect(store.getByCoworkSessionId('cw-1')?.syncedSeq).toBe(0);

    expect(store.advanceSyncedSeq('dsh:sess-alpha', 5)).toBe(true);
    expect(store.getByCoworkSessionId('cw-1')?.syncedSeq).toBe(5);

    // Older seq must never regress synced_seq.
    expect(store.advanceSyncedSeq('sess-alpha', 2)).toBe(true);
    expect(store.getByCoworkSessionId('cw-1')?.syncedSeq).toBe(5);

    // Re-upserting with a smaller syncedSeq preserves the higher watermark.
    const reupserted = store.upsertBinding({
      coworkSessionId: 'cw-1',
      dshSessionId: 'sess-alpha',
      syncedSeq: 1,
    });
    expect(reupserted.syncedSeq).toBe(5);
  });

  test('rebinds cleanly when a cowork session switches to a new DSH session', () => {
    const db = createTestDb();
    db.prepare('INSERT INTO cowork_sessions (id, updated_at) VALUES (?, ?)').run('cw-1', 1000);
    const store = new LocalDshSessionBindingStore(db);

    store.upsertBinding({ coworkSessionId: 'cw-1', dshSessionId: 'dsh-old', syncedSeq: 12 });
    const rebound = store.upsertBinding({ coworkSessionId: 'cw-1', dshSessionId: 'dsh-new' });

    expect(rebound.dshSessionId).toBe('dsh-new');
    expect(rebound.syncedSeq).toBe(-1);
    expect(store.getByDshSessionId('dsh-old')).toBeNull();
    expect(store.getByDshSessionId('dsh-new')?.coworkSessionId).toBe('cw-1');
  });

  test('backfillFromCoworkSessions seeds synced_seq from message metadata and skips non-dsh sessions', () => {
    const db = createTestDb();
    db.prepare(
      'INSERT INTO cowork_sessions (id, claude_session_id, scheduled_task_id, updated_at) VALUES (?, ?, ?, ?)',
    ).run('cw-with-seq', 'dsh:sess-1', null, 2000);
    db.prepare(
      'INSERT INTO cowork_sessions (id, claude_session_id, scheduled_task_id, updated_at) VALUES (?, ?, ?, ?)',
    ).run('cw-scheduled', 'dsh:sess-2', 'task-1', 3000);
    db.prepare(
      'INSERT INTO cowork_sessions (id, claude_session_id, scheduled_task_id, updated_at) VALUES (?, ?, ?, ?)',
    ).run('cw-legacy', 'oc-legacy-id', null, 4000);

    db.prepare(
      'INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('m-1', 'cw-with-seq', 'assistant', 'hello', JSON.stringify({ seq: 3 }), 2001);
    db.prepare(
      'INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('m-2', 'cw-with-seq', 'assistant', 'world', JSON.stringify({ seq: 9 }), 2002);

    const store = new LocalDshSessionBindingStore(db);
    const inserted = store.backfillFromCoworkSessions();
    expect(inserted).toBe(2);

    // Idempotent second call inserts 0.
    expect(store.backfillFromCoworkSessions()).toBe(0);

    const b1 = store.getByCoworkSessionId('cw-with-seq');
    expect(b1).toMatchObject({
      coworkSessionId: 'cw-with-seq',
      dshSessionId: 'sess-1',
      syncedSeq: 9,
      origin: CoworkSessionSource.Desktop,
    });

    const b2 = store.getByCoworkSessionId('cw-scheduled');
    expect(b2).toMatchObject({
      coworkSessionId: 'cw-scheduled',
      dshSessionId: 'sess-2',
      syncedSeq: -1,
      origin: CoworkSessionSource.Scheduled,
    });

    expect(store.getByCoworkSessionId('cw-legacy')).toBeNull();
  });

  test('cascades deletion when the parent cowork_sessions row is removed', () => {
    const db = createTestDb();
    db.prepare('INSERT INTO cowork_sessions (id, updated_at) VALUES (?, ?)').run('cw-del', 1000);
    const store = new LocalDshSessionBindingStore(db);
    store.upsertBinding({ coworkSessionId: 'cw-del', dshSessionId: 'dsh-del', syncedSeq: 4 });

    db.prepare('DELETE FROM cowork_sessions WHERE id = ?').run('cw-del');
    expect(store.getByCoworkSessionId('cw-del')).toBeNull();
    expect(store.getByDshSessionId('dsh-del')).toBeNull();
  });

  test('persists excluded DSH sessions and tracks pending file cleanup independently of bindings', () => {
    const db = createTestDb();
    const store = new LocalDshSessionBindingStore(db);

    store.recordExcludedSession('dsh:sess-rotated', LocalDshExcludedReason.ScheduledRotation, {
      coworkSessionId: 'cw-sched',
    });
    store.recordExcludedSession('sess-other', LocalDshExcludedReason.SessionDeleted, {
      coworkSessionId: 'cw-other',
    });

    expect(store.isExcludedSession('sess-rotated')).toBe(true);
    expect(store.isExcludedSession('dsh:sess-rotated')).toBe(true);
    expect(store.listPendingFileCleanupSessionIds()).toEqual(['sess-rotated', 'sess-other']);
    expect(store.listPendingFileCleanupSessionIds({ coworkSessionId: 'cw-sched' })).toEqual(['sess-rotated']);

    expect(store.markFileCleanupCompleted('dsh:sess-rotated')).toBe(true);
    // Exclusion persists even after disk files have been cleaned up.
    expect(store.isExcludedSession('sess-rotated')).toBe(true);
    expect(store.listPendingFileCleanupSessionIds()).toEqual(['sess-other']);
  });

  test('cleanExcludedFiles protects case-alias references, archived versions, retained journals, and unsafe directory names', async () => {
    const db = createTestDb();
    db.exec(`
      CREATE TABLE cowork_message_versions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        snapshot_json TEXT
      );
    `);
    const deletions = new LocalDshSessionDeletions(db);
    const store = new LocalDshSessionBindingStore(db);

    // Live session owns lowercase alias and an archived version snapshot.
    db.prepare('INSERT INTO cowork_sessions (id, claude_session_id, updated_at) VALUES (?, ?, ?)').run(
      'cw-live',
      'dsh:session-abc',
      1000,
    );
    db.prepare('INSERT INTO cowork_message_versions (id, session_id, snapshot_json) VALUES (?, ?, ?)').run(
      'ver-live',
      'cw-live',
      JSON.stringify({ storedSessionId: 'dsh:session-version' }),
    );
    // Retained detached journal must never have its files deleted.
    deletions.retainJournal('retained-journal', null);

    store.recordExcludedSession('session-ABC', LocalDshExcludedReason.ScheduledRotation);
    store.recordExcludedSession('session-Version', LocalDshExcludedReason.ScheduledRotation);
    store.recordExcludedSession('retained-journal', LocalDshExcludedReason.SessionDeleted);
    // Even a pre-existing stale pending row for a retained journal must be cleared without deleting files.
    db.prepare('UPDATE local_dsh_excluded_sessions SET needs_file_cleanup = 1 WHERE dsh_session_id = ?').run('retained-journal');
    store.recordExcludedSession('../unsafe', LocalDshExcludedReason.SideChat);
    store.recordExcludedSession('trailing-dot.', LocalDshExcludedReason.SideChat);
    store.recordExcludedSession('safe-retired', LocalDshExcludedReason.SessionReset);

    const remove = vi.fn(async (_id: string): Promise<Record<string, unknown>> => ({ ok: true }));
    await store.cleanExcludedFiles(remove);

    expect(remove.mock.calls).toEqual([['safe-retired']]);
    expect(store.listPendingFileCleanupSessionIds()).not.toContain('safe-retired');
    expect(store.listPendingFileCleanupSessionIds()).not.toContain('retained-journal');
    expect(store.isExcludedSession('retained-journal')).toBe(true);
    expect(store.isExcludedSession('safe-retired')).toBe(true);
  });

  test('protects pending message edit DSH sessions and records both journals on session deletion', () => {
    const db = createTestDb();
    db.exec(`
      CREATE TABLE cowork_message_versions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        snapshot_json TEXT
      );
      CREATE TABLE cowork_message_edits (
        operation_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        phase TEXT NOT NULL,
        operation_json TEXT NOT NULL,
        snapshot_json TEXT NOT NULL
      );
    `);
    db.prepare('INSERT INTO cowork_sessions (id, claude_session_id, updated_at) VALUES (?, ?, ?)')
      .run('cw-edit', 'dsh:fork-active', 1000);
    db.prepare('INSERT INTO cowork_message_edits VALUES (?, ?, ?, ?, ?)')
      .run(
        'op-1',
        'cw-edit',
        CoworkMessageEditPhase.Rewound,
        JSON.stringify({
          dsh: {
            originalSessionId: 'dsh:orig-pending',
            forkedSessionId: 'dsh:fork-active',
          },
        }),
        '{}',
      );

    expect(isPendingMessageEditDshSession(db, 'orig-pending')).toBe(true);
    expect(isPendingMessageEditDshSession(db, 'ORIG-PENDING')).toBe(true);
    expect(isPendingMessageEditDshSession(db, 'dsh:fork-active')).toBe(true);
    expect(isDshHistoryStillReferenced(db, 'orig-pending')).toBe(true);

    // Once restored, the abandoned fork is no longer considered pending or referenced.
    db.prepare('UPDATE cowork_sessions SET claude_session_id = ? WHERE id = ?')
      .run('dsh:orig-pending', 'cw-edit');
    db.prepare('UPDATE cowork_message_edits SET phase = ? WHERE operation_id = ?')
      .run(CoworkMessageEditPhase.Restored, 'op-1');

    expect(isPendingMessageEditDshSession(db, 'orig-pending')).toBe(false);
    expect(isPendingMessageEditDshSession(db, 'fork-active')).toBe(false);
    expect(isDshHistoryStillReferenced(db, 'fork-active')).toBe(false);

    // Deleting a session with a pending edit records both original and forked DSH journals.
    db.prepare('UPDATE cowork_sessions SET claude_session_id = ? WHERE id = ?')
      .run('dsh:fork-active', 'cw-edit');
    db.prepare('UPDATE cowork_message_edits SET phase = ? WHERE operation_id = ?')
      .run(CoworkMessageEditPhase.Rewound, 'op-1');
    const deletions = new LocalDshSessionDeletions(db);
    deletions.record(['cw-edit']);
    expect(deletions.has('orig-pending')).toBe(true);
    expect(deletions.has('fork-active')).toBe(true);
  });
});
