import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { BaseWindow, type BrowserWindow, type IpcMainEvent, session, shell, type WebContents, WebContentsView } from 'electron';

import { DSH_ECOSYSTEM_PARTITION } from '../../../shared/dshEngine/hostConstants';
import { isResultPanel, PLUGIN_PANEL_ARGUMENT } from '../../../shared/dshEngine/pluginPanel';
import {
  isUnifiedRightSidebarEnabled,
  type RightSidebarAgentBrowserCommandRequest,
  type RightSidebarCloseConfirmRequest,
  type RightSidebarGuideInvokeRequest,
  type RightSidebarGuideQueryRequest,
  type RightSidebarLayoutState,
  type RightSidebarRect,
  type RightSidebarSlotBoundsReport,
  RightSidebarSlotIpc,
  type RightSidebarSlotLifecycleReport,
  sanitizeAgentBrowserCommand,
  sanitizeCloseConfirmRequest,
  sanitizeGuideInvokeRequest,
  sanitizeGuideQueryRequest,
  sanitizeRightSidebarLayout,
  sanitizeSlotBoundsReport,
  sanitizeSlotLifecycleReport,
  UNIFIED_RIGHTBAR_ARGUMENT,
} from '../../../shared/dshEngine/rightSidebarSlots';
import { BETTER_SIDEBAR_FILES, isPreviewSidebarTab, SessionExtensionIpc } from '../../../shared/dshEngine/sessionExtensions';
import { WEB_UI_LOG_TAG, webUiDiagnostic, WebUiPhase, WebUiSource, WebUiSurface } from '../../../shared/dshEngine/webUiDiagnostics';
import {
  CUA_TEXTURE_ARGUMENT,
  PREVIEW_ARGUMENT,
  PreviewAction,
  type PreviewCatalog,
  PreviewCoverAction,
  previewInteraction,
  type PreviewTurnCommand,
  PreviewTurnCommandKind,
  type PreviewTurnFooterState,
  WorkbenchIpc,
  type WorkbenchNavigation,
  WorkbenchPlacement,
  type WorkbenchRequest,
  type WorkbenchResult,
  type WorkbenchTab,
} from '../../../shared/dshEngine/workbench';
import { t } from '../../i18n';
import type { CuaPresentation } from './cuaPresentation';
import { DshLayout } from './desktopLayout';
import { validPreviewDrop } from './previewDrop';
import { type PluginScope, PreviewPluginAccess } from './previewPluginAccess';
import { previewRequestAllowed } from './previewPolicy';
import { matchesQuestion } from './previewQuestions';
import { bundledPreviewAsset } from './previewReact';
import { isSidebarRoute, sidebarResponse } from './previewSidebar';
import { type PreviewActions, PreviewTransport } from './previewTransport';
import { WorkbenchDiagnostics, WorkbenchOutcome } from './workbenchDiagnostics';
import { WorkbenchEditorLinks } from './workbenchEditorLinks';
import { sanitizeRuntimeSessionCatalog, workbenchExternalUrl, workbenchOriginMatches, workbenchTabs } from './workbenchPolicy';
import { holdWorkbenchFrame } from './workbenchSwitchFrame';

// These views own their crash recovery. The app-wide reload handler runs
// before the webContents event and could otherwise reload a revoked session.
const previewContents = new WeakSet<WebContents>();

// Request a compositor frame at the new size, then one after the responsive
// panel has measured it. Never hold up the window for an unresponsive client.
async function waitForResizedPreview(wc: WebContents): Promise<void> {
  const pixel = { x: 0, y: 0, width: 1, height: 1 };
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, 300); });
  try {
    await Promise.race([deadline, (async () => {
      await wc.capturePage(pixel);
      await wc.capturePage(pixel);
    })()]);
  } catch {
    // A failed readback must also restore the live view.
  } finally {
    clearTimeout(timer!);
  }
}

// Electron can keep a partition alive after its WebContents is destroyed.
// These long-lived handlers must never capture the view or its account.
const denyPreviewPermission = () => false;
const denyPreviewRequest = (_wc: WebContents, _permission: string, reply: (allowed: boolean) => void) => reply(false);
const preventPreviewDownload = (event: Electron.Event) => event.preventDefault();

export function isWorkbenchPreviewContents(contents: WebContents): boolean {
  return previewContents.has(contents);
}

interface Mount {
  owner: BrowserWindow;
  id: string;
  sessionId: string;
  top: number;
  left: number;
  bottom: number;
  right: number;
  coverRevision: number;
  coverPending?: boolean;
  stagingResize?: boolean;
  needsAttach: boolean;
  sidebarFiles?: boolean;
  productNavigation?: string;
  pluginOnly?: boolean;
  source: WebUiSource;
  closing?: boolean;
  pendingTurnMeta?: PreviewTurnFooterState;
  confirmed: boolean;
  canOpen?: (id: string) => boolean;
  actions?: PreviewActions;
  plugins?: PreviewPluginAccess;
  current: () => boolean;
}

interface Navigation {
  request: WorkbenchNavigation;
  sent: boolean;
  capturing: boolean;
  awaitingLayout: boolean;
  reveal?: () => void;
  finish: (result: WorkbenchResult, reason?: WorkbenchOutcome) => void;
}

export interface DshWorkbenchRightSidebarBridge {
  onContainerChanged(): void;
  onLayoutReport(sessionId: string, layout: RightSidebarLayoutState): void;
  onBoundsReport(report: RightSidebarSlotBoundsReport): void;
  onLifecycleReport(report: RightSidebarSlotLifecycleReport): void;
  onCloseConfirmRequest(request: RightSidebarCloseConfirmRequest): void;
  onGuideQuery(request: RightSidebarGuideQueryRequest): void;
  onGuideInvoke(request: RightSidebarGuideInvokeRequest): void;
  onAgentBrowserCommand(request: RightSidebarAgentBrowserCommandRequest): void;
}

// One page per DSH Host. Moving its native view preserves the plugin's own
// session, unsent drafts and editor state. Never give this page the app preload.
export class DshWorkbench {
  readonly diagnostics = new WorkbenchDiagnostics();
  private view: WebContentsView | null = null;
  private standalone: BaseWindow | null = null;
  private mount: Mount | null = null;
  private boundOwner: BrowserWindow | null = null;
  private pending: Navigation | null = null;
  private pendingTab?: { id: string; finish: (opened: boolean) => void };
  private ready = false;
  private canQueuePreview = false;
  private tabs: WorkbenchTab[] = [];
  private origin = '';
  private previewCurrent?: () => boolean;
  private transport?: PreviewTransport;
  private retainPreview = false;
  private pluginPanel = false;
  private rightSidebarBridge: DshWorkbenchRightSidebarBridge | null = null;

