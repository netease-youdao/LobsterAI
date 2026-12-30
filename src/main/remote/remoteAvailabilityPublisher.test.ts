import { createHash } from 'node:crypto';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { remoteConnectionFailure, remoteTaskContentSummary } from '../../renderer/components/settings/remoteControlState';
import { RemoteExpertAvatar } from '../../shared/agent/avatar';
import { DSH_SESSION_ID_PREFIX } from '../../shared/dshEngine/hostConstants';
import { RemoteCommandKind, RemoteRunStatus, RemoteSyncHealthStatus, RemoteSyncLaneStatus } from '../../shared/remote/constants';
import { RemoteDeletion } from '../../shared/remote/deletions';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { remoteTelemetryHasRequired, sanitizeRemoteTelemetryFields } from '../../shared/remote/telemetry';
import { AgentOwnerStore } from '../agentOwnership';
import { DSH_REMOTE_BINDING_VERSION } from '../libs/dsh/dshRemoteTurnEvidence';
import { payloadHash, stableJson } from './canonical';
import { RemoteCommandStatus, RemoteInboxState } from './legacyRunEvidence';
import { RemoteAgentCatalog, type RemoteExpertAvatars } from './remoteAgentCatalog';
import { RemoteAnnotationDisplayVersion } from './remoteAnnotationText';
import { type AvailabilityContext,RemoteAvailabilityPublisher } from './remoteAvailabilityPublisher';
import { markAvailabilityControl } from './remoteAvailabilitySource';
import { ReplyModelDisplayVersion } from './remoteAvailabilityStore';
import { RemoteBridge } from './remoteBridge';
import { readRemoteDisplayDeletionHealth } from './remoteDisplayDeletionHealth';
import { RemoteDisplayHealthStatus } from './remoteDisplayHealth';
import { HistoryProtocol } from './remoteHistoryProtocol';
import { RemoteLiveEncoderVersion } from './remoteLiveMetadata';
import { acknowledgeRemoteDeletionCompletion, recordRemoteSessionDeletion } from './remoteLocalGc';
import { RemoteStore } from './remoteStore';
import { RemoteSyncRepairKind, RemoteSyncRepairReason } from './remoteSyncRepair';
import { RemoteSyncTargetStore } from './remoteSyncTargetStore';
import { SyncTelemetry } from './remoteSyncTelemetry';

const telemetryEvents = vi.hoisted(() => [] as Array<{ event: string; fields: Record<string, unknown> }>);
vi.mock('./remoteTelemetry', () => ({
  captureRemoteTelemetry: (base: Record<string, unknown> = {}) => ({
    emit: (event: string, fields: Record<string, unknown> = {}) => telemetryEvents.push({ event, fields: { ...base, ...fields } }),
  }),
  remoteTelemetryEvent: (event: string, fields: Record<string, unknown> = {}) => telemetryEvents.push({ event, fields }),
}));


vi.mock('./remoteLogSink', () => ({ enqueueRemoteLog: (level: 'debug' | 'warn' | 'error' | 'info', message: string, fields: Record<string, unknown>) => console[level](message, fields) }));

const cleanup: Array<() => void> = [];
afterEach(() => { telemetryEvents.length = 0; cleanup.splice(0).reverse().forEach(dispose => dispose()); vi.restoreAllMocks(); });
function fixture() {
  const db = new Database(':memory:'); cleanup.push(() => db.close());
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false }); store.setWake(() => {});
  const owner = { userId: '1', scopeKey: 'personal' };
  let context: AvailabilityContext | null = { scope: 'target:1:personal:desktop', owner, deviceId: 'desktop', generation: '1', supported: true, historySupported: true };
  store.transaction(() => {
    db.prepare('INSERT INTO cowork_sessions VALUES(?,?,1,1,?,NULL,NULL)').run('local', 'Task', 'idle');
    store.assignNew('local', owner, 'local_create');
    db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,2,1)').run('message', 'local', 'assistant', 'Hello', '{}');
  });
  store.bindRemote('local', store.sync('local')!.session_id, 'desktop');
  const bootstraps = new Map<string, any>();
  const request = vi.fn(async (pathname: string, _method: string, body: any) => {
    if (pathname === '/sync/mode-activations') return { writerGeneration: body.writerGeneration, state: 'fenced', pendingCommandIds: [], pendingCommands: [] };
    if (pathname === '/control/bootstrap' || pathname === '/control/bootstrap/paged') {
      bootstraps.set(body.operationId, body);
      return { state: 'uploading', operationId: body.operationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration };
    }
    if (/\/parts\/\d+$/u.test(pathname)) return { state: 'accepted' };
    if (pathname.endsWith('/commit')) {
      const operationId = pathname.split('/')[3], begin = bootstraps.get(operationId);
      return { state: 'committed', controlReady: true, operationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration,
        controlEpoch: body.controlEpoch, manifestHash: begin?.manifestHash, coreCheckpointId: begin?.coreCheckpointId,
        throughFactSeq: begin?.throughFactSeq,
        ...(begin?.sourceManifestHash ? { sourceManifestHash: begin.sourceManifestHash, frozenThroughSourceSeq: begin.frozenThroughSourceSeq, expectedResolvedSourceSeq: begin.expectedResolvedSourceSeq } : {}) };
    }
    if (pathname === '/control/facts/batches') return { state: 'committed', lastFactSeq: body.lastFactSeq };
    if (pathname === '/sync/live-projections') return { publicationId: body.publicationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration, objectKind: body.objectKind, objectId: body.objectId, sourceObjectRevision: body.sourceObjectRevision, state: 'accepted', projectionRevision: '900', committedSeq: '10' };
    throw Object.assign(new Error('unknown operation'), { httpStatus: 404 });
  });
  const publisher = new RemoteAvailabilityPublisher({ store, context: () => context, admitted: () => true, request });
  store.setIndependentControlReady(id => publisher.controlReady(id));
  cleanup.push(() => store.history.close());
  cleanup.push(() => publisher.dispose());
  const controls = (): Promise<void> => (publisher as any).controls(context);
  const live = (): Promise<void> => (publisher as any).live(context);
  return { db, store, owner, context: context!, setContext: (value: AvailabilityContext | null) => { context = value; }, request, publisher, controls, live };
}

describe('read-only repair candidates', () => {
  function appliedStart(terminal = true, type: string = RemoteCommandKind.SendMessage, migrated = false) {
    const f = fixture();
    const { store, db, owner, context } = f;
    const targets = new RemoteSyncTargetStore(store);
    const proof = () => {
      const row = store.sync('local')!;
      return { localSessionId: 'local', deviceId: row.device_id, sessionId: row.session_id, syncProtocolVersion: row.sync_protocol_version,
        streamEpoch: row.stream_epoch, lastSourceSeq: String(row.ack_seq), lastSeq: row.server_seq, sourcePurgeSeq: row.source_purge_seq, eventPurgeSeq: row.event_purge_seq };
    };
    context.targetId = migrated ? targets.activateLegacy({ owner, deviceId: 'desktop', legacyStates: [proof()] }).targetId : 'target';
    if (!migrated) db.exec(`INSERT INTO remote_sync_targets VALUES('target','1','personal','desktop',NULL);
      INSERT INTO remote_sync_target_active VALUES('1','personal','target',1);
      UPDATE remote_sync SET sync_environment='target' WHERE local_id='local';`);
    const sessionId = store.controlBinding('local')!.session_id;
    const runId = 'original', commandId = 'start', statusVersion = '7';
    const candidate = { kind: RemoteSyncRepairKind.Starts, sessionId, runId, commandId, statusVersion, reason: RemoteSyncRepairReason.Missing };
    const request = { commandId, type, payload: { prompt: 'private prompt' } };
    const operation = { owner, commandId, requestHash: payloadHash(request), sessionId: 'local', runId,
      phase: RemoteInboxState.Executing, inboxKey: `inbox:${context.targetId}:start` };
    const journal = { version: 1 as const, sequence: 1, operationId: commandId, operationDigest: payloadHash(operation),
      previousDigest: '0'.repeat(64), recordDigest: 'a'.repeat(64), identityDigest: 'b'.repeat(64) };
    const entry = { owner, targetId: context.targetId, localSessionId: 'local', remoteSessionId: sessionId, runId,
      state: RemoteInboxState.Applied, result: { outcome: 'started' },
      command: { commandId, runId, sessionId, statusVersion, status: RemoteCommandStatus.Applied, type: request.type, request,
        requestHash: operation.requestHash, claimId: 'claim', claimToken: 'private token', claimUntil: '2025-01-01T00:00:00Z' } };
    store.beginRun('local', runId, commandId);
    store.put(operation.inboxKey, { ...entry, state: RemoteInboxState.Executing, result: null });
    store.recordCommittedExecution(commandId, operation, journal);
    store.markExecutionDispatch('local', runId);
    store.markRunDispatched('local');
    store.put(operation.inboxKey, entry);
    store.updateRun('local', terminal ? RemoteRunStatus.Succeeded : RemoteRunStatus.Running);
    if (migrated) {
      context.targetId = targets.activate({ owner, deviceId: 'desktop', legacyStates: [proof()],
        syncTarget: { version: 1, dataSpaceId: 'space', dataGeneration: '1' } }).targetId;
      context.scope = `${context.targetId}:1:personal:desktop`;
    }
    const verify = (record: unknown) => stableJson(record) === stableJson(journal);
    return { ...f, candidate, verify, entry: { ...entry, targetId: context.targetId }, inboxKey: `inbox:${context.targetId}:start` };
  }

  it('reports only confirmed missing-start evidence categories, once per minute and without identifiers', async () => {
    const f = appliedStart();
    await f.controls();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const missing = { ...f.candidate, sessionId: 'private-session', commandId: 'private-command', runId: 'private-run' };
    f.request.mockClear();
    const offer = (hint = f.candidate, verify = f.verify) => f.publisher.repairCandidate(hint, verify);
    for (const reason of [RemoteSyncRepairReason.Pending, RemoteSyncRepairReason.Snapshot])
      expect(f.publisher.repairCandidate({ ...missing, reason }, f.verify)).toBe(false);
    expect(f.publisher.repairCandidate({ ...missing, kind: RemoteSyncRepairKind.Initial }, f.verify)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(offer(missing)).toBe(false);
    expect(offer({ ...missing, sessionId: 'another-missing' })).toBe(false);
    const verify = vi.fn(() => false);
    expect(offer(f.candidate, verify)).toBe(false);
    expect(verify).toHaveBeenCalledOnce();
    expect(offer({ ...f.candidate, commandId: 'different' })).toBe(false);
    f.db.prepare("UPDATE remote_sync SET sync_environment='other' WHERE local_id='local'").run();
    expect(offer()).toBe(false);
    f.db.prepare("UPDATE remote_sync SET sync_environment='target' WHERE local_id='local'").run();
    vi.spyOn(f.store, 'isTaskAdmitted').mockReturnValueOnce(false);
    expect(offer()).toBe(false);
    clock.mockReturnValue(now + 60001);
    expect(offer(missing)).toBe(false);
    const log = (reason: string, extra = {}) => ['[RemoteDiagnostic]', { event: 'remote.sync.task_deferred',
      timestamp: expect.any(String), component: 'desktop', lane: 'control', reason, ...extra }];
    expect(warn.mock.calls).toEqual([log('REPAIR_NO_UNIQUE_BINDING'), log('REPAIR_JOURNAL_UNVERIFIED'),
      log('REPAIR_RUN_UNVERIFIED'), log('REPAIR_BINDING_MISMATCH'), log('REPAIR_ADMISSION_UNCONFIRMED'),
      log('REPAIR_NO_UNIQUE_BINDING', { suppressedCount: 1 })]);
    expect(f.request).not.toHaveBeenCalled();
  });

  it('keeps busy writers, successful repair and duplicate cooldown silent', async () => {
    const f = appliedStart();
    await f.controls();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const offer = () => f.publisher.repairCandidate(f.candidate, f.verify);
    const scan = vi.spyOn(f.publisher.ledger, 'scanPending');
    scan.mockReturnValueOnce({ rows: [{}] } as any);
    expect(offer()).toBe(false);
    expect(offer()).toBe(true);
    expect(offer()).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([RemoteCommandKind.CreateSession, RemoteCommandKind.SendMessage])('never reconstructs a removed binding from a signed %s receipt', async type => {
    const f = appliedStart(true, type);
    if (type === RemoteCommandKind.SendMessage) {
      await f.controls();
      f.store.beginRun('local', 'newer');
      f.store.updateRun('local', RemoteRunStatus.Succeeded);
      await f.controls();
    }
    const current = f.store.run('local'), verify = vi.fn(f.verify);
    f.request.mockClear();
    f.db.exec("DELETE FROM remote_sync WHERE local_id='local'");
    const changes = f.db.prepare('SELECT total_changes()').pluck().get();
    expect(f.store.isLocalOnlyOwned('local', f.owner)).toBe(true);
    expect(f.publisher.repairCandidate(f.candidate, verify)).toBe(false);
    expect(f.store.run('local')).toEqual(current);
    expect(f.store.get(f.inboxKey)).toEqual(f.entry);
    expect(f.db.prepare('SELECT total_changes()').pluck().get()).toBe(changes);
    expect(verify).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('prioritizes a proven first publication but never constructs a writer or takes over a lost one', async () => {
    const f = appliedStart(true, RemoteCommandKind.CreateSession);
    const wake = vi.spyOn(f.publisher, 'wake');
    const prior = f.store.sync('local');
    const offer = () => f.publisher.repairCandidate(f.candidate, f.verify);
    f.store.put('import:local', { importId: 'unresolved' });
    expect(offer()).toBe(false);
    f.store.remove('import:local');
    expect(f.publisher.repairCandidate(f.candidate, () => false)).toBe(false);
    expect(wake).not.toHaveBeenCalled();
    expect(offer()).toBe(true);
    expect(wake).toHaveBeenCalledWith('local');
    expect(f.request).not.toHaveBeenCalled();
    expect(f.store.sync('local')).toEqual(prior);
    expect(f.publisher.ledger.hasSession(f.context.scope, 'local')).toBe(false);
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    f.publisher.ledger.db.prepare('DELETE FROM availability_sessions WHERE scope=? AND local_id=?').run(f.context.scope, 'local');
    expect(offer()).toBe(false);
  });

  it.each([false, true])('republishes an ACKed original run once without changing the command, dispatch or control version (migrated=%s)', async migrated => {
    const f = appliedStart(true, RemoteCommandKind.SendMessage, migrated);
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(state.records['run.updated:original']).toBeTruthy();
    const version = f.store.controlVersion('local'), run = f.store.run('local');
    const dispatch = () => f.db.prepare('SELECT * FROM local_execution_dispatch').all();
    const original = dispatch();
    f.request.mockClear();
    expect(f.publisher.repairCandidate(f.candidate, f.verify)).toBe(true);
    expect(f.publisher.repairCandidate(f.candidate, f.verify)).toBe(false);
    expect(f.request).not.toHaveBeenCalled();
    await f.controls();
    expect(f.request.mock.calls.map(([path]) => path)).toEqual(['/control/facts/batches']);
    const body = f.request.mock.calls[0][2];
    expect(body.facts).toMatchObject([{ eventType: 'run.updated', payload: { run, controlVersion: version } }]);
    expect(JSON.stringify(body)).not.toMatch(/private token|private prompt/u);
    expect(f.store.get(f.inboxKey)).toEqual(f.entry);
    expect(dispatch()).toEqual(original);
    expect(f.store.controlVersion('local')).toBe(version);
    f.publisher.invalidateContext();
    expect(f.publisher.repairCandidate(f.candidate, f.verify)).toBe(false);
  });

  it.each([
    { historical: false, failure: 'source' },
    { historical: true, failure: 'source' },
    { historical: true, failure: 'ledger' },
  ])('keeps a missing run retryable after a failed $failure commit (historical=$historical)', async ({ historical, failure }) => {
    const f = appliedStart();
    const run = f.store.run('local');
    await f.controls();
    if (historical) {
      f.store.beginRun('local', 'newer');
      await f.controls();
    }
    const state = () => f.publisher.ledger.session(f.context.scope, 'local')!;
    const before = state();
    const dispatch = () => f.db.prepare('SELECT * FROM local_execution_dispatch').all();
    const original = dispatch();
    const offer = () => f.publisher.repairCandidate(f.candidate, f.verify);
    f.request.mockClear();
    const db = failure === 'source' ? f.db : f.publisher.ledger.db;
    const target = failure === 'source' ? "remote_control_pending WHEN NEW.object_key='run.updated:original'" : 'availability_sessions';
    db.exec(`CREATE TEMP TRIGGER block_repair BEFORE INSERT ON ${target} BEGIN SELECT RAISE(ABORT,'queue unavailable'); END`);
    expect(offer).toThrow('queue unavailable');
    expect(state()).toEqual(before);
    expect(f.request).not.toHaveBeenCalled();
    db.exec('DROP TRIGGER block_repair');
    expect(offer()).toBe(true);
    expect(offer()).toBe(false);
    await f.controls();
    const facts = f.request.mock.calls.flatMap(call => call[2].facts);
    expect(facts.filter(item => item.eventType === 'run.updated')).toMatchObject([{ payload: { run } }]);
    expect(dispatch()).toEqual(original);
    expect(f.store.get(f.inboxKey)).toEqual(f.entry);
  });

  it.each([false, true])('publishes the actual latest summary before a historical completion and preserves the newer run (migrated=%s)', async migrated => {
    const f = appliedStart(true, RemoteCommandKind.SendMessage, migrated);
    const run = f.store.run('local');
    await f.controls();
    f.store.beginRun('local', 'newer');
    f.store.updateRun('local', RemoteRunStatus.Running);
    const current = f.store.run('local'), version = f.store.controlVersion('local');
    await f.controls();
    f.request.mockClear();
    expect(f.publisher.repairCandidate({ ...f.candidate, reason: RemoteSyncRepairReason.Pending }, f.verify)).toBe(true);
    await f.controls();
    const facts = f.request.mock.calls.flatMap(call => call[2].facts);
    expect(facts).toMatchObject([{ eventType: 'session.upsert', payload: { session: { run: current, controlVersion: version } } },
      { eventType: 'run.updated', payload: { run, controlVersion: version } }]);
    expect(f.store.run('local')).toEqual(current);
  });

  it('does not infer a terminal result, and can repair a lost ACK once real completion arrives', async () => {
    const f = appliedStart(false);
    await f.controls();
    const pending = { ...f.candidate, reason: RemoteSyncRepairReason.Pending };
    f.store.put(f.inboxKey, { ...f.entry, command: { ...f.entry.command, status: RemoteCommandStatus.Received, statusVersion: '6' } });
    expect(f.publisher.repairCandidate(pending, f.verify)).toBe(false);
    f.store.updateRun('local', RemoteRunStatus.Cancelled);
    expect(f.publisher.repairCandidate(pending, f.verify)).toBe(true);
    expect(f.store.get(f.inboxKey)).toMatchObject({ command: { status: RemoteCommandStatus.Received } });
  });

  it('requires an exact native receipt if the desktop lost the applied result after admission', async () => {
    const f = appliedStart();
    await f.controls();
    f.db.exec('ALTER TABLE cowork_sessions ADD COLUMN claude_session_id TEXT');
    f.store.transaction(() => f.db.prepare('UPDATE cowork_sessions SET claude_session_id=?').run(DSH_SESSION_ID_PREFIX + 'native'));
    const lost = { ...f.entry, state: RemoteInboxState.Unknown, result: null,
      command: { ...f.entry.command, status: RemoteCommandStatus.Received, statusVersion: '6' } };
    f.store.put(f.inboxKey, lost);
    const binding = { sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION,
      runId: 'mobile-' + createHash('sha256').update(f.candidate.runId).digest('hex'), remoteRunId: f.candidate.runId };
    f.store.put('gatewayRun:local', binding);
    expect(f.publisher.repairCandidate(f.candidate, f.verify)).toBe(false);
    f.store.put('gatewayRun:local', { ...binding, acceptedCommandId: f.candidate.commandId });
    expect(f.publisher.repairCandidate(f.candidate, f.verify)).toBe(true);
    expect(f.store.get(f.inboxKey)).toEqual(lost);
  });

  it('isolates missing or contradictory ownership, writer, identity and dispatch evidence', async () => {
    const f = appliedStart();
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const offer = () => f.publisher.repairCandidate(f.candidate, f.verify);
    expect(f.publisher.repairCandidate(f.candidate, () => false)).toBe(false);
    for (const override of [{ runId: 'other' }, { sessionId: 'other' }, { commandId: 'other' }, { statusVersion: '6' }])
      expect(f.publisher.repairCandidate({ ...f.candidate, ...override }, f.verify)).toBe(false);
    for (const [key, value] of [
      ['runPublished:original', false], ['syncRunTarget:original', 'other'], ['runCommand:local', 'other'],
      ['syncTargetHistory:local', { targetId: 'target', runIds: ['original'] }], ['runHistory:local:original', null],
      ['runHistory:local:original', { ...f.store.run('local'), runId: 'other' }],
      [RemoteDeletion.Fence + 'local', true], [f.inboxKey, null], [f.inboxKey, { ...f.entry, state: RemoteInboxState.Rejected }],
      [f.inboxKey, { ...f.entry, command: { ...f.entry.command, claimToken: 'different' } }],
    ] as const) {
      const prior = f.store.get(key);
      if (value === null) f.store.remove(key); else f.store.put(key, value);
      expect(offer(), key).toBe(false);
      if (prior === null) f.store.remove(key); else f.store.put(key, prior);
    }
    f.db.prepare("INSERT INTO remote_sync(local_id,session_id) VALUES ('clone',?)").run(f.candidate.sessionId);
    expect(offer()).toBe(false);
    f.db.prepare("DELETE FROM remote_sync WHERE local_id='clone'").run();
    f.publisher.ledger.saveSession({ ...state, writerGeneration: 'other' });
    expect(offer()).toBe(false);
    f.publisher.ledger.saveSession(state);
    f.db.prepare("DELETE FROM local_execution_origin WHERE session_id='local'").run();
    expect(offer()).toBe(false);
    expect(f.publisher.ledger.session(f.context.scope, 'local')).toEqual(state);
  });

  it('recovers a missing first snapshot through the original active writer, without reactivating or dispatching', async () => {
    const f = appliedStart(true, RemoteCommandKind.CreateSession);
    await f.controls();
    const hint = { ...f.candidate, reason: RemoteSyncRepairReason.Snapshot };
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    f.request.mockClear();
    expect(f.publisher.repairCandidate(hint, () => false)).toBe(false);
    expect(f.publisher.repairCandidate(hint, f.verify)).toBe(true);
    expect(f.publisher.repairCandidate(hint, f.verify)).toBe(false);
    await f.controls();
    expect(f.request.mock.calls.map(call => call[0])).toEqual(['/control/facts/batches']);
    expect(f.request.mock.calls[0][2].facts[0]).toMatchObject({ eventType: 'session.upsert',
      payload: { session: { sessionId: f.candidate.sessionId, title: 'Task' } } });
    expect(f.publisher.ledger.session(f.context.scope, 'local')).toMatchObject({
      operationId: state.operationId, writerGeneration: state.writerGeneration, controlEpoch: state.controlEpoch,
    });
    expect(f.store.get(f.inboxKey)).toEqual(f.entry);
  });

  it('only wakes a sealed first snapshot or in-flight control request, without replacing its operation', async () => {
    const f = appliedStart();
    await f.controls();
    const ledger = f.publisher.ledger, state = ledger.session(f.context.scope, 'local')!;
    const request = ledger.saveRequest({ key: 'sealed', scope: state.scope, localId: 'local', lane: 'control',
      pathname: '/control/facts/batches', method: 'POST', version: 1, lookup: null, lookupVersion: 1, createdAt: 1, attempted: true,
      body: { sessionId: state.sessionId, writerGeneration: state.writerGeneration, facts: [] } });
    const wake = vi.spyOn(f.publisher, 'wake');
    f.request.mockClear();
    expect(f.publisher.repairCandidate(f.candidate, f.verify)).toBe(false);
    expect(ledger.request(request.key)).toEqual(request);
    expect(ledger.session(state.scope, 'local')).toEqual(state);
    const activating = { ...state, phase: 'activating' as const, pendingRunIds: [] };
    ledger.saveSession(activating);
    expect(f.publisher.repairCandidate(f.candidate, f.verify)).toBe(true);
    expect(ledger.session(state.scope, 'local')).toEqual(activating);
    const original = { ...state, phase: 'bootstrap' as const };
    ledger.saveSession(original);
    expect(f.publisher.repairCandidate({ kind: RemoteSyncRepairKind.Initial, sessionId: state.sessionId,
      runId: null, commandId: null, statusVersion: null, reason: RemoteSyncRepairReason.Snapshot }, () => false)).toBe(true);
    expect(wake).toHaveBeenCalledWith('local');
    expect(ledger.session(state.scope, 'local')).toEqual(original);
    expect(f.request).not.toHaveBeenCalled();
  });
});

describe('live dependency waits', () => {
  it('coalesces repeated scheduler wakes into one original receipt lookup and POST', async () => {
    const f = fixture();
    await f.controls();
    const normal = f.request.getMockImplementation()!;
    const lost = Object.assign(new Error('reply lost'), { httpStatus: 503 });
    f.request.mockRejectedValueOnce(lost);
    await f.live();
    const original = f.publisher.ledger.pending(f.context.scope, 'live')[0];
    expect(original.attempted).toBe(true);
    f.publisher.invalidateContext();
    f.request.mockClear();
    const read = Promise.withResolvers<void>(), releaseRead = Promise.withResolvers<void>();
    const posting = Promise.withResolvers<void>(), releasePost = Promise.withResolvers<void>();
    f.request.mockImplementation(async (...args) => {
      if (args[0] === original.lookup) { read.resolve(); await releaseRead.promise; }
      if (args[0] === original.pathname) { posting.resolve(); await releasePost.promise; }
      return normal(...args);
    });
    f.publisher.stop();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      f.publisher.start();
      const wake = async () => {
        f.publisher.wake('local');
        await vi.advanceTimersByTimeAsync(300);
      };
      await wake();
      await read.promise;
      await wake();
      releaseRead.resolve();
      await posting.promise;
      await wake();
      releasePost.resolve();
      await (f.publisher as any).liveWork;
    } finally {
      releaseRead.resolve(); releasePost.resolve();
      f.publisher.stop();
      vi.useRealTimers();
    }
    const routes = f.request.mock.calls.map(call => call[0]);
    expect(routes.filter(route => route === original.lookup)).toHaveLength(1);
    expect(routes.filter(route => route === original.pathname)).toHaveLength(1);
    expect(f.publisher.ledger.request(original.key)).toBeNull();
  });

  it('shares a missing-run wait across attempted history and live requests even when history repair is paused', async () => {
    const f = fixture();
    f.store.beginRun('local', 'owned-run');
    f.store.updateRun('local', 'succeeded');
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET metadata=?').run(JSON.stringify({ remoteRunId: 'owned-run' })));
    await f.controls();
    f.request.mockRejectedValueOnce(Object.assign(new Error('run missing'),
      { httpStatus: 409, code: 47003, data: { reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } }));
    await f.live();
    const original = f.publisher.ledger.pending(f.context.scope, 'live')[0];
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const wait = (f.publisher as any).liveWait;
    const history = { ...original, attempted: true, historyRepair: true, key: 'other' };
    expect(wait.blocked(state, history, true)).toBe(true);
    expect(wait.blocked(state, { ...history, body: { payload: { runId: 'other-run' } } }, true)).toBe(false);
  });

  it('holds only the missing run, survives clearing the scheduler and retries after its fact is acknowledged', async () => {
    const f = fixture();
    f.store.beginRun('local', 'owned-run');
    f.store.updateRun('local', 'succeeded');
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET metadata=?').run(JSON.stringify({ remoteRunId: 'owned-run' })));
    await f.controls();
    const normal = f.request.getMockImplementation()!;
    let rejected = true;
    f.request.mockClear().mockImplementation(async (...args) => {
      if (rejected && args[0] === '/sync/live-projections' && args[2].objectId === 'message') {
        throw Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, data: { reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } });
      }
      return normal(...args);
    });
    await f.live();
    const original = f.publisher.ledger.pending(f.context.scope, 'live')[0];
    expect(original.body.payload.runId).toBe('owned-run');
    f.publisher.invalidateContext();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12_000);
    for (let turn = 0; turn < 5; turn++) await f.live();
    expect(f.request).toHaveBeenCalledTimes(1);
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES('fresh','local','assistant','new','{}',4,2)").run());
    await f.live();
    expect(f.request.mock.calls.at(-1)?.[2].objectId).toBe('fresh');
    expect(f.publisher.ledger.request(original.key)).toEqual(original);
    rejected = false;
    for (let turn = 0; turn < 8; turn++) await f.controls();
    await f.live();
    expect(f.publisher.ledger.request(original.key)).toBeNull();
    expect(f.request.mock.calls.at(-1)?.[2].publicationId).toBe(original.key);
  });

  it('holds a missing-run publication through a new control ACK until the longest server retry floor', async () => {
    const f = fixture();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    f.store.beginRun('local', 'owned-run');
    f.store.updateRun('local', 'succeeded');
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET metadata=?').run(JSON.stringify({ remoteRunId: 'owned-run' })));
    await f.controls();
    f.request.mockRejectedValueOnce(Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, retryAfterMs: 20_000,
      data: { reasonDetail: 'LIVE_RUN_FACT_REQUIRED', retryAfterMs: 25_000, syncDiagnostic: { version: 1, retryAfterMs: 720_000 } } }));
    await f.live();
    const original = f.publisher.ledger.pending(f.context.scope, 'live')[0];
    f.publisher.invalidateContext();
    for (let turn = 0; turn < 8; turn++) await f.controls();
    f.request.mockClear();
    for (const elapsed of [100, 25_000, 600_000, 719_999]) {
      clock.mockReturnValue(now + elapsed);
      await f.live();
      expect(f.request).not.toHaveBeenCalled();
    }
    clock.mockReturnValue(now + 720_000);
    await f.live();
    expect(f.request.mock.calls.at(-1)?.[2].publicationId).toBe(original.key);
    expect(f.publisher.ledger.request(original.key)).toBeNull();
  });

  it.each(['live', 'control', 'history'])('honors diagnostic, body and transport limits independently on %s without shortening an earlier deadline', async lane => {
    const f = fixture();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const publisher = f.publisher as any;
    const key = f.context.scope + ':' + lane + ':local';
    publisher.fail(key, { httpStatus: 429, code: 47011, retryAfterMs: 2_000,
      data: { retryAfterMs: 5_000, syncDiagnostic: { version: 1, retryAfterMs: 80_000 } } }, f.context, 'local', lane);
    expect(publisher.failures.get(key).retryAt).toBe(now + 80_000);
    clock.mockReturnValue(now + 5_000);
    publisher.fail(key, { httpStatus: 503, code: 47003, retryAfterMs: 15_000,
      data: { limitKind: 'database_admission', retryAfterMs: 4_000 } }, f.context, 'local', lane);
    clock.mockReturnValue(now + 79_999);
    expect(publisher.eligible(key)).toBe(false);
    expect(publisher.eligible(key + '-unrelated')).toBe(true);
    clock.mockReturnValue(now + 80_000);
    expect(publisher.eligible(key)).toBe(true);
  });

  it('shares two missing runs across 62 operations during backpressure and wakes their original IDs on ACK', async () => {
    const f = fixture();
    const ids = ['local', 'second'];
    f.store.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions VALUES('second','Other',2,2,'idle',NULL,NULL)").run();
      f.store.assignNew('second', f.owner, 'local_create');
      f.db.prepare("DELETE FROM cowork_messages WHERE id='message'").run();
    });
    f.store.bindRemote('second', f.store.sync('second')!.session_id, 'desktop');
    for (const id of ids) {
      f.store.beginRun(id, 'run-' + id);
      f.store.updateRun(id, RemoteRunStatus.Succeeded);
    }
    await f.controls();
    const ledger = f.publisher.ledger;
    const originalIds: string[] = [];
    for (const id of ids) {
      const state = ledger.session(f.context.scope, id)!;
      for (let i = 0; i < 31; i++) {
        const key = id + '-' + i;
        originalIds.push(key);
        const payload = { runId: 'run-' + id, messageId: key, preview: 'test' };
        ledger.saveRequest({ key, localId: id, scope: state.scope, lane: 'live', method: 'POST',
          pathname: '/sync/live-projections', version: 3, attempted: true, createdAt: 1,
          lookup: '/sync/live-projections/' + key, lookupVersion: 3,
          body: { publicationId: key, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
            objectId: key, objectKind: 'message', sourceObjectRevision: '1', representation: 'complete',
            payload, payloadHash: payloadHash(payload) } });
      }
    }
    let missing = true;
    const conflicting = originalIds[0];
    const original = ledger.request(conflicting);
    const normal = f.request.getMockImplementation()!;
    f.request.mockClear().mockImplementation(async (...args) => {
      if (!missing && args[0] === '/sync/live-projections' && args[2].publicationId === conflicting)
        throw Object.assign(new Error('different bytes'), { httpStatus: 409, code: 47006, retryAfterMs: 60_000 });
      if (missing && args[0] === '/sync/live-projections')
        throw Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, data: { reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } });
      return normal(...args);
    });
    await f.live();
    const routes = () => f.request.mock.calls.map(call => call[0]);
    expect(routes().filter(route => route === '/sync/live-projections')).toHaveLength(2);
    f.publisher.invalidateContext();
    const publisher = f.publisher as any;
    publisher.deps.backgroundRetryAt = () => Date.now() + 15_000;
    const count = routes().length;
    for (let i = 0; i < 5; i++) await f.live();
    expect(routes()).toHaveLength(count);
    for (const id of ids)
      expect(publisher.liveWait.blockedOperations(ledger.session(f.context.scope, id), 'run-' + id)).toBe(31);
    missing = false;
    publisher.deps.backgroundRetryAt = () => 0;
    for (let i = 0; i < 8; i++) await f.controls();
    f.request.mockClear();
    for (let i = 0; i < 70 && ledger.pending(f.context.scope, 'live').length > 1; i++) await f.live();
    expect(ledger.pending(f.context.scope, 'live')).toEqual([original]);
    expect(f.request.mock.calls.filter(call => call[0] === '/sync/live-projections')
      .map(call => call[2].publicationId).sort()).toEqual(originalIds.sort());
    // A conflict never authorizes a new publication ID. A later matching GET settles the original.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 90_000);
    f.request.mockClear().mockImplementationOnce(async path => {
      expect(path).toBe(original!.lookup);
      return normal(original!.pathname, original!.method, original!.body);
    });
    await f.live();
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(ledger.pending(f.context.scope, 'live')).toEqual([]);
  });

  it('pauses content for one pending deletion but still delivers another session and the original request after cancellation', async () => {
    const f = fixture();
    await f.controls();
    const normal = f.request.getMockImplementation()!;
    f.request.mockClear().mockRejectedValueOnce(Object.assign(new Error('pending deletion'),
      { httpStatus: 409, code: 47130, data: { reasonDetail: 'DELETE_PENDING' } }));
    await f.live();
    const original = f.publisher.ledger.pending(f.context.scope, 'live')[0];
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12_000);
    f.publisher.deletionCancelled('local', 'other-session');
    await f.live();
    expect(f.request).toHaveBeenCalledTimes(1);
    f.store.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions VALUES('other','Other',3,3,'idle',NULL,NULL)").run();
      f.store.assignNew('other', f.owner, 'local_create');
      f.db.prepare("INSERT INTO cowork_messages VALUES('fresh','other','assistant','new','{}',4,1)").run();
    });
    f.store.bindRemote('other', f.store.sync('other')!.session_id, 'desktop');
    f.request.mockImplementation(normal);
    await f.controls();
    await f.live();
    expect(f.request.mock.calls.at(-1)?.[2].objectId).toBe('fresh');
    expect(f.publisher.ledger.request(original.key)).toEqual(original);
    f.publisher.deletionCancelled('local', original.body.sessionId);
    await f.live();
    expect(f.publisher.ledger.request(original.key)).toBeNull();
    expect(f.request.mock.calls.at(-1)?.[2].publicationId).toBe(original.key);
  });

  it('checks an uncertain historical receipt once during pause and never replays until resumption', async () => {
    const f = fixture();
    f.context.recoveryCapabilities = [HistoryProtocol.RepairPaused];
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const id = 'historical-operation';
    const request = f.publisher.ledger.saveRequest({ key: id, scope: state.scope, localId: state.localId,
      lane: 'live', method: 'POST', pathname: '/sync/live-projections', version: 3, attempted: true, createdAt: 1,
      historyRepair: true, lookup: '/sync/live-projections/' + id, lookupVersion: 3,
      body: { publicationId: id, sessionId: state.sessionId, writerGeneration: state.writerGeneration, sourceObjectRevision: '1',
        objectKind: 'message', objectId: 'message', expectedProjectionRevision: '0', historyRepair: true, representation: 'complete' } });
    f.request.mockClear();
    await f.live();
    expect(f.request.mock.calls.map(([route]) => route)).toEqual([request.lookup]);
    f.publisher.invalidateContext();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 90_000);
    await f.live();
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.publisher.ledger.request(id)).toEqual(request);
    f.context.recoveryCapabilities = [HistoryProtocol.Capability];
    await f.live();
    expect(f.request.mock.calls.map(([route]) => route)).toEqual([request.lookup, request.lookup, request.pathname]);
    expect(f.publisher.ledger.request(id)).toBeNull();
  });
});

