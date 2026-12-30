import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OWNERSHIP_BATCH_SOURCE } from '../../shared/ownership/constants';
import { serverPayloadHash } from './canonical';
import { availabilitySourceHealth } from './remoteAvailabilityHealth';
import { type AvailabilityContext, RemoteAvailabilityPublisher } from './remoteAvailabilityPublisher';
import { priorProjectionRevision, RemoteHistoryBackfill } from './remoteHistoryBackfill';
import { RemoteHistoryCoverage } from './remoteHistoryCoverage';
import { HistoryTracking, initializeHistoryDiscovery } from './remoteHistoryDiscovery';
import { HistoryProtocol, HistoryStatus } from './remoteHistoryProtocol';
import { RemoteStore } from './remoteStore';
import { RemoteSyncTargetStore } from './remoteSyncTargetStore';

vi.mock('./remoteTelemetry', () => ({
  captureRemoteTelemetry: () => ({ emit: vi.fn() }),
  remoteTelemetryEvent: vi.fn(),
}));
vi.mock('./remoteLogSink', () => ({ enqueueRemoteLog: vi.fn() }));

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).reverse().forEach(dispose => dispose());
  vi.restoreAllMocks();
});

function fixture(size: number, credits = false) {
  const db = new Database(':memory:'); cleanup.push(() => db.close());
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  db.prepare('INSERT INTO cowork_sessions VALUES(?,?,1,1,?,NULL,NULL)').run('local','Legacy task','idle');
  for(let index=1;index<=size;index++) {
    db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)').run('m'+index,'local',index%2?'user':'assistant','Text '+index,'{}',1000+index,index);
  }
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false }); store.setWake(() => {});
  const owner = { userId: '1', scopeKey: 'personal' };
  const context: AvailabilityContext = { scope: '', owner, deviceId: 'desktop', generation: '1', supported: true, historySupported: true };
  const targets = new RemoteSyncTargetStore(store);
  const route='https://sync.example.invalid';
  const syncTarget = { version: 1 as const, dataSpaceId:'space', dataGeneration:'1' };
  store.publicationOrigins.setRouteProvider(()=>route);
  const { targetId }=targets.activate({owner,deviceId:'desktop',syncTarget});
  store.publicationOrigins.confirm(owner,route,syncTarget,targetId);
  store.publicationOrigins.setCurrentTargetProvider(()=>({owner,route,dataSpaceId:'space'}));
  store.setProjectionIdentity(targetId,owner,'desktop');
  store.setEnabledOwner(owner);
  context.targetId=targetId;
  context.environment=targetId;
  context.scope=targetId+':1:personal:desktop';
  const admit = (id:string)=>targets.isAdmitted(owner,'desktop',targetId,id);
  store.setTaskAdmission(admit);
  store.setTaskCreditsProjectionSupported(credits);
  context.taskCreditsSupported=credits;
  context.publicationResolutionSupported=true;
  context.checkpointPagesSupported=true;
  context.controlDeletionSupported=true;
  context.replyModelLabelSupported=true;
  store.transaction(()=>store.associateHistorical('local',owner,Date.now(),OWNERSHIP_BATCH_SOURCE));
  const bootstraps = new Map<string, any>();
  const request = vi.fn(async (pathname: string, _method: string, body: any) => {
    if (pathname === '/sync/mode-activations') return { writerGeneration: body.writerGeneration, state: 'fenced', sessionId: body.sessionId, streamEpoch: 'epoch', historyGeneration:'1', historyResolvedSourceSeq:'0', pendingCommandIds: [], pendingCommands: [] };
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
  const publisher = new RemoteAvailabilityPublisher({ store, context: () => context, admitted: admit, request });
  vi.spyOn(publisher as any,'schedule').mockImplementation(()=>{});
  store.setTaskProjectionEligibility(id => publisher.legacyHistoryAllowed(id));
  store.setIndependentControlReady(id => publisher.controlReady(id));
  cleanup.push(() => store.history.close());
  cleanup.push(() => publisher.dispose());
  const controls = (): Promise<void> => (publisher as any).controls(context);
  const live = (): Promise<void> => (publisher as any).live(context);
  const publications = () => request.mock.calls.filter(([path,,body]) => path === '/sync/live-projections'
    && body.sessionId === store.sync('local')?.session_id).map(([,,body]) => body);
  const drain = async (rounds: number) => {
    for (let index = 0; index < rounds; index++) await live();
  };
  return { db, store, owner, context, request, publisher, controls, live, publications, drain };
}

function coverageFixture(size: number) {
  const f = fixture(size);
  f.context.recoveryCapabilities = [HistoryProtocol.Capability];
  const records = new Map<string, any>();
  const receipts = new Map<string, any>();
  let seq = 0, differences = 0, cursor = 0, serial = 0;
  const checks: any[] = [], batches: any[] = [];
  const opts = { wrongManifest: false, loseBatch: false, wrongHash: false, restart: false, reject: '' };
  const publish = (body: any) => {
    if (receipts.has(body.publicationId)) return receipts.get(body.publicationId);
    const key = body.objectKind + ':' + body.objectId;
    const receipt = { publicationId: body.publicationId, sessionId: body.sessionId, writerGeneration: body.writerGeneration,
      objectKind: body.objectKind, objectId: body.objectId, sourceObjectRevision: body.sourceObjectRevision,
      state: 'accepted', projectionRevision: String(++seq), committedSeq: String(seq) };
    if (key === opts.reject) receipt.state = 'rejected';
    else records.set(key, { ...body, wire: receipt.projectionRevision });
    receipts.set(body.publicationId, receipt);
    return receipt;
  };
  const fallback = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (path, method, body) => {
    if (path === HistoryProtocol.Batch) {
      batches.push(body);
      const results = body.publications.map(publish);
      if (opts.loseBatch) { opts.loseBatch = false; throw new Error('timed out'); }
      return { sessionId: body.sessionId, writerGeneration: body.writerGeneration, results: results.reverse() };
    }
    if (path === HistoryProtocol.Check) {
      const { mode: _mode, connectionGeneration: _generation, ...business } = body;
      const base = { sessionId: body.sessionId, writerGeneration: body.writerGeneration, coverageId: body.coverageId,
        requestHash: opts.wrongHash ? 'x' : serverPayloadHash(business), readSeq: String(seq), snapshotVersion: '3', readerGeneration: '0' };
      if (body.action === HistoryProtocol.Progress) return { ...base, state: HistoryStatus.Syncing };
      const probing = body.action === HistoryProtocol.Probe;
      if (!probing) checks.push(body);
      if (body.offset === '0') { cursor = 0; differences = 0; serial = seq; }
      if (serial !== seq || String(cursor) !== body.offset || opts.restart) {
        opts.restart = false;
        return { ...base, state: HistoryStatus.Restart };
      }
      const changes = body.objects.flatMap((entry: any) => {
        const key = entry.objectKind + ':' + entry.objectId;
        const item = records.get(key);
        if (entry.representation === 'deleted' || item?.payloadHash === entry.payloadHash) return [];
        return [{ objectKind: entry.objectKind, objectId: entry.objectId,
          projectionRevision: item?.wire ?? '0', reason: item ? 'conflict' : 'missing' }];
      });
      cursor += body.objects.length;
      differences += changes.length;
      const state = probing ? HistoryStatus.Compared : !body.finalPage ? HistoryStatus.Checking
        : differences || body.counts.gapCount !== '0' || body.counts.desktopOnlyCount !== '0' ? HistoryStatus.Partial : HistoryStatus.Verified;
      const nextDigest = serverPayloadHash({ previous: body.baseManifestVersion ?? body.previousDigest, offset: body.offset, objects: body.objects });
      const manifestVersion = opts.wrongManifest ? '9'.repeat(64) : serverPayloadHash({ session: body.sessionId,
        writer: body.writerGeneration, snapshot: '3', seq: String(seq), readerGeneration: '0',
        through: body.sourceThrough, policy: body.policyVersion, counts: body.counts, digest: nextDigest });
      return { ...base, state, manifestVersion, differences: changes, offset: String(cursor), nextDigest };
    }
    if (path === '/sync/live-projections') return publish(body);
    if (path.startsWith('/sync/live-projections/') && method === 'GET') {
      const receipt = receipts.get(path.split('/')[3].split('?')[0]);
      if (receipt) return receipt;
    }
    return fallback(path, method, body);
  });
  const drain = async (count: number) => {
    for (let i = 0; i < count; i++) { await f.live(); await (f.publisher as any).coverageWork; }
  };
  const stats = () => f.publisher.ledger.db.prepare('SELECT * FROM availability_history_checks WHERE local_id=?').get('local') as any;
  const proof = () => JSON.parse(stats().proof || '{}');
  return { ...f, records, receipts, checks, batches, drain, opts, stats, proof };
}

