import { randomUUID } from 'crypto';
import {
  type BrowserWindow,
  type NativeImage,
  nativeImage,
  type Session,
  session,
  WebContentsView,
} from 'electron';
import fs from 'fs';
import path from 'path';

import {
  BrowserCredentialLoginOutcome,
  type BrowserCredentialLoginState,
  BrowserCredentialLoginTool,
  type BrowserCredentialSaveDecision,
  type BrowserCredentialSavePrompt,
} from '../../shared/browserCredentials/constants';
import {
  type AgentBrowserHostState,
  type AgentBrowserHostStateEvent,
  AgentBrowserMcpToolPrefix,
  AgentBrowserNavigation,
  AgentBrowserPageUrl,
  type AgentBrowserToolEvent,
  AgentBrowserToolPhase,
  AgentBrowserZoom,
  BrowserDisplayMode,
  BrowserIpc,
  type BrowserWebAccessConfig,
  buildBrowserSearchUrl,
  normalizeBrowserHostnamePolicyList,
  normalizeBrowserWebAccessConfig,
} from '../../shared/browserWebAccess/constants';
import type { BrowserPasskeyRequest } from '../../shared/browserWebAccess/passkeys';
import { XLoginAction, type XLoginRequest, type XPageInput } from '../../shared/browserWebAccess/xLogin';
import {
  AgentBrowserCredentialLogin,
} from '../browserCredentials/agentBrowserCredentialLogin';
import type { BrowserCredentialApprovalService } from '../browserCredentials/browserCredentialApprovalService';
import type { BrowserCredentialService } from '../browserCredentials/browserCredentialService';
import {
  ManualCredentialCaptureChannel,
  ManualCredentialCaptureEventType,
  parseManualCredentialCaptureEvent,
} from '../browserCredentials/manualCredentialCaptureProtocol';
import {
  ManualCredentialCaptureService,
} from '../browserCredentials/manualCredentialCaptureService';
import { BrowserPasskeyService } from '../browserPasskeys/browserPasskeyService';
import { isSite, XSite } from '../browserXLogin/chromeLoginWindow';
import type { XLoginDeps, XLoginSession } from '../browserXLogin/xLoginSession';
import type { CoworkMessageMetadata } from '../coworkStore';
import {
  resolveAgentBrowserHibernateTiming,
  selectAgentBrowserPagesToHibernate,
  selectAgentBrowserPagesToReclaim,
} from './agentBrowserPageRetention';
import type {
  BrowserToolRequest,
  BrowserToolResponse,
} from './hostBridgeTypes';

export const BrowserMcpTool = {
  ListPages: 'list_pages',
  NewPage: 'new_page',
  SelectPage: 'select_page',
  ClosePage: 'close_page',
  NavigatePage: 'navigate_page',
  TakeSnapshot: 'take_snapshot',
  TakeScreenshot: 'take_screenshot',
  Click: 'click',
  Fill: 'fill',
  FillForm: 'fill_form',
  Hover: 'hover',
  Drag: 'drag',
  UploadFile: 'upload_file',
  PressKey: 'press_key',
  ResizePage: 'resize_page',
  HandleDialog: 'handle_dialog',
  EvaluateScript: 'evaluate_script',
  WaitFor: 'wait_for',
  LoginWithSavedCredential: BrowserCredentialLoginTool.Name,
} as const;

export const BrowserCdpCommand = {
  GetFullAXTree: 'Accessibility.getFullAXTree',
  ResolveNode: 'DOM.resolveNode',
  Evaluate: 'Runtime.evaluate',
  CallFunctionOn: 'Runtime.callFunctionOn',
  ReleaseObjectGroup: 'Runtime.releaseObjectGroup',
} as const;

export const BrowserWindowOpenAction = {
  Allow: 'allow',
  Deny: 'deny',
} as const;

const DEFAULT_PAGE_URL = AgentBrowserPageUrl.Blank;
const DEFAULT_OPERATION_TIMEOUT_MS = 30_000;
const DOWNLOAD_HANDOFF_GRACE_MS = 500;
const SCREENSHOT_CAPTURE_TIMEOUT_MS = 10_000;
const MAX_OPERATION_TIMEOUT_MS = 60_000;
const MAX_SNAPSHOT_NODES = 2_000;
const SNAPSHOT_REF_PREFIX = 'ax-';
// Pages created while the panel is hidden (IM, scheduled tasks, another
// session) still need a viewport: a zero-size view lays out at zero width and
// never produces a frame, so screenshots hang.
const DETACHED_PAGE_SIZE = { width: 1280, height: 800 } as const;

type BrowserEvaluationResult = {
  result?: { value?: unknown; description?: string };
  exceptionDetails?: {
    text?: string;
    exception?: { value?: unknown; description?: string };
  };
};

type AxValue = {
  value?: unknown;
};

type AxNode = {
  nodeId: string;
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  description?: AxValue;
};

type SnapshotNode = {
  id?: string;
  role?: string;
  name?: string;
  value?: string | number | boolean;
  description?: string;
  children?: SnapshotNode[];
};

type HibernatedPageSnapshot = {
  url: string;
  title: string;
  zoomFactor: number;
  history?: { entries: Electron.NavigationEntry[]; index: number };
};

type BrowserPage = {
  pageId: number;
  openerPageId?: number;
  view: WebContentsView | null;
  hibernatedSnapshot?: HibernatedPageSnapshot;
  restorePromise?: Promise<void>;
  loading: boolean;
  refs: Map<string, number>;
  lastUsedAt: number;
  /** Shown to the user or signed in with a saved credential; never reclaimed. */
  retained: boolean;
};

type LiveBrowserPage = BrowserPage & {
  view: WebContentsView;
};

// Electron clears the native reference on destruction, even while the view is still reachable.
function liveWebContents(view: WebContentsView | null | undefined): Electron.WebContents | undefined {
  const contents = view?.webContents;
  return contents && !contents.isDestroyed?.() ? contents : undefined;
}

type AgentBrowserHostDeps = {
  partition: string;
  getMainWindow: () => BrowserWindow | null;
  getBrowserConfig: () => Partial<BrowserWebAccessConfig> | null | undefined;
  useSystemProxy: () => boolean;
  emitState: (event: AgentBrowserHostStateEvent) => void;
  credentialService: BrowserCredentialService;
  credentialApprovalService: BrowserCredentialApprovalService;
  resolveSessionKey: (sessionId?: string) => string | undefined;
  getLanguage: () => string;
  manualCredentialPreloadPath?: string;
  createXLogin?: (deps: XLoginDeps) => XLoginSession;
};

const textResult = (
  text: string,
  structuredContent?: Record<string, unknown>,
): BrowserToolResponse => ({
  content: [{ type: 'text', text }],
  ...(structuredContent ? { structuredContent } : {}),
});

const errorResult = (message: string): BrowserToolResponse => ({
  content: [{ type: 'text', text: message }],
  isError: true,
});

const readString = (value: unknown): string => typeof value === 'string' ? value : '';

const readPageId = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
);

const readTimeout = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_OPERATION_TIMEOUT_MS;
  }
  return Math.min(Math.round(value), MAX_OPERATION_TIMEOUT_MS);
};

const resolveManualCredentialPreloadPath = (): string => {
  const candidates = [
    path.join(__dirname, '..', 'manualCredentialCapturePreload.js'),
    path.join(__dirname, 'manualCredentialCapturePreload.js'),
  ];
  return candidates.find(candidate => fs.existsSync(candidate)) ?? candidates[1];
};

const normalizeAddress = (rawValue: string, language: string): string => {
  const value = rawValue.trim();
  if (!value) return DEFAULT_PAGE_URL;
  if (/^(?:https?:\/\/|about:blank$)/i.test(value)) return value;
  if (
    /^(?:localhost(?::\d+)?|[\w-]+:\d+|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?|[\w-]+(?:\.[\w-]+)+(?::\d+)?)(?:[/?#]|$)/i.test(value)
    && !/\s/.test(value)
  ) {
    return `https://${value}`;
  }
  return buildBrowserSearchUrl(value, language);
};

/**
 * Electron adds the app and Electron tokens to Chrome's user agent. Sites such
 * as Google sign-in reject embedded browsers by those tokens, so present the
 * plain Chrome user agent to them instead.
 */
export const toChromeUserAgent = (userAgent: string): string => userAgent
  .replace(/(\(KHTML, like Gecko\))\s+.*?\s*(Chrome\/)/, '$1 $2')
  .replace(/\s+Electron\/\S+/, '');

/**
 * Request URL patterns that receive the plain Chrome user agent. Keep the list
 * narrow: a session-wide Chrome user agent makes Cloudflare challenges loop
 * forever, because the rest of the Electron fingerprint does not match Chrome.
 */
export const CHROME_USER_AGENT_URL_PATTERNS = [
  'https://accounts.google.com/*',
] as const;

const USER_AGENT_HEADER = 'User-Agent';

/**
 * Device, hardware and external-protocol permissions denied during synchronous
 * permission checks. Passive web/iframe permissions such as `storage-access`
 * stay allowed so cross-origin challenge frames (e.g. Cloudflare Turnstile) can
 * verify and persist state; interactive permission requests are still denied by
 * `setPermissionRequestHandler`.
 */
const DENIED_PERMISSION_CHECKS: ReadonlySet<string> = new Set([
  'clipboard-read',
  'display-capture',
  'fullscreen',
  'geolocation',
  'hid',
  'idle-detection',
  'media',
  'mediaKeySystem',
  'midi',
  'midiSysex',
  'openExternal',
  'pointerLock',
  'serial',
  'speaker-selection',
  'usb',
  'window-management',
]);

export const isBlockedAgentBrowserUrl = (url: string, config: BrowserWebAccessConfig): boolean => {
  if (url === DEFAULT_PAGE_URL) return false;
  let hostname: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  } catch {
    return true;
  }

  return normalizeBrowserHostnamePolicyList(config.blockedHostnames).some(entry => {
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1);
      return hostname.endsWith(suffix) && hostname.length > suffix.length;
    }
    return hostname === entry || (entry.startsWith('www.') && hostname === entry.slice(4));
  });
};

const toSnapshotScalar = (value: unknown): string | number | boolean | undefined => {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return undefined;
};

