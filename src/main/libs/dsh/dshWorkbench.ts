import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { BaseWindow, type BrowserWindow, type IpcMainEvent, WebContentsView } from 'electron';

import { DSH_ECOSYSTEM_PARTITION } from '../../../shared/dshEngine/hostConstants';
import { SessionExtensionIpc } from '../../../shared/dshEngine/sessionExtensions';
import {
  WorkbenchIpc,
  type WorkbenchNavigation,
  type WorkbenchRequest,
  type WorkbenchResult,
  type WorkbenchTab,
} from '../../../shared/dshEngine/workbench';
import { workbenchOriginMatches, workbenchTabs } from './workbenchPolicy';

interface Mount {
  owner: BrowserWindow;
  id: string;
  sessionId: string;
  top: number;
  confirmed: boolean;
  current: () => boolean;
}

interface Navigation {
  request: WorkbenchNavigation;
  sent: boolean;
  finish: (result: WorkbenchResult) => void;
}

// One page per DSH Host. Moving its native view preserves the plugin's own
// session, unsent drafts and editor state. Never give this page the app preload.
export class DshWorkbench {
  private view: WebContentsView | null = null;
  private standalone: BaseWindow | null = null;
  private mount: Mount | null = null;
  private pending: Navigation | null = null;
  private ready = false;
  private tabs: WorkbenchTab[] = [];
  private origin = '';

  constructor(
    private readonly title: string,
    private readonly onRuntimeCatalog?: (payload: unknown) => void,
  ) {}

