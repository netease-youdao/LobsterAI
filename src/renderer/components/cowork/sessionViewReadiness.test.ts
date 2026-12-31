import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { BuiltinSessionViewId, DshContextViewId, SessionViewReadyState } from '../../../shared/dshEngine/sessionExtensions';
import { WorkbenchIpc } from '../../../shared/dshEngine/workbench';
import { buildDshSessionViewHash, buildDshSessionViewTargetKey } from './sessionObservability';
import { watchSessionView } from './sessionViewReadiness';

const sessionId = 'session-1';
const view = BuiltinSessionViewId.Trajectory;
const target = buildDshSessionViewTargetKey(sessionId, view);
const hash = buildDshSessionViewHash({ sessionId, view, theme: 'light', language: 'zh' });
const other = buildDshSessionViewTargetKey(sessionId, DshContextViewId.Fleet);
const ready = { ready: 'true', target };

describe('session view readiness', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test('only the live trajectory guest at the requested origin and hash may confirm a stalled read', async () => {
    const base = 'http://127.0.0.1:3145/';
    const initialUrl = `${base}?token=test#${hash}`;
    const node = Object.assign(new EventTarget(), { isConnected: true, getURL: vi.fn(() => `${base}#${hash}`) });
    const signal = (key = target, channel: string = WorkbenchIpc.EmbeddedReady) => {
      node.dispatchEvent(Object.assign(new Event('ipc-message'), { channel, args: [key] }));
    };
    let resolve!: (value: unknown) => void;
    const pending = new Promise<unknown>(done => { resolve = done; });
    const publish = vi.fn();
    watchSessionView(target, hash, () => pending, publish, undefined, { node, initialUrl });
    signal(target, WorkbenchIpc.EmbeddedDraft);
    signal(other);
    node.isConnected = false;
    signal();
    node.isConnected = true;
    node.getURL.mockReturnValueOnce(`http://127.0.0.1:3146/#${hash}`)
      .mockReturnValueOnce(`${base}#${hash}&full=1`)
      .mockImplementationOnce(() => { throw new Error('navigating'); });
    signal();
    signal();
    signal();
    expect(publish).not.toHaveBeenCalled();
    signal();
    expect(publish).toHaveBeenCalledWith({ target, status: SessionViewReadyState.Ready });
    resolve({ ready: 'false' });
    await vi.advanceTimersByTimeAsync(6000);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a cancelled or already confirmed guest no longer reads IPC signals', async () => {
    const initialUrl = `http://127.0.0.1:3145/#${hash}`;
    const node = Object.assign(new EventTarget(), { isConnected: true, getURL: vi.fn(() => initialUrl) });
    const publish = vi.fn();
    const stop = watchSessionView(target, hash, async () => ready, publish, undefined, { node, initialUrl });
    stop();
    const signal = () => node.dispatchEvent(Object.assign(new Event('ipc-message'), {
      channel: WorkbenchIpc.EmbeddedReady, args: [target],
    }));
    signal();
    expect(publish).not.toHaveBeenCalled();
    watchSessionView(target, hash, async () => ready, publish, undefined, { node, initialUrl });
    await vi.advanceTimersByTimeAsync(0);
    signal();
    expect(node.getURL).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a warmed context guest accepts only the selected live view after activation', async () => {
    const options = { sessionId, view: DshContextViewId.Context, theme: 'light', language: 'zh', contextPlugin: true } as const;
    const initialHash = buildDshSessionViewHash({ ...options, prewarm: true });
    const activeHash = buildDshSessionViewHash(options);
    expect(new URLSearchParams(initialHash).get('prewarm')).toBe('1');
    expect(new URLSearchParams(activeHash).has('prewarm')).toBe(false);
    expect(new URLSearchParams(activeHash).get('contextPlugin')).toBe('1');
    const initialUrl = `http://127.0.0.1:3145/#${initialHash}`;
    const node = Object.assign(new EventTarget(), { isConnected: true, getURL: vi.fn(() => initialUrl) });
    const context = buildDshSessionViewTargetKey(sessionId, options.view);
    const publish = vi.fn();
    const signal = (key: string) => node.dispatchEvent(Object.assign(new Event('ipc-message'), {
      channel: WorkbenchIpc.EmbeddedReady, args: [key],
    }));
    watchSessionView(context, activeHash, () => new Promise(() => {}), publish, undefined, { node, initialUrl });
    signal(context);
    node.getURL.mockReturnValue(`http://127.0.0.1:3145/#${activeHash}`);
    signal(other);
    expect(publish).not.toHaveBeenCalled();
    signal(context);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ target: context, status: SessionViewReadyState.Ready });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a slow session automatically becomes visible, then stops polling', async () => {
    const execute = vi.fn().mockResolvedValue({ ready: 'false' });
    const publish = vi.fn();
    watchSessionView(target, hash, execute, publish);
    await vi.advanceTimersByTimeAsync(4499);
    expect(publish.mock.calls).toEqual([[{ target, status: SessionViewReadyState.Loading }]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Slow });
    const previous = execute.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(execute.mock.calls.length - previous).toBeLessThanOrEqual(5);
    execute.mockResolvedValue(ready);
    await vi.advanceTimersByTimeAsync(800);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Ready });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('only trusts missing and ready for the current session and view, and recovers from late registration', async () => {
    const publish = vi.fn();
    const execute = vi.fn()
      .mockResolvedValueOnce({ ready: 'missing', missingTarget: other })
      .mockResolvedValueOnce({ ready: 'true', target: buildDshSessionViewTargetKey('session-2', view) })
      .mockResolvedValueOnce({ ready: 'missing' })
      .mockResolvedValue({ ready: 'missing', missingTarget: target });
    watchSessionView(target, hash, execute, publish);
    await vi.advanceTimersByTimeAsync(300);
    expect(publish.mock.calls).toEqual([[{ target, status: SessionViewReadyState.Loading }]]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Missing });
    execute.mockResolvedValue(ready);
    await vi.advanceTimersByTimeAsync(800);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Ready });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('retries rejected hash updates without reading stale state on the write', async () => {
    const location = { hash: '#old' };
    const dataset = { lobsterEmbedReady: 'true', lobsterEmbedTarget: target };
    const execute = vi.fn(async (script: string) => runInNewContext(script, {
      window: { location }, document: { documentElement: { dataset } },
    })).mockRejectedValueOnce(new Error('navigating'));
    const publish = vi.fn();
    watchSessionView(target, hash, execute, publish);
    await vi.advanceTimersByTimeAsync(125);
    expect(location.hash).toBe(`#${hash}`);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Loading });
    await vi.advanceTimersByTimeAsync(125);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Ready });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a stalled guest offers recovery and a cancelled read never overwrites a new target', async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise<unknown>((done) => { resolve = done; });
    const publish = vi.fn();
    const cancel = watchSessionView(target, hash, () => pending, publish);
    await vi.advanceTimersByTimeAsync(5000);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Slow });
    cancel();
    watchSessionView(other, hash, async () => ({ ...ready, target: other }), publish);
    resolve(ready);
    await vi.advanceTimersByTimeAsync(10000);
    expect(publish).toHaveBeenLastCalledWith({ target: other, status: SessionViewReadyState.Ready });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('hiding stops all checks and showing the same target starts a new check', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('unavailable'));
    const publish = vi.fn();
    const cancel = watchSessionView(target, hash, execute, publish);
    await vi.advanceTimersByTimeAsync(150);
    cancel();
    const calls = execute.mock.calls.length;
    await vi.advanceTimersByTimeAsync(6000);
    expect(execute).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
    execute.mockResolvedValue(ready);
    watchSessionView(target, hash, execute, publish);
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith({ target, status: SessionViewReadyState.Ready });
  });

  test('reports only slow transitions and recovery without copying guest text or identifiers', async () => {
    const progress = {
      catalogsReady: true, registered: true, mounted: false, settingsReady: true,
      openAttempts: 2, note: 'private text',
    };
    const execute = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ target, progress });
    const log = vi.fn();
    watchSessionView(target, hash, execute, vi.fn(), log);
    await vi.advanceTimersByTimeAsync(12000);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('status=slow elapsedMs=4500 changedHash=true');
    expect(log.mock.calls[0][0]).toContain('registered=true mounted=false settingsReady=true opens=2');
    execute.mockResolvedValue({ ...ready, progress: { ...progress, mounted: true, openAttempts: 0 } });
    await vi.advanceTimersByTimeAsync(800);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[1][0]).toContain('status=ready');
    expect(log.mock.calls[1][0]).toContain('mounted=true settingsReady=true opens=2');
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private text|session-1|lobster-embed/);
    watchSessionView(target, hash, execute, vi.fn(), log);
    await vi.advanceTimersByTimeAsync(5000);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