  constructor(
    private readonly title: string,
    private readonly onRuntimeCatalog?: (payload: unknown) => void,
    private readonly presentation?: CuaPresentation,
    private readonly editorLinks = new WorkbenchEditorLinks(),
    private readonly runtimeDir?: string,
  ) {}

  private ensureView(url: string, preview?: () => boolean, pluginPanel = false): WebContentsView {
    const origin = new URL(url).origin;
    if (!workbenchOriginMatches(url, origin)) throw new Error('Invalid DSH origin');
    if (this.view?.webContents && this.origin === origin && !this.view.webContents.isDestroyed()
      && this.pluginPanel === pluginPanel && !!this.previewCurrent === !!preview && (!this.previewCurrent || this.previewCurrent())) return this.view;
    this.dispose();
    this.previewCurrent = preview;
    this.pluginPanel = pluginPanel;
    if (preview) this.diagnostics.startView();
    const view = new WebContentsView({ webPreferences: {
      ...(preview ? {
        // A preview gets a fresh, non-persistent partition. Electron retains the
        // partition after the view closes, so its HTTP cache cannot be reused.
        session: session.fromPartition(`lobster-preview-${randomUUID()}`, { cache: false }),
        additionalArguments: [
          PREVIEW_ARGUMENT,
          ...(pluginPanel ? [PLUGIN_PANEL_ARGUMENT] : []),
          ...(!pluginPanel && this.presentation ? [CUA_TEXTURE_ARGUMENT] : []),
          ...(!pluginPanel && isUnifiedRightSidebarEnabled() ? [UNIFIED_RIGHTBAR_ARGUMENT] : []),
        ],
        backgroundThrottling: false,
        // A hidden navigation must not commit the host composer's IME preedit.
        // Explicit native input receives focus after selection.
        focusOnNavigation: false,
      } : { partition: DSH_ECOSYSTEM_PARTITION }),
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      preload: path.join(__dirname, 'dshWorkbenchPreload.js'),
    } });
    this.view = view;
    this.origin = origin;
    const wc = view.webContents;
    const pluginLinks = new Map<string, string>();
    if (!preview) {
      const web = wc.session.webRequest;
      web.onBeforeRequest({ urls: ['http://127.0.0.1/_dsh/*/launch'] }, (request, done) => {
        const mount = this.mount;
        const body = request.uploadData?.[0]?.bytes;
        if (!body || request.uploadData?.length !== 1 || request.method !== 'POST'
          || request.webContentsId !== wc.id || request.frame !== wc.mainFrame || !mount?.confirmed || !mount.plugins) {
          done({});
          return;
        }
        void mount.plugins.historyLaunch(request.url, body).then(redirectURL => {
          if (this.mount !== mount || !mount.confirmed || !mount.current()) return done({ cancel: true });
          done(redirectURL ? { redirectURL } : {});
        }).catch(() => done({ cancel: true }));
      });
      wc.once('destroyed', () => {
        if (!this.view || this.view === view) web.onBeforeRequest(null);
      });
    }
    if (preview) {
      previewContents.add(wc);
      // A plugin can open an editor directly inside a card. Never evict its
      // document, an in-progress selection, or a manually scrolled transcript.
      const retain = () => {
        if (this.view === view) this.retainPreview = true;
        wc.off('before-mouse-event', onMouse);
        wc.off('before-input-event', retain);
      };
      const onMouse = (_: unknown, mouse: Electron.MouseInputEvent) => {
        if (mouse.type === 'mouseDown' || mouse.type === 'mouseWheel') retain();
      };
      wc.on('before-mouse-event', onMouse);
      wc.once('before-input-event', retain);
      wc.session.setPermissionRequestHandler(denyPreviewRequest);
      wc.session.setPermissionCheckHandler(denyPreviewPermission);
      wc.session.on('will-download', preventPreviewDownload);
      // Native settings can temporarily unmount the view. Keep the same
      // account's read subscriptions alive while it is hidden.
      const partition = wc.session;
      const detach = this.presentation?.bind(id => {
        const mount = this.mount;
        if (this.view !== view || wc.isDestroyed() || !preview() || !mount?.confirmed || !mount.current()
          || mount.sessionId !== id || !mount.actions?.canOpen(id) || !workbenchOriginMatches(wc.getURL(), origin)) return;
        return wc.mainFrame;
      });
      const transport = new PreviewTransport(
        () => this.view === view ? this.mount?.actions : undefined,
        () => this.mount?.confirmed ? this.mount.sessionId : undefined,
        this.presentation,
      );
      this.transport = transport;
      partition.protocol.handle('http', request => {
        if (this.view !== view || !preview()) return Response.error();
        const url = new URL(request.url);
        if (url.origin !== origin || (url.pathname.startsWith('/_dsh/') && request.method !== 'GET' && request.method !== 'HEAD')) {
          return this.mount?.plugins?.handle(request, (outgoing = request) => partition.fetch(outgoing, {
            bypassCustomProtocolHandlers: true, redirect: 'error',
          })) ?? Response.error();
        }
        if (isSidebarRoute(url)) {
          return sidebarResponse(request, outgoing => partition.fetch(outgoing, {
            bypassCustomProtocolHandlers: true, redirect: 'error',
          }), () => this.view === view && preview() ? this.mount?.actions : undefined,
          () => this.mount?.confirmed ? this.mount.sessionId : undefined,
          () => !!this.mount?.sidebarFiles && this.tabs.some(tab => tab.id === BETTER_SIDEBAR_FILES));
        }
        const forward = (outgoing = request) => partition.fetch(outgoing, { bypassCustomProtocolHandlers: true });
        const asset = bundledPreviewAsset(this.runtimeDir, url, request.method);
        if (asset) return asset.catch(() => this.view === view && preview() ? forward() : Response.error());
        return transport.handle(request, forward);
      });
      partition.webRequest.onBeforeRequest((request, callback) => {
        const allowed = this.view === view && preview() && (previewRequestAllowed(origin, request, () => {
          const mount = this.mount;
          // partition.fetch replays the same POST without a renderer frame.
          const fromPanel = request.webContentsId === wc.id && request.frame === wc.mainFrame;
          const forwarded = request.webContentsId === undefined && !request.frame;
          return (fromPanel || forwarded) && mount?.confirmed && mount.current() && mount.sessionId && mount.canOpen?.(mount.sessionId)
            ? mount.sessionId : undefined;
        }) || this.mount?.plugins?.accepts(request));
        callback({ cancel: !allowed });
      });
      // Electron omits the browser Origin on a protocol-handler re-fetch.
      // The handler verifies the initiating origin/referrer and capability
      // before reissuing a control request in this isolated partition.
      partition.webRequest.onBeforeSendHeaders((request, callback) => {
        const headers = request.requestHeaders;
        // DSH Web gzips its large startup batches on demand. On loopback the
        // compression costs more time than it saves transferring those bytes.
        if (request.method === 'GET' && request.url.startsWith(origin + '/plugins/??')) {
          const encoding = Object.keys(headers).find(key => key.toLowerCase() === 'accept-encoding');
          headers[encoding ?? 'Accept-Encoding'] = 'identity';
        }
        if (workbenchOriginMatches(request.url, origin)
          && (this.mount?.plugins?.accepts(request)
            || (request.method === 'POST' && isSidebarRoute(new URL(request.url))))) {
          headers.Origin = origin;
        }
        callback({ requestHeaders: headers });
      });
      wc.once('destroyed', () => {
        detach?.();
        partition.webRequest.onBeforeRequest(null);
        partition.webRequest.onBeforeSendHeaders(null);
        partition.protocol.unhandle('http');
      });
    }
    const valid = (event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>) => this.view === view && event.sender === wc
      && event.senderFrame === wc.mainFrame && workbenchOriginMatches(wc.getURL(), origin);
    const lost = (reason: WorkbenchOutcome) => {
      if (this.view !== view) return;
      if (preview) {
        if (this.pending) this.pending.finish({ ok: false }, reason);
        else if (!this.mount?.closing) this.diagnostics.record(reason);
      }
      this.dispose();
    };
    const canOpenExternal = () => this.view === view
      && workbenchOriginMatches(wc.getURL(), origin)
      && (preview
        ? preview() && !!this.mount?.confirmed && this.mount.current()
        : (!!this.mount?.confirmed && this.mount.current())
          || (!!this.standalone && !this.standalone.isDestroyed()));
    const openExternal = (next: unknown) => {
      if (!canOpenExternal()) return;
      const external = workbenchExternalUrl(next, origin);
      if (!external) return;
      void shell.openExternal(external).catch(error => {
        console.warn('[DshWorkbench] Failed to open external URL:', error);
      });
    };
    wc.setWindowOpenHandler(details => {
      openExternal(details?.url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, next) => {
      if (workbenchOriginMatches(next, origin)) return;
      event.preventDefault();
      if ((event as { isMainFrame?: boolean }).isMainFrame !== false) openExternal(next);
    });
    wc.on('will-redirect', (event, next, _inPlace, main) => {
      if (main && !workbenchOriginMatches(next, origin)) event.preventDefault();
    });
    // A cold page may still be loading plugins. Its sandboxed preload can
    // already hold the latest requested navigation until the client connects.
    if (preview) wc.on('dom-ready', () => {
      if (this.view !== view || !preview()
        || !workbenchOriginMatches(wc.getURL(), origin)) return;
      this.canQueuePreview = true;
      this.sendPending();
    });
    wc.on('did-start-navigation', (_event, _next, inPlace, main) => {
      if (!main || inPlace || this.view !== view) return;
      if (preview && this.mount?.confirmed) return lost(WorkbenchOutcome.Navigation);
      this.ready = false;
      this.canQueuePreview = false;
      this.tabs = [];
      if (this.mount) this.mount.confirmed = false;
      if (this.pending?.sent) this.pending.finish({ ok: false });
    });
    wc.once('destroyed', () => lost(WorkbenchOutcome.Destroyed));
    wc.once('render-process-gone', () => lost(WorkbenchOutcome.RendererGone));
    if (preview) wc.ipc.handle(WorkbenchIpc.CanOpenPreviewSession, (event, id: unknown) => {
      try {
        return valid(event) && typeof id === 'string' && !!this.mount?.current() && !!this.mount.canOpen?.(id);
      } catch {
        return false;
      }
    });
    const visibleComposer = (event: IpcMainEvent, navigation: unknown) => {
      const mount = this.mount;
      return valid(event) && mount?.productNavigation && navigation === mount.productNavigation
        && this.commandSession(mount.id) && view.getVisible() && !mount.owner.webContents.isDestroyed()
        ? mount : null;
    };
    if (preview) wc.ipc.on(WorkbenchIpc.PreviewAttachment, (event, navigation: unknown, hint: unknown) => {
      const mount = visibleComposer(event, navigation);
      if (!mount || typeof hint !== 'string' || hint.length > 4096 || hint.includes('\0') || !path.isAbsolute(hint)) return;
      mount.owner.webContents.send(WorkbenchIpc.PreviewInteraction, mount.id, { attachmentHint: hint });
    });
    if (preview) wc.ipc.on(WorkbenchIpc.PreviewDrop, (event, navigation: unknown, files: unknown) => {
      const mount = visibleComposer(event, navigation);
      if (!mount || !validPreviewDrop(files, path.isAbsolute)) return;
      mount.owner.webContents.send(WorkbenchIpc.PreviewInteraction, mount.id, { droppedFiles: files });
    });
    if (preview) wc.ipc.on(WorkbenchIpc.PreviewDocument, async (event, id, file) => {
      const mount = this.mount;
      if (!mount?.actions?.documentPath || !id || id !== mount.sessionId || typeof file !== 'string') return;
      const active = () => valid(event) && this.mount === mount && mount.confirmed && !this.pending
        && mount.current() && mount.canOpen?.(id) && !mount.owner.webContents.isDestroyed();
      if (!active()) return;
      const documentPath = await mount.actions.documentPath(id, file).catch((): null => null);
      if (active()) mount.owner.webContents.send(WorkbenchIpc.PreviewInteraction, mount.id, { documentPath });
    });
    if (preview) wc.ipc.on(WorkbenchIpc.PreviewInteraction, (event, id, input) => {
      const mount = this.mount;
      if (!valid(event) || !mount?.confirmed || !id || id !== mount.sessionId || !mount.current() || !mount.canOpen?.(id)) return;
      const value = previewInteraction(input);
      if (value && 'question' in value && value.question) {
        const card = value.question;
        // Blocking CUA prompts reuse the same question ID across applications.
        // Only the main process may bind a card to a live local event.
        const matches = mount.actions?.questions?.(id).filter(item => matchesQuestion(item, card));
        if (matches?.length !== 1) return;
        card.requestId = matches[0].requestId;
      }
      if (value && (('pluginPanelOpen' in value && value.pluginPanelOpen) || 'draft' in value
        || ('question' in value && value.question))) this.retainPreview = true;
      if (value && 'pluginPanelOpen' in value && !value.pluginPanelOpen) mount.sidebarFiles = false;
      if (value) mount.owner.webContents.send(WorkbenchIpc.PreviewInteraction, mount.id, value);
    });
    if (preview) wc.ipc.on(WorkbenchIpc.PreviewAction, (event, action) => {
      const mount = this.mount;
      if (!valid(event) || !mount?.confirmed || !mount.current() || !Object.values(PreviewAction).includes(action)) return;
      mount.owner.webContents.send(WorkbenchIpc.PreviewAction, mount.id, action);
    });
    if (preview) {
      const allowRightSidebar = (event: IpcMainEvent, sessionId: string) => {
        const mount = this.mount;
        return valid(event) && !!mount?.confirmed && mount.sessionId === sessionId
          && mount.current() && !!mount.canOpen?.(sessionId);
      };
      wc.ipc.on(RightSidebarSlotIpc.ReportLayout, (event, sessionId: unknown, rawLayout: unknown) => {
        if (typeof sessionId !== 'string' || !allowRightSidebar(event, sessionId)) return;
        const layout = sanitizeRightSidebarLayout(rawLayout);
        if (layout) this.rightSidebarBridge?.onLayoutReport(sessionId, layout);
      });
      wc.ipc.on(RightSidebarSlotIpc.ReportSlotBounds, (event, rawReport: unknown) => {
        const report = sanitizeSlotBoundsReport(rawReport);
        if (report && allowRightSidebar(event, report.sessionId)) {
          this.rightSidebarBridge?.onBoundsReport(report);
        }
      });
      wc.ipc.on(RightSidebarSlotIpc.SlotLifecycle, (event, rawReport: unknown) => {
        const report = sanitizeSlotLifecycleReport(rawReport);
        if (report && allowRightSidebar(event, report.sessionId)) {
          this.rightSidebarBridge?.onLifecycleReport(report);
        }
      });
      wc.ipc.on(RightSidebarSlotIpc.RequestCloseConfirm, (event, rawReq: unknown) => {
        const req = sanitizeCloseConfirmRequest(rawReq);
        if (req && allowRightSidebar(event, req.sessionId)) {
          this.rightSidebarBridge?.onCloseConfirmRequest(req);
        }
      });
      wc.ipc.on(RightSidebarSlotIpc.GuideQuery, (event, rawReq: unknown) => {
        const req = sanitizeGuideQueryRequest(rawReq);
        if (req && allowRightSidebar(event, req.sessionId)) {
          this.rightSidebarBridge?.onGuideQuery(req);
        }
      });
      wc.ipc.on(RightSidebarSlotIpc.GuideInvoke, (event, rawReq: unknown) => {
        const req = sanitizeGuideInvokeRequest(rawReq);
        if (req && allowRightSidebar(event, req.sessionId)) {
          this.rightSidebarBridge?.onGuideInvoke(req);
        }
      });
      wc.ipc.on(RightSidebarSlotIpc.AgentBrowserCommand, (event, rawReq: unknown) => {
        const req = sanitizeAgentBrowserCommand(rawReq);
        if (req && allowRightSidebar(event, req.sessionId)) {
          this.rightSidebarBridge?.onAgentBrowserCommand(req);
        }
      });
    }
    if (preview) wc.ipc.on(WorkbenchIpc.PreviewTurnCommand, (event, command: unknown) => {
      const mount = this.mount;
      if (!valid(event) || !mount || !this.commandSession(mount.id) || !command || typeof command !== 'object') return;
      const item = command as Partial<PreviewTurnCommand>;
      if (item.kind === PreviewTurnCommandKind.ToggleSpeech
        && typeof item.messageId === 'string' && item.messageId.length > 0 && item.messageId.length <= 256
        && typeof item.text === 'string' && item.text.length > 0) {
        mount.owner.webContents.send(WorkbenchIpc.PreviewTurnCommand, mount.id, {
          kind: PreviewTurnCommandKind.ToggleSpeech,
          messageId: item.messageId,
          text: item.text.slice(0, 20_000),
        } satisfies PreviewTurnCommand);
      } else if (item.kind === PreviewTurnCommandKind.RefreshTurnUsage
        && typeof item.userMessageId === 'string' && item.userMessageId.length > 0 && item.userMessageId.length <= 256) {
        mount.owner.webContents.send(WorkbenchIpc.PreviewTurnCommand, mount.id, {
          kind: PreviewTurnCommandKind.RefreshTurnUsage,
          userMessageId: item.userMessageId,
        } satisfies PreviewTurnCommand);
      }
    });
    wc.ipc.on(WorkbenchIpc.Ready, event => {
      if (!valid(event)) return;
      this.ready = true;
      if (preview) this.diagnostics.ready();
      if (preview && !this.mount && !this.pending) {
        wc.setBackgroundThrottling?.(true);
      }
      this.sendPending();
    });
    wc.ipc.on(WorkbenchIpc.Reply, (event, reply) => {
      if (!valid(event)) return;
      if (preview && this.pendingTab && reply?.id === this.pendingTab.id) {
        this.pendingTab.finish(reply.matched === true && reply.tabMatched === true);
        return;
      }
      const nav = this.pending;
      if (!this.ready || !nav?.sent || nav.reveal || reply?.id !== nav.request.id) {
        if (preview) this.diagnostics.staleReply();
        return;
      }
      // React layout and the DSH selection can finish in either order. Keep
      // the child hidden and recheck the live binding at the later of the two.
      const reveal = () => {
        const targetId = nav.request.sessionId;
        if (!this.mount?.current() || reply.matched !== true
          || (preview && targetId && !this.mount.canOpen?.(targetId))) {
          nav.finish({ ok: false }, reply.matched === true ? WorkbenchOutcome.AccessChanged : WorkbenchOutcome.Rejected);
          return;
        }
        // The preview's session selection and live page catalog are reported by
        // different plugins. Selection can finish before or after discovery.
        if (!preview) this.tabs = workbenchTabs(reply.tabs);
        const tabMissing = !!nav.request.tabId && (reply.tabMatched !== true
          || !this.tabs.some(tab => tab.id === nav.request.tabId));
        this.mount.confirmed = true;
        const mounted = this.mount;
        mounted.productNavigation = nav.request.preview?.nativeInput === false ? nav.request.id : undefined;
        if (mounted.actions?.pluginScope && mounted.sessionId && !mounted.plugins) {
          mounted.plugins = new PreviewPluginAccess(origin, mounted.actions.pluginScope(mounted.sessionId,
            () => this.view === view && this.mount === mounted && mounted.confirmed), pluginLinks, this.editorLinks);
        }
        if (nav.request.preview) this.syncSidebars(mounted);
        if (mounted.pendingTurnMeta) {
          wc.send(WorkbenchIpc.PreviewTurnMeta, mounted.pendingTurnMeta);
          mounted.pendingTurnMeta = undefined;
        }
        // The launcher belongs to the Electron window. Reveal a guest only
        // for the selected card, or after the requested tab confirms it opened.
        const panel = nav.request.preview?.panel;
        view.setVisible(!panel || isResultPanel(panel.source));
        this.rightSidebarBridge?.onContainerChanged();
        if (!nav.request.preview || nav.request.preview.nativeInput) wc.focus();
        nav.finish({
          ok: true,
          tabMissing,
          tabs: this.tabs,
          ...(nav.request.preview?.unifiedRightbar ? { unifiedRightbar: true } : {}),
        });
      };
      if (nav.awaitingLayout) nav.reveal = reveal;
      else reveal();
    });
    wc.ipc.on(SessionExtensionIpc.RuntimeCatalog, (event, payload) => {
      if (!valid(event)) return;
      if (preview) {
        const catalog = sanitizeRuntimeSessionCatalog(payload);
        if (!catalog?.hasTabsInfo || !preview()) return;
        // The preview can serve the read-only explorer. Other Better Sidebar
        // panes require separate authority (Git writes, prompts or subagents).
        const tabs = catalog.tabs.filter(tab => isPreviewSidebarTab(tab.id));
        this.onRuntimeCatalog?.({ ...payload, tabs });
        this.tabs = tabs.map(({ id, title }) => ({
          id, title: id === BETTER_SIDEBAR_FILES ? t('workbenchBetterSidebar', { title }) : title,
        }));
        const mount = this.mount;
        if (mount && !this.tabs.some(tab => tab.id === BETTER_SIDEBAR_FILES)) mount.sidebarFiles = false;
        if (mount && this.commandSession(mount.id)) {
          mount.owner.webContents.send(WorkbenchIpc.PreviewInteraction, mount.id, { tabs: this.tabs });
        }
        return;
      }
      this.onRuntimeCatalog?.(payload);
    });
    // DSH Pocket otherwise treats the pane beside our sidebar as a phone
    // under 1024px, overlaying its drawer toggle on the conversation title.
    const entry = new URL(url);
    if (preview) entry.searchParams.set(DshLayout.Query, DshLayout.Desktop);
    view.setVisible(false);
    void wc.loadURL(preview ? entry.href : url).catch(() => lost(WorkbenchOutcome.LoadFailed));
    return view;
  }

  private bindOwner(owner: BrowserWindow): void {
    if (this.boundOwner === owner) return;
    this.unbindOwner();
    this.boundOwner = owner;
    owner.once('closed', this.ownerGone);
    owner.webContents.on('did-start-navigation', this.ownerNavigation);
    owner.webContents.once('render-process-gone', this.ownerGone);
  }

  private unbindOwner(): void {
    const owner = this.boundOwner;
    if (!owner) return;
    this.boundOwner = null;
    owner.off('closed', this.ownerGone);
    if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) {
      owner.webContents.off('did-start-navigation', this.ownerNavigation);
      owner.webContents.off('render-process-gone', this.ownerGone);
    }
  }

