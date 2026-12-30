import { type BrowserWindow, MessageChannelMain, type WebContents, WebContentsView } from 'electron';

import { ArtifactTypeValue } from '../../../renderer/types/artifact';
import { ArtifactBrowserPartition } from '../../../shared/artifactPreview/constants';
import {
  ARTIFACT_SURFACE_ARGUMENT,
  ArtifactSurfaceAction,
  type ArtifactSurfaceEvent,
  ArtifactSurfaceIpc,
  type ArtifactSurfacePresentation,
  ArtifactSurfaceSessionAction,
} from '../../../shared/dshEngine/artifactSurface';
import type { RightSidebarRect } from '../../../shared/dshEngine/rightSidebarSlots';
import type { LibraryFileAccessLease, LibraryFileAccessPolicy } from '../../library/libraryFileAccess';
import { attachArtifactBrowserWindowOpenHandler } from '../artifactBrowserWindowOpen';

const RESPONSE_TIMEOUT_MS = 30_000;
const FIRST_PAINT_TIMEOUT_MS = 12_000;
const SECONDARY_IDLE_RECYCLE_MS = 60_000;

export interface ArtifactSurfaceExternalCallbacks {
  onSnapshot?: (dataUrl: string) => void;
  onAction?: (event: ArtifactSurfaceEvent) => void;
}

export interface ArtifactSurfaceHostOptions {
  getWindow: () => BrowserWindow | null;
  capture?: LibraryFileAccessPolicy['capture'];
  preload: string;
  browserPreload?: string;
  pageUrl: string;
  createView?: (options: Electron.WebContentsViewConstructorOptions) => WebContentsView;
}

/**
 * One trusted WebContentsView running `artifact-surface.html` (React 18) for
 * hosting LobsterAI's rich artifact renderers (Excel, PPT, Markdown WYSIWYG,
 * PDF, HTML, Image Editor, Code, WorkspaceFileBrowser) inside DSH's right sidebar.
 */
export class ArtifactSurfaceHost {
  private view?: WebContentsView;
  private loading?: Promise<void>;
  private paintTimeout?: ReturnType<typeof setTimeout>;
  private stopRenderer?: () => void;

  private clearPaintTimeout(): void {
    clearTimeout(this.paintTimeout);
    this.paintTimeout = undefined;
  }
  private markReady?: () => void;
  private active?: ArtifactSurfacePresentation;
  private activeAccess?: LibraryFileAccessLease;
  private externalCallbacks?: ArtifactSurfaceExternalCallbacks;
  private mountedToken?: string;
  private sent?: ArtifactSurfacePresentation;
  private bounds: RightSidebarRect | null = null;
  private focusOnShow = false;

  constructor(private readonly options: ArtifactSurfaceHostOptions) {}

  get contents(): WebContents | null {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
  }

  imageEditor(sessionId: string): WebContents | null {
    const panel = this.active;
    if (!sessionId || panel?.sessionId !== sessionId || panel.artifact?.type !== ArtifactTypeValue.Image
      || panel.artifact.sessionId !== sessionId) return null;
    try { this.activeAccess?.assertAllowed(); } catch { return null; }
    return this.contents;
  }

  get activeToken(): string | null {
    return this.active?.token ?? null;
  }

  isActiveToken(token: string): boolean {
    return this.active?.token === token;
  }

  hasPendingBounds(): boolean {
    return Boolean(this.bounds && this.active && this.mountedToken !== this.active.token);
  }

  isVisible(): boolean {
    return Boolean(this.view && this.bounds && this.active && this.mountedToken === this.active.token);
  }

