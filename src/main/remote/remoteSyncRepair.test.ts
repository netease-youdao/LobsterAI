import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteNetworkLane, remoteNetworkRequestLane } from './remoteNetworkProtocol';
import { RemoteSyncRepair, RemoteSyncRepairKind as Kind, RemoteSyncRepairReason as Reason } from './remoteSyncRepair';

vi.mock('./remoteLogSink', () => ({ enqueueRemoteLog: vi.fn() }));

const start = { kind: Kind.Starts, sessionId: 'session', commandId: 'command', runId: 'run', statusVersion: '4', reason: Reason.Missing };
const initial = { kind: Kind.Initial, sessionId: 'different', reason: Reason.Expired };
const done = { items: [], nextCursor: null, scanComplete: true };
const more = { items: [], nextCursor: 'a/b?c', scanComplete: false };

function fixture() {
  const request = vi.fn<(path: string) => Promise<unknown>>().mockResolvedValue(done);
  const publish = vi.fn();
  const context = vi.fn(() => ({ deviceId: 'desktop', scope: 'target-1' }));
  const repair = new RemoteSyncRepair({ request, publish, context });
  return { request, publish, context, repair };
}

describe('read-only repair pagination', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('alternates kinds, continues empty pages, deduplicates across kinds and only wakes periodically after completion', async () => {
    const { request, publish, repair } = fixture();
    request.mockResolvedValueOnce(more).mockResolvedValueOnce({ ...done, items: [
      initial, { ...start, kind: Kind.Initial, reason: Reason.Snapshot },
    ] }).mockResolvedValueOnce({ ...done, items: [start, { ...start, runId: 'second', commandId: 'second' }] });
    await Promise.all([repair.tick(), repair.tick()]);
    expect(request).toHaveBeenCalledOnce();
    expect(remoteNetworkRequestLane('https://example.com/api/remote/v4' + request.mock.calls[0][0])).toBe(RemoteNetworkLane.Background);
    await vi.advanceTimersByTimeAsync(2500);
    expect(request.mock.calls.map(([url]) => url.split('?kind=')[1])).toEqual([
      'starts&limit=20', 'initial&limit=20', 'starts&limit=20&cursor=a%2Fb%3Fc',
    ]);
    expect(publish).toHaveBeenCalledTimes(3);
    expect(publish.mock.calls[0][0]).toEqual({ ...initial, commandId: null, runId: null, statusVersion: null });
    await vi.advanceTimersByTimeAsync(60_000);
    await repair.tick();
    expect(request).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await repair.tick();
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('reaches the tail of two sparse scans before the 900s cursor expiry without increasing request frequency', async () => {
    const { request, publish, repair } = fixture();
    const started = Date.now();
    let last = started - 1000;
    request.mockImplementation(async path => {
      const params = new URL(path, 'https://example.test').searchParams;
      const kind = params.get('kind'), limit = Number(params.get('limit'));
      if (Date.now() - last < 1000) throw new Error('poll frequency increased');
      last = Date.now();
      if (Date.now() - started >= 900_000) throw Object.assign(new Error('cursor expired'), { code: 47008 });
      const after = Number(params.get('cursor')) + Math.min(150, 3 * limit);
      return after < 40_000 ? { ...more, nextCursor: String(after) }
        : { ...done, items: [kind === Kind.Starts ? start : initial] };
    });
    await repair.tick();
    await vi.advanceTimersByTimeAsync(899_000);
    expect(publish.mock.calls.map(([hint]) => hint.kind)).toEqual([Kind.Starts, Kind.Initial]);
    expect(request.mock.calls.length).toBeLessThan(550);
    expect(request.mock.calls.slice(0, 4).every(([path]) => path.includes('limit=20'))).toBe(true);
  });

  it.each([{ httpStatus: 400 }, { httpStatus: 400, code: 47019 }])
  ('falls back to the small page on an older reader without dropping its original cursor (%j)', async failure => {
    const { request, publish, repair } = fixture();
    request.mockResolvedValueOnce(more).mockResolvedValueOnce(done)
      .mockResolvedValueOnce({ ...more, nextCursor: 'older' })
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ ...done, items: [start] });
    await repair.tick(); await vi.advanceTimersByTimeAsync(8000);
    expect(request.mock.calls[3][0]).toContain('limit=50&cursor=older');
    expect(request.mock.calls[4][0]).toContain('limit=20&cursor=older');
    expect(publish).toHaveBeenCalledOnce();
  });

  it.each([false, true])('rechecks a locked local page once without repeating accepted siblings (persistent=%s)', async persistent => {
    const { request, publish, repair } = fixture();
    const locked = { ...start, commandId: 'second', runId: 'second' };
    request.mockResolvedValueOnce({ ...done, items: [start, locked] }).mockResolvedValueOnce(done)
      .mockResolvedValueOnce({ ...done, items: [start, locked] });
    let failures = 0;
    publish.mockImplementation(hint => {
      if (hint.runId === locked.runId && (failures++ === 0 || persistent)) throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
    });
    await repair.tick(); await vi.advanceTimersByTimeAsync(30_000);
    expect(request.mock.calls.map(([path]) => new URL(path, 'https://example.test').searchParams.get('kind'))).toEqual(['starts', 'initial', 'starts']);
    expect(publish.mock.calls.map(([hint]) => hint.runId)).toEqual(['run', 'second', 'second']);
  });

  it('discards the rest of a local batch after a context change between checks', async () => {
    vi.useRealTimers();
    const { request, publish, repair, context } = fixture();
    request.mockResolvedValueOnce({ ...done, items: Array.from({ length: 20 }, (_, i) => ({
      ...start, runId: 'run-' + i, commandId: 'command-' + i,
    })) });
    publish.mockImplementationOnce(() => {
      setImmediate(() => context.mockReturnValue({ deviceId: 'desktop', scope: 'target-2' }));
    });
    await repair.tick();
    expect(publish).toHaveBeenCalledTimes(4);
    expect(request).toHaveBeenCalledOnce();
  });

  it('quarantines unknown reasons, invalid identities and a failed local repair without dropping siblings', async () => {
    const { request, publish, repair } = fixture();
    publish.mockImplementationOnce(() => { throw new Error('unreadable local evidence'); });
    request.mockResolvedValueOnce({ ...done, items: [
      initial, { ...start, runId: null }, { ...start, commandId: 'a/b' }, { ...start, statusVersion: '9223372036854775808' },
      { ...start, reason: 'FUTURE_REASON' }, start, { ...start, runId: 'next', commandId: 'next', reason: Reason.Pending },
    ] }).mockResolvedValueOnce({ ...done, items: [{ ...initial, commandId: 'partial' }] });
    await repair.tick();
    await vi.advanceTimersByTimeAsync(1200);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1][0].runId).toBe('next');
  });

  it('retains the other cursor on expiry and obeys the longer of server and HTTP retry bounds', async () => {
    const { request, repair } = fixture();
    request.mockResolvedValueOnce(more).mockResolvedValueOnce({ ...more, nextCursor: 'initial-cursor' })
      .mockRejectedValueOnce({ code: 47008 }).mockRejectedValueOnce({ code: 47011, retryAfterMs: 70_000, data: { retryAfterMs: 90_000 } });
    await repair.tick();
    await vi.advanceTimersByTimeAsync(7000);
    expect(request.mock.calls[3][0]).toContain('kind=initial&limit=20&cursor=initial-cursor');
    await vi.advanceTimersByTimeAsync(89_999);
    await repair.tick();
    expect(request).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    await repair.tick();
    expect(request.mock.calls[4][0]).toMatch(/kind=starts&limit=20$/u);
    await vi.advanceTimersByTimeAsync(1000);
    expect(request.mock.calls[5][0]).toContain('kind=initial&limit=20&cursor=initial-cursor');
  });

  it.each([{ httpStatus: 404 }, { code: 47017 }, { code: 47002 }, { httpStatus: 403 }, { httpStatus: 400, code: 47019 }])('suspends both kinds when unavailable %j', async error => {
    const { request, repair } = fixture();
    request.mockRejectedValueOnce(error);
    await repair.tick();
    repair.reset(true);
    await vi.advanceTimersByTimeAsync(60_000);
    await repair.tick();
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects malformed or stalled pages before handing off candidates', async () => {
    const { request, publish, repair } = fixture();
    request.mockResolvedValueOnce(more).mockResolvedValueOnce(done)
      .mockResolvedValueOnce({ ...more, items: [start] })
      .mockResolvedValueOnce({ ...done, items: [start], nextCursor: 'inconsistent' });
    await repair.tick();
    await vi.advanceTimersByTimeAsync(7000);
    expect(request).toHaveBeenCalledTimes(4);
    expect(publish).not.toHaveBeenCalled();
  });
});
