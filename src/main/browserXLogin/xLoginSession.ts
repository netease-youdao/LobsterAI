import { existsSync } from 'node:fs';

import type { BrowserContext, CDPSession, Dialog, Page } from 'playwright-core';

import {
  type AgentBrowserHostTab,
  AgentBrowserNavigation,
} from '../../shared/browserWebAccess/constants';
import {
  XLoginAction,
  XLoginPhase,
  type XLoginRequest,
  type XLoginState,
  type XPageFrame,
  type XPageInput,
} from '../../shared/browserWebAccess/xLogin';
import { BrowserMcpTool } from '../libs/agentBrowserHost';
import { ExternalBrowserHost } from '../libs/externalBrowserHost';
import type { BrowserToolRequest, BrowserToolResponse } from '../libs/hostBridgeTypes';
import {
  canOfferXLogin,
  ChromeExecutable,
  type ChromeLoginWindow,
  hasChrome,
  isSite,
  isXLoginPage,
  openChromeLogin,
  XSite,
} from './chromeLoginWindow';
import { XPageSurface } from './xPageSurface';

export interface XLoginDeps {
  isAllowed(url: string): boolean;
  useSystemProxy(): boolean;
  onChanged(): void;
  onFrame(frame: XPageFrame): void;
}

interface ConnectedTab {
  page: Page;
  surface: XPageSurface;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface Flow extends XLoginState {
  window?: ChromeLoginWindow;
  context?: BrowserContext;
  tab?: ConnectedTab;
}

const initialViewport = { width: 980, height: 760 };
const signedInNavigation = '[data-testid="AppTabBar_Home_Link"], [data-testid="AppTabBar_Profile_Link"], [data-testid="SideNav_AccountSwitcher_Button"]';
const trustedResourceHost = /(^|\.)(x\.com|twimg\.com|twitter\.com)$/;

function isXPage(url: string): boolean {
  return isSite(url, XSite.Origin) && !isXLoginPage(url);
}

async function minimizeProfileWindow(cdp: CDPSession): Promise<void> {
  try {
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  } catch {
    // Window managers may refuse minimization. The tab remains usable.
  }
}

export function allowXRequest(url: string, navigation: boolean): boolean {
  if (navigation) return isXPage(url);
  try {
    const target = new URL(url);
    return target.protocol === 'https:' && trustedResourceHost.test(target.hostname);
  } catch {
    return false;
  }
}

// A single X tab belongs to one account-scoped AgentBrowserHost. No Google
// callback URL, credential, cookie or site storage is transferred to Electron.
export class XLoginSession {
  private flow?: Flow;
  private requestedPage?: number;
  private readonly dialogs = new WeakMap<Page, Dialog>();
  private closing: Promise<void> = Promise.resolve();

  constructor(private readonly profilePath: string, private readonly deps: XLoginDeps) {}

  get pageId(): number | undefined {
    return this.flow?.pageId;
  }

  get connected(): boolean {
    return Boolean(this.flow?.tab);
  }

  private permitted(): boolean {
    return this.deps.isAllowed(XSite.Login) && this.deps.isAllowed(XSite.Google);
  }

  // A web page may request an OAuth popup. Only the trusted desktop UI can
  // actually start Chrome, and no popup URL or query parameters are replayed.
  requestPopup(pageId: number, from: string, target: string): boolean {
    if (this.flow || !isSite(from, XSite.Origin) || !isSite(target, XSite.Google) || !this.permitted()) return false;
    this.requestedPage = pageId;
    this.deps.onChanged();
    return true;
  }

  state(pageId: number, url: string, opener?: string): XLoginState | undefined {
    if (this.flow) {
      return this.flow.pageId === pageId ? { pageId, phase: this.flow.phase } : undefined;
    }
    if (!this.permitted()) return undefined;
    if (this.requestedPage === pageId && isSite(url, XSite.Origin)) return { pageId, phase: XLoginPhase.Requested };
    if (canOfferXLogin(url, opener)) return { pageId, phase: XLoginPhase.Available };
    return undefined;
  }