  prepare(): Promise<void> {
    if (this.loading) return this.loading;
    const window = this.options.getWindow();
    if (!window || window.isDestroyed()) return Promise.reject(new Error('Artifact surface window is unavailable'));
    const viewOptions: Electron.WebContentsViewConstructorOptions = {
      webPreferences: {
        preload: this.options.preload,
        additionalArguments: [ARTIFACT_SURFACE_ARGUMENT],
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Loading a hidden shell must not accept the composer's IME preedit.
        focusOnNavigation: false,
        backgroundThrottling: false,
        webviewTag: Boolean(this.options.browserPreload),
      },
    };
    const view = this.options.createView ? this.options.createView(viewOptions) : new WebContentsView(viewOptions);
    this.view = view;
    const contents = view.webContents;
    view.setVisible(false);
    window.contentView.addChildView(view);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-frame-navigate', event => {
      if (event.isMainFrame) event.preventDefault();
    });
    contents.on('will-attach-webview', (event, preferences, params) => {
      if (!this.options.browserPreload || !/^(?:https?:\/\/|about:blank$)/i.test(params.src || 'about:blank')) {
        event.preventDefault();
        return;
      }
      Object.assign(preferences, {
        preload: this.options.browserPreload, partition: ArtifactBrowserPartition.Default,
        webSecurity: true, sandbox: true, contextIsolation: true, plugins: false,
        nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false,
      });
      params.partition = ArtifactBrowserPartition.Default;
      params.allowpopups = 'true';
    });
    contents.on('did-attach-webview', (_event, guest) => attachArtifactBrowserWindowOpenHandler(contents, guest));

    let timeout: ReturnType<typeof setTimeout>;
    let rejectReady: (error: Error) => void;
    const hideOnReload = () => { if (this.active) this.hide(this.active.token); };
    const dispose = () => {
      if (this.view !== view) return;
      clearTimeout(timeout);
      this.clearPaintTimeout();
      this.stopRenderer = undefined;
      const token = this.active?.token;
      const external = this.externalCallbacks;
      this.active = undefined;
      this.activeAccess = undefined;
      this.externalCallbacks = undefined;
      this.sent = undefined;
      this.view = undefined;
      this.mountedToken = undefined;
      this.bounds = null;
      this.markReady = undefined;
      this.loading = undefined;
      window.removeListener('closed', dispose);
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.removeListener('did-navigate', hideOnReload);
        try { window.contentView.removeChildView(view); } catch { /* View may already be detached. */ }
        if (token) external?.onAction?.({ token, action: ArtifactSurfaceAction.Failed });
      }
      if (!contents.isDestroyed()) contents.close();
      rejectReady(new Error('Artifact surface renderer stopped'));
    };

    this.stopRenderer = dispose;
    const waitForGuest = () => {
      this.loading = new Promise<void>((resolve, reject) => {
        this.markReady = () => { clearTimeout(timeout); resolve(); };
        rejectReady = reject;
        timeout = setTimeout(dispose, FIRST_PAINT_TIMEOUT_MS);
      });
      void this.loading.catch(() => {});
      return this.loading;
    };

    const ready = waitForGuest();
    const isTopFrame = (event: { sender: WebContents; senderFrame: unknown }) =>
      event.sender === contents && event.senderFrame === contents.mainFrame;

    contents.ipc.on(ArtifactSurfaceIpc.Ready, event => {
      if (!isTopFrame(event)) return;
      this.markReady?.();
      this.markReady = undefined;
      this.sent = undefined;
      this.publish();
    });
    contents.ipc.on(ArtifactSurfaceIpc.Presented, (event, token: unknown) => {
      if (!isTopFrame(event) || typeof token !== 'string' || this.active?.token !== token) return;
      this.clearPaintTimeout();
      this.mountedToken = token;
      this.position();
    });
    contents.ipc.on(ArtifactSurfaceIpc.Action, (event, message: ArtifactSurfaceEvent) => {
      if (!isTopFrame(event) || !this.active || message?.token !== this.active.token) return;
      this.externalCallbacks?.onAction?.(message);
    });

    window.once('closed', dispose);
    window.webContents.on('did-navigate', hideOnReload);
    contents.once('render-process-gone', dispose);
    contents.once('destroyed', dispose);
    contents.on('did-start-navigation', details => {
      if (!details.isMainFrame || details.isSameDocument || this.markReady) return;
      view.setVisible(false);
      this.mountedToken = undefined;
      this.clearPaintTimeout();
      waitForGuest();
    });
    void contents.loadURL(this.options.pageUrl).catch(dispose);
    return ready;
  }

  private publish(): void {
    if (!this.active || this.sent === this.active || !this.contents) return;
    try { this.activeAccess?.assertAllowed(); }
    catch { this.hide(this.active.token); return; }
    this.sent = this.active;
    // Ready confirms the preload handshake. A failed React mount or lazy
    // chunk can still leave an empty view. Bound that wait separately.
    if (!this.paintTimeout && this.mountedToken !== this.active.token && this.stopRenderer) {
      this.paintTimeout = setTimeout(this.stopRenderer, FIRST_PAINT_TIMEOUT_MS);
    }
    this.contents.send(ArtifactSurfaceIpc.Present, this.active);
  }

  async present(
    panel: ArtifactSurfacePresentation,
    external?: ArtifactSurfaceExternalCallbacks,
  ): Promise<void> {
    const filePath = panel.artifact?.filePath ?? panel.workingDirectory;
    const access = filePath && this.options.capture ? this.options.capture(filePath) : undefined;
    if (this.active?.token !== panel.token) {
      this.clearPaintTimeout();
      this.view?.setVisible(false);
      this.mountedToken = undefined;
      this.bounds = null;
      this.focusOnShow = Boolean(panel.autoFocus);
    }
    this.activeAccess = access;
    this.active = panel;
    this.externalCallbacks = external;
    await this.prepare();
    access?.assertAllowed();
    if (this.active === panel) this.publish();
  }

  setBounds(token: string, bounds: RightSidebarRect | null): void {
    if (this.active?.token !== token) return;
    this.bounds = bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
      && bounds.width > 0 && bounds.height > 0 ? bounds : null;
    this.position();
  }

  hide(token: string): void {
    if (!this.active || this.active.token !== token) return;
    this.clearPaintTimeout();
    this.active = undefined;
    this.activeAccess = undefined;
    this.externalCallbacks = undefined;
    this.sent = undefined;
    this.bounds = null;
    this.mountedToken = undefined;
    this.view?.setVisible(false);
    this.contents?.send(ArtifactSurfaceIpc.Present, null);
  }

  async runSessionAction(action: ArtifactSurfaceSessionAction, filePath: string): Promise<boolean> {
    if (!this.loading) return false;
    if (!Object.values(ArtifactSurfaceSessionAction).includes(action)) return false;
    const access = this.options.capture?.(filePath);
    await this.loading;
    access?.assertAllowed();
    const contents = this.contents;
    if (!contents) return false;
    const { port1, port2 } = new MessageChannelMain();
    return new Promise(resolve => {
      const finish = (result?: unknown) => {
        clearTimeout(timer);
        contents.removeListener('destroyed', finish);
        port1.removeAllListeners();
        port1.close();
        resolve(result === true);
      };
      const timer = setTimeout(finish, RESPONSE_TIMEOUT_MS);
      contents.once('destroyed', finish);
      port1.once('message', event => finish(event.data));
      port1.once('close', finish);
      port1.start();
      contents.postMessage(ArtifactSurfaceIpc.Session, { action, filePath }, [port2]);
    });
  }

  dispose(): void {
    if (this.active) this.hide(this.active.token);
    this.contents?.close();
  }

  private position(): void {
    const view = this.view;
    if (!view) return;
    const token = this.active?.token;
    if (!this.bounds || !token || this.mountedToken !== token) {
      if (view.getVisible() && token && !this.bounds) {
        const external = this.externalCallbacks;
        void view.webContents.capturePage(undefined, { stayHidden: true }).then(image => {
          if (this.active?.token !== token || this.bounds || image.isEmpty()) return;
          this.activeAccess?.assertAllowed();
          external?.onSnapshot?.(`data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}`);
        }).catch(() => {});
        if (view.webContents.isFocused()) this.options.getWindow()?.webContents.focus();
      }
      view.setVisible(false);
      return;
    }
    const window = this.options.getWindow();
    if (!window || window.isDestroyed()) return;
    const zoom = window.webContents.getZoomFactor() || 1;
    if (view.webContents.getZoomFactor() !== zoom) view.webContents.setZoomFactor(zoom);
    const { x, y, width, height } = this.bounds;
    view.setBounds({
      x: Math.round(x * zoom),
      y: Math.round(y * zoom),
      width: Math.round(width * zoom),
      height: Math.round(height * zoom),
    });
    view.setVisible(true);
    if (this.focusOnShow) {
      this.focusOnShow = false;
      view.webContents.focus();
    }
  }
}