  get hasLiveClient(): boolean {
    return !!this.view?.webContents && !this.view.webContents.isDestroyed() && (this.previewCurrent?.() ?? true);
  }

  warm(owner: BrowserWindow, url: string, current: () => boolean, source: WebUiSource = WebUiSource.Prewarm): boolean {
    if (!current() || owner.isDestroyed()) return false;
    const previous = this.view;
    // Registration discovery needs the plugin slots only. Do not render a
    // second conversation or composer in its unmounted background client.
    if (this.ensureView(url, current, source === WebUiSource.Catalog) !== previous) {
      console.log(`[${WEB_UI_LOG_TAG}] ` + webUiDiagnostic(WebUiSurface.Background, source, WebUiPhase.Request));
    }
    this.bindOwner(owner);
    return true;
  }

  // Home is reported separately from hide(), which is also used for dialogs,
  // drag overlays and task switches. A late timer cannot close a remounted view.
  releaseIdle(owner: BrowserWindow): boolean {
    if (!this.view || !this.ready || !this.previewCurrent?.() || this.boundOwner !== owner
      || this.mount || this.pending || this.pendingTab || this.retainPreview || this.presentation) return false;
    this.dispose();
    return true;
  }

  takeOpeningSequence(sessionId: string) {
    return this.transport?.takeOpeningSequence(sessionId);
  }

