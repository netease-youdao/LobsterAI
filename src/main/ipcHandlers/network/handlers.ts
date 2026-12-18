import { ipcMain, type WebContents } from 'electron';

import { NetworkIpcChannel, NetworkStatus } from '../../../shared/network/constants';
import { isMainWindowRequest } from '../mainWindowIpc';

interface NetworkStatusDependencies {
  sender(): WebContents | undefined;
  blocked(): boolean;
  reconnectRemote(): void;
  reconnectIm(): void;
}

export function registerNetworkStatusHandler(deps: NetworkStatusDependencies): void {
  ipcMain.removeAllListeners(NetworkIpcChannel.StatusChange);
  ipcMain.on(NetworkIpcChannel.StatusChange, (event, status: unknown) => {
    if (!isMainWindowRequest(deps.sender(), event)) return;
    if (status !== NetworkStatus.Online && status !== NetworkStatus.Offline) return;
    console.log(`[Main] Network status changed: ${status}`);
    if (status !== NetworkStatus.Online || deps.blocked()) return;
    deps.reconnectRemote();
    deps.reconnectIm();
  });
}