  tab(pageId: number, selected: boolean): AgentBrowserHostTab | undefined {
    const tab = this.flow?.tab;
    if (!tab || this.pageId !== pageId) return undefined;
    return {
      pageId, selected, url: tab.page.url(), title: 'X', loading: false,
      canGoBack: tab.canGoBack, canGoForward: tab.canGoForward,
      zoomFactor: tab.surface.zoomFactor,
    };
  }

  async act(request: XLoginRequest, state: XLoginState): Promise<void> {
    if (request.pageId !== state.pageId) return;
    const active = this.flow;
    if (active && active.pageId !== request.pageId) return;
    this.requestedPage = undefined;
    if (request.action === XLoginAction.Cancel) {
      if (!active) this.deps.onChanged();
      await this.close();
      return;
    }
    if (!this.permitted()) return;
    if (request.action === XLoginAction.Open) {
      if (active && active.phase !== XLoginPhase.Failed && active.phase !== XLoginPhase.ChromeMissing) return;
      const flow: Flow = { pageId: request.pageId, phase: XLoginPhase.Waiting };
      this.flow = flow;
      try {
        await this.closing;
        if (this.flow !== flow) return;
        if (!hasChrome()) {
          flow.phase = XLoginPhase.ChromeMissing;
        } else {
          const window = await openChromeLogin(this.profilePath, this.deps.useSystemProxy());
          if (this.flow !== flow) return window.close();
          flow.window = window;
        }
      } catch {
        flow.phase = XLoginPhase.Failed;
      }
      this.deps.onChanged();
    } else if (request.action === XLoginAction.Continue && active?.phase === XLoginPhase.Waiting && active.window) {
      active.phase = XLoginPhase.Connecting;
      this.deps.onChanged();
      try {
        await active.window.close();
        active.window = undefined;
        if (this.flow !== active) return;
        if (!this.permitted()) return this.close();
        await this.connect(active);
      } catch {
        if (this.flow !== active) return;
        const context = active.context;
        active.context = undefined;
        active.phase = XLoginPhase.Failed;
        await context?.close().catch(() => {});
        this.deps.onChanged();
      }
    }
  }

  private async launchProfile(headless: boolean, flow?: Flow): Promise<BrowserContext> {
    const { chromium } = await import('playwright-core');
    // A pending module load can outlive the login or account that requested it.
    if (flow && (this.flow !== flow || !this.permitted())) throw new Error('Login cancelled');
    // Preserve Chrome's OS-backed storage across both launches.
    return chromium.launchPersistentContext(this.profilePath, {
      executablePath: ChromeExecutable, headless, chromiumSandbox: true,
      serviceWorkers: 'block', acceptDownloads: false, viewport: initialViewport,
      ignoreDefaultArgs: ['--password-store=basic', '--use-mock-keychain'],
      args: this.deps.useSystemProxy() ? [] : ['--no-proxy-server'],
      timeout: 15_000,
    });
  }

  private async connect(flow: Flow): Promise<void> {
    // Use full Chrome for X, even when the live tab is displayed in LobsterAI.
    const context = await this.launchProfile(false, flow);
    if (this.flow !== flow) return context.close();
    flow.context = context;
    await context.route('**/*', route => {
      const req = route.request();
      return this.flow === flow && this.deps.isAllowed(req.url()) && allowXRequest(req.url(), req.isNavigationRequest())
        ? route.continue() : route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await minimizeProfileWindow(cdp);
    const disconnect = () => {
      if (this.flow === flow && flow.tab) void this.close();
    };
    for (const other of context.pages()) if (other !== page) await other.close();
    context.on('page', other => { void other.close().catch(() => {}); });
    page.on('dialog', dialog => this.dialogs.set(page, dialog));
    page.on('close', disconnect);
    page.on('crash', disconnect);
    page.setDefaultTimeout(15_000);
    await page.goto(XSite.Home, { waitUntil: 'domcontentloaded' });
    // A window closing, or just reaching /home, does not prove sign-in.
    await page.locator(signedInNavigation).first().waitFor({ state: 'visible' });
    if (!isXPage(page.url())) throw new Error('X sign-in is incomplete.');
    if (this.flow !== flow) return context.close();
    if (page.isClosed()) throw new Error('X tab closed during sign-in.');
    const surface = new XPageSurface(page, cdp, jpeg => {
      if (this.flow === flow && isXPage(page.url())) this.deps.onFrame({ pageId: flow.pageId, jpeg });
    });
    const tab = { page, surface, canGoBack: false, canGoForward: false };
    flow.tab = tab;
    flow.phase = XLoginPhase.Connected;
    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame() || this.flow !== flow) return;
      if (!isXPage(page.url()) || !this.deps.isAllowed(page.url())) return disconnect();
      void cdp.send('Page.getNavigationHistory').then(({ currentIndex, entries }) => {
        if (this.flow !== flow) return;
        tab.canGoBack = isXPage(entries[currentIndex - 1]?.url ?? '');
        tab.canGoForward = isXPage(entries[currentIndex + 1]?.url ?? '');
        this.deps.onChanged();
      }).catch(() => {});
    });
    this.deps.onChanged();
  }

