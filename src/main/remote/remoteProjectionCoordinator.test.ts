import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { build } from 'esbuild';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { RemoteExpertAvatar } from '../../shared/agent/avatar';
import { initializeLibraryTables } from '../library/libraryMigrations';
import { RemoteImportSnapshots } from './remoteImportSnapshots';
import { isTransientProjectionFailure, RemoteProjectionFailure } from './remoteProjectionCoordinator';
import { RemoteStore } from './remoteStore';
import { RemoteSyncTargetStore } from './remoteSyncTargetStore';
import { remoteTaskUsage } from './remoteTaskCredits';
import { RemoteTaskSyncState } from './remoteTaskSyncState';

const workerDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-projection-test-worker-'));
const workerPath = path.join(workerDirectory, 'worker.cjs');
const importWorker = path.join(workerDirectory, 'import.cjs');
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  await Promise.all([['remoteProjectionWorker.ts', workerPath], ['remoteImportSnapshotWorker.ts', importWorker]].map(([entry, outfile]) =>
    build({ entryPoints: [path.join(__dirname, entry)], bundle: true, platform: 'node', format: 'cjs', outfile,
    plugins: [{ name: 'native-sqlite', setup(builder) { builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: require.resolve('better-sqlite3'), external: true })); } }] })));
});
afterAll(() => fs.rmSync(workerDirectory, { recursive: true, force: true }));
const owner = { userId: 'A', scopeKey: 'personal' };
const dispose: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); for (const close of dispose.splice(0).reverse()) close(); });
function fixture(disk = true, withArtifacts = false, source = 'local_create') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-isolation-'));
  dispose.push(() => fs.rmSync(directory, { recursive: true, force: true }));
  const db = new Database(disk ? path.join(directory, 'core.sqlite') : ':memory:'); dispose.push(() => db.close());
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  if (withArtifacts) initializeLibraryTables(db);
  const store = new RemoteStore(db, { deferredProjection: true, projectionWorkerPath: workerPath }); store.setEnabledOwner(owner);
  store.transaction(() => {
    db.exec("INSERT INTO cowork_sessions VALUES('task','Task',1,1,'idle')"); store.assignNew('task', owner, source);
    db.exec("INSERT INTO cowork_messages VALUES('message','task','assistant','Original','{}',1,1)");
  });
  return { store, db, directory };
}

function addArtifact(db: Database.Database, id: string, sessionId: string, messageId: string): void {
  db.prepare(`INSERT INTO library_local_artifacts
    (id,path_key,file_path,file_name,extension,artifact_type,category,size_bytes,sort_time_ms,first_seen_at,last_seen_at,last_verified_at,created_at,updated_at)
    VALUES (?,?,?,?,?,'markdown','text',12,1,1,1,1,1,1)`).run(id, `/private/${id}.md`, `/private/${id}.md`, `${id}.md`, 'md');
  db.prepare(`INSERT INTO library_artifact_sessions
    (artifact_id,session_id,relation_kind,first_related_at,last_related_at,last_message_id,created_at,updated_at)
    VALUES (?,?,'created',1,1,?,1,1)`).run(id, sessionId, messageId);
}