describe('expired live input handles', () => {
  async function setup() {
    const f = fixture();
    f.context.publicationResolutionSupported = true;
    const asset = { assetId: 'expired-photo', version: '1', fileName: 'image.png', sizeBytes: '4', mimeType: 'image/png', intent: 'image' };
    const conn = f.store.sync('local')!;
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET type='user', metadata=? WHERE id='message'").run(JSON.stringify({ remoteRunId: 'run' }));
      f.store.put('desktopInputRun:run', { owner: f.owner, text: 'Keep my text', attachments: [asset] });
      f.store.put('desktopAsset:message:0', { sessionId: conn.session_id, deviceId: 'desktop', owner: f.owner,
        localSessionId: 'local', messageId: 'message', uploadRequestId: 'original', assetId: asset.assetId, uploadedAsset: asset, availability: 'ready' });
    });
    await f.controls();
    const normal = f.request.getMockImplementation()!;
    const resolve = (route: string, body: Record<string, any>) => {
      const { mode: _mode, connectionGeneration: _connection, ...business } = body;
      const publicationId = route.split('/')[3];
      return { publicationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration, state: 'sealed_unpublished',
        sealId: 'sealed', resolutionRequestHash: payloadHash({ ...business, publicationId }) };
    };
    const fail = (code = 47062) => Object.assign(new Error('ASSET_EXPIRED'), { code, httpStatus: 410 });
    const posts = () => f.request.mock.calls.filter(([p]) => p === '/sync/live-projections').map(c => c[2]);
    const drain = async () => {
      for (let i = 0; i < 5; i++) {
        (f.publisher as any).failures.clear();
        (f.publisher as any).liveScan.clear();
        await f.live();
      }
    };
    f.request.mockClear();
    return { ...f, normal, fail, resolve, posts, drain };
  }

  it('resumes a lost seal without resending the expired publication, preserves text and never runs a command', async () => {
    const f = await setup();
    const resolutions: string[] = [];
    f.request.mockImplementation(async (...args) => {
      const [route, , body] = args;
      if (route.endsWith('/resolve')) {
        resolutions.push(body.resolutionId);
        if (resolutions.length === 1) throw new Error('lost seal reply');
        return f.resolve(route, body);
      }
      if (route === '/sync/live-projections' && body.payload.blocks.some((b: any) => b.assetId)) throw f.fail();
      return f.normal(...args);
    });
    await f.drain();
    expect(resolutions).toHaveLength(2);
    expect(new Set(resolutions).size).toBe(1);
    expect(f.posts()).toHaveLength(2);
    const [first, next] = f.posts();
    expect(first.publicationId).not.toBe(next.publicationId);
    expect(BigInt(next.sourceObjectRevision)).toBeGreaterThan(BigInt(first.sourceObjectRevision));
    expect(next.payload.blocks).toEqual([expect.objectContaining({ text: 'Keep my text' }),
      expect.objectContaining({ name: 'image.png', type: 'artifact', availability: 'desktop_only' })]);
    expect(JSON.stringify(next)).not.toContain('expired-photo');
    expect(f.request.mock.calls.every(([p]) => p.startsWith('/sync/live-projections'))).toBe(true);
    expect(f.publisher.ledger.pending(f.context.scope, 'live')).toHaveLength(0);
  });

  it('adopts a proven original terminal receipt without replacing it', async () => {
    const f = await setup();
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') throw f.fail();
      if (args[0].endsWith('/resolve')) {
        const original = f.posts()[0];
        return { ...f.resolve(args[0], args[2]), state: 'original_terminal', originalRequestHash: args[2].expectedOriginalRequestHash,
          receipt: await f.normal('/sync/live-projections', 'POST', original) };
      }
      return f.normal(...args);
    });
    await f.drain();
    expect(f.posts()).toHaveLength(1);
    expect(f.publisher.ledger.pending(f.context.scope, 'live')).toHaveLength(0);
    expect(f.request.mock.calls.filter(([p]) => p.endsWith('/resolve'))).toHaveLength(1);
  });

  it('keeps a valid sibling and rotates only the expired upload with a verified snapshot', async () => {
    const f = await setup();
    const files = await import('./remoteFileSnapshots');
    const hash = 'b'.repeat(64);
    const verify = vi.spyOn(files, 'verifyRemoteFileSnapshot').mockResolvedValue(hash);
    const job = f.store.get<any>('desktopAsset:message:0');
    const fresh = { ...job.uploadedAsset, assetId: 'sibling', fileName: 'other.png' };
    f.store.put('desktopAsset:message:0', { ...job, uploadedAsset: { ...job.uploadedAsset, sha256: hash },
      snapshot: { path: 'sealed', sha256: hash, sizeBytes: '4' }, retryAt: 1, retry: { count: 5 } });
    f.store.put('desktopAsset:message:1', { ...job, uploadedAsset: fresh, assetId: fresh.assetId, uploadRequestId: 'sibling-upload' });
    f.store.put('desktopInputRun:run', { owner: f.owner, text: 'Keep my text', attachments: [job.uploadedAsset, fresh] });
    f.request.mockImplementation(async (...args) => {
      const [route, , body] = args;
      if (route.endsWith('/resolve')) return f.resolve(route, body);
      if (route.startsWith('/input-assets/')) return { status: 'ready', version: '1', assetId: route.split('/')[2],
        expiresAt: route.endsWith('sibling') ? '2030-01-01' : '2020-01-01', serverTime: '2026-01-01' };
      if (route === '/sync/live-projections' && body.payload.blocks.some((b: any) => b.assetId === 'expired-photo')) throw f.fail();
      return f.normal(...args);
    });
    await f.drain();
    expect(verify).toHaveBeenCalledTimes(1);
    const replacement = f.store.get<any>('desktopAsset:message:0');
    expect(replacement).toMatchObject({ availability: 'desktop_only', expiryRetried: true });
    expect(replacement.uploadRequestId).not.toBe(job.uploadRequestId);
    for (const k of ['assetId', 'uploadedAsset', 'retry', 'retryAt']) expect(replacement).not.toHaveProperty(k);
    expect(f.store.get<any>('desktopAsset:message:1')?.uploadRequestId).toBe('sibling-upload');
    expect(f.posts()).toHaveLength(2);
    expect(f.posts()[1].payload.blocks).toContainEqual(expect.objectContaining({ assetId: 'sibling', availability: 'ready' }));
  });

  it('does not create a replacement before the server offers proof of non-publication', async () => {
    const f = await setup();
    f.context.publicationResolutionSupported = false;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') throw f.fail();
      if (args[0].endsWith('/resolve')) return f.resolve(args[0], args[2]);
      return f.normal(...args);
    });
    await f.drain();
    expect(f.posts()).toHaveLength(1);
    expect(f.publisher.ledger.pending(f.context.scope, 'live')).toHaveLength(1);
    expect(f.request.mock.calls.some(([route]) => route.endsWith('/resolve'))).toBe(false);
    f.context.publicationResolutionSupported = true;
    f.request.mockImplementation(async (...args) => args[0].endsWith('/resolve') ? f.resolve(args[0], args[2]) : f.normal(...args));
    await f.drain();
    expect(f.posts()).toHaveLength(2);
    expect(JSON.stringify(f.posts()[1])).not.toContain('expired-photo');
  });

  it('does not confuse session deletion with attachment expiry', async () => {
    const f = await setup();
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') throw f.fail(47010);
      return f.normal(...args);
    });
    await f.live();
    expect(f.posts()).toHaveLength(1);
    expect(f.request.mock.calls.some(([p]) => p.endsWith('/resolve'))).toBe(false);
    expect(f.publisher.ledger.pending(f.context.scope, 'live')).toHaveLength(1);
  });
});

describe('live tool output wire hashing', () => {
  it.each([false, true])('recovers legacy control escapes without replaying an immutable ID (attempted=%s)', async attempted => {
    const f = fixture();
    f.context.publicationResolutionSupported = true;
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    // Include both a real terminal escape and the literal text a command printed.
    const text = '\u001b[31m red ' + String.raw`\u001b`;
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run(text, 'message'));
    const { revision } = f.db.prepare('SELECT revision FROM remote_live_revisions WHERE object_id=?').get('message') as { revision: number };
    const oldId = 'legacy-esc', payload = { preview: text };
    const body = { publicationId: oldId, objectKind: 'message', objectId: 'message', sourceObjectRevision: String(revision),
      sessionId: state.sessionId, writerGeneration: state.writerGeneration, payload, payloadHash: payloadHash(payload) };
    f.publisher.ledger.saveRequest({ key: oldId, scope: f.context.scope, localId: 'local', lane: 'live', body,
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: null, lookupVersion: 3, createdAt: 1, attempted });
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockClear().mockImplementation(async (...args) => {
      if (args[0].endsWith('/resolve')) {
        const { mode: _mode, connectionGeneration: _generation, ...business } = args[2];
        return { publicationId: oldId, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
          state: 'sealed_unpublished', sealId: 'seal', resolutionRequestHash: payloadHash({ ...business, publicationId: oldId }) };
      }
      return ordinary(...args);
    });
    for (let i = 0; i < 4; i++) { (f.publisher as any).liveScan.clear(); await f.live(); }
    const posts = f.request.mock.calls.filter(([route]) => route === '/sync/live-projections');
    expect(posts).toHaveLength(1);
    const replacement = posts[0][2];
    expect(replacement.publicationId).not.toBe(oldId);
    expect(replacement.payload.preview).toBe(text);
    const jackson = stableJson(replacement.payload).replaceAll(String.raw`\u001b[31m`, String.raw`\u001B[31m`);
    expect(replacement.payloadHash).toBe(createHash('sha256').update(jackson).digest('hex'));
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'message')).toBe(false);
    expect(f.request.mock.calls.filter(([route]) => route.endsWith('/resolve'))).toHaveLength(attempted ? 1 : 0);
  });
});

describe('pre-upgrade publication privacy', () => {
  it.each([[false, true], [true, true], [false, false]])('reconciles a sealed live object with resolution support=%s and attempted=%s', async (supported, attempted) => {
    const f = fixture();
    f.context.publicationResolutionSupported = supported;
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const publicationId = 'old-private-publication', secret = 'old-private-value';
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run(`password=${secret}`, 'message'));
    const body = { publicationId, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
      objectKind: 'message', objectId: 'message', sourceObjectRevision: '1', payload: { preview: `password=${secret}` } };
    f.publisher.ledger.saveRequest({ key: publicationId, scope: f.context.scope, localId: 'local', lane: 'live', body,
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: null, lookupVersion: 3, createdAt: 1, attempted });
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockClear().mockImplementation(async (...args) => {
      if (args[0].endsWith('/resolve')) {
        expect(args[2].expectedOriginalRequestHash).toBe(payloadHash(body));
        return { state: 'original_terminal', publicationId, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
          originalRequestHash: payloadHash(body), receipt: { state: 'accepted', publicationId } };
      }
      return ordinary(...args);
    });
    for (let i = 0; i < 4; i++) { (f.publisher as any).liveScan.clear(); await f.live(); }
    if (attempted) expect(f.publisher.ledger.request(publicationId)?.body).toEqual(body);
    else expect(f.publisher.ledger.operationReceipt(`step:${publicationId}`)?.receipt).toMatchObject({ neverAttempted: true, originalBodyHash: payloadHash(body) });
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'message')).toBe(!supported && attempted);
    expect(JSON.stringify(f.request.mock.calls)).not.toContain(secret);
    const replacement = f.request.mock.calls.find(([path]) => path === '/sync/live-projections')?.[2];
    if (supported || !attempted) {
      expect(replacement.publicationId).not.toBe(publicationId);
      expect(replacement.payload.preview).toBe('password=[redacted]');
    } else expect(replacement).toBeUndefined();
  });

  it('covers an old immutable preview batch with a verified checkpoint without replaying its body', async () => {
    const f = fixture(); await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const session = f.request.mock.calls.find(([path]) => path.endsWith('/parts/0'))![2].records[0].payload.session;
    const secret = 'old-private-value', batchId = 'old-preview', factSeq = String(BigInt(state.factSeq) + 1n);
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run(`secret: ${secret}`, 'message'));
    const fact = { eventType: 'session.upsert', factSeq, eventId: 'immutable-event',
      payload: { session: { ...session, preview: `secret: ${secret}` } } };
    const body = { batchId, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
      controlEpoch: state.controlEpoch, firstFactSeq: factSeq, lastFactSeq: factSeq, facts: [fact] };
    f.publisher.ledger.saveRequest({ key: batchId, scope: f.context.scope, localId: 'local', lane: 'control', body,
      pathname: '/control/facts/batches', method: 'POST', version: 1, lookup: null, lookupVersion: 1, createdAt: 1, attempted: true });
    f.request.mockClear();
    await f.controls(); expect(f.publisher.ledger.request(batchId)?.body).toEqual(body);
    await f.controls(); await f.controls();
    expect(JSON.stringify(f.request.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(f.request.mock.calls)).toContain('[redacted]');
    expect(f.publisher.ledger.request(batchId)).toBeNull();
    const proof = f.publisher.ledger.operationReceipt(`step:${batchId}`)?.receipt;
    expect(proof).toMatchObject({ batchId, originalBodyHash: payloadHash(body),
      originalEvents: [{ eventId: fact.eventId, payloadHash: payloadHash(fact.payload) }] });
    expect(f.publisher.ledger.operationReceipt(proof.coveredByCheckpoint)?.state).toBe('committed');
  });
});