  setVisible(visible: boolean): void {
    this.flow?.tab?.surface.setVisible(visible);
  }

  async input(event: XPageInput): Promise<void> {
    if (event.pageId === this.pageId) await this.flow?.tab?.surface.input(event);
  }

  async navigate(type: string, url?: string): Promise<void> {
    const tab = this.flow?.tab;
    if (!tab) throw new Error('X is not connected.');
    const options = { waitUntil: 'domcontentloaded' } as const;
    switch (type) {
      case AgentBrowserNavigation.Url:
        if (!url || !isXPage(url) || !this.deps.isAllowed(url)) throw new Error('Only X pages are allowed in this tab.');
        await tab.page.goto(url, options);
        break;
      case AgentBrowserNavigation.Back:
        if (tab.canGoBack) await tab.page.goBack(options);
        break;
      case AgentBrowserNavigation.Forward:
        if (tab.canGoForward) await tab.page.goForward(options);
        break;
      case AgentBrowserNavigation.Reload:
        await tab.page.reload(options);
        break;
    }
  }

  async handleTool(request: BrowserToolRequest): Promise<BrowserToolResponse> {
    const tab = this.flow?.tab;
    if (!tab || !isXPage(tab.page.url())) {
      return { isError: true, content: [{ type: 'text', text: 'Wait for the user to finish signing in to X.' }] };
    }
    if (request.tool === BrowserMcpTool.NavigatePage) {
      await this.navigate(String(request.args.type ?? AgentBrowserNavigation.Url), String(request.args.url ?? ''));
      return { content: [{ type: 'text', text: 'Page navigated.' }] };
    }
    if (request.tool === BrowserMcpTool.ResizePage || request.tool === BrowserMcpTool.LoginWithSavedCredential) {
      throw new Error('This action is unavailable on the connected X tab.');
    }
    return ExternalBrowserHost.operatePage(tab.page, request, this.dialogs);
  }

  async capture(): Promise<Buffer> {
    const tab = this.flow?.tab;
    if (!tab || !isXPage(tab.page.url())) throw new Error('X is not connected.');
    return tab.page.screenshot();
  }

  async zoom(factor: number): Promise<void> {
    await this.flow?.tab?.surface.resize(factor);
    this.deps.onChanged();
  }

  async clearCookies(): Promise<void> {
    const context = this.flow?.context;
    if (context) {
      try {
        await context.clearCookies();
      } finally {
        await this.close();
      }
      return;
    }
    await this.close();
    // A disconnected X tab can still have a persisted sign-in. Use Chrome's
    // own clear operation on the dedicated profile, without reading cookies.
    if (!existsSync(this.profilePath)) return;
    const clearing = this.launchProfile(true).then(async profile => {
      try {
        await profile.clearCookies();
      } finally {
        await profile.close();
      }
    });
    this.closing = clearing.catch(() => {});
    await clearing;
  }

  close(): Promise<void> {
    const flow = this.flow;
    if (!flow) return this.closing;
    this.flow = undefined;
    flow.tab?.surface.setVisible(false);
    this.closing = Promise.all([
      flow.window?.close(), flow.context?.close(),
    ]).then(() => {}).catch(() => {
      console.warn('[XLogin] Could not close the dedicated Chrome window.');
    });
    this.deps.onChanged();
    return this.closing;
  }
}
