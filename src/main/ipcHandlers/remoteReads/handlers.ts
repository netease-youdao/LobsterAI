import { type BrowserWindow, ipcMain } from 'electron';

import { RemoteIpc, type RemoteReadEvent, type RemoteReadRequest } from '../../../shared/remote/constants';
import type { RemoteBridge } from '../../remote/remoteBridge';
import { isMainWindowRequest } from '../mainWindowIpc';

export function registerRemoteReadHandlers(mainWindow: () => BrowserWindow | null, bridge: () => RemoteBridge | null): void {
  ipcMain.on(RemoteIpc.ReadRequest, (event, request: RemoteReadRequest) => {
    const window = mainWindow();
    if (!window || window.isDestroyed() || !isMainWindowRequest(window.webContents, event)) return;
    bridge()?.sessionReads.handle(request);
  });
}

export function sendRemoteReadEvent(window: BrowserWindow | null, event: RemoteReadEvent): void {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(RemoteIpc.Reads, event);
}