describe('task credits capability downgrade', () => {
  it('backfills user usage outside the newest 64 messages and removes it after capability downgrade', async () => {
    const f = fixture(); f.store.setEnabledOwner(f.owner); f.context.taskCreditsSupported = true;
    f.store.transaction(() => {
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,2,0)').run('a-old-user', 'local', 'user', 'Old input', JSON.stringify({
        turnUsage: { traceId: 'a'.repeat(32), status: 'settled', billingScope: 'personal', requestCount: 1, failedRequestCount: 0,
          creditsUsed: 4.84, displayCreditsUsed: 4.84, updatedAt: 3 },
      }));
      for (let index = 0; index < 80; index++) f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(`z-tail-${String(index).padStart(3, '0')}`, 'local', 'assistant', `Reply ${index}`, '{}', index + 10, index + 10);
    });
    // Pre-upgrade historical messages may not have a live source index row yet.
    f.db.prepare("DELETE FROM remote_live_revisions WHERE object_id='a-old-user'").run();
    f.store.setTaskCreditsProjectionSupported(true); await f.controls();
    await f.live();
    const first = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].objectId === 'a-old-user')?.[2];
    expect(first?.payload.turnUsage.displayCreditsUsed).toBe('4.84');
    f.context.taskCreditsSupported = false; f.store.setTaskCreditsProjectionSupported(false);
    f.request.mockClear();
    for (let pass = 0; pass < 8; pass++) { (f.publisher as any).liveScan.clear(); await f.live(); }
    const replacement = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].objectId === 'a-old-user')?.[2];
    expect(replacement).toBeDefined();
    expect(replacement.payload).not.toHaveProperty('turnUsage');
    expect(BigInt(replacement.sourceObjectRevision)).toBeGreaterThan(BigInt(first.sourceObjectRevision));
  });

  it('bounds sparse history backfill to 64 index headers per page and checks the active owner', () => {
    const f = fixture(); f.store.setEnabledOwner(f.owner); f.store.setTaskCreditsProjectionSupported(true);
    f.store.transaction(() => {
      for (let index = 0; index < 130; index++) f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(`a-${String(index).padStart(3, '0')}`, 'local', 'assistant', 'Text', '{}', index + 10, index + 10);
      f.db.prepare("INSERT INTO cowork_messages VALUES('z-history-user','local','user','Old input','{}',1,0)").run();
    });
    const candidates = () => (f.publisher as any).taskCreditsCandidates(f.context, 'local');
    expect(candidates()).toEqual([]); expect(candidates()).toEqual([]);
    expect(candidates()).toEqual([expect.objectContaining({ object_id: 'z-history-user', kind: 'message' })]);
    f.store.setEnabledOwner({ userId: 'other', scopeKey: 'personal' });
    expect(candidates()).toEqual([]);
  });

  it('covers immutable unknown facts with a compatible checkpoint before replaying their original bytes', async () => {
    const f = fixture(); f.store.setEnabledOwner(f.owner); f.context.taskCreditsSupported = true; f.store.setTaskCreditsProjectionSupported(true);
    await f.controls();
    const ordinary = f.request.getMockImplementation()!;
    f.store.transaction(() => f.db.prepare("UPDATE cowork_sessions SET title='Changed task' WHERE id='local'").run());
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/control/facts/batches') throw new Error('receipt lost');
      return ordinary(...args);
    });
    await f.controls();
    const original = f.publisher.ledger.pending(f.context.scope, 'control', 'local').find(item => item.pathname === '/control/facts/batches')!;
    expect(original.body.facts.some((fact: any) => fact.payload.session?.taskUsage)).toBe(true);
    const originalBytes = JSON.stringify(original.body);
    f.context.taskCreditsSupported = false; f.store.setTaskCreditsProjectionSupported(false);
    let baseline = 0n;
    f.request.mockImplementation(async (...args) => {
      if (args[0].endsWith('/commit')) {
        const result = await ordinary(...args); baseline = BigInt(result.throughFactSeq); return result;
      }
      if (/\/parts\/\d+$/u.test(args[0])) {
        expect(args[2].records.every((record: any) => !record.payload.session?.taskUsage)).toBe(true);
      }
      if (args[0] === '/control/facts/batches') {
        if (baseline === 0n) throw Object.assign(new Error('Unknown taskUsage field'), { code: 47019, httpStatus: 400 });
        expect(baseline).toBeGreaterThanOrEqual(BigInt(args[2].lastFactSeq));
        expect(args[2].batchId).toBe(original.body.batchId);
        const { connectionGeneration: _generation, ...body } = args[2];
        const { coreRevision: _revision, ackCoreRevision: _ack, knownCheckpointId: _checkpoint, controlReconciliation: _reconciliation, ...saved } = original.body;
        expect(body).toEqual(saved);
        return { state: 'covered_by_checkpoint', lastFactSeq: baseline.toString() };
      }
      return ordinary(...args);
    });
    (f.publisher as any).failures.clear(); await f.controls();
    expect(JSON.stringify(f.publisher.ledger.request(original.key)?.body)).toBe(originalBytes);
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.taskCreditsRecoveryBatchId).toBe(original.key);
    (f.publisher as any).failures.clear(); await f.controls();
    expect(f.publisher.ledger.request(original.key)).toBeNull();
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.taskCreditsRecoveryBatchId).toBeUndefined();
    expect(f.publisher.controlReady('local')).toBe(true);
  });

  it('keeps an unknown fact operation unchanged when its receipt cannot be queried', async () => {
    const f = fixture(); f.store.setEnabledOwner(f.owner); f.context.taskCreditsSupported = true; f.store.setTaskCreditsProjectionSupported(true);
    await f.controls();
    const ordinary = f.request.getMockImplementation()!;
    f.store.transaction(() => f.db.prepare("UPDATE cowork_sessions SET title='Next task' WHERE id='local'").run());
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/control/facts/batches') throw new Error('unknown write result');
      return ordinary(...args);
    });
    await f.controls();
    const original = f.publisher.ledger.pending(f.context.scope, 'control', 'local').find(item => item.pathname === '/control/facts/batches')!;
    f.context.taskCreditsSupported = false; f.store.setTaskCreditsProjectionSupported(false);
    f.request.mockClear(); f.request.mockRejectedValue(new Error('receipt service unavailable'));
    (f.publisher as any).failures.clear(); await f.controls();
    expect(f.publisher.ledger.request(original.key)).toEqual(original);
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.taskCreditsRecoveryBatchId).toBeUndefined();
    expect(f.request.mock.calls.every(call => call[1] === 'GET')).toBe(true);
  });

  it('drains compatible sealed facts without a replacement checkpoint when only advertisement is disabled', async () => {
    const f = fixture(); f.store.setEnabledOwner(f.owner); f.context.taskCreditsSupported = true; f.store.setTaskCreditsProjectionSupported(true);
    await f.controls();
    const ordinary = f.request.getMockImplementation()!;
    f.store.transaction(() => f.db.prepare("UPDATE cowork_sessions SET title='Updated task' WHERE id='local'").run());
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/control/facts/batches') throw new Error('unknown write result');
      return ordinary(...args);
    });
    await f.controls();
    const original = f.publisher.ledger.pending(f.context.scope, 'control', 'local').find(item => item.pathname === '/control/facts/batches')!;
    f.context.taskCreditsSupported = false; f.store.setTaskCreditsProjectionSupported(false);
    f.request.mockClear(); f.request.mockImplementation(ordinary);
    (f.publisher as any).failures.clear(); await f.controls();
    expect(f.publisher.ledger.request(original.key)).toBeNull();
    expect(f.request.mock.calls.some(call => call[0] === '/control/bootstrap' || call[0] === '/control/bootstrap/paged')).toBe(false);
    expect(f.publisher.controlReady('local')).toBe(true);
  });

  it('aborts an incompatible sealed bootstrap and rebuilds under a different operation ID', async () => {
    const f = fixture(); f.store.setEnabledOwner(f.owner); f.context.taskCreditsSupported = true; f.store.setTaskCreditsProjectionSupported(true);
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (/\/parts\/\d+$/u.test(args[0])) throw new Error('part delivery unknown');
      return ordinary(...args);
    });
    await f.controls();
    const original = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(original.phase).toBe('bootstrap');
    expect(f.publisher.ledger.request(`${original.operationId}:checkpoint`)).not.toBeNull();
    f.context.taskCreditsSupported = false; f.store.setTaskCreditsProjectionSupported(false);
    f.request.mockImplementation(async (...args) => {
      if (args[0].endsWith('/abort')) return { state: 'aborted', operationId: original.operationId,
        sessionId: original.sessionId, writerGeneration: original.writerGeneration, requestHash: args[2].beginRequestHash };
      if (/\/parts\/\d+$/u.test(args[0])) expect(args[2].records.every((record: any) => !record.payload.session?.taskUsage)).toBe(true);
      return ordinary(...args);
    });
    (f.publisher as any).failures.clear(); await f.controls();
    expect(f.publisher.ledger.operationReceipt(original.operationId)?.state).toBe('aborted');
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.operationId).not.toBe(original.operationId);
    (f.publisher as any).failures.clear(); await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
  });

  it.each([
    ['sealed_unpublished', false], ['original_terminal', false], ['sealed_unpublished', true],
  ] as const)('resolves sealed usage as %s with credits support=%s without rewriting it', async (resultState, credits) => {
    const f = fixture();
    f.context.taskCreditsSupported = credits;
    f.context.turnDetailsSupported = false;
    f.context.publicationResolutionSupported = true;
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const publicationId = 'usage-publication';
    const original = f.publisher.ledger.saveRequest({ key: publicationId, scope: f.context.scope, localId: 'local', lane: 'live',
      body: { objectKind: 'message', objectId: 'message', publicationId, sessionId: state.sessionId, deviceId: 'desktop',
        writerGeneration: state.writerGeneration, sourceObjectRevision: '1', payload: { turnUsage: { displayCreditsUsed: '4.84', ...(credits ? { details: { outputTokens: 3 } } : {}) } } },
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: null, lookupVersion: 3, createdAt: 1, attempted: true });
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0].endsWith('/resolve')) {
        const { mode: _mode, connectionGeneration: _generation, ...business } = args[2];
        return { state: resultState, publicationId, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
          ...(resultState === 'sealed_unpublished'
            ? { sealId: 'seal', resolutionRequestHash: payloadHash({ ...business, publicationId }) }
            : { originalRequestHash: 'a'.repeat(64), receipt: { publicationId, state: 'accepted' } }) };
      }
      return ordinary(...args);
    });
    await f.live();
    expect(f.publisher.ledger.request(publicationId)?.body).toEqual(original.body);
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'message')).toBe(false);
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections' && call[2].publicationId === publicationId)).toBe(false);
    expect(f.publisher.ledger.db.prepare('SELECT resolution_receipt FROM availability_requests WHERE key=?').get(publicationId))
      .toMatchObject({ resolution_receipt: expect.stringContaining(resultState) });
  });
});

describe('publisher transient lanes reach device UI', () => {
  function display(f: ReturnType<typeof fixture>): any {
    const bridge: any = new RemoteBridge({ store: f.store, identity: { installationId: 'instance', deviceKey: 'key', databaseId: 'db' },
      runSessionTransaction: operation => f.store.transaction(operation), getOwner: () => f.owner,
      getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.com', request: async () => new Response(),
      metadata: { name: 'Desktop', hostName: 'host', platform: 'macos', appVersion: '1', instanceLabel: 'default' },
      prepare: () => { throw new Error('not used'); }, execute: async () => ({ outcome: 'started' }), onAccountChange: vi.fn(),
    });
    bridge.availability.dispose(); bridge.availability = f.publisher;
    bridge.owner = f.owner; bridge.targetId = 'target'; bridge.registration = { deviceId: 'desktop', ...f.owner, metadataVersion: '1' };
    bridge.generation = '1'; bridge.lastPong = Date.now();
    vi.spyOn(bridge.displaySnapshot, 'read').mockReturnValue({ status: RemoteDisplayHealthStatus.Known, observedAt: Date.now(), settings: null,
      pendingSettings: false, pendingName: false, catalogFailed: false,
      legacy: { pendingSessions: 0, oldest: null, lastSuccess: null }, availability: null });
    cleanup.push(() => bridge.stop());
    return bridge;
  }

  it('keeps a real control request failure near the device and removes it after successful replay', async () => {
    const f = fixture(), now = Date.now();
    f.request.mockRejectedValueOnce(new Error('control request unavailable'));
    await f.controls();
    expect(f.request).toHaveBeenCalled();
    const bridge = display(f), failed = bridge.state();
    expect(failed.syncHealth.lanes).toEqual({ control: RemoteSyncLaneStatus.Backoff });
    expect(failed.syncHealth.status).toBe(RemoteSyncHealthStatus.Degraded);
    expect(remoteConnectionFailure(failed)).toBe('remoteControlSyncFailed');
    expect(remoteTaskContentSummary(failed)).toBeNull();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    expect(bridge.state().syncHealth.lanes).toEqual({});
    expect(remoteConnectionFailure(bridge.state())).toBeNull();
  });

  it('keeps live publication failure separate from control failure, including simultaneous failures', async () => {
    const f = fixture(); await f.controls();
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') throw new Error('live request unavailable');
      return normal(...args);
    });
    await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections')).toBe(true);
    const bridge = display(f), failed = bridge.state();
    expect(failed.syncHealth.lanes).toEqual({ live: RemoteSyncLaneStatus.Backoff });
    expect(remoteConnectionFailure(failed)).toBeNull();
    expect(remoteTaskContentSummary(failed)?.key).toBe('remoteTaskContentUnknown');
    f.store.transaction(() => f.db.prepare('UPDATE cowork_sessions SET title=? WHERE id=?').run('Changed', 'local'));
    f.request.mockRejectedValueOnce(new Error('control request unavailable'));
    await f.controls();
    const both = bridge.state();
    expect(both.syncHealth.lanes).toEqual({ live: RemoteSyncLaneStatus.Backoff, control: RemoteSyncLaneStatus.Backoff });
    expect(remoteConnectionFailure(both)).toBe('remoteControlSyncFailed');
    expect(remoteTaskContentSummary(both)?.key).toBe('remoteTaskContentUnknown');
    expect(f.publisher.displayTransientHealth(null)).toMatchObject({ pending: false, controlBackoff: false, liveBackoff: false });
    expect(f.publisher.displayTransientHealth('another-scope')).toMatchObject({ pending: false, controlBackoff: false, liveBackoff: false });
  });

  it.each(['control', 'live'] as const)('keeps a top-level %s failure until its eligible successful turn', async lane => {
    vi.useFakeTimers();
    try {
      const f = fixture(), publisher = f.publisher as any;
      const method = lane === 'control' ? 'controls' : 'live';
      const run = vi.spyOn(publisher, method).mockRejectedValueOnce(new Error('lane unavailable')).mockResolvedValue(undefined);
      vi.spyOn(publisher, lane === 'control' ? 'live' : 'controls').mockResolvedValue(undefined);
      vi.spyOn(publisher, 'history').mockResolvedValue(undefined);
      publisher.tick(); await vi.advanceTimersByTimeAsync(0);
      expect(f.publisher.displayTransientHealth(f.context.scope)).toMatchObject({ [`${lane}Backoff`]: true });
      await vi.advanceTimersByTimeAsync(999); expect(run).toHaveBeenCalledTimes(1);
      expect(f.publisher.displayTransientHealth(f.context.scope).degraded).toBe(true);
      await vi.advanceTimersByTimeAsync(1); expect(run).toHaveBeenCalledTimes(2);
      expect(f.publisher.displayTransientHealth(f.context.scope)).toMatchObject({ degraded: false, controlBackoff: false, liveBackoff: false });
      f.publisher.stop();
    } finally { vi.useRealTimers(); }
  });
});

describe('September reliability protocols', () => {
  it('never turns a missing current identity into an unowned legacy writer', () => {
    const f = fixture(); f.setContext(null);
    expect(f.publisher.historyOwnership('local')).toMatchObject({ state: 'unavailable', dependency: 'context' });
    expect(f.publisher.legacyHistoryAllowed('local')).toBe(false);
    f.setContext({ ...f.context, supported: false });
    expect(f.publisher.historyOwnership('local')).toMatchObject({ state: 'unowned' });
    expect(f.publisher.legacyHistoryAllowed('local')).toBe(true);
  });
  it('archives a superseded commit and automatically seals a new checkpoint ID', async () => {
    const f = fixture(), ordinary = f.request.getMockImplementation()!;
    let supersede = true;
    f.request.mockImplementation(async (...args) => {
      if (args[0].endsWith('/commit') && supersede) { supersede = false; return { state: 'superseded', controlReady: false, operationId: args[0].split('/')[3], sessionId: args[2].sessionId }; }
      return ordinary(...args);
    });
    await f.controls(); expect(f.publisher.controlReady('local')).toBe(false);
    await f.controls(); expect(f.publisher.controlReady('local')).toBe(true);
    const checkpoints = f.request.mock.calls.filter(call => call[0] === '/control/bootstrap').map(call => call[2].operationId);
    expect(checkpoints).toHaveLength(2); expect(new Set(checkpoints).size).toBe(2);
  });
  it('retains terminal history payload while checkpoint references exist and never re-executes a completed operation', async () => {
    const f = fixture(); await f.controls();
    const publisher = f.publisher as any, state = publisher.ledger.session(f.context.scope,'local');
    const context = { scope: f.context.scope, localId: 'local', sessionId: state.sessionId, writerGeneration: state.writerGeneration, owner: f.owner, deviceId: 'desktop' };
    f.store.history.prepare(context);
    f.store.history.sealOperation({ id: 'history-proof', context, kind: 'recovery', request: {
      checkpointState: { operationId: 'checkpoint-proof' }, snapshot: { records: ['x'.repeat(10000)] }, begin: { frozenThroughSourceSeq: '1' },
    } });
    f.store.history.completeOperation(context,'history-proof',{ state: 'committed', recoveryId: 'history-proof' },{ historyGeneration: '1', resolvedSourceSeq: '1' });
    const operation = f.store.history.operation(context,'history-proof')!;
    publisher.releaseHistoryPayload(f.context,operation);
    expect(f.store.history.operation(context,'history-proof')!.request).toHaveProperty('snapshot');
    publisher.ledger.db.prepare('INSERT INTO availability_receipts VALUES(?,?)').run('checkpoint-proof',JSON.stringify({ state: 'committed' }));
    publisher.ledger.saveRequest({ key: 'checkpoint-proof:part:0', scope: f.context.scope, localId: 'local', lane: 'control', method: 'PUT',
      pathname: '/control/bootstrap/checkpoint-proof/parts/0', version: 1, body: {}, lookup: null, lookupVersion: 1, createdAt: Date.now(), attempted: true });
    publisher.releaseHistoryPayload(f.context,operation);
    expect(f.store.history.operation(context,'history-proof')!.request).toHaveProperty('snapshot');
    publisher.ledger.archiveBootstrap(f.context.scope,'local','checkpoint-proof',{ state: 'committed' });
    publisher.releaseHistoryPayload(f.context,operation);
    expect(f.store.history.operation(context,'history-proof')!.request).not.toHaveProperty('snapshot');
    f.request.mockClear(); await publisher.recoverHistory(f.context,operation);
    expect(f.request).not.toHaveBeenCalled();
  });
  it('drains an unchanged bounded dirty page before publishing later facts', async () => {
    const f = fixture(); f.store.beginRun('local', 'long-run');
    for (let index = 0; index < 30; index++) f.store.put(`approval:local:a-${index}`, {
      approvalId: `a-${index}`, runId: 'long-run', approvalVersion: '2', status: 'approved', operationDigest: 'digest',
    });
    await f.controls();
    for (let index = 0; index < 5; index++) await f.controls();
    for (let index = 0; index < 20; index++) f.store.put(`approval:local:a-${index}`, f.store.get(`approval:local:a-${index}`));
    f.store.put('approval:local:z-new', { approvalId: 'z-new', runId: 'long-run', approvalVersion: '2', status: 'approved', operationDigest: 'digest' });
    for (let index = 0; index < 5; index++) await f.controls();
    expect(f.request.mock.calls.some(call => call[0] === '/control/facts/batches' && call[2].facts.some((fact: any) => fact.payload.approval?.approvalId === 'z-new'))).toBe(true);
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM remote_control_pending WHERE session_id='local'").get()).toEqual({ count: 0 });
  });
  it('keeps a normal run with a hundred closed decisions controllable through bounded facts', async () => {
    const f = fixture(); f.store.beginRun('local', 'long-run');
    for (let index = 0; index < 100; index++) f.store.put(`approval:local:a-${index}`, {
      approvalId: `a-${index}`, runId: 'long-run', approvalVersion: '2', status: 'approved', operationDigest: 'digest',
    });
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    for (let index = 0; index < 10; index++) await f.controls();
    const batches = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches');
    expect(batches.every(call => call[2].facts.length <= 16)).toBe(true);
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM remote_control_pending WHERE session_id='local'").get()).toEqual({ count: 0 });
  });
  it.each([0, 24])('freezes a negotiated complete baseline beyond 64 records and validates each original page receipt (%i large approvals)', async count => {
    const f = fixture(); f.context.checkpointPagesSupported = true;
    if (count) {
      f.store.beginRun('local', 'long-run');
      for (let index = 0; index < count; index++) f.store.put(`approval:local:a-${index}`, {
        approvalId: `a-${index}`, runId: 'long-run', approvalVersion: '1', status: 'pending', operationDigest: 'digest', summary: '历史 🦞'.repeat(500),
      });
    }
    for (let index = 0; index < 80; index++) f.store.transaction(() => {
      const id = `gone-${index}`;
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,2,?)').run(id, 'local', 'assistant', 'gone', '{}', index + 2);
      f.db.prepare('DELETE FROM cowork_messages WHERE id=?').run(id);
    });
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (/\/parts\/\d+$/u.test(args[0])) return { partNo: Number(args[0].split('/').at(-1)), payloadHash: args[2].payloadHash, recordCount: args[2].records.length };
      return ordinary(...args);
    });
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    const begin = f.request.mock.calls.find(call => call[0] === '/control/bootstrap/paged')![2];
    const pages = f.request.mock.calls.filter(call => /\/parts\/\d+$/u.test(call[0])).map(call => call[2]);
    for (const [partNo, part] of pages.entries()) {
      const bytes = Buffer.byteLength(stableJson(part.records));
      expect(bytes).toBeLessThanOrEqual(60 * 1024);
      if (part.records.length < 64 && pages[partNo + 1]) {
        expect(Buffer.byteLength(stableJson([...part.records, pages[partNo + 1].records[0]]))).toBeGreaterThan(60 * 1024);
      }
      expect(begin.pageManifest[partNo]).toMatchObject({ partNo, bytes, recordCount: part.records.length, payloadHash: payloadHash(part.records) });
      expect(part.payloadHash).toBe(begin.pageManifest[partNo].payloadHash);
    }
    expect(begin.totalBytes).toBe(pages.reduce((total, part) => total + Buffer.byteLength(stableJson(part.records)), 0));
    expect(begin.totalRecords).toBe(81 + (count ? 1 + count : 0));
    expect(begin.pageManifest).toHaveLength(pages.length);
    if (count) expect(pages[0].records.length).toBeLessThan(64);
    else expect(pages).toHaveLength(2);
    expect(begin).not.toHaveProperty('pendingCommandIds');
    expect(begin.manifestHash).toBe(payloadHash({ checkpointFormat: begin.checkpointFormat, captureControlRevision: begin.captureControlRevision,
      totalRecords: begin.totalRecords, totalBytes: begin.totalBytes, pageManifest: begin.pageManifest, requiredSets: begin.requiredSets }));
    expect(f.request.mock.calls.filter(call => /\/parts\/\d+$/u.test(call[0])).every(call => Buffer.byteLength(JSON.stringify(call[2])) <= 65536)).toBe(true);
  });
  it('keeps unknown live bytes until an original-ID seal proof is durable, then allows new objects', async () => {
    const f = fixture(); f.context.publicationResolutionSupported = true; await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    f.publisher.ledger.saveRequest({ key: 'unknown-publication', scope: f.context.scope, localId: 'local', lane: 'live',
      body: { objectKind: 'message', objectId: 'message', publicationId: 'unknown-publication', writerGeneration: state.writerGeneration },
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: null, lookupVersion: 3, createdAt: 1, attempted: true });
    f.publisher.ledger.db.prepare("UPDATE availability_requests SET body='{',object_id=NULL,object_kind=NULL WHERE key='unknown-publication'").run();
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'fresh')).toBe(true);
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0].endsWith('/resolve')) {
        const { mode: _mode, connectionGeneration: _generation, ...business } = args[2];
        return { state: 'sealed_unpublished', publicationId: 'unknown-publication', sessionId: state.sessionId, writerGeneration: state.writerGeneration,
          sealId: 'seal', resolutionRequestHash: payloadHash({ ...business, publicationId: 'unknown-publication' }), sealedAt: 'now' };
      }
      return ordinary(...args);
    });
    await f.live();
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'fresh')).toBe(false);
    expect(f.publisher.ledger.db.prepare("SELECT body FROM availability_requests WHERE key='unknown-publication'").get()).toEqual({ body: '{' });
    await f.live(); expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections')).toBe(true);
    expect(f.store.sync('local')?.ack_seq).toBe(0);
  });
  it('never permits a legacy writer when the ownership ledger is unavailable', () => {
    const f = fixture(); vi.spyOn(f.publisher.ledger, 'hasSession').mockImplementation(() => { throw new Error('ledger missing'); });
    expect(f.publisher.historyOwnership('local')).toMatchObject({ state: 'unavailable', dependency: 'control_ledger' });
    expect(f.publisher.legacyHistoryAllowed('local')).toBe(false);
  });
});