  followSubmission(owner: BrowserWindow, viewId: string): void {
    const mount = this.mount;
    if (!mount?.productNavigation || mount.owner !== owner || !this.commandSession(viewId)) return;
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(WorkbenchIpc.PreviewSubmitted, mount.productNavigation);
  }

  sendTurnMeta(viewId: string, state: PreviewTurnFooterState): void {
    if (!this.previewCurrent || !this.view || this.view.webContents.isDestroyed()) return;
    if (this.mountedSession(viewId) !== null) {
      this.view.webContents.send(WorkbenchIpc.PreviewTurnMeta, state);
      return;
    }
    if (this.mount?.id === viewId && this.mount.current()) {
      this.mount.pendingTurnMeta = state;
    }
  }

  commitPreview(owner: BrowserWindow, viewId: string): void {
    const nav = this.pending;
    if (!nav?.awaitingLayout || this.mount?.owner !== owner || this.mount.id !== viewId) return;
    nav.awaitingLayout = false;
    if (this.mount.needsAttach) this.layout();
    nav.reveal?.();
  }

  private sendPending(): void {
    const nav = this.pending;
    if ((!this.ready && !this.canQueuePreview) || !nav || nav.sent || nav.capturing) return;
    if (!this.mount?.current() || !this.view) {
      nav.finish({ ok: false }, WorkbenchOutcome.AccessChanged);
      return;
    }
    nav.sent = true;
    this.view.webContents.send(WorkbenchIpc.Navigate, nav.request);
  }

