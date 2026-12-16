import { describe, expect, test, vi } from 'vitest';

import { RemoteRead, type RemoteReadEvent, RemoteRunStatus } from '../../shared/remote/constants';
import { RemoteSessionReads } from './remoteSessionReads';
import type { RemoteRun, SyncRow } from './remoteStore';

function setup() {
  const values = new Map<string, unknown>();
  const events: RemoteReadEvent[] = [];
  const run = { runId: 'one', status: RemoteRunStatus.Succeeded } as RemoteRun;
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => ({ accepted: true }));
  const deps = {
    store: {
      sync: (id: string) => id === 'local' ? { session_id: 'remote', device_id: 'desktop' } as SyncRow : null,
      localSessionId: (id: string) => id === 'remote' ? 'local' : null,
      run: () => run,
      put: (key: string, value: unknown) => { values.set(key, value); },
      get: <T>(key: string) => (values.get(key) ?? null) as T | null,
    },
    allowed: () => true, online: (_deviceId: string, _recovering: boolean) => true,
    send: (event: RemoteReadEvent) => { events.push(event); }, post,
  };
  const reads = new RemoteSessionReads(deps);
  const display = (token: string) => reads.handle({ kind: RemoteRead.Displayed, token, sessionId: 'local', runId: 'one' });
  const connect = (authorized: unknown = true) => {
    reads.connect('scope', 'desktop', authorized);
    return events.at(-1)?.token ?? '';
  };
  return { reads, events, run, post, connect, display, deps };
}

