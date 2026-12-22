import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RemoteDeletion } from '../../shared/remote/deletions';
import { AvailabilityDeletion } from './remoteAvailabilityDeletion';
import * as health from './remoteAvailabilityHealth';
import { type AvailabilityContext, RemoteAvailabilityPublisher } from './remoteAvailabilityPublisher';
import { AvailabilityTurn } from './remoteAvailabilityScheduling';
import { ReplyModelDisplayVersion } from './remoteAvailabilityStore';
import { HistoryProtocol } from './remoteHistoryProtocol';
import { RemoteStore } from './remoteStore';

vi.mock('./remoteLogSink', () => ({ enqueueRemoteLog: vi.fn() }));
vi.mock('./remoteTelemetry', () => ({ captureRemoteTelemetry: () => ({ emit: vi.fn() }), remoteTelemetryEvent: vi.fn() }));

const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(dispose => dispose()); vi.restoreAllMocks(); });

function fixture(messageCount = 17, sessionCount = 1) {
  const db = new Database(':memory:'); cleanup.push(() => db.close());
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  store.setWake(() => {}); cleanup.push(() => store.history.close());
  const owner = { userId: '1', scopeKey: 'personal' };
  let context: AvailabilityContext = { scope: 'target:1:personal:desktop', owner, deviceId: 'desktop', generation: '1', supported: true };
  let admitted = true;
  const request = vi.fn(async () => { throw new Error('An acknowledged scan must not send HTTP'); });
  const admission = vi.fn(() => admitted);
  const publisher = new RemoteAvailabilityPublisher({ store, context: () => context, admitted: admission, request });
  cleanup.push(() => publisher.dispose());
  const initialContext = context;
  for (let session = 0; session < sessionCount; session++) {
    const localId = `local-${session}`;
    store.transaction(() => {
      db.prepare('INSERT INTO cowork_sessions VALUES(?,?,1,1,?,NULL,NULL)').run(localId, 'Task', 'idle');
      store.assignNew(localId, owner, 'local_create');
      const insert = db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,2,?)');
      for (let index = 0; index < messageCount; index++) insert.run(`message-${session}-${index}`, localId, 'assistant', 'Hello', '{}', index + 1);
    });
    const sessionId = store.sync(localId)!.session_id;
    store.bindRemote(localId, sessionId, 'desktop');
    publisher.ledger.saveSession({ scope: context.scope, localId, sessionId, writerGeneration: 'writer', controlEpoch: 'epoch',
      phase: 'active', operationId: 'operation', pendingCommandIds: [], pendingRunIds: [], controlRevision: '1', factSeq: '0', records: {} });
    const insert = publisher.ledger.db.prepare('INSERT INTO availability_objects VALUES(?,?,?,?,?)');
    for (let index = 0; index < messageCount; index++) insert.run(context.scope, localId, `message:message-${session}-${index}`, '1',
      JSON.stringify({ state: 'accepted', representation: 'complete', replyModelDisplayVersion: ReplyModelDisplayVersion }));
  }
  const recorded = vi.spyOn(health, 'recordAvailabilityObjectHealth');
  const live = (): Promise<void> => (publisher as any).live(initialContext);
  return { db, store, publisher, request, recorded, live, admission, context: initialContext,
    setContext: (value: AvailabilityContext) => { context = value; }, setAdmitted: (value: boolean) => { admitted = value; } };
}

