import { type BrowserWindow, nativeImage, type Rectangle, screen } from 'electron';

// Electron 43 can return empty display_id values on Windows without DirectX.
// Fall back to physical desktop rectangles, never to the order of enumerated sources.
function loadGdi() {
  const koffi = require('koffi') as typeof import('koffi');
  const user = koffi.load('user32.dll');
  const gdi = koffi.load('gdi32.dll');
  return {
    monitor: user.func('void * __stdcall MonitorFromRect(void *, uint32_t)'),
    monitorInfo: user.func('int __stdcall GetMonitorInfoW(void *, void *)'),
    clientRect: user.func('int __stdcall GetClientRect(uintptr_t, void *)'),
    clientOrigin: user.func('int __stdcall ClientToScreen(uintptr_t, void *)'),
    position: user.func('int __stdcall SetWindowPos(uintptr_t, intptr_t, int, int, int, int, uint32_t)'),
    desktop: user.func('void * __stdcall GetDC(void *)'),
    release: user.func('int __stdcall ReleaseDC(void *, void *)'),
    compatible: gdi.func('void * __stdcall CreateCompatibleDC(void *)'),
    bitmap: gdi.func('void * __stdcall CreateCompatibleBitmap(void *, int, int)'),
    select: gdi.func('void * __stdcall SelectObject(void *, void *)'),
    copy: gdi.func('int __stdcall BitBlt(void *, int, int, int, int, void *, int, int, uint32_t)'),
    read: gdi.func('int __stdcall GetDIBits(void *, void *, uint32_t, uint32_t, void *, void *, uint32_t)'),
    deleteBitmap: gdi.func('int __stdcall DeleteObject(void *)'),
    deleteDC: gdi.func('int __stdcall DeleteDC(void *)'),
  };
}

let functions: ReturnType<typeof loadGdi> | undefined;

// Use a point well inside the display for identification. Rounding a scaled DIP
// width (e.g. 1366 / 1.25) can otherwise miss a pixel or leak a neighbouring screen.
export function windowsMonitorBounds(bounds: Rectangle): Rectangle {
  const api = functions ??= loadGdi();
  const center = screen.dipToScreenPoint({
    x: bounds.x + Math.floor(bounds.width / 2), y: bounds.y + Math.floor(bounds.height / 2),
  });
  const box = new Int32Array([center.x, center.y, center.x + 1, center.y + 1]);
  const monitor = api.monitor(box, 0);
  const info = new Int32Array(10);
  info[0] = info.byteLength;
  if (!monitor || !api.monitorInfo(monitor, info)) throw new Error('Monitor unavailable');
  // MONITORINFO.rcMonitor includes taskbars on any edge. rcWork does not.
  return { x: info[1], y: info[2], width: info[3] - info[1], height: info[4] - info[2] };
}

export function fitWindowsOverlay(win: BrowserWindow, target: Rectangle): boolean {
  const api = functions ??= loadGdi();
  const handle = win.getNativeWindowHandle();
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE();
  const { x, y, width, height } = target;
  const origin = new Int32Array(2);
  const client = new Int32Array(4);
  // HWND_TOPMOST, SWP_NOACTIVATE. Do not maximize, which would exclude the taskbar.
  const place = (left: number, top: number, w: number, h: number) =>
    api.position(hwnd, -1, left, top, w, h, 0x0010)
    && api.clientRect(hwnd, client) && api.clientOrigin(hwnd, origin);
  const fits = () => origin[0] === x && origin[1] === y && client[2] === width && client[3] === height;
  if (!place(x, y, width, height)) return false;
  if (fits()) return true;
  // A DPI transition or residual non-client border can change the usable rectangle.
  // Correct the measured offsets once. Never show a scaled, partially interactive overlay.
  return !!place(x + (x - origin[0]), y + (y - origin[1]), width + (width - client[2]), height + (height - client[3]))
    && fits();
}

function captureRect({ x, y, width, height }: Rectangle) {
  const gdi = functions ??= loadGdi();
  if (width <= 0 || height <= 0 || width * height > 48_000_000) throw new Error('Invalid display size');
  const desktop = gdi.desktop(null);
  if (!desktop) throw new Error('Desktop unavailable');
  let dc: unknown;
  let bitmap: unknown;
  try {
    dc = gdi.compatible(desktop);
    bitmap = dc && gdi.bitmap(desktop, width, height);
    if (!bitmap) throw new Error('Could not create display bitmap');
    const previous = gdi.select(dc, bitmap);
    if (!previous) throw new Error('Could not select display bitmap');
    // SRCCOPY | CAPTUREBLT includes layered desktop windows.
    const copied = gdi.copy(dc, 0, 0, width, height, desktop, x, y, 0x40cc0020);
    if (!gdi.select(dc, previous) || !copied) throw new Error('Desktop capture failed');
    const header = Buffer.alloc(44);
    header.writeUInt32LE(40, 0); // BITMAPINFOHEADER
    header.writeInt32LE(width, 4);
    header.writeInt32LE(-height, 8); // top-down
    header.writeUInt16LE(1, 12);
    header.writeUInt16LE(32, 14);
    const pixels = Buffer.alloc(width * height * 4);
    if (gdi.read(dc, bitmap, 0, height, pixels, header, 0) !== height) throw new Error('Incomplete desktop bitmap');
    // BI_RGB returns BGRX with an undefined high byte.
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    return nativeImage.createFromBitmap(pixels, { width, height });
  } finally {
    if (dc) gdi.deleteDC(dc);
    if (bitmap) gdi.deleteBitmap(bitmap);
    gdi.release(null, desktop);
  }
}

export function captureWindowsDisplays(displays: Electron.Display[]) {
  return displays.map(({ id, bounds }) => ({ id, bounds, image: captureRect(windowsMonitorBounds(bounds)) }));
}
