import type { WebFrameMain } from 'electron';
import { describe, expect, test, vi } from 'vitest';

import { CastStatus, type CastWindow } from '../../../shared/computerUse/constants';
import type { CuaPresentation } from './cuaPresentation';
import type { DshTypertClient } from './dshTypertClient';
import { NativeCast, validViewport } from './nativeCast';
import { PreviewRpc } from './previewPolicy';

const viewport = { width: 320, height: 240, deviceScaleFactor: 2, visible: true };
const windowA = { id: 'a', status: CastStatus.Streaming, active: true, media: { rx: 'first' } };
const failure = { id: 'b', status: CastStatus.Failed, active: false };

async function fixture() {
  let active = true;
  const frame = {} as WebFrameMain;
  const signals: AbortSignal[] = [];
  const ready = Promise.withResolvers<CastWindow[]>();
  const detach = vi.fn();
  const bind = vi.fn<CuaPresentation['bind']>(() => detach);
  const owns = vi.fn((id: string, rx?: unknown, capture?: unknown) => id === 'task'
    && (capture === 'a' && (rx === 'first' || !rx) || capture === 'b' && !rx));
  const call = vi.fn().mockResolvedValue({ applied: true, connectionId: 77 });
  const openStream = vi.fn(async function* (endpoint: string, args: Record<string, unknown>, signal: AbortSignal) {
    signals.push(signal);
    if (args.sessionId) yield [windowA, failure, { ...windowA, id: 'other' }];
    else yield { kind: 'snapshot', channels: [{ rx: 'first', channel: { state: 'connected', connectionId: 77, viewportVersion: 10 } }] };
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  });
  const cast = new NativeCast('task', { openStream, call } as unknown as DshTypertClient,
    { bind, owns }, () => active ? frame : undefined, ready.resolve);
  const running = cast.run();
  const windows = await ready.promise;
  return { cast, client: { call, openStream }, windows, frame, route: bind.mock.calls[0][0],
    leave: () => { active = false; }, signals, running, detach };
}

describe('native AppCast viewer', () => {
  test('publishes Host-owned windows and only targets the current owner, stream and foreground view', async () => {
    const f = await fixture();
    expect(f.client.openStream.mock.calls.map(([endpoint]) => endpoint)).toEqual(['appCast/events', 'frameForwarding/events']);
    expect(f.windows).toEqual([windowA, failure]);
    expect(f.route('task', 'first', 77)).toBe(f.frame);
    expect(f.route('task', 'first', 76)).toBeUndefined();
    expect(f.route('other', 'first')).toBeUndefined();
    expect(f.route('task', 'second')).toBeUndefined();
    expect(await f.cast.retry('a')).toBe(false);
    expect(await f.cast.retry('b')).toBe(true);
    expect(f.client.call).toHaveBeenCalledWith(PreviewRpc.RetryCast, { id: 'b' }, expect.any(AbortSignal));
    f.leave();
    expect(f.route('task', 'first')).toBeUndefined();
    expect(await f.cast.retry('b')).toBe(false);
    expect(await f.cast.viewport('first', viewport)).toBeNull();
    f.cast.close();
    await f.running;
    expect(f.signals.every(signal => signal.aborted)).toBe(true);
    expect(f.detach).toHaveBeenCalledOnce();
  });

  test('recovers from a stale viewport and serializes rapid visible/hidden changes', async () => {
    const f = await fixture();
    f.client.call.mockResolvedValueOnce({ applied: false, reason: 'stale-viewport', currentVersion: 17 })
      .mockResolvedValueOnce({ applied: false, reason: 'no-producer' });
    expect(await Promise.all([f.cast.viewport('first', viewport),
      f.cast.viewport('first', { ...viewport, visible: false })])).toEqual([18, 19]);
    expect(f.client.call.mock.calls.map(([, { viewport: view }]) => [view.version, view.visible]))
      .toEqual([[11, true], [18, true], [19, false]]);
    f.cast.close();
    await f.running;
  });

  test('refuses invalid input and discards an in-flight response on leaving the session', async () => {
    const f = await fixture();
    expect(validViewport({ ...viewport, width: 8192 })).toBeFalsy();
    expect(validViewport({ ...viewport, deviceScaleFactor: NaN })).toBeFalsy();
    expect(await f.cast.viewport('second', viewport)).toBeNull();
    expect(await f.cast.viewport('first', { ...viewport, height: -1 })).toBeNull();
    expect(f.client.call).not.toHaveBeenCalled();
    const pending = Promise.withResolvers<unknown>();
    f.client.call.mockReturnValueOnce(pending.promise);
    const updating = f.cast.viewport('first', viewport);
    await Promise.resolve();
    f.cast.close();
    pending.resolve({ applied: true, connectionId: 77 });
    expect(await updating).toBeNull();
    await f.running;
  });
});