describe('remote completed session receipts', () => {
  test('old servers, no authorized mobile and revocation suppress network requests', () => {
    const { reads, events, connect, display, post } = setup();
    reads.connect('scope', 'desktop', undefined);
    display('');
    connect(false);
    display('');
    expect(events).toEqual([]);
    const token = connect();
    connect(false);
    display(token);
    reads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local'] });
    expect(post).not.toHaveBeenCalled();
  });

  test('filters device, run and ownership before clearing a completion', () => {
    const { reads, events, connect, deps } = setup();
    const token = connect();
    reads.receive('desktop', 'remote', 'old');
    reads.receive('other', 'remote', 'one');
    deps.allowed = () => false;
    reads.receive('desktop', 'remote', 'one');
    expect(events).toHaveLength(1);
    deps.allowed = () => true;
    reads.receive('desktop', 'remote', 'one');
    expect(events.at(-1)).toEqual({ kind: RemoteRead.Applied, token, sessionId: 'local', runId: 'one' });
  });

  test('reconnect queries only mapped completions and rechecks the run after await', async () => {
    const { reads, connect, post, run, events } = setup();
    const token = connect();
    post.mockResolvedValue({ items: [{ sessionId: 'remote', runId: 'one' }] });
    reads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local', 'unknown'] });
    expect(post).toHaveBeenCalledWith(RemoteRead.QueryPath, { sessionIds: ['remote'] });
    run.runId = 'two';
    await Promise.resolve();
    expect(events).toHaveLength(1);
    run.runId = 'one';
    reads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local'] });
    await Promise.resolve();
    expect(events.at(-1)?.kind).toBe(RemoteRead.Applied);
  });

  test('offline displays retry only in their original account and target', async () => {
    const { reads, display, connect, deps, post } = setup();
    deps.online = () => false;
    display(connect());
    expect(post).not.toHaveBeenCalled();
    deps.online = () => true;
    reads.connect('another', 'desktop', true);
    expect(post).not.toHaveBeenCalled();
    connect();
    await Promise.resolve();
    expect(post).toHaveBeenCalledWith('/sessions/remote/read', { runId: 'one' });
    connect();
    expect(post).toHaveBeenCalledTimes(1);
    reads.reset();
  });

  test('waits for the matching local terminal status before sending a rendered reply', async () => {
    vi.useFakeTimers();
    const { reads, display, connect, post, run } = setup();
    try {
      run.status = RemoteRunStatus.Running;
      display(connect());
      expect(post).not.toHaveBeenCalled();
      run.status = RemoteRunStatus.Succeeded;
      await vi.advanceTimersByTimeAsync(2000);
      expect(post).toHaveBeenCalledTimes(1);
    } finally { reads.reset(); vi.useRealTimers(); }
  });

  test('an expired request cannot drop the next run queued for the same session', async () => {
    const { reads, display, connect, post, run } = setup();
    const token = connect();
    let reject!: (error: unknown) => void;
    post.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    display(token);
    run.runId = 'two';
    reads.handle({ kind: RemoteRead.Displayed, token, sessionId: 'local', runId: 'two' });
    reject({ httpStatus: 410 });
    await vi.waitFor(() => expect(post).toHaveBeenLastCalledWith('/sessions/remote/read', { runId: 'two' }));
    reads.reset();
  });

  test.each([{ httpStatus: 503 }, { httpStatus: 404, code: 47002 }])(
    'failure of one upload does not block another session (%j)', async failure => {
      const { reads, display, connect, post, deps } = setup();
      const original = deps.store.sync;
      deps.store.sync = id => id === 'another' ? { ...original('local')!, session_id: 'second' } : original(id);
      const token = connect();
      post.mockRejectedValueOnce(failure);
      display(token);
      reads.handle({ kind: RemoteRead.Displayed, token, sessionId: 'another', runId: 'one' });
      await vi.waitFor(() => expect(post).toHaveBeenLastCalledWith('/sessions/second/read', { runId: 'one' }));
      reads.reset();
    });

  test('failed reconciliation retries on the same connection and stops on revocation', async () => {
    vi.useFakeTimers();
    const { reads, connect, post, events } = setup();
    try {
      const token = connect();
      post.mockRejectedValueOnce(new Error()).mockResolvedValue({ items: [{ sessionId: 'remote', runId: 'one' }] });
      reads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local'] });
      await vi.advanceTimersByTimeAsync(2000);
      expect(events.at(-1)?.kind).toBe(RemoteRead.Applied);
      post.mockRejectedValueOnce(new Error());
      reads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local'] });
      await vi.advanceTimersByTimeAsync(100);
      connect(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(post).toHaveBeenCalledTimes(3);
    } finally { reads.reset(); vi.useRealTimers(); }
  });

  test('a matching socket receipt settles a lost upload without retrying it after reconnect', async () => {
    const { reads, display, connect, post } = setup();
    let fail!: (error: unknown) => void;
    post.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    display(connect());
    reads.receive('desktop', 'remote', 'one');
    fail(new Error('response lost'));
    await Promise.resolve();
    reads.reset();
    connect();
    expect(post).toHaveBeenCalledTimes(1);
    reads.reset();
  });

  test('a failure checking the local connection has a bounded retry budget', async () => {
    vi.useFakeTimers();
    const { reads, deps, connect, post } = setup();
    try {
      const token = connect();
      deps.online = () => { throw new Error('store unavailable'); };
      reads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local'] });
      await vi.advanceTimersByTimeAsync(90000);
      expect(vi.getTimerCount()).toBe(0);
      expect(post).not.toHaveBeenCalled();
    } finally { reads.reset(); vi.useRealTimers(); }
  });

  test('a second query during a request is not lost and the first cannot acknowledge a different turn', async () => {
    const { reads, run, post, events, connect } = setup();
    const token = connect();
    const query = () => reads.handle({ kind: RemoteRead.Query, token, sessionIds: ['local'] });
    let resolve!: (result: unknown) => void;
    post.mockImplementationOnce(() => new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ items: [{ deviceId: 'other', sessionId: 'remote', runId: 'two' }, null] });
    query();
    run.runId = 'two';
    query();
    resolve({ items: [{ sessionId: 'remote', runId: 'two' }] });
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(events).toHaveLength(1);
    post.mockResolvedValueOnce({ items: [{ sessionId: 'remote', runId: 'two' }] });
    query();
    await vi.waitFor(() => expect(events.at(-1)?.kind).toBe(RemoteRead.Applied));
    reads.reset();
  });

  test('HTTP recovery runs once on a stalled socket and is cancelled by revocation', async () => {
    vi.useFakeTimers();
    const { reads, display, connect, deps, events, post } = setup();
    try {
      deps.online = (device, recovering) => device === 'desktop' && recovering;
      reads.disconnected();
      connect(false);
      reads.disconnected();
      expect(vi.getTimerCount()).toBe(0);
      const token = connect();
      reads.disconnected();
      display(token);
      await vi.advanceTimersByTimeAsync(4000);
      reads.disconnected();
      expect(post).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(post).toHaveBeenCalledTimes(1);
      expect(events.at(-1)).toEqual({ kind: RemoteRead.Ready, token });
      expect(events).toHaveLength(2);
      reads.disconnected();
      expect(vi.getTimerCount()).toBe(0);
      connect();
      reads.disconnected();
      connect(false);
      await vi.advanceTimersByTimeAsync(6000);
      expect(events.at(-1)?.token).toBeNull();
      expect(post).toHaveBeenCalledTimes(1);
    } finally { reads.reset(); vi.useRealTimers(); }
  });

  test('a transient queue load failure cannot erase other offline reads', async () => {
    const { reads, display, connect, deps, post } = setup();
    deps.online = () => false;
    display(connect());
    reads.reset();
    const sync = deps.store.sync;
    deps.store.sync = id => id === 'another' ? { ...sync('local')!, session_id: 'second' } : sync(id);
    vi.spyOn(deps.store, 'get').mockImplementationOnce(() => { throw new Error('database busy'); });
    reads.handle({ kind: RemoteRead.Displayed, token: connect(), sessionId: 'another', runId: 'one' });
    reads.reset();
    deps.online = () => true;
    connect();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenCalledWith('/sessions/remote/read', { runId: 'one' });
    reads.reset();
  });

  test('a delayed publication resumes an exhausted receipt but never acknowledges a newer run', async () => {
    vi.useFakeTimers();
    const { reads, display, connect, post, run } = setup();
    try {
      post.mockResolvedValue({ accepted: false, retryable: true });
      display(connect());
      await vi.advanceTimersByTimeAsync(100000);
      expect(vi.getTimerCount()).toBe(0);
      post.mockClear();
      reads.published('other');
      expect(post).not.toHaveBeenCalled();
      post.mockResolvedValue({ accepted: true });
      reads.published('local');
      await vi.advanceTimersByTimeAsync(0);
      expect(post).toHaveBeenCalledTimes(1);
      run.runId = 'two';
      reads.published('local');
      expect(post).toHaveBeenCalledTimes(1);
    } finally { reads.reset(); vi.useRealTimers(); }
  });

  test('publication lag retries the exact run without polling after success', async () => {
    vi.useFakeTimers();
    const { reads, display, connect, post } = setup();
    try {
      post.mockResolvedValueOnce({ accepted: false });
      display(connect());
      await vi.advanceTimersByTimeAsync(2000);
      expect(post).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally { reads.reset(); vi.useRealTimers(); }
  });
});