describe('availability-first control and current messages', () => {
  it('publishes controls and live content past a poisoned historical outbox without advancing its ACK', async () => {
    const f = fixture();
    f.db.prepare('INSERT INTO remote_outbox VALUES(?,?,?)').run('local', 160, '{');
    f.db.prepare('UPDATE remote_sync SET source_seq=332,ack_seq=159 WHERE local_id=?').run('local');
    await f.controls(); await f.live();
    expect(f.publisher.ownsHistory('local')).toBe(true);
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.phase).toBe('active');
    const live = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    expect(live.payload.blocks[0].text).toBe('Hello'); expect(live.payload).not.toHaveProperty('revision');
    expect(f.store.sync('local')).toMatchObject({ source_seq: 332, ack_seq: 159 });
    expect(f.db.prepare('SELECT event_json FROM remote_outbox').get()).toEqual({ event_json: '{' });
  });
  it('clears the exact live failure after an automatic replay receives a valid ACK', async () => {
    const f = fixture(); f.context.historySupported = false;
    let now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.controls();
    const ordinary = f.request.getMockImplementation()!; let failOnce = true;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections' && failOnce) { failOnce = false; throw new TypeError('fetch failed'); }
      return ordinary(...args);
    });
    await f.live();
    const original = f.publisher.ledger.pending(f.context.scope, 'live', 'local')[0];
    expect(original).toBeDefined();
    expect(f.publisher.sessionHealth('local')).toMatchObject({ degraded: true });
    now += 1001;
    await f.live();
    expect(f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').map(call => call[2].publicationId))
      .toEqual([original.key, original.key]);
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toEqual([]);
    expect(f.publisher.sessionHealth('local')).toMatchObject({ ready: true, pending: false, degraded: false });
  });
  it('clears a recovered task scan failure only after a successful scan', async () => {
    const f = fixture(); f.context.historySupported = false;
    let now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.controls();
    vi.spyOn(f.publisher.ledger, 'scanPending').mockImplementationOnce(() => { throw new Error('Temporary ledger read failure'); });
    await f.live();
    expect(f.publisher.sessionHealth('local')).toMatchObject({ degraded: true });
    now += 1001;
    await f.live();
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result.state).toBe('accepted');
    expect(f.publisher.sessionHealth('local')).toMatchObject({ ready: true, pending: false, degraded: false });
  });
  it.each(['invalid receipt', 'changed connection'])('retains a live failure after replay with %s', async failure => {
    const f = fixture(); f.context.historySupported = false;
    let now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.controls();
    const ordinary = f.request.getMockImplementation()!; let first = true;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') {
        if (first) { first = false; throw new TypeError('fetch failed'); }
        if (failure === 'invalid receipt') return { publicationId: 'wrong-publication', state: 'accepted' };
        f.setContext({ ...f.context, generation: '2' });
      }
      return ordinary(...args);
    });
    await f.live(); now += 1001; await f.live();
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toHaveLength(1);
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')).toBeNull();
    expect((f.publisher as any).failures.has(`${f.context.scope}:live:local:message:message`)).toBe(true);
    expect(f.publisher.sessionHealth('local')).toMatchObject({ degraded: true });
  });
  it('keeps other object, task and persisted faults when a live replay succeeds', async () => {
    const f = fixture(); f.context.historySupported = false;
    let now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.controls();
    const ordinary = f.request.getMockImplementation()!; let first = true;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections' && first) { first = false; throw new TypeError('fetch failed'); }
      return ordinary(...args);
    });
    await f.live();
    const publisher = f.publisher as any;
    const otherKeys = [`${f.context.scope}:live:local:message:other`, `${f.context.scope}:live:other-task`, `${f.context.scope}:control:local`];
    for (const key of otherKeys) publisher.fail(key, new TypeError('fetch failed'));
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:other', 'other-fault');
    now += 1001; await f.live();
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toEqual([]);
    expect(publisher.failures.has(`${f.context.scope}:live:local:message:message`)).toBe(false);
    for (const key of otherKeys) expect(publisher.failures.has(key)).toBe(true);
    expect(f.publisher.ledger.db.prepare('SELECT object_key FROM availability_faults WHERE scope=? AND local_id=?').get(f.context.scope, 'local'))
      .toEqual({ object_key: 'message:other' });
    expect(f.publisher.sessionHealth('local')).toMatchObject({ degraded: true });
  });
  it('keeps a fault persistence failure recorded after the task scan succeeds', async () => {
    const f = fixture(); await f.controls();
    vi.spyOn((f.publisher as any).encoder, 'project').mockRejectedValueOnce(new Error('Invalid object encoding'));
    vi.spyOn(f.publisher.ledger, 'objectFault').mockImplementationOnce(() => { throw new Error('Fault ledger write unavailable'); });
    await f.live();
    expect((f.publisher as any).failures.has(`${f.context.scope}:live:local`)).toBe(true);
    expect(f.publisher.sessionHealth('local')).toMatchObject({ degraded: true });
  });
  it('replays a lost live response with the original ID and body before publishing a newer core revision', async () => {
    const f = fixture(); await f.controls();
    const ordinary = f.request.getMockImplementation()!; let first = true;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections' && first) { first = false; throw new TypeError('lost response'); }
      return ordinary(...args);
    });
    await f.live();
    const initial = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run('Hello again', 'message'));
    (f.publisher as any).failures.clear();
    await f.live();
    const publications = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections');
    expect(publications[1][2]).toEqual(initial);
    expect(f.request.mock.calls.some(call => call[0].startsWith('/sync/live-projections/') && call[1] === 'GET')).toBe(true);
    (f.publisher as any).liveScan.clear(); await f.live();
    const latest = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').at(-1)![2];
    expect(latest.publicationId).not.toBe(initial.publicationId); expect(latest.sourceObjectRevision).toBe('2');
  });
  it.each(['BUSY', 'BUDGET', 'CONTEXT_CHANGED', 'WORKER_EXIT'])('retries a transient encoder %s without persisting a corrupt-object fault', async reason => {
    const f = fixture(); await f.controls();
    vi.spyOn((f.publisher as any).encoder, 'project').mockRejectedValueOnce(new Error(`REMOTE_LIVE_ENCODER_${reason}`));
    await f.live();
    expect(f.publisher.ledger.db.prepare('SELECT * FROM availability_faults').all()).toEqual([]);
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 600000);
    await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections' && call[2].objectId === 'message')).toBe(true);
  });
  it('keeps deterministic rejection local to one display object', async () => {
    const f = fixture();
    f.store.transaction(() => f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,3,2)').run('bad', 'local', 'assistant', 'bad', '{'));
    await f.controls(); await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections' && call[2].objectId === 'message')).toBe(true);
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.phase).toBe('active');
  });
  it('does not perform network requests for unchanged idle controls or acknowledged live objects', async () => {
    const f = fixture(); await f.controls(); await f.live(); f.request.mockClear();
    await f.controls(); await f.live();
    expect(f.request).not.toHaveBeenCalled();
  });
  it('carries terminal run changes through the independent fact stream', async () => {
    const f = fixture(); f.store.beginRun('local', 'run'); f.store.updateRun('local', 'running');
    await f.controls(); f.request.mockClear();
    f.store.updateRun('local', 'succeeded'); await f.controls();
    const body = f.request.mock.calls.find(call => call[0] === '/control/facts/batches')![2];
    expect(body.facts.some((fact: any) => fact.payload.run?.status === 'succeeded')).toBe(true);
    expect(f.store.sync('local')!.ack_seq).toBe(0);
  });
  it('increments per-object revision in the core transaction and rolls it back with failed mutations', async () => {
    const f = fixture();
    expect(() => f.store.transaction(() => {
      f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run('rolled back', 'message'); throw new Error('fail');
    })).toThrow('fail');
    expect(f.db.prepare('SELECT revision FROM remote_live_revisions WHERE object_id=?').get('message')).toEqual({ revision: 1 });
  });
  it('fences legacy history before the activation response is known', async () => {
    const f = fixture(); f.request.mockRejectedValue(new TypeError('offline'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await f.controls(); expect(f.publisher.ownsHistory('local')).toBe(true);
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.phase).toBe('activating');
  });
  it('does not replace a missing sidecar writer or fall back to legacy after core adoption', async () => {
    const f = fixture(); f.context.targetId = 'target'; f.context.environment = 'target';
    f.db.prepare("UPDATE remote_sync SET sync_environment='target' WHERE local_id='local'").run();
    await f.controls();
    f.publisher.ledger.db.prepare('DELETE FROM availability_sessions WHERE scope=? AND local_id=?').run(f.context.scope, 'local');
    expect(f.publisher.historyOwnership('local')).toMatchObject({ state: 'unavailable', dependency: 'control_ledger' });
    expect(f.publisher.legacyHistoryAllowed('local')).toBe(false);
    f.request.mockClear(); await f.controls();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.hasSession(f.context.scope, 'local')).toBe(false);
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(true);
  });
  it('publishes a deletion as a protected source revision rather than reviving its old live body', async () => {
    const f = fixture(); await f.controls(); await f.live(); f.request.mockClear();
    f.store.transaction(() => f.db.prepare('DELETE FROM cowork_messages WHERE id=?').run('message'));
    await f.controls(); await f.live();
    const body = f.request.mock.calls.find(call => call[0] === '/control/facts/batches')![2];
    expect(body.facts.some((fact: any) => fact.eventType === 'message.deleted' && fact.payload.sourceObjectRevision === '2')).toBe(true);
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections')).toBe(false);
  });
});

describe('durable control transitions and capability retirement', () => {
  it('does not advance past required deletions omitted from the first bounded wire batch', async () => {
    const f = fixture(); await f.controls();
    const pending = Array.from({ length: 16 }, (_, index) => `a-${String(index).padStart(2, '0')}`);
    const required = Array.from({ length: 4 }, (_, index) => `z-${index}`);
    for (const id of [...pending, ...required]) f.db.prepare("INSERT INTO remote_live_revisions VALUES('local',?,7,1)").run(id);
    f.db.prepare("UPDATE remote_control_revisions SET revision=revision+1 WHERE session_id='local'").run();
    const revision = (f.db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='local'").get() as { revision: number }).revision;
    for (const id of pending) f.db.prepare("INSERT INTO remote_control_pending VALUES('local',?,?)").run(`message.deleted:${id}`, revision);
    const publisher: any = f.publisher, state = f.publisher.ledger.session(f.context.scope, 'local')!;
    publisher.reconciliation.next(f.store, state, `${publisher.reconciliationId}:0:${publisher.timerEpoch}`);
    // Earlier pages were already scanned, but another target left smaller IDs in the shared queue.
    f.publisher.ledger.db.prepare("UPDATE availability_control_reconcile SET phase='deleted_message',cursor='m' WHERE scope=? AND local_id='local'")
      .run(f.context.scope);
    const cursor = () => f.publisher.ledger.db.prepare("SELECT phase,cursor FROM availability_control_reconcile WHERE scope=? AND local_id='local'").get(f.context.scope);
    f.request.mockClear(); await f.controls();
    expect(f.request.mock.calls[0][2].facts).toHaveLength(16);
    expect(cursor()).toEqual({ phase: 'deleted_message', cursor: 'm' });
    expect(required.every(id => !Object.hasOwn(f.publisher.ledger.session(f.context.scope, 'local')!.records, `message.deleted:${id}`))).toBe(true);
    await f.controls();
    expect(cursor()).toEqual({ phase: 'deleted_message', cursor: 'z-3' });
    expect(required.every(id => Object.hasOwn(f.publisher.ledger.session(f.context.scope, 'local')!.records, `message.deleted:${id}`))).toBe(true);
    await f.controls(); expect(cursor()).toEqual({ phase: 'complete', cursor: '' });
    expect(f.publisher.ledger.session(f.context.scope, 'local')!.controlRevision).toBe(String(revision));
    const deleted = f.request.mock.calls.flatMap(call => call[2].facts).filter(fact => fact.eventType === 'message.deleted').map(fact => fact.payload.messageId);
    expect(deleted).toEqual([...pending, ...required]);
  });

  it('drains only proven foreign control hints and finishes reconciliation with more than one foreign page', async () => {
    const f = fixture(); f.store.beginRun('local', 'run-a'); await f.controls();
    f.store.updateRun('local', 'succeeded'); f.store.beginRun('local', 'run-b');
    for (let index = 0; index < 20; index++) f.store.put(`approval:local:foreign-${index}`, {
      approvalId: `foreign-${index}`, runId: 'run-b', approvalVersion: '2', status: 'approved', operationDigest: 'digest',
    });
    f.store.put('question:local:foreign-question', { questionId: 'foreign-question', runId: 'run-b', questionVersion: '2', status: 'cancelled' });
    f.store.put('syncTargetHistory:local', { targetId: 'target', runIds: ['run-b'] });
    f.request.mockClear();
    for (let turn = 0; turn < 24; turn++) await f.controls();
    const facts = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches').flatMap(call => call[2].facts);
    expect(facts.some(fact => fact.payload.run?.runId === 'run-b' || fact.payload.approval?.runId === 'run-b'
      || fact.payload.question?.runId === 'run-b')).toBe(false);
    expect(facts.some(fact => fact.payload.run?.runId === 'run-a' && fact.payload.run.status === 'succeeded')).toBe(true);
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM remote_control_pending WHERE session_id='local'").get()).toEqual({ count: 0 });
    const revision = (f.db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='local'").get() as { revision: number }).revision;
    expect(f.publisher.ledger.session(f.context.scope, 'local')!.controlRevision).toBe(String(revision));
    f.request.mockClear(); await f.controls(); await f.controls(); expect(f.request).not.toHaveBeenCalled();
  });

  it('preserves foreign-looking pending objects when their original evidence is missing', async () => {
    const f = fixture(); await f.controls();
    f.store.put('syncTargetHistory:local', { targetId: 'target', runIds: ['missing-run'] });
    f.store.put('control:local', '2');
    f.db.prepare("INSERT INTO remote_control_pending VALUES('local','run.updated:missing-run',1)").run();
    f.db.prepare("INSERT INTO remote_control_pending VALUES('local','approval.updated:missing-decision',1)").run();
    for (let turn = 0; turn < 12; turn++) await f.controls();
    expect(f.db.prepare("SELECT COUNT(*) AS count FROM remote_control_pending WHERE session_id='local'").get()).toEqual({ count: 2 });
    expect(f.publisher.ledger.session(f.context.scope, 'local')!.controlRevision).toBe('0');
  });

  it('reconciles the original target after another target consumed every shared control pending entry', async () => {
    const f = fixture();
    f.store.beginRun('local', 'run-a'); f.store.updateRun('local', 'running');
    f.store.put('approval:local:decision-a', { approvalId: 'decision-a', runId: 'run-a', approvalVersion: '1', status: 'pending', operationDigest: 'digest' });
    await f.controls();
    const original = f.publisher.ledger.session(f.context.scope, 'local')!;
    const other = { ...f.context, scope: 'other:1:personal:desktop', routeEpoch: 2 };
    f.setContext(other); f.publisher.invalidateContext();
    f.store.updateRun('local', 'succeeded');
    f.store.put('approval:local:decision-a', { approvalId: 'decision-a', runId: 'run-a', approvalVersion: '2', status: 'approved', operationDigest: 'digest' });
    f.store.beginRun('local', 'run-b'); f.store.updateRun('local', 'running');
    f.store.put('syncTargetHistory:local', { targetId: 'other', runIds: ['run-a'] });
    // Another target can consume this derived queue. The original target's receipt baseline is untouched.
    f.db.prepare('DELETE FROM remote_control_pending WHERE session_id=?').run('local');
    f.publisher.ledger.saveSession({ ...original, scope: other.scope, writerGeneration: 'other-writer', controlEpoch: 'other-epoch', records: {} });
    f.setContext({ ...f.context, routeEpoch: 3 }); f.publisher.invalidateContext();
    f.store.put('syncTargetHistory:local', { targetId: 'target', runIds: ['run-b'] });
    f.request.mockClear();
    for (let turn = 0; turn < 16; turn++) await f.controls();
    const facts = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches').flatMap(call => call[2].facts);
    expect(facts.some(fact => fact.payload.run?.runId === 'run-a' && fact.payload.run.status === 'succeeded')).toBe(true);
    expect(facts.some(fact => fact.payload.approval?.approvalId === 'decision-a' && fact.payload.approval.status === 'approved')).toBe(true);
    expect(facts.some(fact => fact.payload.run?.runId === 'run-b')).toBe(false);
    expect(f.publisher.ledger.session(other.scope, 'local')!.factSeq).toBe(original.factSeq);
    expect(f.request.mock.calls.every(call => call[0] === '/control/facts/batches')).toBe(true);
    expect(f.request.mock.calls.every(call => !Object.hasOwn(call[2], 'controlReconciliation'))).toBe(true);
    expect(f.publisher.ledger.db.prepare('SELECT phase FROM availability_control_reconcile WHERE scope=? AND local_id=?')
      .get(f.context.scope, 'local')).toEqual({ phase: 'complete' });
  });

  it('scans closed decisions beyond the bounded receipt hash cache even when the global queue is empty', async () => {
    const f = fixture(); f.store.beginRun('local', 'run'); await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    for (let index = 0; index < 18; index++) f.store.put(`approval:local:closed-${String(index).padStart(2, '0')}`, {
      approvalId: `closed-${String(index).padStart(2, '0')}`, runId: 'run', approvalVersion: '2', status: 'approved', operationDigest: 'digest',
    });
    f.db.prepare('DELETE FROM remote_control_pending WHERE session_id=?').run('local');
    // None of these historical decisions is in this target's suppression cache.
    expect(Object.keys(state.records).some(key => key.startsWith('approval.updated:'))).toBe(false);
    f.request.mockClear();
    for (let turn = 0; turn < 24; turn++) await f.controls();
    const approvals = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches')
      .flatMap(call => call[2].facts).flatMap(fact => fact.payload.approval ? [fact.payload.approval.approvalId] : []);
    expect(new Set(approvals).size).toBe(18);
    expect(f.request.mock.calls.every(call => call[2].facts.length <= 16)).toBe(true);
    f.request.mockClear(); await f.controls(); expect(f.request).not.toHaveBeenCalled();
  });

  it('publishes the previous terminal run even if another run started before the next scan', async () => {
    const f = fixture(); f.store.beginRun('local', 'first'); f.store.updateRun('local', 'running'); await f.controls();
    f.store.updateRun('local', 'succeeded'); f.store.beginRun('local', 'second'); f.store.updateRun('local', 'running');
    f.request.mockClear(); await f.controls();
    const facts = f.request.mock.calls.find(call => call[0] === '/control/facts/batches')![2].facts;
    expect(facts.some((fact: any) => fact.payload.run?.runId === 'first' && fact.payload.run.status === 'succeeded')).toBe(true);
    expect(facts.some((fact: any) => fact.payload.run?.runId === 'second' && fact.payload.run.status === 'running')).toBe(true);
  });
  it('continues an active writer after capabilities stop admitting new writers', async () => {
    const f = fixture(); await f.controls(); f.setContext({ ...f.context, supported: false });
    f.store.beginRun('local', 'new-run'); f.request.mockClear(); await f.controls(); await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/control/facts/batches')).toBe(true);
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections')).toBe(true);
  });
  it('does not fence a previously legacy session when capabilities are absent', async () => {
    const f = fixture(); f.setContext({ ...f.context, supported: false }); await f.controls();
    expect(f.publisher.ownsHistory('local')).toBe(false); expect(f.request).not.toHaveBeenCalled();
  });
  it('keeps a rejected full publication terminal and schedules a new explicit desktop-only fallback', async () => {
    const f = fixture(); await f.controls();
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => args[0] === '/sync/live-projections' && args[2].representation === 'complete'
      ? { publicationId: args[2].publicationId, state: 'rejected', reason: 'INVALID_REMOTE_REQUEST' } : ordinary(...args));
    await f.live(); const original = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    await f.live(); const fallback = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').at(-1)![2];
    expect(fallback.publicationId).not.toBe(original.publicationId); expect(fallback.sourceObjectRevision).toBe(original.sourceObjectRevision);
    expect(fallback.payload).toMatchObject({ contentState: 'desktop_only', blocks: [], contentUnavailableReason: 'CONTENT_UNAVAILABLE' });
  });
});


describe('explicit historical gaps', () => {
  it('seals a known bad display event as a gap while preserving old exact ACK and original bytes', async () => {
    const f = fixture();
    const original = JSON.stringify({ sourceSeq: '1',eventId: 'legacy-display',eventType: 'message.upsert',occurredAt: new Date().toISOString(),payload: { message: { invalid: true } } });
    f.db.prepare('INSERT INTO remote_outbox VALUES(?,?,?)').run('local',1,original);
    f.db.prepare("UPDATE remote_sync SET source_seq=1,ack_seq=0 WHERE local_id='local'").run();
    const normal = f.request.getMockImplementation()!; let recovery: any;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/mode-activations') return { writerGeneration: args[2].writerGeneration,state: recovery ? 'active' : f.publisher.controlReady('local') ? 'active' : 'fenced',pendingCommandIds: [],pendingCommands: [] };
      if (args[0].startsWith('/sync/state?')) return { historyGeneration: '0',historyResolvedSourceSeq: '0',streamEpoch: 'stream' };
      if (args[0] === '/sync/recoveries') { recovery = args[2]; return { state: 'preparing' }; }
      if (args[0].startsWith('/sync/recoveries/') && args[0].endsWith('/commit')) return { state: 'committed',recoveryId: recovery.recoveryId,historyGeneration: '1',resolvedSourceSeq: '1',exactSourcePrefix: '0' };
      return normal(...args);
    });
    await f.controls(); await (f.publisher as any).history(f.context);
    expect(recovery.sourceManifest).toEqual([{ sourceSeq: '1',eventId: 'legacy-display',eventType: 'message.upsert',payloadHash: expect.any(String) }]);
    const activationIds = f.request.mock.calls.filter(call => call[0] === '/sync/mode-activations').map(call => call[2].operationId);
    expect(activationIds).not.toContain(recovery.recoveryId);
    const checkpoint = f.request.mock.calls.filter(call => call[0] === '/control/bootstrap').at(-1)![2];
    expect(checkpoint.sourceManifestHash).toBeDefined(); expect(checkpoint.frozenThroughSourceSeq).toBe('1');
    expect(f.store.sync('local')).toMatchObject({ source_seq: 1,ack_seq: 0 });
    expect(f.db.prepare('SELECT event_json FROM remote_outbox').get()).toEqual({ event_json: original });
    const state = f.publisher.ledger.session(f.context.scope,'local')!;
    const historyContext = { scope: f.context.scope,localId: 'local',sessionId: state.sessionId,writerGeneration: state.writerGeneration,owner: f.owner,deviceId: 'desktop' };
    expect(f.store.history.session(historyContext)).toMatchObject({ resolvedSourceSeq: '1',historyGeneration: '1' });
    await f.live(); expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections')).toBe(true);
  });
  it('refuses protected history without actual core execution evidence while current messages continue', async () => {
    const f = fixture(); vi.spyOn(console,'warn').mockImplementation(() => {});
    f.db.prepare('INSERT INTO remote_outbox VALUES(?,?,?)').run('local',1,JSON.stringify({ sourceSeq: '1',eventId: 'missing-core',eventType: 'run.updated',payload: { run: { runId: 'unknown',status: 'running',statusVersion: '2' } } }));
    f.db.prepare("UPDATE remote_sync SET source_seq=1 WHERE local_id='local'").run();
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0].startsWith('/sync/state?')) return { historyGeneration: '0',historyResolvedSourceSeq: '0',streamEpoch: 'stream' };
      if (args[0] === '/sync/mode-activations' && f.publisher.controlReady('local')) return { writerGeneration: args[2].writerGeneration,state: 'active',pendingCommandIds: [],pendingCommands: [] };
      return normal(...args);
    });
    await f.controls(); await (f.publisher as any).history(f.context); await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/recoveries')).toBe(false);
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections')).toBe(true);
    expect(f.publisher.controlReady('local')).toBe(true); expect(f.store.sync('local')!.ack_seq).toBe(0);
  });
});