const resolveKeyInput = (rawKey: string): { keyCode: string; modifiers: string[] } => {
  const parts = rawKey.split('+').map(part => part.trim()).filter(Boolean);
  const keyPart = parts.pop() || rawKey;
  const modifiers = parts.map(part => {
    switch (part.toUpperCase()) {
      case 'CTRL':
      case 'CONTROL':
        return 'control';
      case 'CMD':
      case 'COMMAND':
      case 'META':
        return 'meta';
      case 'ALT':
      case 'OPTION':
        return 'alt';
      case 'SHIFT':
        return 'shift';
      default:
        return part.toLowerCase();
    }
  });
  const normalizedKey = keyPart.toUpperCase().replace(/[_\s-]+/g, '');
  const keyCodeByName: Record<string, string> = {
    ENTER: 'Enter',
    RETURN: 'Enter',
    TAB: 'Tab',
    ESC: 'Escape',
    ESCAPE: 'Escape',
    BACKSPACE: 'Backspace',
    DELETE: 'Delete',
    SPACE: 'Space',
    ARROWUP: 'Up',
    ARROWDOWN: 'Down',
    ARROWLEFT: 'Left',
    ARROWRIGHT: 'Right',
    HOME: 'Home',
    END: 'End',
    PAGEUP: 'PageUp',
    PAGEDOWN: 'PageDown',
  };
  return {
    keyCode: keyCodeByName[normalizedKey] ?? keyPart,
    modifiers,
  };
};

export function getDshBrowserToolStart(
  sessionId: string,
  name: string | undefined,
  input?: Record<string, unknown>,
): AgentBrowserToolEvent | undefined {
  if (!name?.startsWith(AgentBrowserMcpToolPrefix)) return;
  const action = name.slice(AgentBrowserMcpToolPrefix.length);
  const targetId = action === BrowserMcpTool.TakeScreenshot ? undefined : readPageId(input?.pageId)?.toString();
  return { sessionId, phase: AgentBrowserToolPhase.Start, action, targetId };
}

/** Panel updates are optional. A failure here must not abort synchronous Cowork message delivery. */
export function forwardDshBrowserToolStart(
  sessionId: string,
  metadata: CoworkMessageMetadata | undefined,
  getConfig: () => BrowserWebAccessConfig,
  getHost: () => Pick<AgentBrowserHost, 'handleToolEvent'>,
): void {
  // Replaying a tool must not change the current tab. Live external calls also have a native ID.
  if (!metadata || metadata.isDshReplay) return;
  try {
    const event = getDshBrowserToolStart(sessionId, metadata.toolName, metadata.toolInput);
    if (event && getConfig().displayMode === BrowserDisplayMode.InApp) getHost().handleToolEvent(event);
  } catch (error) {
    console.warn('[AgentBrowserHost] Failed to update browser panel for tool event', error);
  }
}

