import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const electronMocks = vi.hoisted(() => {
  const createWebContents = () => {
    let currentUrl = '';
    let zoomFactor = 1;
    let debuggerAttached = false;
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const webContents = {
      close: vi.fn(),
      debugger: {
        attach: vi.fn(() => {
          debuggerAttached = true;
        }),
        detach: vi.fn(() => {
          debuggerAttached = false;
        }),
        isAttached: vi.fn(() => debuggerAttached),
        sendCommand: vi.fn(),
      },
      executeJavaScript: vi.fn(),
      emit: (event: string, ...args: unknown[]) => listeners.get(event)?.forEach(listener => listener(...args)),
      focus: vi.fn(),
      getTitle: vi.fn(() => ''),
      getURL: vi.fn(() => currentUrl),
      getZoomFactor: vi.fn(() => zoomFactor),
      isDestroyed: vi.fn(() => false),
      loadURL: vi.fn<(url: string) => Promise<void>>(async url => {
        currentUrl = url;
      }),
      navigationHistory: {
        canGoBack: vi.fn(() => false),
        canGoForward: vi.fn(() => false),
        getActiveIndex: vi.fn(() => 1),
        getAllEntries: vi.fn<() => Electron.NavigationEntry[]>(() => []),
        restore: vi.fn<(_options: Electron.RestoreOptions) => Promise<void>>().mockResolvedValue(undefined),
        getEntryAtIndex: vi.fn<(index: number) => { url: string } | null>(),
        goToOffset: vi.fn<(offset: number) => void>(),
        goBack: vi.fn(),
        goForward: vi.fn(),
      },
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        return webContents;
      }),
      removeListener: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, (listeners.get(event) ?? []).filter(value => value !== listener));
        return webContents;
      }),
      reload: vi.fn(),
      sendInputEvent: vi.fn(),
      setWindowOpenHandler: vi.fn<(handler: (details: Electron.HandlerDetails) => Electron.WindowOpenHandlerResponse) => void>(),
      setZoomFactor: vi.fn((factor: number) => {
        zoomFactor = factor;
      }),
      stop: vi.fn(),
    };
    return webContents;
  };
  const webContentsInstances: Array<ReturnType<typeof createWebContents>> = [];
  const viewInstances: Array<{ setBounds: ReturnType<typeof vi.fn> }> = [];

  return {
    clearCache: vi.fn<() => Promise<void>>(),
    clearStorageData: vi.fn<() => Promise<void>>(),
    createImageFromBuffer: vi.fn(),
    createWebContents,
    flushStorageData: vi.fn(),
    flushStore: vi.fn<() => Promise<void>>(),
    fromPartition: vi.fn(),
    onBeforeSendHeaders: vi.fn(),
    getUserAgent: vi.fn<() => string>(),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setProxy: vi.fn<() => Promise<void>>(),
    setUserAgent: vi.fn(),
    viewInstances,
    webContentsInstances,
  };
});

vi.mock('electron', () => ({
  app: { isPackaged: false },
  nativeImage: {
    createFromBuffer: electronMocks.createImageFromBuffer,
  },
  session: {
    fromPartition: electronMocks.fromPartition,
  },
  WebContentsView: class {
    readonly webContents: ReturnType<typeof electronMocks.createWebContents>;
    readonly setBackgroundColor = vi.fn();
    readonly setBounds = vi.fn();

    constructor(options: Electron.WebContentsViewConstructorOptions = {}) {
      this.webContents = options.webContents as unknown as typeof this.webContents
        ?? electronMocks.createWebContents();
      electronMocks.webContentsInstances.push(this.webContents);
      electronMocks.viewInstances.push(this);
    }
  },
}));

import {
  type BrowserCredentialLoginState,
  BrowserCredentialLoginStatus,
} from '../../shared/browserCredentials/constants';
import {
  AgentBrowserMcpToolPrefix,
  AgentBrowserNavigation,
  AgentBrowserPageUrl,
  AgentBrowserPartition,
  AgentBrowserToolPhase,
  BrowserDisplayMode,
  defaultBrowserWebAccessConfig,
} from '../../shared/browserWebAccess/constants';
import { XLoginAction, XLoginPhase } from '../../shared/browserWebAccess/xLogin';
import { XSite } from '../browserXLogin/chromeLoginWindow';
import { XLoginSession } from '../browserXLogin/xLoginSession';
import {
  AgentBrowserHost,
  BrowserCdpCommand,
  BrowserMcpTool,
  BrowserWindowOpenAction,
  CHROME_USER_AGENT_URL_PATTERNS,
  forwardDshBrowserToolStart,
  getDshBrowserToolStart,
  toChromeUserAgent,
} from './agentBrowserHost';
import {
  AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS,
  AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS,
  AGENT_BROWSER_MAX_PAGES,
  AGENT_BROWSER_RECLAIM_MIN_IDLE_MS,
} from './agentBrowserPageRetention';

const ELECTRON_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) LobsterAI/2026.10.19 Chrome/150.0.7871.250 Electron/43.5.0 Safari/537.36';
const CHROME_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/150.0.7871.250 Safari/537.36';

