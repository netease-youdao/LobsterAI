import type { CastFrame, NativeCastApi } from '@shared/computerUse/constants';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { frameMetadata, mountCastCanvas } from './nativeCast';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const win = new EventTarget();
  const doc = new EventTarget();
  vi.stubGlobal('window', Object.assign(win, { devicePixelRatio: 2 }));
  vi.stubGlobal('document', Object.assign(doc, { hidden: false }));
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(listener: () => void) { resize = listener; }
    observe() {}
    disconnect() {}
  });
  let draw!: (frame: CastFrame) => void;
  const unsubscribe = vi.fn();
  const viewport = vi.fn<NativeCastApi['viewport']>().mockResolvedValue(7);
  const api: NativeCastApi = {
    viewport, retry: vi.fn(), onState: vi.fn(),
    onFrame: listener => { draw = listener; return unsubscribe; },
  };
  const drawImage = vi.fn();
  const canvas = {
    getContext: () => ({ drawImage }), getBoundingClientRect: () => ({ width: 180, height: 150 }),
    width: 0, height: 0,
  } as unknown as HTMLCanvasElement;
  const ready = vi.fn();
  const dispose = mountCastCanvas(api, 'view', 'rx', canvas, ready)!;
  const deliver = (frameId: number, generation = 7, connectionId = 3, rx = 'rx') => {
    const release = vi.fn();
    const frame = { displayWidth: 360, displayHeight: 300 } as VideoFrame;
    draw({ metadata: { rx, frameId, connectionId, generation }, frame, release });
    return release;
  };
  const update = () => doc.dispatchEvent(new Event('visibilitychange'));
  return { canvas, viewport, ready, dispose, deliver, drawImage, update, unsubscribe, resize };
}

describe('native cast frame lifetime', () => {
  test('validates metadata and shows only the newest authorized frame, including one before the viewport ack', async () => {
    expect(frameMetadata({ rx: 'rx', generation: 2, connectionId: 1, frameId: -1 }, 'rx')).toBeUndefined();
    const s = setup();
    s.update();
    expect(s.viewport).toHaveBeenCalledWith('view', 'rx', { width: 360, height: 300, deviceScaleFactor: 2, visible: true });
    const obsolete = s.deliver(1);
    const recent = s.deliver(2);
    expect(obsolete).toHaveBeenCalledOnce();
    expect(recent).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(recent).toHaveBeenCalledOnce());
    expect(s.drawImage).toHaveBeenCalledOnce();
    expect([s.canvas.width, s.canvas.height]).toEqual([360, 300]);
    expect(s.ready).toHaveBeenCalledWith(true);
    expect(s.deliver(2)).toHaveBeenCalledOnce();
    expect(s.deliver(3, 6)).toHaveBeenCalledOnce();
    expect(s.deliver(4, 7, 3, 'different')).toHaveBeenCalledOnce();
    expect(s.drawImage).toHaveBeenCalledOnce();
    expect(s.deliver(0, 7, 4)).toHaveBeenCalledOnce();
    expect(s.drawImage).toHaveBeenCalledTimes(2);
    s.dispose();
    expect(s.unsubscribe).toHaveBeenCalledOnce();
    expect(s.viewport).toHaveBeenLastCalledWith('view', 'rx', expect.objectContaining({ visible: false }));
    expect(s.canvas.width).toBe(0);
  });

  test('releases early frames on failed resize, recovers on retry and ignores late acknowledgements on unmount', async () => {
    const s = setup();
    s.viewport.mockRejectedValueOnce(new Error('disconnected'));
    s.update();
    const early = s.deliver(1);
    await vi.waitFor(() => expect(s.ready).toHaveBeenLastCalledWith(false));
    expect(early).toHaveBeenCalledOnce();
    expect(s.deliver(2)).toHaveBeenCalledOnce();
    s.update();
    s.deliver(3);
    await vi.waitFor(() => expect(s.ready).toHaveBeenLastCalledWith(true));
    s.drawImage.mockImplementationOnce(() => { throw new Error('invalid frame'); });
    expect(s.deliver(4)).toHaveBeenCalledOnce();
    expect(s.ready).toHaveBeenLastCalledWith(false);
    expect(s.deliver(5)).toHaveBeenCalledOnce();
    expect(s.ready).toHaveBeenLastCalledWith(true);
    let finish!: (value: number) => void;
    const pending = new Promise<number>(resolve => { finish = resolve; });
    s.viewport.mockReturnValueOnce(pending);
    s.update();
    const late = s.deliver(6);
    s.dispose();
    finish(7);
    await pending;
    expect(late).toHaveBeenCalledOnce();
    expect(s.drawImage).toHaveBeenCalledTimes(3);
  });
});