  private cancel(reason: WorkbenchOutcome = WorkbenchOutcome.Dismissed): void {
    this.pendingTab?.finish(false);
    if (this.pending?.sent && this.view?.webContents && !this.view.webContents.isDestroyed() && !this.view.webContents.isCrashed?.()) {
      this.view.webContents.send(WorkbenchIpc.Navigate, null);
    }
    this.pending?.finish({ ok: false }, reason);
  }

  open(
    owner: BrowserWindow,
    url: string,
    target: WorkbenchRequest,
    sessionId: string,
    current: () => boolean,
    options?: {
      allowInitialTab?: boolean; preview?: PreviewCatalog; left?: number; bottom?: number; right?: number;
      staged?: boolean; pluginOnly?: boolean;
      canOpen?: (id: string) => boolean; actions?: PreviewActions; history?: PluginScope;
    },
  ): Promise<WorkbenchResult> {
    const started = performance.now();
    const { viewId, top, tabId } = target;
    const reject = () => {
      if (options?.preview) this.diagnostics.record(WorkbenchOutcome.AccessChanged, started);
      this.hide(viewId);
      return Promise.resolve({ ok: false });
    };
    if (!current() || !!options?.pluginOnly !== !!options?.preview?.panel) return reject();
    const source = options?.preview?.panel?.source ?? (!options?.preview ? WebUiSource.Workbench
      : sessionId ? WebUiSource.History : WebUiSource.HomeChat);
    const surface = options?.pluginOnly ? WebUiSurface.Panel : WebUiSurface.Chat;
    const log = (phase: WebUiPhase) =>
      console.log(`[${WEB_UI_LOG_TAG}] ` + webUiDiagnostic(surface, source, phase, tabId));
    log(WebUiPhase.Request);
    const view = this.ensureView(url, options?.preview ? current : undefined, options?.pluginOnly);
    if (options?.preview) view.webContents.setBackgroundThrottling?.(false);
    const attached = this.mount?.id === viewId;
    if (attached && (this.mount?.sessionId !== sessionId || this.mount.owner !== owner)) return reject();
    const tabAllowed = !tabId
      || (attached && this.mount?.confirmed && this.tabs.some(tab => tab.id === tabId))
      || (!attached && options?.allowInitialTab === true);
    if (!tabAllowed) return reject();
    if (options?.preview && (options.preview.nativeInput || tabId)) this.retainPreview = true;
    const previous = this.mount;
    const hold = options?.staged && options.preview?.nativeInput === false && previous?.productNavigation
      && previous.owner === owner && previous.sessionId !== sessionId && previous.confirmed && !previous.stagingResize
      && !owner.isDestroyed() && view.getVisible() && previous.current() && previous.canOpen?.(previous.sessionId);
    this.cancel(WorkbenchOutcome.Superseded);
    if (attached) {
      this.mount.confirmed = false;
      this.mount.stagingResize = false;
      this.mount.coverRevision++;
      this.mount.coverPending = false;
      this.mount.sidebarFiles = false;
    } else {
      const reuse = options?.preview && previous?.owner === owner && this.view === view && !owner.isDestroyed();
      if (!reuse) {
        this.unmount(true);
        this.closeWindow();
      }
      this.mount = {
        owner, id: viewId, top, left: options?.left ?? 0, bottom: options?.bottom ?? 0, right: options?.right ?? 0,
        sessionId, current, confirmed: false, coverRevision: 0, needsAttach: !reuse || previous.needsAttach,
        canOpen: options?.canOpen, actions: options?.actions, pluginOnly: options?.pluginOnly, source,
      };
      if (reuse) {
        if (!owner.webContents.isDestroyed()) owner.webContents.send(WorkbenchIpc.Closed, previous.id);
      } else {
        this.bindOwner(owner);
        owner.on('resize', this.layout);
      }
    }
    if (options?.history && this.mount) {
      this.mount.plugins = new PreviewPluginAccess(this.origin, options.history, undefined, this.editorLinks);
    }
    if (!hold) view.setVisible(false);
    // Start the read as soon as the binding is known. On cold open the
    // native client can ask for the list before posting its Ready signal.
    if (options?.preview && sessionId) this.transport?.prepareList(sessionId);
    // A staged Home request does not know the composer bounds yet.
    if (!options?.staged || !this.mount.needsAttach) this.resize(viewId, top);
    return new Promise(resolve => {
      const timer = setTimeout(() => this.cancel(WorkbenchOutcome.Timeout), 15_000);
      let release: (() => void) | undefined;
      this.pending = {
        request: { id: randomUUID(), sessionId, tabId, ...(options?.preview ? { preview: options.preview } : {}) },
        sent: false,
        capturing: !!hold,
        awaitingLayout: options?.staged === true,
        finish: (result, reason = WorkbenchOutcome.Rejected) => {
          clearTimeout(timer);
          release?.();
          this.pending = null;
          log(result.ok ? WebUiPhase.Mounted : WebUiPhase.Failed);
          if (options?.preview) this.diagnostics.record(result.ok ? WorkbenchOutcome.Mounted : reason, started);
          resolve(result);
        },
      };
      if (hold) {
        release = holdWorkbenchFrame(owner, view,
          () => current() && previous.current() && !!previous.canOpen?.(previous.sessionId),
          () => {
            if (!this.pending) return;
            this.pending.capturing = false;
            this.sendPending();
          });
      } else {
        this.sendPending();
      }
    });
  }