const createHost = (
  overrides: Partial<ConstructorParameters<typeof AgentBrowserHost>[0]> = {},
): AgentBrowserHost => new AgentBrowserHost({
  partition: AgentBrowserPartition.Default,
  getMainWindow: () => null,
  getBrowserConfig: () => ({ displayMode: BrowserDisplayMode.InApp }),
  useSystemProxy: () => false,
  emitState: vi.fn(),
  credentialService: {} as never,
  credentialApprovalService: {} as never,
  resolveSessionKey: () => undefined,
  getLanguage: () => 'en',
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  electronMocks.webContentsInstances.length = 0;
  electronMocks.viewInstances.length = 0;
  electronMocks.getUserAgent.mockReturnValue(ELECTRON_USER_AGENT);
  electronMocks.clearCache.mockResolvedValue();
  electronMocks.clearStorageData.mockResolvedValue();
  electronMocks.createImageFromBuffer.mockReset();
  electronMocks.flushStore.mockResolvedValue();
  electronMocks.setProxy.mockResolvedValue();
  electronMocks.fromPartition.mockReturnValue({
    cookies: {
      flushStore: electronMocks.flushStore,
    },
    clearCache: electronMocks.clearCache,
    clearStorageData: electronMocks.clearStorageData,
    flushStorageData: electronMocks.flushStorageData,
    getUserAgent: electronMocks.getUserAgent,
    setPermissionCheckHandler: electronMocks.setPermissionCheckHandler,
    setPermissionRequestHandler: electronMocks.setPermissionRequestHandler,
    setProxy: electronMocks.setProxy,
    setUserAgent: electronMocks.setUserAgent,
    webRequest: {
      onBeforeSendHeaders: electronMocks.onBeforeSendHeaders,
    },
    on: vi.fn(),
    removeListener: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AgentBrowserHost', () => {
  test('uses a persistent Electron partition for in-app pages', () => {
    createHost();

    expect(electronMocks.fromPartition).toHaveBeenCalledWith(
      AgentBrowserPartition.Default,
      { cache: true },
    );
    expect(AgentBrowserPartition.Default).toMatch(/^persist:/);
  });

  test('flushes cookies and DOM storage before shutdown completes', async () => {
    let finishCookieFlush: (() => void) | undefined;
    electronMocks.flushStore.mockReturnValue(new Promise(resolve => {
      finishCookieFlush = resolve;
    }));
    const host = createHost();

    let disposed = false;
    const disposePromise = host.dispose().then(() => {
      disposed = true;
    });
    await new Promise<void>(resolve => { setImmediate(resolve); });

    expect(electronMocks.flushStorageData).toHaveBeenCalledOnce();
    expect(electronMocks.flushStore).toHaveBeenCalledOnce();
    expect(disposed).toBe(false);

    finishCookieFlush?.();
    await disposePromise;

    expect(disposed).toBe(true);
  });

  test('dismisses a completed saved-credential login status', () => {
    const host = createHost();
    const hostState = host as unknown as {
      credentialLoginState?: BrowserCredentialLoginState;
    };
    hostState.credentialLoginState = {
      status: BrowserCredentialLoginStatus.Failed,
      origin: 'https://example.com',
    };

    expect(host.getState().credentialLogin).toBeDefined();

    const state = host.dismissCredentialLoginStatus();

    expect(state.credentialLogin).toBeUndefined();
    expect(host.getState().credentialLogin).toBeUndefined();
  });

  test('clears cookies and cache from the Agent browser partition', async () => {
    const host = createHost();

    await host.clearCookies();
    await host.clearCache();

    expect(electronMocks.clearStorageData).toHaveBeenCalledWith({
      storages: ['cookies'],
    });
    expect(electronMocks.flushStore).toHaveBeenCalledOnce();
    expect(electronMocks.clearCache).toHaveBeenCalledOnce();
  });

  test('clamps zoom for the selected page', () => {
    let zoomFactor = 1;
    const setZoomFactor = vi.fn((factor: number) => {
      zoomFactor = factor;
    });
    const page = {
      pageId: 1,
      loading: false,
      refs: new Map(),
      view: {
        webContents: {
          getTitle: () => 'Example',
          getURL: () => 'https://example.com',
          getZoomFactor: () => zoomFactor,
          isDestroyed: () => false,
          navigationHistory: {
            canGoBack: () => false,
            canGoForward: () => false,
          },
          setZoomFactor,
        },
      },
    };
    const host = createHost();
    const hostState = host as unknown as {
      pages: Map<number, typeof page>;
      selectedPageId?: number;
    };
    hostState.pages.set(page.pageId, page);
    hostState.selectedPageId = page.pageId;

    const state = host.setZoomFactor(10);

    expect(setZoomFactor).toHaveBeenCalledWith(3);
    expect(state.tabs[0]?.zoomFactor).toBe(3);
  });

  test('captures the selected page for clipboard export', async () => {
    const image = { isEmpty: () => false };
    const sendCommand = vi.fn(async (method: string) => (
      method === 'Page.captureScreenshot' ? { data: Buffer.from('image').toString('base64') } : {}
    ));
    electronMocks.createImageFromBuffer.mockReturnValue(image);
    const page = {
      pageId: 1,
      loading: false,
      refs: new Map(),
      view: {
        webContents: {
          debugger: {
            attach: vi.fn(),
            isAttached: () => false,
            sendCommand,
          },
        },
      },
    };
    const host = createHost();
    const hostState = host as unknown as {
      pages: Map<number, typeof page>;
      selectedPageId?: number;
    };
    hostState.pages.set(page.pageId, page);
    hostState.selectedPageId = page.pageId;

    await expect(host.captureScreenshot()).resolves.toBe(image);
    expect(sendCommand).toHaveBeenCalledWith('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
    });
    expect(electronMocks.createImageFromBuffer).toHaveBeenCalledWith(Buffer.from('image'));
  });

  test('selects the adjacent page when closing the active tab', () => {
    const createPage = (pageId: number) => ({
      pageId,
      loading: false,
      refs: new Map(),
      view: {
        webContents: {
          close: vi.fn(),
          debugger: {
            detach: vi.fn(),
            isAttached: () => false,
          },
          getTitle: () => `Page ${pageId}`,
          getURL: () => `https://example.com/${pageId}`,
          getZoomFactor: () => 1,
          isDestroyed: () => false,
          navigationHistory: {
            canGoBack: () => false,
            canGoForward: () => false,
          },
        },
      },
    });
    const pages = [createPage(1), createPage(2), createPage(3)];
    const host = createHost();
    const hostState = host as unknown as {
      pages: Map<number, (typeof pages)[number]>;
      selectedPageId?: number;
    };
    for (const page of pages) hostState.pages.set(page.pageId, page);
    hostState.selectedPageId = 2;

    const stateAfterMiddleClose = host.closePage(2);
    const stateAfterRightClose = host.closePage(3);

    expect(stateAfterMiddleClose.selectedPageId).toBe(3);
    expect(stateAfterRightClose.selectedPageId).toBe(1);
  });
});

describe('AgentBrowserHost popup navigation', () => {
  const getPopupResponse = (
    opener: ReturnType<typeof electronMocks.createWebContents>,
    details: Partial<Electron.HandlerDetails> = {},
  ): Electron.WindowOpenHandlerResponse => opener.setWindowOpenHandler.mock.calls[0][0]({
    url: 'https://accounts.example.com/authorize',
    frameName: 'sign-in',
    features: 'width=500,height=600',
    disposition: 'new-window',
    referrer: { url: 'https://example.com/', policy: 'strict-origin-when-cross-origin' },
    ...details,
  });

  const adoptPopup = (response: Electron.WindowOpenHandlerResponse) => {
    const popup = electronMocks.createWebContents();
    const options: Electron.WebContentsViewConstructorOptions = {
      ...response.overrideBrowserWindowOptions,
      webContents: popup as unknown as Electron.WebContents,
    };
    const returned = response.createWindow?.(options);
    expect(returned).toBe(popup);
    return popup;
  };

  test('binds tabs to the scoped partition and prevents late tool calls after disposal', async () => {
    const host = createHost({ partition: 'persist:scoped-test' });
    await host.newPage();
    expect(electronMocks.fromPartition).toHaveBeenCalledWith('persist:scoped-test', { cache: true });
    const popup = getPopupResponse(electronMocks.webContentsInstances[0]);
    expect(popup.overrideBrowserWindowOptions?.webPreferences?.partition).toBe('persist:scoped-test');
    await host.dispose();
    const result = await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
    expect(result.isError).toBe(true);
    expect(host.getState().tabs).toEqual([]);
  });

  test('offers an explicit Chrome sign-in for X without launching Chrome from a popup or replaying its URL', async () => {
    const host = createHost({ createXLogin: deps => new XLoginSession('/fixture/isolated', deps) });
    await host.navigate('https://x.com/i/jf/onboarding/web?mode=login');
    const page = electronMocks.webContentsInstances[0];
    const popup = getPopupResponse(page, { url: XSite.Google + '/gsi/select?state=private' });
    expect(popup.action).toBe(BrowserWindowOpenAction.Deny);
    expect(host.getState().xLogin).toEqual({ pageId: 1, phase: XLoginPhase.Requested });
    expect(JSON.stringify(host.getState())).not.toContain('private');
    expect(await host.handleXLogin({ pageId: 1, action: XLoginAction.Open })).toBe(false);
    await host.newPage();
    expect(host.getState().xLogin).toBeUndefined();
    expect(await host.handleXLogin({ pageId: 1, action: XLoginAction.Continue })).toBe(false);
    await host.navigate('https://example.com/');
    expect(getPopupResponse(electronMocks.webContentsInstances[1], { url: XSite.Google }).action)
      .toBe(BrowserWindowOpenAction.Allow);
    await host.dispose();
  });

  test('adopts the native popup without replaying its navigation', async () => {
    const host = createHost();
    await host.newPage();
    const response = getPopupResponse(electronMocks.webContentsInstances[0], {
      postBody: {
        contentType: 'application/x-www-form-urlencoded',
        data: [{ type: 'rawData', bytes: Buffer.from('state=local-test') }],
      },
    });

    expect(response.action).toBe(BrowserWindowOpenAction.Allow);
    expect(response.overrideBrowserWindowOptions?.webPreferences).toEqual(expect.objectContaining({
      partition: AgentBrowserPartition.Default,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      devTools: false,
      preload: expect.any(String),
    }));
    const popup = adoptPopup(response);

    expect(electronMocks.webContentsInstances).toHaveLength(2);
    expect(electronMocks.webContentsInstances[1]).toBe(popup);
    expect(popup.loadURL).not.toHaveBeenCalled();
    expect(popup.setWindowOpenHandler).toHaveBeenCalledOnce();
    expect(host.getState().selectedPageId).toBe(2);
  });

  test('preserves a blank popup for opener-driven navigation', async () => {
    const host = createHost();
    await host.newPage();
    const response = getPopupResponse(electronMocks.webContentsInstances[0], { url: AgentBrowserPageUrl.Blank });

    const popup = adoptPopup(response);

    expect(response.action).toBe(BrowserWindowOpenAction.Allow);
    expect(popup.loadURL).not.toHaveBeenCalled();
  });

  test.each(['https://blocked.example.com/login', 'file:///tmp/private.txt', 'javascript:alert(1)'])(
    'rejects disallowed popup URL %s without creating a tab',
    async url => {
      const host = createHost({
        getBrowserConfig: () => ({ displayMode: BrowserDisplayMode.InApp, blockedHostnames: ['blocked.example.com'] }),
      });
      await host.newPage();

      const response = getPopupResponse(electronMocks.webContentsInstances[0], { url });

      expect(response).toEqual({ action: BrowserWindowOpenAction.Deny });
      expect(host.getState().tabs).toHaveLength(1);
      expect(electronMocks.webContentsInstances).toHaveLength(1);
    },
  );

  test('enforces hostname policy on native popup redirects and navigations', async () => {
    const host = createHost({
      getBrowserConfig: () => ({ displayMode: BrowserDisplayMode.InApp, blockedHostnames: ['blocked.example.com'] }),
    });
    await host.newPage();
    const popup = adoptPopup(getPopupResponse(electronMocks.webContentsInstances[0]));
    const event = { preventDefault: vi.fn() };

    popup.emit('will-redirect', event, 'https://blocked.example.com/callback');
    popup.emit('will-navigate', event, 'https://blocked.example.com/');

    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(host.getState().error).toContain('Navigation was blocked');
  });

  test('loads deferred child pages with the original referrer and POST body', async () => {
    const host = createHost();
    await host.newPage();
    const referrer: Electron.Referrer = { url: 'https://example.com/', policy: 'strict-origin' };
    const postBody: Electron.PostBody = {
      contentType: 'multipart/form-data',
      boundary: 'local-test-boundary',
      data: [{ type: 'rawData', bytes: Buffer.from('--local-test-boundary\r\n') }],
    };
    const response = getPopupResponse(electronMocks.webContentsInstances[0], {
      disposition: 'background-tab', referrer, postBody,
    });

    response.createWindow?.({ ...response.overrideBrowserWindowOptions });
    await new Promise<void>(resolve => { setImmediate(resolve); });

    expect(electronMocks.webContentsInstances[1].loadURL).toHaveBeenCalledExactlyOnceWith(
      'https://accounts.example.com/authorize',
      {
        httpReferrer: referrer,
        postData: postBody.data,
        extraHeaders: 'Content-Type: multipart/form-data; boundary=local-test-boundary',
      },
    );
  });

  test.each([true, false])('returns to the opener when a popup closes (contents cleared first: %s)', async cleared => {
    const mainWindow = {
      isVisible: () => true,
      isDestroyed: () => false,
      getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
      contentView: { addChildView: vi.fn<(view: unknown) => void>(), removeChildView: vi.fn() },
    };
    const host = createHost({ getMainWindow: () => mainWindow as unknown as Electron.BrowserWindow });
    await host.newPage();
    await host.newPage();
    host.selectPage(1);
    host.setView({ visible: true });
    const popup = adoptPopup(getPopupResponse(electronMocks.webContentsInstances[0]));
    const popupView = mainWindow.contentView.addChildView.mock.calls.at(-1)?.[0];

    if (cleared) Object.defineProperty(popupView, 'webContents', { value: undefined });
    popup.emit('destroyed');

    expect(mainWindow.contentView.removeChildView).toHaveBeenCalledWith(popupView);
    expect(host.getState().tabs.map(tab => tab.pageId)).toEqual([1, 2]);
    expect(host.getState().selectedPageId).toBe(1);
    expect(popup.close).not.toHaveBeenCalled();
    await host.dispose();
  });

  test('keeps an idle opener alive until its younger popup can hibernate', async () => {
    vi.useFakeTimers();
    const host = createHost();
    try {
      await host.newPage();
      const [opener] = electronMocks.webContentsInstances;
      vi.advanceTimersByTime(AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS);
      const popup = adoptPopup(getPopupResponse(opener));
      vi.advanceTimersByTime(AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS - AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS);
      expect(opener.close).not.toHaveBeenCalled();
      expect(popup.close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2 * AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS);
      expect(popup.close).toHaveBeenCalledOnce();
      expect(opener.close).toHaveBeenCalledOnce();
      expect(popup.close.mock.invocationCallOrder[0]).toBeLessThan(opener.close.mock.invocationCallOrder[0]);
      expect(host.getState().tabs).toHaveLength(2);
    } finally {
      await host.dispose();
      vi.useRealTimers();
    }
  });
});

describe('AgentBrowserHost OpenClaw browser baseline', () => {
  test('stops polling a cancelled browser wait and keeps the page usable', async () => {
    vi.useFakeTimers();
    try {
      const host = createHost();
      await host.newPage();
      const contents = electronMocks.webContentsInstances[0];
      contents.executeJavaScript.mockResolvedValue(false);
      const controller = new AbortController();
      const waiting = host.handleToolRequest({
        tool: BrowserMcpTool.WaitFor, args: { text: 'later', timeout: 30000 }, signal: controller.signal,
      });
      await vi.advanceTimersByTimeAsync(1);
      controller.abort();
      await vi.advanceTimersByTimeAsync(100);
      expect((await waiting).isError).toBe(true);
      expect(contents.executeJavaScript).toHaveBeenCalledTimes(1);
      expect((await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} })).isError).not.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('routes built-in browser activity to its Cowork session', () => {
    const tool = AgentBrowserMcpToolPrefix + BrowserMcpTool.TakeSnapshot;
    expect(getDshBrowserToolStart('task-b', tool, { pageId: 7 })).toEqual({
      sessionId: 'task-b', phase: AgentBrowserToolPhase.Start, action: BrowserMcpTool.TakeSnapshot, targetId: '7',
    });
    expect(getDshBrowserToolStart('task-b', 'mcp__another-browser__take_snapshot')).toBeUndefined();
    expect(getDshBrowserToolStart('task-b', AgentBrowserMcpToolPrefix + BrowserMcpTool.TakeScreenshot, { pageId: 7 }))
      .toMatchObject({ action: BrowserMcpTool.TakeScreenshot, targetId: undefined });
  });

  test('isolates panel failures from message delivery and ignores replayed browser calls', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handleToolEvent = vi.fn(() => { throw new Error('view disappeared'); });
    const host = vi.fn(() => ({ handleToolEvent }));
    const metadata = { toolName: AgentBrowserMcpToolPrefix + BrowserMcpTool.ListPages };
    const config = () => defaultBrowserWebAccessConfig;
    forwardDshBrowserToolStart('task', metadata, config, host);
    expect(handleToolEvent).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('browser panel'), expect.any(Error));
    forwardDshBrowserToolStart('task', metadata, config, () => { throw new Error('host unavailable'); });
    forwardDshBrowserToolStart('task', metadata, () => { throw new Error('config unavailable'); }, host);
    expect(warn).toHaveBeenCalledTimes(3);

    for (const dshSessionId of ['session-a', 'dsh:session-a']) {
      forwardDshBrowserToolStart('task', { ...metadata, dshSessionId, isDshReplay: true }, config, host);
    }
    forwardDshBrowserToolStart('task', metadata, () => ({ ...config(), displayMode: BrowserDisplayMode.External }), host);
    forwardDshBrowserToolStart('task', { toolName: 'other' }, config, host);
    expect(host).toHaveBeenCalledOnce();
    forwardDshBrowserToolStart('task', { ...metadata, dshSessionId: 'session-a' }, config, host);
    expect(handleToolEvent).toHaveBeenCalledTimes(2);
  });

  test('a failed panel notification never converts successful navigation into a tool failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = createHost({ emitState: () => { throw new Error('window closed'); } });
    const result = await host.handleToolRequest({ tool: BrowserMcpTool.NewPage, args: { url: 'https://example.com' } });
    expect(result.isError).not.toBe(true);
    expect(electronMocks.webContentsInstances[0].loadURL).toHaveBeenCalledOnce();
    await host.dispose();
  });

  test('navigates the selected tab back and waits for the main frame', async () => {
    const host = createHost();
    await host.newPage();
    await host.newPage();
    const contents = electronMocks.webContentsInstances[1];
    contents.navigationHistory.getEntryAtIndex.mockReturnValue({ url: 'https://example.com/previous' });
    contents.navigationHistory.goToOffset.mockImplementation(() => {
      contents.emit('did-navigate', {}, 'https://example.com/previous');
      contents.emit('dom-ready');
    });
    const response = await host.handleToolRequest({
      tool: BrowserMcpTool.NavigatePage, args: { type: AgentBrowserNavigation.Back },
    });
    expect(response.isError).not.toBe(true);
    expect(contents.navigationHistory.goToOffset).toHaveBeenCalledWith(-1);
    expect(electronMocks.webContentsInstances[0].navigationHistory.goToOffset).not.toHaveBeenCalled();
  });

  test('finishes navigation when the new top-level document is ready despite a hanging resource', async () => {
    vi.useFakeTimers();
    try {
      const host = createHost();
      await host.newPage();
      const contents = electronMocks.webContentsInstances[0];
      let started!: () => void;
      const loading = new Promise<void>(resolve => { started = resolve; });
      contents.loadURL.mockImplementationOnce(() => { started(); return new Promise(() => {}); });
      let settled = false;
      const navigation = host.handleToolRequest({
        tool: BrowserMcpTool.NavigatePage,
        args: { pageId: 1, url: 'https://example.com/slow-image', timeout: 100 },
      }).then(result => { settled = true; return result; });
      await loading;
      contents.emit('dom-ready'); // A previous document must not finish this navigation.
      await Promise.resolve();
      expect(settled).toBe(false);
      contents.emit('did-navigate', {}, 'https://example.com/slow-image', 200, 'OK');
      contents.emit('dom-ready');
      await vi.advanceTimersByTimeAsync(101);
      expect((await navigation).isError).not.toBe(true);
      expect(contents.removeListener).toHaveBeenCalledWith('dom-ready', expect.any(Function));
      expect(contents.removeListener).toHaveBeenCalledWith('did-navigate', expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([BrowserMcpTool.NavigatePage, BrowserMcpTool.NewPage])(
    'reports an attachment download after %s rejects the navigation',
    async tool => {
      const host = createHost();
      await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
      const contents = electronMocks.webContentsInstances[0];
      const partition = electronMocks.fromPartition.mock.results.at(-1)!.value;
      const url = 'https://example.com/attachment';
      contents.loadURL.mockImplementationOnce(async () => {
        const listener = partition.on.mock.calls.find(([event]: [string]) => event === 'will-download')[1];
        setImmediate(() => listener({}, {
          getURLChain: () => [url, 'https://cdn.example.com/document'],
          getFilename: () => 'paper.docx',
        }, contents));
        throw Object.assign(new Error('Navigation failed'), { code: 'ERR_FAILED' });
      });

      const result = await host.handleToolRequest({ tool, args: { url } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.message).toContain('Download started for "paper.docx"');
      expect(partition.removeListener).toHaveBeenCalledWith('will-download', expect.any(Function));
    },
  );

  test('waits for the attachment when the previous document finishes during a new navigation', async () => {
    const host = createHost();
    await host.navigate('https://example.com/previous');
    const contents = electronMocks.webContentsInstances[0];
    const partition = electronMocks.fromPartition.mock.results.at(-1)!.value;
    const url = 'https://example.com/attachment';
    contents.loadURL.mockImplementationOnce(async () => {
      setImmediate(() => {
        contents.emit('did-stop-loading');
        const listener = partition.on.mock.calls.find(([event]: [string]) => event === 'will-download')[1];
        listener({}, { getURLChain: () => [url], getFilename: () => 'paper.docx' }, contents);
      });
    });
    const result = await host.handleToolRequest({ tool: BrowserMcpTool.NavigatePage, args: { url } });
    expect(result.structuredContent?.message).toContain('Download started');
  });

  test('preserves ERR_FAILED when downloads belong to another tab or URL', async () => {
    const host = createHost();
    await host.newPage();
    const contents = electronMocks.webContentsInstances[0];
    const partition = electronMocks.fromPartition.mock.results.at(-1)!.value;
    const url = 'https://example.com/attachment';
    contents.loadURL.mockImplementationOnce(async () => {
      const listener = partition.on.mock.calls.find(([event]: [string]) => event === 'will-download')[1];
      listener({}, { getURLChain: () => [url] }, electronMocks.createWebContents());
      listener({}, { getURLChain: () => ['https://other.example/', url] }, contents);
      listener({ defaultPrevented: true }, { getURLChain: () => [url] }, contents);
      throw Object.assign(new Error('ERR_FAILED'), { code: 'ERR_FAILED' });
    });
    const result = await host.handleToolRequest({ tool: BrowserMcpTool.NavigatePage, args: { url } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('ERR_FAILED');
  });

  test('keeps a failed main-document navigation failed even if an error page becomes ready', async () => {
    const host = createHost();
    await host.newPage();
    const contents = electronMocks.webContentsInstances[0];
    contents.loadURL.mockRejectedValueOnce(new Error('ERR_NAME_NOT_RESOLVED'));
    const result = await host.handleToolRequest({
      tool: BrowserMcpTool.NavigatePage, args: { pageId: 1, url: 'https://missing.invalid' },
    });
    contents.emit('dom-ready');
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('ERR_NAME_NOT_RESOLVED');
  });

  test('times out an uncommitted document and removes its navigation listeners', async () => {
    vi.useFakeTimers();
    try {
      const host = createHost();
      await host.newPage();
      const contents = electronMocks.webContentsInstances[0];
      contents.removeListener.mockClear();
      contents.loadURL.mockImplementationOnce(() => new Promise(() => {}));
      const navigation = host.handleToolRequest({
        tool: BrowserMcpTool.NavigatePage,
        args: { pageId: 1, url: 'https://example.com/hang-document', timeout: 100 },
      });
      await vi.advanceTimersByTimeAsync(101);
      expect((await navigation).isError).toBe(true);
      expect(contents.removeListener).toHaveBeenCalledWith('dom-ready', expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  test('serializes concurrent cold list requests into one blank page', async () => {
    const host = createHost();

    const results = await Promise.all([
      host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} }),
      host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} }),
      host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} }),
    ]);

    expect(electronMocks.webContentsInstances).toHaveLength(1);
    expect(electronMocks.webContentsInstances[0].loadURL).toHaveBeenCalledOnce();
    expect(electronMocks.webContentsInstances[0].loadURL).toHaveBeenCalledWith(AgentBrowserPageUrl.Blank);
    for (const result of results) {
      expect(result.structuredContent).toEqual({
        pages: [{ id: 1, url: AgentBrowserPageUrl.Blank, selected: true }],
      });
    }
  });

  test('reuses the cold-start page once for the OpenClaw new-page sequence', async () => {
    const host = createHost();
    await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });

    const opened = await host.handleToolRequest({
      tool: BrowserMcpTool.NewPage,
      args: { url: AgentBrowserPageUrl.Blank },
    });
    const navigated = await host.handleToolRequest({
      tool: BrowserMcpTool.NavigatePage,
      args: { pageId: 1, url: 'https://example.com/?lobsterai_in_app_regression=1' },
    });

    expect(electronMocks.webContentsInstances).toHaveLength(1);
    expect(opened.structuredContent).toEqual({
      pages: [{ id: 1, url: AgentBrowserPageUrl.Blank, selected: true }],
    });
    expect(navigated.isError).not.toBe(true);
    expect(electronMocks.webContentsInstances[0].loadURL).toHaveBeenNthCalledWith(
      2,
      'https://example.com/?lobsterai_in_app_regression=1',
    );
    expect(host.getState().tabs).toEqual([
      expect.objectContaining({
        pageId: 1,
        url: 'https://example.com/?lobsterai_in_app_regression=1',
        selected: true,
      }),
    ]);

    await host.handleToolRequest({
      tool: BrowserMcpTool.NewPage,
      args: { url: AgentBrowserPageUrl.Blank },
    });
    expect(electronMocks.webContentsInstances).toHaveLength(2);
  });

  test('creates a separate tab for a user blank-page action after OpenClaw initialization', async () => {
    const host = createHost();
    await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });

    const state = await host.newPage();

    expect(state.selectedPageId).toBe(2);
    expect(state.tabs).toEqual([
      expect.objectContaining({ pageId: 1, url: AgentBrowserPageUrl.Blank, selected: false }),
      expect.objectContaining({ pageId: 2, url: AgentBrowserPageUrl.Blank, selected: true }),
    ]);
    expect(electronMocks.webContentsInstances).toHaveLength(2);
    expect(electronMocks.webContentsInstances[0].loadURL).toHaveBeenCalledOnce();
  });

  test('preserves the current page and its zoom when the user opens and closes a blank tab', async () => {
    const host = createHost();
    await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
    await host.navigate('https://example.com/original');
    host.setZoomFactor(1.2);

    const newPageState = await host.newPage();

    expect(newPageState.tabs).toEqual([
      expect.objectContaining({
        pageId: 1,
        url: 'https://example.com/original',
        selected: false,
        zoomFactor: 1.2,
      }),
      expect.objectContaining({ pageId: 2, url: AgentBrowserPageUrl.Blank, selected: true }),
    ]);
    const closedState = host.closePage(2);
    expect(closedState.selectedPageId).toBe(1);
    expect(closedState.tabs).toHaveLength(1);
    expect(closedState.tabs[0].zoomFactor).toBe(1.2);
  });

  test('does not reuse the bootstrap page after the user navigates it or closes it', async () => {
    const host = createHost();
    await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
    await host.navigate(AgentBrowserPageUrl.Blank);

    const opened = await host.handleToolRequest({
      tool: BrowserMcpTool.NewPage,
      args: { url: AgentBrowserPageUrl.Blank },
    });
    expect(opened.isError).not.toBe(true);
    expect(host.getState().tabs).toHaveLength(2);

    host.closePage(2);
    host.closePage(1);
    await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
    host.closePage(3);
    const reopened = await host.handleToolRequest({
      tool: BrowserMcpTool.NewPage,
      args: { url: AgentBrowserPageUrl.Blank },
    });
    expect(reopened.structuredContent).toEqual({
      pages: [{ id: 4, url: AgentBrowserPageUrl.Blank, selected: true }],
    });
  });
});

