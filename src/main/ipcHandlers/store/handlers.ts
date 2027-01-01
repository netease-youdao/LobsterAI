import type { IpcMain } from 'electron';

import { StoreIpc } from '../../../shared/store/constants';
import { AccountStoreKey } from '../../accountIdentity';

interface StoreHandlerDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => Promise<void>;
  remove: (key: string) => void;
}

// The generic preferences bridge must respect the same boundary as the auth API.
function rendererKey(key: unknown): string {
  if (typeof key !== 'string' || key === AccountStoreKey.Tokens) {
    throw new Error('Store key unavailable to renderer');
  }
  return key;
}

export function registerStoreHandlers(deps: StoreHandlerDeps): void {
  // Log the first renderer read to diagnose startup stalls.
  let firstStoreGetLogged = false;
  deps.ipcMain.handle(StoreIpc.Get, (_event, input: unknown) => {
    const key = rendererKey(input);
    if (!firstStoreGetLogged) {
      firstStoreGetLogged = true;
      console.log(`[Main] first store:get IPC received from renderer, key=${key}`);
    }
    return deps.get(key);
  });
  deps.ipcMain.handle(StoreIpc.Set, (_event, key: unknown, value: unknown) => deps.set(rendererKey(key), value));
  deps.ipcMain.handle(StoreIpc.Remove, (_event, key: unknown) => deps.remove(rendererKey(key)));
}
