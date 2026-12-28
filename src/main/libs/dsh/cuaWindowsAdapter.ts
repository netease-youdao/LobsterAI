import { BrowserWindow } from 'electron';

export type AdapterProbe = (
  readAdapter: (handle: Buffer) => string | null,
  signal: AbortSignal,
) => Promise<string | null>;

// Electron may composite on a different adapter from the OS default. Ask the
// ingress addon about a real compositor texture, then release it immediately.
export const probeWindowsAdapter: AdapterProbe = (readAdapter, signal) => {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const surface = new BrowserWindow({
      show: false, width: 32, height: 32, focusable: false,
      webPreferences: {
        offscreen: { useSharedTexture: true },
        sandbox: true, nodeIntegration: false, contextIsolation: true,
        javascript: false, backgroundThrottling: false,
      },
    });
    let done = false;
    const cancel = () => finish(null);
    const finish = (adapter: string | null) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', cancel);
      if (!surface.isDestroyed()) surface.destroy();
      resolve(adapter);
    };
    signal.addEventListener('abort', cancel, { once: true });
    surface.once('closed', cancel);
    surface.webContents.once('render-process-gone', cancel);
    surface.webContents.on('paint', event => {
      const texture = event.texture;
      if (!texture) return;
      let adapter: string | null = null;
      try {
        const handle = texture.textureInfo.handle.ntHandle;
        if (!done && handle) adapter = readAdapter(handle);
      } catch {
        console.warn('[DshCua] Failed to identify the Windows compositor adapter');
      } finally {
        texture.release();
        finish(adapter);
      }
    });
    void surface.loadURL('data:text/html,<body style="background:white"></body>').catch(cancel);
  });
};
