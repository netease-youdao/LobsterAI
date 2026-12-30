import type { SharedTexture, WebFrameMain } from 'electron';
import { describe, expect, test, vi } from 'vitest';

import { CuaControl, CuaPresentation, FrameReply, type Ingress, NativeEvent } from './cuaPresentation';

const pid = 123;
const sessionId = 'session-a';
const rx = 'rx-a';
const stream = { id: 'cast-a', rx };
const registration = { op: CuaControl.Streams, pid, sessionId, viewer: 'viewer', streams: [stream] };

function setup(probe?: ConstructorParameters<typeof CuaPresentation>[4]) {
  const gpu = vi.fn(() => true);
  const ingress = {
    open: vi.fn<Ingress['open']>(() => ({ native: {}, endpoint: 'test' })),
    reply: vi.fn<Ingress['reply']>(),
    release: vi.fn<Ingress['release']>(),
    adapterLuid: vi.fn(() => '0:12ab'),
    close: vi.fn<Ingress['close']>(async () => {}),
  };
  const imported = { release: vi.fn() } as unknown as Electron.SharedTextureImported;
  const textures = {
    importSharedTexture: vi.fn<SharedTexture['importSharedTexture']>(() => imported),
    sendSharedTexture: vi.fn<SharedTexture['sendSharedTexture']>(async () => {}),
  };
  const presentation = new CuaPresentation('/test', textures, gpu, ingress, probe);
  const connect = (host = pid) => presentation.control(host, { op: CuaControl.Connect, pid: host });
  const target = {} as WebFrameMain;
  const detach = presentation.bind(id => id === sessionId ? target : undefined);
  const emit = (metadata = JSON.stringify({ rx }), index = 0) => ingress.open.mock.calls[index][1]({
    type: NativeEvent.Frame, metadata, handle: Buffer.alloc(8), requestId: 42,
    width: 360, height: 240, pixelFormat: 'bgra',
  });
  const settle = () => textures.importSharedTexture.mock.calls[0][0].allReferencesReleased!();
  const replies = () => ingress.reply.mock.calls.map(([, , kind, immediate]) => [kind, immediate]);
  return { ingress, presentation, textures, imported, gpu, connect, emit, detach, settle, replies };
}

