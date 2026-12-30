import { type BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import {
  TerminalError, TerminalFrameType, TerminalIpc, type TerminalResult,
} from '../../../shared/terminal/constants';
import type { DshBootstrap } from '../../libs/dsh/dshBootstrap';
import {
  discoverShells, startTerminal, terminalError, type TerminalOwner, TerminalView, type UserTerminal,
} from '../../libs/dsh/userTerminal';

interface TerminalDeps {
  getWindow: () => BrowserWindow | null;
  getBootstrap: () => DshBootstrap;
  epoch: () => string;
  isArtifactSurface?: (contents: Electron.WebContents) => boolean;
  canUse: (sessionId: string) => boolean;
}

type Event = IpcMainEvent | IpcMainInvokeEvent;
const unavailable = { ok: false, error: TerminalError.Unavailable } as const;

export function registerTerminalHandlers(deps: TerminalDeps) {
  const tabs = new Map<string, UserTerminal>();
  const views = new Map<string, { view: TerminalView; owner: Electron.WebContents }>();
  const sender = (event: Event, allowSurface = false) => {
    const win = deps.getWindow();
    return win && !win.isDestroyed() && (win.webContents === event.sender || (allowSurface && deps.isArtifactSurface?.(event.sender)))
      && event.senderFrame === event.sender.mainFrame ? win : undefined;
  };

  // Keep the DSH peer, the native session id and shell arguments in main.
  // Only ids allocated through this desktop bridge may be reattached.
  const resolve = (sessionId: string) => {
    if (typeof sessionId !== 'string' || !sessionId || !deps.canUse(sessionId)) return;
    const { runtimeAdapter, localDshBindingStore: bindings } = deps.getBootstrap();
    const id = runtimeAdapter.resolveExistingDshSessionId(sessionId);
    if (!id || runtimeAdapter.isInternalDshSession(id) || bindings.isExcludedSession(id)) return;
    const reverse = bindings.getByDshSessionId(id);
    const forward = bindings.getByCoworkSessionId(sessionId);
    if ((reverse && reverse.coworkSessionId !== sessionId) || (forward && forward.dshSessionId !== id)) return;
    return id;
  };

  async function request<T>(event: IpcMainInvokeEvent, sessionId: string,
    perform: (owner: TerminalOwner) => Promise<T>, allowSurface = false): Promise<TerminalResult<T>> {
    const win = sender(event, allowSurface);
    if (!win) return unavailable;
    try {
      const agentId = resolve(sessionId);
      if (!agentId) return unavailable;
      const epoch = deps.epoch();
      const bootstrap = deps.getBootstrap();
      // Processes belong to the account and host. Replacing the main window only
      // drops the old attachment, so the new window can list the same terminals.
      const current = () => epoch === deps.epoch();
      if (!bootstrap.hostManager.hasLiveHost()) await bootstrap.start();
      if (!current() || sender(event, allowSurface) !== win || resolve(sessionId) !== agentId) return unavailable;
      const client = bootstrap.hostManager.getClient();
      const value = await perform({ client, sessionId, agentId, current });
      if (!current() || sender(event, allowSurface) !== win || resolve(sessionId) !== agentId) return unavailable;
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: terminalError(error) };
    }
  }

  const owned = (sessionId: string, id: string) => {
    const terminal = tabs.get(id);
    if (!terminal || terminal.owner.sessionId !== sessionId || !terminal.owner.current()
      || terminal.owner.agentId !== resolve(sessionId)) return;
    return terminal;
  };

  ipcMain.handle(TerminalIpc.List, (event, sessionId: string) => {
    if (!sender(event)) return unavailable;
    const candidates = [...tabs.values()].filter(item => item.owner.sessionId === sessionId);
    if (!candidates.length) return { ok: true, value: [] };
    const agentId = resolve(sessionId);
    if (!agentId) return unavailable;
    return { ok: true, value: candidates.filter(item => item.owner.current() && item.owner.agentId === agentId)
      .map(item => item.info) };
  });
  ipcMain.handle(TerminalIpc.Shells, (event, sessionId) => request(event, sessionId, discoverShells, true));
  ipcMain.handle(TerminalIpc.Create, (event, sessionId, shellPath, preferred) =>
    request(event, sessionId, async owner => {
      const terminal = await startTerminal(owner, shellPath, preferred);
      if (!owner.current() || resolve(sessionId) !== owner.agentId) {
        await terminal.close();
        throw new Error('Terminal owner changed');
      }
      tabs.set(terminal.info.id, terminal);
      return terminal.info;
    }));
  ipcMain.handle(TerminalIpc.Rename, (event, sessionId, id, title) =>
    request(event, sessionId, async () => {
      const terminal = owned(sessionId, id);
      if (!terminal) return false;
      await terminal.rename(title);
      return true;
    }));
  ipcMain.handle(TerminalIpc.Close, (event, sessionId, id) =>
    request(event, sessionId, async owner => {
      const terminal = owned(sessionId, id);
      if (!terminal) return !tabs.has(id);
      // A restarted Host cannot contain a process owned by the previous client.
      if (terminal.owner.client !== owner.client) terminal.dispose();
      else await terminal.close();
      tabs.delete(id);
      return true;
    }));

  ipcMain.on(TerminalIpc.Attach, (event, sessionId: string, id: string, viewId: string) => {
    if (!sender(event, true) || typeof viewId !== 'string' || views.has(viewId)) return;
    const terminal = owned(sessionId, id);
    const host = deps.getBootstrap().hostManager;
    if (!terminal || !host.hasLiveHost() || host.getClient() !== terminal.owner.client) {
      event.reply(TerminalIpc.Frame, viewId, { type: TerminalFrameType.Disconnected, error: TerminalError.Unavailable });
      return;
    }
    terminal.view?.dispose();
    const view = new TerminalView(viewId, terminal, frame => {
      if (sender(event, true) && terminal.view === view) event.reply(TerminalIpc.Frame, viewId, frame);
    });
    views.set(viewId, { view, owner: event.sender });
    terminal.view = view;
    const detach = () => view.dispose();
    event.sender.once('did-navigate', detach);
    event.sender.once('render-process-gone', detach);
    event.sender.once('destroyed', detach);
    void view.run().finally(() => {
      event.sender.removeListener('did-navigate', detach);
      event.sender.removeListener('render-process-gone', detach);
      event.sender.removeListener('destroyed', detach);
      views.delete(viewId);
    });
  });
  const attached = (event: Event, viewId: string) => {
    const entry = views.get(viewId);
    return entry?.owner === event.sender && sender(event, true) ? entry.view : undefined;
  };
  ipcMain.on(TerminalIpc.Input, (event, viewId, input) => {
    attached(event, viewId)?.input(input);
  });
  ipcMain.on(TerminalIpc.Rendered, (event, viewId, seq) => {
    attached(event, viewId)?.rendered(seq);
  });
  ipcMain.on(TerminalIpc.Detach, (event, viewId) => {
    attached(event, viewId)?.dispose();
  });

  // A local deletion can precede removal of the native session journal.
  // Revoke the view immediately and request closure from the original client.
  // Account shutdown disposes all native owners with the old host.
  return (sessionId?: string) => {
    for (const [id, terminal] of tabs) {
      if (sessionId !== undefined && terminal.owner.sessionId !== sessionId) continue;
      terminal.dispose();
      tabs.delete(id);
      if (sessionId !== undefined) {
        void terminal.close().catch(() => console.warn('[UserTerminal] Native close deferred to owner disposal'));
      }
    }
  };
}
