import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { app, BrowserWindow } from 'electron';

import { getLanguage, t } from '../i18n';
import { untilAborted } from '../libs/dsh/dshTurnRecovery';
import type { McpOAuthManager } from './mcpOAuthManager';
import type { McpStore } from './mcpStore';
import { connectQichachaBundle, QICHACHA_ISSUER } from './qichachaMcpAuth';

function createAuthWindow(
  parent: BrowserWindow | null | undefined,
  receive: (url: string) => boolean,
  onWindowError: (reason: Error) => void,
): BrowserWindow {
  const win = new BrowserWindow({
    width: 960, height: 760, minWidth: 640, minHeight: 480, parent: parent ?? undefined,
    autoHideMenuBar: true, title: t('mcpQichachaTitle'),
    webPreferences: { partition: 'qichacha-' + randomUUID(), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = win.webContents;
  const guard = (event: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
    // Qichacha can deliver the registered redirect in a hidden iframe.
    const url = URL.parse(event.url);
    const allowed = event.isMainFrame ? url?.origin === QICHACHA_ISSUER
      : url?.protocol === 'https:' || url?.href === 'about:blank';
    if (receive(event.url)) {
      // Let the hidden frame load its acknowledgement. The provider uses its
      // load event to distinguish a delivered callback from a duplicate window.
      if (event.isMainFrame) event.preventDefault();
    } else if (!allowed) event.preventDefault();
  };
  contents.on('will-frame-navigate', guard);
  contents.on('will-redirect', guard);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) onWindowError(new Error(t('mcpQichachaPageFailed')));
  });
  win.once('closed', () => onWindowError(new Error(t('mcpQichachaClosed'))));
  return win;
}

const SUCCESS_DISPLAY_MS = 3000;

async function showSuccess(win: BrowserWindow): Promise<void> {
  const assets = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public');
  try {
    await win.loadFile(path.join(assets, 'oauth/qichacha-success.html'), {
      query: {
        language: getLanguage() === 'zh' ? 'zh-CN' : 'en',
        title: t('mcpQichachaSuccess'),
        hint: t('mcpQichachaSuccessHint'),
        closeLabel: t('mcpQichachaCloseNow'),
        countdown: t('mcpQichachaAutoClose'),
        durationMs: String(SUCCESS_DISPLAY_MS),
      },
    });
  } catch (error) {
    if (!win.isDestroyed()) {
      console.warn('[QichachaMCP] Could not load the success page:', error);
      win.close();
    }
    return;
  }
  if (win.isDestroyed()) return;
  // The local page requests an early close without exposing IPC to the login site.
  win.webContents.on('will-frame-navigate', event => {
    if (event.isMainFrame && event.url === 'about:blank') {
      event.preventDefault();
      win.close();
    }
  });
  const timer = setTimeout(() => win.close(), SUCCESS_DISPLAY_MS);
  win.once('closed', () => clearTimeout(timer));
}

export async function authorizeQichachaBundle(
  parent: BrowserWindow | null | undefined,
  store: McpStore,
  oauth: McpOAuthManager,
  outerSignal: AbortSignal,
): Promise<void> {
  const controller = new AbortController();
  const signal = AbortSignal.any([outerSignal, controller.signal]);
  let accept: ((url: URL) => boolean) | undefined;
  let redirect: URL | undefined;
  let awaitingUser = false;
  let acknowledgedRedirect: string | undefined;
  const onWindowError = (reason: Error) => {
    // Once the code arrives, token exchange and storage no longer need a window.
    if (awaitingUser) controller.abort(reason);
  };
  let win: BrowserWindow | undefined;
  function receive(value: string): boolean {
    const url = URL.parse(value);
    if (!url || !redirect || url.origin !== redirect.origin || url.pathname !== redirect.pathname
      || url.username || url.password || signal.aborted) return false;
    if (url.href === acknowledgedRedirect) return true;
    if (!accept?.(url)) return false;
    acknowledgedRedirect = url.href;
    return true;
  }
  const server = createServer((req, res) => {
    const ok = redirect && req.method === 'GET' && req.headers.host === redirect.host
      && req.url?.startsWith('/') && receive(redirect.origin + req.url);
    res.writeHead(ok ? 200 : 400, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' });
    res.end();
  });

  try {
    await connectQichachaBundle(store, oauth, signal, async (serverId, metadata) => {
      if (win?.isDestroyed()) throw new Error(t('mcpQichachaClosed'));
      awaitingUser = true;
      const resourcePath = new URL(metadata.resource).pathname;
      console.log('[QichachaMCP] Starting authorization for', resourcePath);
      if (!redirect) {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
        });
        redirect = new URL('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/oauth/callback');
      }
      signal.throwIfAborted();
      // Qichacha tracks loopback delivery by client ID. Each distinct MCP grant
      // gets its own registration, while all grants share the same login window.
      const client = await oauth.registerDynamicClient({
        registrationEndpoint: metadata.registrationEndpoint, redirectUri: redirect.href, scope: metadata.defaultScope, signal,
      });
      signal.throwIfAborted();
      win ??= createAuthWindow(parent, receive, onWindowError);
      const flow = oauth.beginPkceFlow({ ...client, serverId, metadata, redirectUri: redirect.href });
      try {
        const callback = new Promise<string>((resolve, reject) => {
          accept = url => {
            if (url.searchParams.get('state') !== flow.state) return false;
            const code = url.searchParams.get('code');
            if (url.searchParams.has('error')) reject(new Error(t('mcpQichachaDenied')));
            else if (code) {
              awaitingUser = false;
              console.log('[QichachaMCP] Received callback for', resourcePath);
              resolve(code);
            } else return false;
            accept = undefined;
            return true;
          };
        });
        const currentCallback = accept;
        const waiting = untilAborted(callback, signal);
        void win.loadURL(flow.authorizationUrl).catch(error => {
          if (accept === currentCallback && error?.code !== 'ERR_ABORTED' && error?.errno !== -3) onWindowError(new Error(t('mcpQichachaPageFailed')));
        });
        const token = await oauth.exchangePkceCode(flow.state, await waiting, signal);
        console.log('[QichachaMCP] Token exchange completed for', resourcePath);
        return token;
      } finally {
        accept = undefined;
        oauth.discardPkceFlow(flow.state);
      }
    });
  } catch (error) {
    if (win && !win.isDestroyed()) win.destroy();
    throw error;
  } finally {
    if (server.listening) server.close();
  }
  console.log('[QichachaMCP] Bundle configuration saved');
  if (win && !win.isDestroyed()) void showSuccess(win);
}