describe('AgentBrowserHost script evaluation', () => {
  const scrollFunction = '(el) => { el.scrollIntoView({ block: "center", inline: "center" }); return true; }';

  const setupPage = async (overrides: Parameters<typeof createHost>[0] = {}) => {
    const host = createHost(overrides);
    await host.newPage();
    const webContents = electronMocks.webContentsInstances[0];
    const sendCommand = webContents.debugger.sendCommand;
    const nodes = [
      { nodeId: 'root', backendDOMNodeId: 100, childIds: ['first', 'second'], role: { value: 'RootWebArea' } },
      { nodeId: 'first', parentId: 'root', backendDOMNodeId: 101, role: { value: 'button' }, name: { value: 'Read details' } },
      { nodeId: 'second', parentId: 'root', backendDOMNodeId: 102, role: { value: 'button' } },
    ];
    const evaluation: { response: Record<string, unknown> } = { response: { result: { value: true } } };
    sendCommand.mockImplementation(async (command: string, params?: Record<string, unknown>) => {
      switch (command) {
        case BrowserCdpCommand.GetFullAXTree:
          return { nodes };
        case BrowserCdpCommand.ResolveNode:
          return { object: { objectId: `element-${params?.backendNodeId}` } };
        case BrowserCdpCommand.CallFunctionOn:
        case BrowserCdpCommand.Evaluate:
          return evaluation.response;
        default:
          return {};
      }
    });
    const snapshot = await host.handleToolRequest({ tool: BrowserMcpTool.TakeSnapshot, args: { pageId: 1 } });
    const refs = (snapshot.structuredContent?.snapshot as { children: Array<{ id: string }> })
      .children.map(node => node.id);
    const evaluate = (source = scrollFunction, args: unknown[] = [refs[0]]) => host.handleToolRequest({
      tool: BrowserMcpTool.EvaluateScript,
      args: { pageId: 1, function: source, args },
    });
    return { host, webContents, sendCommand, nodes, evaluation, refs, snapshot, evaluate };
  };

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  test('includes accessible names and usable element refs in model-facing MCP text', async () => {
    const { snapshot, refs } = await setupPage();
    const content = JSON.parse(String(snapshot.content[0].text));

    expect(content).toEqual(snapshot.structuredContent);
    expect(content.snapshot.children[0]).toMatchObject({ role: 'button', name: 'Read details', id: refs[0] });
  });

  test('passes snapshot refs as DOM objects for the OpenClaw scroll action', async () => {
    const { sendCommand, evaluate } = await setupPage();

    const response = await evaluate();

    expect(response).toMatchObject({ content: [{ text: 'true' }] });
    expect(response.isError).not.toBe(true);
    expect(sendCommand).toHaveBeenCalledWith(BrowserCdpCommand.ResolveNode, {
      backendNodeId: 101,
      objectGroup: expect.any(String),
    });
    const call = sendCommand.mock.calls.find(([command]) => command === BrowserCdpCommand.CallFunctionOn)?.[1];
    expect(call).toMatchObject({
      objectId: 'element-101',
      arguments: [{ objectId: 'element-101' }],
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    const scrollIntoView = vi.fn();
    expect(runInNewContext(`(${call.functionDeclaration})`)({ scrollIntoView })).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'center' });
    expect(sendCommand).toHaveBeenCalledWith(BrowserCdpCommand.ReleaseObjectGroup, { objectGroup: call.objectGroup });
  });

  test('preserves literal arguments when no DOM refs are supplied', async () => {
    const { sendCommand, evaluate, evaluation } = await setupPage();
    const args = ['plain text', 42, null, true, { nested: ['value'] }];
    evaluation.response = { result: { value: args } };

    const response = await evaluate('async (...values) => values', args);

    const call = sendCommand.mock.calls.find(([command]) => command === BrowserCdpCommand.Evaluate)?.[1];
    await expect(runInNewContext(call.expression)).resolves.toEqual(args);
    expect(response.structuredContent?.message).toBe(JSON.stringify(args));
    expect(sendCommand.mock.calls.some(([command]) => command === BrowserCdpCommand.ResolveNode)).toBe(false);
    expect(sendCommand).toHaveBeenCalledWith(BrowserCdpCommand.ReleaseObjectGroup, { objectGroup: call.objectGroup });
  });

  test('preserves argument order with multiple DOM refs and literal values', async () => {
    const { sendCommand, refs, evaluate } = await setupPage();

    await evaluate('(...values) => values.length', [7, refs[1], 'label', refs[0], { enabled: true }]);

    expect(sendCommand).toHaveBeenCalledWith(BrowserCdpCommand.CallFunctionOn, expect.objectContaining({
      objectId: 'element-102',
      arguments: [
        { value: 7 },
        { objectId: 'element-102' },
        { value: 'label' },
        { objectId: 'element-101' },
        { value: { enabled: true } },
      ],
    }));
    const groups = sendCommand.mock.calls
      .filter(([command]) => command === BrowserCdpCommand.ResolveNode)
      .map(([, params]) => params.objectGroup);
    expect(groups).toHaveLength(2);
    expect(new Set(groups).size).toBe(1);
  });

  test.each([false, true])('rejects stale refs after invalidation (navigation: %s)', async navigation => {
    const { host, webContents, nodes, refs, sendCommand, evaluate } = await setupPage();
    if (navigation) {
      webContents.emit('did-navigate');
    } else {
      nodes.splice(1);
      await host.handleToolRequest({ tool: BrowserMcpTool.TakeSnapshot, args: { pageId: 1 } });
    }

    const response = await evaluate();

    expect(response).toMatchObject({
      isError: true,
      content: [{ text: `Browser element ${refs[0]} is stale. Take a new snapshot and try again.` }],
    });
    expect(sendCommand.mock.calls.some(([command]) => command === BrowserCdpCommand.CallFunctionOn)).toBe(false);
    expect(sendCommand.mock.calls.some(([command]) => command === BrowserCdpCommand.Evaluate)).toBe(false);
  });

  test.each([
    {
      response: { exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: detailed failure' } } },
      message: 'TypeError: detailed failure',
    },
    {
      response: { result: { description: 'Error: remote failure' }, exceptionDetails: { text: 'Uncaught' } },
      message: 'Error: remote failure',
    },
    {
      response: { exceptionDetails: { text: 'Uncaught', exception: { value: 'Thrown string' } } },
      message: 'Thrown string',
    },
    {
      response: { exceptionDetails: { text: 'Evaluation context unavailable' } },
      message: 'Evaluation context unavailable',
    },
  ])('returns actionable exception details: $message', async ({ response, message }) => {
    const { evaluate, evaluation, sendCommand, host } = await setupPage();
    evaluation.response = response;

    expect(await evaluate()).toMatchObject({ isError: true, content: [{ text: message }] });
    expect(sendCommand).toHaveBeenLastCalledWith(BrowserCdpCommand.ReleaseObjectGroup, { objectGroup: expect.any(String) });
    expect(host.getState().error).toBeUndefined();
  });

  test('releases already resolved DOM objects if a later ref cannot be resolved', async () => {
    const { sendCommand, refs, evaluate } = await setupPage();
    const implementation = sendCommand.getMockImplementation()!;
    sendCommand.mockImplementation(async (command, params) => {
      if (command === BrowserCdpCommand.ResolveNode && params.backendNodeId === 102) {
        throw new Error('DOM node is no longer available');
      }
      return implementation(command, params);
    });

    expect(await evaluate('(first, second) => true', refs)).toMatchObject({
      isError: true,
      content: [{ text: 'DOM node is no longer available' }],
    });
    const group = sendCommand.mock.calls.find(([command]) => command === BrowserCdpCommand.ResolveNode)?.[1].objectGroup;
    expect(sendCommand).toHaveBeenLastCalledWith(BrowserCdpCommand.ReleaseObjectGroup, { objectGroup: group });
  });

  test('does not replace the operation result when navigation interrupts object cleanup', async () => {
    const { sendCommand, evaluate, evaluation } = await setupPage();
    const implementation = sendCommand.getMockImplementation()!;
    sendCommand.mockImplementation(async (command, params) => {
      if (command === BrowserCdpCommand.ReleaseObjectGroup) throw new Error('Execution context destroyed');
      return implementation(command, params);
    });

    expect((await evaluate()).isError).not.toBe(true);
    evaluation.response = { exceptionDetails: { text: 'Original failure' } };
    expect(await evaluate()).toMatchObject({ isError: true, content: [{ text: 'Original failure' }] });
  });

  test('keeps the native view attached and free of stale banners after a tool failure', async () => {
    const removeChildView = vi.fn();
    const { host, evaluate, evaluation, webContents } = await setupPage({
      getMainWindow: () => ({
        isVisible: () => true,
        isDestroyed: () => false,
        getContentBounds: () => ({ width: 800, height: 600 }),
        contentView: { addChildView: vi.fn(), removeChildView },
      }) as never,
    });
    host.setView({ visible: true, bounds: { x: 0, y: 80, width: 800, height: 520 } });
    evaluation.response = { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: tool failure' } } };

    expect((await evaluate()).isError).toBe(true);
    expect(host.getState()).toMatchObject({ visible: true, selectedPageId: 1 });
    expect(host.getState().error).toBeUndefined();
    evaluation.response = { result: { value: true } };
    expect((await evaluate()).isError).not.toBe(true);
    expect(host.getState().error).toBeUndefined();
    expect(removeChildView).not.toHaveBeenCalled();
    expect(webContents.close).not.toHaveBeenCalled();
  });

  test('keeps page load errors separate from subsequent tool successes and failures', async () => {
    const { host, webContents, evaluation, evaluate } = await setupPage();
    webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'https://example.com', true);
    const pageError = host.getState().error;
    expect(pageError).toBe('ERR_FAILED (https://example.com)');

    expect((await evaluate()).isError).not.toBe(true);
    expect(host.getState().error).toBe(pageError);
    evaluation.response = { exceptionDetails: { text: 'Uncaught' } };
    expect((await evaluate()).isError).toBe(true);
    expect(host.getState().error).toBe(pageError);

    webContents.emit('did-start-loading');
    expect(host.getState().error).toBeUndefined();
  });

  test('blocks apex and www hostnames plus IPv6 rules consistently with normalized blockedHostnames', async () => {
    const host = createHost({
      getBrowserConfig: () => ({
        displayMode: BrowserDisplayMode.InApp,
        blockedHostnames: ['example.com', '*.internal.local', '[::1]'],
      }),
    });
    await host.newPage();

    const apexResult = await host.handleToolRequest({
      tool: BrowserMcpTool.NavigatePage,
      args: { url: 'https://example.com/docs' },
    });
    const wwwResult = await host.handleToolRequest({
      tool: BrowserMcpTool.NavigatePage,
      args: { url: 'https://www.example.com/docs' },
    });
    const wildcardResult = await host.handleToolRequest({
      tool: BrowserMcpTool.NavigatePage,
      args: { url: 'https://app.internal.local/' },
    });
    const ipv6Result = await host.handleToolRequest({
      tool: BrowserMcpTool.NavigatePage,
      args: { url: 'http://[::1]:8080/' },
    });

    expect(apexResult.isError).toBe(true);
    expect(wwwResult.isError).toBe(true);
    expect(wildcardResult.isError).toBe(true);
    expect(ipv6Result.isError).toBe(true);
  });

  test('ignores legacy evaluateEnabled=false and still evaluates scripts for DOM ref arguments', async () => {
    const { evaluate, sendCommand } = await setupPage({
      getBrowserConfig: () => ({
        displayMode: BrowserDisplayMode.InApp,
        ...({ evaluateEnabled: false } as Record<string, unknown>),
      }),
    });
    sendCommand.mockClear();

    expect((await evaluate()).isError).not.toBe(true);
    expect(sendCommand).toHaveBeenCalled();
  });
});

describe('AgentBrowserHost browsing without a visible panel', () => {
  test('presents the plain Chrome user agent only to Google sign-in', () => {
    createHost();

    expect(toChromeUserAgent(ELECTRON_USER_AGENT)).toBe(CHROME_USER_AGENT);
    expect(toChromeUserAgent(CHROME_USER_AGENT)).toBe(CHROME_USER_AGENT);
    // A session-wide Chrome user agent makes Cloudflare challenges loop.
    expect(electronMocks.setUserAgent).not.toHaveBeenCalled();
    expect(electronMocks.onBeforeSendHeaders).toHaveBeenCalledTimes(1);

    const [filter, listener] = electronMocks.onBeforeSendHeaders.mock.calls[0] as [
      Electron.WebRequestFilter,
      (
        details: { requestHeaders: Record<string, string> },
        callback: (response: { requestHeaders: Record<string, string> }) => void,
      ) => void,
    ];
    expect(filter.urls).toEqual([...CHROME_USER_AGENT_URL_PATTERNS]);
    const callback = vi.fn();
    listener({ requestHeaders: { Accept: 'text/html', 'User-Agent': ELECTRON_USER_AGENT } }, callback);
    expect(callback).toHaveBeenCalledWith({
      requestHeaders: { Accept: 'text/html', 'User-Agent': CHROME_USER_AGENT },
    });
  });

  test('allows passive storage-access checks while denying hardware and interactive permissions', () => {
    createHost();

    const checkHandler = electronMocks.setPermissionCheckHandler.mock.calls[0]?.[0] as
      | ((webContents: unknown, permission: string) => boolean)
      | undefined;
    const requestHandler = electronMocks.setPermissionRequestHandler.mock.calls[0]?.[0] as
      | ((webContents: unknown, permission: string, callback: (granted: boolean) => void) => void)
      | undefined;
    expect(checkHandler).toBeTypeOf('function');
    expect(requestHandler).toBeTypeOf('function');

    expect(checkHandler!(null, 'storage-access')).toBe(true);
    expect(checkHandler!(null, 'notifications')).toBe(true);
    expect(checkHandler!(null, 'media')).toBe(false);
    expect(checkHandler!(null, 'geolocation')).toBe(false);
    expect(checkHandler!(null, 'clipboard-read')).toBe(false);
    expect(checkHandler!(null, 'openExternal')).toBe(false);

    const requestCallback = vi.fn();
    requestHandler!(null, 'notifications', requestCallback);
    expect(requestCallback).toHaveBeenCalledWith(false);
  });

  test('detaches the CDP debugger after tool operations without enabling persistent DOM or Page domains', async () => {
    const host = createHost();
    await host.newPage();
    const webContents = electronMocks.webContentsInstances[0];
    webContents.debugger.sendCommand.mockResolvedValue({
      nodes: [{ nodeId: 'root', backendDOMNodeId: 1, role: { value: 'RootWebArea' } }],
    });

    await host.handleToolRequest({ tool: BrowserMcpTool.TakeSnapshot, args: { pageId: 1 } });

    expect(webContents.debugger.attach).toHaveBeenCalledWith('1.3');
    expect(webContents.debugger.detach).toHaveBeenCalledTimes(1);
    expect(webContents.debugger.isAttached()).toBe(false);
    expect(webContents.debugger.sendCommand).not.toHaveBeenCalledWith('DOM.enable');
    expect(webContents.debugger.sendCommand).not.toHaveBeenCalledWith('Page.enable');
  });

  test('gives pages a desktop viewport before the panel has ever been shown', async () => {
    const host = createHost();

    await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });

    expect(electronMocks.viewInstances[0].setBounds).toHaveBeenCalledWith({
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    });
  });

  test('reuses the last panel size for pages opened while the panel is hidden', async () => {
    const host = createHost();
    host.setView({ visible: false, bounds: { x: 10, y: 20, width: 900, height: 600 } });

    await host.newPage();

    expect(electronMocks.viewInstances[0].setBounds).toHaveBeenCalledWith({
      x: 10,
      y: 20,
      width: 900,
      height: 600,
    });
  });

  test('captures a background tab without moving the selection or detaching a newly selected tab', async () => {
    const contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    const host = createHost({
      getMainWindow: () => ({
        isVisible: () => true,
        isDestroyed: () => false,
        getContentBounds: () => ({ width: 800, height: 600 }),
        contentView,
      }) as never,
    });
    host.setView({ visible: true, bounds: { x: 10, y: 20, width: 700, height: 500 } });
    await host.newPage();
    await host.newPage();
    const target = electronMocks.viewInstances[0];
    const first = Promise.withResolvers<{ data: string }>();
    const second = Promise.withResolvers<{ data: string }>();
    electronMocks.webContentsInstances[0].debugger.sendCommand
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    contentView.removeChildView.mockClear();
    const capture = () => host.handleToolRequest({ tool: BrowserMcpTool.TakeScreenshot, args: { pageId: 1 } });
    const a = capture();
    const b = capture();
    await vi.waitFor(() => expect(contentView.addChildView).toHaveBeenCalledWith(target, 0));
    expect(target.setBounds).toHaveBeenLastCalledWith({ x: -700, y: 0, width: 700, height: 500 });
    expect(host.getState().selectedPageId).toBe(2);
    first.resolve({ data: 'cG5n' });
    expect((await a).isError).not.toBe(true);
    expect(contentView.removeChildView).not.toHaveBeenCalledWith(target);
    host.selectPage(1);
    second.resolve({ data: 'cG5n' });
    expect((await b).isError).not.toBe(true);
    expect(target.setBounds).toHaveBeenLastCalledWith({ x: 10, y: 20, width: 700, height: 500 });
    expect(contentView.removeChildView).not.toHaveBeenCalledWith(target);
    expect(host.getState().selectedPageId).toBe(1);
  });

  test('fails an Agent screenshot that Chromium never answers instead of hanging', async () => {
    vi.useFakeTimers();
    try {
      const sendCommand = vi.fn((method: string) => (
        method === 'Page.captureScreenshot' ? new Promise(() => {}) : Promise.resolve({})
      ));
      const page = {
        pageId: 1,
        loading: false,
        refs: new Map(),
        view: {
          webContents: {
            debugger: {
              attach: vi.fn(),
              isAttached: () => true,
              sendCommand,
            },
            isDestroyed: () => false,
          },
        },
      };
      const host = createHost();
      const hostState = host as unknown as {
        pages: Map<number, typeof page>;
        selectedPageId?: number;
      };
      hostState.pages.set(page.pageId, page);
      hostState.selectedPageId = page.pageId;

      const resultPromise = host.handleToolRequest({ tool: BrowserMcpTool.TakeScreenshot, args: {} });
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await resultPromise;

      expect(result.isError).toBe(true);
      expect(result.content[0]).toEqual({
        type: 'text',
        text: 'In-app browser screenshot timed out after 10000ms.',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('searches address text with an engine for the app language', async () => {
    const zhHost = createHost({ getLanguage: () => 'zh' });
    await zhHost.navigate('lobster ai');
    expect(electronMocks.webContentsInstances[0].loadURL).toHaveBeenLastCalledWith(
      'https://www.baidu.com/s?wd=lobster%20ai',
    );

    const enHost = createHost({ getLanguage: () => 'en' });
    await enHost.navigate('lobster ai');
    expect(electronMocks.webContentsInstances[1].loadURL).toHaveBeenLastCalledWith(
      'https://www.bing.com/search?q=lobster%20ai',
    );
  });
});

describe('AgentBrowserHost background page limit', () => {
  const openAgentPage = (host: AgentBrowserHost, index: number) => host.handleToolRequest({
    tool: BrowserMcpTool.NewPage,
    args: { url: `https://example.com/${index}` },
  });

  test('closes idle pages the user never saw once too many are open', async () => {
    vi.useFakeTimers();
    try {
      const mainWindow = {
        isVisible: () => true,
        isDestroyed: () => false,
        getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
        contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      };
      const host = createHost({ getMainWindow: () => mainWindow as unknown as Electron.BrowserWindow });
      await openAgentPage(host, 1);
      // The user saw page 1 in the panel, e.g. to sign in by hand.
      host.setView({ visible: true });
      host.setView({ visible: false });
      for (let index = 2; index <= AGENT_BROWSER_MAX_PAGES; index += 1) {
        await openAgentPage(host, index);
      }
      vi.advanceTimersByTime(AGENT_BROWSER_RECLAIM_MIN_IDLE_MS / 2);
      await host.handleToolRequest({
        tool: BrowserMcpTool.NavigatePage,
        args: { pageId: 2, url: 'https://example.com/2/next' },
      });
      vi.advanceTimersByTime(AGENT_BROWSER_RECLAIM_MIN_IDLE_MS / 2);

      await openAgentPage(host, AGENT_BROWSER_MAX_PAGES + 1);

      const pageIds = host.getState().tabs.map(tab => tab.pageId);
      expect(pageIds).toHaveLength(AGENT_BROWSER_MAX_PAGES);
      expect(pageIds).toContain(1);
      expect(pageIds).toContain(2);
      expect(pageIds).not.toContain(3);
      expect(electronMocks.webContentsInstances[2].close).toHaveBeenCalledOnce();
      expect(host.getState().selectedPageId).toBe(AGENT_BROWSER_MAX_PAGES + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps recently used pages above the limit', async () => {
    const host = createHost();
    for (let index = 1; index <= AGENT_BROWSER_MAX_PAGES + 1; index += 1) {
      await openAgentPage(host, index);
    }

    expect(host.getState().tabs).toHaveLength(AGENT_BROWSER_MAX_PAGES + 1);
    expect(electronMocks.webContentsInstances.every(webContents => !webContents.close.mock.calls.length)).toBe(true);
  });
});

describe('AgentBrowserHost idle tab hibernation', () => {
  test('one page failing to snapshot does not block the rest of the sweep or the next sweep', async () => {
    vi.useFakeTimers();
    const host = createHost();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await host.newPage();
      await host.newPage();
      const [first, second] = electronMocks.webContentsInstances;
      first.getTitle.mockImplementationOnce(() => { throw new Error('view unavailable'); });
      vi.advanceTimersByTime(AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('hibernate'), 1, expect.any(Error));
      expect(first.close).not.toHaveBeenCalled();
      expect(second.close).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS);
      expect(first.close).toHaveBeenCalledOnce();
      expect(second.close).toHaveBeenCalledOnce();
    } finally {
      await host.dispose();
      vi.useRealTimers();
    }
  });

  test('sweeps a missing WebContents without losing a healthy tab or blocking subsequent tools', async () => {
    vi.useFakeTimers();
    const host = createHost();
    try {
      await host.newPage();
      await host.navigate('https://example.com/keep');
      await host.newPage();
      const [healthy, lost] = electronMocks.webContentsInstances;
      Object.defineProperty(electronMocks.viewInstances[1], 'webContents', { value: undefined });
      vi.advanceTimersByTime(AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS);
      expect(healthy.close).toHaveBeenCalledOnce();
      expect(lost.close).not.toHaveBeenCalled();
      expect(host.getState()).toMatchObject({ selectedPageId: 1, tabs: [{ url: 'https://example.com/keep' }] });
      const list = await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
      expect(list.structuredContent).toEqual({ pages: [{ id: 1, url: 'https://example.com/keep', selected: true }] });
      const created = await host.handleToolRequest({ tool: BrowserMcpTool.NewPage, args: { url: 'https://example.com/new' } });
      expect(created.isError).not.toBe(true);
      lost.emit('destroyed');
      expect(host.getState().tabs.map(tab => tab.pageId)).toEqual([1, 3]);
    } finally {
      await host.dispose();
      vi.useRealTimers();
    }
  });

  test('removes stale pages on read and shutdown even without a destroyed event', async () => {
    const host = createHost();
    await host.newPage();
    electronMocks.webContentsInstances[0].isDestroyed.mockReturnValue(true);
    expect(host.getState().tabs).toEqual([]);
    await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
    Object.defineProperty(electronMocks.viewInstances[1], 'webContents', { value: undefined });
    const list = await host.handleToolRequest({ tool: BrowserMcpTool.ListPages, args: {} });
    expect(list.structuredContent).toMatchObject({ pages: [{ id: 3 }] });
    expect(() => host.selectPage(2)).toThrow(/does not exist/);
    Object.defineProperty(electronMocks.viewInstances[2], 'webContents', { value: undefined });
    await host.dispose();
    expect(electronMocks.flushStore).toHaveBeenCalledOnce();
  });

  test('hibernates detached idle tabs (including retained tabs) and transparently wakes on re-attach or tool call', async () => {
    vi.useFakeTimers();
    try {
      const mainWindow = {
        isVisible: () => true,
        isDestroyed: () => false,
        getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
        contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      };
      const emitState = vi.fn();
      const host = createHost({ getMainWindow: () => mainWindow as unknown as Electron.BrowserWindow, emitState });
      await host.handleToolRequest({
        tool: BrowserMcpTool.NewPage,
        args: { url: 'https://example.com/account' },
      });
      // Mark retained by attaching then hiding the browser panel.
      host.setView({ visible: true });
      host.setView({ visible: false, sessionId: 'other-session' });
      const initialWebContents = electronMocks.webContentsInstances[0];
      initialWebContents.navigationHistory.getAllEntries.mockReturnValue([
        { url: 'https://example.com/previous', title: 'Previous', pageState: 'private form contents' },
        { url: 'https://example.com/account', title: 'Account' },
      ]);
      expect(initialWebContents.close).not.toHaveBeenCalled();

      // Advance past the idle hibernation TTL + sweep interval.
      vi.advanceTimersByTime(AGENT_BROWSER_RECLAIM_MIN_IDLE_MS + 6 * 60_000);

      // WebContentsView closed to release Chromium renderer memory, while tab metadata remains visible.
      expect(initialWebContents.close).toHaveBeenCalledOnce();
      const hibernatedState = host.getState();
      expect(hibernatedState.tabs).toHaveLength(1);
      expect(emitState.mock.lastCall?.[0]).not.toHaveProperty('sessionId');
      expect(hibernatedState.tabs[0]).toMatchObject({
        pageId: 1,
        url: 'https://example.com/account',
        canGoBack: true,
      });
      // Simulate Chromium firing 'destroyed' for the closed hibernated WebContents: tab must stay intact.
      initialWebContents.emit('destroyed');
      expect(host.getState().tabs).toHaveLength(1);

      // Re-attaching the browser panel wakes a new WebContentsView and restores its URL.
      host.setView({ visible: true });
      await Promise.resolve();
      await Promise.resolve();
      expect(electronMocks.webContentsInstances).toHaveLength(2);
      initialWebContents.emit('destroyed');
      expect(host.getState().selectedPageId).toBe(1);
      expect(electronMocks.webContentsInstances[1].navigationHistory.restore).toHaveBeenCalledWith({
        entries: [
          { url: 'https://example.com/previous', title: 'Previous' },
          { url: 'https://example.com/account', title: 'Account' },
        ],
        index: 1,
      });

      await host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test('does not hibernate currently attached visible tab and closes hibernated tab without waking it', async () => {
    vi.useFakeTimers();
    try {
      const mainWindow = {
        isVisible: () => true,
        isDestroyed: () => false,
        getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }),
        contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
      };
      const host = createHost({ getMainWindow: () => mainWindow as unknown as Electron.BrowserWindow });
      await host.handleToolRequest({
        tool: BrowserMcpTool.NewPage,
        args: { url: 'https://example.com/tab-1' },
      });
      await host.handleToolRequest({
        tool: BrowserMcpTool.NewPage,
        args: { url: 'https://example.com/tab-2' },
      });
      host.setView({ visible: true });

      vi.advanceTimersByTime(AGENT_BROWSER_RECLAIM_MIN_IDLE_MS + 6 * 60_000);

      // Tab 1 (detached background tab) hibernates; tab 2 (attached visible tab) stays awake.
      expect(electronMocks.webContentsInstances[0].close).toHaveBeenCalledOnce();
      expect(electronMocks.webContentsInstances[1].close).not.toHaveBeenCalled();

      const countBeforeClose = electronMocks.webContentsInstances.length;
      host.closePage(1);
      expect(electronMocks.webContentsInstances).toHaveLength(countBeforeClose);
      expect(host.getState().tabs.map(tab => tab.pageId)).toEqual([2]);

      await host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
