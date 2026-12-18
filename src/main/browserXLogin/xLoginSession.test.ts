import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, test, vi } from 'vitest';

import { AgentBrowserNavigation } from '../../shared/browserWebAccess/constants';
import { XInput, XLoginAction, XLoginPhase, type XLoginRequest } from '../../shared/browserWebAccess/xLogin';
import { BrowserMcpTool } from '../libs/agentBrowserHost';
import { canOfferXLogin, XSite } from './chromeLoginWindow';
import { allowXRequest, XLoginSession } from './xLoginSession';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  installed: vi.fn(),
  launch: vi.fn(),
}));
vi.mock('electron', () => ({ app: {}, dialog: {} }));
vi.mock('playwright-core', () => ({ chromium: { launchPersistentContext: mocks.launch } }));
vi.mock('./chromeLoginWindow', async importOriginal => ({
  ...await importOriginal<typeof import('./chromeLoginWindow')>(),
  openChromeLogin: mocks.open,
  hasChrome: mocks.installed,
}));

const setup = () => {
  const window = { close: vi.fn().mockResolvedValue(undefined) };
  const cdp = Object.assign(new EventEmitter(), { send: vi.fn().mockResolvedValue({}) });
  const frame = {};
  const waitFor = vi.fn().mockResolvedValue(undefined);
  const page = Object.assign(new EventEmitter(), {
    url: vi.fn().mockReturnValue(XSite.Home),
    goto: vi.fn(),
    mainFrame: () => frame,
    setDefaultTimeout: vi.fn(),
    locator: vi.fn(() => ({ first: () => ({ waitFor }) })),
    isClosed: () => false,
    ariaSnapshot: vi.fn().mockResolvedValue('X feed'),
    viewportSize: () => ({ width: 800, height: 600 }),
    mouse: { click: vi.fn() },
    keyboard: { insertText: vi.fn() },
  });
  const context = Object.assign(new EventEmitter(), {
    close: vi.fn().mockResolvedValue(undefined),
    route: vi.fn(),
    pages: () => [page],
    newPage: vi.fn().mockResolvedValue(page),
    newCDPSession: vi.fn().mockResolvedValue(cdp),
    clearCookies: vi.fn(),
  });
  mocks.open.mockResolvedValue(window);
  mocks.installed.mockReturnValue(true);
  mocks.launch.mockResolvedValue(context);
  const deps = { onChanged: vi.fn(), onFrame: vi.fn(), isAllowed: vi.fn(() => true), useSystemProxy: () => true };
  const login = new XLoginSession('/fixture/account-a', deps);
  const state = () => login.state(3, XSite.Login);
  const act = (action: XLoginRequest['action']) => login.act({ action, pageId: 3 }, state()!);
  return { login, state, act, page, window, context, frame, cdp, deps, waitFor };
};

beforeEach(() => vi.clearAllMocks());