describe('independent fact reconciliation invariants', () => {
  it('retains source work after a covering checkpoint and rejects mismatched batch identity', async () => {
    const f = fixture();
    await f.controls();
    f.store.beginRun('local', 'pending');
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => args[0] === '/control/facts/batches'
      ? { state: 'committed', batchId: 'wrong', lastFactSeq: args[2].lastFactSeq } : normal(...args));
    await f.controls();
    const pending = f.publisher.ledger.pending(f.context.scope, 'control', 'local')[0];
    expect(pending).toBeDefined();
    (f.publisher as any).failures.clear();
    f.request.mockImplementation(async (...args) => args[0] === pending.lookup
      ? { state: 'covered_by_checkpoint', lastFactSeq: pending.body.lastFactSeq } : normal(...args));
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(f.publisher.ledger.request(pending.key)).toBeNull();
    expect(f.publisher.ledger.controlHashes(state, ['run.updated:pending'])).toEqual({});
    expect(f.db.prepare("SELECT 1 FROM remote_control_pending WHERE object_key='run.updated:pending'").get()).toBeDefined();
    f.request.mockClear().mockImplementation(normal);
    await f.controls();
    expect(f.request.mock.calls[0][2].facts.some((fact: any) => fact.payload.run?.runId === 'pending')).toBe(true);
  });

  it('does not regress a newer checkpoint when an older unknown batch receipt arrives', async () => {
    const f = fixture(); await f.controls();
    const current = f.publisher.ledger.session(f.context.scope,'local')!;
    const previous = { ...current, factSeq: '10', controlRevision: '1', records: {} };
    const request = (f.publisher as any).save(f.context,previous,'old-batch','control','/control/facts/batches',{
      batchId: 'old-batch',controlEpoch: current.controlEpoch,firstFactSeq: '11',lastFactSeq: '11',coreRevision: '2',ackCoreRevision: '2',
      facts: [{ eventType: 'run.updated',eventId: 'old-event',factSeq: '11',payload: { run: { runId: 'old',status: 'running' } } }],
    },1,'/control/operations/old-batch');
    f.publisher.ledger.attempted(request);
    current.factSeq = '1000'; current.controlRevision = '500'; current.records = { latest: 'preserve' }; f.publisher.ledger.saveSession(current);
    f.request.mockResolvedValue({ state: 'committed',lastFactSeq: '11' });
    await (f.publisher as any).facts(f.context,previous);
    expect(f.publisher.ledger.session(f.context.scope,'local')).toMatchObject({ factSeq: '1000',controlRevision: '500',records: { latest: 'preserve' } });
    expect(f.publisher.ledger.request('old-batch')).toBeNull();
  });
  it('keeps distinct message tombstones and chunks a large control change without losing the remainder', async () => {
    const f = fixture(); await f.controls();
    f.store.transaction(() => {
      for (let index=0; index<20; index++) {
        const id = `deleted-${index}`;
        f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,2,?)').run(id,'local','assistant','gone','{}',index+2);
        f.db.prepare('DELETE FROM cowork_messages WHERE id=?').run(id);
      }
    });
    await f.controls(); await f.controls();
    const batches = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches');
    expect(batches.length).toBe(2); expect(batches.every(call => call[2].facts.length<=16)).toBe(true);
    const ids = batches.flatMap(call => call[2].facts.filter((fact:any) => fact.eventType==='message.deleted').map((fact:any) => fact.payload.messageId));
    expect(new Set(ids).size).toBe(20);
  });
  it('publishes the authentic locally resolved approval requested by server activation', async () => {
    const f = fixture(); f.store.beginRun('local','old-run'); f.store.updateRun('local','succeeded'); f.store.beginRun('local','current-run');
    f.store.put('approval:local:approval', { approvalId: 'approval',runId: 'old-run',approvalVersion: '2',status: 'approved',operationDigest: 'digest' });
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => args[0] === '/sync/mode-activations'
      ? { writerGeneration: args[2].writerGeneration,state:'fenced',pendingCommandIds: [],pendingRunIds:['old-run'],pendingApprovalIds:['approval'] }
      : normal(...args));
    await f.controls();
    const records = f.request.mock.calls.filter(call => /\/parts\/\d+$/u.test(call[0])).flatMap(call => call[2].records || []);
    expect(records.some((record:any) => record.payload.approval?.approvalId==='approval' && record.payload.approval?.status==='approved')).toBe(true);
    expect(records.some((record:any) => record.payload.run?.runId==='old-run' && record.payload.run?.status==='succeeded')).toBe(true);
  });
});

it('does not let accumulated acknowledged tombstones block later controls', async () => {
  const f = fixture(); await f.controls();
  for (let index=0; index<80; index++) f.store.transaction(() => {
    const id=`gone-${index}`;
    f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,2,?)').run(id,'local','assistant','gone','{}',index+2);
    f.db.prepare('DELETE FROM cowork_messages WHERE id=?').run(id);
  });
  for (let batch=0; batch<8; batch++) await f.controls();
  expect(f.db.prepare("SELECT COUNT(*) AS count FROM remote_control_pending WHERE object_key LIKE 'message.deleted:%'").get()).toEqual({ count:0 });
  f.store.beginRun('local','after-deletes'); f.request.mockClear(); await f.controls();
  expect(f.request.mock.calls.some(call => call[0]==='/control/facts/batches' && call[2].facts.some((fact:any)=>fact.payload.run?.runId==='after-deletes'))).toBe(true);
});
it('yields an optional checkpoint as soon as a new core control appears during its network await', async () => {
  const f = fixture(); await f.controls();
  const state=f.publisher.ledger.session(f.context.scope,'local')!;
  const request=(f.publisher as any).save(f.context,state,'yield-operation','control','/control/bootstrap',{ operationId:'yield-operation' },1,null);
  f.request.mockImplementation(async () => { f.store.beginRun('local','new-control'); return { state:'uploading' }; });
  await expect((f.publisher as any).serialControl(f.context,async () => {
    (f.publisher as any).checkpointRevision={ localId:'local',revision:String((f.db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='local'").get() as any).revision) };
    await (f.publisher as any).send(f.context,request);
  })).rejects.toThrow('REMOTE_HISTORY_CHECKPOINT_YIELDED');
  expect((f.publisher as any).controlWork).toBeNull(); expect(f.publisher.ledger.request('yield-operation')?.attempted).toBe(true);
  expect((f.request.mock.calls.at(-1) as any[])[4]).toBeLessThanOrEqual(3000);
});

it('keeps current messages independent of an expired history control checkpoint budget', async () => {
  const f=fixture(); await f.controls();
  (f.publisher as any).checkpointDeadline=Date.now()-1;
  (f.publisher as any).checkpointRevision={ localId:'local',revision:'invalid' };
  await f.live();
  const call=f.request.mock.calls.find(item=>item[0]==='/sync/live-projections');
  expect(call).toBeDefined(); expect((call as any[])[4]).toBeUndefined();
});
it('reconciles a superseded saved checkpoint by aborting the original recovery before sealing a replacement', async () => {
  const f=fixture(); await f.controls();
  const state=f.publisher.ledger.session(f.context.scope,'local')!;
  const historyContext={ scope:f.context.scope,localId:'local',sessionId:state.sessionId,writerGeneration:state.writerGeneration,owner:f.owner,deviceId:'desktop' };
  f.store.history.prepare(historyContext);
  const checkpoint={ ...state,operationId:'old-checkpoint' };
  const operation=f.store.history.sealOperation({ id:'old-recovery',context:historyContext,kind:'recovery',request:{
    checkpointState:checkpoint,snapshot:{ revision:'1',hash:'',records:[] },extra:{},
    begin:{ deviceId:'desktop',owner:f.owner,sessionId:state.sessionId,localSessionId:'local',writerGeneration:state.writerGeneration,mode:'online',recoveryId:'old-recovery' },
  } });
  const begin=(f.publisher as any).save(f.context,checkpoint,'old-checkpoint:begin','control','/control/bootstrap',{
    operationId:'old-checkpoint',controlEpoch:state.controlEpoch,throughFactSeq:'1' },1,'/control/operations/old-checkpoint');
  f.publisher.ledger.attempted(begin);
  f.request.mockImplementation(async (...args) => {
    if(args[0]==='/control/bootstrap/old-checkpoint/abort')return{ state:'aborted' };
    if(args[0]==='/sync/recoveries/old-recovery/abort')return{ state:'aborted',recoveryId:'old-recovery' };
    throw new Error('unexpected request');
  });
  await (f.publisher as any).abortRecovery(f.context,operation);
  expect(f.store.history.operation(historyContext,'old-recovery')?.state).toBe('complete');
  expect(f.store.history.pending(historyContext)).toEqual([]);
  expect(f.publisher.controlReady('local')).toBe(true);
});

describe('phone run evidence in the initial control checkpoint', () => {
  const runId = 'reserved-phone-run';
  const claim = { id: 'phone-command', status: 'received', claimId: 'claim', statusVersion: 2, runId };
  function pendingActivation(f: ReturnType<typeof fixture>, command: Record<string, unknown>) {
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/mode-activations') return { ...await normal(...args), pendingRunIds: [],
        pendingCommandIds: [claim.id], pendingCommands: [claim], operationId: args[2].operationId, sessionId: args[2].sessionId };
      if (args[0] === '/commands/phone-command') return { commandId: claim.id, deviceId: f.context.deviceId,
        sessionId: f.store.sync('local')!.session_id, type: 'create_session', runId, statusVersion: '3', ...command };
      return normal(...args);
    });
    return normal;
  }

  it.each([true, false])('keeps the same activation across reconnects and 24h of unchanged evidence (private=%s)', async privateRun => {
    const f = fixture();
    if (privateRun) f.store.put(`runPublished:${runId}`, false);
    pendingActivation(f, { status: 'applied' });
    const start = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    await f.controls();
    const original = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(original.phase).toBe('bootstrap');
    expect(original.bootstrapObservation?.activationId).toBe(f.request.mock.calls[0][2].operationId);
    expect(original.bootstrapRunWait?.nextAt).toBeGreaterThanOrEqual(start + 60_000);
    for (let index = 0; index < 3; index++) {
      f.publisher.invalidateContext();
      clock.mockReturnValue(start + 15_000 * (index + 1));
      await f.controls();
    }
    expect(f.request).toHaveBeenCalledTimes(1);
    for (let hour = 1; hour <= 24; hour++) {
      clock.mockReturnValue(start + 3_600_000 * hour);
      f.publisher.invalidateContext();
      await f.controls();
    }
    const probes = f.request.mock.calls.slice(1);
    expect(probes.length).toBeGreaterThan(0);
    expect(probes.every(([path, method]) => path === '/commands/phone-command' && method === 'GET')).toBe(true);
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.operationId).toBe(original.operationId);
    expect(f.store.run('local')).toBeFalsy();
    expect(f.publisher.controlReady('local')).toBe(false);
    if (privateRun) {
      expect(() => f.store.beginRun('local', runId, claim.id)).toThrow('REMOTE_RUN_EVIDENCE_INVALID');
      // Simulate late arrival of the original run over its existing private marker.
      const originalRun = { runId, status: 'succeeded', statusVersion: '2', startedAt: new Date(start).toISOString(),
        finishedAt: new Date(start + 1000).toISOString(), error: null };
      f.store.put('run:local', originalRun);
      f.store.put(`runHistory:local:${runId}`, originalRun);
      f.store.put('runCommand:local', claim.id);
    } else f.store.beginRun('local', runId, claim.id);
    f.store.markRunDispatched('local');
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    expect(f.request.mock.calls.find(call => call[0] === '/control/bootstrap')![2].operationId).toBe(original.operationId);
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.bootstrapRunWait).toBeUndefined();
  });

  it('reconciles a lost activation receipt under its original ID before waiting for the reserved run', async () => {
    const f = fixture();
    pendingActivation(f, { status: 'received' });
    const pending = f.request.getMockImplementation()!;
    let receipt: any;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/mode-activations') {
        receipt = await pending(...args);
        throw new Error('offline');
      }
      if (args[0] === `/sync/mode-activations/${receipt.operationId}`) return receipt;
      throw new Error('unexpected');
    });
    await f.controls();
    f.publisher.invalidateContext();
    await f.controls();
    await f.controls();
    expect(f.request.mock.calls.map(call => [call[0], call[1]])).toEqual([
      ['/sync/mode-activations', 'POST'], [`/sync/mode-activations/${receipt.operationId}`, 'GET'],
    ]);
    expect(f.publisher.ledger.session(f.context.scope, 'local')).toMatchObject({
      phase: 'bootstrap', bootstrapObservation: { activationId: receipt.operationId }, bootstrapRunWait: { probes: 0 },
    });
  });

  it('re-observes a rejected reservation only once, even if the activation still returns that command', async () => {
    const f = fixture();
    pendingActivation(f, { status: 'rejected' });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await f.controls();
    const original = f.publisher.ledger.session(f.context.scope, 'local')!;
    clock.mockReturnValue(original.bootstrapRunWait!.nextAt);
    await f.controls();
    const refreshed = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(refreshed.phase).toBe('activating');
    expect(refreshed.bootstrapRunWait?.replacement).toMatchObject({ activationId: original.bootstrapObservation!.activationId,
      status: 'rejected', commandId: claim.id });
    await f.controls();
    f.publisher.invalidateContext();
    clock.mockReturnValue(Date.now() + 24 * 3_600_000);
    await f.controls();
    expect(f.request.mock.calls.map(call => call[0])).toEqual(['/sync/mode-activations', '/commands/phone-command', '/sync/mode-activations']);
    expect(f.publisher.controlReady('local')).toBe(false);
  });

  it('activates after a verified expiry without inventing a run', async () => {
    const f = fixture();
    const normal = pendingActivation(f, { status: 'expired' });
    await f.controls();
    const original = f.publisher.ledger.session(f.context.scope, 'local')!;
    vi.spyOn(Date, 'now').mockReturnValue(original.bootstrapRunWait!.nextAt);
    await f.controls();
    f.request.mockImplementation(normal);
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    expect(f.request.mock.calls.find(call => call[0] === '/control/bootstrap')![2].pendingRunIds).toEqual([]);
    expect(f.store.run('local')).toBeFalsy();
  });

  it.each([{ deviceId: 'another' }, { sessionId: 'another' }, { statusVersion: '2' }, { runId: 'another' },
    { commandId: 'another' }, { type: 'cancel_run' }])('rejects stale or mismatched command proof %o', async overrides => {
    const f = fixture();
    pendingActivation(f, { status: 'rejected', ...overrides });
    await f.controls();
    const original = f.publisher.ledger.session(f.context.scope, 'local')!;
    vi.spyOn(Date, 'now').mockReturnValue(original.bootstrapRunWait!.nextAt);
    await f.controls();
    f.publisher.invalidateContext();
    await f.controls();
    expect(f.publisher.ledger.session(f.context.scope, 'local')).toMatchObject({ operationId: original.operationId, phase: 'bootstrap' });
    expect(f.request.mock.calls.map(call => call[0])).toEqual(['/sync/mode-activations', '/commands/phone-command']);
  });

  function phoneActivation(f: ReturnType<typeof fixture>) {
    const normal = f.request.getMockImplementation()!;
    return async (...args: Parameters<typeof normal>) => args[0] === '/sync/mode-activations'
      ? { ...await normal(...args), pendingRunIds: [runId] } : normal(...args);
  }

  it('waits for dispatch before freezing or sending the declared run', async () => {
    const f = fixture();
    f.store.beginRun('local', runId, 'phone-command');
    f.request.mockImplementation(phoneActivation(f));
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(f.publisher.ledger.request(`${state.operationId}:checkpoint`)).toBeNull();
    expect(f.request.mock.calls.map(call => call[0])).toEqual(['/sync/mode-activations']);
    f.store.markRunDispatched('local');
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    const records = f.request.mock.calls.find(call => call[0].endsWith('/parts/0'))![2].records;
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventType: 'run.updated', payload: expect.objectContaining({ run: expect.objectContaining({ runId }) }) }),
    ]));
  });

  it('keeps an unclaimed command private without delaying unrelated control publication', async () => {
    const f = fixture();
    const normal = f.request.getMockImplementation()!;
    f.store.beginRun('local', runId, 'phone-command');
    f.request.mockImplementation(async (...args) => args[0] === '/sync/mode-activations'
      ? { ...await normal(...args), pendingCommands: [{ runId, status: 'accepted', claimId: null }] }
      : normal(...args));
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    const begin = f.request.mock.calls.find(call => call[0] === '/control/bootstrap')![2];
    expect(begin.pendingRunIds).toEqual([]);
    const records = f.request.mock.calls.find(call => call[0].endsWith('/parts/0'))![2].records;
    expect(records.map((record: { eventType: string }) => record.eventType)).toEqual(['session.upsert']);
    expect(records[0].payload.session.run).toBeNull();
  });

  it('fences a pre-upgrade history intent that persisted an incomplete snapshot before bootstrap', async () => {
    const f = fixture();
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const context = { scope: state.scope, localId: state.localId, sessionId: state.sessionId,
      writerGeneration: state.writerGeneration, owner: f.owner, deviceId: f.context.deviceId };
    f.store.history.prepare(context);
    const id = 'old-history-recovery';
    f.store.history.sealOperation({ id, context, kind: 'recovery', request: {
      checkpointState: { ...state, operationId: 'old-history-checkpoint', pendingRunIds: [runId] },
      snapshot: { records: [], revision: '1' }, extra: {}, begin: { recoveryId: id },
    } });
    let recoveryId = 'another-recovery';
    f.request.mockClear().mockImplementation(async path => {
      expect(path).toBe(`/sync/recoveries/${id}/abort`);
      return { recoveryId, state: 'aborted' };
    });
    await (f.publisher as any).history(f.context);
    expect(f.store.history.pending(context).map(item => item.id)).toContain(id);
    recoveryId = id;
    (f.publisher as any).historyRetry.clear();
    await (f.publisher as any).history(f.context);
    expect(f.store.history.pending(context)).toEqual([]);
    expect(f.request.mock.calls.map(call => call[0])).toEqual(Array(2).fill(`/sync/recoveries/${id}/abort`));
    expect(f.publisher.controlReady('local')).toBe(true);
  });

  it.each(['aborted', 'committed'])('reconciles an old incomplete checkpoint after dispatch and a matching %s receipt', async terminal => {
    const f = fixture();

    const normal = f.request.getMockImplementation()!;
    const conflict = Object.assign(new Error('missing run'), { httpStatus: 409, code: 47003,
      data: { reasonDetail: 'PENDING_CONTROL_EVIDENCE_MISSING' } });
    f.store.beginRun('local', runId, 'phone-command');
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/control/bootstrap') throw new TypeError('begin did not reach server');
      return normal(...args);
    });
    await f.controls();
    // Recreate the pre-upgrade ledger: begin declared the run but the sealed part omitted it.
    const ledger = f.publisher.ledger, state = ledger.session(f.context.scope, 'local')!;
    const old = state.operationId, begin = ledger.request(`${old}:begin`)!;
    ledger.saveSession({ ...state, pendingRunIds: [runId], requiredRunIds: [runId] });
    ledger.complete(begin.key);
    ledger.saveRequest({ ...begin, body: { ...begin.body, pendingRunIds: [runId] } });
    let receiptId = 'different-operation';
    let committed: Awaited<ReturnType<typeof normal>> | undefined;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === `/control/operations/${old}` && committed) return committed;
      if (args[0] === `/control/bootstrap/${old}/abort`) {
        if (receiptId === old && terminal === 'committed') {
          committed = await normal(`/control/bootstrap/${old}/commit`, 'POST', args[2]);
          return committed;
        }
        return { operationId: receiptId, sessionId: state.sessionId, state: 'aborted' };
      }
      if (args[0] === `/control/bootstrap/${old}/commit`) throw conflict;
      if (args[0] === '/sync/mode-activations') return { ...await normal(...args), pendingRunIds: [runId] };
      return normal(...args);
    });
    async function retry() {
      (f.publisher as any).failures.clear();
      await f.controls();
    }
    await retry();
    expect(f.request.mock.calls.some(call => call[0].endsWith('/abort'))).toBe(false);
    f.store.markRunDispatched('local');
    await retry();
    expect(ledger.session(f.context.scope, 'local')?.operationId).toBe(old);
    expect(f.request.mock.calls.some(call => call[0].endsWith('/abort'))).toBe(true);
    receiptId = old;
    await retry();
    if (terminal === 'aborted') {
      expect(ledger.session(f.context.scope, 'local')?.phase).toBe('activating');
      await retry();
      expect(ledger.session(f.context.scope, 'local')?.operationId).not.toBe(old);
    } else {
      expect(ledger.session(f.context.scope, 'local')?.operationId).toBe(old);
    }
    expect(f.publisher.controlReady('local')).toBe(true);
  });
});

it('reconciles an expired initial baseline and activates a new immutable checkpoint', async () => {
  const f=fixture(); vi.spyOn(console,'warn').mockImplementation(() => {});
  const normal=f.request.getMockImplementation()!; let lose=true;
  f.request.mockImplementation(async (...args) => {
    if(lose && /\/parts\/\d+$/u.test(args[0]))throw new TypeError('lost part response');
    return normal(...args);
  });
  await f.controls(); const old=f.publisher.ledger.session(f.context.scope,'local')!.operationId;
  expect(f.publisher.controlReady('local')).toBe(false);
  lose=false; (f.publisher as any).failures.clear();
  f.request.mockImplementation(async (...args) => args[0]===`/control/operations/${old}` ? { state:'expired',operationId:old,sessionId:f.store.sync('local')!.session_id } : normal(...args));
  await f.controls(); expect(f.publisher.ledger.session(f.context.scope,'local')?.phase).toBe('activating');
  expect(f.publisher.ledger.db.prepare('SELECT 1 FROM availability_receipts WHERE operation_id=?').get(old)).toBeDefined();
  await f.controls(); expect(f.publisher.controlReady('local')).toBe(true);
  const begins=f.request.mock.calls.filter(call=>call[0]==='/control/bootstrap').map(call=>call[2].operationId);
  expect(new Set(begins).size).toBe(2);
});

it('cools repeated bootstrap expiration across reconnects while retaining committed parts until terminal proof', async () => {
  const f = fixture();
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const normal = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (...args) => args[0] === '/control/bootstrap'
    ? { state: 'expired', operationId: args[2].operationId, sessionId: args[2].sessionId }
    : normal(...args));
  await f.controls();
  await f.controls();
  const pending = f.publisher.ledger.session(f.context.scope, 'local')!;
  expect(pending.bootstrapExpiry?.nextAt).toBeGreaterThan(now);
  f.publisher.invalidateContext();
  f.request.mockClear().mockImplementation(normal);
  await f.controls();
  expect(f.request).not.toHaveBeenCalled();
  now = pending.bootstrapExpiry!.nextAt;
  await f.controls();
  expect(f.publisher.controlReady('local')).toBe(true);
  expect(f.publisher.ledger.session(f.context.scope, 'local')?.bootstrapExpiry).toBeUndefined();
});

