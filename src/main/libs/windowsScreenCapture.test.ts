import { type BrowserWindow, nativeImage, screen } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { captureWindowsDisplays, fitWindowsOverlay, windowsMonitorBounds } from './windowsScreenCapture';

vi.mock('electron', () => ({
  screen: { dipToScreenPoint: vi.fn(() => ({ x: -2, y: -5 })) },
  nativeImage: { createFromBitmap: vi.fn() },
}));

const bounds = { x: -4, y: -6, width: 4, height: 2 };
const displays = [{ id: 1, bounds }] as Electron.Display[];
const api = {
  MonitorFromRect: vi.fn(() => 1),
  GetMonitorInfoW: vi.fn((_monitor: number, info: Int32Array) => {
    expect(info[0]).toBe(40);
    info.set([-4, -6, 0, -4, -4, -5, 0, -4], 1);
    return 1;
  }),
  SetWindowPos: vi.fn(() => 1),
  ClientToScreen: vi.fn((_hwnd: bigint, origin: Int32Array) => { origin.set([-4, -6]); return 1; }),
  GetClientRect: vi.fn((_hwnd: bigint, client: Int32Array) => { client.set([0, 0, 4, 2]); return 1; }),
  GetDC: vi.fn(() => 1),
  CreateCompatibleDC: vi.fn(() => 2),
  CreateCompatibleBitmap: vi.fn(() => 3),
  SelectObject: vi.fn(() => 4),
  BitBlt: vi.fn(() => 1),
  GetDIBits: vi.fn((_dc: number, _bmp: number, _start: number, height: number, pixels: Buffer, info: Buffer) => {
    expect(info.readInt32LE(8)).toBe(-height);
    pixels.fill(12);
    return height;
  }),
  DeleteObject: vi.fn(),
  DeleteDC: vi.fn(),
  ReleaseDC: vi.fn(),
};

beforeAll(() => {
  const koffi = require('koffi') as typeof import('koffi');
  vi.spyOn(koffi, 'load').mockReturnValue({
    func: (signature: string) => {
      const name = signature.split('(')[0].split(' ').at(-1)!;
      return api[name as keyof typeof api];
    },
  } as unknown as ReturnType<typeof koffi.load>);
});
beforeEach(() => { vi.clearAllMocks(); });
afterAll(() => vi.restoreAllMocks());

describe('Windows capture native boundary', () => {
  test('uses the full monitor rectangle, including the strip excluded from the work area', () => {
    expect(windowsMonitorBounds(bounds)).toEqual(bounds);
    expect(screen.dipToScreenPoint).toHaveBeenCalledWith({ x: -2, y: -5 });
    expect(api.MonitorFromRect).toHaveBeenCalledWith(new Int32Array([-2, -5, -1, -4]), 0);
  });

  test('corrects a displaced client area and preserves a 64-bit window handle', () => {
    const handle = Buffer.alloc(8);
    const hwnd = 0x12345678abcdef01n;
    handle.writeBigUInt64LE(hwnd);
    const win = { getNativeWindowHandle: () => handle } as BrowserWindow;
    api.ClientToScreen.mockImplementationOnce((_hwnd, origin) => { origin.set([-4, -5]); return 1; });
    api.GetClientRect.mockImplementationOnce((_hwnd, client) => { client.set([0, 0, 4, 1]); return 1; });
    expect(fitWindowsOverlay(win, bounds)).toBe(true);
    expect(api.SetWindowPos).toHaveBeenLastCalledWith(hwnd, -1, -4, -7, 4, 3, 16);
    api.SetWindowPos.mockReturnValueOnce(0);
    expect(fitWindowsOverlay(win, bounds)).toBe(false);
  });

  test('normalizes undefined alpha and releases both DCs and the bitmap', () => {
    captureWindowsDisplays(displays);
    expect(nativeImage.createFromBitmap).toHaveBeenCalledWith(
      Buffer.alloc(32, Buffer.from([12, 12, 12, 255])), { width: 4, height: 2 });
    expect(api.BitBlt).toHaveBeenCalledWith(2, 0, 0, 4, 2, 1, -4, -6, 0x40cc0020);
    expect(api.SelectObject).toHaveBeenLastCalledWith(2, 4);
    expect(api.DeleteObject).toHaveBeenCalledWith(3);
    expect(api.DeleteDC).toHaveBeenCalledWith(2);
    expect(api.ReleaseDC).toHaveBeenCalledWith(null, 1);
  });

  test('releases acquired DCs if bitmap creation throws', () => {
    api.CreateCompatibleBitmap.mockImplementationOnce(() => { throw new Error('allocation'); });
    expect(() => captureWindowsDisplays(displays)).toThrow('allocation');
    expect(api.DeleteObject).not.toHaveBeenCalled();
    expect(api.DeleteDC).toHaveBeenCalledOnce();
    expect(api.ReleaseDC).toHaveBeenCalledOnce();
  });

  test.each([api.BitBlt, api.GetDIBits])('releases GDI resources after native copy or read failures', failing => {
    failing.mockReturnValueOnce(0);
    expect(() => captureWindowsDisplays(displays)).toThrow();
    expect(nativeImage.createFromBitmap).not.toHaveBeenCalled();
    expect(api.DeleteObject).toHaveBeenCalledOnce();
    expect(api.DeleteDC).toHaveBeenCalledOnce();
    expect(api.ReleaseDC).toHaveBeenCalledOnce();
  });
});