describe('desktop core and remote projection isolation', () => {
  it('seals a completed mobile projection while later text waits and projects that text after release', async () => {
    const f = fixture(true, false, 'remote_command');
    f.store.bindRemote('task', 'remote', 'desktop'); f.store.setProjectionIdentity('test', owner, 'desktop');
    await f.store.flushProjections();
    const snapshots = new RemoteImportSnapshots(f.store, importWorker);
    const identity = snapshots.identity('task', owner, 'desktop', 'test', true);
    expect(identity.publishedPrefix).toBe(true);
    f.store.holdInitialProjection('task');
    try {
      f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='Newer' WHERE id='message'").run());
      f.store.refreshProjectionHints();
      expect(f.store.nextProjectionWork()).toBeNull();
      expect(() => snapshots.identity('task', owner, 'desktop', 'test')).toThrow('REMOTE_IMPORT_CONTEXT_CHANGED');
      const saved = await snapshots.create(randomUUID(), identity, () => true);
      const wire = await snapshots.read(saved.fileSet, saved.parts[0], () => true);
      expect(wire).toContain('Original');
      expect(wire).not.toContain('Newer');
      expect(snapshots.matches(identity)).toBe(true);
      // No prefix can outlive a privacy rebuild, publication in progress, deletion or loss of ownership.
      for (const change of [
        "INSERT INTO remote_privacy_rebuilds(session_id) VALUES('task')",
        "INSERT INTO remote_projection_publications VALUES('task','pending',1,1,'hash')",
        "DELETE FROM cowork_sessions WHERE id='task'",
        "UPDATE cowork_session_ownership SET ownership_status='quarantined' WHERE session_id='task'",
      ]) {
        expect(() => f.db.transaction(() => {
          f.db.exec(change);
          expect(snapshots.matches(identity)).toBe(false);
          throw new Error('rollback test mutation');
        })()).toThrow('rollback test mutation');
      }
    } finally { f.store.releaseInitialProjection('task'); await snapshots.dispose(); }
    await f.store.flushProjections();
    expect(f.store.sync('task')!.source_seq).toBeGreaterThan(Number(identity.sourceSeq));
    expect(snapshots.matches(identity)).toBe(false);
    const latest = snapshots.identity('task', owner, 'desktop', 'test', true);
    f.store.requireSnapshot('task', 'projection_changed');
    expect(snapshots.matches(latest)).toBe(false);
  });
  it('keeps a worker started before a migration from publishing into the changed stream', async () => {
    const f = fixture();
    const current = f.store.projectionWorkCurrent.bind(f.store);
    vi.spyOn(f.store, 'projectionWorkCurrent').mockImplementationOnce(work => {
      f.store.freezeMigration('task');
      return current(work);
    });
    await f.store.flushProjections();
    expect(f.store.sync('task')!.source_seq).toBe(0);
    f.store.unfreezeMigration('task');
    await f.store.flushProjections();
    expect(f.store.sync('task')!.source_seq).toBeGreaterThan(0);
  });
  it('preserves dirty work when an Agent changes before the history worker opens its snapshot', async () => {
    const f = fixture();
    const agent = { agentId: 'owned', name: 'Expert', kind: 'owned' as const, state: 'available' as const,
      version: '1', icon: null as string | null };
    f.store.setAgentSummaryResolver(() => ({ ...agent }));
    const capture = f.store.nextProjectionWork.bind(f.store);
    vi.spyOn(f.store, 'nextProjectionWork').mockImplementationOnce(() => {
      const work = capture();
      expect(work?.agent?.version).toBe('1');
      agent.version = '2';
      agent.icon = RemoteExpertAvatar.Default;
      f.db.prepare("UPDATE remote_session_revisions SET revision=revision+1 WHERE session_id='task'").run();
      return work;
    });
    await f.store.flushProjections();
    expect(f.store.sync('task')?.source_seq).toBe(0);
    expect(f.db.prepare("SELECT 1 FROM remote_dirty WHERE session_id='task'").get()).toBeDefined();
    await f.store.flushProjections();
    expect(f.store.snapshot('task').records.find(record => record.eventType === 'session.upsert')?.payload.session.agent).toEqual(agent);
  });
  it('treats only known context and worker cancellation failures as retryable', () => {
    expect(isTransientProjectionFailure(RemoteProjectionFailure.ContextChanged)).toBe(true);
    expect(isTransientProjectionFailure(RemoteProjectionFailure.WorkerExit)).toBe(true);
    for (const reason of ['REMOTE_PROJECTION_BUDGET', 'REMOTE_PROJECTION_PUBLICATION_INVALID', 'REMOTE_PROJECTION_FAILED', 'other']) {
      expect(isTransientProjectionFailure(reason)).toBe(false);
    }
  });
  it('keeps task usage identical to the captured main snapshot in a disk worker with a legacy command', async () => {
    const f = fixture();
    f.store.setReplyProjectionSupported(true);
    f.store.setTaskCreditsProjectionSupported(true);
    f.store.put('syncTargetHistory:task', { targetId: 'current', runIds: [] });
    f.store.put('inbox:current:legacy', { targetId: 'current', localSessionId: 'task' });
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES('user','task','user','Question',?,2,2)").run(JSON.stringify({
      remoteCommandId: 'legacy', turnUsage: { traceId: 'a'.repeat(32), status: 'settled', billingScope: 'personal',
        displayCreditsUsed: 4.84, requestCount: 1, failedRequestCount: 0, updatedAt: 1793854800000 },
    })));
    const captured = remoteTaskUsage(f.db, 'task');
    await f.store.flushProjections();
    const records = f.store.snapshot('task').records;
    expect(records.find(row => row.eventType === 'session.upsert')!.payload.session.taskUsage).toEqual(captured);
    expect(records.find(row => row.payload.message?.messageId === 'user')!.payload.message.turnUsage.displayCreditsUsed).toBe('4.84');
  });
  it('preserves the negotiated display-only model field through the isolated disk worker', async () => {
    const f = fixture(); f.store.setReplyProjectionSupported(true); f.store.setReplyModelLabelSupported(true);
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'").run(JSON.stringify({ model: 'deepseek-flash', modelPresetId: 'balanced' })));
    await f.store.flushProjections();
    const message = f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message;
    expect(message.modelLabel).toBe('快速（deepseek-flash）'); expect(message).not.toHaveProperty('inputModel');
    f.store.setReplyModelLabelSupported(false); await f.store.flushProjections();
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message).not.toHaveProperty('modelLabel');
  });
  it('re-encodes old content references on the disk worker when a credential is only in the final chunk', async () => {
    const f = fixture(); f.store.setReplyProjectionSupported(true);
    const secret = 'legacy-chunk-private', raw = 'a'.repeat(40000) + `\npassword=${secret}`;
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content=? WHERE id='message'").run(raw));
    await f.store.flushProjections();
    const message = f.store.snapshot('task').records.find(record => record.payload.message)!.payload.message;
    const block = message.blocks[0], format = block.contentRef.format;
    const old = (f.store as any).replyContent('task', message.messageId, block.blockId, format, raw);
    f.db.prepare(`UPDATE remote_projection SET hash='old',record_json=json_set(record_json,'$.payload.message.blocks[0].contentRef',json(?))
      WHERE session_id='task' AND object_key='message:message'`).run(JSON.stringify(old));
    f.db.prepare(`UPDATE remote_outbox SET event_json=json_set(event_json,'$.payload.message.blocks[0].contentRef',json(?))
      WHERE session_id='task' AND json_extract(event_json,'$.payload.message.messageId')='message'`).run(JSON.stringify(old));
    const original = f.store.pending('task');
    expect(f.store.replyContentUploads('task', original)[0].chunks.at(-1)?.text).toContain(secret);
    f.db.prepare("INSERT INTO remote_privacy_rebuilds(session_id) VALUES('task')").run();
    f.store.schedulePrivacySnapshot('task');
    expect(f.store.needsPrivacyRebuild('task')).toBe(true);
    expect(f.store.sync('task')).toMatchObject({ ack_seq: 0, needs_snapshot: 1 });
    await f.store.flushProjections();
    expect(f.store.needsPrivacyRebuild('task')).toBe(false);
    const fixed = f.store.replyContentUploads('task', f.store.snapshot('task').records)[0];
    expect(Number(fixed.version)).toBeGreaterThan(Number(old.version));
    expect(fixed.sha256).not.toBe(old.sha256);
    expect(fixed.chunks.map(chunk => chunk.text).join('')).toBe(raw.replace(secret, '[redacted]'));
    expect(f.store.pending('task').slice(0, original.length)).toEqual(original);
  });
  it('commits local messages before any worker projection and publishes off-thread', async () => {
    const f = fixture();
    expect(f.store.sync('task')?.source_seq).toBe(0);
    expect(f.store.snapshot('task').records).toEqual([]);
    expect(f.db.prepare('SELECT content FROM cowork_messages').get()).toEqual({ content: 'Original' });
    await f.store.flushProjections();
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message.blocks[0].text).toBe('Original');
    expect(f.store.sync('task')!.source_seq).toBeGreaterThan(0);
    expect(f.db.prepare('SELECT * FROM remote_dirty').all()).toEqual([]);
    expect(fs.readdirSync(path.join(f.directory, 'remote-projection-staging'))).toEqual([]);
  });
  it.each(['message', 'verification'])('publishes a new task within bounded turns while an old task keeps receiving %s updates', async change => {
    const f = fixture(true, true);
    addArtifact(f.db, 'old-artifact', 'task', 'message');
    f.store.transaction(() => {
      f.db.exec("INSERT INTO cowork_sessions VALUES('new-task','New task',2,2,'completed')");
      f.store.assignNew('new-task', owner, 'local_create');
      f.db.exec("INSERT INTO cowork_messages VALUES('new-message','new-task','assistant','New result','{}',2,1)");
    });
    for (const id of ['task', 'new-task']) f.store.bindRemote(id, f.store.sync(id)!.session_id, 'desktop');
    f.store.setProjectionIdentity('environment', owner, 'desktop');
    f.db.prepare('UPDATE remote_session_revisions SET dirty_at=1 WHERE session_id=?').run('task');
    f.db.prepare('UPDATE remote_session_revisions SET dirty_at=2 WHERE session_id=?').run('new-task');
    for (let turn = 0; turn < 4 && f.store.sync('new-task')!.source_seq === 0; turn++) {
      if (change === 'message') f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run(`Old update ${turn}`, 'message'));
      else f.db.prepare('UPDATE library_local_artifacts SET last_verified_at=? WHERE id=?').run(turn + 10, 'old-artifact');
      await f.store.flushProjections();
    }
    const snapshot = f.store.snapshot('new-task');
    expect(snapshot.records.filter(record => record.eventType === 'session.upsert')).toHaveLength(1);
    expect(snapshot.records.find(record => record.payload.message)?.payload.message.blocks[0].text).toBe('New result');
    const identity = new RemoteImportSnapshots(f.store).identity('new-task', owner, 'desktop', 'environment');
    expect(Number(identity.sourceSeq)).toBeGreaterThan(0);
    // Scheduling gives no cloud acknowledgement or execution permission.
    expect(f.store.sync('new-task')!.ack_seq).toBe(0);
    expect(f.store.sync('task')!.ack_seq).toBe(0);
  });
  it('recovers an isolated task after real current-revision publication without waiting for an impossible cloud ACK', async () => {
    const f = fixture(), tasks = new RemoteTaskSyncState(f.db);
    const context = { owner, target: 'target', deviceId: 'desktop' };
    f.store.setTaskProjectionEligibility(id => tasks.projectionEligible(context, id));
    f.store.recordProjectionFailure('task', 'REMOTE_PROJECTION_BUDGET');
    tasks.fail(context, 'task', { phase: 'isolated', scope: 'session', reason: 'REMOTE_PROJECTION_BUDGET' });
    expect(tasks.projectionEligible(context, 'task')).toBe(false);
    await f.store.flushProjections();
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    expect(f.store.sync('task')!.ack_seq).toBe(0);
    expect(f.db.prepare('SELECT clean_revision FROM remote_session_revisions WHERE session_id=?').get('task')).toEqual({ clean_revision: 0 });
    expect(tasks.health(context)).toMatchObject({ failedSessions: 1, isolatedSessions: 1 });
    tasks.reconcileProjectionFailures(context, () => true);
    expect(tasks.get(context, 'task')!.phase).toBe('reconciling');
    expect(f.store.sync('task')!.ack_seq).toBe(0);
  });
  it('does not inherit an old probe grant or publication result after the same task fails again', () => {
    const f = fixture(), tasks = new RemoteTaskSyncState(f.db);
    const context = { owner, target: 'target', deviceId: 'desktop' };
    f.store.setTaskProjectionEligibility(id => tasks.projectionEligible(context, id));
    f.store.recordProjectionFailure('task', 'REMOTE_PROJECTION_BUDGET');
    tasks.fail(context, 'task', { phase: 'isolated', scope: 'session', reason: 'REMOTE_PROJECTION_BUDGET' });
    expect(f.store.requestProjectionRecheck('task').accepted).toBe(true);
    f.store.refreshProjectionHints(); const work = f.store.nextProjectionWork()!;
    expect(work).toBeTruthy(); expect(tasks.projectionEligible(context, 'task')).toBe(true);
    f.store.recordProjectionFailure('task', 'REMOTE_PROJECTION_BUDGET');
    // Finite legacy retry timestamps and old recheck rows are not independent grants.
    f.db.prepare('INSERT OR REPLACE INTO remote_projection_rechecks VALUES(?,?)').run('task', 0);
    f.db.prepare('UPDATE remote_projection_failures SET retry_at=0 WHERE session_id=?').run('task');
    expect(tasks.projectionEligible(context, 'task')).toBe(false);
    f.store.finishProjection(work, f.store.projectionRevision('task'));
    expect(f.db.prepare('SELECT reason FROM remote_projection_failures WHERE session_id=?').get('task')).toBeTruthy();
    expect(f.store.requestProjectionRecheck('task').accepted).toBe(true);
    expect(tasks.projectionEligible(context, 'task')).toBe(true);
    f.db.prepare('UPDATE remote_sync SET sync_environment=? WHERE local_id=?').run('other-target', 'task');
    expect(tasks.projectionEligible(context, 'task')).toBe(false);
  });
  it('retains the failure when a real publication becomes stale and recovers only after publishing the latest revision', async () => {
    const f = fixture(), tasks = new RemoteTaskSyncState(f.db);
    const context = { owner, target: 'target', deviceId: 'desktop' };
    f.store.setTaskProjectionEligibility(id => tasks.projectionEligible(context, id));
    f.store.recordProjectionFailure('task', 'REMOTE_PROJECTION_BUDGET');
    tasks.fail(context, 'task', { phase: 'isolated', scope: 'session', reason: 'REMOTE_PROJECTION_BUDGET' });
    const current = f.store.projectionWorkCurrent.bind(f.store); let changed = false;
    vi.spyOn(f.store, 'projectionWorkCurrent').mockImplementation(work => {
      if (!changed && f.store.projectionPublishing('task')) {
        changed = true;
        f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='Newer' WHERE id='message'").run());
      }
      return current(work);
    });
    await f.store.flushProjections();
    expect(changed).toBe(true);
    expect(f.db.prepare('SELECT reason FROM remote_projection_failures WHERE session_id=?').get('task')).toBeTruthy();
    tasks.reconcileProjectionFailures(context, () => true);
    expect(tasks.get(context, 'task')!.phase).toBe('isolated');
    await f.store.flushProjections();
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message.blocks[0].text).toBe('Newer');
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    tasks.reconcileProjectionFailures(context, () => true);
    expect(tasks.get(context, 'task')!.phase).toBe('reconciling');
  });
  it('finishes an admitted publication when only the next scheduling deadline changes', async () => {
    const f = fixture(), taskSync = new RemoteTaskSyncState(f.db);
    const context = { owner, target: 'target', deviceId: 'desktop' };
    f.store.setTaskProjectionEligibility(id => taskSync.projectionEligible(context, id));
    const current = f.store.projectionWorkCurrent.bind(f.store);
    vi.spyOn(f.store, 'projectionWorkCurrent').mockImplementation(work => {
      if (f.store.projectionPublishing('task')) taskSync.defer(context, 'task', 5000);
      return current(work);
    });
    await f.store.flushProjections();
    expect(taskSync.eligible(context, 'task')).toBe(false);
    expect(taskSync.projectionEligible(context, 'task')).toBe(true);
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    expect(f.store.projectionPublishing('task')).toBe(false);
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message.blocks[0].text).toBe('Original');
    expect(f.store.sync('task')!.ack_seq).toBe(0);
  });
  it('preserves a publication reservation across context cancellation and resumes only under its owner', async () => {
    const f = fixture();
    const current = f.store.projectionWorkCurrent.bind(f.store);
    const guard = vi.spyOn(f.store, 'projectionWorkCurrent').mockImplementation(work => {
      if (f.store.projectionPublishing('task')) f.store.setEnabledOwner(null);
      return current(work);
    });
    await f.store.flushProjections();
    const reservation = f.db.prepare('SELECT * FROM remote_projection_publications WHERE session_id=?').get('task') as { path: string };
    const highWater = f.store.sync('task')!.source_seq;
    expect(reservation).toBeTruthy(); expect(fs.existsSync(reservation.path)).toBe(true);
    expect(highWater).toBeGreaterThan(0); expect(f.store.sync('task')!.ack_seq).toBe(0);
    const failure = f.db.prepare('SELECT reason,retry_at FROM remote_projection_failures WHERE session_id=?').get('task') as { reason: string; retry_at: number };
    expect(failure.reason).toBe(RemoteProjectionFailure.ContextChanged);
    guard.mockRestore();
    vi.spyOn(Date, 'now').mockReturnValue(failure.retry_at + 1);
    await f.store.flushProjections();
    expect(f.db.prepare('SELECT * FROM remote_projection_publications WHERE session_id=?').get('task')).toEqual(reservation);
    f.store.setEnabledOwner(owner); await f.store.flushProjections();
    expect(f.store.projectionPublishing('task')).toBe(false);
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    expect(f.store.sync('task')!.source_seq).toBeGreaterThan(highWater);
    expect(f.store.sync('task')!.ack_seq).toBe(0);
    expect(f.store.sync('task')!.needs_snapshot).toBe(1);
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message.blocks[0].text).toBe('Original');
  });
  it('does not roll back a local mutation when a malformed projection fails', async () => {
    const f = fixture(); await f.store.flushProjections();
    f.db.prepare("UPDATE remote_projection SET record_json='{' WHERE object_key='message:message'").run();
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='Updated' WHERE id='message'").run());
    await f.store.flushProjections();
    expect(f.db.prepare('SELECT content FROM cowork_messages').get()).toEqual({ content: 'Updated' });
    expect(f.db.prepare('SELECT reason FROM remote_projection_failures WHERE session_id=?').get('task')).toBeTruthy();
    expect(f.db.prepare('SELECT 1 FROM remote_dirty').get()).toBeTruthy();
    expect(fs.readdirSync(path.join(f.directory, 'remote-projection-staging'))).toEqual([]);
  });
  it('rebuilds missing bodies without reusing reserved sequences or losing object identity', async () => {
    const f = fixture(); await f.store.flushProjections();
    const first = f.store.snapshot('task').records.find(row => row.payload.message)!.payload.message;
    const high = f.store.sync('task')!.source_seq + 20;
    f.db.prepare('UPDATE remote_sync SET source_seq=? WHERE local_id=?').run(high, 'task');
    f.db.prepare('INSERT INTO remote_projection_publications VALUES (?,?,?,?,?)').run('task', path.join(f.directory, 'missing.sqlite'), high, 1, 'missing');
    f.db.exec('DELETE FROM remote_projection; DELETE FROM remote_outbox; INSERT OR IGNORE INTO remote_dirty VALUES(\'task\')');
    await f.store.flushProjections();
    const rebuilt = f.store.snapshot('task').records.find(row => row.payload.message)!.payload.message;
    expect(rebuilt.ordinal).toBe(first.ordinal); expect(rebuilt.runId).toBe(first.runId); expect(rebuilt.commandId).toBe(first.commandId);
    expect(Number(rebuilt.revision)).toBeGreaterThan(Number(first.revision));
    expect(f.store.sync('task')!.source_seq).toBeGreaterThan(high);
    expect(f.store.sync('task')!.ack_seq).toBe(0); expect(f.store.sync('task')!.needs_snapshot).toBe(1);
    expect(f.store.pending('task').every(event => Number(event.sourceSeq) > high)).toBe(true);
  });
  it('isolates a corrupt interrupted publication and projects another dirty task without losing the original reservation', async () => {
    const f = fixture(), directory = path.join(f.directory, 'remote-projection-staging');
    fs.mkdirSync(directory); const original = path.join(directory, `${randomUUID()}.sqlite`);
    fs.writeFileSync(original, 'original publication evidence');
    f.db.prepare('UPDATE remote_sync SET source_seq=99 WHERE local_id=?').run('task');
    f.db.prepare('INSERT INTO remote_projection_publications VALUES (?,?,?,?,?)').run('task', original, 99, 1, 'original');
    f.db.prepare('INSERT OR REPLACE INTO remote_state VALUES (?,?)').run('snapshotEpoch:task', '{');
    f.store.transaction(() => {
      f.db.exec("INSERT INTO cowork_sessions VALUES('healthy','Healthy',1,1,'idle')"); f.store.assignNew('healthy', owner, 'local_create');
      f.db.exec("INSERT INTO cowork_messages VALUES('healthy-message','healthy','assistant','Keeps syncing','{}',1,1)");
    });
    f.db.prepare('UPDATE remote_session_revisions SET dirty_at=0 WHERE session_id=?').run('task');
    const evidence = f.db.prepare('SELECT * FROM remote_projection_publications WHERE session_id=?').get('task');
    await expect(f.store.flushProjections()).resolves.toBeUndefined();
    expect(f.store.snapshot('healthy').records.find(row => row.payload.message)?.payload.message.blocks[0].text).toBe('Keeps syncing');
    expect(f.db.prepare('SELECT * FROM remote_projection_publications WHERE session_id=?').get('task')).toEqual(evidence);
    expect(f.store.sync('task')).toMatchObject({ source_seq: 99, ack_seq: 0 });
    expect(f.db.prepare('SELECT value FROM remote_state WHERE key=?').get('snapshotEpoch:task')).toEqual({ value: '{' });
    expect(fs.readFileSync(original, 'utf8')).toBe('original publication evidence');
    expect(f.db.prepare('SELECT reason,retry_at FROM remote_projection_failures WHERE session_id=?').get('task')).toEqual({ reason: 'REMOTE_PROJECTION_PUBLICATION_INVALID', retry_at: Number.MAX_SAFE_INTEGER });
    expect(() => f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='Still locally usable' WHERE id='message'").run())).not.toThrow();
    await f.store.flushProjections();
    expect(f.db.prepare('SELECT * FROM remote_projection_publications WHERE session_id=?').get('task')).toEqual(evidence);
    expect(f.db.prepare('SELECT content FROM cowork_messages WHERE id=?').get('message')).toEqual({ content: 'Still locally usable' });
  });
  it('does not skip the next healthy page after isolating a full page of bad publication evidence', () => {
    const f = fixture();
    f.store.transaction(() => {
      for (let i = 0; i < 50; i++) {
        const id = `bad-${String(i).padStart(2, '0')}`;
        f.db.prepare("INSERT INTO cowork_sessions VALUES (?, 'Bad',1,1,'idle')").run(id); f.store.assignNew(id, owner, 'local_create');
        f.db.prepare('INSERT INTO remote_projection_publications VALUES (?,?,?,?,?)').run(id, `/unavailable/${id}`, 0, 1, 'evidence');
        f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run(`snapshotEpoch:${id}`, '{');
        f.db.prepare('UPDATE remote_session_revisions SET dirty_at=0 WHERE session_id=?').run(id);
      }
    });
    // Production flush materializes deferred revision hints before calling the scheduler.
    f.store.refreshProjectionHints();
    expect(f.store.nextProjectionWork()).toBeNull();
    expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
    expect(f.db.prepare('SELECT COUNT(*) AS count FROM remote_projection_publications').get()).toEqual({ count: 50 });
  });
  it.each(['admission', 'isolation'])('preserves a %s-blocked publication while a healthy task is materialized', async gate => {
    const f = fixture(), directory = path.join(f.directory, 'remote-projection-staging');
    fs.mkdirSync(directory); const original = path.join(directory, `${randomUUID()}.sqlite`); fs.writeFileSync(original, 'opaque original');
    f.db.prepare('INSERT INTO remote_projection_publications VALUES (?,?,?,?,?)').run('task', original, 0, 1, 'original');
    if (gate === 'admission') f.store.setTaskAdmission(id => id !== 'task');
    else f.store.setTaskProjectionEligibility(id => id !== 'task');
    f.store.transaction(() => {
      f.db.exec("INSERT INTO cowork_sessions VALUES('healthy','Healthy',1,1,'idle')"); f.store.assignNew('healthy', owner, 'local_create');
    });
    await f.store.flushProjections();
    expect(f.store.sync('healthy')!.source_seq).toBeGreaterThan(0);
    expect(f.store.sync('task')!.source_seq).toBe(0);
    expect(f.store.get('snapshotReason:task')).toBeNull();
    expect(f.store.projectionPublishing('task')).toBe(true); expect(fs.readFileSync(original, 'utf8')).toBe('opaque original');
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
  });
  it.each([false, true])('retains staging referenced by an inactive target without blocking healthy publication (unknown=%s)', async corrupt => {
    const f = fixture(), directory = path.join(f.directory, 'remote-projection-staging');
    new RemoteSyncTargetStore(f.store);
    fs.mkdirSync(directory); const original = path.join(directory, `${randomUUID()}.sqlite`); fs.writeFileSync(original, 'inactive publication');
    f.db.prepare('INSERT INTO remote_sync_target_archives VALUES (?,?,?,?)').run('inactive', 'remote_projection_publications', 0,
      corrupt ? '{' : JSON.stringify({ session_id: 'inactive-task', path: original, source_seq: 42, revision: 1, digest: 'original' }));
    await f.store.flushProjections();
    expect(f.store.sync('task')!.source_seq).toBeGreaterThan(0);
    expect(fs.readFileSync(original, 'utf8')).toBe('inactive publication');
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    expect(fs.readdirSync(directory)).toEqual([path.basename(original)]);
  });
  it('keeps disabled synchronization as durable dirtiness without projecting or advancing source sequences', async () => {
    const f = fixture(); f.store.setEnabledOwner(null);
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='Offline' WHERE id='message'").run());
    await f.store.flushProjections();
    expect(f.store.sync('task')?.source_seq).toBe(0); expect(f.db.prepare('SELECT * FROM remote_dirty').all()).toHaveLength(1);
    f.store.setEnabledOwner(owner); await f.store.flushProjections();
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message.blocks[0].text).toBe('Offline');
  });
  it('projects real library foreign keys in a disk worker without copying unrelated task artifacts', async () => {
    const f = fixture(true, true);
    expect(f.db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(f.db.pragma('foreign_key_list(library_artifact_sessions)')).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: 'library_local_artifacts' }), expect.objectContaining({ table: 'cowork_sessions' }),
    ]));
    f.store.transaction(() => {
      addArtifact(f.db, 'report', 'task', 'message');
      addArtifact(f.db, 'script', 'task', 'message');
      f.db.exec("UPDATE library_local_artifacts SET file_name='make_docx.js',extension='js',artifact_type='code' WHERE id='script'");
      f.db.exec("INSERT INTO cowork_sessions VALUES('other','Other',1,1,'idle')");
      f.store.assignNew('other', { userId: 'B', scopeKey: 'personal' }, 'local_create');
      addArtifact(f.db, 'other-private', 'other', 'other-message');
    });
    const artifacts = f.db.prepare('SELECT * FROM library_local_artifacts ORDER BY id').all();
    const relations = f.db.prepare('SELECT * FROM library_artifact_sessions ORDER BY artifact_id').all();
    await f.store.flushProjections();
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    const message = f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message;
    expect(message?.blocks).toContainEqual(expect.objectContaining({ type: 'artifact', artifactId: 'report', name: 'report.md' }));
    expect(message?.blocks.filter((block: any) => block.type === 'artifact')).toHaveLength(1);
    expect(JSON.stringify(message)).not.toContain('make_docx.js');
    expect(JSON.stringify(message)).not.toContain('other-private');
    expect(JSON.stringify(message)).not.toContain('/private/');
    expect(f.db.prepare('SELECT * FROM library_local_artifacts ORDER BY id').all()).toEqual(artifacts);
    expect(f.db.prepare('SELECT * FROM library_artifact_sessions ORDER BY artifact_id').all()).toEqual(relations);
    expect(f.db.pragma('foreign_key_check')).toEqual([]);
  });
  it('automatically clears an expired projection failure after rebuilding with the real library schema', async () => {
    const f = fixture(true, true);
    f.store.transaction(() => addArtifact(f.db, 'report', 'task', 'message'));
    f.store.recordProjectionFailure('task', 'no such table: main.library_local_artifacts');
    f.db.prepare('UPDATE remote_projection_failures SET retry_at=0 WHERE session_id=?').run('task');
    expect(f.db.prepare('SELECT content FROM cowork_messages WHERE id=?').get('message')).toEqual({ content: 'Original' });
    await f.store.flushProjections();
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    expect(f.db.prepare('SELECT * FROM remote_dirty').all()).toEqual([]);
    expect(f.store.sync('task')!.source_seq).toBeGreaterThan(0);
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message.blocks[0].text).toBe('Original');
    expect(fs.readdirSync(path.join(f.directory, 'remote-projection-staging'))).toEqual([]);
  });
  it('projects a task when the initialized library has no artifact relations', async () => {
    const f = fixture(true, true);
    await f.store.flushProjections();
    expect(f.db.prepare('SELECT * FROM remote_projection_failures').all()).toEqual([]);
    expect(f.store.snapshot('task').records.find(row => row.payload.message)?.payload.message.blocks).toEqual([{ type: 'markdown', text: 'Original' }]);
  });
  it('isolates a corrupt remote display cache and preserves corrupt execution evidence on startup', async () => {
    const f = fixture(false);
    f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run('replyProjectionMode', '{');
    f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run('run:task', '{');
    let reopened!: RemoteStore;
    expect(() => { reopened = new RemoteStore(f.db, { deferredProjection: true }); }).not.toThrow();
    await reopened.waitRunRecovery();
    expect(reopened.needsSecurityRecovery()).toBe(true);
    expect(reopened.owner('task')).toEqual(owner);
    expect(() => reopened.run('task')).toThrow();
    expect(f.db.prepare('SELECT key FROM remote_corrupt_state ORDER BY key').all()).toEqual([{ key: 'replyProjectionMode' }, { key: 'run:task' }]);
    expect(() => reopened.transaction(() => f.db.prepare("UPDATE cowork_sessions SET title='Still editable' WHERE id='task'").run())).not.toThrow();
  });
});