  // did-start-loading also fires for subframes created by a restored
  // Artifact webview. Only replacing the owner document ends its lease.
  private readonly ownerNavigation = (event: Electron.WebContentsDidStartNavigationEventParams) => {
    if (event.isMainFrame && !event.isSameDocument) this.ownerGone();
  };

  private readonly ownerGone = () => this.previewCurrent ? this.dispose() : this.unmount(true);

  private readonly layout = () => {
    const mount = this.mount;
    if (!mount || !this.view || mount.owner.isDestroyed()) return;
    const { width, height } = mount.owner.getContentBounds();
    const zoom = mount.owner.webContents.getZoomFactor();
    const x = this.previewCurrent ? Math.min(width, Math.max(0, Math.round(mount.left * zoom))) : 0;
    const y = Math.min(height, Math.max(this.previewCurrent ? 0 : 40, Math.ceil(mount.top * zoom)));
    if (this.previewCurrent && this.view.webContents.getZoomFactor() !== zoom) this.view.webContents.setZoomFactor(zoom);
    const bottom = this.previewCurrent ? Math.ceil(mount.bottom * zoom) : 0;
    const right = this.previewCurrent ? Math.ceil(mount.right * zoom) : 0;
    // Hidden native views can defer their first layout until shown on macOS.
    // Keep one edge in the window so Chromium paints at the final size while
    // the host displays the previous frame.
    this.view.setBounds({
      x: mount.stagingResize ? Math.max(0, width - 1) : x, y,
      width: Math.max(0, width - x - right), height: Math.max(0, height - y - bottom),
    });
    // On macOS a hidden child attached at 0 × 0 keeps that viewport until
    // first reveal. Size it before attaching so Chat can restore its anchor.
    if (mount.needsAttach) {
      mount.needsAttach = false;
      // Home detaches the transcript but keeps prewarmed Artifact and Word
      // views attached. Its loading placeholders must stay below those views.
      if (this.previewCurrent) mount.owner.contentView.addChildView(this.view, 0);
      else mount.owner.contentView.addChildView(this.view);
    }
    if (this.previewCurrent) this.rightSidebarBridge?.onContainerChanged();
  };

