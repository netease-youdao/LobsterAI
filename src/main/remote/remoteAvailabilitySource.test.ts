import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { RemoteExpertAvatar } from '../../shared/agent/avatar';
import { DshPermissionPreset } from '../../shared/dshEngine/hostConstants';
import { RemoteAgentState } from '../../shared/remote/constants';
import { availabilityControlSnapshot } from './remoteAvailabilitySource';
import { SessionTitlePrefix, syncedSessionTitle } from './remoteSessionPreview';
import { RemoteStore } from './remoteStore';

const databases: Database.Database[] = [];
function fixture() {
  const db = new Database(':memory:'); databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  store.transaction(() => {
    db.prepare("INSERT INTO cowork_sessions VALUES('task','Task',1,1,'idle',NULL,NULL)").run();
    store.assignNew('task', { userId: 'owner', scopeKey: 'personal' }, 'local_create');
  });
  return { db, store };
}
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

describe('target-scoped control facts', () => {
  test('encodes fork titles in both summaries and resyncs existing forks once', () => {
    const { db, store } = fixture();
    db.exec('ALTER TABLE cowork_sessions ADD COLUMN parent_session_id TEXT');
    const summaries = () => {
      store.project('task');
      return [availabilityControlSnapshot(store, 'task').records[0].payload.session,
        store.pending('task').filter(event => event.eventType === 'session.upsert').at(-1)!.payload.session];
    };
    store.transaction(() => db.exec("UPDATE cowork_sessions SET parent_session_id='private-parent'"));
    const version = BigInt(store.controlVersion('task'));
    const owner = { userId: 'owner', scopeKey: 'personal' };
    store.setProjectionIdentity('test', owner, 'device');
    store.setProjectionIdentity('test', owner, 'device');
    expect(BigInt(store.controlVersion('task'))).toBe(version + 1n);
    for (const summary of summaries()) {
      expect(summary.title).toBe(SessionTitlePrefix.Fork + 'Task');
      expect(summary.isForked).toBeUndefined();
      expect(JSON.stringify(summary)).not.toContain('private-parent');
    }
    store.transaction(() => db.exec("UPDATE cowork_sessions SET parent_session_id=NULL, title='Task (1)'"));
    for (const summary of summaries()) expect(summary.title).toBe('Task (1)');
    for (const prefix of Object.values(SessionTitlePrefix)) {
      expect(syncedSessionTitle(prefix + 'text', false)).toBe(SessionTitlePrefix.Literal + prefix + 'text');
    }
    expect(syncedSessionTitle('a'.repeat(125) + '🦞', true)).toBe(SessionTitlePrefix.Fork + 'a'.repeat(125));
  });

  test('bounds the escaped preview for expert session snapshots and preserves sealed and legacy facts', () => {
    const { db, store } = fixture();
    // A protocol-valid error at the 1000-byte desktop limit expands to 6000 bytes as JSON.
    store.put('run:task', { runId: 'run', status: 'failed', statusVersion: '1', startedAt: null, finishedAt: null,
      error: { code: 1, reason: 'FAILED', message: '\u0001'.repeat(1000), retryable: false, retryAfterMs: null, reasonDetail: null } });
    const text = '\u0002🦞'.repeat(1024);
    store.transaction(() => db.prepare("INSERT INTO cowork_messages VALUES('m','task','user',?,NULL,1,1)").run(text));
    let icon: string | null = null;
    store.setAgentSummaryResolver(() => ({ agentId: 'preset', name: 'Expert', kind: 'owned', version: '1',
      state: RemoteAgentState.Available, icon }));
    const getControl = () => availabilityControlSnapshot(store, 'task').records[0].payload.session;
    const getHistory = () => {
      store.project('task');
      return store.pending('task').filter(event => event.eventType === 'session.upsert').at(-1)!.payload.session;
    };
    const bytes = (summary: Record<string, unknown>) => Buffer.byteLength(JSON.stringify({ ...summary, deviceId: 'd'.repeat(64) }));
    const oldControl = getControl(), oldHistory = getHistory();
    expect(bytes(oldHistory)).toBeGreaterThan(8192);
    for (const expertIcon of [RemoteExpertAvatar.Default, RemoteExpertAvatar.UrlPrefix + 'a'.repeat(64)]) {
      icon = expertIcon;
      const histories = [getControl(), getHistory()];
      for (const [index, old] of [oldControl, oldHistory].entries()) {
        const current = histories[index];
        expect(bytes(current)).toBeLessThanOrEqual(8192);
        expect(current.preview.length).toBeLessThan(old.preview.length);
        expect(text.startsWith(current.preview)).toBe(true);
        expect(/[\uD800-\uDBFF]$/u.test(current.preview)).toBe(false);
        expect({ ...current, preview: '', agent: null }).toEqual({ ...old, preview: '', agent: null });
        expect(current.agent.icon).toBe(expertIcon);
      }
    }
    expect(store.pending('task').filter(event => event.eventType === 'session.upsert')[0].payload.session).toEqual(oldHistory);
  });

  test('ignores valid foreign runs and decisions before checking required current evidence', () => {
    const { store } = fixture();
    store.put('syncTargetHistory:task', { targetId: 'target-a', runIds: ['foreign-run'] });
    store.put('approval:task:foreign-approval', { approvalId: 'foreign-approval', runId: 'foreign-run', status: 'expired', approvalVersion: '2' });
    const snapshot = availabilityControlSnapshot(store, 'task', ['foreign-run'], true, { approvalIds: ['foreign-approval'] }, { incremental: true });
    expect(snapshot.records.map(record => record.eventType)).toEqual(['session.upsert']);
    expect(() => availabilityControlSnapshot(store, 'task', ['missing-current-run'], false, {}, { incremental: true }))
      .toThrow('REMOTE_CONTROL_CORE_RUN_MISSING');
    expect(() => availabilityControlSnapshot(store, 'task', [], false, { approvalIds: ['missing-current-approval'] }, { incremental: true }))
      .toThrow('REMOTE_CONTROL_DECISION_EVIDENCE_MISSING');
  });

  test('reconciles a deleted message from durable source after another target consumed pending', () => {
    const { db, store } = fixture();
    db.prepare("INSERT INTO remote_live_revisions VALUES('task','deleted-message',7,1)").run();
    db.prepare("DELETE FROM remote_control_pending WHERE session_id='task'").run();
    const snapshot = availabilityControlSnapshot(store, 'task', [], false, { deletedMessageIds: ['deleted-message'] }, { incremental: true });
    expect(snapshot.records).toContainEqual({ eventType: 'message.deleted', payload: { messageId: 'deleted-message', sourceObjectRevision: '7' } });
  });

  test('includes every required deletion even when sixteen pending IDs sort before it', () => {
    const { db, store } = fixture();
    const pending = Array.from({ length: 16 }, (_, index) => `a-${String(index).padStart(2, '0')}`);
    const required = Array.from({ length: 4 }, (_, index) => `z-${index}`);
    for (const id of [...pending, ...required]) db.prepare("INSERT INTO remote_live_revisions VALUES('task',?,7,1)").run(id);
    for (const id of pending) db.prepare("INSERT INTO remote_control_pending VALUES('task',?,1)").run(`message.deleted:${id}`);
    const snapshot = availabilityControlSnapshot(store, 'task', [], true, { deletedMessageIds: required }, { incremental: true });
    expect(snapshot.records.filter(record => record.eventType === 'message.deleted').map(record => record.payload.messageId)).toEqual([...pending, ...required]);
    expect(() => availabilityControlSnapshot(store, 'task', [], true, { deletedMessageIds: ['missing'] }, { incremental: true }))
      .toThrow('REMOTE_CONTROL_DELETION_EVIDENCE_MISSING');
  });

  test('prioritizes required history deletions within its budget and distinguishes overflow from missing evidence', () => {
    const { db, store } = fixture();
    const pending = Array.from({ length: 24 }, (_, index) => `a-${String(index).padStart(2, '0')}`);
    const required = Array.from({ length: 4 }, (_, index) => `z-${index}`);
    for (const id of [...pending, ...required]) db.prepare("INSERT INTO remote_live_revisions VALUES('task',?,7,1)").run(id);
    for (const id of pending) db.prepare("INSERT INTO remote_control_pending VALUES('task',?,1)").run(`message.deleted:${id}`);
    const snapshot = availabilityControlSnapshot(store, 'task', [], true, { deletedMessageIds: required });
    const ids = snapshot.records.filter(record => record.eventType === 'message.deleted').map(record => record.payload.messageId);
    expect(ids).toHaveLength(24); expect(required.every(id => ids.includes(id))).toBe(true);
    expect(() => availabilityControlSnapshot(store, 'task', [], true, { deletedMessageIds: [...pending, required[0]] }))
      .toThrow('REMOTE_CONTROL_CHECKPOINT_BUDGET');
    expect(() => availabilityControlSnapshot(store, 'task', [], true, { deletedMessageIds: ['missing'] }))
      .toThrow('REMOTE_CONTROL_DELETION_EVIDENCE_MISSING');
  });

  test('bounds non-paged bootstrap tombstones, large local syncTargetHistory, and oversized resolved approvals without failing checkpoint budget', () => {
    const { db, store } = fixture();
    // Large local-only syncTargetHistory (>32 KiB) must not fail control snapshots.
    const foreignRuns = Array.from({ length: 1200 }, (_, i) => `foreign-run-${String(i).padStart(4, '0')}-${'a'.repeat(16)}`);
    store.put('syncTargetHistory:task', { targetId: 'old', runIds: foreignRuns });
    // Large already-resolved historical approval (>32 KiB) must not be selected into bootstrap.
    store.put('approval:task:old-big', { approvalId: 'old-big', runId: 'r1', status: 'approved', summary: 'x'.repeat(40000) });
    // 80 deleted tombstones on non-paged bootstrap should fill the 63 remaining slots (plus session.upsert = 64) cleanly.
    for (let i = 0; i < 80; i++) db.prepare("INSERT INTO remote_live_revisions VALUES('task',?,2,1)").run(`del-${String(i).padStart(3, '0')}`);
    const snapshot = availabilityControlSnapshot(store, 'task', [], false, { deletedMessageIds: ['del-079'] }, { paged: false });
    expect(snapshot.records).toHaveLength(64);
    const deletedIds = snapshot.records.filter(record => record.eventType === 'message.deleted').map(record => record.payload.messageId);
    expect(deletedIds).toHaveLength(63);
    expect(deletedIds).toContain('del-079');
  });
});


