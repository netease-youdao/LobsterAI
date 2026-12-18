import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { afterEach, expect, test, vi } from 'vitest';

import { QICHACHA_SERVICES } from '../../shared/mcp/constants';
import { McpOAuthManager } from './mcpOAuthManager';
import type { McpServerFormData, McpStore } from './mcpStore';

class Window extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(),
    session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
  });
  loadURL = vi.fn(async (_url: string) => {});
  loadFile = vi.fn(async (_file: string, _options: { query: Record<string, string> }) => {});
  destroyed = false;
  isDestroyed = () => this.destroyed;
  close = () => { this.destroyed = true; this.emit('closed'); };
  destroy = this.close;
}

const windows: Window[] = [];
vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: class extends Window {
    constructor() { super(); windows.push(this); }
  },
}));
const { authorizeQichachaBundle } = await import('./qichachaAuthWindow');

function start() {
  const credentials = new Map<string, string>();
  let registrations = 0;
  const oauth = new McpOAuthManager({
    storage: {
      get: key => credentials.get(key) ?? null,
      set: (key, value) => { credentials.set(key, value); },
      delete: key => { credentials.delete(key); },
    },
    fetcher: async (endpoint, init) => {
      if (endpoint === 'https://agent.qcc.com/oauth/register') return Response.json({ client_id: 'test-client-' + ++registrations });
      expect(endpoint).toBe('https://agent.qcc.com/oauth/token');
      const params = new URLSearchParams(init?.body);
      const authorize = new URL(windows[0].loadURL.mock.lastCall![0]).searchParams;
      expect(params.get('resource')).toBe(authorize.get('resource'));
      expect(params.get('redirect_uri')).toBe(authorize.get('redirect_uri'));
      expect(params.get('client_id')).toBe(authorize.get('client_id'));
      expect(createHash('sha256').update(params.get('code_verifier')!).digest('base64url')).toBe(authorize.get('code_challenge'));
      return Response.json({ access_token: 'test-token', token_type: 'Bearer' });
    },
  });
  const register = vi.spyOn(oauth, 'registerDynamicClient');
  const exchange = vi.spyOn(oauth, 'exchangePkceCode');
  const servers: McpServerFormData[] = [];
  const store = {
    listServers: () => servers,
    createServer: (data: McpServerFormData) => {
      const record = { ...data, id: data.name, enabled: true };
      servers.push(record);
      return record;
    },
    transaction: (fn: () => void) => fn(),
  } as unknown as McpStore;
  const result = authorizeQichachaBundle(null, store, oauth, new AbortController().signal);
  return { result, servers, register, exchange };
}

async function getCallback(index: number) {
  await vi.waitFor(() => expect(windows[0]?.loadURL.mock.calls.length).toBe(index + 1));
  const url = new URL(windows[0].loadURL.mock.calls[index][0]);
  expect(url.origin + url.pathname).toBe('https://agent.qcc.com/oauth/authorize');
  const callback = new URL(url.searchParams.get('redirect_uri')!);
  callback.searchParams.set('state', url.searchParams.get('state')!);
  callback.searchParams.set('code', url.searchParams.get('resource')!);
  return callback;
}

function navigate(url: URL, isMainFrame = false) {
  const event = { url: url.href, isMainFrame, preventDefault: vi.fn() };
  windows[0].webContents.emit('will-frame-navigate', event);
  return event.preventDefault;
}

afterEach(() => {
  for (const win of windows.splice(0)) if (!win.isDestroyed()) win.close();
  vi.useRealTimers();
});