  private ensureView(url: string): WebContentsView {
    const origin = new URL(url).origin;
    if (!workbenchOriginMatches(url, origin)) throw new Error('Invalid DSH origin');
    if (this.view && this.origin === origin && !this.view.webContents.isDestroyed()) return this.view;
    this.dispose();
    const view = new WebContentsView({ webPreferences: {
      partition: DSH_ECOSYSTEM_PARTITION,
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
    const valid = (event: IpcMainEvent) => this.view === view && event.sender === wc
      && event.senderFrame === wc.mainFrame && workbenchOriginMatches(wc.getURL(), origin);
    const lost = () => {
      if (this.view === view) this.dispose();
    };
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event, next) => {
      if (!workbenchOriginMatches(next, origin)) event.preventDefault();
    });
    wc.on('will-redirect', (event, next, _inPlace, main) => {
      if (main && !workbenchOriginMatches(next, origin)) event.preventDefault();
    });
    wc.on('did-start-navigation', (_event, _next, inPlace, main) => {
      if (!main || inPlace || this.view !== view) return;
      this.ready = false;
      this.tabs = [];
      if (this.mount) this.mount.confirmed = false;
      if (this.pending?.sent) this.pending.finish({ ok: false });
    });
    wc.once('destroyed', lost);
    wc.once('render-process-gone', lost);
    wc.ipc.on(WorkbenchIpc.Ready, event => {
      if (!valid(event)) return;
      this.ready = true;
      this.sendPending();
    });
    wc.ipc.on(WorkbenchIpc.Reply, (event, reply) => {
      const nav = this.pending;
      if (!nav?.sent || !valid(event) || reply?.id !== nav.request.id) return;
      if (!this.mount?.current() || reply.matched !== true) {
        nav.finish({ ok: false });
        return;
      }
      this.tabs = workbenchTabs(reply.tabs);
      const tabMissing = !!nav.request.tabId && (reply.tabMatched !== true
        || !this.tabs.some(tab => tab.id === nav.request.tabId));
      this.mount.confirmed = true;
      view.setVisible(true);
      wc.focus();
      nav.finish({ ok: true, tabMissing, tabs: this.tabs });
    });
    wc.ipc.on(SessionExtensionIpc.RuntimeCatalog, (event, payload) => {
      if (!valid(event)) return;
      this.onRuntimeCatalog?.(payload);
    });
    void wc.loadURL(url).catch(lost);
    return view;
  }

  private sendPending(): void {
    const nav = this.pending;
    if (!this.ready || !nav || nav.sent) return;
    if (!this.mount?.current() || !this.view) {
      nav.finish({ ok: false });
      return;
    }
    nav.sent = true;
    this.view.webContents.send(WorkbenchIpc.Navigate, nav.request);
  }

  private cancel(): void {
    if (this.pending?.sent && this.view && !this.view.webContents.isDestroyed()) {
      this.view.webContents.send(WorkbenchIpc.Navigate, null);
    }
    this.pending?.finish({ ok: false });
  }

  open(
    owner: BrowserWindow,
    url: string,
    target: WorkbenchRequest,
    sessionId: string,
    current: () => boolean,
    options?: { allowInitialTab?: boolean },
  ): Promise<WorkbenchResult> {
    const { viewId, top, tabId } = target;
    const reject = () => {
      this.hide(viewId);
      return Promise.resolve({ ok: false });
    };
    if (!current()) return reject();
    const view = this.ensureView(url);
    const attached = this.mount?.id === viewId;
    if (attached && (this.mount?.sessionId !== sessionId || this.mount.owner !== owner)) return reject();
    const tabAllowed = !tabId
      || (attached && this.mount?.confirmed && this.tabs.some(tab => tab.id === tabId))
      || (!attached && options?.allowInitialTab === true);
    if (!tabAllowed) return reject();
    this.cancel();
    if (attached) {
      this.mount.confirmed = false;
    } else {
      this.unmount(true);
      this.closeWindow();
      this.mount = { owner, id: viewId, top, sessionId, current, confirmed: false };
      owner.contentView.addChildView(view);
      owner.once('closed', this.ownerGone);
      owner.webContents.once('did-start-loading', this.ownerGone);
      owner.webContents.once('render-process-gone', this.ownerGone);
      owner.on('resize', this.layout);
    }
    view.setVisible(false);
    this.resize(viewId, top);
    return new Promise(resolve => {
      const timer = setTimeout(() => this.cancel(), 15_000);
      this.pending = {
        request: { id: randomUUID(), sessionId, tabId },
        sent: false,
        finish: result => {
          clearTimeout(timer);
          this.pending = null;
          resolve(result);
        },
      };
      this.sendPending();
    });
  }

  private readonly ownerGone = () => this.unmount(true);

  private readonly layout = () => {
    const mount = this.mount;
    if (!mount || !this.view || mount.owner.isDestroyed()) return;
    const { width, height } = mount.owner.getContentBounds();
    const y = Math.min(height, Math.max(40, Math.ceil(mount.top * mount.owner.webContents.getZoomFactor())));
    this.view.setBounds({ x: 0, y, width, height: height - y });
  };

  resize(id: string, top: number): void {
    if (this.mount && this.mount.id === id && Number.isFinite(top)) {
      this.mount.top = top;
      this.layout();
    }
  }

  hide(id: string): void {
    if (this.mount?.id === id) this.unmount(false);
  }

  private unmount(notify: boolean): void {
    this.cancel();
    if (!this.mount) return;
    const { owner, id } = this.mount;
    this.mount = null;
    owner.off('closed', this.ownerGone);
    owner.off('resize', this.layout);
    if (!owner.isDestroyed()) {
      if (this.view) owner.contentView.removeChildView(this.view);
      const wc = owner.webContents;
      if (!wc.isDestroyed()) {
        wc.off('did-start-loading', this.ownerGone);
        wc.off('render-process-gone', this.ownerGone);
        if (notify) wc.send(WorkbenchIpc.Closed, id);
      }
    }
    if (this.view && !this.view.webContents.isDestroyed()) this.view.setVisible(false);
  }

  mountedSession(id: string): string | null {
    return this.mount?.confirmed && this.mount.id === id && this.mount.current() && this.view && !this.pending
      ? this.mount.sessionId : null;
  }

  detach(id: string): boolean {
    if (!this.view || !this.mountedSession(id)) return false;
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
    this.closeWindow();
    const wc = this.view?.webContents;
    this.view = null;
    this.ready = false;
    this.tabs = [];
    if (wc && !wc.isDestroyed()) wc.close();
  }
}