it('rotates across more than fifty continuously dirty tasks without bypassing admission', () => {
  const f = fixture(false);
  f.store.transaction(() => {
    for (let i = 0; i < 60; i++) {
      const id = `pending-${String(i).padStart(2, '0')}`;
      f.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,2,2,'idle')").run(id, id);
      f.store.assignNew(id, owner, 'local_create');
      f.db.prepare('UPDATE remote_session_revisions SET dirty_at=? WHERE session_id=?').run(i + 2, id);
    }
  });
  f.db.prepare('UPDATE remote_session_revisions SET dirty_at=1 WHERE session_id=?').run('task');
  f.store.setTaskAdmission(id => id !== 'pending-00');
  f.store.refreshProjectionHints();
  const served = new Set<string>();
  for (let turn = 0; turn < 60; turn++) {
    const work = f.store.nextProjectionWork();
    expect(work).not.toBeNull();
    served.add(work!.sessionId);
  }
  expect(served.size).toBe(60);
  expect(served.has('pending-00')).toBe(false);
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
});

it('wraps after completed candidates disappear without leaving a skipped task behind', () => {
  const f = fixture(false);
  f.store.transaction(() => {
    for (const [id, time] of [['second', 2], ['third', 3]] as const) {
      f.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,2,2,'idle')").run(id, id);
      f.store.assignNew(id, owner, 'local_create');
      f.db.prepare('UPDATE remote_session_revisions SET dirty_at=? WHERE session_id=?').run(time, id);
    }
  });
  f.db.prepare('UPDATE remote_session_revisions SET dirty_at=1 WHERE session_id=?').run('task');
  f.store.refreshProjectionHints();
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
  f.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run('task');
  expect(f.store.nextProjectionWork()?.sessionId).toBe('third');
  f.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run('third');
  expect(f.store.nextProjectionWork()?.sessionId).toBe('second');
});

