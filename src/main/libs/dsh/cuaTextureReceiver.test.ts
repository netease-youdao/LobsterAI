import type { SharedTexture } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';

import { createCuaTextureReceiver } from './cuaTextureReceiver';

afterEach(() => vi.unstubAllGlobals());

test('isolates AppCast video from the reusable IOSurface and returns both references exactly once', async () => {
  const source = { displayWidth: 720, displayHeight: 558, close: vi.fn() };
  const snapshot = { close: vi.fn() };
  const drawImage = vi.fn();
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { canvas: this, drawImage }; }
  });
  vi.stubGlobal('VideoFrame', class { constructor() { return snapshot; } });
  const setSharedTextureReceiver = vi.fn<SharedTexture['setSharedTextureReceiver']>();
  const receiver = createCuaTextureReceiver({ setSharedTextureReceiver });
  const receive = setSharedTextureReceiver.mock.calls[0][0];
  const texture = { getVideoFrame: vi.fn(() => source), release: vi.fn() };
  const event = { importedSharedTexture: texture as unknown as Electron.SharedTextureImported };
  const consume = vi.fn<Parameters<typeof receiver.onFrame>[0]>();
  const off = receiver.onFrame(consume);
  expect(() => receiver.onFrame(consume)).toThrow();
  await receive(event, { frameId: 8 });
  expect(drawImage).toHaveBeenCalledWith(source, 0, 0);
  expect(consume.mock.calls[0][0].frame).toBe(snapshot);
  expect(consume.mock.calls[0][0].metadata).toEqual({ frameId: 8 });
  expect(source.close).toHaveBeenCalledOnce();
  expect(texture.release).toHaveBeenCalledOnce();
  expect(snapshot.close).not.toHaveBeenCalled();
  const { release } = consume.mock.calls[0][0];
  release();
  release();
  expect(snapshot.close).toHaveBeenCalledOnce();
  off();
  await receive(event, { frameId: 9 });
  expect(texture.getVideoFrame).toHaveBeenCalledOnce();
  expect(texture.release).toHaveBeenCalledTimes(2);
});