describe('reply model tier dependency revisions', () => {
  const revision = (db: Database.Database, id: string) => (db.prepare('SELECT revision FROM remote_live_revisions WHERE object_id=?').get(id) as { revision: number }).revision;
  function turns() {
    const f = fixture();
    const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,? ,?,'Text',?,1,?)");
    insert.run('u1', 'task', 'user', JSON.stringify({ remoteRunId: 'first' }), 1);
    insert.run('a1', 'task', 'assistant', JSON.stringify({ remoteRunId: 'first', model: 'actual' }), 2);
    insert.run('a1b', 'task', 'assistant', JSON.stringify({ remoteRunId: 'first', model: 'actual' }), 3);
    insert.run('u2', 'task', 'user', '{}', 4);
    insert.run('a2', 'task', 'assistant', '{}', 5);
    insert.run('other', 'other-session', 'assistant', '{}', 2);
    return f;
  }
  test('versions only dependent assistants when user model provenance changes, not when text or billing changes', () => {
    const { db } = turns();
    const original = db.prepare('SELECT id,metadata FROM cowork_messages ORDER BY id').all();
    const before = ['a1', 'a1b', 'a2', 'other'].map(id => revision(db, id));
    db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='u1'").run(JSON.stringify({ remoteRunId: 'first', modelPresetId: 'balanced' }));
    expect(['a1', 'a1b', 'a2', 'other'].map(id => revision(db, id))).toEqual([before[0] + 1, before[1] + 1, before[2], before[3]]);
    const after = revision(db, 'a1');
    db.prepare("UPDATE cowork_messages SET content='Updated',metadata=? WHERE id='u1'").run(JSON.stringify({ remoteRunId: 'first', modelPresetId: 'balanced', model: 'unused-selection', resolvedModelId: 'unused-resolved', turnUsage: { credits: 10 } }));
    expect(revision(db, 'a1')).toBe(after);
    expect(db.prepare("SELECT id,metadata FROM cowork_messages WHERE type='assistant' ORDER BY id").all()).toEqual(original.filter(row => (row as { id: string }).id.startsWith('a') || (row as { id: string }).id === 'other'));
  });
  test('rechecks only the newly bounded turn after a user insert or deletion', () => {
    const { db } = turns(); const first = revision(db, 'a1'), second = revision(db, 'a2');
    db.prepare("INSERT INTO cowork_messages VALUES('split','task','user','Text','{}',1,2)").run();
    expect(revision(db, 'a1')).toBe(first); expect(revision(db, 'a1b')).toBe(first + 1); expect(revision(db, 'a2')).toBe(second);
    db.prepare("DELETE FROM cowork_messages WHERE id='split'").run();
    expect(revision(db, 'a1b')).toBe(first + 2); expect(revision(db, 'a2')).toBe(second);
  });
  test('rolls back dependency revisions with the user metadata transaction', () => {
    const { db } = turns(), before = revision(db, 'a1');
    expect(() => db.transaction(() => {
      db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='u1'").run(JSON.stringify({ remoteRunId: 'first', modelPresetId: 'balanced' }));
      throw new Error('rollback');
    })()).toThrow('rollback');
    expect(revision(db, 'a1')).toBe(before);
  });
});

