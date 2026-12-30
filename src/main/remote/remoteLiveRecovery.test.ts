import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { payloadHash, serverPayloadHash } from './canonical';
import { type AvailabilityContext,RemoteAvailabilityPublisher } from './remoteAvailabilityPublisher';
import { RemoteHistoryBackfill } from './remoteHistoryBackfill';
import { RemoteHistoryCoverage } from './remoteHistoryCoverage';
import { HistoryProtocol, HistoryStatus } from './remoteHistoryProtocol';
import { RemoteLiveEncoderVersion } from './remoteLiveMetadata';
import { RemoteLiveRecovery } from './remoteLiveRecovery';
import { RemoteStore } from './remoteStore';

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


function metadataFixture() {
  const f = fixture();
  f.context.publicationResolutionSupported = true;
  f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET type='tool_result',content='Updated document',metadata=? WHERE id='message'")
    .run(JSON.stringify({ toolCallId: 'call', toolName: 'Edit', isFinal: true, toolResultDetails: { diff: 'x'.repeat(32000), patch: 'y'.repeat(31000) } })));
  const revision = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision;
  const fingerprint = payloadHash({ kind: 'message', objectId: 'message', revision: String(revision) });
  return { ...f, revision, fingerprint };
}

describe('bounded live metadata recovery', () => {
  it('recovers an old fault outside the recent window, publishes the tool, and removes evidence only after ACK', async () => {
    const f = metadataFixture();
    f.store.transaction(() => {
      for (let index = 0; index < 70; index++) f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(`recent-${index}`, 'local', 'assistant', 'Newer message', '{}', 3 + index, 2 + index);
    });
    await f.controls();
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', f.fingerprint);
    f.publisher.ledger.db.prepare('UPDATE availability_faults SET next_retry=?').run(Date.now() + 86400000);
    await f.live();
    const message = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].objectId === 'message')?.[2];
    expect(message).toMatchObject({ sourceObjectRevision: String(f.revision), representation: 'complete', payload: { contentState: 'complete' } });
    expect(message.payload.blocks[0]).toMatchObject({ toolCallId: 'call', text: 'Updated document' });
    expect(message).not.toHaveProperty('toolSource');
    expect(message).not.toHaveProperty('encodingStats');
    expect(JSON.stringify(message)).not.toContain('patch');
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 0 });
    expect(f.db.prepare("SELECT tool_id FROM remote_live_tool_sources WHERE message_id='message'").get()).toEqual({ tool_id: 'call' });
    await f.live();
    const second = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').at(-1)?.[2];
    expect(second.objectId).toBe('recent-69');
    expect(f.request.mock.calls.some(call => call[0] === '/sync/live-projections' && call[2].objectKind === 'tool')).toBe(false);
    await f.live();
    const tool = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].objectKind === 'tool')?.[2];
    expect(tool.payload).toMatchObject({ toolCallId: 'call', name: 'Edit', status: 'succeeded' });
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_tool_refresh').get()).toEqual({ n: 0 });
    expect(f.store.sync('local')?.source_seq).toBe(f.store.sync('local')?.ack_seq);
  });

  it('persists a single upgrade probe across restart and keeps malformed oversized records isolated', async () => {
    const f = metadataFixture();
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'")
      .run('{"toolCallId":"call","diff":"' + 'x'.repeat(270000)));
    const revision = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision;
    const fingerprint = payloadHash({ kind: 'message', objectId: 'message', revision: String(revision) });
    await f.controls();
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', fingerprint);
    f.publisher.ledger.db.prepare('UPDATE availability_faults SET next_retry=?').run(Date.now() + 86400000);
    await f.live();
    const recovery = new RemoteLiveRecovery(f.publisher.ledger);
    expect(recovery.canAttempt(f.context.scope, 'local', 'message:message', fingerprint)).toBe(false);
    expect(f.publisher.ledger.db.prepare('SELECT attempts FROM availability_faults').get()).toEqual({ attempts: 2 });
    await f.live();
    expect(f.publisher.ledger.db.prepare('SELECT attempts FROM availability_faults').get()).toEqual({ attempts: 2 });
    expect(f.request.mock.calls.filter(call => call[0] === '/sync/live-projections')).toHaveLength(0);
  });

  it('auto-heals previously quarantined >256 KiB metadata records after encoder upgrade', async () => {
    const f = metadataFixture();
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='message'")
      .run(JSON.stringify({ toolCallId: 'call', toolName: 'Edit', isFinal: true, toolResultDetails: { diff: 'x'.repeat(270000) } })));
    const revision = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='message'").get() as { revision: number }).revision;
    const fingerprint = payloadHash({ kind: 'message', objectId: 'message', revision: String(revision) });
    await f.controls();
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', fingerprint);
    f.publisher.ledger.db.prepare('UPDATE availability_faults SET next_retry=?').run(Date.now() + 86400000);
    f.publisher.ledger.db.prepare('INSERT INTO availability_encoding_probes VALUES(?,?,?,?,?,?)')
      .run(f.context.scope, 'local', 'message:message', fingerprint, RemoteLiveEncoderVersion - 1, Date.now());
    await f.live();
    const message = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].objectId === 'message')?.[2];
    expect(message).toMatchObject({ sourceObjectRevision: String(revision), representation: 'complete', payload: { contentState: 'complete' } });
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 0 });
  });

  it('pages old fault candidates and bounds manual retries without deleting faults', async () => {
    const f = fixture(), recovery = new RemoteLiveRecovery(f.publisher.ledger);
    for (let index = 0; index < 7; index++) {
      const id = `old-${index}`;
      f.store.transaction(() => f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run(id, 'local', 'assistant', 'old', '{}', 1, index + 2));
      f.publisher.ledger.objectFault(f.context.scope, 'local', `message:${id}`, `hash-${index}`);
    }
    const first = recovery.candidates(f.db, f.context.scope, 'local'), second = recovery.candidates(f.db, f.context.scope, 'local');
    expect(first).toHaveLength(4); expect(second).toHaveLength(3);
    expect(new Set([...first, ...second].map(item => item.object_id)).size).toBe(7);
    expect(recovery.retry('different-scope', () => true)).toBe(0);
    expect(new RemoteLiveRecovery(f.publisher.ledger).retry(f.context.scope, () => false)).toBe(0);
    expect(recovery.retry(f.context.scope, () => true, 'local')).toBe(4);
    expect(recovery.retry(f.context.scope, () => true, 'local')).toBe(3);
    expect(recovery.retry(f.context.scope, () => true, 'local')).toBe(0);
    expect(new RemoteLiveRecovery(f.publisher.ledger).retry(f.context.scope, () => true, 'local')).toBe(0);
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 7 });
  });

  it('retains faults and sealed request bytes after an invalid ACK', async () => {
    const f = metadataFixture(); await f.controls();
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', f.fingerprint);
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => args[0] === '/sync/live-projections'
      ? { publicationId: 'wrong-publication', state: 'accepted', projectionRevision: '900', committedSeq: '10' } : original(...args));
    await f.live();
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 1 });
    const pending = f.publisher.ledger.db.prepare("SELECT key,body FROM availability_requests WHERE lane='live'").get();
    expect(pending).toBeDefined();
    expect(f.publisher.retryLive('local')).toBe(true);
    expect(f.publisher.ledger.db.prepare("SELECT key,body FROM availability_requests WHERE lane='live'").get()).toEqual(pending);
  });

  it('repairs stale tool display with CAS and does not invent a source revision', async () => {
    const f = metadataFixture(); await f.controls();
    const toolRevision = (f.db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='call'").get() as { revision: number }).revision;
    f.publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)').run(f.context.scope, 'local', 'tool:call', String(toolRevision),
      JSON.stringify({ state: 'accepted', projectionRevision: '899', representation: 'complete' }));
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', f.fingerprint);
    await f.live(); await f.live(); await f.live();
    const tool = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].objectKind === 'tool')?.[2];
    expect(tool).toMatchObject({ sourceObjectRevision: String(toolRevision), representation: 'repair', expectedProjectionRevision: '899', payload: { status: 'succeeded' } });
    expect(f.db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='call'").get()).toEqual({ revision: toolRevision });
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'tool:call')?.result.representation).toBe('complete');
  });

  it('rejects late tool-source evidence after the source changes', () => {
    const f = metadataFixture(), recovery = new RemoteLiveRecovery(f.publisher.ledger);
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='new' WHERE id='message'").run());
    expect(() => recovery.recordToolSource(f.db, f.context.scope, 'local', { messageId: 'message', toolId: 'call', sourceRevision: String(f.revision) }))
      .toThrow('REMOTE_LIVE_ENCODER_CONTEXT_CHANGED');
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_tool_refresh').get()).toEqual({ n: 0 });
  });
});

