import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RemoteRunStatus } from '../../shared/remote/constants';
import { filterOwnedInstances } from './automationOwnership';
import { payloadHash, stableJson } from './canonical';
import { createRemoteDatabaseFence, loadRemoteIdentity } from './installationIdentity';
import { RemoteStore } from './remoteStore';

const owner = { userId: '10001', scopeKey: 'personal' };
const other = { userId: '10002', scopeKey: 'personal' };
const databases: Database.Database[] = [];
const directories: string[] = [];
function fixture(filename = ':memory:', withArtifacts = false, deferredProjection = false): RemoteStore {
  const db = new Database(filename); databases.push(db);
  db.exec(`CREATE TABLE IF NOT EXISTS cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE IF NOT EXISTS cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  if (withArtifacts) db.exec(`CREATE TABLE library_local_artifacts(id TEXT PRIMARY KEY,file_name TEXT,extension TEXT,size_bytes INTEGER,availability TEXT,file_path TEXT,path_key TEXT);
    CREATE TABLE library_artifact_sessions(artifact_id TEXT,session_id TEXT,last_message_id TEXT);`);
  return new RemoteStore(db, { deferredProjection });
}
function create(store: RemoteStore, id: string, owned = true): void {
  store.transaction(() => {
    store.db.prepare("INSERT INTO cowork_sessions VALUES (?,?,1,1,'idle')").run(id, id);
    if (owned) store.assignNew(id, owner, 'local_create');
  });
}
function message(store: RemoteStore, content: string): void {
  store.transaction(() => store.db.prepare("INSERT INTO cowork_messages VALUES ('m','s','assistant',?,null,2,1)").run(content));
}
afterEach(() => { for (const db of databases.splice(0)) if (db.open) db.close(); for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe('durable ownership and synchronization', () => {
  it('temporarily prioritizes a committed mobile create for its owner without changing decision priority', () => {
    const store = fixture();
    const prepare = (id: string) => {
      store.db.prepare("INSERT INTO cowork_sessions VALUES (?,?,1,1,'idle')").run(id, id);
      store.assignNew(id, owner, 'remote_command');
    };
    store.transaction(() => prepare('mobile'));
    expect(() => store.transaction(() => { prepare('rolled-back'); throw new Error('rollback'); })).toThrow('rollback');
    expect(store.interactivePrioritySessionIds(owner)).toEqual(['mobile']);
    expect(store.interactivePrioritySessionIds(other)).toEqual([]);
    expect(store.decisionPrioritySessionIds(owner)).toEqual([]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try { expect(store.interactivePrioritySessionIds(owner)).toEqual([]); } finally { clock.mockRestore(); }
  });
  it('finds a newly unfrozen mobile task while the background cursor is on a later page', () => {
    const store = fixture(':memory:', false, true);
    store.setEnabledOwner(owner);
    for (let i = 0; i < 70; i++) create(store, 'backlog-' + i);
    store.transaction(() => {
      store.db.prepare("INSERT INTO cowork_sessions VALUES ('mobile','Mobile',1,1,'idle')").run();
      store.assignNew('mobile', owner, 'remote_command');
    });
    store.refreshProjectionHints();
    store.freezeMigration('mobile');
    expect(store.nextProjectionWork()?.sessionId).not.toBe('mobile');
    store.unfreezeMigration('mobile');
    expect(store.nextProjectionWork()?.sessionId).toBe('mobile');
  });
  it('reads core remote identity without decoding damaged history or exposing its watermarks', () => {
    const store = fixture(); create(store, 's');
    store.db.prepare("INSERT INTO remote_projection VALUES ('s','bad','hash',1,'{')").run();
    store.db.prepare("INSERT INTO remote_outbox VALUES ('s',1,'{')").run();
    const binding = store.controlBinding('s')!;
    expect(binding.session_id).toBe(store.sync('s')!.session_id);
    expect(binding).not.toHaveProperty('source_seq'); expect(binding).not.toHaveProperty('ack_seq');
    expect(store.controlBindings(owner)).toEqual([binding]);
    expect(store.controlBindings(other)).toEqual([]);
    expect(store.isIndependentControlReady('s')).toBe(false);
    store.setIndependentControlReady(id => id === 's'); expect(store.isIndependentControlReady('s')).toBe(true);
    store.setIndependentControlReady(() => { throw new Error('control ledger unavailable'); });
    expect(store.isIndependentControlReady('s')).toBe(false);
  });
  it('pages core bindings fairly while allowing a bounded recent-task priority view', () => {
    const store = fixture(); create(store,'a'); create(store,'b'); create(store,'c');
    store.transaction(() => store.db.prepare("UPDATE cowork_sessions SET updated_at=3 WHERE id='c'").run());
    expect(store.controlBindings(owner,1,1).map(row => row.local_id)).toEqual(['b']);
    expect(store.controlBindings(owner,1,0,'recent').map(row => row.local_id)).toEqual(['c']);
    expect(store.controlBindings(other,32,0,'recent')).toEqual([]);
  });
  it('records ownership while remote is off and never adopts unowned history', () => {
    const store = fixture(); create(store, 'legacy', false); create(store, 's');
    store.setEnabledOwner(owner);
    store.transaction(() => store.db.prepare("UPDATE cowork_sessions SET title='continued' WHERE id='legacy'").run());
    expect(store.owner('legacy')).toBeNull(); expect(store.owner('s')).toEqual(owner);
    expect(store.sessions(owner).map(s => s.local_id)).toEqual(['s']);
  });
  it('rolls back creation and owner together', () => {
    const store = fixture();
    expect(() => store.transaction(() => { create(store, 's'); throw new Error('fail'); })).toThrow('fail');
    expect(store.owner('s')).toBeNull(); expect(store.sync('s')).toBeNull();
  });
  it('rejects cross-account controls and separates enterprise ownership', () => {
    const store = fixture(); create(store, 's');
    expect(() => store.assertActor('s', other)).toThrow();
    expect(() => store.assertActor('s', { ...owner, scopeKey: 'enterprise:1' })).toThrow();
    expect(() => store.assertActor('s', owner)).not.toThrow();
  });
  it('quarantines writes made by an unsupported old binary', () => {
    const store = fixture(); create(store, 's');
    store.db.prepare("UPDATE cowork_sessions SET title='old writer' WHERE id='s'").run();
    expect(store.owner('s')).toBeNull(); expect(() => store.assertActor('s', owner)).toThrow();
  });
  it('keeps assigned outbox payloads immutable and increments replacement revision', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); message(store, 'one');
    const before = store.pending('s').find(e => e.eventType === 'message.upsert')!;
    store.transaction(() => store.db.prepare("UPDATE cowork_messages SET content='two' WHERE id='m'").run());
    const messages = store.pending('s').filter(e => e.eventType === 'message.upsert');
    expect(messages[0]).toEqual(before); expect(messages[1].payload.message.revision).toBe('2');
    expect(messages[0].payload.message.blocks[0].text).toBe('one');
  });
  it('drops raw tool input, thinking and oversized complete content', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); message(store, '<thinking>private</thinking>public');
    expect(JSON.stringify(store.snapshot('s'))).not.toContain('private');
    store.transaction(() => store.db.prepare("UPDATE cowork_messages SET content=? WHERE id='m'").run('x'.repeat(600000)));
    const m = store.snapshot('s').records.find(r => r.eventType === 'message.upsert')!.payload.message;
    expect(m.contentState).toBe('desktop_only'); expect(m.blocks).toEqual([]);
  });
  it('validates ACK identity and sequence before deleting durable outbox', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); message(store, 'hello');
    const remoteId = store.sync('s')!.session_id; store.bindRemote('s', remoteId, 'desktop');
    const count = store.pending('s').length;
    expect(() => store.acknowledge('s', 'wrong', remoteId, '1', '1')).toThrow();
    expect(() => store.acknowledge('s', 'desktop', remoteId, '999', '999')).toThrow();
    expect(store.pending('s')).toHaveLength(count);
    const seq = String(store.sync('s')!.source_seq); store.acknowledge('s', 'desktop', remoteId, seq, '10', true);
    expect(store.pending('s')).toEqual([]); expect(store.sync('s')!.needs_snapshot).toBe(0);
  });
  it('preserves uncertain runs across restart and uses synchronous FULL persistence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-test-')); directories.push(dir);
    const file = path.join(dir, 'db.sqlite'); const store = fixture(file); create(store, 's');
    const run = store.beginRun('s'); store.put('inbox:one', { state: 'executing', runId: run.runId });
    expect(store.db.pragma('synchronous', { simple: true })).toBe(2); store.db.close();
    const reopened = fixture(file); expect(reopened.run('s')!.runId).toBe(run.runId); expect(reopened.run('s')!.status).toBe('reconciling');
    expect(reopened.get('inbox:one')).toEqual({ state: 'executing', runId: run.runId });
  });
  it('quarantines restored checkpoints and removes inherited execution/source bindings', () => {
    const store = fixture(); create(store, 's'); store.bindSource('cron:job', owner);
    store.validateDatabaseInstance('instance', 0); store.put('inbox:c', { state: 'prepared' });
    store.validateDatabaseInstance('instance', 3);
    expect(store.owner('s')).toBeNull(); expect(store.get('inbox:c')).toBeNull(); expect(store.sourceOwner('cron:job')).toBeNull();
  });
  it('excludes real isThinking metadata from both preview and messages, tombstoning later reclassification', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); message(store, 'bare private reasoning');
    store.transaction(() => store.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='m'").run(JSON.stringify({ isThinking: true })));
    const snapshot = store.snapshot('s');
    expect(JSON.stringify(snapshot)).not.toContain('bare private reasoning');
    expect(snapshot.records.some(r => r.eventType === 'message.deleted' && r.payload.messageId === 'm')).toBe(true);
  });
  it('retains all historical runs when several local rounds finish before remote is enabled', () => {
    const store = fixture(); create(store, 's');
    const first = store.beginRun('s'); store.updateRun('s', 'succeeded');
    const second = store.beginRun('s'); store.updateRun('s', 'failed', 'Task failed');
    store.setEnabledOwner(owner);
    const records = store.snapshot('s').records.filter(r => r.eventType === 'run.updated');
    expect(new Set(records.map(r => r.payload.run.runId))).toEqual(new Set([first.runId, second.runId]));
    const error = records.find(r => r.payload.run.runId === second.runId)!.payload.run.error;
    expect(typeof error.code).toBe('number'); expect(Object.keys(error)).toHaveLength(6);
  });
  it('never publishes a remotely reserved run until execution is dispatched', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's');
    const run = store.beginRun('s', 'server-run', 'command');
    expect(store.snapshot('s').records.filter(r => r.eventType === 'run.updated')).toEqual([]);
    store.markRunDispatched('s');
    expect(store.snapshot('s').records.find(r => r.eventType === 'run.updated')!.payload.run.runId).toBe(run.runId);
  });
  it('captures deletion as a tombstone-only import and preserves newer snapshot requests on ACK', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); message(store, 'body');
    const before = store.snapshot('s'); const mapping = store.sync('s')!; store.bindRemote('s', mapping.session_id, 'desktop');
    store.transaction(() => store.db.prepare("DELETE FROM cowork_sessions WHERE id='s'").run());
    const deleted = store.snapshot('s'); expect(deleted.records).toHaveLength(1); expect(deleted.records[0].eventType).toBe('session.deleted');
    store.acknowledge('s', 'desktop', mapping.session_id, before.baseSourceSeq, '1', true, before.snapshotEpoch);
    expect(store.sync('s')!.needs_snapshot).toBe(1);
  });
  it('publishes only related artifact metadata and observes catalog changes without file access', () => {
    const store = fixture(':memory:', true); store.setEnabledOwner(owner); create(store, 's'); message(store, 'Result');
    store.db.prepare("INSERT INTO library_local_artifacts VALUES ('a','report.pdf','.pdf',42,'available','/secret/path','secret-key')").run();
    store.db.prepare("INSERT INTO library_artifact_sessions VALUES ('a','s','m')").run();
    store.transaction(() => undefined);
    let snapshot = store.snapshot('s'); let item = snapshot.records.find(r => r.eventType === 'message.upsert')!.payload.message;
    expect(item.blocks[1]).toEqual({ type: 'artifact', artifactId: 'a', name: 'report.pdf', mimeType: 'application/pdf', sizeBytes: '42', availability: 'desktop_only' });
    expect(JSON.stringify(snapshot)).not.toContain('/secret/path'); expect(JSON.stringify(snapshot)).not.toContain('secret-key');
    store.db.prepare("UPDATE library_local_artifacts SET availability='missing' WHERE id='a'").run(); store.transaction(() => undefined);
    snapshot = store.snapshot('s'); item = snapshot.records.find(r => r.eventType === 'message.upsert')!.payload.message;
    expect(item.blocks[1].availability).toBe('missing');
  });
  it.each([false, true])('omits code output cards from the library fallback (files=%s)', files => {
    const store = fixture(':memory:', true); store.setEnabledOwner(owner); store.setFileProjectionSupported(files);
    create(store, 's'); message(store, 'Word document is ready');
    store.transaction(() => {
      for (const [id, name, extension] of [['script', 'make_docx.js', '.js'], ['document', '工作简报.docx', '.docx']]) {
        store.db.prepare("INSERT INTO library_local_artifacts VALUES (?,?,?,42,'available',?,?)")
          .run(id, name, extension, `/private/${name}`, id);
        store.db.prepare("INSERT INTO library_artifact_sessions VALUES (?,'s','m')").run(id);
      }
    });
    const projected = store.snapshot('s').records.find(row => row.eventType === 'message.upsert')!.payload.message;
    expect(projected.blocks.filter((block: any) => block.type === 'artifact')).toEqual([
      expect.objectContaining({ artifactId: 'document', name: '工作简报.docx', availability: 'desktop_only' }),
    ]);
    expect(store.db.prepare('SELECT COUNT(*) AS count FROM library_local_artifacts').get()).toEqual({ count: 2 });
  });
  it('filters only mismatched IM instances', () => {
    const store = fixture(); store.bindSource('im:nim:a', owner);
    expect(filterOwnedInstances([{ instanceId: 'a' }, { instanceId: 'unowned' }], 'nim', store, other)).toEqual([{ instanceId: 'unowned' }]);
  });
});

describe('canonical hashes and installation identity', () => {
  it('uses the shared UTF-8 golden canonical form', () => {
    const value = { b: '中文', a: ['1', { z: true, a: null }] };
    expect(stableJson(value)).toBe('{"a":["1",{"a":null,"z":true}],"b":"中文"}');
    expect(payloadHash(value)).toBe('7eaeb5e471966f6be4cc5d06226663f1a5f9d1bf9d791ce9f5d90e3cfa0c3086');
    expect(() => stableJson({ value: Infinity })).toThrow();
  });
  it('keeps profile credentials stable outside migrated data and advances the fence', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-identity-')); directories.push(dir); const profile = path.join(dir, 'profile'); fs.mkdirSync(profile);
    const cipher = { isEncryptionAvailable: () => true, encryptString: (v: string) => Buffer.from(v), decryptString: (v: Buffer) => v.toString() };
    const first = loadRemoteIdentity(dir, profile, cipher); expect(loadRemoteIdentity(dir, profile, cipher)).toEqual(first);
    const fence = createRemoteDatabaseFence(dir, profile, cipher, first); expect(fence.checkpoint).toBe(0); expect(fence.advance()).toBe(1);
    expect(createRemoteDatabaseFence(dir, profile, cipher, first).checkpoint).toBe(1);
    expect(() => loadRemoteIdentity(dir, profile, { ...cipher, isEncryptionAvailable: () => false })).toThrow();
  });
});

describe('approval projection compatibility', () => {
  function approval(overrides: Record<string, any> = {}): any {
    return { approvalId: 'approval', runId: 'run', approvalVersion: '1', title: 'Execute', summary: 'Public action',
      operationDigest: 'digest', remoteAllowed: true, requiresLocalAction: false, expiresAt: new Date(Date.now() + 60000).toISOString(),
      status: 'pending', resolvedAt: null, resolution: { phase: 'idle', source: null, confirmedDecision: null, confirmedAt: null }, ...overrides };
  }
  it('scans and selects a pending first snapshot ahead of older revisions until its last decision closes', () => {
    const store = fixture(':memory:', false, true);
    store.setEnabledOwner(owner);
    const id = 'waiting';
    for (let i = 0; i < 140; i++) create(store, 'history-' + i);
    create(store, id);
    store.bindRemote(id, 'remote-waiting', 'desktop');
    store.requireSnapshot(id);
    store.beginRun(id, 'run');
    store.updateApproval(id, approval({ expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    store.updateLocalApprovalBlocker(id, 'local', 'run', true);
    // Exercise pre-binding records alongside an unrelated malformed approval.
    store.db.prepare('DELETE FROM remote_decision_bindings WHERE key=?').run('localApprovalBlocker:waiting:local');
    store.db.prepare('INSERT INTO remote_state VALUES(?,?)').run('approval:other:broken', '{');
    store.db.prepare('UPDATE remote_session_revisions SET dirty_at=1 WHERE session_id<>?').run(id);

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(now + 61_000);
      expect(store.decisionPrioritySessionIds(owner)).toEqual([id]);
      store.refreshProjectionHints();
      expect(store.db.prepare('SELECT count(*) AS n FROM remote_projection_scan').get()).toEqual({ n: 128 });
      expect(store.db.prepare('SELECT session_id FROM remote_projection_scan WHERE session_id=?').get(id)).toBeTruthy();
      expect(store.nextProjectionWork()?.sessionId).toBe(id);

      store.updateApproval(id, approval({ approvalVersion: '2', status: 'cancelled' }));
      clock.mockReturnValue(now + 122_000);
      expect(store.decisionPrioritySessionIds(owner)).toEqual([id]);
      store.updateLocalApprovalBlocker(id, 'local', 'run', false);
      clock.mockReturnValue(now + 183_000);
      expect(store.decisionPrioritySessionIds(owner)).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  it('restores first-snapshot priority only for current pending approvals of the same owner', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-approval-priority-'));
    directories.push(directory);
    const filename = path.join(directory, 'core.sqlite');
    const original = fixture(filename);
    original.setEnabledOwner(owner);
    for (const id of ['waiting', 'acknowledged', 'finished']) {
      create(original, id);
      original.bindRemote(id, original.sync(id)!.session_id, 'desktop');
      original.requireSnapshot(id);
      original.beginRun(id, 'run-' + id);
      original.updateApproval(id, approval({ runId: 'run-' + id }));
    }
    const snapshot = original.snapshot('acknowledged');
    original.acknowledge('acknowledged', 'desktop', original.sync('acknowledged')!.session_id,
      snapshot.baseSourceSeq, '1', true, snapshot.snapshotEpoch);
    original.updateRun('finished', 'cancelled');
    original.db.close();

    const reopened = fixture(filename);
    reopened.setEnabledOwner(owner);
    expect(reopened.decisionPrioritySessionIds(owner)).toEqual(['waiting']);
    expect(reopened.decisionPrioritySessionIds(other)).toEqual([]);
  });

  it('omits extended fields and remote execution for legacy servers, leaving assigned events immutable', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); store.beginRun('s', 'run');
    store.updateApproval('s', approval({ pendingDecision: 'approved' }));
    const original = store.pending('s').find(event => event.eventType === 'approval.updated')!;
    expect(original.payload.approval.resolution).toBeUndefined();
    expect(original.payload.approval.pendingDecision).toBeUndefined();
    expect(original.payload.approval.remoteAllowed).toBe(false);
    store.setApprovalProjectionSupported(true);
    store.updateApproval('s', approval({ approvalVersion: '2' }));
    const events = store.pending('s').filter(event => event.eventType === 'approval.updated');
    expect(events[0]).toEqual(original);
    expect(events[1].payload.approval).toMatchObject({ approvalVersion: '2', remoteAllowed: true, resolution: { phase: 'idle' } });
  });
  it('keeps newer and closed approvals monotonic while retaining late confirmed history', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); store.beginRun('s', 'run');
    const resolvedAt = new Date().toISOString();
    store.updateApproval('s', approval({ approvalVersion: '2', status: 'cancelled', remoteAllowed: false, resolvedAt,
      resolution: { phase: 'finished', source: 'system', confirmedDecision: null, confirmedAt: null } }));
    store.updateRun('s', 'cancelled');
    store.updateApproval('s', approval({ approvalVersion: '1' }));
    store.updateApproval('s', approval({ approvalVersion: '3' }));
    expect(store.get<any>('approval:s:approval')?.status).toBe('cancelled');
    const before = store.run('s');
    store.updateApproval('s', approval({ approvalVersion: '3', status: 'cancelled', remoteAllowed: false, resolvedAt,
      resolution: { phase: 'finished', source: 'unknown', confirmedDecision: 'approve', confirmedAt: new Date().toISOString() } }));
    expect(store.get<any>('approval:s:approval')?.resolution.confirmedDecision).toBe('approve');
    expect(store.get<any>('approval:s:approval')?.resolvedAt).toBe(resolvedAt);
    expect(store.run('s')).toEqual(before);
  });
  it('does not let wall clock expiry overwrite a dispatched unknown decision', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); store.beginRun('s', 'run');
    store.updateApproval('s', approval({ remoteAllowed: false, resolution: { phase: 'unknown', source: 'mobile', confirmedDecision: null, confirmedAt: null } }));
    store.expireApprovals(Date.now() + 3600000);
    expect(store.get<any>('approval:s:approval')?.status).toBe('pending');
    expect(store.run('s')?.status).toBe('reconciling');
  });
});

it('sends exact approval closure before a published run terminal even when each event is a separate HTTP batch', () => {
  const store = fixture(); store.setEnabledOwner(owner); store.setApprovalProjectionSupported(true);
  create(store, 's'); store.beginRun('s', 'run');
  const approval = { approvalId: 'approval', runId: 'run', approvalVersion: '1', title: 'Execute', summary: 'Safe action',
    operationDigest: 'digest', remoteAllowed: true, requiresLocalAction: false, expiresAt: new Date(Date.now() + 60000).toISOString(),
    status: 'pending', resolvedAt: null, resolution: { phase: 'idle', source: null, confirmedDecision: null, confirmedAt: null } };
  store.updateApproval('s', approval);
  const initial = store.pending('s');
  const boundary = Number(initial.at(-1)!.sourceSeq);
  const resolvedAt = '2026-09-10T01:02:03.000Z';
  const closed = { ...approval, approvalVersion: '2', status: 'cancelled', remoteAllowed: false, resolvedAt,
    resolution: { phase: 'finished', source: 'system', confirmedDecision: null, confirmedAt: null } };
  store.transaction(() => { store.updateApproval('s', closed); store.updateRun('s', 'cancelled'); });
  const finishing = store.pending('s').filter(event => Number(event.sourceSeq) > boundary);
  const approvalAt = finishing.findIndex(event => event.eventType === 'approval.updated');
  const runAt = finishing.findIndex(event => event.eventType === 'run.updated');
  const summaryAt = finishing.findIndex(event => event.eventType === 'session.upsert');
  expect(approvalAt).toBeGreaterThanOrEqual(0); expect(approvalAt).toBeLessThan(runAt); expect(approvalAt).toBeLessThan(summaryAt);
  // Model the previous server's stronger per-event cancellation behavior. Splitting into
  // one-event batches must never create a server-clock resolvedAt competing with our v2.
  let serverApproval: any = null;
  let synthesized = 0;
  for (const event of [...initial, ...finishing]) {
    if (event.eventType === 'approval.updated') {
      const incoming = event.payload.approval;
      if (serverApproval?.approvalVersion === incoming.approvalVersion) expect(incoming).toEqual(serverApproval);
      serverApproval = incoming;
    } else if (event.eventType === 'run.updated' && event.payload.run.status === 'cancelled' && serverApproval?.status === 'pending') {
      synthesized++;
      serverApproval = { ...serverApproval, status: 'cancelled', approvalVersion: String(BigInt(serverApproval.approvalVersion) + 1n), resolvedAt: '2026-09-10T02:00:00.000Z' };
    }
  }
  expect(synthesized).toBe(0); expect(serverApproval).toEqual(closed);
});
it('does not retrofit resolution into an already published legacy approval at the same version', () => {
  const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); store.beginRun('s', 'run');
  const resolvedAt = new Date().toISOString();
  const closed = { approvalId: 'approval', runId: 'run', approvalVersion: '2', title: 'Execute', summary: 'Action', operationDigest: 'digest',
    remoteAllowed: false, requiresLocalAction: false, expiresAt: resolvedAt, status: 'cancelled', resolvedAt,
    resolution: { phase: 'finished', source: 'system', confirmedDecision: null, confirmedAt: null } };
  store.updateApproval('s', closed);
  const initial = store.pending('s').find(event => event.eventType === 'approval.updated')!;
  store.setApprovalProjectionSupported(true); store.snapshot('s');
  expect(store.pending('s').filter(event => event.eventType === 'approval.updated')).toEqual([initial]);
  store.updateApproval('s', { ...closed, approvalVersion: '3', resolution: { ...closed.resolution, source: 'unknown', confirmedDecision: 'approve', confirmedAt: resolvedAt } });
  const events = store.pending('s').filter(event => event.eventType === 'approval.updated');
  expect(events.at(-1)?.payload.approval).toMatchObject({ approvalVersion: '3', resolution: { confirmedDecision: 'approve' } });
});


describe('reply content v4 durable projection', () => {
  function enabled(): RemoteStore {
    const store = fixture(); store.setEnabledOwner(owner); store.setReplyProjectionSupported(true); create(store, 's'); return store;
  }
  function insert(store: RemoteStore, id: string, type: string, content: string, metadata: Record<string, unknown>, sequence: number): void {
    store.transaction(() => store.db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?, ?, 2, ?)').run(id, 's', type, content, JSON.stringify(metadata), sequence));
  }
  function projected(store: RemoteStore, id = 'm'): any {
    return store.snapshot('s').records.find(record => record.eventType === 'message.upsert' && record.payload.message.messageId === id)!.payload.message;
  }
  it('keeps full snapshots while publishing append deltas and immutable old events', () => {
    const store = enabled(); insert(store, 'm', 'assistant', '中', { isStreaming: true }, 1);
    const old = store.pending('s').find(event => event.eventType === 'message.upsert')!;
    store.transaction(() => store.db.prepare("UPDATE cowork_messages SET content='中文😀' WHERE id='m'").run());
    const delta = store.pending('s').find(event => event.eventType === 'message.delta')!;
    expect(delta.payload).toMatchObject({ messageId: 'm', baseRevision: '1', revision: '2', offsetBytes: '3', text: '文😀' });
    expect(projected(store).blocks[0].text).toBe('中文😀');
    expect(store.pending('s').find(event => event.eventId === old.eventId)).toEqual(old);
  });
  it('retains thinking/system messages and updates display order without changing legacy ordinal', () => {
    const store = enabled(); insert(store, 'm', 'assistant', 'answer', {}, 1);
    const old = projected(store);
    store.transaction(() => {
      store.db.prepare("UPDATE cowork_messages SET sequence=2 WHERE id='m'").run();
      store.db.prepare("INSERT INTO cowork_messages VALUES ('thinking','s','assistant','reason',?,1,1)").run(JSON.stringify({ isThinking: true }));
    });
    insert(store, 'notice', 'system', 'Compacting context', { kind: 'context_compaction', status: 'running' }, 3);
    expect(projected(store).ordinal).toBe(old.ordinal); expect(projected(store).displayOrdinal).toBe('2');
    expect(projected(store, 'thinking').blocks[0]).toMatchObject({ type: 'thinking', text: 'reason' });
    expect(projected(store, 'notice').blocks[0]).toMatchObject({ type: 'notice', text: 'Compacting context' });
  });
  it.each([false, true])('projects nested MCP tool IDs consistently with reply v4=%s', replyV4 => {
    const store = fixture(); store.setEnabledOwner(owner); store.setReplyProjectionSupported(replyV4); create(store, 's');
    const rawId = 'tool_search_code:call_00_h0rfOjThEYpTR05FyFD65133:lobster-browser-credentials__login_with_saved_credential:1';
    insert(store, 'call', 'tool_use', 'Using tool', { toolUseId: rawId, toolName: 'login_with_saved_credential' }, 1);
    insert(store, 'result', 'tool_result', 'Denied', { toolCallId: rawId, isError: true }, 2);
    const records = store.snapshot('s').records;
    const tools = records.filter(record => record.eventType === 'tool.upsert');
    expect(tools).toHaveLength(1);
    const tool = tools[0].payload.tool;
    expect(tool.toolCallId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(tool).toMatchObject({ status: 'failed' });
    for (const id of ['call', 'result']) {
      expect(projected(store, id).blocks[0].toolCallId).toBe(tool.toolCallId);
    }
    const before = store.db.prepare("SELECT metadata FROM cowork_messages WHERE id='call'").get() as { metadata: string };
    expect(JSON.parse(before.metadata).toolUseId).toBe(rawId);
    for (const event of store.pending('s')) {
      if (event.payload.tool) expect(event.payload.tool.toolCallId).toBe(tool.toolCallId);
      for (const block of event.payload.message?.blocks || []) if (block.toolCallId) expect(block.toolCallId).toBe(tool.toolCallId);
    }
    expect(store.snapshot('s').records.filter(record => record.eventType === 'tool.upsert')).toEqual(tools);
  });
  it('repairs cached invalid tool IDs using a snapshot without rewriting queued events', () => {
    const store = enabled(); const rawId = 'nested:credential:1';
    insert(store, 'call', 'tool_use', 'Using tool', { toolUseId: rawId, toolName: 'login_with_saved_credential' }, 1);
    const toolRecord = store.snapshot('s').records.find(record => record.eventType === 'tool.upsert')!;
    const invalidRecord = { ...toolRecord, payload: { tool: { ...toolRecord.payload.tool, toolCallId: rawId } } };
    store.db.prepare('INSERT INTO remote_projection VALUES (?,?,?,?,?)').run('s', `tool:${rawId}`, payloadHash(invalidRecord), 1, stableJson(invalidRecord));
    const sync = store.sync('s')!;
    const event = { ...invalidRecord, sourceSeq: String(sync.source_seq + 1), eventId: 'old-event' };
    store.db.prepare('INSERT INTO remote_outbox VALUES (?,?,?)').run('s', sync.source_seq + 1, stableJson(event));
    store.db.prepare('UPDATE remote_sync SET source_seq=source_seq+1,needs_snapshot=0 WHERE local_id=?').run('s');
    const snapshot = store.snapshot('s');
    expect(snapshot.records.filter(record => record.eventType === 'tool.upsert')).toEqual([toolRecord]);
    expect(store.sync('s')!.needs_snapshot).toBe(1);
    expect(store.get('snapshotReason:s')).toBe('tool_identity_changed');
    expect(store.pending('s').find(value => value.eventId === 'old-event')).toEqual(event);
  });
  it('repairs multiple legacy identities once after reopening an existing user database', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-upgrade-')); directories.push(dir);
    const file = path.join(dir, 'db.sqlite');
    const original = fixture(file); original.setEnabledOwner(owner); create(original, 's');
    original.setReplyProjectionSupported(true);
    insert(original, 'call', 'tool_use', 'Using tool', { toolUseId: 'valid-id_1', toolName: 'Browser' }, 1);
    const validTool = original.snapshot('s').records.find(record => record.eventType === 'tool.upsert')!;
    const queued = original.pending('s');
    const metadata = original.db.prepare("SELECT metadata FROM cowork_messages WHERE id='call'").get();
    const schema = original.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
    for (const rawId of ['', 'nested:login', 'x'.repeat(65), '中文']) {
      const invalid = { ...validTool, payload: { tool: { ...validTool.payload.tool, toolCallId: rawId } } };
      original.db.prepare('INSERT INTO remote_projection VALUES (?,?,?,?,?)').run('s', `tool:${rawId}`, payloadHash(invalid), 1, stableJson(invalid));
    }
    original.db.close();
    const reopened = fixture(file); reopened.setEnabledOwner(owner); reopened.setReplyProjectionSupported(true);
    const before = reopened.get<number>('snapshotEpoch:s') || 0;
    expect(reopened.snapshot('s').records.filter(record => record.eventType === 'tool.upsert')).toEqual([validTool]);
    expect(reopened.get<number>('snapshotEpoch:s')).toBe(before + 1);
    expect(reopened.owner('s')).toEqual(owner);
    expect(reopened.db.prepare("SELECT metadata FROM cowork_messages WHERE id='call'").get()).toEqual(metadata);
    expect(reopened.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all()).toEqual(schema);
    for (const event of queued) expect(reopened.pending('s').find(item => item.eventId === event.eventId)).toEqual(event);
    reopened.snapshot('s');
    expect(reopened.get<number>('snapshotEpoch:s')).toBe(before + 1);
  });
  it('does not mark partial tool results as success or lose the original tool name', () => {
    const store = enabled(); insert(store, 'call', 'tool_use', 'Using tool', { toolUseId: 'tool', toolName: 'Bash', toolInput: { command: 'pwd' } }, 1);
    insert(store, 'result', 'tool_result', '/tmp', { toolUseId: 'tool', isStreaming: true, isFinal: false }, 2);
    let tool = store.snapshot('s').records.find(record => record.eventType === 'tool.upsert')!.payload.tool;
    expect(tool).toMatchObject({ name: 'Bash', status: 'running', finishedAt: null });
    expect(projected(store, 'result').blocks[0]).toMatchObject({ type: 'tool_output', text: '/tmp', toolName: 'Bash' });
    store.transaction(() => store.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='result'").run(JSON.stringify({ toolUseId: 'tool', isFinal: true, isStreaming: false })));
    tool = store.snapshot('s').records.find(record => record.eventType === 'tool.upsert')!.payload.tool;
    expect(tool).toMatchObject({ name: 'Bash', status: 'succeeded' });
  });
  it('preserves large replies in durable versioned chunks, including versions held by pending imports', () => {
    const store = enabled(); const first = '中文😀'.repeat(80000); insert(store, 'm', 'assistant', first, {}, 1);
    const firstRecord = store.snapshot('s').records.find(record => record.eventType === 'message.upsert')!;
    expect(firstRecord.payload.message.contentState).toBe('complete');
    const firstUpload = store.replyContentUploads('s', [firstRecord])[0];
    expect(firstUpload.chunks.map(chunk => chunk.text).join('')).toBe(first);
    store.put('import:s', { parts: [{ payload: { records: [firstRecord] } }] });
    store.transaction(() => store.db.prepare("UPDATE cowork_messages SET content=? WHERE id='m'").run(first + 'changed'));
    const second = projected(store).blocks[0].contentRef;
    expect(second.version).toBe('2');
    const sync = store.sync('s')!; store.bindRemote('s', sync.session_id, 'device'); store.acknowledge('s', 'device', sync.session_id, String(sync.source_seq), '1');
    expect(store.replyContentUploads('s', [firstRecord])[0].version).toBe('1');
    store.remove('import:s'); store.pruneReplyContents('s');
    expect(() => store.replyContentUploads('s', [firstRecord])).toThrow('no matching durable');
    const retained = store.replyContentUploads('s', store.snapshot('s').records)[0];
    expect(retained.chunks.map(chunk => chunk.text).join('')).toBe(first + 'changed');
  });
  it.each([true, false])('coalesces large streaming content before assigning immutable versions (thinking=%s)', isThinking => {
    const store = enabled();
    store.setTaskCreditsProjectionSupported(true);
    store.beginRun('s', 'run');
    const meta = { remoteRunId: 'run', isStreaming: true, isThinking };
    const text = '中文😀'.repeat(1700);
    insert(store, 'm', 'assistant', text, meta, 1);
    const first = projected(store).blocks[0];
    expect(first.contentRef).toBeUndefined();
    expect(text.startsWith(first.text)).toBe(true);
    const boundary = store.sync('s')!.source_seq;
    for (let n = 1; n <= 139; n++) {
      store.transaction(() => {
        store.db.prepare("UPDATE cowork_messages SET content=? WHERE id='m'").run(text + 'a'.repeat(n * 256));
        store.db.prepare("UPDATE cowork_sessions SET updated_at=? WHERE id='s'").run(100 + n);
      });
    }
    expect(store.db.prepare('SELECT count(*) AS n FROM remote_reply_contents').get()).toEqual({ n: 0 });
    expect(store.sync('s')!.source_seq - boundary).toBeLessThan(4);
    store.transaction(() => {
      store.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='m'").run(JSON.stringify({ ...meta, isStreaming: false }));
      store.updateRun('s', 'succeeded');
    });
    const result = store.pending('s').find(event => event.payload.message?.blocks[0]?.contentRef);
    expect(result?.payload.message.blocks[0].contentRef.version).toBe('1');
    expect(store.replyContentUploads('s', [result!])[0].chunks.map(part => part.text).join('')).toBe(text + 'a'.repeat(139 * 256));
    const events = store.pending('s');
    expect(events.map(e => e.sourceSeq)).toEqual(events.map((_, i) => String(Number(events[0].sourceSeq) + i)));
    expect(events.map(e => e.eventType).lastIndexOf('run.updated')).toBeGreaterThan(events.findIndex(e => e.payload.message?.blocks[0]?.contentRef));
  });
  it.each([RemoteRunStatus.Cancelled, RemoteRunStatus.Failed, RemoteRunStatus.Interrupted])('flushes a stale streaming flag at %s', status => {
    const store = enabled();
    store.beginRun('s', 'run');
    const text = '内容😀'.repeat(4100);
    insert(store, 'm', 'assistant', text, { remoteRunId: 'run', isStreaming: true }, 1);
    expect(projected(store).blocks[0].text.length).toBeLessThan(text.length);
    store.updateRun('s', status);
    expect(projected(store).status).toBe('complete');
    const published = store.replyContentUploads('s', store.snapshot('s').records);
    expect(published).toHaveLength(1);
    expect(published[0].chunks.map(part => part.text).join('')).toBe(text);
  });
  it('requires a new snapshot when changing reply capability without rewriting pending events', () => {
    const store = fixture(); store.setEnabledOwner(owner); create(store, 's'); message(store, 'body');
    const old = store.pending('s'); const epoch = store.snapshot('s').snapshotEpoch;
    store.setReplyProjectionSupported(true);
    expect(store.snapshot('s').snapshotEpoch).toBeGreaterThan(epoch);
    expect(store.pending('s').slice(0, old.length)).toEqual(old);
    store.setReplyProjectionSupported(false);
    expect(projected(store).projectionVersion).toBeUndefined();
  });
  it('publishes final reply content before terminal run/session state and wakes urgently', () => {
    const store = enabled(); store.beginRun('s', 'run'); insert(store, 'm', 'assistant', 'starting', { remoteRunId: 'run', isStreaming: true }, 1);
    const boundary = store.sync('s')!.source_seq; const wake: boolean[] = []; store.setWake(urgent => wake.push(Boolean(urgent)));
    store.transaction(() => {
      store.db.prepare("UPDATE cowork_messages SET content='done',metadata=? WHERE id='m'").run(JSON.stringify({ remoteRunId: 'run', isStreaming: false }));
      store.updateRun('s', 'succeeded');
    });
    const events = store.pending('s').filter(event => Number(event.sourceSeq) > boundary);
    expect(events.findIndex(event => event.eventType === 'message.upsert')).toBeLessThan(events.findIndex(event => event.eventType === 'run.updated'));
    expect(wake).toContain(true);
  });
});


it('explicitly marks oversized reply content without stopping durable local projection', () => {
  const store = fixture(); store.setEnabledOwner(owner); store.setReplyProjectionSupported(true); create(store, 's');
  message(store, 'x'.repeat(16 * 1024 * 1024 + 1));
  const result = store.snapshot('s').records.find(record => record.eventType === 'message.upsert')!.payload.message;
  expect(result).toMatchObject({ projectionVersion: 4, contentState: 'desktop_only', contentUnavailableReason: 'CONTENT_LIMIT_EXCEEDED', blocks: [] });
  expect(store.db.prepare("SELECT length(content) AS n FROM cowork_messages WHERE id='m'").get()).toEqual({ n: 16 * 1024 * 1024 + 1 });
});


it('downgrades persisted v4 projections through a snapshot after process restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-reply-restart-')); directories.push(dir);
  const file = path.join(dir, 'db.sqlite'); const first = fixture(file); first.setEnabledOwner(owner); first.setReplyProjectionSupported(true); create(first, 's'); message(first, 'body');
  const before = first.snapshot('s').snapshotEpoch; first.db.close();
  const reopened = fixture(file); reopened.setEnabledOwner(owner); reopened.setReplyProjectionSupported(false);
  const snapshot = reopened.snapshot('s');
  expect(snapshot.snapshotEpoch).toBeGreaterThan(before);
  expect(snapshot.records.find(record => record.eventType === 'message.upsert')!.payload.message.projectionVersion).toBeUndefined();
});


describe('diagnostic commit observers', () => {
  it('waits for the outer commit, drops rollback observations, and isolates observer failure', () => {
    const store = fixture(); const seen: string[] = [];
    store.transaction(() => {
      store.afterCommit(() => seen.push('outer'));
      store.transaction(() => store.afterCommit(() => seen.push('nested')));
      expect(seen).toEqual([]);
    });
    expect(seen).toEqual(['outer', 'nested']);
    expect(() => store.transaction(() => { store.afterCommit(() => seen.push('rolled-back')); throw new Error('rollback'); })).toThrow('rollback');
    expect(() => store.transaction(() => { store.afterCommit(() => { throw new Error('logger'); }); store.afterCommit(() => seen.push('survived')); })).not.toThrow();
    expect(seen).toEqual(['outer', 'nested', 'survived']);
  });
  it('does not announce an external savepoint as committed or retain unlimited callbacks', () => {
    const store = fixture(); let calls = 0;
    store.db.transaction(() => store.transaction(() => store.afterCommit(() => calls++)))();
    expect(calls).toBe(0);
    store.transaction(() => { for (let i = 0; i < 1000; i++) store.afterCommit(() => calls++); });
    expect(calls).toBe(256);
  });
});
