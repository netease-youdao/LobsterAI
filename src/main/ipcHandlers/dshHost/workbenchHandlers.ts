import { type BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import { CoworkIpcChannel, CoworkSessionSource } from '../../../shared/cowork/constants';
import { DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import {
  type HomeToolTarget,
  type PluginToolChoice,
  PluginToolId,
  PluginToolMode,
  PreviewCoverAction,
  type PreviewTurnFooterState,
  WorkbenchIpc,
  WorkbenchModelSource,
  WorkbenchPlacement,
  type WorkbenchResult,
} from '../../../shared/dshEngine/workbench';
import { type WorkbenchCommandFiles, WorkbenchCommandScope, type WorkbenchCommandTarget } from '../../../shared/dshEngine/workbenchCommands';
import type { CoworkStore } from '../../coworkStore';
import { externalAgentCandidates } from '../../libs/agentEngine/dshExternalEventTranslator';
import type { CoworkAttachmentStageService } from '../../libs/attachments/coworkAttachmentStageService';
import { isWebuiChatEnabled } from '../../libs/dsh/chatSurface';
import type { DshBootstrap } from '../../libs/dsh/dshBootstrap';
import { editorScope, previewActions } from '../../libs/dsh/previewActions';
import { buildPreviewCatalog, validPreviewRequest } from '../../libs/dsh/previewCatalog';
import { PreviewCommands } from '../../libs/dsh/previewCommands';
import { WorkbenchOutcome } from '../../libs/dsh/workbenchDiagnostics';
import { validWorkbenchRequest, workbenchCommands } from '../../libs/dsh/workbenchPolicy';
import type { WorkbenchRollout } from '../../libs/dsh/workbenchRollout';
import type { SubmitWorkbenchTurn } from '../../libs/dsh/workbenchSubmission';
import { registerDesktopSessionHandlers } from './desktopSessionHandlers';

export interface WorkbenchDeps {
  rollout: Pick<WorkbenchRollout, 'preferences' | 'capture' | 'canReadPluginCatalog'>;
  submit: SubmitWorkbenchTurn;
  commandStages?: () => CoworkAttachmentStageService;
  defaultCwd?: () => string;
  previewStore?: () => CoworkStore | null;
  getWindow: () => BrowserWindow | null;
  getBootstrap: () => DshBootstrap | null;
  captureAccount: () => () => boolean;
  waitForAccount: () => Promise<void>;
  canView: (id: string) => boolean;
}

export function registerWorkbenchHandlers(deps: WorkbenchDeps) {
  const sender = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    const owner = deps.getWindow();
    return owner && !owner.isDestroyed() && event.sender === owner.webContents
      && event.senderFrame === owner.webContents.mainFrame ? owner : null;
  };

  const captureDesktopSession = registerDesktopSessionHandlers(deps, sender);

  const ownership = (event: IpcMainInvokeEvent, sessionId: string) => {
    const owner = sender(event);
    const bootstrap = deps.getBootstrap();
    const store = deps.previewStore?.();
    if (!owner || !bootstrap || !store || typeof sessionId !== 'string' || !deps.canView(sessionId)) return;
    const bindings = bootstrap.localDshBindingStore;
    const actor = store.remoteCreationOwner();
    const task = store.getVisibleSidebarSession(sessionId, actor);
    const binding = bindings.getByCoworkSessionId(sessionId);
    if (!task || task.source !== CoworkSessionSource.DshExternal || !binding
      || bindings.isExcludedSession(binding.dshSessionId)) return;
    const pending = bindings.pendingAgentIds(sessionId);
    if (!pending) return;
    const agents = store.listVisibleAgents(actor);
    const matches = externalAgentCandidates(task.cwd, agents, process.platform, deps.defaultCwd?.());
    const choices = agents.filter(agent => pending.includes(agent.id) && matches.includes(agent.id))
      .map(({ id, name }) => ({ id, name }));
    return { choices, owner, bindings, binding, bootstrap };
  };
  ipcMain.handle(WorkbenchIpc.AgentChoices, (event, sessionId: string) => ownership(event, sessionId)?.choices ?? null);
  ipcMain.handle(WorkbenchIpc.ConfirmAgent, (event, sessionId: string, agentId: string) => {
    const info = ownership(event, sessionId);
    if (!info || !info.choices.some(item => item.id === agentId)
      || info.bootstrap.runtimeAdapter.isLocallyActiveTurn(sessionId)) return false;
    if (!info.bindings.confirmAgent(sessionId, info.binding.dshSessionId, agentId)) return false;
    info.owner.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [sessionId] });
    return true;
  });

  ipcMain.handle(WorkbenchIpc.Preferences, async event => {
    if (!sender(event)) return null;
    // Host readiness can precede the new account's config sync. A single
    // early read would otherwise leave the default client unavailable until reload.
    const current = deps.captureAccount();
    try {
      await deps.waitForAccount();
    } catch {
      return null;
    }
    return current() && sender(event) && deps.previewStore?.() ? deps.rollout.preferences() : null;
  });
  ipcMain.handle(WorkbenchIpc.UpdatePreferences, (event, value: unknown) => {
    if (!sender(event) || !deps.previewStore?.() || !value) return null;
    return deps.rollout.preferences(value);
  });

  ipcMain.handle(WorkbenchIpc.Preview, async (event, target: unknown): Promise<WorkbenchResult> => {
    const owner = sender(event);
    if (!owner || !validPreviewRequest(target)) return { ok: false };
    // The desktop mode is fixed for the lifetime of this window. A stale renderer
    // must never bring back the transcript through a generic preview request.
    const pluginOnly = !isWebuiChatEnabled();
    if (pluginOnly !== !!target.panel) return { ok: false };
    const store = deps.previewStore?.();
    const bootstrap = deps.getBootstrap();
    const grant = store && deps.rollout.capture();
    if (!store || !bootstrap || !grant) return { ok: false };
    const { hostManager, previewWorkbench } = bootstrap;
    const url = hostManager.getAuthenticatedWebUrl();
    if (!url) {
      previewWorkbench.diagnostics.record(WorkbenchOutcome.HostUnavailable);
      return { ok: false };
    }
    const accountCurrent = deps.captureAccount();
    const current = () => grant.current() && !owner.isDestroyed() && owner === deps.getWindow() && accountCurrent()
      && store === deps.previewStore?.() && bootstrap === deps.getBootstrap()
      && hostManager.isReady() && url === hostManager.getAuthenticatedWebUrl();
    try {
      if (!current()) {
        previewWorkbench.diagnostics.record(WorkbenchOutcome.AccessChanged);
        return { ok: false };
      }
      const index = buildPreviewCatalog(store, bootstrap, deps.canView, target, grant.allows);
      if (target.currentSessionId && !index.initialSessionId) {
        previewWorkbench.diagnostics.record(WorkbenchOutcome.NoBinding);
        return { ok: true, useOriginal: true };
      }
      const { canOpen } = index;
      const actions = previewActions({
        store, bootstrap, current, canOpen, boundSessionIds: index.boundSessionIds, submit: deps.submit,
        started: localId => {
          if (previewWorkbench.mountedSession(target.viewId) === '') {
            owner.webContents.send(WorkbenchIpc.PreviewStarted, target.viewId, localId);
          }
        },
        forked: (localId, sourceDshId) => {
          if (previewWorkbench.mountedSession(target.viewId) === sourceDshId) {
            owner.webContents.send(WorkbenchIpc.PreviewStarted, target.viewId, localId);
          }
        },
        changed: localId => {
          if (!current()) return;
          index.bind(localId);
          owner.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [localId] });
        },
      });
      if (target.nativeInput && target.currentSessionId) {
        const sessionId = target.currentSessionId;
        actions.nativeCommandAllowed = (id, line, files) => id === index.initialSessionId
          ? commands.allowed({ scope: WorkbenchCommandScope.Session, sessionId, viewId: target.viewId },
            line, files, { store, bootstrap, current })
          : Promise.resolve(false);
      }
      return await previewWorkbench.open(owner, url, { viewId: target.viewId, top: target.top, coworkSessionId: '' },
        index.initialSessionId, current, {
          left: target.left, bottom: target.bottom, right: target.right, preview: index.catalog, canOpen, actions,
          staged: target.staged === true, pluginOnly,
        });
    } catch {
      previewWorkbench.diagnostics.record(WorkbenchOutcome.OpenFailed);
      return { ok: false };
    }
  });

  ipcMain.handle(WorkbenchIpc.OpenPreviewTab, (event, viewId: unknown, tabId: unknown, placement?: WorkbenchPlacement) => {
    if (!sender(event) || typeof viewId !== 'string' || typeof tabId !== 'string') return false;
    if (placement !== undefined && !Object.values(WorkbenchPlacement).includes(placement)) return false;
    const view = deps.getBootstrap()?.previewWorkbench;
    if (!view) return false;
    return placement ? view.openPreviewTab(viewId, tabId, placement) : view.openPreviewTab(viewId, tabId);
  });

  const commands = new PreviewCommands();
  const homeAccess = async (event: IpcMainInvokeEvent) => {
    const owner = sender(event);
    if (!owner) return;
    const account = deps.captureAccount();
    await deps.waitForAccount();
    const store = deps.previewStore?.();
    const bootstrap = deps.getBootstrap();
    if (!store || !bootstrap || !account() || sender(event) !== owner) return;
    const { hostManager } = bootstrap;
    if (!hostManager.isReady()) await bootstrap.start();
    const client = hostManager.getClient();
    const current = () => account() && sender(event) === owner && deps.previewStore?.() === store
      && deps.getBootstrap() === bootstrap && hostManager.isReady() && hostManager.getClient() === client;
    const changed = (id: string) => {
      if (current()) owner.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [id] });
    };
    return current() ? { store, bootstrap, current, changed } : undefined;
  };
  ipcMain.handle(WorkbenchIpc.HomeShells, async (event, target: HomeToolTarget) => {
    const access = await homeAccess(event);
    return access ? commands.homeShells(target, access) : [];
  });
  ipcMain.handle(WorkbenchIpc.PrepareHomeTool, async (event, target: HomeToolTarget, legacyTabId?: unknown) => {
    // Never treat a plugin click from an older renderer as a terminal launch.
    if (legacyTabId !== undefined) return null;
    const access = await homeAccess(event);
    return access ? commands.prepareHomeTool(target, access, access.changed) : null;
  });

  const commandAccess = (event: IpcMainInvokeEvent) => {
    const owner = sender(event);
    const store = deps.previewStore?.();
    const bootstrap = deps.getBootstrap();
    if (!owner || !store || !bootstrap) return;
    const grant = deps.rollout.capture();
    if (!grant) return;
    const account = deps.captureAccount();
    const url = bootstrap.hostManager.getAuthenticatedWebUrl();
    const current = () => grant.current() && !!url && !owner.isDestroyed() && owner === deps.getWindow()
      && account() && deps.previewStore?.() === store && deps.getBootstrap() === bootstrap
      && bootstrap.hostManager.isReady() && bootstrap.hostManager.getAuthenticatedWebUrl() === url;
    const selected = captureDesktopSession();
    const desktop = (id: string) => selected(id) && deps.canView(id);
    return { store, bootstrap, current, commandStages: deps.commandStages, desktop };
  };
  ipcMain.handle(WorkbenchIpc.ListPreviewCommands, (event, target: WorkbenchCommandTarget) => {
    const access = commandAccess(event);
    return access ? commands.list(target, access) : null;
  });
  ipcMain.handle(WorkbenchIpc.RunPreviewCommand, (event, target: WorkbenchCommandTarget, line: string, files?: WorkbenchCommandFiles) => {
    const access = commandAccess(event);
    return access ? commands.run(target, line, access, files) : { ok: false };
  });
  const isCoverInput = (value: unknown): value is boolean | PreviewCoverAction =>
    typeof value === 'boolean'
    || (typeof value === 'string' && Object.values(PreviewCoverAction).includes(value as PreviewCoverAction));
  ipcMain.handle(WorkbenchIpc.CoverPreview, (event, viewId: string, covered: boolean | PreviewCoverAction) => {
    if (!sender(event) || typeof viewId !== 'string' || !isCoverInput(covered)) return null;
    return deps.getBootstrap()?.previewWorkbench?.cover(viewId, covered) ?? null;
  });
  const warm = (owner: BrowserWindow | null, catalogOnly = false): boolean => {
    const store = deps.previewStore?.();
    const bootstrap = deps.getBootstrap();
    if (!owner || !store || !bootstrap || (!catalogOnly && !isWebuiChatEnabled())) return false;
    const grant = catalogOnly ? null : deps.rollout.capture();
    if (!grant && !catalogOnly) return false;
    const { hostManager, previewWorkbench } = bootstrap;
    const url = hostManager.getAuthenticatedWebUrl();
    if (!url || !hostManager.isReady()) return false;
    const accountCurrent = deps.captureAccount();
    const current = () => (grant ? grant.current() : deps.rollout.canReadPluginCatalog())
      && !owner.isDestroyed() && owner === deps.getWindow() && accountCurrent()
      && store === deps.previewStore?.() && bootstrap === deps.getBootstrap()
      && hostManager.isReady() && url === hostManager.getAuthenticatedWebUrl();
    try {
      if (catalogOnly) return current() && bootstrap.ensurePluginCatalog(owner, url, current);
      return previewWorkbench.warm(owner, url, current);
    } catch {
      return false;
    }
  };
  ipcMain.handle(WorkbenchIpc.WarmPreview, event => warm(sender(event)));
  ipcMain.handle(WorkbenchIpc.ReleaseIdlePreview, event => {
    const owner = sender(event);
    return !!owner && (deps.getBootstrap()?.previewWorkbench.releaseIdle(owner) ?? false);
  });
  ipcMain.on(WorkbenchIpc.CommitPreview, (event, viewId: unknown) => {
    const owner = sender(event);
    if (owner && typeof viewId === 'string') deps.getBootstrap()?.previewWorkbench.commitPreview(owner, viewId);
  });
  ipcMain.on(WorkbenchIpc.PreviewSubmitted, (event, viewId: unknown) => {
    const owner = sender(event);
    if (owner && typeof viewId === 'string') deps.getBootstrap()?.previewWorkbench.followSubmission(owner, viewId);
  });
  ipcMain.on(WorkbenchIpc.PreviewTurnMeta, (event, viewId: unknown, state: unknown) => {
    if (!sender(event) || typeof viewId !== 'string' || !state || typeof state !== 'object') return;
    deps.getBootstrap()?.previewWorkbench?.sendTurnMeta(viewId, state as PreviewTurnFooterState);
  });
  ipcMain.handle(WorkbenchIpc.ClosePlugin, (event, viewId: string) => {
    const owner = sender(event);
    if (!owner || typeof viewId !== 'string') return false;
    return deps.getBootstrap()?.previewWorkbench.closePlugin(owner, viewId) ?? true;
  });
  ipcMain.on(WorkbenchIpc.ClosePreview, event => {
    if (sender(event)) deps.getBootstrap()?.previewWorkbench.dispose();
  });
  ipcMain.handle(WorkbenchIpc.Open, async (event, target: unknown): Promise<WorkbenchResult> => {
    const owner = sender(event);
    const bootstrap = deps.getBootstrap();
    if (!owner || !bootstrap || !isWebuiChatEnabled() || !validWorkbenchRequest(target)) return { ok: false };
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
      const store = deps.previewStore?.();
      const history = store && editorScope(store, bootstrap, nativeId, id, () =>
        current() && store === deps.previewStore?.()
        && bindings.getByCoworkSessionId(id)?.dshSessionId === nativeId
        && bindings.getByDshSessionId(nativeId)?.coworkSessionId === id);
      return await workbench.open(
        owner,
        url,
        target,
        nativeId,
        current,
        ...(history ? [{ allowInitialTab, history }] : allowInitialTab ? [{ allowInitialTab: true }] : []),
      );
    } catch {
      return { ok: false };
    }
  });
  const workspaceSession = (app: DshBootstrap, id: string) =>
    app.workbench.mountedSession(id) ?? app.previewWorkbench?.commandSession?.(id);
  ipcMain.handle(WorkbenchIpc.ModelSource, async (event, viewId: string): Promise<WorkbenchModelSource> => {
    const app = deps.getBootstrap();
    const unknown = WorkbenchModelSource.Unknown;
    if (!sender(event) || !app || typeof viewId !== 'string') return unknown;
    const sessionId = workspaceSession(app, viewId);
    if (!sessionId) return unknown;
    try {
      const source = await app.hostManager.getClient().callOps<WorkbenchModelSource>(
        DshOpsAction.WorkbenchModelSource, { sessionId }, AbortSignal.timeout(3_000),
      );
      return sender(event) && app === deps.getBootstrap() && workspaceSession(app, viewId) === sessionId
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
    const sessionId = workspaceSession(app, viewId);
    if (!sessionId) return null;
    try {
      const result = await app.hostManager.getClient().callOps<PluginToolChoice[]>(
        DshOpsAction.PluginToolChoices, { sessionId, id, mode }, AbortSignal.timeout(4_000),
      );
      if (!sender(event) || app !== deps.getBootstrap() || workspaceSession(app, viewId) !== sessionId) return null;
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
    const sessionId = workspaceSession(app, id);
    if (!sessionId) return null;
    try {
      const entries = await app.hostManager.getClient().listCommands(sessionId, AbortSignal.timeout(4_000));
      if (!sender(event) || deps.getBootstrap() !== app || workspaceSession(app, id) !== sessionId) return null;
      return workbenchCommands(entries);
    } catch {
      return null;
    }
  });
  ipcMain.on(WorkbenchIpc.Resize, (event, id: string, top: number, left?: number, bottom?: number, right?: number) => {
    if (!sender(event)) return;
    const bootstrap = deps.getBootstrap();
    bootstrap?.workbench.resize(id, top);
    bootstrap?.previewWorkbench?.resize(id, top, left, bottom, right);
  });
  ipcMain.on(WorkbenchIpc.Hide, (event, id: string) => {
    if (!sender(event)) return;
    const bootstrap = deps.getBootstrap();
    bootstrap?.workbench.hide(id);
    bootstrap?.previewWorkbench?.hide(id);
  });
  ipcMain.handle(WorkbenchIpc.Detach, (event, id: string) => {
    return !!sender(event) && !!deps.getBootstrap()?.workbench.detach(id);
  });

  // Prewarm only under the same version, device and account rules as the UI.
  const warmDefaultWorkbench = () => {
    try {
      const owner = deps.getWindow();
      if (!owner || owner.isDestroyed() || !deps.previewStore?.() || !deps.rollout.preferences()) return false;
      if (!warm(owner)) return false;
      owner.webContents.send(WorkbenchIpc.PreviewWarmed);
      return true;
    } catch {
      // An optional preview must never interrupt Host or scheduler startup.
      return false;
    }
  };
  return { warmDefaultWorkbench, ensurePluginCatalog: () => warm(deps.getWindow(), true) };
}