/**
 * Bounded 2-slot pool matching DockKit's 2-pane ceiling:
 * - Slot 0 stays warm for single-pane artifacts.
 * - Slot 1 spawns lazily only when two distinct ArtifactSurface tabs are
 *   visible side-by-side and recycles after 60s of inactivity.
 */
export class ArtifactSurfaceHostPool {
  private primary: ArtifactSurfaceHost | null = null;
  private warmRelease?: ReturnType<typeof setTimeout>;
  // Hidden editors stay in the owning renderer's document registry. Route
  // Save/Discard there even after another tab has taken over its bounds.
  private readonly editors = new Map<string, ArtifactSurfaceHost>();
  private readonly dirtyEditors = new Set<string>();
  private secondary: ArtifactSurfaceHost | null = null;
  private secondaryRecycleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: ArtifactSurfaceHostOptions) {}

  // Only the first, empty shell is warm. Never send a user's folder or
  // document before a visible, authorized tab actually requests it.
  prepareGuide(): void {
    clearTimeout(this.warmRelease);
    this.warmRelease = undefined;
    if (this.primary?.contents) return;
    this.primary ??= new ArtifactSurfaceHost(this.options);
    void this.primary.prepare().catch(error => console.warn('[ArtifactSurface] Warm-up failed', error));
  }

  // Match the idle transcript release. Never evict a renderer which has
  // received a document, even if it currently shows an empty guide.
  releaseUnusedGuide(): void {
    if (this.warmRelease || !this.primary || this.primary.activeToken || this.editors.size) return;
    this.warmRelease = setTimeout(() => {
      this.warmRelease = undefined;
      if (!this.primary || this.primary.activeToken || this.editors.size) return;
      this.primary.dispose();
      this.primary = null;
    }, 30_000);
  }

  getImageEditors(sessionId: string): WebContents[] {
    return [this.primary?.imageEditor(sessionId), this.secondary?.imageEditor(sessionId)]
      .filter((wc): wc is WebContents => Boolean(wc));
  }

  getLiveContents(): WebContents[] {
    const list: WebContents[] = [];
    const c0 = this.primary?.contents;
    if (c0) list.push(c0);
    const c1 = this.secondary?.contents;
    if (c1) list.push(c1);
    return list;
  }

  isActiveToken(token: string): boolean {
    return Boolean(this.primary?.isActiveToken(token) || this.secondary?.isActiveToken(token));
  }

  async present(
    panel: ArtifactSurfacePresentation,
    external?: ArtifactSurfaceExternalCallbacks,
  ): Promise<void> {
    const existing = this.hostForToken(panel.token);
    this.primary ??= new ArtifactSurfaceHost(this.options);
    const host = existing ?? (!this.primary.isVisible() && !this.primary.hasPendingBounds()
      ? this.primary : this.secondary ??= new ArtifactSurfaceHost(this.options));
    if (host === this.secondary) this.clearRecycleTimer();
    if (panel.artifact?.filePath) this.editors.set(panel.token, host);
    await host.present(panel, {
      ...external,
      onAction: event => {
        if (event.action === ArtifactSurfaceAction.Dirty) {
          if (event.dirty) this.dirtyEditors.add(panel.token);
          else this.dirtyEditors.delete(panel.token);
        }
        external?.onAction?.(event);
      },
    });
  }

  setBounds(token: string, bounds: RightSidebarRect | null): void {
    const host = this.hostForToken(token);
    if (!host) return;
    host.setBounds(token, bounds);
    if (host === this.secondary) {
      if (bounds) this.clearRecycleTimer();
      else this.scheduleSecondaryRecycle();
    }
  }

  hide(token: string): void {
    this.editors.delete(token);
    this.dirtyEditors.delete(token);
    const host = this.hostForToken(token);
    if (!host) return;
    host.hide(token);
    if (host === this.secondary) this.scheduleSecondaryRecycle();
  }

  runSessionAction(token: string, action: ArtifactSurfaceSessionAction, filePath: string): Promise<boolean> {
    const host = this.editors.get(token) ?? this.hostForToken(token);
    return host ? host.runSessionAction(action, filePath) : Promise.resolve(false);
  }

  accountChanged(): void {
    clearTimeout(this.warmRelease);
    this.warmRelease = undefined;
    this.editors.clear();
    this.dirtyEditors.clear();
    this.clearRecycleTimer();
    this.primary?.dispose();
    this.secondary?.dispose();
    this.primary = null;
    this.secondary = null;
  }

  reply(token: string, requestId: string, ok: boolean): void {
    this.hostForToken(token)?.contents?.send(ArtifactSurfaceIpc.Result, requestId, ok);
  }

  private hostForToken(token: string): ArtifactSurfaceHost | null {
    if (this.primary?.isActiveToken(token)) return this.primary;
    if (this.secondary?.isActiveToken(token)) return this.secondary;
    return null;
  }

  private clearRecycleTimer(): void {
    if (this.secondaryRecycleTimer !== null) {
      clearTimeout(this.secondaryRecycleTimer);
      this.secondaryRecycleTimer = null;
    }
  }

  private scheduleSecondaryRecycle(): void {
    this.clearRecycleTimer();
    this.secondaryRecycleTimer = setTimeout(() => {
      this.secondaryRecycleTimer = null;
      if (this.secondary && !this.secondary.isVisible() && !this.secondary.hasPendingBounds()) {
        if ([...this.dirtyEditors].some(token => this.editors.get(token) === this.secondary)) {
          this.scheduleSecondaryRecycle();
          return;
        }
        for (const [token, owner] of this.editors) if (owner === this.secondary) this.editors.delete(token);
        this.secondary.dispose();
        this.secondary = null;
      }
    }, SECONDARY_IDLE_RECYCLE_MS);
  }
}