describe('Computer Use native presentation', () => {
  test('Windows shares an in-flight probe, rechecks the adapter and imports NT handles', async () => {
    const handle = Buffer.alloc(8);
    const probe = vi.fn(async (read: (data: Buffer) => string | null) => read(handle));
    const f = setup(probe);
    f.connect();
    const adapter = () => f.presentation.control(pid, { pid, op: CuaControl.Adapter });
    const pending = adapter();
    expect(adapter()).toBe(pending);
    await expect(pending).resolves.toEqual({ luid: '0:12ab' });
    expect(f.ingress.adapterLuid).toHaveBeenCalledWith(handle);
    f.ingress.adapterLuid.mockReturnValueOnce('invalid');
    await expect(adapter()).resolves.toEqual({ luid: null });
    f.presentation.control(pid, registration);
    f.emit();
    expect(f.textures.importSharedTexture.mock.calls[0][0].textureInfo.handle).toEqual({ ntHandle: handle });
    f.settle();
    f.presentation.close(pid);
  });

  test('an exiting host cancels an unfinished adapter lookup', async () => {
    const probe = vi.fn((_read, signal: AbortSignal) => new Promise<string | null>(resolve => {
      signal.addEventListener('abort', () => resolve('0:abc'));
    }));
    const f = setup(probe);
    f.connect();
    const result = f.presentation.control(pid, { pid, op: CuaControl.Adapter });
    f.presentation.close(pid);
    await expect(result).resolves.toEqual({ luid: null });
  });

  test('requires the current Host and a live matching stream before importing a texture', () => {
    const f = setup();
    expect(() => f.presentation.control(pid, { ...registration, pid: 0 })).toThrow();
    expect(() => f.presentation.control(pid, registration)).toThrow();
    f.connect();
    f.presentation.control(pid, registration);
    expect(f.presentation.owns(sessionId, rx)).toBe(true);
    expect(f.presentation.owns(sessionId, undefined, stream.id)).toBe(true);
    expect(f.presentation.owns(sessionId, rx, stream.id)).toBe(true);
    expect(f.presentation.owns(sessionId, rx, 'different')).toBe(false);
    expect(f.presentation.owns(sessionId, '', stream.id)).toBe(false);
    expect(f.presentation.owns(sessionId)).toBe(false);
    expect(f.presentation.owns('session-b', rx)).toBe(false);
    f.emit('bad json');
    f.emit(JSON.stringify({ rx: 'other' }));
    f.detach();
    f.emit();
    f.presentation.control(pid, { ...registration, streams: [] });
    expect(f.presentation.owns(sessionId, rx)).toBe(false);
    expect(f.ingress.release).toHaveBeenCalledTimes(3);
    expect(f.replies()).toEqual(Array(3).fill([FrameReply.Failed, true]));
    expect(f.textures.importSharedTexture).not.toHaveBeenCalled();
  });

  test('orders the delivery and the single native release even when the renderer releases synchronously', async () => {
    const f = setup();
    f.connect();
    f.presentation.control(pid, registration);
    const pending = Promise.withResolvers<void>();
    f.textures.sendSharedTexture.mockReturnValueOnce(pending.promise);
    f.emit();
    f.settle();
    f.settle();
    expect(f.replies()).toEqual([]);
    pending.resolve();
    await pending.promise;
    expect(f.replies()).toEqual([[FrameReply.Delivered, false], [FrameReply.Released, false]]);
    expect(f.ingress.release).toHaveBeenCalledOnce();
    expect(f.imported.release).toHaveBeenCalledOnce();
  });

  test('returns a refused handle immediately and invalidates a failed transfer only after GPU release', async () => {
    const f = setup();
    f.connect();
    f.presentation.control(pid, registration);
    f.textures.importSharedTexture.mockImplementationOnce(() => { throw new Error('No import'); });
    f.emit();
    f.textures.sendSharedTexture.mockRejectedValueOnce(new Error('Lost renderer'));
    f.emit();
    await Promise.resolve();
    expect(f.replies()).toEqual([[FrameReply.Failed, true], [FrameReply.Failed, false]]);
    expect(f.ingress.release).toHaveBeenCalledOnce();
    f.textures.importSharedTexture.mock.calls[1][0].allReferencesReleased!();
    expect(f.replies().at(-1)).toEqual([FrameReply.Invalidated, false]);
    expect(f.ingress.release).toHaveBeenCalledTimes(2);
  });

  test('a reconnected Host keeps its viewers and late callbacks never reply on a new channel', async () => {
    const f = setup();
    f.gpu.mockReturnValueOnce(false);
    expect(f.connect()).toMatchObject({ supported: false });
    expect(f.ingress.open).not.toHaveBeenCalled();
    f.connect();
    f.presentation.control(pid, registration);
    f.emit();
    f.ingress.open.mock.calls[0][1]({ type: NativeEvent.Error });
    f.connect();
    f.settle();
    f.emit();
    await Promise.resolve();
    expect(f.ingress.reply).not.toHaveBeenCalled();
    expect(f.ingress.release).toHaveBeenCalledTimes(2);
    expect(f.presentation.owns(sessionId, rx)).toBe(true);
    f.emit(undefined, 1);
    await Promise.resolve();
    expect(f.replies()).toEqual([[FrameReply.Delivered, false]]);
    f.connect(pid + 1);
    f.presentation.close(pid);
    f.textures.importSharedTexture.mock.calls[1][0].allReferencesReleased!();
    expect(f.presentation.owns(sessionId, rx)).toBe(false);
    expect(f.ingress.reply).toHaveBeenCalledOnce();
    expect(f.ingress.close).toHaveBeenCalledTimes(2);
  });
});