export class AgentBrowserHost {
  private readonly lifetime = new AbortController();
  private readonly pages = new Map<number, BrowserPage>();
  private readonly browserSession: Session;
  private readonly passkeys: BrowserPasskeyService;
  private readonly xLogin?: XLoginSession;
  private nextPageId = 1;
  private selectedPageId: number | undefined;
  private attachedPageId: number | undefined;
  private credentialLoginView: WebContentsView | null = null;
  private credentialLoginViewAttached = false;
  private credentialLoginState: BrowserCredentialLoginState | undefined;
  private preserveCredentialLoginStatusForNavigationPageId: number | undefined;
  private readonly credentialLogin: AgentBrowserCredentialLogin;
  private credentialSavePrompt: BrowserCredentialSavePrompt | undefined;
  private readonly manualCredentialCapture: ManualCredentialCaptureService;
  private readonly manualCredentialPreloadPath: string;
  private desiredVisible = false;
  private windowVisible = false;
  private bounds = { x: 0, y: 0, width: 1, height: 1 };
  private activeSessionId: string | undefined;
  private lastError: string | undefined;
  private proxyReady: Promise<void> = Promise.resolve();
  private browserToolBootstrapPagePromise: Promise<BrowserPage> | null = null;
  private reusableBrowserToolBootstrapPageId: number | undefined;
  private readonly debuggerActiveCounts = new Map<number, number>();
  private readonly pendingScreenshots = new Map<number, number>();
  private readonly hibernateTiming = resolveAgentBrowserHibernateTiming();
  private hibernateTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: AgentBrowserHostDeps) {
    this.windowVisible = Boolean(this.deps.getMainWindow()?.isVisible());
    this.browserSession = session.fromPartition(this.deps.partition, { cache: true });
    const chromeUserAgent = toChromeUserAgent(this.browserSession.getUserAgent());
    this.browserSession.webRequest.onBeforeSendHeaders(
      { urls: [...CHROME_USER_AGENT_URL_PATTERNS] },
      (details, callback) => {
        callback({ requestHeaders: { ...details.requestHeaders, [USER_AGENT_HEADER]: chromeUserAgent } });
      },
    );
    this.browserSession.setPermissionCheckHandler((_webContents, permission) => !DENIED_PERMISSION_CHECKS.has(permission));
    this.browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });
    this.passkeys = new BrowserPasskeyService({
      session: this.browserSession,
      getMainWindow: this.deps.getMainWindow,
      onChanged: () => this.emitState(),
    });
    this.manualCredentialPreloadPath = this.deps.manualCredentialPreloadPath
      ?? resolveManualCredentialPreloadPath();
    this.manualCredentialCapture = new ManualCredentialCaptureService({
      credentialService: this.deps.credentialService,
      getSaveMode: () => normalizeBrowserWebAccessConfig(
        this.deps.getBrowserConfig(),
      ).credentialSaveMode,
      onPromptChanged: prompt => {
        this.credentialSavePrompt = prompt;
        this.emitState();
      },
    });
    this.credentialLogin = new AgentBrowserCredentialLogin({
      browserSession: this.browserSession,
      credentialService: this.deps.credentialService,
      approvalService: this.deps.credentialApprovalService,
      getUseMode: () => normalizeBrowserWebAccessConfig(
        this.deps.getBrowserConfig(),
      ).credentialUseMode,
      resolveSessionKey: this.deps.resolveSessionKey,
      onViewChanged: view => {
        this.setCredentialLoginView(view);
      },
      onStateChanged: state => {
        this.credentialLoginState = state;
        this.emitState();
      },
    });
    this.xLogin = deps.createXLogin?.({
      isAllowed: url => this.isAllowedUrl(url),
      useSystemProxy: deps.useSystemProxy,
      onChanged: () => {
        if (this.lifetime.signal.aborted) return;
        this.syncAttachment();
        this.emitState();
      },
      onFrame: frame => {
        const window = deps.getMainWindow();
        if (!this.lifetime.signal.aborted && window && !window.isDestroyed() && frame.pageId === this.selectedPageId) {
          window.webContents.send(BrowserIpc.XFrame, frame);
        }
      },
    });
    this.refreshProxy();
    this.hibernateTimer = setInterval(() => {
      this.hibernateIdlePages();
    }, this.hibernateTiming.sweepIntervalMs);
    this.hibernateTimer.unref?.();
  }

  getState(): AgentBrowserHostState {
    if (this.pruneDestroyedPages()) this.syncAttachment();
    const tabs = Array.from(this.pages.values()).map(page => {
      const xTab = this.xLogin?.tab(page.pageId, page.pageId === this.selectedPageId);
      if (xTab) return xTab;
      const webContents = liveWebContents(page.view);
      if (!webContents) {
        const snapshot = page.hibernatedSnapshot;
        const url = snapshot?.url || DEFAULT_PAGE_URL;
        return {
          pageId: page.pageId,
          title: snapshot?.title || url || 'New tab',
          url,
          selected: page.pageId === this.selectedPageId,
          loading: false,
          canGoBack: (snapshot?.history?.index ?? 0) > 0,
          canGoForward: snapshot?.history ? snapshot.history.index < snapshot.history.entries.length - 1 : false,
          zoomFactor: snapshot?.zoomFactor ?? 1,
        };
      }
      const navigationHistory = webContents.navigationHistory;
      return {
        pageId: page.pageId,
        title: webContents.getTitle() || webContents.getURL() || 'New tab',
        url: webContents.getURL() || DEFAULT_PAGE_URL,
        selected: page.pageId === this.selectedPageId,
        loading: page.loading,
        canGoBack: navigationHistory.canGoBack(),
        canGoForward: navigationHistory.canGoForward(),
        zoomFactor: webContents.getZoomFactor(),
      };
    });
    const selected = tabs.find(tab => tab.selected);
    const openerId = this.getSelectedPage()?.openerPageId;
    const xLogin = selected && !this.credentialLogin.isActive
      ? this.xLogin?.state(selected.pageId, selected.url, tabs.find(tab => tab.pageId === openerId)?.url)
      : undefined;
    return {
      tabs,
      ...(xLogin ? { xLogin } : {}),
      ...(this.selectedPageId ? { selectedPageId: this.selectedPageId } : {}),
      visible: this.attachedPageId !== undefined || this.credentialLoginViewAttached
        || Boolean(this.selectedXTab && this.windowVisible && this.desiredVisible),
      updatedAt: Date.now(),
      ...(this.credentialLoginState ? { credentialLogin: this.credentialLoginState } : {}),
      ...(this.credentialSavePrompt ? { credentialSavePrompt: this.credentialSavePrompt } : {}),
      passkey: this.passkeys.getNotice(this.credentialLoginView?.webContents ?? this.getSelectedPage()?.view?.webContents),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  setView(options: {
    sessionId?: string;
    visible: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
  }): AgentBrowserHostState {
    if (options.sessionId?.trim()) {
      this.activeSessionId = options.sessionId.trim();
    }
    this.desiredVisible = options.visible;
    if (options.bounds) {
      this.bounds = this.normalizeBounds(options.bounds);
    }
    this.syncAttachment();
    return this.getState();
  }

  setWindowVisible(visible: boolean): void {
    this.windowVisible = visible;
    this.syncAttachment();
  }

  /** Capture a JPEG snapshot of the currently visible browser view for overlay occlusion cover. */
  async captureActiveViewSnapshot(): Promise<string | null> {
    const view = this.credentialLoginView ?? this.getSelectedPage()?.view;
    if (!view || !view.webContents || view.webContents.isDestroyed() || !this.desiredVisible) return null;
    try {
      const image = await view.webContents.capturePage(undefined, { stayHidden: true });
      if (!image || image.isEmpty()) return null;
      return `data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}`;
    } catch {
      return null;
    }
  }

  private get selectedXTab(): XLoginSession | undefined {
    return this.xLogin?.connected && this.xLogin.pageId === this.selectedPageId ? this.xLogin : undefined;
  }

  async handleXLogin(request: XLoginRequest): Promise<boolean> {
    const state = this.getState().xLogin;
    if (!this.xLogin || !state || state.pageId !== request.pageId || this.lifetime.signal.aborted) return false;
    if (request.action !== XLoginAction.Cancel && (!this.desiredVisible || !this.windowVisible)) return false;
    if (request.action === XLoginAction.Open) {
      this.manualCredentialCapture.clearPage(request.pageId);
      this.lastError = undefined;
    }
    await this.xLogin.act(request, state);
    return !this.lifetime.signal.aborted;
  }

  async sendXInput(input: XPageInput): Promise<void> {
    if (this.desiredVisible && this.windowVisible && !this.credentialLogin.isActive) await this.selectedXTab?.input(input);
  }

  resolvePasskey(request: BrowserPasskeyRequest): AgentBrowserHostState {
    const webContents = this.credentialLoginView?.webContents ?? this.getSelectedPage()?.view?.webContents;
    if (webContents) this.passkeys.resolve(webContents, request);
    return this.getState();
  }

  refreshConfig(): void {
    const config = normalizeBrowserWebAccessConfig(this.deps.getBrowserConfig());
    if (config.displayMode !== BrowserDisplayMode.InApp) {
      this.desiredVisible = false;
      this.syncAttachment();
    }
    if (config.displayMode !== BrowserDisplayMode.InApp || !this.isAllowedUrl(XSite.Login) || !this.isAllowedUrl(XSite.Google)) {
      void this.xLogin?.close();
    }
    this.manualCredentialCapture.refreshConfig();
    this.refreshProxy();
  }

  handleToolEvent(event: AgentBrowserToolEvent): void {
    this.activeSessionId = event.sessionId;
    const targetPageId = readPageId(Number(event.targetId));
    if (targetPageId && this.pages.has(targetPageId)) {
      if (this.credentialLogin.isActive) {
        this.selectedPageId = targetPageId;
        this.emitState(event.sessionId);
        return;
      }
      this.selectPage(targetPageId, event.sessionId);
      return;
    }
    this.emitState(event.sessionId);
  }

  async navigate(url: string, sessionId?: string): Promise<AgentBrowserHostState> {
    this.assertCredentialLoginInactive();
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    const existing = this.getSelectedPage();
    const target = this.normalizeAddress(url);
    if (this.selectedXTab && isSite(target, XSite.Origin)) {
      await this.selectedXTab.navigate(AgentBrowserNavigation.Url, target);
      return this.getState();
    }
    if (existing && this.xLogin?.pageId === existing.pageId) await this.xLogin.close();
    const page = existing
      ? await this.resolveLivePage(existing.pageId, { skipRestoreLoad: true })
      : await this.createPage(DEFAULT_PAGE_URL);
    this.markBrowserToolBootstrapPageUsed(page.pageId);
    await this.navigatePage(page, target, DEFAULT_OPERATION_TIMEOUT_MS);
    return this.getState();
  }

  goBack(): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    if (this.selectedXTab) {
      void this.selectedXTab.navigate(AgentBrowserNavigation.Back).catch(() => {});
      return this.getState();
    }
    this.clearCredentialLoginStatus();
    const page = this.requireSelectedPage();
    if (page.view.webContents.navigationHistory.canGoBack()) {
      page.view.webContents.navigationHistory.goBack();
    }
    return this.getState();
  }

  goForward(): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    if (this.selectedXTab) {
      void this.selectedXTab.navigate(AgentBrowserNavigation.Forward).catch(() => {});
      return this.getState();
    }
    this.clearCredentialLoginStatus();
    const page = this.requireSelectedPage();
    if (page.view.webContents.navigationHistory.canGoForward()) {
      page.view.webContents.navigationHistory.goForward();
    }
    return this.getState();
  }

  reload(): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    if (this.selectedXTab) {
      void this.selectedXTab.navigate(AgentBrowserNavigation.Reload).catch(() => {});
      return this.getState();
    }
    this.clearCredentialLoginStatus();
    const selected = this.getSelectedPage();
    if (!selected) throw new Error('No LobsterAI browser page is open.');
    const contents = liveWebContents(selected.view);
    if (contents) contents.reload();
    else this.ensurePageAwake(selected);
    return this.getState();
  }

  stop(): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    const selected = this.getSelectedPage();
    if (!selected) throw new Error('No LobsterAI browser page is open.');
    liveWebContents(selected.view)?.stop();
    return this.getState();
  }

  async newPage(sessionId?: string): Promise<AgentBrowserHostState> {
    this.assertCredentialLoginInactive();
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    await this.createPage(DEFAULT_PAGE_URL);
    return this.getState();
  }

  async captureScreenshot(sessionId?: string): Promise<NativeImage> {
    this.assertCredentialLoginInactive();
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    if (this.selectedXTab) return nativeImage.createFromBuffer(await this.selectedXTab.capture());
    const page = this.requireSelectedPage();
    const data = await this.withDebugger(page, () => this.capturePageScreenshot(page, {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
    }));
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
    if (image.isEmpty()) {
      throw new Error('The in-app browser screenshot is empty.');
    }
    return image;
  }

  setZoomFactor(factor: number, sessionId?: string): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    if (!Number.isFinite(factor)) {
      throw new Error('A valid browser zoom factor is required.');
    }
    const normalizedFactor = Math.min(
      AgentBrowserZoom.Max,
      Math.max(AgentBrowserZoom.Min, Number(factor.toFixed(2))),
    );
    if (this.selectedXTab) void this.selectedXTab.zoom(normalizedFactor).catch(() => {});
    else this.requireSelectedPage().view.webContents.setZoomFactor(normalizedFactor);
    this.emitState();
    return this.getState();
  }

  async clearCookies(sessionId?: string): Promise<AgentBrowserHostState> {
    this.assertCredentialLoginInactive();
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    await this.xLogin?.clearCookies();
    await this.browserSession.clearStorageData({ storages: ['cookies'] });
    await this.browserSession.cookies.flushStore();
    return this.getState();
  }

  async clearCache(sessionId?: string): Promise<AgentBrowserHostState> {
    this.assertCredentialLoginInactive();
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    await this.browserSession.clearCache();
    return this.getState();
  }

  selectPage(pageId: number, sessionId?: string): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    const page = this.requireExistingPage(pageId);
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    if (pageId !== this.selectedPageId) this.clearCredentialLoginStatus();
    this.selectedPageId = pageId;
    page.lastUsedAt = Date.now();
    this.syncAttachment();
    this.emitState(sessionId);
    return this.getState();
  }

  closePage(pageId: number): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    this.clearCredentialLoginStatus();
    this.destroyPage(this.requireExistingPage(pageId));
    this.syncAttachment();
    this.emitState();
    return this.getState();
  }

  dismissCredentialLoginStatus(sessionId?: string): AgentBrowserHostState {
    this.assertCredentialLoginInactive();
    if (sessionId?.trim()) this.activeSessionId = sessionId.trim();
    this.clearCredentialLoginStatus();
    this.emitState();
    return this.getState();
  }

  resolveCredentialSavePrompt(
    requestId: string,
    decision: BrowserCredentialSaveDecision,
  ): AgentBrowserHostState {
    this.manualCredentialCapture.resolvePrompt(requestId, decision);
    this.lastError = undefined;
    this.emitState();
    return this.getState();
  }

  /** Session, proxy readiness and URL policy for hidden pages that must behave like in-app pages. */
  getBackgroundPageContext(): { session: Session; whenReady: () => Promise<void>; isAllowedUrl: (url: string) => boolean } {
    return {
      session: this.browserSession,
      whenReady: () => this.proxyReady,
      isAllowedUrl: url => this.isAllowedUrl(url),
    };
  }

  async handleToolRequest(request: BrowserToolRequest, sourceSessionId?: string): Promise<BrowserToolResponse> {
    const config = normalizeBrowserWebAccessConfig(this.deps.getBrowserConfig());
    if (config.displayMode !== BrowserDisplayMode.InApp) {
      return errorResult('The LobsterAI in-app browser mode is not enabled.');
    }
    if (this.credentialLogin.isActive && request.tool !== BrowserMcpTool.LoginWithSavedCredential) {
      return errorResult('A secure saved-credential sign-in is in progress. Wait for it to finish.');
    }

    try {
      if (request.tool === BrowserMcpTool.LoginWithSavedCredential && !sourceSessionId?.trim()) {
        throw new Error('Saved-credential sign-in requires a calling desktop session.');
      }
      const signal = request.signal ? AbortSignal.any([request.signal, this.lifetime.signal]) : this.lifetime.signal;
      signal.throwIfAborted();
      const pageId = readPageId(request.args.pageId) ?? this.selectedPageId;
      const tabAction = request.tool === BrowserMcpTool.NewPage || request.tool === BrowserMcpTool.ListPages
        || request.tool === BrowserMcpTool.SelectPage || request.tool === BrowserMcpTool.ClosePage;
      const result = !tabAction && pageId && this.xLogin?.pageId === pageId
        ? await this.xLogin.handleTool({ ...request, signal })
        : await this.dispatchTool(request.tool, request.args, signal, sourceSessionId);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Tool failures belong to the tool result, not the page's navigation state.
      if (!request.signal?.aborted) console.warn('[AgentBrowserHost] Browser tool failed:', request.tool, error);
      return errorResult(message);
    } finally {
      const usedPageId = readPageId(request.args.pageId) ?? this.selectedPageId;
      const usedPage = usedPageId ? this.pages.get(usedPageId) : undefined;
      if (usedPage) usedPage.lastUsedAt = Date.now();
    }
  }

  async dispose(): Promise<void> {
    if (this.hibernateTimer) {
      clearInterval(this.hibernateTimer);
      this.hibernateTimer = null;
    }
    this.lifetime.abort(new Error('Browser account context changed.'));
    this.desiredVisible = false;
    this.passkeys.dispose();
    const closingLogin = this.credentialLogin.dispose();
    this.manualCredentialCapture.dispose();
    this.detachCredentialLoginView();
    this.pendingScreenshots.clear();
    this.detachPage(this.attachedPageId);
    for (const page of this.pages.values()) {
      const contents = liveWebContents(page.view);
      page.view = null;
      if (!contents) continue;
      if (contents.debugger.isAttached()) contents.debugger.detach();
      contents.close();
    }
    this.pages.clear();
    this.debuggerActiveCounts.clear();
    this.selectedPageId = undefined;

    // The app's graceful cleanup ends with app.exit(), which does not give
    // Chromium its normal shutdown window. Explicitly flush the persistent
    // partition so recently issued login cookies and DOM storage survive an
    // immediate app restart.
    this.browserSession.flushStorageData();
    await Promise.all([closingLogin, this.xLogin?.close(), this.browserSession.cookies.flushStore()]);
    console.log('[AgentBrowserHost] Persistent browser storage flushed on quit.');
  }

  private async dispatchTool(tool: string, args: Record<string, unknown>, signal?: AbortSignal, sourceSessionId?: string): Promise<BrowserToolResponse> {
    switch (tool) {
      case BrowserMcpTool.ListPages:
        await this.ensureBrowserToolPageBaseline();
        return this.pagesResult();
      case BrowserMcpTool.NewPage: {
        if (this.browserToolBootstrapPagePromise) {
          await this.browserToolBootstrapPagePromise;
        }
        const url = this.normalizeAddress(readString(args.url) || DEFAULT_PAGE_URL);
        const timeoutMs = readTimeout(args.timeout);
        const bootstrapPage = this.takeReusableBrowserToolBootstrapPage();
        const page = bootstrapPage ?? this.createTopLevelPage();
        this.selectedPageId = page.pageId;
        let download: string | undefined;
        if (!bootstrapPage || (page.view.webContents.getURL() || DEFAULT_PAGE_URL) !== url) {
          try {
            download = await this.navigateToolUrl(page, url, timeoutMs);
          } catch (error) {
            if (!bootstrapPage) {
              this.lastError = error instanceof Error ? error.message : String(error);
              this.emitState();
            }
            throw error;
          }
        }
        this.syncAttachment();
        this.emitState();
        return this.pagesResult(download);
      }
      case BrowserMcpTool.SelectPage:
        this.selectPage(this.requirePageId(args.pageId));
        return this.pagesResult();
      case BrowserMcpTool.ClosePage:
        this.closePage(this.requirePageId(args.pageId));
        return this.pagesResult();
      case BrowserMcpTool.NavigatePage: {
        const type = readString(args.type) || AgentBrowserNavigation.Url;
        const page = await this.resolveLivePage(args.pageId, {
          skipRestoreLoad: type === AgentBrowserNavigation.Url,
        });
        this.markBrowserToolBootstrapPageUsed(page.pageId);
        const timeout = readTimeout(args.timeout);
        if (type === AgentBrowserNavigation.Url) {
          const url = readString(args.url);
          if (!url) throw new Error('A URL is required for browser navigation.');
          const download = await this.navigateToolUrl(page, this.normalizeAddress(url), timeout);
          if (download) return textResult(download, { message: download });
        } else {
          await this.navigatePage(page, page.view.webContents.getURL(), timeout, undefined, type);
        }
        return textResult('Page navigated.', { message: 'Page navigated.' });
      }
      case BrowserMcpTool.TakeSnapshot:
        return this.takeSnapshot(await this.resolveLivePage(args.pageId));
      case BrowserMcpTool.TakeScreenshot:
        return this.takeScreenshot(await this.resolveLivePage(args.pageId), args);
      case BrowserMcpTool.Click:
        await this.click(await this.resolveLivePage(args.pageId), readString(args.uid), args.dblClick === true);
        return textResult('Element clicked.');
      case BrowserMcpTool.Fill:
        await this.fill(await this.resolveLivePage(args.pageId), readString(args.uid), readString(args.value));
        return textResult('Element filled.');
      case BrowserMcpTool.FillForm:
        await this.fillForm(await this.resolveLivePage(args.pageId), args.elements);
        return textResult('Form filled.');
      case BrowserMcpTool.Hover:
        await this.hover(await this.resolveLivePage(args.pageId), readString(args.uid));
        return textResult('Element hovered.');
      case BrowserMcpTool.Drag:
        await this.drag(
          await this.resolveLivePage(args.pageId),
          readString(args.from_uid),
          readString(args.to_uid),
        );
        return textResult('Element dragged.');
      case BrowserMcpTool.UploadFile:
        await this.uploadFile(await this.resolveLivePage(args.pageId), readString(args.uid), readString(args.filePath));
        return textResult('File uploaded.');
      case BrowserMcpTool.PressKey:
        this.pressKey(await this.resolveLivePage(args.pageId), readString(args.key));
        return textResult('Key pressed.');
      case BrowserMcpTool.ResizePage:
        return textResult('The in-app browser size is controlled by the LobsterAI panel.');
      case BrowserMcpTool.HandleDialog:
        await this.handleDialog(await this.resolveLivePage(args.pageId), readString(args.action), readString(args.promptText));
        return textResult('Dialog handled.');
      case BrowserMcpTool.EvaluateScript:
        return this.evaluateScript(await this.resolveLivePage(args.pageId), readString(args.function), args.args);
      case BrowserMcpTool.WaitFor:
        await this.waitForText(await this.resolveLivePage(args.pageId), readString(args.text), readTimeout(args.timeout), signal);
        return textResult('Text found.');
      case BrowserMcpTool.LoginWithSavedCredential: {
        const page = await this.resolveLivePage(args.pageId);
        const result = await this.credentialLogin.login({
          url: page.view.webContents.getURL(),
          sessionId: sourceSessionId,
          signal,
          accountHint: readString(args.accountHint) || undefined,
          reason: readString(args.reason) || undefined,
        });
        if (
          result.outcome === BrowserCredentialLoginOutcome.Authenticated
          || result.outcome === BrowserCredentialLoginOutcome.Submitted
          || result.outcome === BrowserCredentialLoginOutcome.NeedsMfa
          || result.outcome === BrowserCredentialLoginOutcome.NeedsCaptcha
        ) {
          page.retained = true;
          this.preserveCredentialLoginStatusForNavigationPageId = page.pageId;
          page.view.webContents.reload();
        }
        return {
          // Only the outcome leaves the desktop. The selected account and native navigation
          // errors may contain private data even when the actual password stayed in the vault.
          ...textResult(result.outcome === BrowserCredentialLoginOutcome.Failed
            ? 'Saved-credential sign-in failed.' : result.message, { outcome: result.outcome }),
          ...(result.outcome === BrowserCredentialLoginOutcome.Failed
            || result.outcome === BrowserCredentialLoginOutcome.Denied
            ? { isError: true }
            : {}),
        };
      }
      default:
        throw new Error(`Unsupported LobsterAI browser tool: ${tool}`);
    }
  }

  private createTopLevelPage(): LiveBrowserPage {
    const page = this.createPageView();
    this.reclaimIdleBackgroundPages(page.pageId);
    return page;
  }

  private async createPage(
    url: string,
    timeoutMs = DEFAULT_OPERATION_TIMEOUT_MS,
  ): Promise<LiveBrowserPage> {
    const page = this.createTopLevelPage();
    try {
      await this.navigatePage(page, url, timeoutMs);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.emitState();
      throw error;
    }
    return page;
  }

  private getPageWebPreferences(): Electron.WebPreferences {
    return {
      partition: this.deps.partition,
      preload: this.manualCredentialPreloadPath,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      plugins: false,
      devTools: false,
      spellcheck: false,
      navigateOnDragDrop: false,
    };
  }

  private createPageView(
    options: Electron.WebContentsViewConstructorOptions = { webPreferences: this.getPageWebPreferences() },
    openerPageId?: number,
  ): LiveBrowserPage {
    this.lifetime.signal.throwIfAborted();
    const pageId = this.nextPageId++;
    const view = new WebContentsView(options);
    view.setBackgroundColor('#ffffff');
    view.setBounds(this.getDetachedViewBounds());
    const page: LiveBrowserPage = {
      pageId,
      openerPageId,
      view,
      loading: false,
      refs: new Map(),
      lastUsedAt: Date.now(),
      retained: false,
    };
    this.pages.set(pageId, page);
    this.selectedPageId = pageId;
    this.installPageHandlers(page);
    this.passkeys.watch(view.webContents, pageId);
    this.syncAttachment();
    this.emitState();

    return page;
  }

  private installPageHandlers(page: LiveBrowserPage): void {
    const view = page.view;
    const webContents = view.webContents;
    const isCurrentWebContents = () => page.view === view && view.webContents === webContents;
    const emit = () => {
      if (isCurrentWebContents()) this.emitState();
    };
    webContents.on('did-start-loading', () => {
      if (!isCurrentWebContents()) return;
      page.loading = true;
      this.lastError = undefined;
      emit();
    });
    webContents.on('did-stop-loading', () => {
      if (!isCurrentWebContents()) return;
      page.loading = false;
      if (this.preserveCredentialLoginStatusForNavigationPageId === page.pageId) {
        this.preserveCredentialLoginStatusForNavigationPageId = undefined;
      }
      emit();
    });
    webContents.on('page-title-updated', emit);
    webContents.on('did-navigate', () => {
      if (!isCurrentWebContents()) return;
      page.refs.clear();
      if (this.preserveCredentialLoginStatusForNavigationPageId !== page.pageId) {
        this.clearCredentialLoginStatus();
      }
      emit();
    });
    webContents.on('did-navigate-in-page', () => {
      if (!isCurrentWebContents()) return;
      if (this.preserveCredentialLoginStatusForNavigationPageId !== page.pageId) {
        this.clearCredentialLoginStatus();
      }
      emit();
    });
    webContents.on('ipc-message', (_event, channel, ...args) => {
      if (!isCurrentWebContents()) return;
      if (channel !== ManualCredentialCaptureChannel.Event) return;
      const captureEvent = parseManualCredentialCaptureEvent(args[0]);
      if (!captureEvent) return;
      const url = webContents.getURL();
      if (captureEvent.type === ManualCredentialCaptureEventType.Submitted) {
        this.manualCredentialCapture.capture({
          pageId: page.pageId,
          url,
          username: captureEvent.username,
          password: captureEvent.password,
          formKind: captureEvent.formKind,
        });
        return;
      }
      this.manualCredentialCapture.observePageState({
        pageId: page.pageId,
        url,
        hasPasswordField: captureEvent.hasPasswordField,
      });
    });
    webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isCurrentWebContents()) return;
      if (!isMainFrame || errorCode === -3) return;
      page.loading = false;
      this.lastError = `${errorDescription} (${validatedURL})`;
      emit();
    });
    webContents.on('render-process-gone', (_event, details) => {
      if (!isCurrentWebContents()) return;
      console.error('[AgentBrowserHost] Browser renderer exited:', {
        pageId: page.pageId,
        reason: details.reason,
        exitCode: details.exitCode,
      });
    });
    webContents.on('destroyed', () => {
      // The getter may already be empty. A delayed event from a hibernated view
      // must never remove its snapshot or the replacement created on wake.
      if (page.view !== view || this.lifetime.signal.aborted) return;
      console.debug('[AgentBrowserHost] Browser page destroyed:', page.pageId);
      this.forgetPage(page);
      this.syncAttachment();
      this.emitState();
    });
    const preventBlockedNavigation = (event: Electron.Event, targetUrl: string) => {
      if (!this.isAllowedUrl(targetUrl)) {
        event.preventDefault();
        this.lastError = 'Navigation was blocked by the LobsterAI browser access policy.';
        emit();
      }
    };
    webContents.on('will-navigate', preventBlockedNavigation);
    webContents.on('will-redirect', preventBlockedNavigation);
    webContents.setWindowOpenHandler(({ url, referrer, postBody }) => {
      if (!this.isAllowedUrl(url) || this.xLogin?.requestPopup(page.pageId, webContents.getURL(), url)) {
        return { action: BrowserWindowOpenAction.Deny };
      }
      return {
        action: BrowserWindowOpenAction.Allow,
        overrideBrowserWindowOptions: { webPreferences: this.getPageWebPreferences() },
        createWindow: options => {
          // Adopt Chromium's popup instead of reopening its URL: OAuth relies on
          // the original window.opener, WindowProxy and pending navigation.
          const viewOptions: Electron.WebContentsViewConstructorOptions = options;
          const childPage = this.createPageView(viewOptions, page.pageId);
          if (!viewOptions.webContents) {
            // Background links can defer WebContents creation. Only these need
            // an explicit navigation; loading a native popup again loses POSTs.
            void this.navigatePage(childPage, url, DEFAULT_OPERATION_TIMEOUT_MS, {
              httpReferrer: referrer,
              ...(postBody ? {
                postData: postBody.data,
                extraHeaders: `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}`,
              } : {}),
            }).catch(error => {
              console.warn('[AgentBrowserHost] Failed to open child page:', error);
            });
          }
          return childPage.view.webContents;
        },
      };
    });
  }

  private async navigateToolUrl(page: LiveBrowserPage, url: string, timeoutMs: number): Promise<string | undefined> {
    const contents = page.view.webContents;
    const requestedUrl = URL.canParse(url) ? new URL(url).href : url;
    let started!: (filename: string) => void;
    const download = new Promise<string>(resolve => { started = resolve; });
    const onDownload = (event: Electron.Event, item: Electron.DownloadItem, source: Electron.WebContents) => {
      if (source === contents && !event.defaultPrevented && item.getURLChain()[0] === requestedUrl) started(item.getFilename());
    };
    this.browserSession.on('will-download', onDownload);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.navigatePage(page, url, timeoutMs);
    } catch (error) {
      // Chromium rejects loadURL before delivering will-download for attachments.
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'ERR_FAILED' && code !== 'ERR_ABORTED') throw error;
      const filename = await Promise.race([
        download,
        new Promise<undefined>(resolve => {
          timer = setTimeout(() => resolve(undefined), DOWNLOAD_HANDOFF_GRACE_MS);
        }),
      ]);
      if (!filename) throw error;
      const message = `Download started for ${JSON.stringify(filename)}. Check the download before retrying.`;
      if (this.lastError === `${code} (${url})`) this.lastError = undefined;
      this.emitState();
      return message;
    } finally {
      if (timer) clearTimeout(timer);
      this.browserSession.removeListener('will-download', onDownload);
    }
  }

  private async navigatePage(
    page: LiveBrowserPage,
    url: string,
    timeoutMs: number,
    loadOptions?: Electron.LoadURLOptions,
    type: string = AgentBrowserNavigation.Url,
  ): Promise<void> {
    if (!this.isAllowedUrl(url)) {
      throw new Error('Navigation was blocked by the LobsterAI browser access policy.');
    }
    this.clearCredentialLoginStatus();
    this.lastError = undefined;
    const view = page.view;
    await this.proxyReady;
    await this.passkeys.ready;
    const webContents = page.view === view && liveWebContents(view);
    if (!webContents) throw new Error(`Browser page ${page.pageId} does not exist.`);
    const history = webContents.navigationHistory;
    const previousUrl = webContents.getURL();
    let sameDocument = false;
    const onStartNavigation = (_event: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
      if (isMainFrame) sameDocument = isInPlace;
    };
    let stopped!: () => void;
    const loadStopped = new Promise<void>(resolve => { stopped = resolve; });
    const start = (): Promise<void> | void => {
      switch (type) {
        case AgentBrowserNavigation.Url: {
          const load = loadOptions ? webContents.loadURL(url, loadOptions) : webContents.loadURL(url);
          return load.then(async () => {
            // The previous document can finish after the next loadURL starts.
            if (!documentCommitted && !sameDocument && previousUrl && previousUrl !== url && webContents.getURL() === previousUrl) {
              await loadStopped;
              if (!documentCommitted && webContents.getURL() === previousUrl) {
                throw Object.assign(new Error('Navigation stopped before the document committed.'), { code: 'ERR_FAILED' });
              }
            }
          });
        }
        case AgentBrowserNavigation.Back:
        case AgentBrowserNavigation.Forward: {
          const offset = type === AgentBrowserNavigation.Back ? -1 : 1;
          const entry = history.getEntryAtIndex(history.getActiveIndex() + offset);
          if (!entry || !this.isAllowedUrl(entry.url)) throw new Error('No available page in that direction.');
          return history.goToOffset(offset);
        }
        case AgentBrowserNavigation.Reload:
          return webContents.reload();
        default:
          throw new Error('Unknown browser navigation type.');
      }
    };
    let documentCommitted = false;
    const onCommit = () => { documentCommitted = true; };
    let ready!: () => void;
    let failed!: (error: Error) => void;
    const documentReady = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    const onDocumentReady = () => { if (documentCommitted) ready(); };
    const onSameDocument = (_event: Electron.Event, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) ready();
    };
    const onFailure = (_event: Electron.Event, _code: number, description: string, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) failed(new Error(description));
    };
    webContents.on('did-navigate', onCommit);
    webContents.on('dom-ready', onDocumentReady);
    if (type === AgentBrowserNavigation.Url) {
      webContents.on('did-start-navigation', onStartNavigation);
      webContents.on('did-stop-loading', stopped);
    } else {
      webContents.on('did-navigate-in-page', onSameDocument);
      webContents.on('did-fail-load', onFailure);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        start() ?? documentReady,
        // A top-level document can be used while images keep loading. Ignore
        // readiness from the previous document; loadURL still owns load errors.
        documentReady,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`Browser navigation timed out after ${timeoutMs}ms.`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      webContents.removeListener('did-start-navigation', onStartNavigation);
      webContents.removeListener('did-stop-loading', stopped);
      webContents.removeListener('did-navigate', onCommit);
      webContents.removeListener('dom-ready', onDocumentReady);
      webContents.removeListener('did-navigate-in-page', onSameDocument);
      webContents.removeListener('did-fail-load', onFailure);
    }
  }

  private normalizeAddress(rawValue: string): string {
    return normalizeAddress(rawValue, this.deps.getLanguage());
  }

  private isAllowedUrl(url: string): boolean {
    return !isBlockedAgentBrowserUrl(
      url,
      normalizeBrowserWebAccessConfig(this.deps.getBrowserConfig()),
    );
  }

  private refreshProxy(): void {
    this.proxyReady = this.browserSession
      .setProxy({ mode: this.deps.useSystemProxy() ? 'system' : 'direct' })
      .catch(error => {
        console.warn('[AgentBrowserHost] Failed to configure proxy:', error);
      });
  }

  /**
   * OpenClaw 2026.8.1 refuses to create the first page for an existing-session
   * profile without a CDP endpoint. LobsterAI intentionally uses its authenticated
   * MCP bridge instead of exposing Electron CDP, so provide one blank baseline page
   * before list_pages returns. Concurrent probes share the same initialization.
   */
  private async ensureBrowserToolPageBaseline(): Promise<void> {
    if (this.browserToolBootstrapPagePromise) {
      await this.browserToolBootstrapPagePromise;
      return;
    }
    if (this.pruneDestroyedPages()) this.syncAttachment();
    if (this.pages.size > 0) return;

    const pendingPage = this.createPage(DEFAULT_PAGE_URL);
    this.browserToolBootstrapPagePromise = pendingPage;
    try {
      const page = await pendingPage;
      const contents = liveWebContents(page.view);
      if (
        this.pages.get(page.pageId) === page
        && contents
        && (contents.getURL() || DEFAULT_PAGE_URL) === DEFAULT_PAGE_URL
      ) {
        this.reusableBrowserToolBootstrapPageId = page.pageId;
      }
    } finally {
      if (this.browserToolBootstrapPagePromise === pendingPage) {
        this.browserToolBootstrapPagePromise = null;
      }
    }
  }

  private takeReusableBrowserToolBootstrapPage(): LiveBrowserPage | undefined {
    const pageId = this.reusableBrowserToolBootstrapPageId;
    this.reusableBrowserToolBootstrapPageId = undefined;
    if (!pageId) return undefined;

    const page = this.pages.get(pageId);
    const contents = liveWebContents(page?.view);
    if (
      !page
      || !contents
      || (contents.getURL() || DEFAULT_PAGE_URL) !== DEFAULT_PAGE_URL
    ) {
      return undefined;
    }
    return page as LiveBrowserPage;
  }

  private markBrowserToolBootstrapPageUsed(pageId: number): void {
    if (this.reusableBrowserToolBootstrapPageId === pageId) {
      this.reusableBrowserToolBootstrapPageId = undefined;
    }
  }

  private pagesResult(message?: string): BrowserToolResponse {
    if (this.pruneDestroyedPages()) this.syncAttachment();
    const pages = Array.from(this.pages.values()).map(page => ({
      id: page.pageId,
      url: this.xLogin?.tab(page.pageId, false)?.url || liveWebContents(page.view)?.getURL()
        || page.hibernatedSnapshot?.url || DEFAULT_PAGE_URL,
      selected: page.pageId === this.selectedPageId,
    }));
    const result = message ? { pages, message } : { pages };
    return textResult(JSON.stringify(result), result);
  }

  private async takeSnapshot(page: LiveBrowserPage): Promise<BrowserToolResponse> {
    const result = await this.withDebugger(
      page,
      debuggerApi => debuggerApi.sendCommand(BrowserCdpCommand.GetFullAXTree),
    ) as {
      nodes?: AxNode[];
    };
    const nodes = (result.nodes ?? [])
      .filter(node => !node.ignored)
      .slice(0, MAX_SNAPSHOT_NODES);
    const nodeById = new Map(nodes.map(node => [node.nodeId, node]));
    page.refs.clear();

    const buildNode = (node: AxNode, ancestors: Set<string>): SnapshotNode | null => {
      if (ancestors.has(node.nodeId)) return null;
      const nextAncestors = new Set(ancestors).add(node.nodeId);
      const ref = `${SNAPSHOT_REF_PREFIX}${page.pageId}-${node.nodeId}`;
      if (typeof node.backendDOMNodeId === 'number') {
        page.refs.set(ref, node.backendDOMNodeId);
      }
      const children = (node.childIds ?? [])
        .map(childId => nodeById.get(childId))
        .filter((child): child is AxNode => Boolean(child))
        .map(child => buildNode(child, nextAncestors))
        .filter((child): child is SnapshotNode => Boolean(child));
      const role = toSnapshotScalar(node.role?.value);
      const name = toSnapshotScalar(node.name?.value);
      const value = toSnapshotScalar(node.value?.value);
      const description = toSnapshotScalar(node.description?.value);
      return {
        ...(node.backendDOMNodeId ? { id: ref } : {}),
        ...(role !== undefined ? { role: String(role) } : {}),
        ...(name !== undefined ? { name: String(name) } : {}),
        ...(value !== undefined ? { value } : {}),
        ...(description !== undefined ? { description: String(description) } : {}),
        ...(children.length > 0 ? { children } : {}),
      };
    };

    const rootNodes = nodes.filter(node => !node.parentId || !nodeById.has(node.parentId));
    const roots = rootNodes
      .map(node => buildNode(node, new Set()))
      .filter((node): node is SnapshotNode => Boolean(node));
    const snapshot: SnapshotNode = roots.length === 1
      ? roots[0]
      : { role: 'RootWebArea', name: page.view.webContents.getTitle(), children: roots };
    return textResult(JSON.stringify({ snapshot }), { snapshot });
  }

  private async takeScreenshot(
    page: LiveBrowserPage,
    args: Record<string, unknown>,
  ): Promise<BrowserToolResponse> {
    const format = readString(args.format).toLowerCase() === 'jpeg' ? 'jpeg' : 'png';
    const uid = readString(args.uid);
    const imageBase64 = await this.withDebugger(page, async () => {
      const clip = uid ? await this.getElementClip(page, uid) : undefined;
      return this.capturePageScreenshot(page, {
        format,
        fromSurface: true,
        captureBeyondViewport: args.fullPage === true,
        ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
      });
    });
    return textResult('Screenshot captured.', {
      imageBase64,
      format,
    });
  }

  /** Chromium never answers a capture for a view without a frame; do not hang the tool call. */
  private async capturePageScreenshot(
    page: LiveBrowserPage,
    params: Record<string, unknown>,
  ): Promise<string> {
    const { pageId } = page;
    const pending = this.pendingScreenshots.get(pageId) ?? 0;
    this.pendingScreenshots.set(pageId, pending + 1);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const window = this.deps.getMainWindow();
      if (!pending && this.attachedPageId !== pageId && window && !window.isDestroyed()) {
        this.attachOutsideWindow(page, window);
      }
      const result = await Promise.race([
        page.view.webContents.debugger.sendCommand('Page.captureScreenshot', params) as Promise<{ data?: string }>,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            reject(new Error(`In-app browser screenshot timed out after ${SCREENSHOT_CAPTURE_TIMEOUT_MS}ms.`));
          }, SCREENSHOT_CAPTURE_TIMEOUT_MS);
        }),
      ]);
      if (!result.data) throw new Error('The in-app browser screenshot did not contain image data.');
      return result.data;
    } finally {
      if (timeout) clearTimeout(timeout);
      const remaining = (this.pendingScreenshots.get(pageId) ?? 1) - 1;
      if (remaining > 0) {
        this.pendingScreenshots.set(pageId, remaining);
      } else {
        this.pendingScreenshots.delete(pageId);
        if (this.attachedPageId !== pageId) this.detachPage(pageId);
      }
    }
  }

  private async click(page: LiveBrowserPage, uid: string, doubleClick: boolean): Promise<void> {
    const backendNodeId = this.requireBackendNodeId(page, uid);
    await this.withDebugger(page, async debuggerApi => {
      page.view.webContents.focus();
      const objectId = await this.resolveObjectId(page, backendNodeId);
      await debuggerApi.sendCommand(BrowserCdpCommand.CallFunctionOn, {
        objectId,
        functionDeclaration: `function(shouldDoubleClick) {
          this.focus();
          this.click();
          if (shouldDoubleClick) {
            this.click();
            this.dispatchEvent(new MouseEvent('dblclick', {
              bubbles: true,
              cancelable: true,
              view: window,
            }));
          }
        }`,
        arguments: [{ value: doubleClick }],
        awaitPromise: true,
        userGesture: true,
      });
    });
  }

  private async fill(page: LiveBrowserPage, uid: string, value: string): Promise<void> {
    const backendNodeId = this.requireBackendNodeId(page, uid);
    await this.withDebugger(page, async debuggerApi => {
      page.view.webContents.focus();
      const objectId = await this.resolveObjectId(page, backendNodeId);
      await debuggerApi.sendCommand(BrowserCdpCommand.CallFunctionOn, {
        objectId,
        functionDeclaration: `function(nextValue) {
          this.focus();
          if ('value' in this) {
            const prototype = Object.getPrototypeOf(this);
            const descriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, 'value') : null;
            if (descriptor && descriptor.set) descriptor.set.call(this, nextValue);
            else this.value = nextValue;
          } else {
            this.textContent = nextValue;
          }
          this.dispatchEvent(new Event('input', { bubbles: true }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
        }`,
        arguments: [{ value }],
        awaitPromise: true,
        userGesture: true,
      });
    });
  }

  private async fillForm(page: LiveBrowserPage, value: unknown): Promise<void> {
    if (!Array.isArray(value)) throw new Error('Browser form elements are missing.');
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const element = item as Record<string, unknown>;
      await this.fill(page, readString(element.uid), readString(element.value));
    }
  }

  private async hover(page: LiveBrowserPage, uid: string): Promise<void> {
    await this.withDebugger(page, async debuggerApi => {
      const point = await this.getElementCenter(page, uid);
      page.view.webContents.focus();
      await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: point.x,
        y: point.y,
      });
    });
  }

  private async drag(page: LiveBrowserPage, fromUid: string, toUid: string): Promise<void> {
    await this.withDebugger(page, async debuggerApi => {
      const from = await this.getElementCenter(page, fromUid);
      const to = await this.getElementCenter(page, toUid);
      page.view.webContents.focus();
      await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: from.x, y: from.y,
      });
      await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
        type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1,
      });
      await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1,
      });
      await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1,
      });
    });
  }

  private async uploadFile(page: LiveBrowserPage, uid: string, filePath: string): Promise<void> {
    if (!filePath) throw new Error('Browser upload file path is missing.');
    const backendNodeId = this.requireBackendNodeId(page, uid);
    await this.withDebugger(page, async debuggerApi => {
      await debuggerApi.sendCommand('DOM.setFileInputFiles', {
        files: [filePath],
        backendNodeId,
      });
    });
  }

  private pressKey(page: LiveBrowserPage, key: string): void {
    if (!key) throw new Error('Browser key is missing.');
    const input = resolveKeyInput(key);
    const modifiers = input.modifiers as Electron.KeyboardInputEvent['modifiers'];
    page.view.webContents.sendInputEvent({
      type: 'keyDown',
      keyCode: input.keyCode,
      modifiers,
    });
    if (input.keyCode.length === 1 && modifiers.length === 0) {
      page.view.webContents.sendInputEvent({
        type: 'char',
        keyCode: input.keyCode,
      });
    }
    page.view.webContents.sendInputEvent({
      type: 'keyUp',
      keyCode: input.keyCode,
      modifiers,
    });
  }

  private async handleDialog(page: LiveBrowserPage, action: string, promptText: string): Promise<void> {
    await this.withDebugger(page, async debuggerApi => {
      await debuggerApi.sendCommand('Page.handleJavaScriptDialog', {
        accept: action === 'accept',
        ...(promptText ? { promptText } : {}),
      });
    });
  }

  private async evaluateScript(
    page: LiveBrowserPage,
    source: string,
    rawArgs: unknown,
  ): Promise<BrowserToolResponse> {
    if (!source) throw new Error('Browser evaluation function is missing.');
    const functionArgs = Array.isArray(rawArgs) ? rawArgs : [];
    return this.withDebugger(page, async debuggerApi => {
      const objectGroup = `lobster-browser-evaluation-${randomUUID()}`;
      try {
        const callArgs: Array<{ objectId?: string; value?: unknown }> = [];
        for (const value of functionArgs) {
          if (typeof value === 'string' && value.startsWith(SNAPSHOT_REF_PREFIX)) {
            const backendNodeId = this.requireBackendNodeId(page, value);
            callArgs.push({ objectId: await this.resolveObjectId(page, backendNodeId, objectGroup) });
          } else {
            callArgs.push({ value });
          }
        }
        const receiver = callArgs.find(arg => arg.objectId);
        const result = await debuggerApi.sendCommand(
          receiver ? BrowserCdpCommand.CallFunctionOn : BrowserCdpCommand.Evaluate,
          {
            ...(receiver
              ? {
                  objectId: receiver.objectId,
                  functionDeclaration: `function(...args) { return (${source})(...args); }`,
                  arguments: callArgs,
                }
              : { expression: `Promise.resolve((${source})(...${JSON.stringify(functionArgs)}))` }),
            objectGroup,
            awaitPromise: true,
            returnByValue: true,
            userGesture: true,
          },
        ) as BrowserEvaluationResult;
        if (result.exceptionDetails) {
          const exception = result.exceptionDetails.exception;
          throw new Error(
            exception?.description
            || result.result?.description
            || (exception?.value !== undefined ? String(exception.value) : '')
            || result.exceptionDetails.text
            || 'Browser evaluation failed.',
          );
        }
        const message = JSON.stringify(result.result?.value ?? null);
        return textResult(message, { message });
      } finally {
        // Navigation can destroy the execution context before cleanup runs.
        await debuggerApi.sendCommand(BrowserCdpCommand.ReleaseObjectGroup, { objectGroup }).catch(() => {});
      }
    });
  }

  private async waitForText(page: LiveBrowserPage, text: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (!text) throw new Error('Browser wait text is missing.');
    const expression = `Boolean(document.body && document.body.innerText.includes(${JSON.stringify(text)}))`;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const found = await page.view.webContents.executeJavaScript(expression, false) as boolean;
      if (found) return;
      await new Promise(resolve => { setTimeout(resolve, 100); });
    }
    throw new Error(`Timed out waiting for browser text after ${timeoutMs}ms.`);
  }

  /**
   * Attaches CDP only for the duration of a tool command and avoids enabling
   * persistent DOM/Page inspector domains, so pages and anti-bot challenges
   * (such as Cloudflare Turnstile) do not see an attached debugger while
   * loading or handling user interaction.
   */
  private async withDebugger<T>(
    page: LiveBrowserPage,
    operation: (debuggerApi: Electron.Debugger) => Promise<T>,
  ): Promise<T> {
    const webContents = page.view.webContents;
    const debuggerApi = webContents.debugger;
    const activeCount = (this.debuggerActiveCounts.get(page.pageId) ?? 0) + 1;
    this.debuggerActiveCounts.set(page.pageId, activeCount);
    if (!debuggerApi.isAttached()) {
      debuggerApi.attach('1.3');
    }
    try {
      return await operation(debuggerApi);
    } finally {
      const remaining = (this.debuggerActiveCounts.get(page.pageId) ?? 1) - 1;
      if (remaining <= 0) {
        this.debuggerActiveCounts.delete(page.pageId);
        if (!webContents.isDestroyed?.() && debuggerApi.isAttached()) {
          debuggerApi.detach?.();
        }
      } else {
        this.debuggerActiveCounts.set(page.pageId, remaining);
      }
    }
  }

  private async getElementClip(
    page: LiveBrowserPage,
    uid: string,
  ): Promise<{ x: number; y: number; width: number; height: number }> {
    const backendNodeId = this.requireBackendNodeId(page, uid);
    return this.withDebugger(page, async debuggerApi => {
      const box = await debuggerApi.sendCommand('DOM.getBoxModel', {
        backendNodeId,
      }) as { model?: { border?: number[]; content?: number[] } };
      const quad = box.model?.border ?? box.model?.content;
      if (!quad || quad.length < 8) throw new Error(`Browser element ${uid} has no visible box.`);
      const xs = [quad[0], quad[2], quad[4], quad[6]];
      const ys = [quad[1], quad[3], quad[5], quad[7]];
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return {
        x,
        y,
        width: Math.max(1, Math.max(...xs) - x),
        height: Math.max(1, Math.max(...ys) - y),
      };
    });
  }

  private async getElementCenter(page: LiveBrowserPage, uid: string): Promise<{ x: number; y: number }> {
    const clip = await this.getElementClip(page, uid);
    return {
      x: clip.x + clip.width / 2,
      y: clip.y + clip.height / 2,
    };
  }

  private requireBackendNodeId(page: BrowserPage, uid: string): number {
    if (!uid) throw new Error('Browser element reference is missing.');
    const backendNodeId = page.refs.get(uid);
    if (!backendNodeId) {
      throw new Error(`Browser element ${uid} is stale. Take a new snapshot and try again.`);
    }
    return backendNodeId;
  }

  private async resolveObjectId(page: LiveBrowserPage, backendNodeId: number, objectGroup?: string): Promise<string> {
    const resolved = await page.view.webContents.debugger.sendCommand(BrowserCdpCommand.ResolveNode, {
      backendNodeId,
      ...(objectGroup ? { objectGroup } : {}),
    }) as { object?: { objectId?: string } };
    const objectId = resolved.object?.objectId;
    if (!objectId) throw new Error('Browser element could not be resolved.');
    return objectId;
  }

  private requirePageId(value: unknown): number {
    const pageId = readPageId(value);
    if (!pageId) throw new Error('A positive browser page ID is required.');
    return pageId;
  }

  private async resolveLivePage(
    value: unknown,
    options?: { skipRestoreLoad?: boolean },
  ): Promise<LiveBrowserPage> {
    const pageId = readPageId(value) ?? this.selectedPageId;
    if (!pageId) throw new Error('No LobsterAI browser page is open.');
    const page = this.requireExistingPage(pageId);
    const livePage = this.ensurePageAwake(page, options);
    if (livePage.restorePromise) {
      const view = livePage.view;
      await livePage.restorePromise;
      if (livePage.view !== view || !liveWebContents(view)) throw new Error(`Browser page ${pageId} does not exist.`);
    }
    return livePage;
  }

  private requireExistingPage(pageId: number): BrowserPage {
    const page = this.pages.get(pageId);
    if (!page || (!page.hibernatedSnapshot && !liveWebContents(page.view))) {
      throw new Error(`Browser page ${pageId} does not exist.`);
    }
    return page;
  }

  private ensurePageAwake(
    page: BrowserPage,
    options?: { skipRestoreLoad?: boolean },
  ): LiveBrowserPage {
    if (liveWebContents(page.view)) {
      return page as LiveBrowserPage;
    }
    if (!page.hibernatedSnapshot) throw new Error(`Browser page ${page.pageId} does not exist.`);
    this.lifetime.signal.throwIfAborted();
    const snapshot = page.hibernatedSnapshot;
    const view = new WebContentsView({ webPreferences: this.getPageWebPreferences() });
    view.setBackgroundColor('#ffffff');
    view.setBounds(this.getDetachedViewBounds());
    page.view = view;
    page.hibernatedSnapshot = undefined;
    page.lastUsedAt = Date.now();
    const livePage = page as LiveBrowserPage;
    this.installPageHandlers(livePage);
    this.passkeys.watch(view.webContents, page.pageId);
    if (Number.isFinite(snapshot.zoomFactor) && snapshot.zoomFactor > 0) {
      view.webContents.setZoomFactor(snapshot.zoomFactor);
    }
    const targetUrl = snapshot.url || DEFAULT_PAGE_URL;
    if ((!options?.skipRestoreLoad || snapshot.history) && this.isAllowedUrl(targetUrl)) {
      void this.restoreHibernatedPageUrl(livePage, targetUrl, snapshot.history);
    }
    console.log('[AgentBrowserHost] Woke hibernated browser page:', {
      pageId: page.pageId,
      url: targetUrl,
    });
    return livePage;
  }

  private restoreHibernatedPageUrl(page: LiveBrowserPage, url: string, history?: HibernatedPageSnapshot['history']): Promise<void> {
    const view = page.view;
    const loadUrl = () => this.navigatePage(page, url, DEFAULT_OPERATION_TIMEOUT_MS);
    const navigation = history && history.entries.every(entry => this.isAllowedUrl(entry.url))
      ? view.webContents.navigationHistory.restore(history).catch(() => {
          if (page.view === view && liveWebContents(view) && !this.lifetime.signal.aborted) return loadUrl();
        })
      : loadUrl();
    const restore = navigation
      .catch(error => {
        if (!this.lifetime.signal.aborted) {
          console.warn('[AgentBrowserHost] Failed to restore hibernated page:', {
            pageId: page.pageId,
            url,
            error,
          });
        }
      })
      .finally(() => {
        if (page.restorePromise === restore) {
          page.restorePromise = undefined;
        }
      });
    page.restorePromise = restore;
    return restore;
  }

  private getSelectedPage(): BrowserPage | undefined {
    return this.selectedPageId ? this.pages.get(this.selectedPageId) : undefined;
  }

  private requireSelectedPage(): LiveBrowserPage {
    const page = this.getSelectedPage();
    if (!page) throw new Error('No LobsterAI browser page is open.');
    return this.ensurePageAwake(page);
  }

  private normalizeBounds(bounds: { x: number; y: number; width: number; height: number }) {
    const mainWindow = this.deps.getMainWindow();
    const contentBounds = mainWindow && !mainWindow.isDestroyed()
      ? mainWindow.getContentBounds()
      : { width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER };
    const x = Math.max(0, Math.round(Number.isFinite(bounds.x) ? bounds.x : 0));
    const y = Math.max(0, Math.round(Number.isFinite(bounds.y) ? bounds.y : 0));
    const width = Math.max(1, Math.min(
      Math.round(Number.isFinite(bounds.width) ? bounds.width : 1),
      Math.max(1, contentBounds.width - x),
    ));
    const height = Math.max(1, Math.min(
      Math.round(Number.isFinite(bounds.height) ? bounds.height : 1),
      Math.max(1, contentBounds.height - y),
    ));
    return { x, y, width, height };
  }

  /** Size for a view that is not shown: the last panel size, or a desktop viewport. */
  private getDetachedViewBounds(): { x: number; y: number; width: number; height: number } {
    const { x, y, width, height } = this.bounds;
    return width > 1 && height > 1
      ? { x, y, width, height }
      : { x: 0, y: 0, ...DETACHED_PAGE_SIZE };
  }

  private syncAttachment(): void {
    this.pruneDestroyedPages();
    const mainWindow = this.deps.getMainWindow();
    const shouldAttach = this.desiredVisible
      && this.windowVisible
      && (this.credentialLoginView !== null || this.selectedPageId !== undefined)
      && mainWindow
      && !mainWindow.isDestroyed();
    const showingX = Boolean(shouldAttach && this.selectedXTab && !this.credentialLoginView);
    this.xLogin?.setVisible(showingX);
    if (!shouldAttach || showingX) {
      this.detachCredentialLoginView();
      this.detachPage(this.attachedPageId);
      return;
    }

    if (this.credentialLoginView) {
      this.detachPage(this.attachedPageId);
      if (!this.credentialLoginViewAttached) {
        mainWindow.contentView.addChildView(this.credentialLoginView);
        this.credentialLoginViewAttached = true;
      }
      this.credentialLoginView.setBounds(this.normalizeBounds(this.bounds));
      return;
    }

    this.detachCredentialLoginView();

    if (this.attachedPageId !== this.selectedPageId) {
      this.detachPage(this.attachedPageId);
      const page = this.ensurePageAwake(this.requireExistingPage(this.selectedPageId!));
      mainWindow.contentView.addChildView(page.view);
      page.retained = true;
      page.lastUsedAt = Date.now();
      this.attachedPageId = page.pageId;
      console.debug('[AgentBrowserHost] Browser view attached:', page.pageId);
    }
    this.pages.get(this.attachedPageId!)?.view?.setBounds(this.normalizeBounds(this.bounds));
  }

  /** A detached Chromium view has no compositor frame. Keep it outside the visible panel during capture. */
  private attachOutsideWindow(page: LiveBrowserPage, window: BrowserWindow): void {
    const { width, height } = this.getDetachedViewBounds();
    page.view.setBounds({ x: -width, y: 0, width, height });
    window.contentView.addChildView(page.view, 0);
  }

  private detachPage(pageId: number | undefined): void {
    if (!pageId) return;
    const page = this.pages.get(pageId);
    const mainWindow = this.deps.getMainWindow();
    if (page?.view && mainWindow && !mainWindow.isDestroyed()) {
      try {
        if (this.pendingScreenshots.has(pageId)) {
          this.attachOutsideWindow(page as LiveBrowserPage, mainWindow);
        } else {
          mainWindow.contentView.removeChildView(page.view);
        }
      } catch {
        // The view may already have been detached while the window was closing.
      }
    }
    if (this.attachedPageId === pageId) {
      this.attachedPageId = undefined;
      if (page) {
        page.lastUsedAt = Date.now();
      }
      console.debug('[AgentBrowserHost] Browser view detached:', {
        pageId,
        desiredVisible: this.desiredVisible,
        windowVisible: this.windowVisible,
        selectedPageId: this.selectedPageId,
      });
    }
  }

  private setCredentialLoginView(view: WebContentsView | null): void {
    if (this.credentialLoginView !== view) {
      this.detachCredentialLoginView();
      view?.setBounds(this.getDetachedViewBounds());
    }
    this.credentialLoginView = view;
    if (view && this.selectedPageId) this.passkeys.watch(view.webContents, this.selectedPageId);
    this.syncAttachment();
    this.emitState();
  }

  private detachCredentialLoginView(): void {
    if (!this.credentialLoginView || !this.credentialLoginViewAttached) return;
    const mainWindow = this.deps.getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.contentView.removeChildView(this.credentialLoginView);
      } catch {
        // The view may already be detached while the window is closing.
      }
    }
    this.credentialLoginViewAttached = false;
  }

  private assertCredentialLoginInactive(): void {
    if (this.credentialLogin.isActive) {
      throw new Error('A secure saved-credential sign-in is in progress.');
    }
  }

  private destroyPage(page: BrowserPage): void {
    const contents = liveWebContents(page.view);
    this.forgetPage(page);
    if (!contents) return;
    if (contents.debugger.isAttached()) contents.debugger.detach();
    contents.close();
  }

  private pruneDestroyedPages(): boolean {
    let removed = false;
    for (const page of this.pages.values()) {
      if (page.view && !liveWebContents(page.view)) {
        this.forgetPage(page);
        removed = true;
      }
    }
    return removed;
  }

  private forgetPage(page: BrowserPage): void {
    const { pageId } = page;
    const fallbackPageId = this.getPageCloseFallbackId(pageId);
    this.markBrowserToolBootstrapPageUsed(pageId);
    this.pendingScreenshots.delete(pageId);
    this.detachPage(pageId);
    this.debuggerActiveCounts.delete(pageId);
    page.view = null;
    this.pages.delete(pageId);
    if (this.selectedPageId === pageId) {
      this.selectedPageId = fallbackPageId;
    }
    // Clearing a credential prompt can synchronously publish a new tab snapshot.
    this.manualCredentialCapture.clearPage(pageId);
    if (this.xLogin?.pageId === pageId) void this.xLogin.close();
  }

  // Electron may destroy native popups with their opener. Let children hibernate first.
  private protectPopupOpeners(protectedPageIds: Set<number>): void {
    for (const page of this.pages.values()) {
      if (page.openerPageId && page.view) protectedPageIds.add(page.openerPageId);
    }
  }

  /**
   * Hibernates detached idle pages by closing their Chromium WebContentsView
   * while keeping tab metadata intact so re-selecting or calling a tool wakes
   * them transparently. Persistent session cookies remain in the partition.
   */
  private hibernateIdlePages(): void {
    if (this.lifetime.signal.aborted || this.credentialLogin.isActive || this.credentialLoginState) {
      return;
    }
    const protectedPageIds = new Set<number>();
    if (this.pruneDestroyedPages()) {
      this.syncAttachment();
      this.emitState(null);
    }
    this.protectPopupOpeners(protectedPageIds);
    if (this.attachedPageId) protectedPageIds.add(this.attachedPageId);
    if (this.desiredVisible && this.windowVisible && this.selectedPageId) {
      protectedPageIds.add(this.selectedPageId);
    }
    for (const pageId of this.debuggerActiveCounts.keys()) {
      protectedPageIds.add(pageId);
    }
    for (const pageId of this.pendingScreenshots.keys()) {
      protectedPageIds.add(pageId);
    }
    const pageIds = selectAgentBrowserPagesToHibernate(
      Array.from(this.pages.values(), page => ({
        pageId: page.pageId,
        lastUsedAt: page.lastUsedAt,
        retained: page.retained,
        hibernated: page.view === null,
        loading: page.loading,
      })),
      {
        now: Date.now(),
        protectedPageIds,
        minIdleMs: this.hibernateTiming.minIdleMs,
      },
    );
    if (pageIds.length === 0) return;
    const hibernatedIds: number[] = [];
    for (const pageId of pageIds) {
      const page = this.pages.get(pageId);
      try {
        if (page && this.hibernatePage(page)) hibernatedIds.push(pageId);
      } catch (error) {
        console.warn('[AgentBrowserHost] Failed to hibernate browser page', pageId, error);
      }
    }
    if (hibernatedIds.length > 0) {
      console.log('[AgentBrowserHost] Hibernated idle browser pages:', hibernatedIds);
      // A maintenance update must not open the browser panel in the current Cowork session.
      this.emitState(null);
    }
  }

  private hibernatePage(page: BrowserPage): boolean {
    const webContents = liveWebContents(page.view);
    if (!webContents) return false;
    if (this.xLogin?.pageId === page.pageId || this.passkeys.hasPendingRequest(webContents)
      || this.credentialSavePrompt?.pageId === page.pageId) return false;
    const url = webContents.getURL() || DEFAULT_PAGE_URL;
    const title = webContents.getTitle() || url || 'New tab';
    const zoomFactor = webContents.getZoomFactor();
    const navigation = webContents.navigationHistory;
    const index = navigation.getActiveIndex();
    // Retain lightweight navigation metadata. Chromium pageState may include form data.
    const entries = navigation.getAllEntries().map(entry => ({ url: entry.url, title: entry.title }));
    const history = entries.length > 1 && entries[index]?.url === url ? { entries, index } : undefined;
    page.hibernatedSnapshot = { url, title, zoomFactor, history };
    page.view = null;
    page.loading = false;
    page.refs.clear();
    this.manualCredentialCapture.clearPage(page.pageId);
    if (webContents.debugger.isAttached()) {
      webContents.debugger.detach();
    }
    webContents.close();
    return true;
  }

  /** Closes idle pages the user never saw once the in-app browser has too many. */
  private reclaimIdleBackgroundPages(newPageId: number): void {
    if (this.credentialLogin.isActive) return;
    const keepPageIds = new Set<number>([newPageId]);
    this.protectPopupOpeners(keepPageIds);
    if (this.selectedPageId) keepPageIds.add(this.selectedPageId);
    if (this.attachedPageId) keepPageIds.add(this.attachedPageId);
    const pageIds = selectAgentBrowserPagesToReclaim(
      Array.from(this.pages.values(), ({ pageId, lastUsedAt, retained }) => ({ pageId, lastUsedAt, retained })),
      { now: Date.now(), keepPageIds },
    );
    if (pageIds.length === 0) return;
    for (const pageId of pageIds) {
      const page = this.pages.get(pageId);
      if (page) this.destroyPage(page);
    }
    console.log('[AgentBrowserHost] Closed idle background pages:', pageIds);
    this.syncAttachment();
    this.emitState();
  }

  private getPageCloseFallbackId(pageId: number): number | undefined {
    const openerPageId = this.pages.get(pageId)?.openerPageId;
    if (openerPageId && this.pages.has(openerPageId)) return openerPageId;
    const pageIds = Array.from(this.pages.keys());
    const pageIndex = pageIds.indexOf(pageId);
    if (pageIndex < 0) return undefined;
    return pageIds[pageIndex + 1] ?? pageIds[pageIndex - 1];
  }

  private clearCredentialLoginStatus(): void {
    if (!this.credentialLoginState || this.credentialLogin.isActive) return;
    this.credentialLoginState = undefined;
    this.preserveCredentialLoginStatusForNavigationPageId = undefined;
  }

  private emitState(sessionId: string | null | undefined = this.activeSessionId): void {
    if (this.lifetime.signal.aborted) return;
    try {
      this.deps.emitState({
        ...(sessionId ? { sessionId } : {}),
        state: this.getState(),
      });
    } catch (error) {
      console.warn('[AgentBrowserHost] Failed to publish browser state', error);
    }
  }
}
