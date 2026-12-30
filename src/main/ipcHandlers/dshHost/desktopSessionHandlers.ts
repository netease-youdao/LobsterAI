import { type BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import { type CastViewport, NativeCastIpc } from '../../../shared/computerUse/constants';
import { CoworkSessionSource, CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DshHostIpc } from '../../../shared/dshEngine/hostConstants';
import { isWebuiChatEnabled } from '../../libs/dsh/chatSurface';
import { NativeCast } from '../../libs/dsh/nativeCast';
import { visibleDshSession } from '../../libs/dsh/previewCatalog';
import type { WorkbenchDeps } from './workbenchHandlers';

type Sender = (event: IpcMainEvent | IpcMainInvokeEvent) => BrowserWindow | null;

export function registerDesktopSessionHandlers(deps: WorkbenchDeps, sender: Sender) {
  let selected: { key: string; localId: string; valid: () => boolean; dispose: () => void; cast?: NativeCast } | undefined;
  ipcMain.on(DshHostIpc.SelectDesktopSession, (event, key: string, localId: string) => {
    const owner = sender(event);
    if (isWebuiChatEnabled() || !owner || typeof key !== 'string' || !key || key.length > 128) return;
    selected?.dispose();
    const bootstrap = deps.getBootstrap();
    const store = deps.previewStore?.();
    const presentation = bootstrap?.nativePresentation;
    if (!bootstrap || !store || typeof localId !== 'string' || !localId || localId.length > 256) return;

    const { hostManager, runtimeAdapter } = bootstrap;
    const account = deps.captureAccount();
    const wc = owner.webContents;
    const frame = wc.mainFrame;
    const resolve = visibleDshSession(store, bootstrap, deps.canView,
      source => !source || source === CoworkSessionSource.Desktop);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const valid = () => selected === view && !owner.isDestroyed() && !wc.isDestroyed() && wc.mainFrame === frame
      && deps.getWindow() === owner && account() && deps.previewStore?.() === store && bootstrap === deps.getBootstrap();
    const stop = () => {
      clearTimeout(timer);
      const cast = view.cast;
      view.cast = undefined;
      cast?.close();
      if (cast && valid()) wc.send(NativeCastIpc.State, key, []);
    };
    const sync = () => {
      if (!presentation || !valid() || !hostManager.isReady() || !runtimeAdapter.isLocallyActiveTurn(localId)) return stop();
      const target = resolve(localId);
      if (!target) return stop();
      if (view.cast?.sessionId === target.id) return;
      stop();
      const client = hostManager.getClient();
      const current = () => {
        if (!valid() || view.cast !== cast || !hostManager.isReady() || hostManager.getClient() !== client
          || !runtimeAdapter.isLocallyActiveTurn(localId)) return;
        const binding = resolve(localId);
        if (binding?.id === target.id && binding.agentId === target.agentId) return frame;
      };
      const cast: NativeCast = new NativeCast(target.id, client, presentation, current, windows => {
        if (view.cast !== cast || !valid()) return;
        if (windows.length) attempts = 0;
        wc.send(NativeCastIpc.State, key, windows);
      });
      view.cast = cast;
      // Never replay a prompt or a desktop action. A fresh viewer only watches
      // future window accesses, even after a mux reconnect.
      void cast.run().catch((): void => undefined).then(() => {
        if (view.cast !== cast) return;
        stop();
        if (valid() && attempts++ < 3) timer = setTimeout(sync, 400 * attempts);
      });
    };
    const status = (id: string, state: string) => {
      if (id !== localId) return;
      if (state === CoworkSessionStatusValue.Running) sync();
      else { attempts = 0; stop(); }
    };
    const dispose = () => {
      if (selected !== view) return;
      stop();
      selected = undefined;
      runtimeAdapter.off('sessionStatus', status);
      hostManager.off('connectionChange', sync);
      hostManager.off('phaseChange', sync);
      wc.off('did-navigate', dispose);
      wc.off('render-process-gone', dispose);
      wc.off('destroyed', dispose);
    };
    const view: NonNullable<typeof selected> = { key, localId, valid, dispose };
    selected = view;
    runtimeAdapter.on('sessionStatus', status);
    hostManager.on('connectionChange', sync);
    hostManager.on('phaseChange', sync);
    wc.once('did-navigate', dispose);
    wc.once('render-process-gone', dispose);
    wc.once('destroyed', dispose);
    sync();
  });

  ipcMain.on(DshHostIpc.LeaveDesktopSession, (event, key) => {
    if (sender(event) && selected && selected.key === key) selected.dispose();
  });
  ipcMain.handle(NativeCastIpc.Viewport, (event, key, rx, viewport: CastViewport) =>
    sender(event) && selected && selected.key === key && typeof rx === 'string'
      ? selected.cast?.viewport(rx, viewport) ?? null : null);
  ipcMain.handle(NativeCastIpc.Retry, (event, key, id) =>
    sender(event) && selected && selected.key === key && typeof id === 'string'
      ? selected.cast?.retry(id) ?? false : false);

  // A → B → A creates a new selection even if both A messages share a DSH ID.
  return () => {
    const view = selected;
    return (id: string) => !!view && view.localId === id && view.valid();
  };
}