test('uses one window and a distinct callback client for each resource', async () => {
  const { result, servers, register, exchange } = start();
  const callbacks: URL[] = [];
  for (let index = 0; index < QICHACHA_SERVICES.length; index++) {
    const callback = await getCallback(index);
    callbacks.push(callback);
    expect(servers).toHaveLength(0);
    if (index === 0) {
      const stale = new URL(callback);
      stale.searchParams.set('state', 'wrong-state');
      expect(navigate(stale)).toHaveBeenCalledOnce();
      const unrelated = new URL(callback);
      unrelated.port = '9';
      expect(navigate(unrelated)).toHaveBeenCalledOnce();
      expect(exchange).not.toHaveBeenCalled();
      expect((await fetch(callback)).status).toBe(200);
    } else {
      if (index === QICHACHA_SERVICES.length - 1) vi.useFakeTimers();
      const isMainFrame = index === 1;
      if (isMainFrame) expect(navigate(callback, true)).toHaveBeenCalledOnce();
      else expect(navigate(callback)).not.toHaveBeenCalled();
      if (index === 2) {
        // Electron delivers the navigation event before the iframe's HTTP request.
        expect((await fetch(callback)).status).toBe(200);
      }
      expect(navigate(callback)).not.toHaveBeenCalled();
    }
  }
  await result;
  expect(register).toHaveBeenCalledTimes(QICHACHA_SERVICES.length);
  const grants = windows[0].loadURL.mock.calls.slice(0, callbacks.length);
  expect(new Set(grants.map(([url]) => new URL(url).searchParams.get('client_id'))).size).toBe(callbacks.length);
  expect(new Set(callbacks.map(url => url.origin)).size).toBe(1);
  expect(new Set(callbacks.map(url => url.searchParams.get('state'))).size).toBe(6);
  expect(exchange).toHaveBeenCalledTimes(6);
  expect(servers.map(s => s.url)).toEqual(callbacks.map(url => url.searchParams.get('code')));
  expect(windows).toHaveLength(1);
  expect(windows[0].loadFile).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/qichacha-success\.html$/),
    { query: expect.objectContaining({ durationMs: '3000', countdown: expect.stringContaining('{seconds}') }) },
  );
  await vi.advanceTimersByTimeAsync(2999);
  expect(windows[0].isDestroyed()).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(windows[0].isDestroyed()).toBe(true);
});

test('closing the success page immediately keeps every saved grant', async () => {
  const { result, servers } = start();
  for (const index of QICHACHA_SERVICES.keys()) navigate(await getCallback(index));
  await result;
  navigate(new URL('about:blank'), false);
  expect(windows[0].isDestroyed()).toBe(false);
  navigate(new URL('about:blank'), true);
  expect(windows[0].isDestroyed()).toBe(true);
  expect(servers).toHaveLength(QICHACHA_SERVICES.length);
});

test.each(['close', 'deny'])('ends without saving partial grants on %s', async action => {
  const { result, servers, exchange } = start();
  navigate(await getCallback(0));
  const second = await getCallback(1);
  const rejected = expect(result).rejects.toThrow();
  if (action === 'close') windows[0].close();
  else {
    second.searchParams.delete('code');
    second.searchParams.set('error', 'access_denied');
    expect(navigate(second)).not.toHaveBeenCalled();
  }
  await rejected;
  expect(servers).toHaveLength(0);
  expect(exchange).toHaveBeenCalledTimes(1);
  expect(windows[0].isDestroyed()).toBe(true);
});

test('closing the window after the last callback lets the bundle finish saving', async () => {
  const { result, servers, exchange } = start();
  for (const index of QICHACHA_SERVICES.keys()) navigate(await getCallback(index));
  windows[0].close();
  await result;
  expect(exchange).toHaveBeenCalledTimes(QICHACHA_SERVICES.length);
  expect(servers).toHaveLength(QICHACHA_SERVICES.length);
  expect(windows).toHaveLength(1);
});

test('closing after an intermediate callback leaves the bundle incomplete', async () => {
  const { result, servers, exchange } = start();
  navigate(await getCallback(0));
  windows[0].close();
  await expect(result).rejects.toThrow();
  expect(exchange).toHaveBeenCalledTimes(1);
  expect(servers).toHaveLength(0);
  expect(windows).toHaveLength(1);
});
