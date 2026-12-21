import { type BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import { DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { type PluginToolChoice, PluginToolId, PluginToolMode, WorkbenchIpc, WorkbenchModelSource, type WorkbenchResult } from '../../../shared/dshEngine/workbench';
import type { DshBootstrap } from '../../libs/dsh/dshBootstrap';
import { validWorkbenchRequest, workbenchCommands } from '../../libs/dsh/workbenchPolicy';

interface WorkbenchDeps {
  getWindow: () => BrowserWindow | null;
  getBootstrap: () => DshBootstrap | null;
  captureAccount: () => () => boolean;
  canView: (id: string) => boolean;
}

export function registerWorkbenchHandlers(deps: WorkbenchDeps): void {
  const sender = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    const owner = deps.getWindow();
    return owner && !owner.isDestroyed() && event.sender === owner.webContents
      && event.senderFrame === owner.webContents.mainFrame ? owner : null;
  };

  ipcMain.handle(WorkbenchIpc.Open, async (event, target: unknown): Promise<WorkbenchResult> => {
    const owner = sender(event);
    const bootstrap = deps.getBootstrap();
    if (!owner || !bootstrap || !validWorkbenchRequest(target)) return { ok: false };
    const { coworkSessionId: id } = target;
    const { hostManager, localDshBindingStore: bindings, runtimeAdapter, workbench } = bootstrap;
    const accountCurrent = deps.captureAccount();
    // Resolve from trusted local state. Never let the renderer supply a native DSH
    // session, workspace path, arbitrary URL or command line.
    const resolve = () => {
      if (!accountCurrent() || !deps.canView(id) || deps.getBootstrap() !== bootstrap || !hostManager.isReady()) return null;
      const nativeId = runtimeAdapter.resolveExistingDshSessionId(id);
      if (!nativeId || bindings.isExcludedSession(nativeId) || runtimeAdapter.isInternalDshSession(nativeId)) return null;
      const binding = bindings.getByCoworkSessionId(id);
      const reverse = bindings.getByDshSessionId(nativeId);
      if ((binding && binding.dshSessionId !== nativeId) || (reverse && reverse.coworkSessionId !== id)) return null;
      return nativeId;
    };
    try {
      const nativeId = resolve();
      const url = hostManager.getAuthenticatedWebUrl();
      if (!nativeId || !url) return { ok: false };
      const current = () => {
        try {
          return !owner.isDestroyed() && owner === deps.getWindow()
            && resolve() === nativeId && url === hostManager.getAuthenticatedWebUrl();
        } catch {
          return false;
        }
      };
      const allowInitialTab = Boolean(
        target.tabId && bootstrap.sessionExtensionRegistry?.hasKnownRightSidebarTab(target.tabId),
      );
      return await workbench.open(
        owner,
        url,
        target,
        nativeId,
        current,
        ...(allowInitialTab ? [{ allowInitialTab: true }] : []),
      );
    } catch {
      return { ok: false };
    }
  });
  ipcMain.handle(WorkbenchIpc.ModelSource, async (event, viewId: string): Promise<WorkbenchModelSource> => {
    const app = deps.getBootstrap();
    const unknown = WorkbenchModelSource.Unknown;
    if (!sender(event) || !app || typeof viewId !== 'string') return unknown;
    const sessionId = app.workbench.mountedSession(viewId);
    if (!sessionId) return unknown;
    try {
      const source = await app.hostManager.getClient().callOps<WorkbenchModelSource>(
        DshOpsAction.WorkbenchModelSource, { sessionId }, AbortSignal.timeout(3_000),
      );
      return sender(event) && app === deps.getBootstrap() && app.workbench.mountedSession(viewId) === sessionId
        && Object.values(WorkbenchModelSource).includes(source) ? source : unknown;
    } catch {
      return unknown;
    }
  });
  ipcMain.handle(WorkbenchIpc.ToolGroups, async (
    event, viewId: string, id?: PluginToolId, mode?: PluginToolMode,
  ): Promise<PluginToolChoice[] | null> => {
    const app = deps.getBootstrap();
    if (!sender(event) || !app || typeof viewId !== 'string') return null;
    if ((id !== undefined || mode !== undefined)
      && (!id || !mode || !Object.values(PluginToolId).includes(id) || !Object.values(PluginToolMode).includes(mode))) return null;
    const sessionId = app.workbench.mountedSession(viewId);
    if (!sessionId) return null;
    try {
      const result = await app.hostManager.getClient().callOps<PluginToolChoice[]>(
        DshOpsAction.PluginToolChoices, { sessionId, id, mode }, AbortSignal.timeout(4_000),
      );
      if (!sender(event) || app !== deps.getBootstrap() || app.workbench.mountedSession(viewId) !== sessionId) return null;
      if (!Array.isArray(result) || result.length > 2) return null;
      return result.filter(item => item && Object.values(PluginToolId).includes(item.id)
        && Object.values(PluginToolMode).includes(item.mode) && typeof item.open === 'boolean')
        .map(item => ({ id: item.id, mode: item.mode, open: item.open }));
    } catch {
      return null;
    }
  });
  ipcMain.handle(WorkbenchIpc.Commands, async (event, id: string): Promise<string[] | null> => {
    const app = deps.getBootstrap();
    if (!sender(event) || !app) return null;
    const sessionId = app.workbench.mountedSession(id);
    if (!sessionId) return null;
    try {
      const entries = await app.hostManager.getClient().listCommands(sessionId, AbortSignal.timeout(4_000));
      if (!sender(event) || deps.getBootstrap() !== app || app.workbench.mountedSession(id) !== sessionId) return null;
      return workbenchCommands(entries);
    } catch {
      return null;
    }
  });
  ipcMain.on(WorkbenchIpc.Resize, (event, id: string, top: number) => {
    if (sender(event)) deps.getBootstrap()?.workbench.resize(id, top);
  });
  ipcMain.on(WorkbenchIpc.Hide, (event, id: string) => {
    if (sender(event)) deps.getBootstrap()?.workbench.hide(id);
  });
  ipcMain.handle(WorkbenchIpc.Detach, (event, id: string) => {
    return !!sender(event) && !!deps.getBootstrap()?.workbench.detach(id);
  });
}