describe('availability session admission', () => {
  it('revisits the first page after a write between pages before allowing the whole publisher to idle', async () => {
    vi.useFakeTimers();
    const f = fixture(0, 33);
    try {
      f.context.recoveryCapabilities = [HistoryProtocol.RepairPaused];
      f.setAdmitted(false);
      f.publisher.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(f.admission).toHaveBeenCalledTimes(32 * 3);
      f.db.prepare("UPDATE remote_session_revisions SET revision=revision+1 WHERE session_id='local-0'").run();
      await vi.advanceTimersByTimeAsync(1000);
      const lastPage = f.admission.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.admission.mock.calls.length - lastPage).toBe(32 * 3);
      await vi.advanceTimersByTimeAsync(1000);
      f.admission.mockClear();
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.admission).not.toHaveBeenCalled();
      expect(f.request).not.toHaveBeenCalled();
    } finally {
      f.publisher.stop();
      vi.useRealTimers();
    }
  });

  it('charges the shared SQL page before any lane starts admission and only reads it once', async () => {
    const f = fixture(0, 3);
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const internal = f.publisher as any;
    const store = f.store;
    const page = store.controlBindings.bind(store);
    const reads = vi.spyOn(store, 'controlBindings').mockImplementation((...args) => {
      clock += 9;
      return page(...args);
    });
    const budget = new AvailabilityTurn();
    const firstYield = new Promise<number>(resolve => setImmediate(() => resolve(f.admission.mock.calls.length)));
    const work = [internal.controls(f.context, budget), internal.live(f.context, budget), internal.history(f.context, budget)];
    expect(await firstYield).toBe(0);
    await Promise.all(work);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(f.admission).toHaveBeenCalledTimes(9);
  });

  it('counts excluded sessions against one budget even when all three lanes are ready', async () => {
    const f = fixture(0, 6);
    vi.spyOn(performance, 'now').mockReturnValue(0);
    f.setAdmitted(false);
    const internal = f.publisher as any, budget = new AvailabilityTurn();
    const firstYield = new Promise<number>(resolve => setImmediate(() => resolve(f.admission.mock.calls.length)));
    const work = [internal.controls(f.context, budget), internal.live(f.context, budget), internal.history(f.context, budget)];
    expect(await firstYield).toBe(8);
    await Promise.all(work);
    expect(f.admission).toHaveBeenCalledTimes(18);
  });

  it.each(['controls', 'live', 'history'] as const)('skips a session frozen mid-scan in %s and revisits it after migration', async method => {
    const f = fixture(0, 2);
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    f.admission.mockImplementationOnce(() => {
      clock += 9;
      return false;
    });
    const freeze = f.db.prepare("UPDATE remote_sync SET migration_frozen=? WHERE local_id='local-1'");
    const session = vi.spyOn(f.publisher.ledger, 'session');
    const scan = () => (f.publisher as any)[method](f.context);
    const change = new Promise<void>(resolve => setImmediate(() => {
      freeze.run(1);
      resolve();
    }));
    await scan();
    await change;
    expect(session).not.toHaveBeenCalledWith(f.context.scope, 'local-1');
    expect(f.request).not.toHaveBeenCalled();

    freeze.run(0);
    await scan();
    expect(session).toHaveBeenCalledWith(f.context.scope, 'local-1');
  });

  it.each(['controls', 'live', 'history'] as const)('yields during %s even if every session is excluded', async method => {
    const f = fixture(0, 17);
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    f.admission.mockImplementation(() => {
      clock += 9;
      return false;
    });
    const firstYield = new Promise<number>(resolve => setImmediate(() => resolve(f.admission.mock.calls.length)));
    await (f.publisher as any)[method](f.context);
    expect(await firstYield).toBe(1);
    expect(f.admission).toHaveBeenCalledTimes(17);
    expect(f.request).not.toHaveBeenCalled();
  });
});