describe('task and object fault boundaries', () => {
  function addTask(f: ReturnType<typeof fixture>, localId: string, messageId: string): void {
    f.store.transaction(() => {
      f.db.prepare('INSERT INTO cowork_sessions VALUES(?,?,1,1,?,NULL,NULL)').run(localId, 'Task', 'idle');
      f.store.assignNew(localId, f.owner, 'local_create');
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,3,2)').run(messageId, localId, 'assistant', 'Healthy reply', '{}');
    });
    f.store.bindRemote(localId, f.store.sync(localId)!.session_id, 'desktop');
  }
  it('does not let an invalid session ledger stop healthy live tasks or reactivate the legacy writer', async () => {
    const f = fixture(); addTask(f, 'second', 'second-message'); await f.controls();
    f.publisher.ledger.db.prepare("UPDATE availability_sessions SET body='{' WHERE local_id='local'").run();
    expect(f.publisher.ownsHistory('local')).toBe(true);
    expect(f.publisher.controlReady('local')).toBe(false);
    await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections' && call[2].objectId === 'second-message')).toBe(true);
    expect(f.publisher.ledger.db.prepare("SELECT body FROM availability_sessions WHERE local_id='local'").get()).toEqual({ body: '{' });
  });
  it('keeps the original corrupt pending object blocked while publishing another object in the same session', async () => {
    const f = fixture(); await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    f.publisher.ledger.saveRequest({ key: 'original-publication', scope: f.context.scope, localId: 'local', lane: 'live',
      body: { objectKind: 'message', objectId: 'message', publicationId: 'original-publication', writerGeneration: state.writerGeneration },
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: null, lookupVersion: 3, createdAt: 1, attempted: true });
    f.publisher.ledger.db.prepare("UPDATE availability_requests SET body='{' WHERE key='original-publication'").run();
    f.store.transaction(() => f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,3,2)').run('new-message','local','assistant','New reply','{}'));
    await f.live();
    const objects = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').map(call => call[2].objectId);
    expect(objects).toContain('new-message'); expect(objects).not.toContain('message');
    expect(f.publisher.ledger.db.prepare("SELECT body FROM availability_requests WHERE key='original-publication'").get()).toEqual({ body: '{' });
  });
  it('does not retry bad encoding after a scheduler reset and probes repaired revision independently', async () => {
    const f = fixture();
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET metadata=? WHERE id=?').run('{','message'));
    await f.controls(); await f.live();
    const before = f.publisher.ledger.db.prepare("SELECT attempts FROM availability_faults WHERE object_key='message:message'").get();
    expect(before).toEqual({ attempts: 1 });
    (f.publisher as any).failures.clear(); (f.publisher as any).liveScan.clear();
    await f.live(); expect(f.publisher.ledger.db.prepare("SELECT attempts FROM availability_faults WHERE object_key='message:message'").get()).toEqual(before);
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET metadata=? WHERE id=?').run('{}','message'));
    await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections' && call[2].objectId === 'message')).toBe(true);
    expect(f.publisher.ledger.db.prepare("SELECT 1 FROM availability_faults WHERE object_key='message:message'").get()).toBeUndefined();
  });
  it('keeps control and live publishing safe when the diagnostic sink throws', async () => {
    const f = fixture(); vi.spyOn(console,'debug').mockImplementation(() => { throw new Error('logger unavailable'); });
    vi.spyOn(console,'warn').mockImplementation(() => { throw new Error('logger unavailable'); });
    await f.controls(); await f.live();
    expect(f.publisher.controlReady('local')).toBe(true);
    expect(f.publisher.ledger.pending(f.context.scope,'live','local')).toEqual([]);
  });
});


describe('synchronization telemetry evidence', () => {
  it('reports a rejected complete body and the separately accepted placeholder without calling both complete content', async () => {
    const f = fixture(); await f.controls(); telemetryEvents.length = 0;
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => args[0] === '/sync/live-projections' && args[2].representation === 'complete'
      ? { publicationId: args[2].publicationId, state: 'rejected' } : ordinary(...args));
    await f.live(); await f.live();
    const acknowledged = telemetryEvents.filter(item => item.event === SyncTelemetry.Event.Acknowledged);
    expect(acknowledged.map(item => [item.fields.businessStatus, item.fields.representation])).toEqual([
      ['rejected', 'complete'], ['accepted', 'desktop_only'],
    ]);
    expect(acknowledged[0].fields.operationId).not.toBe(acknowledged[1].fields.operationId);
    expect(telemetryEvents.filter(item => !remoteTelemetryHasRequired(item.event, sanitizeRemoteTelemetryFields(item.fields)))).toEqual([]);
    expect(telemetryEvents.some(item => item.event === SyncTelemetry.Event.Content && item.fields.outcome === SyncTelemetry.Outcome.Degraded)).toBe(true);
  });
  it('announces content recovery only after the complete replacement is accepted and committed locally', async () => {
    const f = fixture(); await f.controls();
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => args[0] === '/sync/live-projections' && args[2].representation === 'complete'
      ? { publicationId: args[2].publicationId, state: 'rejected' } : ordinary(...args));
    await f.live(); await f.live();
    telemetryEvents.length = 0;
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run('New healthy reply', 'message'));
    (f.publisher as any).liveScan.clear();
    f.request.mockImplementation(ordinary);
    await f.live();
    const recovered = telemetryEvents.filter(item => item.event === SyncTelemetry.Event.Content);
    expect(recovered).toHaveLength(1);
    expect(recovered[0].fields).toMatchObject({ outcome: SyncTelemetry.Outcome.Recovered,
      stage: SyncTelemetry.Stage.LocalAck, representation: 'complete', businessStatus: 'accepted' });
  });
  it('does not announce an ACK when its local commit fails after HTTP success', async () => {
    const f = fixture(); await f.controls(); telemetryEvents.length = 0;
    vi.spyOn(f.publisher.ledger, 'completeObject').mockImplementationOnce(() => { throw new Error('disk unavailable'); });
    await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections')).toBe(true);
    expect(telemetryEvents.some(item => item.event === SyncTelemetry.Event.Acknowledged)).toBe(false);
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toHaveLength(1);
  });
  it('retains an invalid remote receipt without announcing synchronization success', async () => {
    const f = fixture(); await f.controls(); telemetryEvents.length = 0;
    const ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => args[0] === '/sync/live-projections'
      ? { publicationId: 'wrong-publication', state: 'accepted' } : ordinary(...args));
    await f.live();
    expect(telemetryEvents.some(item => item.event === SyncTelemetry.Event.Acknowledged)).toBe(false);
    expect(telemetryEvents.some(item => item.fields.reason === SyncTelemetry.Reason.InvalidReceipt)).toBe(true);
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toHaveLength(1);
  });
});


it('rebuilds optional tool membership from recent core messages without resetting durable tool revisions', async () => {
  const f = fixture();
  const metadata = JSON.stringify({ toolCallId: 'call', toolName: 'Read' });
  f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES('tool-message','local','tool_use','read',?,3,2)").run(metadata));
  expect(f.db.prepare("SELECT 1 FROM remote_live_tool_sources WHERE message_id='tool-message'").get()).toBeUndefined();
  await f.controls(); await f.live();
  expect(f.db.prepare("SELECT tool_id FROM remote_live_tool_sources WHERE message_id='tool-message'").get()).toEqual({ tool_id: 'call' });
  f.db.prepare("DELETE FROM remote_live_tool_sources WHERE message_id='tool-message'").run();
  f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='read again' WHERE id='tool-message'").run());
  const revision = f.db.prepare("SELECT revision FROM remote_live_tools WHERE session_id='local' AND tool_id='call'").get();
  await f.live();
  expect(f.db.prepare("SELECT tool_id FROM remote_live_tool_sources WHERE message_id='tool-message'").get()).toEqual({ tool_id: 'call' });
  expect(f.db.prepare("SELECT revision FROM remote_live_tools WHERE session_id='local' AND tool_id='call'").get()).toEqual(revision);
  expect(revision).toEqual({ revision: 2 });
});


describe('persistent control progress and desktop deletions', () => {
  it('settles a verified legacy tombstone before activation and clears only its own control retry', async () => {
    const f = fixture(); f.context.environment = 'test'; f.context.targetId = 'test'; f.context.scope = 'test:1:personal:desktop';
    f.db.prepare("UPDATE remote_sync SET sync_environment='test' WHERE local_id='local'").run();
    f.store.transaction(() => {
      recordRemoteSessionDeletion(f.store, 'local');
      f.db.prepare("DELETE FROM cowork_sessions WHERE id='local'").run();
      f.store.project('local');
    });
    const sync = f.store.sync('local')!;
    f.store.acknowledge('local', 'desktop', sync.session_id, String(sync.source_seq), '1', true);
    f.db.prepare("UPDATE remote_sync SET needs_snapshot=1 WHERE local_id='local'").run();
    const failures: Map<string, { count: number; retryAt: number }> = (f.publisher as any).failures;
    const key = `${f.context.scope}:control:local`, otherKey = `${f.context.scope}:control:local-other`;
    failures.set(key, { count: 3, retryAt: Date.now() + 60_000 }); failures.set(otherKey, { count: 3, retryAt: Date.now() + 60_000 });
    await f.controls();
    expect(f.request).not.toHaveBeenCalled(); expect(f.publisher.ownsHistory('local')).toBe(false);
    expect(failures.has(key)).toBe(false); expect(failures.has(otherKey)).toBe(true);
    expect(f.store.sync('local')).toMatchObject({ source_seq: sync.source_seq, ack_seq: sync.source_seq });
    expect(f.store.get('deletionClosed:local')).toBeNull();
    expect(f.db.prepare('SELECT state FROM remote_session_deletion_sync WHERE local_session_id=?').get('local')).toEqual({ state: 'acknowledged' });
  });

  it('finishes a nonpaged bootstrap across 600ms round trips without restarting confirmed parts', async () => {
    const f = fixture(), ordinary = f.request.getMockImplementation()!;
    let now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now);
    f.request.mockImplementation(async (...args) => { now += 600; return ordinary(...args); });
    for (let turn = 0; turn < 5 && !f.publisher.controlReady('local'); turn++) await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    expect(f.request.mock.calls.filter(call => call[0] === '/control/bootstrap')).toHaveLength(1);
    expect(f.request.mock.calls.filter(call => /\/parts\/0$/u.test(call[0]))).toHaveLength(1);
    expect(f.request.mock.calls.some(call => call[0].endsWith('/commit'))).toBe(true);
    expect((f.publisher as any).failures.size).toBe(0);
  });
  it('lets a healthy task activate while a different bootstrap request awaits I/O', async () => {
    const f = fixture(), ordinary = f.request.getMockImplementation()!;
    f.store.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions VALUES('second','Other',1,1,'idle',NULL,NULL)").run();
      f.store.assignNew('second', f.owner, 'local_create');
    });
    f.store.bindRemote('second', f.store.sync('second')!.session_id, 'desktop');
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/mode-activations' && args[2].localSessionId === 'local') await blocked;
      return ordinary(...args);
    });
    const work = f.controls();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.publisher.controlReady('second')).toBe(true);
    release(); await work;
  });
  async function deletionFixture() {
    const f = fixture(), ordinary = f.request.getMockImplementation()!;
    f.context.environment = 'test'; f.context.targetId = 'test'; f.context.scope = 'test:1:personal:desktop';
    f.db.prepare("UPDATE remote_sync SET sync_environment='test' WHERE local_id='local'").run();
    const receipts = new Map<string, any>();
    f.request.mockImplementation(async (...args) => {
      const [pathname, , body] = args;
      if (pathname.startsWith('/control/operations/') && receipts.has(pathname.split('/').at(-1)!)) return receipts.get(pathname.split('/').at(-1)!);
      if (pathname.endsWith('/commit')) return { ...await ordinary(...args), operationId: pathname.split('/')[3],
        sessionId: body.sessionId, writerGeneration: body.writerGeneration, controlEpoch: body.controlEpoch };
      if (pathname === '/control/facts/batches' && body.facts[0].eventType === 'session.deleted') {
        const { mode: _mode, connectionGeneration: _generation, ...business } = body;
        const fact = body.facts[0];
        const receipt = { operationId: body.batchId, batchId: body.batchId, sessionId: body.sessionId,
          writerGeneration: body.writerGeneration, controlEpoch: body.controlEpoch, requestHash: payloadHash(business),
          state: 'committed', firstFactSeq: body.firstFactSeq, lastFactSeq: body.lastFactSeq, committedSeq: '42',
          deletionReceipts: [{ eventId: fact.eventId, factSeq: fact.factSeq, deletedAt: fact.payload.deletedAt, serverSeq: '42' }] };
        receipts.set(body.batchId, receipt); return receipt;
      }
      return ordinary(...args);
    });
    await f.controls();
    const remove = () => f.store.transaction(() => {
      recordRemoteSessionDeletion(f.store, 'local');
      f.db.prepare("DELETE FROM cowork_messages WHERE session_id='local'").run();
      f.db.prepare("DELETE FROM cowork_sessions WHERE id='local'").run();
    });
    return { ...f, receipts, remove };
  }
  it('commits a local deletion with the optional sidecar unavailable, then confirms only the v3 ACK', async () => {
    const f = await deletionFixture(), before = f.store.sync('local')!;
    const unavailable = vi.spyOn(f.publisher.ledger, 'db', 'get').mockImplementation(() => { throw new Error('SQLITE_BUSY'); });
    f.remove(); expect(f.db.prepare("SELECT 1 FROM cowork_sessions WHERE id='local'").get()).toBeUndefined();
    unavailable.mockRestore(); await f.controls();
    const tombstone = f.store.get<any>('localGcDeleted:local');
    expect(tombstone.availabilityAck).toMatchObject({ protocol: 'control_facts_v1', eventId: tombstone.deleteEventId, serverSeq: '42' });
    expect(tombstone.ackAt).not.toBeNull(); expect(tombstone.ackSourceSeq).toBeNull();
    expect(f.store.sync('local')).toMatchObject({ source_seq: before.source_seq, ack_seq: before.ack_seq });
    f.request.mockClear(); await f.controls(); await f.live();
    expect(f.request).not.toHaveBeenCalled();
  });
  it('reconciles the same deletion fact after a successful server commit loses its response', async () => {
    const f = await deletionFixture(), ordinary = f.request.getMockImplementation()!;
    let lost = false;
    f.request.mockImplementation(async (...args) => {
      const response = await ordinary(...args);
      if (args[0] === '/control/facts/batches' && !lost) { lost = true; throw new TypeError('response lost'); }
      return response;
    });
    f.remove(); await f.controls();
    expect(f.store.get<any>('localGcDeleted:local').ackAt).toBeNull();
    (f.publisher as any).failures.clear(); await f.controls();
    expect(f.store.get<any>('localGcDeleted:local').availabilityAck).toBeDefined();
    expect(f.receipts.size).toBe(1);
    expect(f.request.mock.calls.filter(call => call[0] === '/control/facts/batches')).toHaveLength(1);
  });
  it('finishes the sealed deletion request when its core ACK committed before sidecar cleanup failed', async () => {
    const f = await deletionFixture(); f.remove();
    const complete = vi.spyOn(f.publisher.ledger, 'complete').mockImplementationOnce(() => { throw new Error('SQLITE_BUSY'); });
    await f.controls();
    expect(f.store.get<any>('localGcDeleted:local').availabilityAck).toBeDefined();
    expect(f.store.isSyncClosed('local')).toBe(true);
    const request = f.publisher.ledger.pending(f.context.scope, 'control', 'local')[0];
    expect(f.publisher.ledger.stepReceipt(request)?.state).toBe('committed');
    complete.mockRestore(); f.request.mockClear();
    await f.controls();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.pending(f.context.scope, 'control', 'local')).toEqual([]);
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(false);
  });
  it('repairs an old tombstone only from its frozen writer manifest and original checkpoint', async () => {
    const f = await deletionFixture(), state = f.publisher.ledger.session(f.context.scope, 'local')!;
    f.store.history.prepare({ scope: f.context.scope, localId: 'local', sessionId: state.sessionId,
      writerGeneration: state.writerGeneration, owner: f.owner, deviceId: 'desktop' });
    f.remove(); const old = f.store.get<any>('localGcDeleted:local'); delete old.deleteEventId; delete old.availabilityBinding;
    f.store.put('localGcDeleted:local', old); await f.controls();
    expect(f.store.get<any>('localGcDeleted:local').availabilityAck).toBeDefined();
  });
  it('keeps a deletion pending when an old server has no event proof or a proof has the wrong epoch', async () => {
    const f = await deletionFixture(), ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const result = await ordinary(...args);
      return args[0] === '/control/facts/batches' ? { ...result, controlEpoch: 'different-epoch' } : result;
    });
    f.remove(); await f.controls();
    expect(f.store.get<any>('localGcDeleted:local').ackAt).toBeNull();
    expect(f.publisher.ledger.pending(f.context.scope, 'control', 'local')).toHaveLength(1);
    expect(f.publisher.ledger.stepReceipt(f.publisher.ledger.pending(f.context.scope, 'control', 'local')[0])).toBeNull();
  });
  it('limits synchronous detail work without reporting a false failure after 128 healthy sessions', async () => {
    const f = fixture(); f.context.historySupported = false;
    await f.controls(); await f.live();
    const ledger = f.publisher.ledger, original = ledger.session(f.context.scope, 'local')!;
    for (let i = 0; i < 128; i++) ledger.saveSession({ ...original, localId: `a-${i}`, sessionId: `remote-${i}` });
    const detail = vi.spyOn(f.publisher, 'sessionHealth');
    f.request.mockClear();
    expect(f.publisher.health()).toMatchObject({ sessions: 129, countsTruncated: true, degraded: false,
      lanes: { recovery: RemoteSyncLaneStatus.Idle } });
    expect(detail).toHaveBeenCalledTimes(128);
    ledger.db.prepare("INSERT INTO availability_faults VALUES(?,'local','tool:last','fingerprint',1,0,300000)").run(f.context.scope);
    expect(f.publisher.health()).toMatchObject({ sessions: 129, countsTruncated: true, degraded: true });
    expect(f.request).not.toHaveBeenCalled();
  });
  it('reports source changes before a request exists and keeps history health separate from control readiness', async () => {
    const f = fixture(); f.context.historySupported = false;
    await f.controls();
    expect(f.publisher.sessionHealth('local')).toMatchObject({ ready: true, pending: true, lanes: { live: 'pending' } });
    await f.live();
    expect(f.publisher.sessionHealth('local')).toMatchObject({ ready: true, pending: false });
    expect(f.publisher.health()?.lastSuccess).toEqual(expect.any(Number));
    f.db.prepare("UPDATE cowork_messages SET content='Changed' WHERE id='message'").run();
    expect(f.publisher.sessionHealth('local')).toMatchObject({ ready: true, pending: true, lanes: { live: 'pending' } });
    f.context.historySupported = true;
    expect(f.publisher.sessionHealth('local')).toMatchObject({ ready: true, lanes: { history: 'unknown' } });
  });
  it('does not seal a control deletion batch while a remote execution deletion is in flight', async () => {
    const f = await deletionFixture();
    f.db.prepare("UPDATE remote_sync SET stream_epoch='stream-1' WHERE local_id='local'").run();
    const guard = f.store.deletionGuard('local');
    f.store.transaction(() => {
      f.store.put(`${RemoteDeletion.Closed}local`, {
        operationId: 'remote-del-op', deletionVersion: '1', receiptId: 'receipt-1',
        receiptDigest: 'digest-1', sourceHighWatermark: f.store.sync('local')!.source_seq, ackSourceSeq: f.store.sync('local')!.ack_seq,
      });
      f.store.put(`${RemoteDeletion.Fence}local`, {
        operationId: 'remote-del-op', deletionVersion: '1', localFenceId: 'fence-1', phase: RemoteDeletion.Deleted,
      });
      recordRemoteSessionDeletion(f.store, 'local');
      f.db.prepare("DELETE FROM cowork_messages WHERE session_id='local'").run();
      f.db.prepare("DELETE FROM cowork_sessions WHERE id='local'").run();
    });
    expect(guard).toBeDefined();
    f.request.mockClear();
    await f.controls();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.pending(f.context.scope, 'control', 'local')).toEqual([]);
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(false);
  });

  it('retires orphaned sidecar requests and faults after a remote execution deletion settles instead of looping 410s', async () => {
    const f = await deletionFixture();
    new RemoteSyncTargetStore(f.store);
    f.db.prepare("INSERT OR REPLACE INTO remote_sync_targets VALUES('test','1','personal','desktop',NULL)").run();
    f.db.prepare("INSERT OR REPLACE INTO remote_sync_target_active VALUES('1','personal','test',1)").run();
    f.db.prepare("UPDATE remote_sync SET stream_epoch='stream-1' WHERE local_id='local'").run();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const sync = f.store.sync('local')!;
    const guard = f.store.deletionGuard('local');
    const receipt = {
      kind: RemoteDeletion.Deleted, permitId: 'permit-1', localReceiptId: 'receipt-1', localFenceId: 'fence-1',
      sessionId: sync.session_id, localSessionId: 'local', deviceId: 'desktop', streamEpoch: 'stream-1', guard,
      localDeletionRevision: '2', closedSourceHighWatermark: String(sync.source_seq), lastAcknowledgedSourceSeq: String(sync.ack_seq),
      deletedAt: new Date(2000).toISOString(), executionSettlementDigest: 'settle-digest', permitToken: 'token-1', receiptDigest: 'digest-1',
    };
    f.store.transaction(() => {
      f.store.put(`${RemoteDeletion.Closed}local`, {
        operationId: 'remote-del-op', deletionVersion: '1', receiptId: receipt.localReceiptId,
        receiptDigest: receipt.receiptDigest, sourceHighWatermark: sync.source_seq, ackSourceSeq: sync.ack_seq,
      });
      recordRemoteSessionDeletion(f.store, 'local', 2000);
      f.db.prepare("DELETE FROM cowork_messages WHERE session_id='local'").run();
      f.db.prepare("DELETE FROM cowork_sessions WHERE id='local'").run();
    });
    // Simulate a pre-fix orphaned control session.deleted batch, a stale live request, and a live fault.
    f.publisher.ledger.saveRequest({
      key: 'orphan-delete-batch', lane: 'control', scope: f.context.scope, localId: 'local', method: 'POST',
      pathname: '/control/facts/batches', version: 1, lookup: '/control/operations/orphan-delete-batch', lookupVersion: 1,
      attempted: true, createdAt: 2000,
      body: {
        batchId: 'orphan-delete-batch', sessionId: state.sessionId, writerGeneration: state.writerGeneration,
        controlEpoch: state.controlEpoch, firstFactSeq: '34', lastFactSeq: '34',
        facts: [{ eventType: 'session.deleted', eventId: 'ev-1', factSeq: '34', payload: { deletedAt: new Date(2000).toISOString() } }],
      },
    });
    f.publisher.ledger.saveRequest({
      key: 'orphan-live', lane: 'live', scope: f.context.scope, localId: 'local', method: 'POST',
      pathname: '/sync/live-projections', version: 3, lookup: '/sync/live-projections/orphan-live', lookupVersion: 3,
      attempted: true, createdAt: 2000,
      body: { publicationId: 'orphan-live', sessionId: state.sessionId, objectKind: 'message', objectId: 'message', sourceObjectRevision: '1' },
    });
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', 'fp');
    const completion = {
      operationId: 'remote-del-op', deletionVersion: '1', proofKind: 'remote_execution' as const, owner: f.owner,
      serviceScope: 'test', localReceiptId: receipt.localReceiptId, receiptDigest: receipt.receiptDigest,
      deviceId: 'desktop', sessionId: sync.session_id, localSessionId: 'local', streamEpoch: 'stream-1', guard,
      localDeletionRevision: receipt.localDeletionRevision, closedSourceHighWatermark: receipt.closedSourceHighWatermark,
      committedDeletionSeq: '9', completedAt: new Date(2500).toISOString(),
    };
    const claim = {
      operation: { operationId: 'remote-del-op', sessionId: sync.session_id, deviceId: 'desktop', deletionVersion: '1', stateVersion: '1', state: 'processing', action: RemoteDeletion.Delete, approvedGuard: guard },
      target: { ...f.owner, serviceScope: 'test', deviceId: 'desktop', sessionId: sync.session_id, localSessionId: 'local', streamEpoch: 'stream-1' },
      claim: { claimId: 'claim-1', claimToken: 'claim-token', deletionVersion: '1', leaseUntil: new Date(30000).toISOString() },
      receipt,
    };
    expect(acknowledgeRemoteDeletionCompletion(f.store, claim, completion, 2500)).toBe(true);
    const displayBefore = readRemoteDisplayDeletionHealth(f.db, f.publisher.ledger.db, {
      owner: f.owner, targetId: 'test', deviceId: 'desktop', scope: f.context.scope,
    }, 'local');
    expect(displayBefore).toEqual({ confirmed: true, pending: true });

    f.request.mockClear();
    await f.controls();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.pending(f.context.scope, 'control', 'local')).toEqual([]);
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toEqual([]);
    expect(f.publisher.ledger.db.prepare('SELECT 1 FROM availability_faults WHERE scope=? AND local_id=?').get(f.context.scope, 'local')).toBeUndefined();
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(false);
    const displayAfter = readRemoteDisplayDeletionHealth(f.db, f.publisher.ledger.db, {
      owner: f.owner, targetId: 'test', deviceId: 'desktop', scope: f.context.scope,
    }, 'local');
    expect(displayAfter).toEqual({ confirmed: true, pending: false });
  });

  it('reconciles a message restored with the same ID after version switch without REMOTE_CONTROL_DELETION_EVIDENCE_MISSING', async () => {
    const f = fixture();
    await f.controls();
    // Edit branch: delete the original message so control facts record message.deleted:message.
    f.store.transaction(() => f.db.prepare("DELETE FROM cowork_messages WHERE session_id='local' AND id='message'").run());
    await f.controls();
    const afterDelete = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(Object.hasOwn(afterDelete.records, 'message.deleted:message')).toBe(true);

    // Switch version back: re-insert the message with the exact same ID (sets deleted=0).
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES('message','local','user','Restored',NULL,1,1)").run());
    expect(f.db.prepare("SELECT 1 FROM remote_control_pending WHERE session_id='local' AND object_key='message.deleted:message'").get()).toBeUndefined();
    // Also seed a legacy stale pending row as if the restore happened before the trigger fix.
    f.db.prepare("INSERT INTO remote_control_pending VALUES('local','message.deleted:message',1)").run();

    // Force a fresh reconciliation pass (as happens on app restart).
    f.setContext({ ...f.context, routeEpoch: 2 });
    f.request.mockClear();
    for (let turn = 0; turn < 8; turn++) await f.controls();
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(false);
    expect(f.db.prepare("SELECT 1 FROM remote_control_pending WHERE session_id='local' AND object_key='message.deleted:message'").get()).toBeUndefined();
    expect(f.publisher.ledger.db.prepare('SELECT phase FROM availability_control_reconcile WHERE scope=? AND local_id=?')
      .get(f.context.scope, 'local')).toEqual({ phase: 'complete' });

    // Switching forward again deletes the message at a newer sourceObjectRevision and publishes it.
    f.store.transaction(() => f.db.prepare("DELETE FROM cowork_messages WHERE session_id='local' AND id='message'").run());
    f.request.mockClear();
    for (let turn = 0; turn < 8; turn++) await f.controls();
    const deletedFacts = f.request.mock.calls
      .filter(call => call[0] === '/control/facts/batches')
      .flatMap(call => call[2].facts)
      .filter((fact: any) => fact.eventType === 'message.deleted' && fact.payload.messageId === 'message');
    expect(deletedFacts).toHaveLength(1);
    expect(deletedFacts[0].payload.sourceObjectRevision).toBe('4');

    // Genuinely missing deletion evidence (no live row and no revision row) still fails closed.
    f.db.prepare("DELETE FROM remote_live_revisions WHERE session_id='local' AND object_id='message'").run();
    f.setContext({ ...f.context, routeEpoch: 3 });
    await f.controls();
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(true);
  });

  it('does not turn a recreated local ID or a changed remote target into a deletion proof', async () => {
    const f = await deletionFixture(); f.remove();
    f.db.prepare("UPDATE remote_sync SET session_id='another-task' WHERE local_id='local'").run();
    f.request.mockClear(); await f.controls();
    expect(f.request).not.toHaveBeenCalled(); expect(f.store.get<any>('localGcDeleted:local').ackAt).toBeNull();
  });
});

