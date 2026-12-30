import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { RemoteOwner } from '../../shared/remote/constants';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { RemoteRetention, type RetentionState } from '../../shared/remote/retention';
import { RemoteSyncTarget, type RemoteSyncTargetIdentity } from '../../shared/remote/syncTarget';
import { payloadHash, stableJson } from './canonical';
import type { InboxEntry } from './remoteBridge';
import { RemoteDeletionSyncKind } from './remoteDeletionSyncPolicy';
import { RemoteSecurityCoordinator } from './remoteSecurityCoordinator';
import { RemoteSecurityJournal } from './remoteSecurityJournal';
import { RemoteStore } from './remoteStore';
import { RemoteSyncAdmissionBudgetError, RemoteSyncAdmissionStore } from './remoteSyncAdmission';
import { RemoteSyncRepairKind, RemoteSyncRepairReason } from './remoteSyncRepair';
import { archivedRemoteSyncReferences, RemoteSyncTargetActivationKind, remoteSyncTargetId, RemoteSyncTargetStore } from './remoteSyncTargetStore';

const owner = { userId: 'user', scopeKey: 'personal' }, other = { userId: 'other', scopeKey: 'personal' };
const spaceA: RemoteSyncTargetIdentity = { version: RemoteSyncTarget.Version, dataSpaceId: 'a', dataGeneration: '1' };
const spaceB: RemoteSyncTargetIdentity = { ...spaceA, dataSpaceId: 'b' };
const input = (syncTarget = spaceA, actor = owner) => ({ syncTarget, owner: actor, deviceId: `device-${syncTarget.dataSpaceId}` });
const databases: Database.Database[] = [];
function fixture() {
  const db = new Database(':memory:'); databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  const targets = new RemoteSyncTargetStore(store);
  const add = (id = 's', actor: RemoteOwner = owner) => store.transaction(() => {
    db.prepare("INSERT INTO cowork_sessions(id,title,created_at,updated_at,status) VALUES (?,?,1,1,'idle')").run(id, id); store.assignNew(id, actor, 'local_create');
  });
  const activate = (target = spaceA, options: { bootstrap?: boolean; legacyStates?: RetentionState[]; allowPartialLegacy?: boolean } = {}) => {
    const result = targets.activate({ ...input(target), ...options });
    store.setProjectionIdentity(result.targetId, owner, result.deviceId); store.setEnabledOwner(owner);
    return result;
  };
  const bind = (id = 's', environment = 'https://former.example') => db.prepare(`UPDATE remote_sync SET device_id='device-a',source_seq=8,ack_seq=5,server_seq='12',
    sync_environment=?,sync_protocol_version=?,stream_epoch='epoch-a',source_purge_seq='2',event_purge_seq='3',needs_snapshot=0 WHERE local_id=?`)
    .run(environment, RemoteRetention.Version, id);
  const proof = (id = 's'): RetentionState => {
    const row = store.sync(id)!;
    return { localSessionId: id, deviceId: row.device_id, sessionId: row.session_id, syncProtocolVersion: row.sync_protocol_version,
      streamEpoch: row.stream_epoch, lastSourceSeq: String(row.ack_seq), lastSeq: row.server_seq, sourcePurgeSeq: row.source_purge_seq, eventPurgeSeq: row.event_purge_seq };
  };
  return { db, store, targets, add, activate, bind, proof };
}
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

describe('durable incremental admission', () => {
  test('checks ownership by session ID without listing all confirmed sessions for the account', () => {
    const f = fixture();
    f.add();
    const target = f.activate();
    const prepare = vi.spyOn(f.db, 'prepare');
    const admitted = () => f.targets.isAdmitted(owner, target.deviceId, target.targetId, 's');
    expect(admitted()).toBe(true);
    const query = prepare.mock.calls.find(([sql]) => sql.includes('cowork_session_ownership') && sql.includes('remote_sync'));
    expect(query).toBeDefined();
    const plan = f.db.prepare(`EXPLAIN QUERY PLAN ${query![0]}`).all('s', owner.userId, owner.scopeKey) as Array<{ detail: string }>;
    expect(plan.map(row => row.detail).join(' ')).not.toMatch(/LIST SUBQUERY|SCAN /u);
    f.db.prepare("UPDATE cowork_session_ownership SET owner_scope_key='other' WHERE session_id='s'").run();
    expect(admitted()).toBe(false);
  });

  test('resumes after reconstruction and covers new task IDs before the saved cursor', () => {
    const f = fixture(); f.add('z');
    const target = remoteSyncTargetId(spaceA, owner);
    for (let count = 0; count < 80; count++) {
      f.targets.resumeAdmission(input());
      if ((f.db.prepare('SELECT task_cursor FROM remote_sync_admission_jobs WHERE target_id=?').get(target) as { task_cursor: string }).task_cursor === 'z') break;
    }
    expect(f.targets.isAdmitted(owner, 'device-a', target, 'z')).toBe(false);
    f.add('a');
    const restarted = new RemoteSyncTargetStore(f.store);
    let result = null;
    for (let count = 0; count < 20 && !result; count++) result = restarted.resumeAdmission(input());
    expect(result?.targetId).toBe(target);
    expect(restarted.isAdmitted(owner, 'device-a', target, 'a')).toBe(true);
    expect(restarted.isAdmitted(owner, 'device-a', target, 'z')).toBe(true);
  });
  test('retains an ambiguous dispatch and the original ACK across interrupted admission, account switch and restart', () => {
    const f = fixture(); f.add('held'); f.add('clean'); f.bind('held');
    const target = remoteSyncTargetId(spaceA, owner), inbox = `inbox:${target}:previous`;
    f.store.beginRun('held', 'uncertain', 'previous');
    f.store.markExecutionDispatch('held', 'uncertain');
    f.store.put(inbox, { owner, targetId: target, state: 'unknown', localSessionId: 'held', remoteSessionId: f.store.sync('held')!.session_id,
      command: { commandId: 'previous', type: 'send_message', runId: 'uncertain' } });
    expect(f.targets.resumeAdmission(input())).toBeNull();
    f.add('other-session', other);
    const otherTarget = f.targets.activate(input(spaceA, other));
    let db = f.db;
    for (let restart = 0; restart < 2; restart++) {
      db = new Database(db.serialize()); databases.push(db);
      const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
      const targets = new RemoteSyncTargetStore(store);
      let result = null;
      for (let step = 0; !result && step < 80; step++) result = targets.resumeAdmission(input());
      expect(result?.targetId).toBe(target);
      expect(targets.isAdmitted(owner, 'device-a', target, 'clean')).toBe(true);
      expect(targets.isAdmitted(owner, 'device-a', target, 'held')).toBe(false);
      expect(targets.isAdmitted(other, 'device-a', otherTarget.targetId, 'other-session')).toBe(true);
      expect(targets.isAdmitted(other, 'device-a', otherTarget.targetId, 'held')).toBe(false);
      expect(store.get(inbox)).toMatchObject({ state: 'unknown', command: { runId: 'uncertain' } });
      expect(store.sync('held')).toMatchObject({ source_seq: 8, ack_seq: 5, server_seq: '12' });
      expect(() => store.beginRun('held', 'uncertain', 'previous')).toThrow('REMOTE_SESSION_BUSY');
      expect(() => store.markExecutionDispatch('held', 'uncertain')).toThrow('REMOTE_RUN_CHANGED');
      expect(db.prepare("SELECT run_id,phase,version FROM local_execution_dispatch WHERE session_id='held'").all())
        .toEqual([{ run_id: 'uncertain', phase: 'dispatching', version: 2 }]);
    }
  });

  test('quarantines an oversized original row and still admits its healthy neighbor', () => {
    const f = fixture(); f.add('bad'); f.add('good');
    const oversized = 'x'.repeat(1024 * 1024 + 1);
    f.db.prepare('UPDATE remote_sync SET sync_environment=? WHERE local_id=?').run(oversized, 'bad');
    let result = null;
    for (let count = 0; count < 80 && !result; count++) result = f.targets.resumeAdmission(input());
    expect(result).not.toBeNull();
    expect(f.targets.isAdmitted(owner, 'device-a', result!.targetId, 'bad')).toBe(false);
    expect(f.targets.isAdmitted(owner, 'device-a', result!.targetId, 'good')).toBe(true);
    expect(f.db.prepare("SELECT admission FROM remote_sync_session_admissions WHERE local_session_id='bad'").get()).toEqual({ admission: 'quarantined' });
    expect(f.store.sync('bad')!.sync_environment).toBe(oversized);
  });
});