test('control snapshots expose inherited and explicit permissions only after negotiation', () => {
  const { db, store } = fixture();
  db.exec('ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT');
  store.setPermissionDefault(DshPermissionPreset.WorkspaceWrite);
  const read = () => availabilityControlSnapshot(store, 'task').records[0].payload.session.permissionPreset;
  expect(read()).toBeUndefined();
  store.setPermissionProjectionSupported(true);
  expect(read()).toBe(DshPermissionPreset.WorkspaceWrite);
  store.transaction(() => db.prepare('UPDATE cowork_sessions SET permission_preset=?').run(DshPermissionPreset.ReadOnly));
  expect(read()).toBe(DshPermissionPreset.ReadOnly);
});

test('negotiation refreshes idle control snapshots once and defaults only affect inherited sessions', () => {
  const { db, store } = fixture();
  db.exec('ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT');
  const owner = { userId: 'owner', scopeKey: 'personal' };
  store.setProjectionIdentity('test', owner, 'device');
  store.setPermissionDefault(DshPermissionPreset.WorkspaceWrite);
  const revision = () => db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='task'").pluck().get() as number;
  const before = revision();
  store.setPermissionProjectionSupported(true);
  expect(revision()).toBeGreaterThan(before);
  const enabled = revision();
  store.setPermissionProjectionSupported(true);
  expect(revision()).toBe(enabled);
  const version = store.controlVersion('task');
  store.setPermissionDefault(DshPermissionPreset.ReadOnly);
  expect(store.controlVersion('task')).not.toBe(version);
  store.transaction(() => db.prepare('UPDATE cowork_sessions SET permission_preset=?').run(DshPermissionPreset.ReadOnly));
  const explicitVersion = store.controlVersion('task');
  store.setPermissionDefault(DshPermissionPreset.FullAccess);
  expect(store.controlVersion('task')).toBe(explicitVersion);
  const restarted = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  restarted.setProjectionIdentity('test', owner, 'device');
  restarted.setPermissionDefault(DshPermissionPreset.FullAccess);
  const stable = revision();
  restarted.setPermissionProjectionSupported(true);
  expect(revision()).toBe(stable);
  restarted.setPermissionProjectionSupported(false);
  expect(revision()).toBeGreaterThan(stable);
  expect(availabilityControlSnapshot(restarted, 'task').records[0].payload.session.permissionPreset).toBeUndefined();
});