describe('bootstrap receipt authority', () => {
  it.each(['operationId', 'sessionId', 'writerGeneration'])('does not persist a begin receipt with mismatched %s', async field => {
    const f = fixture(), ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const result = await ordinary(...args);
      return args[0] === '/control/bootstrap' ? { ...result, [field]: 'wrong-context' } : result;
    });
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const begin = f.publisher.ledger.request(`${state.operationId}:begin`)!;
    expect(f.publisher.ledger.stepReceipt(begin)).toBeNull();
    expect(f.publisher.controlReady('local')).toBe(false);
    expect(f.request.mock.calls.some(call => call[0].includes('/parts/'))).toBe(false);
  });
  it.each(['operationId', 'sessionId', 'writerGeneration', 'controlEpoch', 'manifestHash', 'coreCheckpointId', 'throughFactSeq'])(
    'does not activate or archive a committed receipt with mismatched %s', async field => {
      const f = fixture(), ordinary = f.request.getMockImplementation()!;
      f.request.mockImplementation(async (...args) => {
        const result = await ordinary(...args);
        return args[0].endsWith('/commit') ? { ...result, [field]: 'wrong-proof' } : result;
      });
      await f.controls();
      const state = f.publisher.ledger.session(f.context.scope, 'local')!;
      expect(state.phase).toBe('bootstrap');
      expect(f.publisher.ledger.operationReceipt(state.operationId)).toBeNull();
      expect(f.publisher.ledger.request(`${state.operationId}:commit`)).not.toBeNull();
      expect(f.publisher.controlReady('local')).toBe(false);
    });
  it('keeps a late response unresolved after connection context changes and recovers the same request', async () => {
    const f = fixture(), ordinary = f.request.getMockImplementation()!;
    let change = true;
    f.request.mockImplementation(async (...args) => {
      const result = await ordinary(...args);
      if (change && args[0] === '/control/bootstrap') { change = false; f.setContext({ ...f.context, generation: '2' }); }
      return result;
    });
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const begin = f.publisher.ledger.request(`${state.operationId}:begin`)!;
    expect(f.publisher.ledger.stepReceipt(begin)).toBeNull();
    expect(state.phase).toBe('bootstrap');
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    expect(f.request.mock.calls.filter(call => call[0] === '/control/bootstrap').map(call => call[2].operationId))
      .toEqual([state.operationId, state.operationId]);
  });
});

describe('acknowledged reply model display repair', () => {
  const model = { modelRef: 'preset-balanced', version: '3', displayName: '快速', providerName: 'Youdao' };
  const prepare = async (metadata: Record<string, unknown> = { model: 'deepseek-flash' }) => {
    const f = fixture(); f.context.publicationResolutionSupported = true;
    f.store.beginRun('local', 'run');
    f.store.put('inputRun:run', { input: { text: 'Question', attachments: [] }, inputModel: model });
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET metadata=? WHERE id=?')
      .run(JSON.stringify({ remoteRunId: 'run', ...metadata }), 'message'));
    await f.controls();
    const revision = String((f.db.prepare('SELECT revision FROM remote_live_revisions WHERE object_id=?').get('message') as { revision: number }).revision);
    f.publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)')
      .run(f.context.scope, 'local', 'message:message', revision, JSON.stringify({ state: 'accepted', projectionRevision: '41', representation: 'complete' }));
    f.request.mockClear();
    return { ...f, revision };
  };

  it('repairs a same-source acknowledged label with a new publication and keeps local evidence off the wire', async () => {
    const f = await prepare(), source = f.store.sync('local')!.source_seq;
    await f.live();
    const body = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    expect(body).toMatchObject({ representation: 'repair', sourceObjectRevision: f.revision, expectedProjectionRevision: '41',
      payload: { inputModel: { ...model, displayName: 'deepseek-flash' } } });
    expect(body).not.toHaveProperty('resolvedModelLabel');
    expect(body).not.toHaveProperty('replyModelDisplayVersion');
    expect(body.payloadHash).toBe(payloadHash(body.payload));
    expect(f.db.prepare('SELECT representation FROM remote_availability_health_acks WHERE object_key=?').get('message:message')).toEqual({ representation: 'complete' });
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result.replyModelDisplayVersion).toBe(ReplyModelDisplayVersion);
    expect(f.store.sync('local')!.source_seq).toBe(source);
    expect(f.db.prepare('SELECT revision FROM remote_live_revisions WHERE object_id=?').get('message')).toEqual({ revision: Number(f.revision) });
    (f.publisher as any).liveScan.clear(); f.request.mockClear(); await f.live();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('repairs an acknowledged scheduled reply without inventing an input selection', async () => {
    const f = await prepare(); f.store.remove('inputRun:run'); f.context.replyModelLabelSupported = true;
    f.publisher.ledger.markReplyModelDisplayChecked(f.context.scope, 'local', 'message:message', f.revision);
    await f.live();
    const body = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    expect(body).toMatchObject({ representation: 'repair', sourceObjectRevision: f.revision,
      expectedProjectionRevision: '41', payload: { modelLabel: 'deepseek-flash' } });
    expect(body.payload).not.toHaveProperty('inputModel');
    expect(body).not.toHaveProperty('replyModelLabelChecked');
    expect(body).not.toHaveProperty('resolvedModelLabel');
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result.replyModelLabelChecked).toBe(true);
    (f.publisher as any).liveScan.clear(); f.request.mockClear(); await f.live();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('defers display-only repair until capability negotiation without consuming its check', async () => {
    const f = await prepare(); f.store.remove('inputRun:run'); f.context.replyModelLabelSupported = false;
    await f.live();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result.replyModelLabelChecked).toBeUndefined();
    f.context.replyModelLabelSupported = true; (f.publisher as any).liveScan.clear();
    await f.live();
    expect(f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2].payload.modelLabel).toBe('deepseek-flash');
  });

  it('retains a sealed label publication when rollback offers no resolution capability', async () => {
    const f = await prepare(); f.context.replyModelLabelSupported = false; f.context.publicationResolutionSupported = false;
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const body = { publicationId: 'pending-label', objectKind: 'message', objectId: 'message', sourceObjectRevision: f.revision,
      writerGeneration: state.writerGeneration, sessionId: state.sessionId, representation: 'complete', payload: { modelLabel: 'deepseek-flash' } };
    f.publisher.ledger.saveRequest({ key: body.publicationId, lane: 'live', scope: f.context.scope, localId: 'local',
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: '/sync/live-projections/pending-label', lookupVersion: 3,
      attempted: true, createdAt: 1, body, replyModelLabelChecked: true });
    await f.live();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.request(body.publicationId)?.body).toEqual(body);
    f.context.replyModelLabelSupported = true;
    await f.live();
    expect(f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2]).toEqual({ ...body, connectionGeneration: f.context.generation });
  });

  it('does not republish a frozen preset name without an actual recorded model', async () => {
    const f = await prepare({ model: 'yd-fast' }), encode = vi.spyOn((f.publisher as any).encoder, 'project');
    await f.live();
    expect(f.request).not.toHaveBeenCalled();
    expect(encode).toHaveBeenCalledTimes(1);
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).toMatchObject({
      state: 'accepted', projectionRevision: '41', replyModelDisplayVersion: ReplyModelDisplayVersion,
    });
    (f.publisher as any).liveScan.clear(); await f.live();
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it('finishes an older immutable pending publication before sealing its label repair', async () => {
    const f = await prepare(), state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const body = { publicationId: 'older-publication', objectKind: 'message', objectId: 'message', sourceObjectRevision: f.revision,
      writerGeneration: state.writerGeneration, sessionId: state.sessionId, representation: 'complete', payload: { inputModel: model } };
    f.publisher.ledger.saveRequest({ key: body.publicationId, lane: 'live', scope: f.context.scope, localId: 'local',
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: '/sync/live-projections/older-publication', lookupVersion: 3,
      attempted: true, createdAt: 1, body });
    await f.live();
    const initial = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections');
    expect(initial).toHaveLength(1);
    expect(initial[0][2]).toEqual({ ...body, connectionGeneration: f.context.generation });
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).not.toHaveProperty('replyModelDisplayVersion');
    await f.live();
    const repair = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').at(-1)![2];
    expect(repair).toMatchObject({ representation: 'repair', expectedProjectionRevision: '900' });
    expect(repair.publicationId).not.toBe(body.publicationId);
  });

  it('keeps a conflicting repair immutable for reconciliation instead of changing its CAS revision', async () => {
    const f = await prepare(), ordinary = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') throw Object.assign(new Error('Projection revision changed'), { httpStatus: 409 });
      return ordinary(...args);
    });
    await f.live();
    const first = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    const saved = f.publisher.ledger.request(first.publicationId)!;
    expect(saved.body.expectedProjectionRevision).toBe('41');
    (f.publisher as any).failures.clear(); (f.publisher as any).liveScan.clear(); await f.live();
    const attempts = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections');
    expect(attempts).toHaveLength(2);
    expect(attempts[1][2]).toEqual(first);
    expect(f.publisher.ledger.request(first.publicationId)).toEqual(saved);
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).not.toHaveProperty('replyModelDisplayVersion');
  });

  it('requires original-publication resolution support before attempting automatic same-source repair', async () => {
    const f = await prepare(); f.context.publicationResolutionSupported = false;
    const encode = vi.spyOn((f.publisher as any).encoder, 'project');
    await f.live(); expect(f.request).not.toHaveBeenCalled(); expect(encode).not.toHaveBeenCalled();
  });

  it('seals a conflicting repair without changing its bytes and allows the next source revision', async () => {
    const f = await prepare(), ordinary = f.request.getMockImplementation()!, state = f.publisher.ledger.session(f.context.scope, 'local')!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections' && args[2].representation === 'repair')
        throw Object.assign(new Error('Projection revision changed'), { httpStatus: 409 });
      if (args[0].endsWith('/resolve')) {
        const publicationId = args[0].split('/')[3];
        const { mode: _mode, connectionGeneration: _generation, ...business } = args[2];
        return { state: 'sealed_unpublished', publicationId, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
          sealId: 'seal', resolutionRequestHash: payloadHash({ ...business, publicationId }) };
      }
      return ordinary(...args);
    });
    await f.live();
    const repair = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    const { connectionGeneration: _generation, ...originalBody } = repair;
    expect(f.publisher.ledger.request(repair.publicationId)?.body).toEqual(originalBody);
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'message')).toBe(false);
    expect(f.publisher.ledger.db.prepare('SELECT resolution_receipt FROM availability_requests WHERE key=?').get(repair.publicationId)).toMatchObject({
      resolution_receipt: expect.stringContaining('sealed_unpublished'),
    });
    f.request.mockClear(); (f.publisher as any).liveScan.clear(); await f.live();
    expect(f.request).not.toHaveBeenCalled();
    f.store.transaction(() => f.db.prepare('UPDATE cowork_messages SET content=? WHERE id=?').run('New reply', 'message'));
    await f.live();
    const next = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    expect(next.publicationId).not.toBe(repair.publicationId);
    expect(next).toMatchObject({ representation: 'complete', sourceObjectRevision: String(Number(f.revision) + 1) });
    expect(next).not.toHaveProperty('expectedProjectionRevision');
  });

  it('bounds repair inspection and remembers no-label checks so older recent candidates can progress', async () => {
    const f = await prepare(), encode = vi.spyOn((f.publisher as any).encoder, 'project');
    for (let index = 2; index <= 7; index++) {
      const id = `unresolved-${index}`;
      f.store.transaction(() => f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(id, 'local', 'assistant', 'Reply', JSON.stringify({ remoteRunId: 'run', model: 'yd-fast' }), index, index));
      f.publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)')
        .run(f.context.scope, 'local', `message:${id}`, '1', JSON.stringify({ state: 'accepted', projectionRevision: '41', representation: 'complete' }));
    }
    await f.live();
    expect(encode).toHaveBeenCalledTimes(4);
    expect(f.request).not.toHaveBeenCalled();
    await f.live();
    expect(encode).toHaveBeenCalledTimes(7);
    expect(f.request.mock.calls.filter(call => call[0] === '/sync/live-projections')).toHaveLength(1);
    expect(f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2].objectId).toBe('message');
  });
});

describe('acknowledged annotation display repair', () => {
  const metadata = { browserAnnotations: [{ pageTitle: 'index.html', annotations: [{ comment: '改成点我' }] }] };
  const prepare = async (annotation: Record<string, unknown> = metadata) => {
    const f = fixture(); f.context.publicationResolutionSupported = true;
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET type='user',content='',metadata=? WHERE id='message'").run(JSON.stringify(annotation)));
    await f.controls();
    const revision = String((f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision);
    f.publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)').run(f.context.scope, 'local', 'message:message', revision,
      JSON.stringify({ state: 'accepted', projectionRevision: '41', representation: 'complete', replyModelDisplayVersion: ReplyModelDisplayVersion }));
    f.request.mockClear();
    return { ...f, revision };
  };

  it('repairs an acknowledged empty message with CAS without changing source identity or leaking local evidence', async () => {
    const f = await prepare(), source = f.store.sync('local')!.source_seq;
    await f.live();
    const body = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    expect(body).toMatchObject({ representation: 'repair', objectId: 'message', sourceObjectRevision: f.revision, expectedProjectionRevision: '41' });
    expect(body.payload.blocks[0].text).toContain('改成点我');
    expect(body).not.toHaveProperty('hasAnnotationText');
    expect(body).not.toHaveProperty('annotationDisplayVersion');
    expect(body).not.toHaveProperty('annotationRepair');
    expect(body.payload).not.toHaveProperty('revision');
    expect(body.payloadHash).toBe(payloadHash(body.payload));
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result.annotationDisplayVersion).toBe(RemoteAnnotationDisplayVersion);
    expect(f.store.sync('local')!.source_seq).toBe(source);
    expect(f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get()).toEqual({ revision: Number(f.revision) });
    f.request.mockClear(); (f.publisher as any).liveScan.clear();
    for (let turn = 0; turn < 4; turn++) await f.live();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('finds acknowledged annotations beyond the recent window with bounded encoding', async () => {
    const f = await prepare();
    for (let index = 0; index < 80; index++) {
      const id = `a-${String(index).padStart(3, '0')}`;
      f.store.transaction(() => f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(id, 'local', 'assistant', 'Reply', '{}', index + 3, index + 2));
      f.publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)').run(f.context.scope, 'local', `message:${id}`, '1',
        JSON.stringify({ state: 'accepted', projectionRevision: '41', replyModelDisplayVersion: ReplyModelDisplayVersion }));
    }
    const encode = vi.spyOn((f.publisher as any).encoder, 'project');
    for (let turn = 0; turn < 8; turn++) await f.live();
    expect(encode).toHaveBeenCalledTimes(1);
    const bodies = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').map(call => call[2]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ objectId: 'message', representation: 'repair', sourceObjectRevision: f.revision });
  });

  it('records no-annotation inspections without republishing ordinary messages', async () => {
    const f = await prepare({}), encode = vi.spyOn((f.publisher as any).encoder, 'project');
    for (let turn = 0; turn < 6; turn++) { (f.publisher as any).liveScan.clear(); await f.live(); }
    expect(encode).toHaveBeenCalledTimes(1);
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).toMatchObject({
      state: 'accepted', projectionRevision: '41', annotationDisplayVersion: RemoteAnnotationDisplayVersion,
    });
  });

  it('requires publication resolution support and current session ownership', async () => {
    const f = await prepare(), encode = vi.spyOn((f.publisher as any).encoder, 'project');
    f.context.publicationResolutionSupported = false;
    await f.live();
    f.context.publicationResolutionSupported = true;
    f.db.prepare("UPDATE cowork_session_ownership SET owner_user_id='different' WHERE session_id='local'").run();
    await f.live();
    expect(encode).not.toHaveBeenCalled(); expect(f.request).not.toHaveBeenCalled();
  });

  it('resolves the original pending publication before sealing a new repair', async () => {
    const f = await prepare(), state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const body = { publicationId: 'old-annotation', objectKind: 'message', objectId: 'message', sourceObjectRevision: f.revision,
      writerGeneration: state.writerGeneration, sessionId: state.sessionId, representation: 'complete', payload: { blocks: [] } };
    f.publisher.ledger.saveRequest({ key: body.publicationId, lane: 'live', scope: f.context.scope, localId: 'local',
      pathname: '/sync/live-projections', method: 'POST', version: 3, lookup: '/sync/live-projections/old-annotation', lookupVersion: 3,
      attempted: true, createdAt: 1, body });
    await f.live();
    const first = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections');
    expect(first).toHaveLength(1); expect(first[0][2]).toEqual({ ...body, connectionGeneration: f.context.generation });
    for (let turn = 0; turn < 5; turn++) await f.live();
    const repaired = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').at(-1)![2];
    expect(repaired).toMatchObject({ representation: 'repair', expectedProjectionRevision: '900' });
    expect(repaired.publicationId).not.toBe(body.publicationId);
  });

  it.each(['sessionId', 'writerGeneration', 'objectKind', 'objectId', 'sourceObjectRevision'] as const)(
    'rejects an incomplete %s receipt when model inspection discovers annotations', async missing => {
      const f = await prepare(), original = f.request.getMockImplementation()!;
      // Force the ordinary recent-message turn: annotation discovery happens after model encoding,
      // without a history annotation candidate or pre-existing recovery fault.
      (f.publisher as any).recoveryFirst = true;
      f.publisher.ledger.db.prepare('UPDATE availability_objects SET result=? WHERE scope=? AND local_id=? AND object_id=?')
        .run(JSON.stringify({ state: 'accepted', projectionRevision: '41', representation: 'complete' }), f.context.scope, 'local', 'message:message');
      f.request.mockImplementation(async (...args) => {
        const result = await original(...args);
        if (args[0] !== '/sync/live-projections') return result;
        const incomplete = { ...result }; delete incomplete[missing];
        return incomplete;
      });
      await f.live();
      const body = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
      expect(body).toMatchObject({ representation: 'repair', expectedProjectionRevision: '41' });
      expect(f.publisher.ledger.request(body.publicationId)).toMatchObject({
        annotationRepair: true, liveEncoderVersion: RemoteLiveEncoderVersion,
      });
      expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'message')).toBe(true);
      expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).toMatchObject({
        state: 'accepted', projectionRevision: '41',
      });
      expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).not.toHaveProperty('annotationDisplayVersion');
    },
  );

  it('backs off a sealed annotation conflict by source revision while allowing a real subsequent edit', async () => {
    const f = await prepare(), original = f.request.getMockImplementation()!, state = f.publisher.ledger.session(f.context.scope, 'local')!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections' && args[2].representation === 'repair')
        throw Object.assign(new Error('Projection changed'), { httpStatus: 409 });
      if (args[0].endsWith('/resolve')) {
        const publicationId = args[0].split('/')[3];
        const { mode: _mode, connectionGeneration: _generation, ...business } = args[2];
        return { state: 'sealed_unpublished', publicationId, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
          sealId: 'annotation-seal', resolutionRequestHash: payloadHash({ ...business, publicationId }) };
      }
      return original(...args);
    });
    await f.live();
    const repair = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'message')).toBe(false);
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).not.toHaveProperty('annotationDisplayVersion');
    expect(f.publisher.ledger.db.prepare("SELECT 1 FROM availability_faults WHERE object_key='message:message'").get()).toBeDefined();
    f.request.mockClear(); (f.publisher as any).liveScan.clear();
    for (let turn = 0; turn < 4; turn++) await f.live();
    expect(f.request).not.toHaveBeenCalled();
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='Additional request' WHERE id='message'").run());
    await f.live();
    const next = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    expect(next).toMatchObject({ representation: 'complete', sourceObjectRevision: String(Number(f.revision) + 1) });
    expect(next.publicationId).not.toBe(repair.publicationId);
    expect(next).not.toHaveProperty('expectedProjectionRevision');
  });

  it('retains an unknown conflicting repair without marking its annotation display recovered', async () => {
    const f = await prepare(), original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') throw Object.assign(new Error('Projection changed'), { httpStatus: 409 });
      return original(...args);
    });
    await f.live();
    const first = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')![2];
    const saved = f.publisher.ledger.request(first.publicationId)!;
    (f.publisher as any).failures.clear(); (f.publisher as any).liveScan.clear(); await f.live();
    const attempts = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections');
    expect(attempts).toHaveLength(2); expect(attempts[1][2]).toEqual(first);
    expect(f.publisher.ledger.request(first.publicationId)).toEqual(saved);
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result).not.toHaveProperty('annotationDisplayVersion');
  });
});