describe('active synchronization target working sets', () => {
  test('preserves a legacy deletion ACK through repeated target and capability changes', () => {
    const f = fixture(); f.add(); const first = f.activate(); f.bind('s', first.targetId);
    f.db.prepare("UPDATE remote_sync SET source_seq=117,ack_seq=117,needs_snapshot=1 WHERE local_id='s'").run();
    const binding = f.store.sync('s')!;
    const tombstone = { owner, localSessionId: 's', sessionId: binding.session_id, deviceId: binding.device_id,
      environment: binding.sync_environment, streamEpoch: binding.stream_epoch, deletedAt: 1000, deleteRevision: 287,
      sourceHighWatermark: 116, ackAt: 2000, ackSourceSeq: 117, phase: 'eligible' };
    const projection = stableJson({ eventType: 'session.deleted', payload: { deletedAt: new Date(1406).toISOString() } });
    f.store.put('localGcDeleted:s', tombstone);
    f.db.prepare("INSERT OR REPLACE INTO remote_projection VALUES('s','deleted','original',1,?)").run(projection);
    f.store.transaction(() => f.db.prepare("DELETE FROM cowork_sessions WHERE id='s'").run());
    expect(f.store.reconcileDeletionSync('s')).toMatchObject({ kind: RemoteDeletionSyncKind.Settled });
    expect(f.store.isSyncClosed('s')).toBe(true);
    for (let cycle = 0; cycle < 100; cycle++) {
      f.activate(spaceB, { bootstrap: true });
      expect(f.store.sync('s')).toBeNull();
      f.activate(spaceA);
      f.store.setQuestionProjectionSupported(cycle % 2 === 0);
      f.store.requireSnapshot('s'); f.store.project('s');
      expect(f.store.sync('s')).toMatchObject({ source_seq: 117, ack_seq: 117, needs_snapshot: 0, session_id: binding.session_id });
    }
    expect(f.db.prepare("SELECT record_json FROM remote_projection WHERE session_id='s' AND object_key='deleted'").get()).toEqual({ record_json: projection });
    expect(f.store.get('localGcDeleted:s')).toEqual(tombstone);
    expect(f.store.get('deletionClosed:s')).toBeNull();
    expect(f.db.prepare('SELECT count(*) AS count FROM remote_session_deletion_sync WHERE target_id=?').get(first.targetId)).toEqual({ count: 1 });
    expect(f.db.prepare('SELECT count(*) AS count FROM remote_sync_targets').get()).toEqual({ count: 2 });
    expect(f.db.prepare("SELECT 1 FROM remote_dirty WHERE session_id='s'").get()).toBeUndefined();
  });
  test('claims published legacy state only after continuity proof and never turns GET state into an ACK', () => {
    const f = fixture(); f.add(); f.bind();
    f.store.put('import:s', { importId: 'immutable-import', environment: 'https://former.example', owner, manifest: { manifestHash: 'immutable' } });
    f.store.put('inbox:command', { owner, localSessionId: 's', remoteSessionId: f.store.sync('s')!.session_id, state: 'executing', command: { commandId: 'command' } });
    f.store.put('settings:user:personal', { enabled: true, settingsVersion: '8' });
    f.store.put('controlQueue:user:personal', { id: 'original-control' });
    const rawImport = f.db.prepare("SELECT value FROM remote_state WHERE key='import:s'").get();
    expect(() => f.activate()).toThrow('verified state');
    expect(f.targets.active(owner)).toBeNull();
    const result = f.activate(spaceA, { legacyStates: [{ ...f.proof(), lastSourceSeq: '7' }] });
    expect(result.kind).toBe(RemoteSyncTargetActivationKind.Claimed);
    expect(f.store.sync('s')!.ack_seq).toBe(5);
    expect(f.store.sync('s')!.sync_environment).toBe(result.targetId);
    expect(f.targets.matchesEnvironment(result.targetId, 'https://former.example')).toBe(true);
    expect(f.db.prepare("SELECT value FROM remote_state WHERE key='import:s'").get()).toEqual(rawImport);
    expect(f.store.get<any>('inbox:command').targetId).toBe(result.targetId);
    expect(f.store.get(`settings:${result.targetId}:user:personal`)).toEqual({ enabled: true, settingsVersion: '8' });
    expect(f.store.get(`controlQueue:${result.targetId}:user:personal`)).toEqual({ id: 'original-control' });
  });

  test('inherits only persisted owner and device aliases and preserves pending protocol metadata', () => {
    const f = fixture(); f.add(); f.bind('s', RemoteEnvironment.Test);
    const alias = 'https://old-entry.example';
    f.store.put(`remoteEnvironmentAliases:${JSON.stringify([RemoteEnvironment.Test, owner.userId, owner.scopeKey, 'device-a'])}`, [alias]);
    f.store.put(`remoteEnvironmentAliases:${JSON.stringify([RemoteEnvironment.Test, other.userId, owner.scopeKey, 'device-a'])}`, ['https://other-owner.example']);
    f.store.put(`remoteEnvironmentAliases:${JSON.stringify([RemoteEnvironment.Test, owner.userId, owner.scopeKey, 'another-device'])}`, ['https://other-device.example']);
    for (const prefix of ['projectionMode:', 'questionProjectionMode:projectionMode:', 'retentionFence:']) {
      f.store.put(`${prefix}${JSON.stringify([RemoteEnvironment.Test, owner.userId, owner.scopeKey, 'device-a'])}`, prefix === 'retentionFence:' ? { requestId: 'original-fence', expectedFenceVersion: '5' } : true);
    }
    const target = f.activate(spaceA, { legacyStates: [f.proof()] });
    expect(f.targets.matchesEnvironment(target.targetId, alias)).toBe(true);
    expect(f.targets.matchesEnvironment(target.targetId, 'https://other-owner.example')).toBe(false);
    expect(f.targets.matchesEnvironment(target.targetId, 'https://other-device.example')).toBe(false);
    expect(f.targets.matchesEnvironment(target.targetId, 'https://lobsterai-server-dev.inner.youdao.com')).toBe(false);
    for (const prefix of ['projectionMode:', 'questionProjectionMode:projectionMode:', 'retentionFence:']) expect(f.store.get(`${prefix}${JSON.stringify([target.targetId, owner.userId, owner.scopeKey, 'device-a'])}`))
      .toEqual(prefix === 'retentionFence:' ? { requestId: 'original-fence', expectedFenceVersion: '5' } : true);
  });

  test('does not require proofs for quarantined sessions or move their persisted work', () => {
    const f = fixture(); f.add(); f.bind(); f.add('quarantined'); f.bind('quarantined');
    f.db.prepare("UPDATE cowork_session_ownership SET ownership_status='quarantined' WHERE session_id='quarantined'").run();
    const original = f.store.sync('quarantined'); f.store.put('import:quarantined', { importId: 'do-not-touch' });
    f.activate(spaceA, { legacyStates: [f.proof()] }); f.activate(spaceB, { bootstrap: true });
    expect(f.store.sync('quarantined')).toEqual(original); expect(f.store.get('import:quarantined')).toEqual({ importId: 'do-not-touch' });
  });

  test('uses exact original sequences, event bytes and pending imports after A to B to A', () => {
    const f = fixture(); f.add(); const first = f.activate(); f.bind('s', first.targetId);
    const original = f.store.sync('s')!;
    const event = '{ "eventId": "original", "sourceSeq": "6", "payload": {"text":"first"} }';
    f.db.prepare('INSERT INTO remote_outbox VALUES (?,?,?)').run('s', 6, event);
    f.store.put('import:s', { importId: 'pending', fileSet: 'spool-a', expectedStreamEpoch: 'epoch-a', parts: [{ payloadHash: 'sealed' }], environment: first.targetId });
    f.store.put('desktopAsset:m:0', { localSessionId: 's', owner, environment: first.targetId, uploadRequestId: 'upload-a', snapshot: { path: '/cache/a' } });
    f.store.put('sessionDeletion:operation', { target: { serviceScope: first.targetId }, receiptDigest: 'immutable-deletion' });
    f.store.put('inbox:old', { owner, state: 'executing', targetId: first.targetId });
    const rawImport = f.db.prepare("SELECT value FROM remote_state WHERE key='import:s'").get();
    const second = f.activate(spaceB, { bootstrap: true });
    expect(second.kind).toBe(RemoteSyncTargetActivationKind.Created);
    expect(f.store.sync('s')).toBeNull();
    expect(f.store.pending('s')).toEqual([]); expect(f.store.get('import:s')).toBeNull();
    expect(f.store.get('desktopAsset:m:0')).toBeNull();
    expect(f.store.get<any>('inbox:old').targetId).toBe(first.targetId);
    expect(f.store.get('sessionDeletion:operation')).toEqual({ target: { serviceScope: first.targetId }, receiptDigest: 'immutable-deletion' });
    expect(archivedRemoteSyncReferences(f.store)).toEqual({ paths: new Set(['/cache/a']), importFileSets: new Set(['spool-a']) });
    f.add('b-session');
    f.store.put('import:b-session', { importId: 'pending-b', fileSet: 'spool-b' });
    const restored = f.activate(spaceA);
    expect(restored.kind).toBe(RemoteSyncTargetActivationKind.Restored);
    expect(f.store.sync('s')).toEqual({ ...original, needs_snapshot: 1 });
    expect(f.db.prepare('SELECT event_json FROM remote_outbox').get()).toEqual({ event_json: event });
    expect(f.db.prepare("SELECT value FROM remote_state WHERE key='import:s'").get()).toEqual(rawImport);
    expect(f.store.get<any>('desktopAsset:m:0').uploadRequestId).toBe('upload-a');
    expect(archivedRemoteSyncReferences(f.store).importFileSets).toEqual(new Set(['spool-b']));
  });

  test('keeps aliases on one target without replacing mappings or requiring a fresh snapshot', () => {
    const f = fixture(); f.add(); const first = f.activate(); f.bind('s', first.targetId);
    const previous = f.store.sync('s');
    expect(f.activate().kind).toBe(RemoteSyncTargetActivationKind.Unchanged);
    expect(f.store.sync('s')).toEqual(previous);
    expect(f.targets.active(owner)!.epoch).toBe(first.epoch);
  });

  test('restores reply bodies and sha256 columns byte for byte after switching A to B to A', () => {
    const f = fixture(); f.add(); f.activate();
    const body = '完整回复正文 🦞\r\n```json\n{"message":"保留空白  和引号"}\n```\n';
    const bodyBytes = Buffer.from(body, 'utf8');
    const sha256 = createHash('sha256').update(bodyBytes).digest('hex');
    const chunks = `[{ "sha256": "${sha256}", "sizeBytes": "${bodyBytes.length}" }]`;
    f.db.prepare('INSERT INTO remote_reply_contents VALUES (?,?,?,?,?,?,?,?,?)')
      .run('s', 'content-a', 3, 'message-a', 'block-a', 'markdown', sha256, chunks, bodyBytes.length);
    f.db.prepare('INSERT INTO remote_reply_chunks VALUES (?,?,?,?)').run('s', sha256, body, bodyBytes.length);
    const contents = f.db.prepare('SELECT * FROM remote_reply_contents').all();
    const storedChunks = f.db.prepare('SELECT * FROM remote_reply_chunks').all();

    f.activate(spaceB, { bootstrap: true });
    expect(f.db.prepare('SELECT * FROM remote_reply_contents').all()).toEqual([]);
    expect(f.db.prepare('SELECT * FROM remote_reply_chunks').all()).toEqual([]);
    f.activate(spaceA);

    expect(f.db.prepare('SELECT * FROM remote_reply_contents').all()).toEqual(contents);
    expect(f.db.prepare('SELECT * FROM remote_reply_chunks').all()).toEqual(storedChunks);
    const restored = f.db.prepare('SELECT content,sha256,size_bytes FROM remote_reply_chunks').get() as { content: string; sha256: string; size_bytes: number };
    expect(Buffer.from(restored.content, 'utf8')).toEqual(bodyBytes);
    expect(createHash('sha256').update(Buffer.from(restored.content, 'utf8')).digest('hex')).toBe(restored.sha256);
    expect(restored.size_bytes).toBe(bodyBytes.length);
  });

  test('cannot bootstrap unknown legacy history even when a new registration returns a different device', () => {
    const f = fixture(); f.add(); f.bind();
    f.store.put('import:s', { importId: 'old-unknown', fileSet: 'old-parts' });
    f.store.put('inbox:old', { owner, state: 'unknown' });
    const old = f.store.sync('s')!;
    expect(() => f.activate(spaceB, { bootstrap: true })).toThrow('verified state');
    expect(f.store.sync('s')).toEqual(old); expect(f.targets.active(owner)).toBeNull();
    expect(f.store.get('import:s')).toEqual({ importId: 'old-unknown', fileSet: 'old-parts' });
    expect(f.store.get('inbox:old')).toEqual({ owner, state: 'unknown' });
  });

  test('full activation preserves unrelated corrupt inbox bytes and still admits a verified task', () => {
    const f = fixture(); f.add(); f.bind();
    f.db.prepare('INSERT INTO remote_state VALUES(?,?)').run('inbox:unreadable', '{');
    const active = f.activate(spaceA, { legacyStates: [f.proof()] });
    expect(f.targets.isAdmitted(owner, 'device-a', active.targetId, 's')).toBe(true);
    expect(f.targets.controlAdmissionBlocked(owner, active.targetId)).toBe(true);
    expect(f.db.prepare("SELECT value FROM remote_state WHERE key='inbox:unreadable'").get()).toEqual({ value: '{' });
  });
  test('legacy servers require state proof and may upgrade without rewriting pending imports', () => {
    const f = fixture(); f.add(); f.bind();
    const legacy = f.targets.activateLegacy({ owner, deviceId: 'device-a', legacyStates: [f.proof()] });
    expect(legacy.targetId).toMatch(/^legacy:/u);
    f.store.put('inbox:c', { owner, targetId: legacy.targetId });
    f.store.put('import:s', { environment: legacy.targetId, importId: 'pending' });
    const upgraded = f.activate(spaceA, { legacyStates: [f.proof()] });
    expect(upgraded.kind).toBe(RemoteSyncTargetActivationKind.Claimed);
    expect(f.targets.matchesEnvironment(upgraded.targetId, legacy.targetId)).toBe(true);
    expect(f.store.get<any>('import:s').environment).toBe(legacy.targetId);
    expect(f.store.get<any>('inbox:c').targetId).toBe(legacy.targetId);
    expect(f.targets.controlAdmissionBlocked(owner, upgraded.targetId)).toBe(true);
    expect(() => f.targets.activateLegacy({ owner, deviceId: 'device-a', legacyStates: [f.proof()] })).toThrow('downgraded');
  });

  test('indexes pre-upgrade mobile command evidence without parsing broken or oversized rows on each claim', () => {
    const db = new Database(':memory:'); databases.push(db);
    db.pragma('trusted_schema=OFF');
    db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
      CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
      CREATE TABLE local_execution_origin(session_id TEXT NOT NULL,run_id TEXT NOT NULL,origin TEXT NOT NULL,
        owner_hash TEXT NOT NULL,evidence_json TEXT NOT NULL,PRIMARY KEY(session_id,run_id));`);
    const insert = db.prepare("INSERT INTO local_execution_origin VALUES ('s',?,'mobile',?,?)");
    const ownerHash = payloadHash(owner), commandId = 'prior-command';
    const evidence = stableJson({ mobile: { deviceId: 'desktop', operation: { commandId } } });
    for (const [index, value] of [evidence, evidence, '{', '{}', 'x'.repeat(1048577)].entries()) insert.run(String(index), ownerHash, value);
    const store = new RemoteStore(db, { deferSynchronization: true });
    expect(store.hasMobileCommandEvidence(commandId, owner, 's', 'different')).toBe(true);
    expect(store.hasMobileCommandEvidence(commandId, owner, null, 'desktop')).toBe(true);
    expect(store.hasMobileCommandEvidence(commandId, other, 's', 'desktop')).toBe(false);
    expect(store.hasMobileCommandEvidence(commandId, owner, 'unrelated', 'different')).toBe(false);
    expect(store.hasMobileCommandEvidence('fresh', owner, 's', 'desktop')).toBe(false);
    const sql = (store as any).mobileCommandEvidenceStmt.source;
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all({ commandId, ownerHash, sessionId: 's', deviceId: 'desktop' });
    expect(plan).toEqual([expect.objectContaining({ detail: expect.stringMatching(/SEARCH .*idx_remote_mobile_command/u) })]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  test('retains a never-dispatched mobile reservation across verified migration without reserving it twice', () => {
    const f = fixture(); f.add(); f.bind();
    const deviceId = 'device-a', runId = 'prepared-run', commandId = 'prepared-command';
    const legacy = f.targets.activateLegacy({ owner, deviceId, legacyStates: [f.proof()] });
    const sessionId = f.store.sync('s')!.session_id;
    const request = { commandId, type: 'send_message', sessionId, deviceId, payload: { text: 'fixture' } };
    const key = (id: string) => `inbox:${id}:${commandId}`;
    f.store.beginRun('s', runId, commandId);
    f.store.put(key(legacy.targetId), { owner, localSessionId: 's', remoteSessionId: sessionId, runId, targetId: legacy.targetId,
      state: 'prepared', result: null, command: { commandId, sessionId, runId, type: request.type, request, requestHash: payloadHash(request) } });
    expect(f.store.hasPreparedMobileStart(f.store.get<InboxEntry>(key(legacy.targetId))!, deviceId)).toBe(true);
    const target = f.activate(spaceA, { legacyStates: [f.proof()] });
    const db = new Database(f.db.serialize()); databases.push(db);
    const restored = new RemoteStore(db, { deferSynchronization: true });
    expect(restored.run('s')?.status).toBe('reconciling');
    const moved = restored.get<InboxEntry>(key(target.targetId))!;
    expect(moved).toMatchObject({ state: 'prepared', targetId: target.targetId });
    expect(() => restored.beginRun('s', runId, commandId)).toThrow('REMOTE_SESSION_BUSY');
    expect(restored.resumePreparedMobileStart(moved, deviceId)).toBe(true);
    restored.markExecutionDispatch('s', runId);
    expect(restored.resumePreparedMobileStart(moved, deviceId)).toBe(false);
    expect(restored.getDispatchSummary('s', runId)).toMatchObject({ phase: 'dispatching' });
  });

  test.each(['confirmed', 'late-create', 'late-message', 'compacted'])('repairs only the exact signed applied run moved by verified legacy admission (%s)', async mode => {
    const f = fixture(); f.add(); f.bind();
    const deviceId = 'device-a', localSessionId = 's', runId = 'prior-run', commandId = 'prior-command';
    const legacy = f.targets.activateLegacy({ owner, deviceId, legacyStates: [f.proof()] });
    const sessionId = f.store.sync(localSessionId)!.session_id;
    const inboxKey = `inbox:${legacy.targetId}:${commandId}`;
    const request = { commandId, deviceId, payload: { text: 'fixture' },
      ...(mode === 'late-create' ? { type: 'create_session' } : { type: 'send_message', sessionId }) };
    const operation = { owner, commandId, requestHash: payloadHash(request), sessionId: localSessionId, runId, phase: 'executing', inboxKey };
    const received = { request, requestHash: operation.requestHash, commandId, type: request.type, deviceId, sessionId, runId,
      statusVersion: '3', status: 'received', result: null, error: null, updatedAt: '2026-10-01T00:00:01Z',
      acceptedAt: '2026-10-01T00:00:00Z', expiresAt: '2026-10-01T00:01:00Z', executionTarget: { agentId: 'fixture' },
      claimId: 'prior-claim', claimToken: 'fixture-token', claimUntil: '2026-10-01T00:00:15Z' };
    const receipt = { statusVersion: '4', status: 'applied', result: { outcome: 'started' }, updatedAt: '2026-10-01T00:00:02Z',
      ...(mode === 'compacted' ? { detailState: 'compacted', currentClaimId: received.claimId } : {}) };
    const command = { ...received, ...receipt };
    const entry = { owner, localSessionId, remoteSessionId: sessionId, runId, targetId: legacy.targetId, command };
    const identity = { installationId: 'fixture', databaseId: 'fixture-db', deviceKey: Buffer.alloc(32, 1).toString('base64url') };
    let current: string | null = null, previous: string | null = null;
    const journal = () => new RemoteSecurityJournal(identity, {
      async read() { return { current, previous }; },
      async replace(expected, value) { expect(current).toBe(expected); previous = current; current = value; },
      close() { /* in memory */ },
    }, true);
    const security = new RemoteSecurityCoordinator(f.store, journal(), identity, 0);
    try {
      await security.available();
      f.store.beginRun(localSessionId, runId, commandId);
      const commit = vi.fn(() => f.store.put(inboxKey, { ...entry, state: 'executing', result: null, command: received }));
      await security.commit(commandId, operation, commit);
      f.store.markExecutionDispatch(localSessionId, runId);
      f.store.markRunDispatched(localSessionId);
      const archived = { ...entry, state: 'applied', result: { outcome: 'started' }, command: mode === 'confirmed' ? command : received };
      f.store.put(inboxKey, archived);
      f.store.updateRun(localSessionId, 'succeeded');
      const original = f.store.run(localSessionId);
      const candidate = { sessionId, commandId, runId, statusVersion: '4', kind: RemoteSyncRepairKind.Starts, reason: RemoteSyncRepairReason.Missing };
      const verify = security.verifyExecutionCommit.bind(security);
      const rejectDuplicate = (store: RemoteStore) => {
        const dispatch = store.getDispatchSummary(localSessionId, runId);
        expect(() => store.beginRun(localSessionId, runId, commandId)).toThrow('REMOTE_RUN_EVIDENCE_INVALID');
        expect(() => store.beginRun(localSessionId, runId, 'other-command')).toThrow('REMOTE_RUN_EVIDENCE_INVALID');
        expect(() => store.beginRun(localSessionId, 'other-run', commandId)).toThrow('REMOTE_RUN_EVIDENCE_INVALID');
        expect(store.run(localSessionId)).toEqual(original);
        expect(store.getDispatchSummary(localSessionId, runId)).toEqual(dispatch);
      };
      rejectDuplicate(f.store);
      expect(f.store.repairableMobileRun(localSessionId, legacy.targetId, deviceId, candidate, verify)).toEqual(original);
      const target = f.activate(spaceA, { legacyStates: [f.proof()] });
      const moved = `inbox:${target.targetId}:${commandId}`;
      expect(f.targets.isAdmitted(owner, deviceId, target.targetId, localSessionId)).toBe(true);
      expect(f.store.get(inboxKey)).toBeNull();
      expect(f.store.get(moved)).toMatchObject({ targetId: target.targetId, state: 'applied' });
      const offer = () => f.store.repairableMobileRun(localSessionId, target.targetId, deviceId, candidate, verify);
      if (mode !== 'confirmed') {
        expect(offer()).toBeNull();
        const retained = f.store.get<InboxEntry>(moved)!;
        f.store.put(moved, { ...retained, command: { ...retained.command, ...receipt } });
      }
      const before = f.db.prepare('SELECT total_changes()').pluck().get();
      expect(offer()).toEqual(original);
      expect(offer()).toEqual(original);
      expect(f.db.prepare('SELECT total_changes()').pluck().get()).toBe(before);
      expect(f.store.repairableMobileRun(localSessionId, target.targetId, deviceId, candidate, () => false)).toBeNull();
      expect(f.store.repairableMobileRun(localSessionId, target.targetId, deviceId, { ...candidate, statusVersion: '5' }, verify)).toBeNull();
      const reject = (change: () => void) => {
        f.db.exec('SAVEPOINT corrupt');
        try { change(); expect(offer()).toBeNull(); }
        finally { f.db.exec('ROLLBACK TO corrupt; RELEASE corrupt'); }
      };
      const archive = `admission:${target.targetId}`;
      for (const key of [localSessionId, inboxKey, `runPublished:${runId}`, `runHistory:${localSessionId}:${runId}`, `syncRunTarget:${runId}`]) {
        reject(() => f.db.prepare('DELETE FROM remote_sync_admission_evidence WHERE archive_id=? AND row_key=?').run(archive, key));
      }
      reject(() => f.db.exec("UPDATE remote_sync_session_admissions SET admission='unverified'"));
      reject(() => f.db.exec("UPDATE remote_sync_session_admissions SET device_id='different'"));
      reject(() => f.db.exec("UPDATE remote_sync_session_admissions SET owner_scope_key='different'"));
      reject(() => f.db.exec("UPDATE remote_sync SET sync_environment='different'"));
      reject(() => f.db.exec('UPDATE remote_sync SET migration_frozen=1'));
      reject(() => f.db.exec('DELETE FROM remote_sync_target_aliases'));
      reject(() => f.db.exec('DELETE FROM remote_sync_target_active'));
      reject(() => f.store.remove(moved));
      reject(() => f.store.put(inboxKey, entry));
      reject(() => f.store.put(`inbox:${commandId}`, entry));
      reject(() => f.store.put(moved, { ...f.store.get<object>(moved), state: 'unknown', result: null }));
      const changeReceipt = f.db.prepare("UPDATE remote_sync_admission_evidence SET row_json=? WHERE archive_id=? AND row_key=?");
      if (mode !== 'confirmed') {
        const current = f.store.get<InboxEntry>(moved)!;
        for (const delta of [{ claimId: 'other' }, { currentClaimId: 'other' }, { claimToken: 'changed' }, { requestHash: 'changed' },
          { request: null }, { result: null }, { result: { outcome: 'cancel_requested' } }, { error: {} },
          { executionTarget: { agentId: 'other' } }, { updatedAt: 'invalid' }, { updatedAt: '2026-10-01T00:00:00Z' }])
          reject(() => f.store.put(moved, { ...current, command: { ...current.command, ...delta } }));
        for (const delta of [{ status: 'unknown' }, { statusVersion: '2' }, { statusVersion: '4' },
          { result: receipt.result }, { updatedAt: 'invalid' }, { claimToken: 'modified' }]) {
          const changed = { ...archived, command: { ...archived.command, ...delta } };
          reject(() => changeReceipt.run(stableJson({ key: inboxKey, value: stableJson(changed) }), archive, inboxKey));
        }
        for (const delta of [{ state: 'unknown' }, { result: null }])
          reject(() => changeReceipt.run(stableJson({ key: inboxKey, value: stableJson({ ...archived, ...delta }) }), archive, inboxKey));
      }
      reject(() => changeReceipt.run('{', archive, inboxKey));
      reject(() => changeReceipt.run(stableJson({ key: inboxKey, value: stableJson({ ...entry, command: null }) }), archive, inboxKey));
      // Even two matching copies must still agree with the original signed operation and positive final receipt.
      for (const change of [{ command: { ...command, claimToken: 'different' } },
        { command: { ...command, request: { ...request, payload: {} } } },
        { command: { ...command, status: 'received', statusVersion: '3' } },
        { state: 'unknown', result: null }, { state: 'executing', result: null }]) {
        reject(() => {
          const prior = { ...entry, state: 'applied', result: { outcome: 'started' }, ...change };
          changeReceipt.run(stableJson({ key: inboxKey, value: stableJson(prior) }), archive, inboxKey);
          f.store.put(moved, { ...prior, targetId: target.targetId });
        });
      }
      expect(offer()).toEqual(original);
      security.close();
      const db = new Database(f.db.serialize()); databases.push(db);
      const restored = new RemoteStore(db, { deferSynchronization: true });
      const restarted = new RemoteSecurityCoordinator(restored, journal(), identity, 0);
      try {
        await restarted.available();
        const check = restarted.verifyExecutionCommit.bind(restarted);
        expect(restored.repairableMobileRun(localSessionId, target.targetId, deviceId, candidate, check)).toEqual(original);
        rejectDuplicate(restored);
        expect(restored.beginRun(localSessionId, 'follow-up', 'next-command').runId).toBe('follow-up');
        restored.markExecutionDispatch(localSessionId, 'follow-up');
        restored.markRunDispatched(localSessionId);
        restored.updateRun(localSessionId, 'succeeded');
        expect(() => restored.beginRun(localSessionId, runId, 'replay')).toThrow('REMOTE_RUN_EVIDENCE_INVALID');
        expect(() => restored.beginRun(localSessionId, 'swapped-run', commandId)).toThrow('REMOTE_RUN_EVIDENCE_INVALID');
        expect(restored.repairableMobileRun(localSessionId, target.targetId, deviceId, candidate, check)).toEqual(original);
        expect(restored.beginRun(localSessionId).status).toBe('starting');
      } finally { restarted.close(); }
      expect(commit).toHaveBeenCalledOnce();
    } finally { security.close(); }
  });

  test('upgrades the latest legacy settings and operation routing without reviving stale account defaults', () => {
    const f = fixture(); f.add(); f.bind();
    f.store.put('settings:user:personal', { enabled: true, settingsVersion: '1' });
    const legacy = f.targets.activateLegacy({ owner, deviceId: 'device-a', legacyStates: [f.proof()] });
    f.store.put(`settings:${legacy.targetId}:user:personal`, { enabled: false, settingsVersion: '9' });
    f.store.put(`agentCatalogFailure:${legacy.targetId}:user:personal:device-a`, { code: 47019 });
    const entry = { owner, targetId: legacy.targetId, localSessionId: 's', remoteSessionId: f.store.sync('s')!.session_id,
      command: { commandId: 'command', claimId: 'claim', request: { payload: { text: 'original' } } }, state: 'unknown' };
    f.store.put(`inbox:${legacy.targetId}:command`, entry);
    f.store.put(`inputOperation:${legacy.targetId}:command`, { phase: 'model_applied', afterVersion: '3' });
    f.store.put('inputFence:s', { operationId: 'command', syncTargetId: legacy.targetId, target: { inputModel: 'original-model' } });
    const upgraded = f.activate(spaceA, { legacyStates: [f.proof()] });
    expect(f.store.get(`settings:${upgraded.targetId}:user:personal`)).toEqual({ enabled: false, settingsVersion: '9' });
    expect(f.store.get(`agentCatalogFailure:${upgraded.targetId}:user:personal:device-a`)).toEqual({ code: 47019 });
    expect(f.store.get(`inbox:${legacy.targetId}:command`)).toBeNull();
    expect(f.store.get(`inbox:${upgraded.targetId}:command`)).toEqual({ ...entry, targetId: upgraded.targetId });
    expect(f.store.get(`inputOperation:${legacy.targetId}:command`)).toBeNull();
    expect(f.store.get(`inputOperation:${upgraded.targetId}:command`)).toEqual({ phase: 'model_applied', afterVersion: '3' });
    expect(f.store.get<any>('inputFence:s')).toMatchObject({ syncTargetId: upgraded.targetId, target: { inputModel: 'original-model' } });
  });

  test('rejects regressed, ahead, wrong-device and wrong-epoch legacy state', () => {
    const f = fixture(); f.add(); f.bind();
    for (const change of [{ lastSourceSeq: '4' }, { lastSourceSeq: '9' }, { lastSeq: '11' }, { deviceId: 'wrong' }, { streamEpoch: 'wrong' }]) {
      expect(() => f.activate(spaceA, { legacyStates: [{ ...f.proof(), ...change }] })).toThrow('verified state');
      expect(f.targets.active(owner)).toBeNull();
    }
  });

  test('does not attach orphaned or differently mapped legacy commands to a newly verified target', () => {
    const f = fixture(); f.add(); f.bind();
    const orphan = { owner, localSessionId: null, remoteSessionId: null, state: 'unknown', command: { commandId: 'create' } };
    const mismatch = { ...orphan, localSessionId: 's', remoteSessionId: 'another-remote-session' };
    f.store.put('inbox:orphan', orphan); f.store.put('inbox:mismatch', mismatch);
    f.activate(spaceA, { legacyStates: [f.proof()] });
    expect(f.store.get('inbox:orphan')).toEqual(orphan); expect(f.store.get('inbox:mismatch')).toEqual(mismatch);
    const empty = fixture(); empty.store.put('inbox:orphan', orphan); empty.activate();
    expect(empty.store.get('inbox:orphan')).toEqual(orphan);
  });

  test('does not reinterpret a restored data generation as an independently empty service', () => {
    const f = fixture(); f.add(); f.activate();
    expect(() => f.activate({ ...spaceA, dataGeneration: '2' }, { bootstrap: true })).toThrow('generation requires recovery');
    expect(f.targets.active(owner)!.targetId).toBe(remoteSyncTargetId(spaceA, owner));
  });

  test('switches only the current owner and never creates a fresh mapping for a local deletion', () => {
    const f = fixture(); f.add(); f.add('other', other); f.activate();
    const unrelated = f.store.sync('other');
    f.store.put('localGcDeleted:s', { owner, localSessionId: 's', completionReceipt: { receiptDigest: 'keep' } });
    f.activate(spaceB, { bootstrap: true });
    expect(f.store.sync('other')).toEqual(unrelated); expect(f.store.sync('s')).toBeNull();
    expect(f.store.get<any>('localGcDeleted:s').completionReceipt.receiptDigest).toBe('keep');
  });

  test('rolls back archives, working sets, execution tags and active identity together on disk failure', () => {
    const f = fixture(); f.add(); const first = f.activate(); f.bind('s', first.targetId);
    f.store.put('import:s', { importId: 'keep' }); const original = f.store.sync('s');
    f.db.exec(`CREATE TRIGGER fail_target BEFORE INSERT ON remote_sync_target_active WHEN NEW.target_id='${remoteSyncTargetId(spaceB, owner)}' BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;`);
    expect(() => f.activate(spaceB, { bootstrap: true })).toThrow('disk unavailable');
    expect(f.targets.active(owner)!.targetId).toBe(first.targetId); expect(f.store.sync('s')).toEqual(original);
    expect(f.store.get('import:s')).toEqual({ importId: 'keep' });
    expect(f.db.prepare('SELECT count(*) AS n FROM remote_sync_target_archives').get()).toEqual({ n: 0 });
  });

  test('new target retains old history locally without publishing its content or execution identities', () => {
    const f = fixture(); f.add(); const first = f.activate();
    const run = f.store.beginRun('s', 'old-run', 'old-command');
    f.store.put(`inputRun:${run.runId}`, { input: { text: 'original input', attachments: [{ assetId: 'old-asset', version: '1', fileName: 'source.pdf' }] }, inputModel: { candidateId: 'old-model' } });
    f.store.put('workspace:s', 'old-workspace'); f.store.put('inputModel:s', { candidateId: 'old-model' });
    f.store.put(`approval:s:approval`, { approvalId: 'approval', runId: run.runId, status: 'pending', remoteAllowed: true });
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES ('m','s','user','raw prompt',?,2,1)")
      .run(stableJson({ remoteRunId: run.runId, remoteCommandId: 'old-command' })));
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES ('orphan','s','assistant','orphan history',?,3,2)")
      .run(stableJson({ remoteCommandId: 'old-command-without-run' })));
    f.activate(spaceB, { bootstrap: true });
    expect(f.store.sync('s')).toBeNull();
    expect(f.db.prepare("SELECT content FROM cowork_messages WHERE id='m'").get()).toEqual({ content: 'raw prompt' });
    expect(f.db.prepare("SELECT content FROM cowork_messages WHERE id='orphan'").get()).toEqual({ content: 'orphan history' });
    expect(f.store.pending('s')).toEqual([]);
    expect(f.store.run('s')!.runId).toBe(run.runId);
    expect(f.store.get(`syncRunTarget:${run.runId}`)).toBe(first.targetId);
    expect(f.store.get<any>(`approval:s:approval`).remoteAllowed).toBe(true);
  });

  test('does not publish an old worker after A to B to A even when the target and source position match again', () => {
    const f = fixture(); f.add(); f.activate();
    const work = f.store.nextProjectionWork()!; expect(work).not.toBeNull();
    f.activate(spaceB, { bootstrap: true }); f.activate(spaceA);
    expect(f.store.projectionWorkCurrent(work)).toBe(false);
  });

  test('synchronizes the local deletion back to A without applying the closing receipt or ACK from B', () => {
    const f = fixture(); f.add(); const first = f.activate(); f.bind('s', first.targetId);
    const before = f.store.sync('s')!;
    f.store.put('import:s', { importId: 'pending-a', expectedStreamEpoch: before.stream_epoch, environment: first.targetId });
    f.db.prepare('INSERT INTO remote_projection VALUES (?,?,?,?,?)').run('s', 'session', 'old', 1, stableJson({ eventType: 'session.upsert', payload: { session: { title: 'historical' } } }));
    f.activate(spaceB, { bootstrap: true });
    // Seed a pre-fix copied mapping to preserve recovery coverage for already duplicated history.
    f.db.prepare('INSERT INTO remote_sync(local_id,session_id,device_id,sync_environment) VALUES (?,?,?,?)')
      .run('s', 'legacy-copied-b', 'device-b', remoteSyncTargetId(spaceB, owner));
    const second = f.store.sync('s')!;
    const closed = { receiptId: 'b-receipt', receiptDigest: 'b-hash', ackSourceSeq: 0 };
    f.store.put('deletionClosed:s', closed);
    f.store.put('localGcDeleted:s', { owner, localSessionId: 's', sessionId: second.session_id, deviceId: second.device_id,
      environment: second.sync_environment, streamEpoch: second.stream_epoch, completionReceipt: { receiptDigest: 'b-hash' },
      deletedAt: 1000, deleteRevision: 287, sourceHighWatermark: second.source_seq, ackAt: null, ackSourceSeq: null, phase: 'eligible' });
    f.store.transaction(() => f.db.prepare("DELETE FROM cowork_sessions WHERE id='s'").run());
    expect(f.store.isSyncClosed('s')).toBe(true);
    f.activate(spaceA);
    expect(f.store.isSyncClosed('s')).toBe(false);
    expect(f.store.nextProjectionWork()?.sessionId).toBe('s');
    f.store.project('s');
    expect(f.store.snapshot('s').records.map(record => record.eventType)).toEqual(['session.deleted']);
    expect(f.store.sync('s')!.ack_seq).toBe(before.ack_seq);
    expect(f.store.sync('s')!.stream_epoch).toBe(before.stream_epoch);
    expect(f.store.get<any>('import:s').importId).toBe('pending-a');
    expect(f.store.get('deletionClosed:s')).toEqual(closed);
    expect(() => f.store.assertNoDeletionEffect('s')).toThrow('DELETION_IN_PROGRESS');
  });

  test('never restores an archived mapping into a session now owned by another account', () => {
    const f = fixture(); f.add(); f.activate(); f.activate(spaceB, { bootstrap: true });
    f.db.prepare("UPDATE cowork_session_ownership SET owner_user_id=? WHERE session_id='s'").run(other.userId);
    const mapping = f.store.sync('s');
    expect(() => f.activate(spaceA)).toThrow('ownership changed');
    expect(f.targets.active(owner)!.targetId).toBe(remoteSyncTargetId(spaceB, owner));
    expect(f.store.sync('s')).toEqual(mapping);
  });

  test('refuses missing or damaged recovery archives instead of assigning replacement session ids', () => {
    for (const damage of ['manifest', 'row', 'content']) {
      const f = fixture(); f.add(); const first = f.activate(); f.activate(spaceB, { bootstrap: true });
      const active = f.store.sync('s');
      if (damage === 'manifest') f.db.prepare('DELETE FROM remote_sync_target_archive_manifests WHERE target_id=?').run(first.targetId);
      else if (damage === 'row') f.db.prepare("DELETE FROM remote_sync_target_archives WHERE target_id=? AND table_name='remote_sync'").run(first.targetId);
      else f.db.prepare("UPDATE remote_sync_target_archives SET row_json='{}' WHERE target_id=? AND table_name='remote_sync'").run(first.targetId);
      expect(() => f.activate(spaceA)).toThrow('archive is missing or damaged');
      expect(f.db.prepare('SELECT reason FROM remote_sync_target_recovery_failures WHERE target_id=?').get(first.targetId)).toMatchObject({
        reason: damage === 'manifest' ? 'manifest_missing' : damage === 'row' ? 'row_count_mismatch' : 'digest_mismatch',
      });
      expect(() => f.activate(spaceA)).toThrow('archive is missing or damaged');
      expect(f.store.sync('s')).toEqual(active); expect(f.targets.active(owner)!.targetId).toBe(remoteSyncTargetId(spaceB, owner));
    }
  });

  test('distinguishes a valid empty archive without copying later sessions from the other target', () => {
    const f = fixture(); const first = f.activate(); f.activate(spaceB, { bootstrap: true });
    expect(f.db.prepare('SELECT row_count FROM remote_sync_target_archive_manifests WHERE target_id=?').get(first.targetId)).toEqual({ row_count: 0 });
    f.add('later');
    const later = f.store.sync('later');
    expect(f.activate(spaceA).kind).toBe(RemoteSyncTargetActivationKind.Restored);
    expect(f.store.sync('later')).toBeNull();
    f.activate(spaceB);
    expect(f.store.sync('later')).toEqual({ ...later, sync_environment: remoteSyncTargetId(spaceB, owner) });
  });
});


describe('per-session synchronization admission', () => {
  test('keeps unverified legacy bytes while independently admitting a verified task', () => {
    const f = fixture(); f.add('good'); f.add('bad'); f.bind('good'); f.bind('bad');
    f.store.put('import:bad', { importId: 'original', fileSet: 'bad-spool' });
    f.db.prepare('INSERT INTO remote_projection_publications VALUES (?,?,?,?,?)').run('bad', '/private/bad-publication', 5, 1, 'hash');
    const before = f.store.sync('bad');
    const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof('good')] });
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 'good')).toBe(true);
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 'bad')).toBe(false);
    expect(f.store.sync('bad')).toEqual(before); expect(f.store.sync('good')!.ack_seq).toBe(5);
    expect(f.targets.hasPendingAdmissions(owner, target.targetId)).toBe(true);
    expect(archivedRemoteSyncReferences(f.store).importFileSets.has('bad-spool')).toBe(true);
    expect(archivedRemoteSyncReferences(f.store).paths.has('/private/bad-publication')).toBe(true);
    expect(archivedRemoteSyncReferences(f.store, true).paths.has('/private/bad-publication')).toBe(true);
    expect(archivedRemoteSyncReferences(f.store, true).importFileSets.size).toBe(0);
    const evidence = f.db.prepare('SELECT row_json FROM remote_sync_admission_evidence WHERE table_name=? AND row_key=?').get('remote_state', 'import:bad');
    f.targets.admitLegacySession(owner, 'device-a', target.targetId, f.proof('bad'));
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 'bad')).toBe(true);
    expect(f.store.sync('bad')!.ack_seq).toBe(5); expect(f.store.get('import:bad')).toEqual({ importId: 'original', fileSet: 'bad-spool' });
    expect(f.db.prepare('SELECT row_json FROM remote_sync_admission_evidence WHERE table_name=? AND row_key=?').get('remote_state', 'import:bad')).toEqual(evidence);
    expect(f.targets.hasPendingAdmissions(owner, target.targetId)).toBe(false);
  });

  test('quarantines malformed task evidence without retagging its run or stopping another task', () => {
    const f = fixture(); f.add('good'); f.add('bad'); f.bind('good'); f.bind('bad');
    f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run('run:bad', '{damaged');
    const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof('bad'), f.proof('good')] });
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 'good')).toBe(true);
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 'bad')).toBe(false);
    expect(f.store.sync('bad')!.sync_environment).toBe('https://former.example');
    expect(f.db.prepare('SELECT value FROM remote_state WHERE key=?').get('run:bad')).toEqual({ value: '{damaged' });
    expect(f.db.prepare('SELECT admission FROM remote_sync_session_admissions WHERE local_session_id=?').get('bad')).toEqual({ admission: 'quarantined' });
  });

  test('transfers only the verified task inbox and file routing with the admission transaction', () => {
    const f = fixture(); f.add('good'); f.add('bad'); f.bind('good'); f.bind('bad');
    for (const localSessionId of ['good', 'bad']) {
      f.store.put(`inbox:${localSessionId}`, { owner, localSessionId, remoteSessionId: f.store.sync(localSessionId)!.session_id,
        state: 'unknown', command: { commandId: localSessionId } });
      f.store.put(`desktopAsset:${localSessionId}:0`, { owner, localSessionId, deviceId: 'device-a', environment: 'https://former.example', uploadRequestId: `original-${localSessionId}` });
    }
    const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof('good')] });
    expect(f.store.get<any>('inbox:good').targetId).toBe(target.targetId);
    expect(f.store.get<any>('inbox:bad').targetId).toBeUndefined();
    expect(f.store.get<any>('desktopAsset:good:0').environment).toBe(target.targetId);
    expect(f.store.get<any>('desktopAsset:bad:0').environment).toBe('https://former.example');
  });

  test('an unattributable malformed inbox closes the control dependency without stopping verified content', () => {
    const f = fixture(); f.add(); f.bind();
    f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run('inbox:unattributable', '{damaged');
    const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof()] });
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 's')).toBe(true);
    expect(f.targets.controlAdmissionBlocked(owner, target.targetId)).toBe(true);
    expect(() => archivedRemoteSyncReferences(f.store)).toThrow();
    expect(() => archivedRemoteSyncReferences(f.store, true)).not.toThrow();
    expect(f.db.prepare('SELECT value FROM remote_state WHERE key=?').get('inbox:unattributable')).toEqual({ value: '{damaged' });
  });

  test('does not archive or impose control barriers from another identified account target', () => {
    const f = fixture(); f.add(); f.bind();
    const otherTarget = f.targets.activate({ ...input(spaceA, other), allowPartialLegacy: true });
    const key = `inbox:${otherTarget.targetId}:other`;
    f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run(key, '{damaged');
    f.store.put('inbox:other-owner', { owner: other, localSessionId: null, command: { commandId: 'other' } });
    const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof()] });
    expect(f.targets.controlAdmissionBlocked(owner, target.targetId)).toBe(false);
    expect(f.db.prepare('SELECT 1 FROM remote_sync_admission_evidence WHERE archive_id=? AND row_key=?').get(`admission:${target.targetId}`, key)).toBeUndefined();
  });

  test('missing admission evidence is not interpreted as a successful legacy verification', () => {
    const f = fixture(); f.add(); f.bind();
    const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof()] });
    f.db.prepare('DELETE FROM remote_sync_session_admissions WHERE local_session_id=?').run('s');
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 's')).toBe(false);
    expect(f.targets.hasPendingAdmissions(owner, target.targetId)).toBe(true);
    f.add('new-local');
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 'new-local')).toBe(true);
  });

  test('pages pending admissions without hiding clean legacy tasks or losing missing ledger rows', () => {
    const f = fixture();
    for (let i = 0; i < 55; i++) { const id = `task-${String(i).padStart(2, '0')}`; f.add(id); f.bind(id); }
    const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof('task-01')] });
    f.db.prepare('DELETE FROM remote_sync_session_admissions WHERE local_session_id=?').run('task-00');
    const first = f.targets.pendingAdmissionSessionIds(owner, target.targetId, '', 1000);
    expect(first).toHaveLength(50); expect(first[0]).toBe('task-00'); expect(first).not.toContain('task-01');
    const second = f.targets.pendingAdmissionSessionIds(owner, target.targetId, first[first.length - 1]);
    expect(second).toEqual(['task-51', 'task-52', 'task-53', 'task-54']);
    expect(f.targets.pendingAdmissionSessionIds(other, target.targetId)).toEqual([]);
  });

  test('never admits a service active import without its original local operation', () => {
    for (const known of [false, true]) {
      const f = fixture(); f.add(); f.bind();
      const proof = { ...f.proof(), activeImport: { importId: 'original' } };
      if (known) f.store.put('import:s', { importId: 'original', beginAttempted: true });
      const target = f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [proof] });
      expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 's')).toBe(known);
      expect(f.store.sync('s')!.ack_seq).toBe(5);
    }
  });

  test.each(['rows', 'bytes'])('defers oversized legacy admission before changing original evidence (%s)', mode => {
    const f = fixture(); f.add(); f.bind(); const before = f.store.sync('s');
    if (mode === 'rows') f.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<2001)
      INSERT INTO remote_state SELECT 'budget:'||x, '{}' FROM n`);
    else f.store.put('import:s', { original: 'x'.repeat(1024 * 1024) });
    const originalCount = f.db.prepare('SELECT count(*) AS n FROM remote_state').get();
    let failure: unknown;
    try { f.activate(spaceA, { allowPartialLegacy: true }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(RemoteSyncAdmissionBudgetError);
    expect((failure as RemoteSyncAdmissionBudgetError).targetId).toBe(remoteSyncTargetId(spaceA, owner));
    expect(f.targets.active(owner)).toBeNull(); expect(f.store.sync('s')).toEqual(before);
    expect(f.db.prepare('SELECT count(*) AS n FROM remote_state').get()).toEqual(originalCount);
    expect(f.db.prepare('SELECT count(*) AS n FROM remote_sync_admission_evidence').get()).toEqual({ n: 0 });
  });

  test.each(['remote_sync_target_archives', 'remote_sync_admission_evidence'])('does not treat malformed archived publication paths as unreferenced (%s)', table => {
    const f = fixture();
    for (const path of [undefined, null, 42, 'relative/staging']) {
      const row = path === undefined ? { session_id: 's' } : { session_id: 's', path };
      f.db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?,?,?,?)`).run('target', 'remote_projection_publications', 1, stableJson(row));
      expect(() => archivedRemoteSyncReferences(f.store)).toThrow('publication path is invalid');
    }
  });

  test('partial admission rolls back evidence, mapping and target together on persistence failure', () => {
    const f = fixture(); f.add(); f.bind(); const before = f.store.sync('s');
    f.db.exec("CREATE TRIGGER fail_admission BEFORE UPDATE ON remote_sync_session_admissions BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;");
    expect(() => f.activate(spaceA, { allowPartialLegacy: true, legacyStates: [f.proof()] })).toThrow('disk unavailable');
    expect(f.targets.active(owner)).toBeNull(); expect(f.store.sync('s')).toEqual(before);
    expect(f.db.prepare('SELECT count(*) AS n FROM remote_sync_admission_evidence').get()).toEqual({ n: 0 });
  });

  test('does not reinterpret unverified legacy history during a target switch', () => {
    const f = fixture(); f.add(); f.bind(); const before = f.store.sync('s');
    const target = f.activate(spaceA, { allowPartialLegacy: true });
    expect(() => f.activate(spaceB, { bootstrap: true, allowPartialLegacy: true })).toThrow('Unverified synchronization history');
    expect(f.targets.active(owner)!.targetId).toBe(target.targetId); expect(f.store.sync('s')).toEqual(before);
    expect(f.activate(spaceA, { allowPartialLegacy: true }).kind).toBe(RemoteSyncTargetActivationKind.Unchanged);
  });

  test('admits truly local execution without inventing a remote receipt', () => {
    const f = fixture(); f.add(); f.store.beginRun('s', 'local-run');
    const target = f.activate(spaceA, { allowPartialLegacy: true });
    expect(f.targets.isAdmitted(owner, 'device-a', target.targetId, 's')).toBe(true);
    expect(f.store.sync('s')!.ack_seq).toBe(0);
    expect(f.store.get('syncRunTarget:local-run')).toBe(target.targetId);
  });

  test('does not stamp syncRunTarget on local-only sessions so opting into cloud sync on another target succeeds', () => {
    const f = fixture();
    const first = f.activate(spaceA, { bootstrap: true });
    f.store.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions(id,title,created_at,updated_at,status) VALUES ('local-only','Local only',1,1,'idle')").run();
      f.store.assignNew('local-only', owner, 'local_create', undefined, undefined, false);
    });
    f.store.beginRun('local-only', 'local-only-run');
    expect(f.store.get('syncRunTarget:local-only-run')).toBeNull();

    const second = f.activate(spaceB, { bootstrap: true });
    expect(second.targetId).not.toBe(first.targetId);
    f.store.publicationOrigins.setRouteProvider(() => 'https://prod.example');
    f.store.publicationOrigins.setCurrentTargetProvider(() => ({ owner, route: 'https://prod.example', dataSpaceId: spaceB.dataSpaceId }));
    f.store.publicationOrigins.confirm(owner, 'https://prod.example', spaceB, second.targetId);
    f.store.transaction(() => f.store.enableCloudSyncForOwned('local-only', owner));
    expect(f.targets.isAdmitted(owner, second.deviceId, second.targetId, 'local-only')).toBe(true);
  });
});


test('task admission seeks its own evidence without decoding unrelated keyspace', () => {
  const f = fixture(); f.add('good'); f.add('bad');
  f.db.transaction(() => {
    for (let i = 0; i < 6000; i++) f.db.prepare('INSERT INTO remote_state VALUES (?,?)')
      .run(`unrelated:${i}`, JSON.stringify({ localSessionId: 'other-history', detail: 'retained' }));
  })();
  const admissions = new RemoteSyncAdmissionStore(f.store), parse = vi.spyOn(JSON, 'parse');
  try {
    expect(admissions.isPristine(f.store.sync('good')!)).toBe(true);
    admissions.validateAssociated(owner, 'device-a', 'target', f.store.sync('good')!);
    expect(parse.mock.calls.length).toBeLessThan(20);
  } finally { parse.mockRestore(); }
  f.store.put('inbox:unknown', { localSessionId: 'bad', owner, remoteSessionId: f.store.sync('bad')!.session_id });
  expect(admissions.isPristine(f.store.sync('bad')!)).toBe(false);
  expect(admissions.isPristine(f.store.sync('good')!)).toBe(true);
  f.db.prepare("UPDATE remote_state SET value='{' WHERE key='inbox:unknown'").run();
  expect(admissions.isPristine(f.store.sync('good')!)).toBe(false);
});

test('an oversized associated record cannot be mistaken for an absent record', () => {
  const f = fixture(); f.add('bad'); f.add('good');
  const raw = JSON.stringify({ localSessionId: 'bad', detail: 'x'.repeat(1024 * 1024) });
  f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run('inbox:large', raw);
  const admissions = new RemoteSyncAdmissionStore(f.store);
  expect(() => admissions.validateAssociated(owner, 'device-a', 'target', f.store.sync('bad')!)).toThrow(RemoteSyncAdmissionBudgetError);
  expect(() => admissions.validateAssociated(owner, 'device-a', 'target', f.store.sync('good')!)).not.toThrow();
  expect(admissions.isPristine(f.store.sync('good')!)).toBe(true);
  expect(f.db.prepare("SELECT value FROM remote_state WHERE key='inbox:large'").get()).toEqual({ value: raw });
});


test('explicit registration replacement archives old transport state without inheriting commands or changing local tasks', () => {
  const f = fixture(); f.add(); const old = f.activate(); f.bind('s', old.targetId);
  f.store.put(`inbox:${old.targetId}:command`, { targetId: old.targetId, owner, localSessionId: 's',
    remoteSessionId: f.store.sync('s')!.session_id, state: 'prepared', command: { commandId: 'command' } });
  const original = f.store.sync('s')!;
  const local = f.db.prepare('SELECT * FROM cowork_sessions').all();
  expect(() => f.targets.activate({ ...input(), deviceId: 'replacement' })).toThrow('device or owner changed');
  const request = { ...input(), deviceId: 'replacement', registrationScope: 'new-installation' };
  const next = f.targets.activate(request);
  expect(next.targetId).not.toBe(old.targetId);
  expect(f.store.sync('s')!.device_id).toBe('replacement');
  expect(f.store.sync('s')!.session_id).not.toBe(original.session_id);
  expect(f.store.sync('s')!.ack_seq).toBe(0);
  expect(f.db.prepare('SELECT * FROM cowork_sessions').all()).toEqual(local);
  expect(f.store.get<any>(`inbox:${old.targetId}:command`).targetId).toBe(old.targetId);
  expect(f.store.get(`inbox:${next.targetId}:command`)).toBeNull();
  expect(f.db.prepare("SELECT row_json FROM remote_sync_target_archives WHERE target_id=? AND table_name='remote_sync'").get(old.targetId)).toBeTruthy();
  expect(new RemoteSyncTargetStore(f.store).activate(request).targetId).toBe(next.targetId);
});

describe('admission query plans, budget model, and time-sliced batching', () => {
  test('archivePage uses INTEGER PRIMARY KEY rowid scans without TEMP B-TREE and history/tagExecution avoid full table scans', () => {
    const f = fixture();
    f.db.exec('CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_id ON cowork_messages(session_id)');
    f.add('s1');
    f.db.prepare("INSERT INTO remote_outbox VALUES ('s1', 1, '{}')").run();
    const owned = "SELECT session_id FROM cowork_session_ownership WHERE owner_user_id=? AND owner_scope_key=? AND ownership_status='confirmed'";
    const archivePlan = f.db.prepare(
      `EXPLAIN QUERY PLAN SELECT rowid AS evidence_rowid, COALESCE(octet_length("event_json"),0) AS bytes, session_id AS source_key
       FROM remote_outbox WHERE rowid>? AND +session_id IN (${owned}) ORDER BY rowid LIMIT 256`,
    ).all(0, owner.userId, owner.scopeKey) as Array<{ detail: string }>;
    expect(archivePlan.some(step => step.detail.includes('INTEGER PRIMARY KEY'))).toBe(true);
    expect(archivePlan.some(step => step.detail.includes('TEMP B-TREE'))).toBe(false);

    const historyPlan = f.db.prepare(
      'EXPLAIN QUERY PLAN SELECT value FROM remote_state WHERE key>=? AND key<?',
    ).all('runHistory:s1:', 'runHistory:s1;') as Array<{ detail: string }>;
    expect(historyPlan.some(step => step.detail.includes('SEARCH remote_state USING INDEX'))).toBe(true);
    expect(historyPlan.some(step => step.detail.includes('SCAN remote_state'))).toBe(false);

    const messagePlan = f.db.prepare(
      `EXPLAIN QUERY PLAN SELECT DISTINCT session_id, json_extract(metadata,'$.remoteRunId') AS run_id
       FROM cowork_messages
       WHERE session_id IN (SELECT value FROM json_each(?)) AND session_id IN (${owned})
         AND instr(metadata,'remoteRunId')>0 AND json_valid(metadata) AND json_type(metadata,'$.remoteRunId')='text'`,
    ).all(JSON.stringify(['s1']), owner.userId, owner.scopeKey) as Array<{ detail: string }>;
    expect(messagePlan.some(step => step.detail.includes('idx_cowork_messages_session_id'))).toBe(true);
  });

  test('ordinary local cowork_messages without remoteRunId do not trigger false budget deferral within the covering cap', () => {
    const f = fixture();
    f.db.exec('CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_id ON cowork_messages(session_id)');
    f.add('s1');
    f.store.transaction(() => {
      const insert = f.db.prepare('INSERT INTO cowork_messages VALUES (?,?,?,?,?,?,?)');
      for (let i = 0; i < 3000; i++) {
        insert.run(`m-${i}`, 's1', 'user', 'hello', '{"local":true}', i, i);
      }
    });
    const result = f.activate(spaceA, { allowPartialLegacy: true });
    expect(result.kind).toBe(RemoteSyncTargetActivationKind.Claimed);
    expect(f.targets.isAdmitted(owner, result.deviceId, result.targetId, 's1')).toBe(true);
  });

  test('completes time-sliced incremental admission rapidly on 250 sessions and 25,000 messages with progress and scheduling parity', () => {
    const f = fixture();
    f.db.exec('CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_id ON cowork_messages(session_id)');
    f.store.transaction(() => {
      const insertSession = f.db.prepare("INSERT INTO cowork_sessions(id,title,created_at,updated_at,status) VALUES (?,?,1,1,'idle')");
      const insertMessage = f.db.prepare('INSERT INTO cowork_messages VALUES (?,?,?,?,?,?,?)');
      for (let s = 0; s < 250; s++) {
        const id = `sess-${String(s).padStart(3, '0')}`;
        insertSession.run(id, id);
        f.store.assignNew(id, owner, 'local_create');
        for (let m = 0; m < 100; m++) {
          insertMessage.run(`${id}-m-${m}`, id, 'user', 'msg', '{}', m, m);
        }
      }
      for (let i = 0; i < 2500; i++) {
        f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run(`unrelated:${i}`, '{"ok":true}');
      }
    });

    // Exceeds 2,000 remote_state rows -> defers cleanly to incremental admission
    expect(() => f.activate(spaceA, { allowPartialLegacy: true })).toThrow(RemoteSyncAdmissionBudgetError);
    const targetId = remoteSyncTargetId(spaceA, owner);

    const started = performance.now();
    let result = null;
    let steps = 0;
    let sawValidatingProgress = false;
    while (!result && steps < 200) {
      result = f.targets.resumeAdmission(input());
      steps++;
      const progress = f.targets.admissionProgress(owner, targetId);
      if (progress && progress.phase === 'validating' && progress.total === 250) {
        sawValidatingProgress = true;
      }
    }
    const elapsedMs = performance.now() - started;

    expect(result?.targetId).toBe(targetId);
    expect(sawValidatingProgress).toBe(true);
    expect(elapsedMs).toBeLessThan(3000);
    expect(f.targets.admissionProgress(owner, targetId)).toBeNull();
    expect(f.targets.isAdmitted(owner, 'device-a', targetId, 'sess-000')).toBe(true);
    expect(f.targets.isAdmitted(owner, 'device-a', targetId, 'sess-249')).toBe(true);
    // Completion path restored scheduling into remote_dirty just like activatePartial
    expect(f.db.prepare("SELECT 1 FROM remote_dirty WHERE session_id='sess-000'").get()).toBeTruthy();
  });
});