it('resets rotation when the owner is disabled or changed', () => {
  const f = fixture(false), other = { ...owner, userId: 'B' };
  f.store.transaction(() => {
    for (const id of ['other-first', 'other-second']) {
      f.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,2,2,'idle')").run(id, id);
      f.store.assignNew(id, other, 'local_create');
    }
  });
  f.store.refreshProjectionHints();
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
  f.store.setEnabledOwner(null);
  expect(f.store.nextProjectionWork()).toBeNull();
  f.store.setEnabledOwner(owner);
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
  f.store.setEnabledOwner(other);
  expect(f.store.nextProjectionWork()?.sessionId).toBe('other-first');
});

it('resets rotation on same-owner environment changes while retaining admission checks', () => {
  const f = fixture(false);
  f.store.transaction(() => {
    for (const id of ['target-first', 'target-second']) {
      f.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,2,2,'idle')").run(id, id);
      f.store.assignNew(id, owner, 'local_create');
      f.db.prepare('UPDATE remote_sync SET sync_environment=? WHERE local_id=?').run('second-environment', id);
    }
  });
  let admittedEnvironment = 'first-environment';
  f.store.setTaskAdmission(id => f.store.sync(id)?.sync_environment === admittedEnvironment);
  f.store.setProjectionIdentity(admittedEnvironment, owner, 'desktop');
  f.store.refreshProjectionHints();
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
  f.db.prepare('DELETE FROM remote_dirty WHERE session_id=?').run('task');
  admittedEnvironment = 'second-environment';
  f.store.setProjectionIdentity(admittedEnvironment, owner, 'desktop');
  expect(f.store.nextProjectionWork()?.sessionId).toBe('target-first');
});

it('quit projection priority retains ownership and retry guards and is reversible', () => {
  const f = fixture(false);
  f.store.transaction(() => {
    for (const id of ['quit', 'foreign']) {
      f.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,2,2,'idle')").run(id, id);
      f.store.assignNew(id, id === 'foreign' ? { ...owner, userId: 'B' } : owner, 'local_create');
    }
  });
  f.store.refreshProjectionHints();
  f.db.prepare('UPDATE remote_session_revisions SET dirty_at=1 WHERE session_id=?').run('task');
  f.db.prepare('UPDATE remote_session_revisions SET dirty_at=2 WHERE session_id=?').run('quit');
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
  f.store.prioritizeProjections(['foreign', 'quit']);
  expect(f.store.nextProjectionWork()?.sessionId).toBe('quit');
  f.db.prepare('INSERT INTO remote_projection_worker_budget VALUES(?,?,1,0,?)').run('quit', 'budget', Date.now() + 60000);
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
  f.db.prepare('DELETE FROM remote_projection_worker_budget WHERE session_id=?').run('quit');
  f.store.prioritizeProjections([]);
  expect(f.store.nextProjectionWork()?.sessionId).toBe('task');
});