describe('unguarded tool publication conflicts', () => {
  async function setup() {
    const f = metadataFixture(); await f.controls();
    const { db, context, request, publisher } = f, { ledger } = publisher;
    const state = ledger.session(context.scope, 'local')!;
    const { revision } = db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='call'").get() as { revision: number };
    const payload = { toolCallId: 'call', status: 'succeeded', name: 'Edit', runId: null, summary: '' };
    const identity = { sessionId: state.sessionId, writerGeneration: state.writerGeneration, objectKind: 'tool', objectId: 'call',
      publicationId: 'conflict-id', sourceObjectRevision: String(revision) };
    const body = { ...identity, representation: 'complete', deviceId: context.deviceId, localSessionId: state.localId, owner: context.owner,
      policyVersion: '1', payload, payloadHash: payloadHash(payload) };
    const queued = ledger.saveRequest({ scope: context.scope, localId: 'local', lane: 'live', key: body.publicationId, body,
      attempted: false, version: 3, lookupVersion: 3, lookup: '/sync/live-projections/conflict-id', method: 'POST',
      pathname: '/sync/live-projections', createdAt: 1 });
    const receipt = { ...identity, state: 'accepted', projectionRevision: '899', committedSeq: '21' };
    const resolution = { ...identity, state: 'original_terminal', originalRequestHash: 'a'.repeat(64), receipt };
    const conflict = Object.assign(new Error('Operation ID already has different content'), {
      httpStatus: 409, code: 47006, data: { reason: 'IDEMPOTENCY_CONFLICT' },
    });
    const publish = (req = queued): Promise<void> => (publisher as any).publishLive(context, req);
    const pending = () => ledger.pending(context.scope, 'live', 'local');
    const seal = (arg: any) => {
      const { mode: _mode, connectionGeneration: _generation, ...business } = arg;
      return { ...identity, state: 'sealed_unpublished', sealId: 'seal',
        resolutionRequestHash: payloadHash({ ...business, publicationId: identity.publicationId }) };
    };
    request.mockClear().mockRejectedValueOnce(conflict);
    return { ...f, ledger, queued, body, receipt, resolution, conflict, publish, pending, seal };
  }

  it('resolves a different request under the same ID and publishes one guarded tool repair without rerunning the tool', async () => {
    const f = await setup();
    f.request.mockResolvedValueOnce(f.resolution);
    await f.publish();
    const [repair] = f.pending();
    expect(f.pending()).toHaveLength(1);
    expect(repair.key).not.toBe(f.body.publicationId);
    expect(repair.body).toMatchObject({ ...f.body, publicationId: repair.key, representation: 'repair', expectedProjectionRevision: '899' });
    expect(f.ledger.request(f.queued.key)?.body).toEqual(f.body);
    expect(f.ledger.object(f.context.scope, 'local', 'tool:call')).toBeNull();
    expect(f.ledger.hasObjectFault(f.context.scope, 'local', 'tool:call')).toBe(false);
    await f.publish(repair);
    expect(f.pending()).toHaveLength(0);
    expect(f.ledger.object(f.context.scope, 'local', 'tool:call')?.result).toMatchObject({
      representation: 'complete', projectionRevision: '900', payloadHash: f.body.payloadHash,
    });
    expect(f.request.mock.calls.map(([path]) => path)).toEqual([
      '/sync/live-projections', '/sync/live-projections/conflict-id/resolve', '/sync/live-projections',
    ]);
    expect(f.db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='call'").get()).toEqual({ revision: Number(f.body.sourceObjectRevision) });
  });

  it('retries a lost resolve response using its persisted resolution ID without trusting a hashless GET after reconnect', async () => {
    const f = await setup();
    f.request.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(f.resolution);
    await expect(f.publish()).rejects.toThrow('timeout');
    f.publisher.invalidateContext();
    await f.publish(f.pending()[0]);
    const calls = f.request.mock.calls;
    expect(calls[2][0]).toBe('/sync/live-projections/conflict-id/resolve');
    expect(calls[2][2].resolutionId).toBe(calls[1][2].resolutionId);
    expect(f.pending().map(r => r.body.expectedProjectionRevision)).toEqual(['899']);
  });

  it('checks a hashless receipt after a lost first response before acknowledging the current tool content', async () => {
    const f = await setup();
    f.ledger.attempted(f.queued);
    f.request.mockReset().mockResolvedValueOnce(f.receipt).mockResolvedValueOnce(f.resolution);
    await f.publish(f.pending()[0]);
    expect(f.request.mock.calls.map(([path]) => path)).toEqual([
      '/sync/live-projections/conflict-id', '/sync/live-projections/conflict-id/resolve',
    ]);
    expect(f.ledger.object(f.context.scope, 'local', 'tool:call')).toBeNull();
    expect(f.pending().map(r => r.body.expectedProjectionRevision)).toEqual(['899']);
  });

  it('settles the exact original request without another publication', async () => {
    const f = await setup();
    f.request.mockResolvedValueOnce({ ...f.resolution, originalRequestHash: payloadHash(f.body) });
    await f.publish();
    expect(f.pending()).toHaveLength(0);
    expect(f.ledger.object(f.context.scope, 'local', 'tool:call')?.result.payloadHash).toBe(f.body.payloadHash);
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it('uses a matching same-source ACK after an unpublished seal', async () => {
    const f = await setup();
    f.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)').run(f.context.scope, 'local', 'tool:call', f.body.sourceObjectRevision,
      JSON.stringify({ ...f.receipt, publicationId: 'previous', representation: 'complete' }));
    f.request.mockImplementationOnce(async (_, __, arg) => f.seal(arg));
    await f.publish();
    expect(f.pending().map(row => row.body.expectedProjectionRevision)).toEqual(['899']);
  });

  it.each(['upgrade', 'older', 'conflict', 'newer'])('requires a writable history comparison when no ACK exists (%s)', async reason => {
    const f = await setup();
    f.context.recoveryCapabilities = [HistoryProtocol.Capability];
    const state = f.ledger.session(f.context.scope, 'local')!;
    const inventory = new RemoteHistoryBackfill(f.ledger);
    for (let i = 0; i < 4; i++) inventory.candidates(f.db, state, true);
    f.request.mockImplementationOnce(async (_, __, arg) => f.seal(arg));
    await f.publish();
    expect(f.pending()).toEqual([]);
    expect(f.ledger.hasObjectFault(f.context.scope, 'local', 'tool:call')).toBe(false);
    const probe = new RemoteHistoryCoverage(f.ledger).next(f.db, state, { sessionId: state.sessionId, writerGeneration: state.writerGeneration })!;
    expect(probe.body.action).toBe(HistoryProtocol.Probe);
    expect(probe.body.objects).toEqual([expect.objectContaining({ objectKind: 'tool', objectId: 'call',
      sourceObjectRevision: f.body.sourceObjectRevision, payloadHash: f.body.payloadHash })]);
    probe.accept({ coverageId: probe.body.coverageId, requestHash: serverPayloadHash(probe.body),
      sessionId: state.sessionId, writerGeneration: state.writerGeneration, readSeq: '13', snapshotVersion: '4',
      readerGeneration: '1', state: HistoryStatus.Compared, offset: '1',
      nextDigest: serverPayloadHash({ previous: '', offset: '0', objects: probe.body.objects }),
      differences: [{ objectKind: 'tool', objectId: 'call', reason, projectionRevision: '712' }] });
    const repairs = inventory.candidates(f.db, state, true).filter(candidate => candidate.kind === 'tool');
    if (reason === 'upgrade' || reason === 'older')
      expect(repairs).toEqual([expect.objectContaining({ object_id: 'call', historyDigest: f.body.payloadHash,
        expectedProjectionRevision: '712', expectedSnapshotVersion: '4' })]);
    else expect(repairs).toEqual([]);
  });

  it('refuses to use a receipt from another writer for a sealed tool', async () => {
    const f = await setup();
    f.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)').run(f.context.scope, 'local', 'tool:call', f.body.sourceObjectRevision,
      JSON.stringify({ ...f.receipt, writerGeneration: 'other-writer', publicationId: 'previous', representation: 'complete' }));
    f.request.mockImplementationOnce(async (_, __, arg) => f.seal(arg));
    await expect(f.publish()).rejects.toThrow('RECEIPT_INVALID');
    expect(f.pending()).toEqual([f.queued]);
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it('rejects receipts for a different tool and leaves the original in the ledger', async () => {
    const f = await setup();
    f.request.mockResolvedValueOnce({ ...f.resolution, receipt: { ...f.receipt, objectId: 'other' } });
    await expect(f.publish()).rejects.toThrow('RECEIPT_INVALID');
    expect(f.pending()).toEqual([f.queued]);
  });

  it('discards obsolete bytes when a newer source appears during resolution', async () => {
    const f = await setup();
    f.request.mockImplementationOnce(async () => {
      f.db.prepare("UPDATE remote_live_tools SET revision=revision+1 WHERE tool_id='call'").run();
      return f.resolution;
    });
    await f.publish();
    expect(f.pending()).toEqual([]);
    expect(f.ledger.object(f.context.scope, 'local', 'tool:call')).toBeNull();
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it('recovers a durable legacy 47006 without passing its hashless receipt through generic recovery', async () => {
    const f = await setup();
    f.context.publicationResolutionSupported = false;
    await expect(f.publish()).rejects.toBe(f.conflict);
    expect(f.ledger.db.prepare("SELECT 1 FROM availability_auto_recovery WHERE object_key='conflict-id'").get()).toBeDefined();
    f.context.publicationResolutionSupported = true;
    f.publisher.invalidateContext();
    f.request.mockResolvedValueOnce(f.resolution);
    await f.publish(f.pending()[0]);
    expect(f.request.mock.calls.map(call => call[0])).toEqual(['/sync/live-projections', '/sync/live-projections/conflict-id/resolve']);
    expect(f.pending().map(row => row.body.expectedProjectionRevision)).toEqual(['899']);
    expect(f.ledger.db.prepare("SELECT 1 FROM availability_auto_recovery WHERE object_key='conflict-id'").get()).toBeUndefined();
  });

  it('rolls back sealing when persisting the repair fails and reuses its resolution ID on retry', async () => {
    const f = await setup();
    f.request.mockResolvedValueOnce(f.resolution).mockResolvedValueOnce(f.resolution);
    const save = vi.spyOn(f.ledger, 'saveRequest').mockImplementationOnce(() => { throw new Error('disk full'); });
    await expect(f.publish()).rejects.toThrow('disk full');
    expect(f.pending()).toEqual([f.queued]);
    save.mockRestore();
    await f.publish(f.pending()[0]);
    expect(f.request.mock.calls[2][2].resolutionId).toBe(f.request.mock.calls[1][2].resolutionId);
    expect(f.pending().map(row => row.body.expectedProjectionRevision)).toEqual(['899']);
  });

  it('recovers a lost repair ACK only by its own ID and never posts the tool twice', async () => {
    const f = await setup();
    f.request.mockResolvedValueOnce(f.resolution);
    await f.publish();
    const [repair] = f.pending();
    f.request.mockRejectedValueOnce(new Error('lost repair ACK'));
    await expect(f.publish(repair)).rejects.toThrow('lost repair ACK');
    f.request.mockResolvedValueOnce({ ...f.receipt, publicationId: repair.key, projectionRevision: '900' });
    await f.publish(f.pending()[0]);
    expect(f.request.mock.calls[3].slice(0, 2)).toEqual([repair.lookup, 'GET']);
    expect(f.request.mock.calls).toHaveLength(4);
    expect(f.pending()).toEqual([]);
  });

  it('does not infer a CAS revision from a seal without any previous ACK', async () => {
    const f = await setup();
    f.request.mockImplementationOnce(async (_, __, arg) => f.seal(arg));
    await f.publish();
    expect(f.pending()).toEqual([]);
    expect(f.ledger.object(f.context.scope, 'local', 'tool:call')).toBeNull();
    expect(f.ledger.hasObjectFault(f.context.scope, 'local', 'tool:call')).toBe(true);
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it('ignores resolution from a lost connection generation', async () => {
    const f = await setup();
    f.request.mockImplementationOnce(async () => {
      f.setContext(null);
      return f.resolution;
    });
    await expect(f.publish()).rejects.toThrow('CONTEXT_CHANGED');
    expect(f.pending()).toEqual([f.queued]);
    expect(f.ledger.object(f.context.scope, 'local', 'tool:call')).toBeNull();
  });

  it('preserves the immutable request on a legacy server without resolution support', async () => {
    const f = await setup();
    f.context.publicationResolutionSupported = false;
    await expect(f.publish()).rejects.toBe(f.conflict);
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.pending()).toEqual([f.queued]);
  });
});

describe('recovery conflict and fairness guards', () => {
  it('advances the tool refresh cursor past blocked entries and retains repair when a fault overlaps', () => {
    const f = fixture(), recovery = new RemoteLiveRecovery(f.publisher.ledger);
    for (let index = 0; index < 6; index++) {
      f.db.prepare('INSERT INTO remote_live_tools VALUES(?,?,?)').run('local', `tool-${index}`, 1);
      f.publisher.ledger.db.prepare('INSERT INTO availability_tool_refresh VALUES(?,?,?)').run(f.context.scope, 'local', `tool-${index}`);
    }
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'tool:tool-0', 'fingerprint');
    const first = recovery.candidates(f.db, f.context.scope, 'local'), second = recovery.candidates(f.db, f.context.scope, 'local');
    expect(first.filter(item => item.object_id === 'tool-0')).toEqual([{ kind: 'tool', object_id: 'tool-0', revision: 1, position: 0, repair: true }]);
    expect(second.some(item => item.object_id === 'tool-5' && item.repair)).toBe(true);
  });

  it('advances a manual retry page even when earlier sessions are ineligible', () => {
    const f = fixture(), recovery = new RemoteLiveRecovery(f.publisher.ledger);
    for (let index = 0; index < 5; index++) f.publisher.ledger.objectFault(f.context.scope, `local-${index}`, 'message:message', 'hash');
    expect(recovery.retry(f.context.scope, id => id === 'local-4')).toBe(0);
    recovery.reset(); // Reconnecting does not put the same denied page back at the front.
    expect(recovery.retry(f.context.scope, id => id === 'local-4')).toBe(1);
  });

  it('preserves recovery evidence when the receipt echoes another source object', async () => {
    const f = metadataFixture(); await f.controls();
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', f.fingerprint);
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const response = await original(...args);
      return args[0] === '/sync/live-projections' ? { ...response, objectId: 'other-message' } : response;
    });
    await f.live();
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 1 });
    expect(f.publisher.ledger.db.prepare("SELECT count(*) AS n FROM availability_requests WHERE lane='live'").get()).toEqual({ n: 1 });
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')).toBeNull();
  });

  it('backs off a sealed tool CAS conflict across restarts instead of creating new publications each tick', async () => {
    const f = metadataFixture(); await f.controls();
    const toolRevision = (f.db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='call'").get() as { revision: number }).revision;
    f.publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)').run(f.context.scope, 'local', 'tool:call', String(toolRevision),
      JSON.stringify({ state: 'accepted', projectionRevision: '899', representation: 'complete' }));
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', f.fingerprint);
    await f.live();
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const [path, , body] = args;
      if (path === '/sync/live-projections' && body.objectKind === 'tool') throw Object.assign(new Error('changed cloud head'), { httpStatus: 409 });
      if (path.endsWith('/resolve')) {
        const { mode: _mode, connectionGeneration: _connection, ...business } = body;
        const publicationId = path.split('/')[3];
        return { publicationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration,
          state: 'sealed_unpublished', sealId: 'seal', resolutionRequestHash: payloadHash({ ...business, publicationId }) };
      }
      return original(...args);
    });
    await f.live(); await f.live();
    const count = () => f.request.mock.calls.filter(call => call[0] === '/sync/live-projections' && call[2].objectKind === 'tool').length;
    expect(count()).toBe(1);
    for (let index = 0; index < 8; index++) await f.live();
    expect(count()).toBe(1);
    const fingerprint = payloadHash({ kind: 'tool', objectId: 'call', revision: String(toolRevision) });
    expect(new RemoteLiveRecovery(f.publisher.ledger).canAttempt(f.context.scope, 'local', 'tool:call', fingerprint)).toBe(false);
    expect(f.publisher.ledger.db.prepare("SELECT count(*) AS n FROM availability_faults WHERE object_key='tool:call'").get()).toEqual({ n: 1 });
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'tool:call')?.result.projectionRevision).toBe('899');
  });
});