describe('X Google sign-in', () => {
  test('recognizes the current and legacy X sign-in pages, and only Google popups belonging to X', () => {
    expect(canOfferXLogin(XSite.Login)).toBe(true);
    expect(canOfferXLogin('https://x.com/i/jf/onboarding/web?mode=login')).toBe(true);
    expect(canOfferXLogin(XSite.Google, XSite.Login)).toBe(true);
    expect(canOfferXLogin(XSite.Google, 'https://other.test')).toBe(false);
    expect(canOfferXLogin(XSite.Google)).toBe(false);
    expect(canOfferXLogin(XSite.Home)).toBe(false);
    for (const url of ['http://x.com/', 'https://x.com.attacker.test/', 'https://user@x.com/', 'https://x.com:8765/', 'blob:https://x.com/123', 'not a URL']) {
      expect(canOfferXLogin(url)).toBe(false);
      expect(allowXRequest(url, true)).toBe(false);
    }
  });

  test('only permits X pages and the static resources needed by the connected tab', () => {
    expect(allowXRequest(XSite.Home, true)).toBe(true);
    expect(allowXRequest('https://abs.twimg.com/file', false)).toBe(true);
    expect(allowXRequest('https://abs.twimg.com/file', true)).toBe(false);
    expect(allowXRequest(XSite.Login, true)).toBe(false);
    expect(allowXRequest(XSite.Google, false)).toBe(false);
    expect(allowXRequest('https://notx.com/file', false)).toBe(false);
  });

  test('requires the user to explicitly open the window and confirm the return', async () => {
    const { login, act, state, page, window, waitFor } = setup();
    expect(login.requestPopup(3, XSite.Login, XSite.Google + '/?state=private')).toBe(true);
    expect(state()).toEqual({ pageId: 3, phase: XLoginPhase.Requested });
    expect(mocks.open).not.toHaveBeenCalled();
    await act(XLoginAction.Open);
    await act(XLoginAction.Open);
    expect(mocks.open).toHaveBeenCalledExactlyOnceWith('/fixture/account-a', true);
    expect(state()?.phase).toBe(XLoginPhase.Waiting);
    expect(login.state(4, XSite.Login)).toBeUndefined();
    expect((await login.handleTool({ tool: BrowserMcpTool.TakeSnapshot, args: {} })).isError).toBe(true);
    await login.act({ action: XLoginAction.Continue, pageId: 4 }, state()!);
    expect(mocks.launch).not.toHaveBeenCalled();
    await act(XLoginAction.Continue);
    expect(window.close).toHaveBeenCalledBefore(mocks.launch);
    expect(mocks.launch).toHaveBeenCalledExactlyOnceWith('/fixture/account-a', expect.objectContaining({
      headless: false, chromiumSandbox: true, serviceWorkers: 'block',
    }));
    expect(page.goto).toHaveBeenCalledWith(XSite.Home, expect.anything());
    expect(waitFor).toHaveBeenCalledOnce();
    expect(state()?.phase).toBe(XLoginPhase.Connected);
    expect(login.tab(3, true)?.url).toBe(XSite.Home);
    expect(login.tab(4, false)).toBeUndefined();
    const snapshot = await login.handleTool({ tool: BrowserMcpTool.TakeSnapshot, args: {} });
    expect(snapshot.content[0].text).toEqual('X feed');
    await expect(login.navigate(AgentBrowserNavigation.Url, XSite.Google)).rejects.toThrow();
  });

  test('cancels without re-opening the profile or accepting a late launch after an account change', async () => {
    const { login, act, context } = setup();
    const launching = Promise.withResolvers<typeof context>();
    mocks.launch.mockReturnValue(launching.promise);
    await act(XLoginAction.Open);
    const pending = act(XLoginAction.Continue);
    await vi.waitFor(() => expect(mocks.launch).toHaveBeenCalled());
    await login.close();
    launching.resolve(context);
    await pending;
    expect(context.close).toHaveBeenCalledOnce();
    expect(context.newPage).not.toHaveBeenCalled();
    expect(login.connected).toBe(false);
  });

  test('does not report success on an unauthenticated home page and permits a retry', async () => {
    const { act, state, waitFor, context, deps } = setup();
    waitFor.mockRejectedValueOnce(new Error('no account menu'));
    await act(XLoginAction.Open);
    await act(XLoginAction.Continue);
    expect(state()?.phase).toBe(XLoginPhase.Failed);
    expect(context.close).toHaveBeenCalledOnce();
    expect(deps.onFrame).not.toHaveBeenCalled();
    await act(XLoginAction.Open);
    expect(state()?.phase).toBe(XLoginPhase.Waiting);
  });

  test('does not open Chrome for blocked destinations or when it is missing', async () => {
    const { act, state, login, deps } = setup();
    deps.isAllowed.mockReturnValue(false);
    expect(state()).toBeUndefined();
    expect(login.requestPopup(3, XSite.Login, XSite.Google)).toBe(false);
    deps.isAllowed.mockReturnValue(true);
    mocks.installed.mockReturnValue(false);
    await act(XLoginAction.Open);
    expect(state()?.phase).toBe(XLoginPhase.ChromeMissing);
    expect(mocks.open).not.toHaveBeenCalled();
  });

  test('isolates pixels and input by tab, visibility, and navigation', async () => {
    const { login, act, page, deps, cdp, frame, context } = setup();
    await act(XLoginAction.Open);
    await act(XLoginAction.Continue);
    const event = { kind: XInput.Click, x: 0.5, y: 0.25, pageId: 3 };
    await login.input(event);
    login.setVisible(true);
    await login.input({ ...event, pageId: 4 });
    await login.input({ ...event, x: 1.5 });
    await login.input(event);
    expect(page.mouse.click).toHaveBeenCalledExactlyOnceWith(400, 150);
    cdp.emit('Page.screencastFrame', { data: 'pixels', sessionId: 5 });
    expect(deps.onFrame).toHaveBeenCalledExactlyOnceWith({ pageId: 3, jpeg: 'pixels' });
    login.setVisible(false);
    cdp.emit('Page.screencastFrame', { data: 'hidden', sessionId: 6 });
    expect(deps.onFrame).toHaveBeenCalledOnce();
    page.url.mockReturnValue(XSite.Google);
    page.emit('framenavigated', frame);
    expect(login.connected).toBe(false);
    expect(context.close).toHaveBeenCalledOnce();
  });
});
