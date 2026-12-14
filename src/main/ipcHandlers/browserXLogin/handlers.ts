import type { BrowserWindow, IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';

import { BrowserIpc } from '../../../shared/browserWebAccess/constants';
import { XLoginAction, type XLoginRequest, type XPageInput } from '../../../shared/browserWebAccess/xLogin';
import type { AgentBrowserHost } from '../../libs/agentBrowserHost';

export function registerXLoginHandlers(deps: {
  ipcMain: IpcMain;
  getMainWindow(): BrowserWindow | null;
  getHost(): Pick<AgentBrowserHost, 'handleXLogin' | 'sendXInput'>;
}): void {
  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    const window = deps.getMainWindow();
    return window && !window.isDestroyed() && window.webContents === event.sender
      && event.senderFrame === window.webContents.mainFrame;
  };
  deps.ipcMain.handle(BrowserIpc.XLogin, async (event, request?: XLoginRequest) => {
    if (!trusted(event) || !request || !Number.isSafeInteger(request.pageId)
      || !Object.values(XLoginAction).includes(request.action)) return false;
    try {
      return await deps.getHost().handleXLogin(request);
    } catch {
      return false;
    }
  });
  deps.ipcMain.on(BrowserIpc.XInput, (event, input?: XPageInput) => {
    if (!trusted(event) || !input || !Number.isSafeInteger(input.pageId)) return;
    void deps.getHost().sendXInput(input).catch(() => {});
  });
}
