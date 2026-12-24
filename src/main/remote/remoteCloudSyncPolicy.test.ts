import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { RemoteOwner } from '../../shared/remote/constants';
import {
  cloudSyncExcludedSessionSql,
  cloudSyncUploadSuppressedSessionSql,
  isCloudSyncExcludedSession,
  prunePristineExcludedRemoteSyncRows,
  shouldSuppressRemoteUpload,
} from './remoteCloudSyncPolicy';
import { RemoteStore } from './remoteStore';
import { RemoteTaskSyncState } from './remoteTaskSyncState';

const owner: RemoteOwner = { userId: 'alice', scopeKey: 'personal' };
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

function fixture() {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`
    CREATE TABLE cowork_sessions(
      id TEXT PRIMARY KEY,
      title TEXT,
      scheduled_task_id TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      status TEXT
    );
    CREATE TABLE cowork_messages(
      id TEXT PRIMARY KEY,
      session_id TEXT,
      type TEXT,
      content TEXT,
      metadata TEXT,
      created_at INTEGER,
      sequence INTEGER
    );
    CREATE TABLE im_session_mappings(
      im_conversation_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      cowork_session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'main',
      PRIMARY KEY(im_conversation_id, platform, agent_id)
    );
  `);
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  return { db, store };
}

describe('remoteCloudSyncPolicy', () => {
  test('identifies scheduled tasks, IM sessions, bound_automation, and executionSource as excluded', () => {
    const f = fixture();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('desktop','Desktop',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('cron-1','Daily','task-1',1,1,'idle')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('im-1','POPO',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('direct:p','popo:bot','im-1','main')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('auto-1','Auto',NULL,1,1,'idle')").run();
    f.store.transaction(() => {
      f.store.assignNew('desktop', owner, 'local_create', undefined, undefined, true);
      f.store.assignNew('auto-1', owner, 'bound_automation', undefined, 'im:feishu:default', false);
    });

    expect(isCloudSyncExcludedSession(f.db, 'desktop')).toBe(false);
    expect(isCloudSyncExcludedSession(f.db, 'cron-1')).toBe(true);
    expect(isCloudSyncExcludedSession(f.db, 'im-1')).toBe(true);
    expect(isCloudSyncExcludedSession(f.db, 'auto-1')).toBe(true);

    const excludedSql = cloudSyncExcludedSessionSql(f.db, 's.id');
    const excludedIds = (f.db.prepare(`SELECT s.id FROM cowork_sessions s WHERE ${excludedSql} ORDER BY s.id`).all() as Array<{ id: string }>)
      .map(r => r.id);
    expect(excludedIds).toEqual(['auto-1', 'cron-1', 'im-1']);
  });

  test('prunes legacy pristine IM and scheduled remote_sync rows while preserving published, desktop, and admission-evidenced rows', () => {
    const f = fixture();
    f.db.exec(`
      CREATE TABLE remote_sync_admission_evidence(
        archive_id TEXT NOT NULL, table_name TEXT NOT NULL, row_key TEXT NOT NULL, row_json TEXT NOT NULL,
        PRIMARY KEY(archive_id, table_name, row_key)
      );
    `);
    for (const [id, taskId] of [
      ['desktop', null],
      ['cron-pristine', 'job-1'],
      ['im-pristine', null],
      ['im-published', null],
      ['im-evidenced', null],
      ['im-object', null],
    ] as const) {
      f.db.prepare("INSERT INTO cowork_sessions VALUES (?, ?, ?, 1, 1, 'idle')").run(id, id, taskId);
      f.db.prepare("INSERT INTO cowork_messages VALUES (?, ?, 'user', 'hi', '{}', 1, 1)").run(`m-${id}`, id);
      f.store.transaction(() => f.store.assignNew(id, owner, 'local_create', undefined, undefined, true));
    }
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c1','popo:b','im-pristine','main')").run();
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c2','popo:b','im-published','main')").run();
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c3','popo:b','im-evidenced','main')").run();
    f.db.prepare("UPDATE remote_sync SET device_id='dev-1', ack_seq=5, server_seq='10' WHERE local_id='im-published'").run();
    f.db.prepare("INSERT INTO remote_sync_admission_evidence VALUES ('admission:t','remote_sync','im-evidenced','{}')").run();

    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c4','popo:b','im-object','main')").run();
    f.db.prepare("INSERT INTO remote_object_state VALUES('im-object','message',1,'{}')").run();
    const pruned = prunePristineExcludedRemoteSyncRows(f.db);
    expect(pruned).toBe(2);

    // Pristine IM & scheduled rows removed from remote_sync while local sessions, messages, and ownership stay intact
    expect(f.store.sync('cron-pristine')).toBeNull();
    expect(f.store.sync('im-pristine')).toBeNull();
    expect(f.store.owner('cron-pristine')).toEqual(owner);
    expect(f.store.owner('im-pristine')).toEqual(owner);
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM cowork_messages WHERE session_id IN ('cron-pristine','im-pristine')").get()).toEqual({ n: 2 });

    // Desktop, published IM, and admission-evidenced rows remain untouched
    expect(f.store.sync('desktop')).not.toBeNull();
    expect(f.store.sync('im-published')).not.toBeNull();
    expect(f.store.sync('im-evidenced')).not.toBeNull();
    expect(f.store.sync('im-object')).not.toBeNull();
  });

  test('suppresses uploads for published legacy IM/scheduled sessions while preserving deletion tombstone sync', () => {
    const f = fixture();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('desktop','Desktop',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('im-pub','IM',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c','popo:b','im-pub','main')").run();
    f.store.transaction(() => {
      f.store.assignNew('desktop', owner, 'local_create', undefined, undefined, true);
      f.store.assignNew('im-pub', owner, 'local_create', undefined, undefined, true);
    });
    f.db.prepare("UPDATE remote_sync SET device_id='dev-1', source_seq=3, ack_seq=1, needs_snapshot=1 WHERE local_id IN ('desktop','im-pub')").run();

    expect(shouldSuppressRemoteUpload(f.db, 'desktop')).toBe(false);
    expect(shouldSuppressRemoteUpload(f.db, 'im-pub')).toBe(true);

    // RemoteTaskSyncState skips suppressed published IM session
    const taskSync = new RemoteTaskSyncState(f.db);
    const context = { owner, target: 'target-1', deviceId: 'dev-1' };
    expect(taskSync.candidates(context, 10).map(row => row.local_id)).toEqual(['desktop']);

    // Once deleted locally with a deletion tombstone, upload suppression lifts so deletion syncs cleanly
    f.store.put('localGcDeleted:im-pub', { owner, localSessionId: 'im-pub', deletedAt: 100 });
    f.store.transaction(() => f.db.prepare("DELETE FROM cowork_sessions WHERE id='im-pub'").run());
    expect(shouldSuppressRemoteUpload(f.db, 'im-pub')).toBe(false);
    expect(taskSync.candidates(context, 10).map(row => row.local_id)).toEqual(['desktop', 'im-pub']);
  });

  test('reuses cached schema metadata and prepared statements after warmup and invalidates on DDL', () => {
    const f = fixture();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('desktop','Desktop',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('im-1','POPO',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c1','popo:b','im-1','main')").run();
    f.store.transaction(() => {
      f.store.assignNew('desktop', owner, 'local_create', undefined, undefined, true);
      f.store.assignNew('im-1', owner, 'local_create', undefined, undefined, true);
    });

    // Warm up schema and statement caches
    expect(shouldSuppressRemoteUpload(f.db, 'desktop')).toBe(false);
    expect(shouldSuppressRemoteUpload(f.db, 'im-1')).toBe(true);
    expect(isCloudSyncExcludedSession(f.db, 'desktop')).toBe(false);
    expect(isCloudSyncExcludedSession(f.db, 'im-1')).toBe(true);

    const prepare = vi.spyOn(f.db, 'prepare');
    try {
      for (let i = 0; i < 100; i++) {
        expect(shouldSuppressRemoteUpload(f.db, 'desktop')).toBe(false);
        expect(shouldSuppressRemoteUpload(f.db, 'im-1')).toBe(true);
        expect(isCloudSyncExcludedSession(f.db, 'desktop')).toBe(false);
        expect(isCloudSyncExcludedSession(f.db, 'im-1')).toBe(true);
      }
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
    }

    // Schema changes invalidate the cache cleanly
    f.db.exec('DROP TABLE im_session_mappings');
    // The permanent marker remains authoritative after route cleanup.
    expect(isCloudSyncExcludedSession(f.db, 'im-1')).toBe(true);
    expect(shouldSuppressRemoteUpload(f.db, 'im-1')).toBe(true);
    f.db.exec('DROP TABLE im_session_origins');
    expect(isCloudSyncExcludedSession(f.db, 'im-1')).toBe(false);
  });

  test('cloudSyncUploadSuppressedSessionSql matches shouldSuppressRemoteUpload before and after deletion tombstone', () => {
    const f = fixture();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('desktop','Desktop',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('cron-1','Daily','job-1',1,1,'idle')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES ('im-1','POPO',NULL,1,1,'idle')").run();
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c1','popo:b','im-1','main')").run();
    f.store.transaction(() => {
      f.store.assignNew('desktop', owner, 'local_create', undefined, undefined, true);
      f.store.assignNew('cron-1', owner, 'local_create', undefined, undefined, true);
      f.store.assignNew('im-1', owner, 'local_create', undefined, undefined, true);
    });

    const querySuppressed = () => (f.db.prepare(
      `SELECT s.local_id FROM remote_sync s WHERE ${cloudSyncUploadSuppressedSessionSql(f.db, 's.local_id')} ORDER BY s.local_id`,
    ).all() as Array<{ local_id: string }>).map(row => row.local_id);

    const ids = ['desktop', 'cron-1', 'im-1'];
    expect(querySuppressed()).toEqual(ids.filter(id => shouldSuppressRemoteUpload(f.db, id)).sort());

    f.store.put('localGcDeleted:im-1', { owner, localSessionId: 'im-1', deletedAt: 100 });
    f.store.transaction(() => f.db.prepare("DELETE FROM cowork_sessions WHERE id='im-1'").run());
    expect(querySuppressed()).toEqual(ids.filter(id => shouldSuppressRemoteUpload(f.db, id)).sort());
    expect(querySuppressed()).toEqual(['cron-1']);
  });
});