  setRightSidebarBridge(bridge: DshWorkbenchRightSidebarBridge | null): void {
    this.rightSidebarBridge = bridge;
  }

  getMountedViewId(): string | null {
    return this.mount?.confirmed && this.mount.current() ? this.mount.id : null;
  }

  getMountedSessionId(): string | null {
    return this.mount?.confirmed && this.mount.current() ? (this.mount.sessionId || null) : null;
  }

  isPreviewVisible(): boolean {
    return Boolean(this.previewCurrent && this.mount?.confirmed && !this.mount.stagingResize
      && this.mount.current() && this.view?.getVisible());
  }

  getPreviewBounds(): RightSidebarRect | null {
    const mount = this.mount;
    if (!this.previewCurrent || !mount?.confirmed || !mount.current() || !this.view || mount.owner.isDestroyed()) return null;
    if (mount.stagingResize || !this.view.getVisible()) return null;
    const { width, height } = mount.owner.getContentBounds();
    const zoom = mount.owner.webContents.getZoomFactor() || 1;
    const dipWidth = width / zoom;
    const dipHeight = height / zoom;
    const x = Math.min(dipWidth, Math.max(0, mount.left));
    const y = Math.min(dipHeight, Math.max(0, mount.top));
    const right = Math.max(0, mount.right);
    const bottom = Math.max(0, mount.bottom);
    const w = Math.max(0, dipWidth - x - right);
    const h = Math.max(0, dipHeight - y - bottom);
    return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
  }

  sendRightSidebarMessage(channel: RightSidebarSlotIpc, payload: unknown): void {
    if (!this.previewCurrent || !this.view || this.view.webContents.isDestroyed()) return;
    this.view.webContents.send(channel, payload);
  }

  // A WebContentsView always paints above the host's DOM. While a composer
  // popup is open, keep the same plugin page alive behind an in-memory still.
  async cover(id: string, covered: boolean | PreviewCoverAction): Promise<string | null> {
    const mount = this.mount;
    const view = this.view;
    if (!this.previewCurrent || !mount || !view || this.mountedSession(id) === null) return null;
    if (covered === false || covered === PreviewCoverAction.Show) {
      const revision = ++mount.coverRevision;
      mount.coverPending = false;
      if (mount.stagingResize) {
        await waitForResizedPreview(view.webContents);
        if (this.mount !== mount || this.view !== view || mount.coverRevision !== revision
          || this.mountedSession(id) === null) return null;
        mount.stagingResize = false;
        this.layout();
      }
      view.setVisible(true);
      this.rightSidebarBridge?.onContainerChanged();
      return null;
    }
    if (covered === PreviewCoverAction.StageResize) {
      if (!mount.coverPending) return null;
      mount.coverPending = false;
      mount.stagingResize = true;
      this.layout();
      return null;
    }
    if (covered === PreviewCoverAction.Hide) {
      if (!mount.coverPending) return null;
      mount.coverPending = false;
      view.setVisible(false);
      this.rightSidebarBridge?.onContainerChanged();
      return null;
    }
    const revision = ++mount.coverRevision;
    mount.coverPending = false;
    const frame = await view.webContents.capturePage().catch((): null => null);
    if (this.mount !== mount || this.view !== view || mount.coverRevision !== revision
      || this.mountedSession(id) === null) return null;
    const still = frame && !frame.isEmpty() ? frame.toDataURL() : null;
    if (covered === PreviewCoverAction.Capture) {
      mount.coverPending = true;
      return still;
    }
    view.setVisible(false);
    this.rightSidebarBridge?.onContainerChanged();
    return still;
  }

  private syncSidebars(mount: Mount): void {
    this.view?.webContents.send(WorkbenchIpc.PreviewSidebar, mount.left === 0, mount.right > 1);
  }

  resize(id: string, top: number, left?: number, bottom?: number, right?: number): void {
    if (this.mount && this.mount.id === id && Number.isFinite(top)) {
      const { left: previousLeft, right: previousRight } = this.mount;
      this.mount.top = top;
      if (this.previewCurrent && right !== undefined && Number.isFinite(right) && right >= 0) {
        // The trusted Artifact panel is replacing a standard plugin panel.
        // Mixed layouts are opened explicitly while the panel is already up.
        if (previousRight <= 1 && right > 1) this.mount.sidebarFiles = false;
        this.mount.right = right;
      }
      if (this.previewCurrent && bottom !== undefined && Number.isFinite(bottom) && bottom >= 0) {
        this.mount.bottom = bottom;
      }
      if (this.previewCurrent && left !== undefined && Number.isFinite(left) && left >= 0) {
        this.mount.left = left;
      }
      // Only notify when a panel crosses the visible boundary. The renderer
      // can report fractional gaps at non-default zoom and during transitions.
      if (this.previewCurrent && this.mount.confirmed && (
        (previousLeft === 0) !== (this.mount.left === 0) || (previousRight > 1) !== (this.mount.right > 1)
      )) this.syncSidebars(this.mount);
      this.layout();
    }
  }