describe('Agent icon availability facts', () => {
  function iconFixture(supported: boolean, expertAvatars?: RemoteExpertAvatars) {
    const f = fixture();
    f.db.exec(`ALTER TABLE cowork_sessions ADD COLUMN agent_id TEXT NOT NULL DEFAULT '${expertAvatars ? 'expert' : 'main'}';
      CREATE TABLE agents(id TEXT PRIMARY KEY,name TEXT,icon TEXT,enabled INTEGER,created_at INTEGER,updated_at INTEGER);
      INSERT INTO agents VALUES('main','Main','agent-avatar-svg:code',1,1,1);`);
    if (expertAvatars) f.db.exec(`ALTER TABLE agents ADD COLUMN source TEXT;
      ALTER TABLE agents ADD COLUMN preset_id TEXT; ALTER TABLE agents ADD COLUMN icon_customized INTEGER;`);
    const ownership = new AgentOwnerStore(f.db);
    if (expertAvatars) ownership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('expert','Expert','https://shared.ydstatic.com/expert.webp',1,1,1,'preset','template',0)").run();
      ownership.assignNew('expert', f.owner);
    });
    const catalog = new RemoteAgentCatalog(f.store, ownership, () => ({ path: '/tmp', name: 'Workspace' }), undefined, undefined, expertAvatars);
    catalog.configureIconKeys(f.owner, supported);
    f.store.setAgentSummaryResolver((sessionId, actor) => catalog.summary(sessionId, actor));
    return { ...f, ownership, catalog };
  }

  it('publishes a directory-only expert icon update as a new fact on an already active session', async () => {
    const resolveIcon = vi.fn((_url: string): string | null => null);
    const f = iconFixture(false, { getEndpoint: () => 'test', resolveIcon });
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    const previous = f.catalog.summary('local', f.owner)!;
    expect(previous.icon).toBe(RemoteExpertAvatar.Default);
    const key = RemoteExpertAvatar.UrlPrefix + 'b'.repeat(64);
    resolveIcon.mockReturnValue(key);
    await f.catalog.refresh(f.owner, 'desktop', () => true);
    await f.controls();
    const facts = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches').flatMap(call => call[2].facts);
    expect(facts.find((fact: any) => fact.eventType === 'session.upsert')?.payload.session.agent)
      .toMatchObject({ agentId: 'expert', icon: key, version: String(BigInt(previous.version) + 1n) });
  });

  it('publishes a later avatar edit without relying on Agent directory refresh', async () => {
    const f = iconFixture(true);
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    const before = (f.db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='local'").get() as { revision: number }).revision;
    f.ownership.transaction(() => f.db.prepare("UPDATE agents SET icon='agent-avatar-svg:repair' WHERE id='main'").run());
    const version = f.ownership.get('main')!.version;
    await f.controls();
    const facts = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches').flatMap(call => call[2].facts);
    expect(facts.find((fact: any) => fact.eventType === 'session.upsert')?.payload.session.agent)
      .toMatchObject({ agentId: 'main', icon: 'agent-avatar-svg:repair', version });
    const after = (f.db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='local'").get() as { revision: number }).revision;
    expect(after).toBeGreaterThan(before);
    f.catalog.configureIconKeys(f.owner, true);
    await f.controls();
    expect(f.db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='local'").get()).toEqual({ revision: after });
  });

  it('includes an icon migration discovered inside a reconciliation snapshot', async () => {
    const f = iconFixture(false);
    // Publication admission can arrive after capability negotiation without editing the Agent itself.
    const admission = vi.spyOn(f.catalog as any, 'canPublishHere').mockReturnValue(false);
    f.catalog.configureIconKeys(f.owner, true);
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(state.controlRevision).toBe(String((f.db.prepare("SELECT revision FROM remote_control_revisions WHERE session_id='local'").get() as { revision: number }).revision));
    admission.mockReturnValue(true);
    const reconnected = { ...f.context, routeEpoch: 1 };
    f.setContext(reconnected);
    await (f.publisher as any).facts(reconnected, state);
    const facts = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches').flatMap(call => call[2].facts);
    expect(facts.find((fact: any) => fact.eventType === 'session.upsert')?.payload.session.agent)
      .toMatchObject({ agentId: 'main', icon: 'agent-avatar-svg:code' });
  });

  it('keeps a sealed facts batch unchanged across capability changes and follows it with the new display', async () => {
    const f = iconFixture(false);
    await f.controls();
    f.catalog.configureIconKeys(f.owner, true);
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/control/facts/batches') throw new Error('Offline');
      return normal(...args);
    });
    await expect((f.publisher as any).facts(f.context, state)).rejects.toThrow('Offline');
    const pending = structuredClone(f.publisher.ledger.pending(f.context.scope, 'control', 'local')
      .find(request => request.pathname === '/control/facts/batches')!);
    const pendingAgent = pending.body.facts.find((fact: any) => fact.eventType === 'session.upsert').payload.session.agent;
    expect(pendingAgent.icon).toBe('agent-avatar-svg:code');
    f.catalog.configureIconKeys(f.owner, false);
    expect(f.publisher.ledger.request(pending.key)?.body).toEqual(pending.body);
    f.request.mockImplementation(normal);
    await (f.publisher as any).facts(f.context, state);
    const retried = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches').at(-1)![2];
    expect(retried).toMatchObject({ batchId: pending.body.batchId, facts: pending.body.facts });
    await (f.publisher as any).facts(f.context, f.publisher.ledger.session(f.context.scope, 'local')!);
    const latest = f.request.mock.calls.filter(call => call[0] === '/control/facts/batches').at(-1)![2];
    const agent = latest.facts.find((fact: any) => fact.eventType === 'session.upsert').payload.session.agent;
    expect(latest.batchId).not.toBe(pending.body.batchId);
    expect(agent.icon).toBeNull();
    expect(BigInt(agent.version)).toBeGreaterThan(BigInt(pendingAgent.version));
  });
});

describe('control retry, wire budget, privacy loop breaker, and stale live run recovery', () => {
  it('retryControl clears control backoff failures and wakes the publisher', async () => {
    const f = fixture();
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/mode-activations') throw new Error('Offline');
      return normal(...args);
    });
    await f.controls();
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(true);
    const wake = vi.spyOn(f.publisher, 'wake');
    expect(f.publisher.retryControl()).toBe(true);
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(false);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(f.publisher.retryControl()).toBe(false);
    f.request.mockImplementation(normal);
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
  });

  it('enforces the 64 KiB control wire budget and retires unattempted oversized control fact batches', async () => {
    const f = fixture();
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    // Pre-upgrade unattempted control batch exceeding the 64 KiB wire budget retires locally and repacks cleanly.
    const hugeFacts = Array.from({ length: 12 }, (_, index) => ({
      factSeq: String(index + 1),
      eventType: 'run.updated',
      payload: { run: { runId: `run-${index}`, status: 'failed', error: { code: 1, reason: 'FAILED', message: 'x'.repeat(6000) } } },
    }));
    f.publisher.ledger.saveRequest({
      key: 'oversized-batch',
      lane: 'control',
      scope: f.context.scope,
      localId: 'local',
      method: 'POST',
      pathname: '/control/facts/batches',
      version: 3,
      lookupVersion: 3,
      attempted: false,
      createdAt: Date.now(),
      lookup: `/control/facts/batches/oversized-batch?sessionId=${encodeURIComponent(state.sessionId)}&writerGeneration=${encodeURIComponent(state.writerGeneration)}`,
      body: {
        mode: 'availability',
        deviceId: f.context.deviceId,
        sessionId: state.sessionId,
        writerGeneration: state.writerGeneration,
        controlEpoch: state.controlEpoch,
        batchId: 'oversized-batch',
        firstFactSeq: '1',
        lastFactSeq: '12',
        facts: hugeFacts,
      },
    });
    f.request.mockClear();
    await f.controls();
    expect(f.publisher.ledger.request('oversized-batch')).toBeNull();
    for (const call of f.request.mock.calls.filter(item => item[0] === '/control/facts/batches')) {
      expect(Buffer.byteLength(JSON.stringify(call[2]))).toBeLessThanOrEqual(64 * 1024);
    }
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(false);
  });

  it('quarantines a freshly encoded unsafe live projection without sealing or bumping revision infinitely', async () => {
    const f = fixture();
    await f.controls();
    const beforeRev = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision;
    vi.spyOn((f.publisher as any).encoder, 'project').mockResolvedValue({
      objectKind: 'message',
      objectId: 'message',
      sourceObjectRevision: String(beforeRev),
      representation: 'complete',
      payloadHash: '0'.repeat(64),
      payload: { messageId: 'message', preview: 'api_key=raw-secret-leak', blocks: [{ blockId: 'b1', type: 'markdown', text: 'api_key=raw-secret-leak' }] },
    });
    await f.live();
    await f.live();
    const afterRev = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision;
    expect(afterRev).toBe(beforeRev);
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toHaveLength(0);
    expect(f.publisher.ledger.db.prepare("SELECT count(*) AS n FROM availability_faults WHERE object_key='message:message'").get()).toEqual({ n: 1 });
    expect(f.request.mock.calls.filter(call => call[0] === '/sync/live-projections')).toHaveLength(0);
  });

  it('rebuilds a pre-upgrade sealed message containing quoted credentials once and publishes cleanly', async () => {
    const f = fixture();
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content=? WHERE id='message'")
      .run('{"api_key": "sk-secret", "model": "gpt-4"}'));
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const rev = String((f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision);
    // Simulate a pre-upgrade sealed unattempted request produced by the old quote-stripping redactor.
    const oldPayload = { messageId: 'message', preview: '{"api_key": [redacted], "model": "gpt-4"}', blocks: [{ blockId: 'b1', type: 'markdown', text: '{"api_key": [redacted], "model": "gpt-4"}' }] };
    f.publisher.ledger.saveRequest({
      key: 'legacy-quoted-pub',
      lane: 'live',
      scope: f.context.scope,
      localId: 'local',
      method: 'POST',
      pathname: '/sync/live-projections',
      version: 3,
      lookupVersion: 3,
      attempted: false,
      createdAt: Date.now(),
      lookup: `/sync/live-projections/legacy-quoted-pub?sessionId=${encodeURIComponent(state.sessionId)}&writerGeneration=${encodeURIComponent(state.writerGeneration)}`,
      body: {
        mode: 'availability',
        deviceId: f.context.deviceId,
        sessionId: state.sessionId,
        writerGeneration: state.writerGeneration,
        publicationId: 'legacy-quoted-pub',
        objectKind: 'message',
        objectId: 'message',
        sourceObjectRevision: rev,
        representation: 'complete',
        policyVersion: '1',
        payload: oldPayload,
        payloadHash: payloadHash(oldPayload),
      },
    });
    await f.live();
    await f.live();
    const published = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')?.[2];
    expect(published).toBeDefined();
    expect(published.payload.preview).toBe('{"api_key": "[redacted]", "model": "gpt-4"}');
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 0 });
  });

  it('resolves pre-upgrade sealed fork-inherited runId requests and requeues missing owned historical runs on LIVE_RUN_FACT_REQUIRED', async () => {
    const f = fixture();
    f.context.publicationResolutionSupported = true;
    f.db.exec('ALTER TABLE cowork_sessions ADD COLUMN forked_at INTEGER;');
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_sessions SET forked_at=10 WHERE id='local'").run();
      f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'").run(JSON.stringify({ remoteRunId: 'parent-run' }));
    });
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const rev = String((f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision);
    const stalePayload = { messageId: 'message', runId: 'parent-run', preview: 'Hello', blocks: [{ blockId: 'b1', type: 'markdown', text: 'Hello' }] };
    f.publisher.ledger.saveRequest({
      key: 'stale-fork-pub',
      lane: 'live',
      scope: f.context.scope,
      localId: 'local',
      method: 'POST',
      pathname: '/sync/live-projections',
      version: 3,
      lookupVersion: 3,
      attempted: true,
      createdAt: Date.now(),
      lookup: `/sync/live-projections/stale-fork-pub?sessionId=${encodeURIComponent(state.sessionId)}&writerGeneration=${encodeURIComponent(state.writerGeneration)}`,
      body: {
        mode: 'availability',
        deviceId: f.context.deviceId,
        sessionId: state.sessionId,
        writerGeneration: state.writerGeneration,
        publicationId: 'stale-fork-pub',
        objectKind: 'message',
        objectId: 'message',
        sourceObjectRevision: rev,
        representation: 'complete',
        policyVersion: '1',
        payload: stalePayload,
        payloadHash: payloadHash(stalePayload),
      },
    });
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const [pathname, , body] = args;
      if (pathname.endsWith('/resolve')) {
        const { mode: _mode, connectionGeneration: _connection, ...business } = body;
        const publicationId = pathname.split('/')[3];
        return { publicationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration,
          state: 'sealed_unpublished', sealId: 'seal-1', resolutionRequestHash: payloadHash({ ...business, publicationId }) };
      }
      return normal(...args);
    });
    await f.live();
    await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections/stale-fork-pub/resolve')).toBe(true);
    const rebuilt = f.request.mock.calls.find(call => call[0] === '/sync/live-projections')?.[2];
    expect(rebuilt?.payload.runId).toBeNull();

    // Locally owned historical run missing on server: 409 LIVE_RUN_FACT_REQUIRED enqueues run.updated into remote_control_pending.
    f.store.put('runHistory:local:hist-run', { runId: 'hist-run', status: 'succeeded', startedAt: new Date(15).toISOString(), finishedAt: new Date(16).toISOString() });
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES('m2','local','assistant','Done',?,20,2)")
      .run(JSON.stringify({ remoteRunId: 'hist-run' })));
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections' && args[2].objectId === 'm2') {
        throw Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, data: { reason: 'DEVICE_NOT_READY', reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } });
      }
      return normal(...args);
    });
    await f.live();
    expect(f.db.prepare("SELECT 1 FROM remote_control_pending WHERE session_id='local' AND object_key='run.updated:hist-run'").get()).toBeDefined();
  });

  it.each([
    { source: 'current', pending: false },
    { source: 'historical', pending: false },
    { source: 'historical', pending: true },
  ])('republishes a cached $source run required by the server (pending=$pending), then retries the same publication', async ({ source, pending }) => {
    const f = fixture();
    // Manually drive both lanes without a competing timer.
    const wake = vi.spyOn(f.publisher, 'wake').mockImplementation(() => {});
    f.store.beginRun('local', 'owned-run');
    f.store.updateRun('local', 'succeeded');
    await f.controls();
    if (source === 'historical') {
      f.store.beginRun('local', 'later-run');
      f.store.updateRun('local', 'succeeded');
    }
    for (let turn = 0; turn < 8; turn++) await f.controls();
    expect(f.publisher.ledger.session(f.context.scope, 'local')?.records['run.updated:owned-run']).toBeDefined();
    if (pending) markAvailabilityControl(f.db, 'local', 'run.updated:owned-run');

    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'")
      .run(JSON.stringify({ remoteRunId: 'owned-run' })));
    const normal = f.request.getMockImplementation()!;
    const published: string[] = [], runs: string[] = [];
    f.request.mockClear().mockImplementation(async (...args) => {
      const [path, , body] = args;
      if (path === '/sync/live-projections' && body.objectId === 'message') {
        published.push(body.publicationId);
        if (!runs.includes('owned-run')) {
          throw Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, data: { reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } });
        }
      }
      const response = await normal(...args);
      if (path === '/control/facts/batches') {
        for (const fact of body.facts) if (fact.eventType === 'run.updated') runs.push(fact.payload.run.runId);
      }
      return response;
    });

    await f.live();
    expect(published).toHaveLength(1);
    expect(wake).toHaveBeenCalledTimes(1);
    for (let turn = 0; turn < 8; turn++) await f.controls();
    expect(runs).toEqual(['owned-run']);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 65_000);
    await f.live();
    await f.controls();
    await f.live();
    expect(published).toEqual([published[0], published[0]]);
    expect(f.publisher.ledger.request(published[0])).toBeNull();
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result.state).toBe('accepted');
    expect(runs).toEqual(['owned-run']);
  });

  it('ignores a late missing-run response from a superseded writer', async () => {
    const f = fixture();
    f.store.beginRun('local', 'owned-run');
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'")
      .run(JSON.stringify({ remoteRunId: 'owned-run' })));
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(state.records['run.updated:owned-run']).toBeDefined();
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections' && args[2].objectId === 'message') {
        f.publisher.ledger.saveSession({ ...state, writerGeneration: 'new-writer' });
        throw Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, data: { reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } });
      }
      return normal(...args);
    });
    await f.live();
    expect(f.publisher.ledger.session(f.context.scope, 'local')).toMatchObject({ writerGeneration: 'new-writer', records: state.records });
    expect(f.db.prepare("SELECT 1 FROM remote_control_pending WHERE session_id='local' AND object_key='run.updated:owned-run'").get()).toBeUndefined();
  });

  it('silently isolates non-actionable local control data errors without surfacing controlBackoff', async () => {
    const f = fixture();
    await f.controls();
    // Inject a >32 KiB pending approval so availabilityControlSnapshot throws REMOTE_CONTROL_CHECKPOINT_BUDGET.
    f.store.put('approval:local:oversized', { approvalId: 'oversized', runId: 'r1', status: 'pending', summary: 'x'.repeat(40000) });
    f.store.db.prepare("INSERT OR REPLACE INTO remote_control_pending VALUES('local','approval.updated:oversized',99)").run();
    f.store.db.prepare("UPDATE remote_control_revisions SET revision=99 WHERE session_id='local'").run();
    await f.controls();
    expect(f.publisher.displayTransientHealth(f.context.scope).controlBackoff).toBe(false);
    expect(f.publisher.sessionHealth('local')?.lanes.recovery).toBe(RemoteSyncLaneStatus.Idle);
  });

  it('recovers unowned LIVE_RUN_FACT_REQUIRED without forked_at when resolution is supported, or backs off silently when unsupported', async () => {
    const f = fixture();
    f.context.publicationResolutionSupported = true;
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'")
      .run(JSON.stringify({ remoteRunId: 'missing-run' })));
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const rev = String((f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision);
    const stalePayload = { messageId: 'message', runId: 'missing-run', preview: 'Hello', blocks: [{ blockId: 'b1', type: 'markdown', text: 'Hello' }] };
    f.publisher.ledger.saveRequest({
      key: 'unowned-run-pub',
      lane: 'live',
      scope: f.context.scope,
      localId: 'local',
      method: 'POST',
      pathname: '/sync/live-projections',
      version: 3,
      lookupVersion: 3,
      attempted: true,
      createdAt: Date.now(),
      lookup: `/sync/live-projections/unowned-run-pub?sessionId=${encodeURIComponent(state.sessionId)}&writerGeneration=${encodeURIComponent(state.writerGeneration)}`,
      body: {
        mode: 'availability',
        deviceId: f.context.deviceId,
        sessionId: state.sessionId,
        writerGeneration: state.writerGeneration,
        publicationId: 'unowned-run-pub',
        objectKind: 'message',
        objectId: 'message',
        sourceObjectRevision: rev,
        representation: 'complete',
        policyVersion: '1',
        payload: stalePayload,
        payloadHash: payloadHash(stalePayload),
      },
    });
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const [pathname, , body] = args;
      if (pathname === '/sync/live-projections' && body.publicationId === 'unowned-run-pub') {
        throw Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, data: { reason: 'DEVICE_NOT_READY', reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } });
      }
      if (pathname.endsWith('/resolve')) {
        const { mode: _mode, connectionGeneration: _connection, ...business } = body;
        const publicationId = pathname.split('/')[3];
        return { publicationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration,
          state: 'sealed_unpublished', sealId: 'seal-unowned', resolutionRequestHash: payloadHash({ ...business, publicationId }) };
      }
      return normal(...args);
    });
    await f.live();
    await f.live();
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections/unowned-run-pub/resolve')).toBe(true);
    const rebuilt = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].publicationId !== 'unowned-run-pub')?.[2];
    expect(rebuilt?.payload.runId).toBeNull();

    // Without publicationResolutionSupported, unowned 409 LIVE_RUN_FACT_REQUIRED backs off silently instead of raising liveBackoff.
    const f2 = fixture();
    f2.context.publicationResolutionSupported = false;
    f2.store.transaction(() => f2.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'")
      .run(JSON.stringify({ remoteRunId: 'missing-run-2' })));
    await f2.controls();
    const normal2 = f2.request.getMockImplementation()!;
    f2.request.mockImplementation(async (...args) => {
      if (args[0] === '/sync/live-projections') {
        throw Object.assign(new Error('run missing'), { httpStatus: 409, code: 47003, data: { reason: 'DEVICE_NOT_READY', reasonDetail: 'LIVE_RUN_FACT_REQUIRED' } });
      }
      return normal2(...args);
    });
    await f2.live();
    expect(f2.publisher.displayTransientHealth(f2.context.scope).liveBackoff).toBe(false);
  });

  it('does not republish unchanged historical runs when a later run bumps controlVersion', async () => {
    const f = fixture();
    for (let index = 0; index < 12; index++) {
      f.store.beginRun('local', `hist-run-${index}`);
      f.store.updateRun('local', 'succeeded');
    }
    for (let turn = 0; turn < 12; turn++) await f.controls();
    const stateBefore = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(stateBefore.phase).toBe('active');

    f.request.mockClear();
    f.store.beginRun('local', 'fresh-run');
    f.store.updateRun('local', 'running');
    for (let turn = 0; turn < 12; turn++) await f.controls();

    const sentFacts = f.request.mock.calls
      .filter(call => call[0] === '/control/facts/batches')
      .flatMap(call => call[2].facts as Array<{ eventType: string; payload: Record<string, any> }>);
    const sentRunIds = sentFacts
      .filter(fact => fact.eventType === 'run.updated')
      .map(fact => fact.payload.run.runId);
    expect(sentRunIds).toEqual(['fresh-run']);
    expect(sentFacts.some(fact => fact.eventType === 'session.upsert')).toBe(true);

    // An actual state change on a run still publishes immediately.
    f.request.mockClear();
    f.store.updateRun('local', 'succeeded');
    for (let turn = 0; turn < 6; turn++) await f.controls();
    const terminalRunIds = f.request.mock.calls
      .filter(call => call[0] === '/control/facts/batches')
      .flatMap(call => call[2].facts as Array<{ eventType: string; payload: Record<string, any> }>)
      .filter(fact => fact.eventType === 'run.updated')
      .map(fact => `${fact.payload.run.runId}:${fact.payload.run.status}`);
    expect(terminalRunIds).toEqual(['fresh-run:succeeded']);
  });
});

describe('bounded control and final message catch-up', () => {
  it('reaches a fixed tail while writes continue and revisits an earlier key after reconnect', async () => {
    const f = fixture();
    await f.controls();
    const publisher = f.publisher as any;
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const add = (id: string) => f.store.put('runHistory:local:' + id, { runId: id, status: 'succeeded', statusVersion: '1' });
    for (let i = 0; i < 24; i++) add('run-' + String(i).padStart(2, '0'));
    const seen = new Set<string>();
    for (let turn = 0; turn < 14; turn++) {
      const next = publisher.reconciliation.next(f.store, state, turn < 5 ? 'first' : 'resumed');
      for (const id of next.runIds) seen.add(id);
      add(turn === 3 ? 'aaa' : 'zzz-' + turn);
      expect(publisher.reconciliation.advance(f.store, state, next.page)).toBe(false);
      if (next.page.nextPhase === 'complete') break;
    }
    expect(seen.size).toBe(24);
    expect(seen.has('run-23')).toBe(true);
    expect(seen.has('aaa')).toBe(false);
    f.db.exec('DELETE FROM remote_control_pending');
    for (let turn = 0; turn < 20; turn++) {
      const next = publisher.reconciliation.next(f.store, state, 'resumed');
      for (const id of next.runIds) seen.add(id);
      if (publisher.reconciliation.advance(f.store, state, next.page)) break;
    }
    expect(seen.has('aaa')).toBe(true);
    expect(publisher.reconciliation.next(f.store, state, 'resumed')).toBeNull();
  });

  it.each([RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Cancelled, RemoteRunStatus.Interrupted])
    ('finishes old streaming messages after %s without fabricating text or affecting the next run', async status => {
      const f = fixture();
      f.store.beginRun('local', 'first');
      f.store.updateRun('local', 'running');
      f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'")
        .run(JSON.stringify({ remoteRunId: 'first', isStreaming: true })));
      await f.controls();
      await f.live();
      const messages = () => f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').map(call => call[2]);
      const pending = () => f.publisher.ledger.db.prepare('SELECT object_id FROM availability_live_streams ORDER BY object_id').pluck().all();
      expect(messages()[0]?.payload.status).toBe('streaming');
      expect(pending()).toEqual(['message']);
      if (status === RemoteRunStatus.Failed) {
        // Earlier builds had receipts, but no explicit per-run stream queue.
        f.publisher.ledger.db.exec(`DELETE FROM availability_live_streams; DELETE FROM availability_stream_scan;
          UPDATE availability_objects SET result=json_remove(result,'$.messageStatus');`);
      }
      f.store.updateRun('local', status);
      f.store.beginRun('local', 'next');
      const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,'local','assistant','More',?,2,?)");
      f.store.transaction(() => {
        for (let i = 2; i <= 67; i++) insert.run('m' + i, JSON.stringify({ remoteRunId: 'next', isStreaming: true }), i);
        if (status === RemoteRunStatus.Cancelled) f.db.prepare("UPDATE cowork_messages SET content='Partial' WHERE id='message'").run();
      });
      (f.publisher as any).liveScan.clear();
      await f.controls();
      await f.live();
      expect(messages()[1]).toMatchObject({ objectId: 'message', payload: { runId: 'first', status: 'complete',
        preview: status === RemoteRunStatus.Cancelled ? 'Partial' : 'Hello' } });
      expect(Number(messages()[1].sourceObjectRevision)).toBeGreaterThan(Number(messages()[0].sourceObjectRevision));
      expect(pending()).toEqual([]);
      await f.live();
      expect(messages()[2].payload).toMatchObject({ runId: 'next', status: 'streaming' });
    });

  it('keeps control and receipt lookup available under backpressure but defers new uploads and replay', async () => {
    const f = fixture();
    const publisher = f.publisher as any;
    publisher.deps.backgroundRetryAt = () => Date.now() + 30000;
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    expect(state.phase).toBe('active');
    const id = 'uncertain';
    const request = f.publisher.ledger.saveRequest({ key: id, scope: state.scope, localId: state.localId,
      lane: 'live', method: 'POST', pathname: '/sync/live-projections', version: 3, attempted: true, createdAt: 1,
      lookup: '/sync/live-projections/' + id, lookupVersion: 3,
      body: { publicationId: id, sessionId: state.sessionId, writerGeneration: state.writerGeneration,
        sourceObjectRevision: '1', objectKind: 'message', objectId: 'message', representation: 'complete' } });
    f.request.mockClear();
    await f.live();
    await publisher.history(f.context);
    await f.live();
    expect(f.request.mock.calls.map(([route]) => route)).toEqual([request.lookup]);
    expect(f.publisher.ledger.request(id)).toEqual(request);
    publisher.deps.backgroundRetryAt = () => 0;
    await f.live();
    expect(f.request.mock.calls.at(-1)![2].publicationId).toBe(id);
    expect(f.publisher.ledger.request(id)).toBeNull();
  });
});