describe('recovery scheduling and durable ACK regressions', () => {
  it('advances exactly four archived faults and fresh messages without consuming the recovery page on recent turns', async () => {
    const f = fixture(); await f.controls(); await f.live();
    const oldIds = Array.from({ length: 4 }, (_, index) => `archived-${index}`);
    f.store.transaction(() => {
      for (const [index, id] of oldIds.entries()) f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(id, 'local', 'assistant', 'Archived message', '{}', 2 + index, 2 + index);
      for (let index = 0; index < 70; index++) f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(`tail-${index}`, 'local', 'assistant', 'Recent message', '{}', 10 + index, 10 + index);
    });
    for (const id of oldIds) {
      const { revision } = f.db.prepare('SELECT revision FROM remote_live_revisions WHERE object_id=?').get(id) as { revision: number };
      f.publisher.ledger.objectFault(f.context.scope, 'local', `message:${id}`,
        payloadHash({ kind: 'message', objectId: id, revision: String(revision) }));
    }
    f.publisher.ledger.db.prepare('UPDATE availability_faults SET next_retry=?').run(Date.now() + 86400000);
    f.request.mockClear();
    for (let turn = 0; turn < 12; turn++) {
      f.store.transaction(() => f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run(`fresh-${turn}`, 'local', 'assistant', 'Newest message', '{}', 100 + turn, 100 + turn));
      await f.live();
      if (turn === 0) {
        expect(f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').map(call => call[2].objectId)).toEqual(['fresh-0']);
        expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 4 });
      }
    }
    const published = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').map(call => call[2].objectId as string);
    expect(published.filter(id => oldIds.includes(id)).sort()).toEqual(oldIds);
    expect(published.filter(id => id.startsWith('fresh-')).length).toBeGreaterThanOrEqual(6);
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 0 });
  });

  it('keeps strict recovery validation on a rejected publication fallback and preserves evidence after an incomplete ACK', async () => {
    const f = metadataFixture(); await f.controls();
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', f.fingerprint);
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const [path, , body] = args;
      if (path !== '/sync/live-projections') return original(...args);
      if (body.representation === 'complete') return { publicationId: body.publicationId, sessionId: body.sessionId,
        writerGeneration: body.writerGeneration, objectId: body.objectId, state: 'rejected', reason: 'INVALID_REMOTE_REQUEST', committedSeq: '0' };
      return { publicationId: body.publicationId, state: 'accepted' };
    });
    await f.live();
    const fallback = f.publisher.ledger.pending(f.context.scope, 'live', 'local')[0];
    expect(fallback).toMatchObject({ liveEncoderVersion: RemoteLiveEncoderVersion,
      body: { objectId: 'message', representation: 'desktop_only', payload: { contentState: 'desktop_only', blocks: [] } } });
    const sealedBody = JSON.stringify(fallback.body);
    await f.live();
    const retained = f.publisher.ledger.request(fallback.key);
    expect(retained).toMatchObject({ key: fallback.key, liveEncoderVersion: RemoteLiveEncoderVersion, attempted: true });
    expect(JSON.stringify(retained?.body)).toBe(sealedBody);
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')?.result.state).toBe('rejected');
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 1 });
    expect(f.request.mock.calls.filter(call => call[0] === '/sync/live-projections' && call[2].representation === 'desktop_only')).toHaveLength(1);
  });

  it('re-encodes a same-source rejected tool after an encoder upgrade without inventing a source revision or CAS base', async () => {
    const f = metadataFixture(); await f.controls();
    const recovery = new RemoteLiveRecovery(f.publisher.ledger);
    recovery.recordToolSource(f.db, f.context.scope, 'local', { messageId: 'message', toolId: 'call', sourceRevision: String(f.revision) });
    const { revision } = f.db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='call'").get() as { revision: number };
    const fingerprint = payloadHash({ kind: 'tool', objectId: 'call', revision: String(revision) });
    f.publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)').run(f.context.scope, 'local', 'tool:call', String(revision),
      JSON.stringify({ publicationId: 'old-rejected', state: 'rejected', representation: 'complete', reason: 'INVALID_REMOTE_REQUEST' }));
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'tool:call', fingerprint);
    f.publisher.ledger.db.prepare('UPDATE availability_faults SET next_retry=?').run(Date.now() + 86400000);
    f.publisher.ledger.db.prepare('INSERT INTO availability_encoding_probes VALUES(?,?,?,?,?,-1)')
      .run(f.context.scope, 'local', 'tool:call', fingerprint, RemoteLiveEncoderVersion - 1);
    await f.live();
    const tool = f.request.mock.calls.find(call => call[0] === '/sync/live-projections' && call[2].objectKind === 'tool')?.[2];
    expect(tool).toMatchObject({ objectId: 'call', sourceObjectRevision: String(revision), representation: 'complete',
      payload: { toolCallId: 'call', name: 'Edit', status: 'succeeded' } });
    expect(tool.publicationId).not.toBe('old-rejected');
    expect(tool).not.toHaveProperty('expectedProjectionRevision');
    expect(f.db.prepare("SELECT revision FROM remote_live_tools WHERE tool_id='call'").get()).toEqual({ revision });
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'tool:call')?.result.state).toBe('accepted');
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 0 });
  });

  it('retains the fault and original request when a matching strict ACK cannot be committed locally', async () => {
    const f = metadataFixture(); await f.controls();
    f.publisher.ledger.objectFault(f.context.scope, 'local', 'message:message', f.fingerprint);
    // Inject failure before the ledger transaction; this is not a disk-failure simulation.
    const commit = vi.spyOn(f.publisher.ledger, 'completeObject').mockImplementationOnce(() => { throw new Error('simulated ACK commit failure'); });
    await f.live();
    expect(commit).toHaveBeenCalledTimes(1);
    const [request, result] = commit.mock.calls[0];
    expect(request.liveEncoderVersion).toBe(RemoteLiveEncoderVersion);
    expect(result).toMatchObject({ publicationId: request.body.publicationId, sessionId: request.body.sessionId,
      writerGeneration: request.body.writerGeneration, objectKind: request.body.objectKind, objectId: request.body.objectId,
      sourceObjectRevision: request.body.sourceObjectRevision, state: 'accepted', projectionRevision: '900', committedSeq: '10' });
    expect(f.publisher.ledger.request(request.key)?.body).toEqual(request.body);
    expect(f.publisher.ledger.object(f.context.scope, 'local', 'message:message')).toBeNull();
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 1 });
  });

  it('skips nested OpenClaw tool identities as local_only, keeps inputs and outputs synced, and stays healthy across ticks', async () => {
    const f = fixture();
    f.context.historySupported = false;
    const nestedId1 = 'tool_search_code:call_00_ET_BVDMMoyRZpb4Yw0ouH6D3104:lobsterai_image_generate:1';
    const nestedId2 = 'tool_search_code:call_00_8wnEe9E3Sd3ZUQwa4nEi1753:lobsterai_image_generate:2';
    f.store.transaction(() => {
      f.db.prepare("DELETE FROM cowork_messages WHERE id='message'").run();
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('u1', 'local', 'user', '生成小猫图', '{}', 2, 1);
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('tu1', 'local', 'tool_use', '', JSON.stringify({ toolUseId: nestedId1, toolName: 'lobsterai_image_generate' }), 3, 2);
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('tr1', 'local', 'tool_result', 'Task created', JSON.stringify({ toolUseId: nestedId1, isFinal: true }), 4, 3);
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('tu2', 'local', 'tool_use', '', JSON.stringify({ toolUseId: nestedId2, toolName: 'lobsterai_image_generate' }), 5, 4);
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('tr2', 'local', 'tool_result', 'Saved image', JSON.stringify({ toolUseId: nestedId2, isFinal: true }), 6, 5);
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('a1', 'local', 'assistant', '小猫图生成好了', '{}', 7, 6);
    });
    await f.controls();
    for (let tick = 0; tick < 6; tick++) {
      (f.publisher as any).liveScan.clear();
      await f.live();
    }
    const publishedIds = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections').map(call => call[2].objectId).sort();
    expect(publishedIds).toEqual(['a1', 'u1']);
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 0 });
    for (const objectKey of ['message:tu1', 'message:tr1', 'message:tu2', 'message:tr2', `tool:${nestedId1}`, `tool:${nestedId2}`]) {
      expect(f.publisher.ledger.object(f.context.scope, 'local', objectKey)?.result).toEqual({ state: 'local_only', representation: 'local_only' });
      expect(f.db.prepare('SELECT representation FROM remote_availability_health_acks WHERE scope=? AND session_id=? AND object_key=?')
        .get(f.context.scope, 'local', objectKey)).toEqual({ representation: 'local_only' });
    }
    // Simulate a legacy skipped record without an explicit representation field and verify a subsequent scan keeps health as local_only.
    f.publisher.ledger.db.prepare("UPDATE availability_objects SET result=? WHERE object_id='message:tu1'").run(JSON.stringify({ state: 'local_only' }));
    (f.publisher as any).liveScan.clear();
    await f.live();
    expect(f.db.prepare("SELECT representation FROM remote_availability_health_acks WHERE scope=? AND session_id='local' AND object_key='message:tu1'")
      .get(f.context.scope)).toEqual({ representation: 'local_only' });
    expect(f.publisher.sessionHealth('local')).toMatchObject({ degraded: false, pending: false, desktopOnly: false, lanes: { live: 'idle' } });
  });

  it('auto-heals previously quarantined nested tool faults outside the recent window after encoder upgrade', async () => {
    const f = fixture();
    f.context.historySupported = false;
    const nestedId = 'tool_search_code:call_00_d37CuMp8dSGdTWSCutK58240:lobsterai_image_generate:1';
    f.store.transaction(() => {
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('tu-old', 'local', 'tool_use', '', JSON.stringify({ toolUseId: nestedId, toolName: 'lobsterai_image_generate' }), 3, 2);
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('tr-old', 'local', 'tool_result', 'Done', JSON.stringify({ toolUseId: nestedId, isFinal: true }), 4, 3);
      for (let index = 0; index < 70; index++) {
        f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run(`newer-${index}`, 'local', 'assistant', 'Later reply', '{}', 10 + index, 10 + index);
      }
    });
    await f.controls();
    const tuRev = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='tu-old'").get() as { revision: number }).revision;
    const trRev = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='tr-old'").get() as { revision: number }).revision;
    const toolRev = (f.db.prepare('SELECT revision FROM remote_live_tools WHERE tool_id=?').get(nestedId) as { revision: number }).revision;
    const seeded: Array<[string, string]> = [
      ['message:tu-old', payloadHash({ kind: 'message', objectId: 'tu-old', revision: String(tuRev) })],
      ['message:tr-old', payloadHash({ kind: 'message', objectId: 'tr-old', revision: String(trRev) })],
      [`tool:${nestedId}`, payloadHash({ kind: 'tool', objectId: nestedId, revision: String(toolRev) })],
    ];
    for (const [objectKey, fingerprint] of seeded) {
      f.publisher.ledger.objectFault(f.context.scope, 'local', objectKey, fingerprint);
      f.publisher.ledger.db.prepare('UPDATE availability_faults SET next_retry=? WHERE object_key=?').run(Date.now() + 86400000, objectKey);
      f.publisher.ledger.db.prepare('INSERT INTO availability_encoding_probes VALUES(?,?,?,?,?,?)')
        .run(f.context.scope, 'local', objectKey, fingerprint, RemoteLiveEncoderVersion - 1, Date.now());
    }
    for (let tick = 0; tick < 6; tick++) {
      (f.publisher as any).liveScan.clear();
      await f.live();
    }
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_faults').get()).toEqual({ n: 0 });
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_encoding_probes').get()).toEqual({ n: 0 });
    for (const [objectKey] of seeded) {
      expect(f.publisher.ledger.object(f.context.scope, 'local', objectKey)?.result).toEqual({ state: 'local_only', representation: 'local_only' });
      expect(f.db.prepare('SELECT representation FROM remote_availability_health_acks WHERE scope=? AND session_id=? AND object_key=?')
        .get(f.context.scope, 'local', objectKey)).toEqual({ representation: 'local_only' });
    }
    expect(f.publisher.sessionHealth('local')).toMatchObject({ degraded: false });
  });

  it('does not queue redundant tool refreshes when recentLiveCandidates already indexed normal tool messages', async () => {
    const f = fixture();
    f.context.publicationResolutionSupported = true;
    f.store.transaction(() => {
      f.db.prepare("DELETE FROM cowork_messages WHERE id='message'").run();
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run('tu-normal', 'local', 'tool_use', '', JSON.stringify({ toolUseId: 'call_normal', toolName: 'Read' }), 2, 1);
      f.db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
        .run('tr-normal', 'local', 'tool_result', 'done', JSON.stringify({ toolUseId: 'call_normal', isFinal: true }), 3, 2);
    });
    await f.controls();
    for (let tick = 0; tick < 8; tick++) {
      (f.publisher as any).liveScan.clear();
      await f.live();
    }
    const toolCalls = f.request.mock.calls.filter(call => call[0] === '/sync/live-projections' && call[2].objectKind === 'tool');
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0][2].representation).toBe('complete');
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_tool_refresh').get()).toEqual({ n: 0 });

    const recovery = new RemoteLiveRecovery(f.publisher.ledger);
    const rev = (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE object_id='tr-normal'").get() as { revision: number }).revision;
    expect(recovery.recordToolSource(f.db, f.context.scope, 'local', {
      messageId: 'tr-normal', toolId: 'call_normal', sourceRevision: String(rev),
    })).toBe(false);
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_tool_refresh').get()).toEqual({ n: 0 });
  });

  it('updates core tool-source index without queuing tool refresh when queueRefresh is false', () => {
    const f = metadataFixture();
    const recovery = new RemoteLiveRecovery(f.publisher.ledger);
    expect(recovery.recordToolSource(f.db, f.context.scope, 'local', {
      messageId: 'message', toolId: 'call', sourceRevision: String(f.revision),
    }, { queueRefresh: false })).toBe(true);
    expect(f.db.prepare("SELECT tool_id FROM remote_live_tool_sources WHERE message_id='message'").get()).toEqual({ tool_id: 'call' });
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_tool_refresh').get()).toEqual({ n: 0 });
  });
});