describe('availability live scan cooperative turns', () => {
  it('retains clean multi-page tails past a slow rotation, catches edits and bounds fallback age', async () => {
    const f = fixture(2, 65);
    f.context.recoveryCapabilities = [HistoryProtocol.RepairPaused];
    const now = Date.now();
    const time = vi.spyOn(Date, 'now').mockReturnValue(now);
    const rotate = async (): Promise<void> => {
      for (let i = 0; i < 3; i++) await f.live();
    };
    await rotate();
    expect(f.recorded).toHaveBeenCalledTimes(130);
    f.recorded.mockClear();
    time.mockReturnValue(now + 15_000);
    await rotate();
    expect(f.recorded).not.toHaveBeenCalled();
    f.store.markFilesDirty('local-42');
    await rotate();
    expect(f.recorded.mock.calls.map(call => call[2])).toEqual(['local-42', 'local-42']);
    f.recorded.mockClear();
    time.mockReturnValue(now + 90_000);
    await rotate();
    expect(f.recorded).toHaveBeenCalledTimes(130);
    expect(f.request).not.toHaveBeenCalled();
  });

  it('coalesces the initial display writes without keeping a transaction open across yields', async () => {
    const f = fixture(64);
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const commits: number[] = [];
    f.db.exec(`CREATE TABLE IF NOT EXISTS remote_availability_health_acks(
      scope TEXT, session_id TEXT, object_key TEXT, revision INTEGER, representation TEXT,
      PRIMARY KEY(scope,session_id,object_key))`);
    const count = f.db.prepare('SELECT COUNT(*) FROM remote_availability_health_acks').pluck();
    const transaction = f.db.transaction.bind(f.db);
    const observe = vi.spyOn(f.db, 'transaction');
    observe.mockImplementation(fn => transaction((...args: unknown[]) => {
      const before = Number(count.get());
      const result = fn(...args);
      const writes = Number(count.get()) - before;
      if (writes) commits.push(writes);
      return result;
    }));
    const checkpoint = new Promise<void>(resolve => setImmediate(() => {
      expect(f.db.inTransaction).toBe(false);
      resolve();
    }));
    await f.live();
    await checkpoint;
    expect(commits.length).toBeLessThan(12);
    expect(Math.max(...commits)).toBeLessThanOrEqual(8);
    expect(count.get()).toBe(64);
    commits.length = 0;
    await f.live();
    expect(commits).toEqual([]);
  });

  it('rechecks only the changed tail across twelve busy sessions and periodically verifies the rest', async () => {
    const f = fixture(64, 12);
    f.context.recoveryCapabilities = [HistoryProtocol.RepairPaused];
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    await f.live();
    expect(f.recorded).toHaveBeenCalledTimes(768);
    f.recorded.mockClear();
    for (let i = 0; i < 8; i++) await f.live();
    expect(f.recorded).not.toHaveBeenCalled();
    f.store.markFilesDirty('local-6');
    await f.live();
    expect(f.recorded).toHaveBeenCalledTimes(64);
    expect(f.recorded.mock.calls.every(call => call[2] === 'local-6')).toBe(true);
    f.recorded.mockClear();
    vi.mocked(Date.now).mockReturnValue(now + 10_001);
    await f.live();
    expect(f.recorded).toHaveBeenCalledTimes(768);
    expect(f.request).not.toHaveBeenCalled();
  });

  it('lets an event-loop callback run after eight objects and visits every unchanged ACK exactly once', async () => {
    const f = fixture(); vi.spyOn(performance, 'now').mockReturnValue(0);
    let atYield = 0;
    const echo = new Promise<void>(resolve => setImmediate(() => { atYield = f.recorded.mock.calls.length; resolve(); }));
    await f.live(); await echo;
    expect(atYield).toBe(8);
    expect(f.recorded).toHaveBeenCalledTimes(17);
    expect(new Set(f.recorded.mock.calls.map(call => call[3])).size).toBe(17);
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.db.prepare('SELECT COUNT(*) AS count FROM availability_objects').get()).toEqual({ count: 17 });
  });

  it('yields while scanning deferred requests without altering their sealed bytes or retry state', async () => {
    const f = fixture(0); vi.spyOn(performance, 'now').mockReturnValue(0);
    const state = f.publisher.ledger.session(f.context.scope, 'local-0')!;
    const internal = f.publisher as any, retryAt = Date.now() + 60000;
    for (let index = 0; index < 17; index++) {
      const key = `retry-${String(index).padStart(2, '0')}`;
      f.publisher.ledger.saveRequest({ key, scope: f.context.scope, localId: 'local-0', lane: 'live', method: 'POST',
        pathname: '/sync/live-projections', version: 3, lookup: null, lookupVersion: 3, createdAt: Date.now(), attempted: true,
        body: { publicationId: key, objectId: `message-${index}`, objectKind: 'message', sessionId: state.sessionId,
          owner: f.context.owner, deviceId: f.context.deviceId, writerGeneration: state.writerGeneration } });
      internal.failures.set(key, { count: 1, retryAt });
    }
    const read = (): unknown[] => f.publisher.ledger.db.prepare('SELECT key,body,request_hash FROM availability_requests ORDER BY key').all();
    const before = read(), eligible = vi.spyOn(internal, 'eligible');
    const visited = (): number => eligible.mock.calls.filter(([key]) => String(key).startsWith('retry-')).length;
    let atYield = 0;
    const echo = new Promise<void>(resolve => setImmediate(() => { atYield = visited(); resolve(); }));
    await f.live(); await echo;
    expect(atYield).toBe(8); expect(visited()).toBe(17); expect(read()).toEqual(before);
    for (let index = 0; index < 17; index++) expect(internal.failures.get(`retry-${String(index).padStart(2, '0')}`)).toEqual({ count: 1, retryAt });
    expect(f.request).not.toHaveBeenCalled();
  });

  it('yields on the time budget before the object-count budget', async () => {
    const f = fixture(3); let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    // Keep the real display write; simulate elapsed time without blocking the parent thread.
    f.recorded.mockRestore();
    const write = health.recordAvailabilityObjectHealth;
    const recorded = vi.spyOn(health, 'recordAvailabilityObjectHealth').mockImplementation((...args) => { write(...args); clock += 9; });
    let atYield = 0;
    const echo = new Promise<void>(resolve => setImmediate(() => { atYield = recorded.mock.calls.length; resolve(); }));
    await f.live(); await echo;
    expect(atYield).toBe(1); expect(recorded).toHaveBeenCalledTimes(3); expect(f.request).not.toHaveBeenCalled();
  });

  it('checks the time budget before scanning another session even when every session has no objects', async () => {
    const f = fixture(0, 17); let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const read = f.publisher.ledger.scanPending.bind(f.publisher.ledger);
    const scanned = vi.spyOn(f.publisher.ledger, 'scanPending').mockImplementation((...args) => { const result = read(...args); clock += 9; return result; });
    let atYield = 0;
    const echo = new Promise<void>(resolve => setImmediate(() => { atYield = scanned.mock.calls.length; resolve(); }));
    await f.live(); await echo;
    expect(atYield).toBe(1); expect(scanned).toHaveBeenCalledTimes(17);
    expect(new Set(scanned.mock.calls.map(call => call[2])).size).toBe(17);
    expect(f.request).not.toHaveBeenCalled();
  });

  it('revalidates later sessions from the original candidate page after an earlier session yielded', async () => {
    const f = fixture(9, 2); vi.spyOn(performance, 'now').mockReturnValue(0);
    const mutate = new Promise<void>(resolve => setImmediate(() => {
      f.db.prepare("UPDATE cowork_session_ownership SET owner_user_id='other' WHERE session_id='local-1'").run();
      resolve();
    }));
    await f.live(); await mutate;
    expect(f.recorded).toHaveBeenCalledTimes(9);
    expect(f.recorded.mock.calls.every(call => call[2] === 'local-0')).toBe(true);
    expect(f.request).not.toHaveBeenCalled();
    expect(f.publisher.ledger.db.prepare('SELECT COUNT(*) AS count FROM availability_objects').get()).toEqual({ count: 18 });
  });

  it.each(['context', 'restart', 'admission', 'deletion', 'closed', 'owner', 'binding', 'writer'] as const)(
    'rechecks %s after yielding and leaves the remaining ACKs untouched', async change => {
      const f = fixture(); vi.spyOn(performance, 'now').mockReturnValue(0);
      const mutate = new Promise<void>(resolve => setImmediate(() => {
        if (change === 'context') f.setContext({ ...f.context, scope: 'other-target:1:personal:desktop' });
        if (change === 'restart') { f.publisher.stop(); f.publisher.start(); }
        if (change === 'admission') f.setAdmitted(false);
        if (change === 'deletion') f.store.put(`${AvailabilityDeletion.Prefix}local-0`, { deletedAt: Date.now() });
        if (change === 'closed') f.store.put(`${RemoteDeletion.Closed}local-0`, true);
        if (change === 'owner') f.db.prepare("UPDATE cowork_session_ownership SET owner_user_id='other' WHERE session_id='local-0'").run();
        if (change === 'binding') f.db.prepare("UPDATE remote_sync SET sync_environment='other-environment' WHERE local_id='local-0'").run();
        if (change === 'writer') {
          const state = f.publisher.ledger.session(f.context.scope, 'local-0')!;
          f.publisher.ledger.saveSession({ ...state, writerGeneration: 'next-writer' });
        }
        resolve();
      }));
      await f.live(); await mutate;
      expect(f.recorded).toHaveBeenCalledTimes(8); expect(f.request).not.toHaveBeenCalled();
      expect(f.publisher.ledger.db.prepare('SELECT COUNT(*) AS count FROM availability_objects').get()).toEqual({ count: 17 });
    },
  );
});