test('moves messages with the old tombstone and versions both sides of a tool reassignment', () => {
  const { db } = fixture();
  db.exec(`INSERT INTO cowork_messages VALUES('old','task','tool_use','Text','{"toolUseId":"a"}',1,1);
    UPDATE cowork_messages SET id='new',session_id='another',metadata='{"toolUseId":"b"}';`);
  expect(db.prepare('SELECT * FROM remote_live_tools ORDER BY tool_id').all()).toEqual([
    { session_id: 'task', tool_id: 'a', revision: 2 }, { session_id: 'another', tool_id: 'b', revision: 1 },
  ]);
  expect(db.prepare("SELECT deleted,revision FROM remote_live_revisions WHERE object_id='old'").get()).toEqual({ deleted: 1, revision: 2 });
  expect(db.prepare("SELECT object_key FROM remote_control_pending WHERE session_id='task'").pluck().get()).toBe('message.deleted:old');
  db.exec(`UPDATE cowork_messages SET type='assistant',metadata=NULL;`);
  expect(db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='b'").pluck().get()).toBe(2);
});

test('versions run and command dependents while retaining broad fallback for unknown attribution', () => {
  const { db, store } = fixture();
  db.exec(`INSERT INTO cowork_messages VALUES('a','task','assistant','Text','{"remoteRunId":"one"}',1,1),
    ('b','task','assistant','Text','{"remoteRunId":"two"}',1,2),
    ('c','task','user','Text','{"remoteCommandId":"cmd"}',1,3),('d','task','assistant','Text','{',1,4);`);
  const versions = () => db.prepare('SELECT revision FROM remote_live_revisions ORDER BY object_id').pluck().all();
  db.exec("INSERT INTO local_execution_origin VALUES('task','one','desktop','owner','{}')");
  expect(versions()).toEqual([2, 1, 1, 2]);
  store.put('runPublished:one', true);
  expect(versions()).toEqual([3, 1, 1, 3]);
  store.put('inbox:target:cmd', { targetId: 'target', localSessionId: 'task', command: { commandId: 'cmd' } });
  expect(versions()).toEqual([3, 1, 2, 4]);
  store.put('syncTargetHistory:task', { targetId: 'target', runIds: ['two'] });
  expect(versions()).toEqual([4, 2, 3, 5]);
});