describe('negotiated history coverage', () => {
  it('compares every key, batches only missing projections, reconciles a lost batch, then checks changes only', async () => {
    const f = coverageFixture(120);
    f.opts.loseBatch = true;
    await f.controls();
    await f.drain(215);
    expect(f.stats()).toMatchObject({ pending: 0, gaps: 0, messages: 120, tools: 0 });
    expect(f.proof()).toMatchObject({ state: HistoryStatus.Verified, offset: 120 });
    expect(f.records.size).toBe(120);
    expect(f.receipts.size).toBe(120);
    expect(f.publications().some(body => body.historyGuard === true && !body.historyRepair)).toBe(true);
    expect(f.batches.length).toBeGreaterThan(0);
    for (const batch of f.batches) {
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(HistoryProtocol.MaxBytes);
      expect(batch.publications.every((b: any) => b.expectedProjectionRevision === '0' && b.expectedSnapshotVersion === '3' && b.historyRepair === true)).toBe(true);
    }
    expect(f.checks.map(check => check.offset)).toEqual(['0','32','64','96']);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 6000);
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='updated' WHERE id='m120'").run());
    await f.drain(12);
    expect(f.proof().state).toBe(HistoryStatus.Verified);
    expect(f.checks.at(-1)).toMatchObject({ baseManifestVersion: expect.any(String), objects: [{ objectId: 'm120', sourceObjectRevision: '2' }] });
    const calls = f.checks.length;
    await f.drain(6);
    expect(f.checks).toHaveLength(calls);
  });

  it('starts journaling with the first authorized page and invalidates the scan when its mapping is retired', async () => {
    const f = fixture(80);
    await f.controls();
    const ledger = f.publisher.ledger, state = ledger.session(f.context.scope, 'local')!;
    const backfill = new RemoteHistoryBackfill(ledger);
    const edit = (id: string) => f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content=content||'!' WHERE id=?").run(id));
    const journal = () => f.db.prepare("SELECT COUNT(*) FROM remote_history_changes WHERE session_id='local'").pluck().get();
    // Historical rows predate live versions. The first mutation creates revision 1, the next advances it.
    edit('m1');
    edit('m1');
    expect(journal()).toBe(0);
    backfill.candidates(f.db, state, true);
    const first = f.db.prepare('SELECT change_id FROM remote_history_changes WHERE kind=?').pluck().get(HistoryTracking) as number;
    expect(first).toBeGreaterThan(0);
    edit('m80');
    edit('m80');
    for (let page = 0; page < 10; page++) backfill.candidates(f.db, state, true);
    const revisions = ledger.db.prepare("SELECT object_id,revision FROM availability_history_items WHERE object_id IN ('m1','m80') ORDER BY object_id").all();
    expect(revisions).toEqual([{ object_id: 'm1', revision: 2 }, { object_id: 'm80', revision: 3 }]);
    expect(f.db.prepare("SELECT COUNT(*) FROM remote_history_changes WHERE object_id='m80'").pluck().get()).toBe(1);
    f.db.exec(`CREATE TEMP TABLE old_sync AS SELECT * FROM remote_sync WHERE local_id='local';
      DELETE FROM remote_sync WHERE local_id='local'`);
    const stopped = journal();
    edit('m1');
    expect(journal()).toBe(stopped);
    f.db.exec('INSERT INTO remote_sync SELECT * FROM old_sync');
    for (let page = 0; page < 10; page++) backfill.candidates(f.db, state, true);
    expect(f.db.prepare('SELECT change_id FROM remote_history_changes WHERE kind=?').pluck().get(HistoryTracking)).toBeGreaterThan(first);
    expect(ledger.db.prepare("SELECT revision FROM availability_history_items WHERE object_id='m1'").pluck().get()).toBe(3);
  });

  it('persists a bounded seek through 35,000 sparse, tied and unnumbered rows and resumes after interrupted writes', async () => {
    const f = fixture(0);
    // Simulate a pre-upgrade archive. No live source rows or journal entries exist for these old records.
    const archive = new Database(':memory:');
    cleanup.push(() => archive.close());
    archive.exec(`CREATE TABLE cowork_messages AS SELECT '' AS id,'' AS session_id,'' AS type,
      '' AS content,'' AS metadata,0 AS created_at,0 AS sequence WHERE 0;
      CREATE UNIQUE INDEX message_key ON cowork_messages(id);
      CREATE TABLE remote_sync(local_id TEXT PRIMARY KEY);
      INSERT INTO remote_sync VALUES('local');
      CREATE TABLE remote_live_revisions(session_id TEXT,object_id TEXT,revision INTEGER,deleted INTEGER,PRIMARY KEY(session_id,object_id));
      CREATE TABLE remote_live_tools(session_id TEXT,tool_id TEXT,revision INTEGER,PRIMARY KEY(session_id,tool_id));
      CREATE TABLE remote_live_tool_sources(session_id TEXT,message_id TEXT,tool_id TEXT,PRIMARY KEY(session_id,message_id));
      INSERT INTO remote_live_revisions VALUES('local','removed',9,1);
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<35000)
      INSERT INTO cowork_messages SELECT 'archive'||i,'local','assistant','',NULL,1700000000+(i%11),
        CASE WHEN i%3=0 THEN NULL ELSE i%47 END FROM n;`);
    archive.transaction(() => initializeHistoryDiscovery(archive))();
    await f.controls();
    const state = f.publisher.ledger.session(f.context.scope, 'local')!;
    const db = f.publisher.ledger.db;
    let backfill = new RemoteHistoryBackfill(f.publisher.ledger);
    backfill.candidates(archive, state, true);
    const cursor = () => db.prepare('SELECT * FROM availability_history_scans').get() as { scanned: number; change_id: number };
    const before = cursor();
    db.exec(`CREATE TRIGGER stop_scan BEFORE UPDATE OF change_id ON availability_history_scans
      BEGIN SELECT RAISE(ABORT,'stop before commit'); END;`);
    expect(() => backfill.candidates(archive, state, true)).toThrow('stop before commit');
    expect(cursor()).toEqual(before);
    db.exec('DROP TRIGGER stop_scan');
    const durations: number[] = [];
    for (let page = 0; page < 1120; page++) {
      if (page % 7 === 0) backfill = new RemoteHistoryBackfill(f.publisher.ledger);
      const start = performance.now();
      const candidates = backfill.candidates(archive, state, true);
      durations.push(performance.now() - start);
      expect(candidates.length).toBeLessThanOrEqual(12);
      if (cursor().scanned && cursor().change_id === (archive.prepare('SELECT MAX(change_id) FROM remote_history_changes').pluck().get())) break;
    }
    expect(cursor().scanned).toBe(1);
    const ids = db.prepare('SELECT object_id FROM availability_history_items ORDER BY object_id').pluck().all();
    expect(ids).toEqual(archive.prepare("SELECT id FROM cowork_messages UNION SELECT 'removed' AS id ORDER BY id").pluck().all());
    expect(db.prepare('SELECT pending,deletions FROM availability_history_checks').get()).toEqual({ pending: 35000, deletions: 1 });
    expect(durations.length).toBeLessThanOrEqual(1119);
    if (process.env.LOBSTER_HISTORY_TIMING) {
      const sorted = durations.sort((a, b) => a - b);
      console.info('history scan timings (ms)', { pages: sorted.length, p95: sorted[Math.floor(sorted.length * 0.95)], max: sorted.at(-1) });
    }
  }, 30000);

  it('does not let a single unacknowledged operation hold all older messages behind it', async () => {
    const f = coverageFixture(94);
    await f.controls();
    const send = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (path, method, body) => {
      if (path === '/sync/live-projections' && body.objectId === 'm94') throw new Error('network unavailable');
      return send(path, method, body);
    });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await f.drain(165);
    expect(f.records.has('message:m1')).toBe(true);
    expect(f.records.has('message:m94')).toBe(false);
    expect(f.records.size).toBe(93);
    expect(f.proof().state).not.toBe(HistoryStatus.Verified);
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'm94')).toBe(true);
  });

  it('links a tool result across page boundaries and withholds local-only content and identifiers from the inventory', async () => {
    const f = coverageFixture(105);
    f.store.transaction(() => {
      const edit = f.db.prepare('UPDATE cowork_messages SET type=?,metadata=? WHERE id=?');
      edit.run('tool_use', JSON.stringify({ toolUseId: 'toolPair', toolName: 'Read' }), 'm2');
      edit.run('tool_result', JSON.stringify({ toolCallId: 'toolPair', toolName: 'Read', isFinal: true }), 'm37');
      edit.run('tool_result', JSON.stringify({ toolCallId: 'unsupported:private', toolName: 'private tool' }), 'm3');
    });
    await f.controls();
    await f.drain(210);
    expect(f.records.has('tool:toolPair')).toBe(true);
    expect(f.records.has('message:m3')).toBe(false);
    expect(f.checks.flatMap(c => c.objects).some(i => i.objectId === 'm3')).toBe(false);
    expect(JSON.stringify(f.checks)).not.toContain('private');
    expect(f.stats()).toMatchObject({ pending: 0, tools: 1 });
    expect(f.proof().state).toBe(HistoryStatus.Verified);
  });

  it('preserves a cloud object of unknown origin and isolates the conflict', async () => {
    const f = coverageFixture(70);
    const original = { payloadHash: 'e'.repeat(64), wire: '41' };
    f.records.set('message:m2', original);
    await f.controls();
    await f.drain(153);
    expect(f.records.size).toBe(70);
    expect(f.records.get('message:m2')).toBe(original);
    expect(f.stats()).toMatchObject({ gaps: 1, pending: 0 });
    expect(f.proof().state).toBe(HistoryStatus.Partial);
  });

  it('rechecks only the control sequence when no display keys changed', async () => {
    const f = coverageFixture(3);
    await f.controls();
    await f.drain(12);
    const proof = f.proof();
    expect(proof.state).toBe(HistoryStatus.Verified);
    const session = f.publisher.ledger.session(f.context.scope, 'local')!;
    f.publisher.ledger.saveSession({ ...session, factSeq: String(Number(session.factSeq) + 1) });
    await f.drain(4);
    expect(f.checks.at(-1)).toMatchObject({ objects: [], baseManifestVersion: proof.manifest });
    expect(f.proof().factSeq).not.toBe(proof.factSeq);
    expect(f.receipts.size).toBe(3);
  });

  it('does not accept an in-flight proof if a local edit is waiting in the change journal', async () => {
    const f = coverageFixture(2);
    await f.controls();
    await f.drain(12);
    const ledger = f.publisher.ledger, session = ledger.session(f.context.scope, 'local')!;
    const coverage = new RemoteHistoryCoverage(ledger);
    coverage.refreshVerified(session);
    const pending = coverage.next(f.db, session, { sessionId: session.sessionId, writerGeneration: session.writerGeneration })!;
    const reply = await f.request(HistoryProtocol.Check, 'POST', pending.body);
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='newer' WHERE id='m2'").run());
    expect(pending.accept(reply)).toBeUndefined();
    expect(f.proof().state).not.toBe(HistoryStatus.Verified);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000);
    await f.drain(12);
    expect(f.records.get('message:m2').sourceObjectRevision).toBe('2');
    expect(f.proof().state).toBe(HistoryStatus.Verified);
  });

  it('keeps serving other IDs when the same unknown outcome is due on every single visit', async () => {
    const f = coverageFixture(68);
    await f.controls();
    const original = f.request.getMockImplementation()!;
    const clock = vi.spyOn(Date, 'now');
    let now = Date.now();
    f.request.mockImplementation(async (path, method, body) => {
      if (path === '/sync/live-projections' && body.objectId === 'm68') throw new Error('unreachable');
      return original(path, method, body);
    });
    for (let i = 0; i < 22; i++) {
      now += 90000;
      clock.mockReturnValue(now);
      await f.drain(1);
    }
    expect(f.records.size).toBeGreaterThan(1);
    expect(f.publisher.ledger.hasPendingObject(f.context.scope, 'local', 'message', 'm68')).toBe(true);
    expect(f.proof().state).not.toBe(HistoryStatus.Verified);
  });

  it('discards late proof after manual retry and retires the queue on a proved deletion', async () => {
    const f = coverageFixture(2);
    await f.controls();
    await f.drain(8);
    const ledger = f.publisher.ledger, session = ledger.session(f.context.scope, 'local')!;
    const backfill = new RemoteHistoryBackfill(ledger);
    const coverage = new RemoteHistoryCoverage(ledger);
    expect(backfill.retry(session)).toBe(true);
    const pending = coverage.next(f.db, session, { sessionId: session.sessionId, writerGeneration: session.writerGeneration })!;
    const reply = await f.request(HistoryProtocol.Check, 'POST', pending.body);
    backfill.retry(session);
    expect(pending.accept(reply)).toBeUndefined();
    expect(f.stats().proof).toBeNull();
    expect(ledger.retireDeletedSession(f.context.scope, 'local')).toBe(true);
    expect(f.stats()).toBeUndefined();
    expect(backfill.nextSession(f.context.scope)).toBeUndefined();
    expect(ledger.hasSession(f.context.scope, 'local')).toBe(true);
    expect(ledger.retireDeletedSession(f.context.scope, 'local')).toBe(false);
  });

  it('leaves a sealed operation intact when an edit happens while its result is being queried', async () => {
    const f = coverageFixture(1);
    await f.controls();
    const original = f.request.getMockImplementation()!;
    let attempted = 0, lookups = 0;
    f.request.mockImplementation(async (path, method, body) => {
      if (path === '/sync/live-projections') {
        attempted++;
        throw new Error('outcome unknown');
      }
      if (method === 'GET' && path.startsWith('/sync/live-projections/')) {
        lookups++;
        f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content='replaced' WHERE id='m1'").run());
        throw Object.assign(new Error('no receipt yet'), { httpStatus: 404 });
      }
      return original(path, method, body);
    });
    await f.drain(1);
    const initial = f.publisher.ledger.pending(f.context.scope, 'live', 'local');
    expect(initial).toHaveLength(1);
    expect(initial[0].body.expectedProjectionRevision).toBe('0');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
    await f.drain(1);
    expect(attempted).toBe(1);
    expect(lookups).toBe(1);
    expect(f.publisher.ledger.pending(f.context.scope, 'live', 'local')).toEqual(initial);
    expect(f.proof().state).not.toBe(HistoryStatus.Verified);
  });

  it('honors batch rate limits for pending operations without suspending new interactions', async () => {
    const f = coverageFixture(80);
    await f.controls();
    const original = f.request.getMockImplementation()!;
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    let limited = false;
    const pending = new Set<string>();
    f.request.mockImplementation(async (path, method, body) => {
      if (path === HistoryProtocol.Batch && !limited) {
        for (const entry of body.publications) pending.add(entry.publicationId);
        limited = true;
        throw Object.assign(new Error('slow down'), { httpStatus: 429, data: { retryAfterMs: 90000 } });
      }
      return original(path, method, body);
    });
    for (let i = 0; i < 115 && !limited; i++) await f.drain(1);
    expect(limited).toBe(true);
    const mark = f.request.mock.calls.length;
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES('new','local','assistant','active','{}',5000,81)").run());
    clock.mockReturnValue(now + 60000);
    await f.drain(9);
    expect(f.records.has('message:new')).toBe(true);
    expect(f.request.mock.calls.slice(mark).some(([path,,body]) => path === HistoryProtocol.Batch || path === HistoryProtocol.Check
      || pending.has(body?.publicationId) || [...pending].some(id => path.includes(id)))).toBe(false);
    clock.mockReturnValue(now + 100000);
    await f.drain(125);
    expect(f.records.size).toBe(81);
    expect(f.proof().state).toBe(HistoryStatus.Verified);
  }, 30000);

  it('audits missing history without historical writes during rollout and resumes when enabled', async () => {
    const f = coverageFixture(72);
    f.context.recoveryCapabilities = [HistoryProtocol.Capability, HistoryProtocol.RepairPaused];
    await f.controls();
    await f.drain(120);
    expect(f.batches).toHaveLength(0);
    expect(f.records.size).toBe(64);
    expect(f.stats().gaps).toBe(8);
    expect(f.proof().state).toBe(HistoryStatus.Partial);
    f.context.recoveryCapabilities = [HistoryProtocol.Capability];
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000);
    await f.drain(72);
    expect(f.records.size).toBe(72);
    expect(f.receipts.size).toBe(72);
    expect(f.stats().gaps).toBe(0);
    expect(f.proof().state).toBe(HistoryStatus.Verified);
  }, 30000);

  it('invalidates a large inventory immediately and resumes bounded cleanup after a mode change', async () => {
    const f = fixture(0);
    await f.controls();
    const ledger = f.publisher.ledger, db = ledger.db;
    const state = ledger.session(f.context.scope, 'local')!;
    const backfill = new RemoteHistoryBackfill(ledger);
    backfill.candidates(f.db, state, true);
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<513)
      INSERT INTO availability_history_items(scope,local_id,kind,object_id,revision,outcome)
      SELECT ?,'local','message','old'||i,1,'gap' FROM n`).run(state.scope);
    const proof = new RemoteHistoryCoverage(ledger);
    const identity = { sessionId: state.sessionId, writerGeneration: state.writerGeneration };
    expect(proof.next(f.db, state, identity)).not.toBeNull();
    for (const remaining of [385, 257, 129, 1]) {
      const resumed = new RemoteHistoryBackfill(ledger);
      expect(resumed.candidates(f.db, state, true, true)).toEqual([]);
      expect(db.prepare('SELECT COUNT(*) FROM availability_history_items').pluck().get()).toBe(remaining);
      expect(db.prepare('SELECT proof FROM availability_history_checks').pluck().get()).toBeNull();
      expect(proof.next(f.db, state, identity)).toBeNull();
      const key = db.prepare('SELECT object_id FROM availability_history_items LIMIT 1').pluck().get() as string;
      expect(resumed.owns(state, { kind: 'message', object_id: key, revision: 1, position: 0 })).toBe(false);
    }
    expect(backfill.candidates(f.db, state, true, true)).toEqual([]);
    expect(proof.next(f.db, state, identity)?.body.counts).toMatchObject({ messages: '0', gapCount: '0' });
  });

  it('recomputes missing hashes on capability upgrade without republishing equivalent content', async () => {
    const f = coverageFixture(3);
    f.context.recoveryCapabilities = [];
    await f.controls();
    await f.drain(6);
    expect(f.receipts.size).toBe(3);
    const db = f.publisher.ledger.db;
    db.exec("UPDATE availability_objects SET result=json_remove(result,'$.payloadHash')");
    await f.drain(4);
    expect(f.stats().gaps).toBe(3);
    expect(f.checks).toHaveLength(0);
    f.context.recoveryCapabilities = [HistoryProtocol.Capability];
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
    await f.drain(12);
    expect(f.stats().gaps).toBe(0);
    expect(f.receipts.size).toBe(3);
    expect(f.proof().state).toBe(HistoryStatus.Verified);
  });

  it('agrees with the server manifest vector for the active display and source boundary', async () => {
    const f = fixture(0);
    await f.controls();
    const ledger = f.publisher.ledger;
    const state = { ...ledger.session(f.context.scope, 'local')!, sessionId: 'session', writerGeneration: 'writer' };
    const blocks = [{ type: 'text', text: 'public' }];
    const hash = serverPayloadHash({ messageId: 'message', ordinal: '1', runId: null, commandId: null,
      role: 'assistant', status: 'complete', createdAt: '2026-09-08T08:00:00Z', contentState: 'complete',
      preview: 'preview', originalContentBytes: String(Buffer.byteLength(JSON.stringify(blocks))), blocks });
    expect(hash).toBe('85d7da19626612add3ddad5b85cdb4c6b8e89b08edd30e9afa58ff2cd143807c');
    f.db.prepare("INSERT INTO remote_history_changes VALUES(1234,'local',?,'')").run(HistoryTracking);
    new RemoteHistoryBackfill(ledger).candidates(f.db, state, true);
    ledger.db.prepare(`INSERT INTO availability_history_items(scope,local_id,kind,object_id,revision,outcome,payload_hash)
      VALUES(?,'local','message','message',7,'complete',?)`).run(state.scope, hash);
    const identity = { sessionId: state.sessionId, writerGeneration: state.writerGeneration };
    const page = new RemoteHistoryCoverage(ledger).next(f.db, state, identity)!;
    const accepted = page.accept({ ...identity, coverageId: page.body.coverageId, requestHash: serverPayloadHash(page.body),
      snapshotVersion: '3', readSeq: '200', readerGeneration: '0', state: HistoryStatus.Verified, differences: [], offset: '1',
      nextDigest: '45c8d69f6d99eec32cbb07899113008da06e2b4d1fe10f40bab606ef20dd33a0',
      manifestVersion: '6e2f1d5f9ce38f3ba0cb2539136d45d8d874760a6be5058023b625779774cdc0' });
    expect(accepted?.map(item => item.object_id)).toEqual(['message']);
  });

  it('binds a final proof to its counts, snapshot, reader generation and exact page digest', async () => {
    const f = coverageFixture(3);
    await f.controls();
    f.opts.wrongManifest = true;
    await f.drain(10);
    expect(f.proof().state).not.toBe(HistoryStatus.Verified);
    f.opts.wrongManifest = false;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
    await f.drain(5);
    expect(f.proof()).toMatchObject({ state: HistoryStatus.Verified, snapshot: '3', readerGeneration: '0' });
    expect(f.receipts.size).toBe(3);
  });

  it('never promotes a mismatched receipt and restarts on a replaced baseline', async () => {
    const f = coverageFixture(1);
    await f.controls();
    f.opts.wrongHash = true;
    await f.drain(4);
    expect(f.proof().state).not.toBe(HistoryStatus.Verified);
    f.opts.wrongHash = false;
    f.opts.restart = true;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000);
    await f.drain(10);
    expect(f.proof().state).toBe(HistoryStatus.Verified);
    expect(f.checks.length).toBeGreaterThanOrEqual(2);
  });
});

describe('history catch-up through the active writer', () => {
  it.each([true, false])('covers the entire conversation with task credits %s', async credits => {
    const f = fixture(120, credits);
    await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    expect(f.publisher.legacyHistoryAllowed('local')).toBe(false);
    await f.drain(175);
    const sent = f.publications();
    expect(sent).toHaveLength(120);
    expect(sent.map(p => p.objectId).sort()).toEqual(
      (f.db.prepare('SELECT id FROM cowork_messages ORDER BY id').all() as { id: string }[]).map(r => r.id),
    );
    for (const body of sent) {
      const index = body.objectId.slice(1);
      expect(body.payload.displayOrdinal).toBe(index);
      expect(body.payload.blocks).toContainEqual(expect.objectContaining({ text: 'Text ' + index }));
    }
    expect(availabilitySourceHealth(f.store, f.context.scope, 'local').pending).toBe(0);
    expect(f.store.sync('local')).toMatchObject({ source_seq: 0, ack_seq: 0 });
  });

  it('delivers old edits and backdated inserts after the first traversal without resending healthy objects', async () => {
    const f = fixture(70);
    await f.controls();
    await f.drain(100);
    // Simulate the old v3 ledger before payload hashes were retained.
    f.publisher.ledger.db.prepare("UPDATE availability_objects SET result=json_remove(result,'$.payloadHash') WHERE object_id='message:m2'").run();
    const start = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(start + 5000);
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content='corrected' WHERE id='m2'").run();
      f.db.prepare("INSERT INTO cowork_messages VALUES('late','local','assistant','Late','{}',1001,1)").run();
    });
    f.request.mockClear();
    await f.drain(30);
    expect(f.publications().map(b => b.objectId).sort()).toEqual(['late', 'm2']);
    expect(f.publications().every(body => !body.historyGuard && !body.historyRepair)).toBe(true);
    expect(f.publications().find(b => b.objectId === 'm2')).toMatchObject({
      sourceObjectRevision: '2', expectedProjectionRevision: '900', payload: { blocks: [expect.objectContaining({ text: 'corrected' })] },
    });
  });

  it('never uses an unbound, rejected or newer receipt as the precondition of an edit', async () => {
    const f = fixture(1);
    await f.controls();
    await f.drain(8);
    const session = f.publisher.ledger.session(f.context.scope, 'local')!;
    const ack = f.publisher.ledger.object(f.context.scope, 'local', 'message:m1')!;
    const item = { kind: 'message' as const, object_id: 'm1', revision: 2 };
    expect(priorProjectionRevision(session, item, ack)).toBe('900');
    expect(priorProjectionRevision(session, { ...item, revision: 1 }, ack)).toBe('0');
    for (const patch of [{ writerGeneration: 'other' }, { sessionId: 'other' }, { objectKind: 'tool' }, { objectId: 'm2' },
      { sourceObjectRevision: '3' }, { state: 'superseded', reason: 'OBJECT_DELETED' }, { state: 'rejected' }, { projectionRevision: '-1' }]) {
      expect(priorProjectionRevision(session, item, { ...ack, result: { ...ack.result, ...patch } })).toBe('0');
    }
  });

  it('rotates every queued session across restarts and appends new arrivals behind older waiters', async () => {
    const f = fixture(0);
    await f.controls();
    const ledger = f.publisher.ledger, scope = f.context.scope;
    const session = ledger.session(scope, 'local')!;
    const waiting = Array.from({ length: 65 }, (_, i) => 'old' + String(i).padStart(2, '0'));
    for (const id of waiting) ledger.saveSession({ ...session, localId: id });
    const visits = new Map<string, number[]>();
    for (let i = 0; i < 66 * 4; i++) {
      const backfill = new RemoteHistoryBackfill(ledger);
      const localId = backfill.nextSession(scope)!;
      const seen = visits.get(localId) ?? [];
      seen.push(backfill.turn({ ...session, localId }));
      visits.set(localId, seen);
    }
    expect([...visits.keys()].sort()).toEqual(['local', ...waiting]);
    for (const sequence of visits.values()) expect(sequence).toEqual([0, 1, 2, 3]);
    const current = new RemoteHistoryBackfill(ledger);
    const start = current.nextSession(scope);
    for (let i = 0; i < 66; i++) {
      ledger.saveSession({ ...session, localId: 'new' + i });
      const id = current.nextSession(scope)!;
      if (i < 65) expect(id.startsWith('new')).toBe(false);
      else expect(id).toBe(start);
    }
  });

  it('makes progress on the second page even with a continuously moving hot tail', async () => {
    const f = fixture(66, true);
    f.store.transaction(() => {
      for (let i = 1; i <= 32; i++) {
        const id = 'task' + i;
        f.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,1,?,'idle',NULL,NULL)").run(id, id, 1000 + i);
        f.store.associateHistorical(id, f.owner, Date.now(), OWNERSHIP_BATCH_SOURCE);
      }
    });
    for (let i = 0; i < 4; i++) await f.controls();
    expect(f.publisher.controlReady('local')).toBe(true);
    const recovery = vi.spyOn((f.publisher as any).liveRecovery, 'candidates');
    for (let i = 1; i <= 190; i++) {
      f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES(?,'task32','assistant','New','{}',?,?)").run('n' + i, 2000 + i, i));
      await f.live();
      if (f.publications().length === 66) break;
    }
    expect(recovery.mock.calls.some(call => call.at(-1) === 'local')).toBe(true);
    expect(new Set(f.publications().map(p => p.objectId)).size).toBe(66);
  }, 30000);

  it('never queues availability_tool_refresh or publishes historical tools while audit-only repair is paused', async () => {
    const f = coverageFixture(70);
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET type='tool_use',content='',metadata=? WHERE id='m1'")
        .run(JSON.stringify({ toolUseId: 'call_old_history', toolName: 'Bash' }));
      f.db.prepare("UPDATE cowork_messages SET type='tool_result',content='ok',metadata=? WHERE id='m2'")
        .run(JSON.stringify({ toolUseId: 'call_old_history', isFinal: true }));
    });
    f.context.recoveryCapabilities = [HistoryProtocol.Capability, HistoryProtocol.RepairPaused];
    await f.controls();
    await f.drain(120);
    expect(f.batches).toHaveLength(0);
    expect(f.publications().some(item => item.objectKind === 'tool' && item.objectId === 'call_old_history')).toBe(false);
    expect(f.publisher.ledger.db.prepare('SELECT count(*) AS n FROM availability_tool_refresh').get()).toEqual({ n: 0 });
    expect(f.db.prepare("SELECT tool_id FROM remote_live_tool_sources WHERE message_id='m1'").get()).toEqual({ tool_id: 'call_old_history' });
  }, 30000);
});