  // On-demand views have no background session. An unattached plugin client
  // could consume a later tool result while its editor grants are suspended.
  // A user-initiated exit lets the editor veto unload for unsaved changes.
  closePlugin(owner: BrowserWindow, id: string): Promise<boolean> {
    const mount = this.mount;
    const wc = this.view?.webContents;
    if (!mount || !wc || wc.isDestroyed()) return Promise.resolve(true);
    if (!mount.pluginOnly || mount.owner !== owner || mount.id !== id || mount.closing) return Promise.resolve(false);
    mount.closing = true;
    return new Promise(resolve => {
      const finish = (closed: boolean) => {
        clearTimeout(timeout);
        wc.off('will-prevent-unload', prevented);
        wc.off('destroyed', destroyed);
        mount.closing = false;
        resolve(closed);
      };
      const prevented = () => finish(false);
      const destroyed = () => finish(true);
      const timeout = setTimeout(prevented, 5_000);
      wc.once('will-prevent-unload', prevented);
      wc.once('destroyed', destroyed);
      wc.close({ waitForBeforeUnload: true });
    });
  }

  hide(id: string): void {
    if (this.mount?.id !== id) return;
    const release = this.mount.pluginOnly;
    this.unmount(false);
    if (release) this.dispose();
  }

  private unmount(notify: boolean): void {
    this.cancel();
    if (!this.mount) return;
    const { owner, id, needsAttach } = this.mount;
    if (this.mount.confirmed) {
      console.log(`[${WEB_UI_LOG_TAG}] ` + webUiDiagnostic(
        this.mount.pluginOnly ? WebUiSurface.Panel : WebUiSurface.Chat, this.mount.source, WebUiPhase.Closed,
      ));
    }
    this.mount = null;
    owner.off('resize', this.layout);
    if (!this.previewCurrent) this.unbindOwner();
    if (!owner.isDestroyed()) {
      if (this.view && !needsAttach) owner.contentView.removeChildView(this.view);
      const wc = owner.webContents;
      if (!wc.isDestroyed() && notify) wc.send(WorkbenchIpc.Closed, id);
    }
    // Electron clears the WebContentsView.webContents property before its
    // destroyed event when closing via beforeunload.
    if (this.view?.webContents && !this.view.webContents.isDestroyed()) {
      this.view.setVisible(false);
      if (this.previewCurrent) this.rightSidebarBridge?.onContainerChanged();
      if (this.previewCurrent && this.ready && !this.pending) {
        this.view.webContents.setBackgroundThrottling?.(true);
      }
    }
  }

  commandSession(viewId: string): string | null {
    const id = this.mountedSession(viewId);
    return id && this.previewCurrent && this.mount?.canOpen?.(id) ? id : null;
  }

  // Open an advertised page in place. This must not remount the WebContents,
  // navigate to a different session, or suspend the running session's events.
  async openPreviewTab(viewId: string, tabId: string, placement?: WorkbenchPlacement): Promise<boolean> {
    const sessionId = this.commandSession(viewId);
    const wc = this.view?.webContents;
    const available = () => this.tabs.some(tab => tab.id === tabId);
    if (!sessionId || !wc || wc.isDestroyed() || this.pendingTab || !available()) return false;
    this.retainPreview = true;
    const mount = this.mount!;
    mount.sidebarFiles = tabId === BETTER_SIDEBAR_FILES && placement !== WorkbenchPlacement.Hide;
    const id = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => this.pendingTab?.finish(false), 3_000);
      this.pendingTab = {
        id,
        finish: opened => {
          clearTimeout(timer);
          this.pendingTab = undefined;
          const valid = opened && this.commandSession(viewId) === sessionId && available();
          if (!valid) mount.sidebarFiles = false;
          if (valid && mount.pluginOnly) this.view?.setVisible(placement !== WorkbenchPlacement.Hide);
          if (placement !== WorkbenchPlacement.Hide) {
            console.log(`[${WEB_UI_LOG_TAG}] ` + webUiDiagnostic(
              WebUiSurface.Panel, mount.source, valid ? WebUiPhase.Tab : WebUiPhase.Failed, tabId,
            ));
          }
          resolve(valid);
        },
      };
      wc.send(WorkbenchIpc.OpenPreviewTab, {
        id, sessionId, tabId, ...(placement && { placement }),
      } satisfies WorkbenchNavigation);
    });
  }

  mountedSession(id: string): string | null {
    return this.mount?.confirmed && this.mount.id === id && this.mount.current() && this.view && !this.pending
      ? this.mount.sessionId : null;
  }

  detach(id: string): boolean {
    if (this.previewCurrent || !this.view || !this.mountedSession(id)) return false;
    this.unmount(false);
    this.showWindow(this.view);
    return true;
  }

  openWindow(url: string): void {
    const view = this.ensureView(url);
    this.unmount(true);
    this.showWindow(view);
  }

  private showWindow(view: WebContentsView): void {
    if (!this.standalone) {
      const win = new BaseWindow({ title: this.title, width: 1320, height: 880, autoHideMenuBar: true });
      this.standalone = win;
      win.contentView.addChildView(view);
      const fit = () => {
        const { width, height } = win.getContentBounds();
        view.setBounds({ x: 0, y: 0, width, height });
      };
      fit();
      win.on('resize', fit);
      win.once('closed', () => {
        if (this.standalone !== win) return;
        this.standalone = null;
        this.dispose();
      });
    }
    view.setVisible(true);
    if (this.standalone.isMinimized()) this.standalone.restore();
    this.standalone.focus();
    view.webContents.focus();
  }

  private closeWindow(): void {
    const win = this.standalone;
    this.standalone = null;
    if (win && !win.isDestroyed()) {
      if (this.view) win.contentView.removeChildView(this.view);
      win.destroy();
    }
  }

  dispose(): void {
    this.unmount(true);
    this.unbindOwner();
    this.closeWindow();
    const wc = this.view?.webContents;
    this.view = null;
    this.previewCurrent = undefined;
    this.retainPreview = false;
    this.transport = undefined;
    this.ready = false;
    this.canQueuePreview = false;
    this.tabs = [];
    if (wc && !wc.isDestroyed()) wc.close();
  }
}
