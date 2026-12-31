import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { app, type BrowserWindow, ipcMain, session, shell } from 'electron';
import fs from 'fs';
import http from 'http';
import https from 'https';

import type { TeamMcpRequest } from '../../../shared/enterpriseAccount/mcpPolicy';
import type { EnterpriseAccountContextResult } from '../../../shared/enterpriseAccount/types';
import {
  McpAuthMode,
  type McpOAuthActionResult,
  McpOAuthErrorCode,
  McpOAuthState,
  type McpOAuthStatusResult,
} from '../../../shared/mcp/auth';
import { isCliConnectorId, WECOM_CONNECTOR_ID } from '../../../shared/mcp/cliConnector';
import { McpIpcChannel, McpManagedProvider, McpMarketplaceSource, McpToolStatus } from '../../../shared/mcp/constants';
import {
  McpToolDiscoveryErrorCode,
  type McpToolDiscoveryResult,
} from '../../../shared/mcp/toolDiscovery';
import { normalizeMcpServerUrlInput } from '../../../shared/mcp/url';
import { NeteaseMail } from '../../../shared/neteaseMail/constants';
import { t } from '../../i18n';
import { createAuthRequiredIpcError } from '../../libs/authAccessPolicy';
import { untilAborted } from '../../libs/dsh/dshTurnRecovery';
import { listenOnLoopback } from '../../libs/loopbackListen';
import { cliAccountConnected, connectCliAccount } from '../../mcp/cliMarketplaceLogin';
import {
  getTdxResourceUrl,
  gitHubInstallationUrl,
  marketplaceOAuthProvider,
  PKULAW_RESOURCE,
  runMarketplaceLogin,
} from '../../mcp/marketplaceOAuth';
import {
  DEFAULT_MCP_OAUTH_CLIENT_ID,
  type McpOAuthClientCredentials,
  type McpOAuthManager,
  type McpOAuthMetadata,
} from '../../mcp/mcpOAuthManager';
import type { McpRuntime } from '../../mcp/mcpRuntime';
import type { McpServerFormData, McpServerRecord } from '../../mcp/mcpStore';
import {
  discoverMcpTools,
  McpToolDiscoveryError,
  McpToolDiscoveryTimeoutMs,
  normalizeMcpToolDiscoveryRequest,
} from '../../mcp/mcpToolDiscovery';
import type { NeteaseMailConnection } from '../../mcp/neteaseMailConnection';
import { NeteaseMailIntegration } from '../../mcp/neteaseMailIntegration';
import { renderNotionOAuthCallbackPage } from '../../mcp/notionOAuthCallbackPage';
import { authorizeQichachaBundle } from '../../mcp/qichachaAuthWindow';
import type { TeamMcpStore } from '../../mcp/teamMcpStore';
import type { WecomRecoveryStore } from '../../mcp/wecomRecovery';
import { registerNeteaseMailHandlers } from './neteaseMail';

export interface McpHandlerDeps {
  teamConnectors?: TeamMcpStore;
  refreshTeam?: () => Promise<EnterpriseAccountContextResult>;
  wecomRecovery?: WecomRecoveryStore;
  canViewSession?: (id: string) => boolean;
  getAuthTokens?: () => { accessToken: string } | null;
  getToolStatus?: (id: string) => Promise<McpToolStatus>;
  getAuthSessionKey?: () => string | null;
  getMainWindow?: () => BrowserWindow | null;
  mail?: NeteaseMailConnection;
  getMcpRuntime: () => McpRuntime;
  getMcpMarketplaceUrl: () => string;
  fetchMarketplaceText?: (url: string) => Promise<string>;
  syncDshConfig: (options: { reason: string; waitForMcpServerId?: string }) => Promise<{ success: boolean; changed: boolean }>;
  getMcpOAuthManager: () => McpOAuthManager | null;
  isAuthGateBlocked?: () => boolean;
}

function isOAuthRemoteServer(server: McpServerRecord | null): server is McpServerRecord {
  return Boolean(server && server.transportType !== 'stdio' && server.auth === McpAuthMode.OAuth);
}

function isMcpOAuthIdentityRemoved(
  existing: McpServerRecord,
  patch: Partial<McpServerFormData>,
): boolean {
  if (patch.auth !== undefined && patch.auth !== McpAuthMode.OAuth) return true;
  if (patch.transportType !== undefined && patch.transportType === 'stdio') return true;
  if (patch.url !== undefined && patch.url !== existing.url) return true;
  return false;
}

const INVALID_URL_ERROR = 'MCP server URL must be an absolute HTTP or HTTPS URL.';
const OAUTH_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const oauthLoginControllers = new Map<string, AbortController>();
const cliLogins = new Map<string, AbortController>();

function cancelMcpOAuthLogin(id: string): void {
  oauthLoginControllers.get(id)?.abort();
}

export function cancelAllMcpOAuthLogins(): void {
  for (const controller of oauthLoginControllers.values()) controller.abort();
  for (const controller of cliLogins.values()) controller.abort();
}

// Migrate the retired test gateway and clear credentials when switching LobsterAI environments.
export function syncPkulawEnvironment(runtime: McpRuntime, oauth: McpOAuthManager, environmentChanged = false): void {
  const store = runtime.getStore();
  for (const server of store.listServers()) {
    if (server.registryId !== McpManagedProvider.Pkulaw || (!environmentChanged && server.url === PKULAW_RESOURCE)) continue;
    cancelMcpOAuthLogin(server.id);
    oauth.deleteToken(server.id);
    if (server.url !== PKULAW_RESOURCE) store.updateServer(server.id, { url: PKULAW_RESOURCE });
  }
}

// Keep Tongdaxin's MCP endpoint aligned with testMode and drop cross-environment tokens.
export function syncTdxEnvironment(runtime: McpRuntime, oauth: McpOAuthManager, environmentChanged = false): void {
  const expectedUrl = getTdxResourceUrl();
  const store = runtime.getStore();
  for (const server of store.listServers()) {
    if (server.registryId !== McpManagedProvider.Tdx || (!environmentChanged && server.url === expectedUrl)) continue;
    cancelMcpOAuthLogin(server.id);
    oauth.deleteToken(server.id);
    if (server.url !== expectedUrl) store.updateServer(server.id, { url: expectedUrl });
  }
}

async function openAuthorizationUrl(url: string): Promise<void> {
  const protocol = new URL(url).protocol;
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new Error(`Refusing to open ${protocol} URL`);
  }
  await shell.openExternal(url);
}

function fetchText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 10000 }, res => {
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        res.resume();
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => resolve(body));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

const MCP_SYNC_AWAIT_TIMEOUT_MS = 5_000;

/**
 * Serialize MCP config sync calls so rapid create/update/delete/toggle actions
 * never race and overwrite DSH with stale state. Each returned promise settles
 * cleanly without unhandled rejections and caps UI wait time.
 */
export function createSerializedMcpConfigSync(
  syncDshConfig: McpHandlerDeps['syncDshConfig'],
  awaitTimeoutMs = MCP_SYNC_AWAIT_TIMEOUT_MS,
): (reason: string, requireSuccess?: boolean, waitForMcpServerId?: string) => Promise<void> {
  let tail: Promise<void> = Promise.resolve();
  return async (reason: string, requireSuccess = false, waitForMcpServerId?: string): Promise<void> => {
    const run = tail.then(async () => {
      try {
        const result = await syncDshConfig({ reason, ...(waitForMcpServerId ? { waitForMcpServerId } : {}) });
        if (result && result.success === false) {
          if (requireSuccess) throw new Error('Could not sync connector to DSH');
          console.warn(`[MCP] config sync reported failure (reason=${reason})`);
        }
      } catch (err) {
        if (requireSuccess) throw err;
        console.error(`[MCP] config sync error (reason=${reason}):`, err);
      }
    });
    tail = run.catch(() => {});
    if (requireSuccess) return run;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        run,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, awaitTimeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

const sessionFetch: FetchLike = (url, init) =>
  session.defaultSession.fetch(url instanceof URL ? url.href : url, init);

function normalizeMcpServerInput(data: Partial<McpServerFormData>): Partial<McpServerFormData> {
  if (
    (data.transportType === 'sse' || data.transportType === 'http')
    && data.url !== undefined
  ) {
    const normalized = normalizeMcpServerUrlInput(data.url);
    if (!normalized.ok) {
      throw new Error(INVALID_URL_ERROR);
    }
    const url = data.registryId === McpManagedProvider.Pkulaw
      ? PKULAW_RESOURCE
      : data.registryId === McpManagedProvider.Tdx
        ? getTdxResourceUrl()
        : normalized.url;
    return { ...data, url };
  }
  return data;
}

/**
 * Run a browser-based OAuth 2.1 PKCE login flow via an ephemeral loopback HTTP
 * callback listener and exchange the authorization code through `McpOAuthManager`.
 */
interface NativeLoginOptions {
  oauthManager: McpOAuthManager;
  serverId: string;
  serverUrl: string;
  signal: AbortSignal;
  openExternal?: (url: string) => Promise<void>;
  timeoutMs?: number;
  metadata?: McpOAuthMetadata;
}

export async function runNativeMcpOAuthLogin(options: NativeLoginOptions): Promise<void> {
  const token = await requestNativeMcpOAuthToken(options);
  options.signal.throwIfAborted();
  options.oauthManager.saveToken(token);
}

async function requestNativeMcpOAuthToken(options: NativeLoginOptions) {
  const { oauthManager, serverId, serverUrl } = options;
  const openExternal = options.openExternal ?? openAuthorizationUrl;
  const timeoutMs = options.timeoutMs ?? OAUTH_LOGIN_TIMEOUT_MS;

  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]);
  signal.throwIfAborted();
  const receivedPage = new URL(serverUrl).origin === 'https://mcp.notion.com'
    ? await renderNotionOAuthCallbackPage()
    : '<html><body><h3>Authorization complete. You may close this tab and return to LobsterAI.</h3></body></html>';
  let expectedState: string | undefined;
  let resolveCallback!: (params: { code: string; state: string }) => void;
  let rejectCallback!: (error: Error) => void;
  const callbackPromise = new Promise<{ code: string; state: string }>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  // The listener can be cancelled while discovery or registration is still pending.
  void callbackPromise.catch(() => {});
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/oauth/callback') {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const errParam = reqUrl.searchParams.get('error');
    const code = reqUrl.searchParams.get('code');
    const state = reqUrl.searchParams.get('state');
    if (!expectedState || state !== expectedState) {
      res.writeHead(400);
      res.end('Invalid authorization state');
      return;
    }
    if (errParam) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><h3>Authorization failed. You may close this tab.</h3></body></html>');
      rejectCallback(new Error(reqUrl.searchParams.get('error_description') || errParam));
      return;
    }
    if (!code || !state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><h3>Missing authorization code or state.</h3></body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(receivedPage);
    resolveCallback({ code, state });
  });

  const { port } = await listenOnLoopback(server, '127.0.0.1');
  const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;

  const onAbort = () => {
    rejectCallback(new Error(options.signal.aborted ? 'CANCELLED' : 'TIMEOUT'));
  };
  if (signal.aborted) {
    server.close();
    throw new Error('CANCELLED');
  }
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    const metadata = options.metadata ?? await oauthManager.discoverMetadata(serverUrl, signal);
    if (signal.aborted) throw new Error('CANCELLED');

    let clientCredentials: McpOAuthClientCredentials = { clientId: DEFAULT_MCP_OAUTH_CLIENT_ID };
    if (metadata.registrationEndpoint) {
      clientCredentials = await oauthManager.registerDynamicClient({
        registrationEndpoint: metadata.registrationEndpoint,
        signal,
        redirectUri,
        scope: metadata.defaultScope,
      });
      if (signal.aborted) throw new Error('CANCELLED');
    }

    const pkce = oauthManager.beginPkceFlow({
      serverId,
      metadata,
      redirectUri,
      clientId: clientCredentials.clientId,
      clientSecret: clientCredentials.clientSecret,
      tokenEndpointAuthMethod: clientCredentials.tokenEndpointAuthMethod,
      scope: metadata.defaultScope,
      resource: metadata.resource,
    });
    expectedState = pkce.state;
    await openExternal(pkce.authorizationUrl);
    const { code, state } = await callbackPromise;
    return await oauthManager.exchangePkceCode(state, code, signal);
  } finally {
    if (expectedState) oauthManager.discardPkceFlow(expectedState);
    signal.removeEventListener('abort', onAbort);
    server.close();
  }
}

export function registerMcpHandlers(deps: McpHandlerDeps): void {
  const {
    getMcpRuntime,
    getMcpMarketplaceUrl,
    fetchMarketplaceText = fetchText,
    syncDshConfig,
    getMcpOAuthManager,
  } = deps;
  const syncMcpConfig = createSerializedMcpConfigSync(syncDshConfig);

  if (deps.mail && deps.getMainWindow) registerNeteaseMailHandlers(deps.getMainWindow, new NeteaseMailIntegration(deps.mail));
  const clearOAuthCredentials = async (server: McpServerRecord): Promise<void> => {
    if (server.registryId === NeteaseMail.RegistryId && deps.mail) await deps.mail.clearCredentials();
    cancelMcpOAuthLogin(server.id);
    getMcpOAuthManager()?.deleteToken(server.id);
  };

  const recovery = deps.wecomRecovery;
  ipcMain.handle(McpIpcChannel.WecomRecovery, () => {
    const state = recovery?.snapshot();
    return {
      expired: state?.expired ?? false,
      tasks: state?.tasks.filter(task => deps.canViewSession?.(task.sessionId)) ?? [],
    };
  });
  ipcMain.handle(McpIpcChannel.CancelCli, (_, id: string) => cliLogins.get(id)?.abort());
  ipcMain.handle(McpIpcChannel.CliAccountConnected, (_, id: string) =>
    isCliConnectorId(id) && !(id === WECOM_CONNECTOR_ID && recovery?.snapshot().expired) && cliAccountConnected(id));
  ipcMain.handle(McpIpcChannel.ConnectCli, async (event, id: string, restartInstall?: boolean) => {
    if (!isCliConnectorId(id) || id === 'baidu-drive') throw new Error('Unknown CLI connector');
    const scope = recovery?.scope();
    const authSession = deps.getAuthSessionKey?.();
    const needsScan = id === WECOM_CONNECTOR_ID && (restartInstall === true || recovery?.snapshot().expired === true);
    const previous = cliLogins.get(id);
    if (previous && !previous.signal.aborted) throw new Error('授权正在进行中');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    event.sender.once('destroyed', cancel);
    cliLogins.set(id, controller);
    try {
      await connectCliAccount(id, AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]), stage => {
        if (!event.sender.isDestroyed()) event.sender.send(McpIpcChannel.CliConnectProgress, { id, stage });
      }, needsScan);
      controller.signal.throwIfAborted();
      if (needsScan) {
        if (recovery?.scope() !== scope || deps.getAuthSessionKey?.() !== authSession) throw new Error(t('authAccountChanged'));
        recovery?.verified();
      }
    } finally {
      event.sender.removeListener('destroyed', cancel);
      if (cliLogins.get(id) === controller) cliLogins.delete(id);
    }
  });

  const getToolStatus = (id: string) => deps.getToolStatus?.(id) ?? McpToolStatus.Unavailable;
  ipcMain.handle(McpIpcChannel.ToolStatus, (_, id: string) => getToolStatus(id));
  ipcMain.handle(McpIpcChannel.ToolsReady, async (_, id: string) => await getToolStatus(id) === McpToolStatus.Ready);

  // Only one interactive authorization may be in flight for the main window.
  let teamLogin: { id: string; controller: AbortController } | undefined;
  ipcMain.handle(McpIpcChannel.TeamCancel, (event, id: string) => {
    if (event.sender && event.sender === deps.getMainWindow?.()?.webContents && teamLogin && teamLogin.id === id) {
      teamLogin.controller.abort();
    }
  });
  ipcMain.handle(McpIpcChannel.Team, async (event, request: TeamMcpRequest) => {
    const { teamConnectors, refreshTeam } = deps;
    const denied = { success: false, reason: 'changed' };
    if (!teamConnectors || !refreshTeam || deps.isAuthGateBlocked?.()
      || !event.sender || event.sender !== deps.getMainWindow?.()?.webContents) return denied;
    const account = deps.getAuthSessionKey?.();
    const login = request?.enabled === true && request.connector?.id
      ? { id: request.connector.id, controller: new AbortController() } : undefined;
    const cancel = () => login?.controller.abort();
    if (login) {
      if (teamLogin) return { success: false, reason: 'busy' };
      teamLogin = login;
      event.sender.once('destroyed', cancel);
    }
    const current = () => !login?.controller.signal.aborted && !deps.isAuthGateBlocked?.() && deps.getAuthSessionKey?.() === account
      && event.sender === deps.getMainWindow?.()?.webContents;
    try {
      if (request?.enabled === true && (!(await refreshTeam()).success || !current())) return denied;
      const started = Date.now();
      const result = await teamConnectors.change(request, refreshTeam, async (server, signal) => {
        const url = server.url;
        if (!url) throw new Error('Missing team endpoint');
        let headers = server.headers;
        if (server.oauthEnabled) {
          const oauthManager = getMcpOAuthManager();
          if (!oauthManager) throw new Error('OAuth unavailable');
          await runNativeMcpOAuthLogin({ oauthManager, serverId: server.id, serverUrl: url, signal });
          headers = await oauthManager.resolveAuthorizationHeaders(server.id) ?? undefined;
          if (!headers) throw new Error('OAuth unavailable');
        }
        signal.throwIfAborted();
        const tools = await discoverMcpTools({
          name: server.name, url, headers, transportType: server.transportType === 'sse' ? 'sse' : 'http',
        }, {
          timeoutMs: McpToolDiscoveryTimeoutMs.Remote,
          fetch: (input, init) => {
            // Legacy SSE servers may advertise a different POST endpoint.
            const target = new URL(input instanceof Request ? input.url : input, url);
            if (target.origin !== new URL(url).origin) throw new Error('Unexpected MCP origin');
            return sessionFetch(input, {
              ...init, credentials: 'omit', redirect: 'error',
              signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
            });
          },
          clientVersion: app.getVersion(),
        });
        return tools.length;
      }, login?.controller.signal);
      const action = request?.enabled === null ? 'remove' : request?.enabled ? 'enable' : 'disable';
      console.log(`[TeamMcp] Action=${action} result=${result.reason ?? 'ok'} ms=${Date.now() - started}`);
      return result;
    } catch {
      console.warn('[TeamMcp] Installation IPC failed');
      return { success: false, reason: 'sync' };
    } finally {
      if (login) {
        event.sender.removeListener('destroyed', cancel);
        if (teamLogin === login) teamLogin = undefined;
      }
    }
  });

  ipcMain.handle(McpIpcChannel.List, () => {
    try {
      const servers = getMcpRuntime().getDisplayServers();
      return { success: true, servers };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list MCP servers',
      };
    }
  });

  ipcMain.handle(
    McpIpcChannel.Create,
    async (
      _event,
      data: {
        name: string;
        description: string;
        transportType: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
        auth?: McpServerFormData['auth'];
        tokenValues?: Record<string, string>;
        toolFilter?: McpServerFormData['toolFilter'];
        supportsParallelToolCalls?: boolean;
        requestTimeoutMs?: number;
        connectionTimeoutMs?: number;
      },
    ) => {
      try {
        if (deps.isAuthGateBlocked?.()) return createAuthRequiredIpcError();
        const mcpRuntime = getMcpRuntime();
        const normalizedData = normalizeMcpServerInput(data as McpServerFormData) as McpServerFormData;
        // Multiple renderer windows may request the same marketplace installation.
        const store = mcpRuntime.getStore();
        if (marketplaceOAuthProvider(normalizedData.registryId)
          && store.listServers().some(server => server.registryId === normalizedData.registryId)) {
          return { success: true, servers: mcpRuntime.getDisplayServers() };
        }
        const server = store.createServer(normalizedData);
        if (server.enabled) {
          mcpRuntime.ensureLaunchResolution(server.id, 'mcp-server-created');
        }
        await syncMcpConfig('mcp-server-created');
        return { success: true, servers: mcpRuntime.getDisplayServers() };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to create MCP server',
        };
      }
    },
  );

  ipcMain.handle(
    McpIpcChannel.Update,
    async (
      _event,
      id: string,
      data: {
        name?: string;
        description?: string;
        transportType?: string;
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        url?: string;
        headers?: Record<string, string>;
        auth?: McpServerFormData['auth'];
        tokenValues?: Record<string, string>;
        toolFilter?: McpServerFormData['toolFilter'];
        supportsParallelToolCalls?: boolean;
        requestTimeoutMs?: number;
        connectionTimeoutMs?: number;
      },
    ) => {
      try {
        if (deps.isAuthGateBlocked?.()) return createAuthRequiredIpcError();
        const mcpRuntime = getMcpRuntime();
        const normalizedData = normalizeMcpServerInput(data as Partial<McpServerFormData>);
        const existing = mcpRuntime.getStore().getServer(id);
        if (isOAuthRemoteServer(existing) && isMcpOAuthIdentityRemoved(existing, normalizedData)) {
          await clearOAuthCredentials(existing);
        }
        const server = mcpRuntime.getStore().updateServer(id, normalizedData);
        if (server?.enabled) {
          mcpRuntime.ensureLaunchResolution(server.id, 'mcp-server-updated');
        }
        await syncMcpConfig('mcp-server-updated');
        return { success: true, servers: mcpRuntime.getDisplayServers() };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update MCP server',
        };
      }
    },
  );

  ipcMain.handle(McpIpcChannel.Delete, async (_event, id: string) => {
    if (deps.isAuthGateBlocked?.()) return createAuthRequiredIpcError();
    try {
      const mcpRuntime = getMcpRuntime();
      const existing = mcpRuntime.getStore().getServer(id);
      if (isOAuthRemoteServer(existing)) await clearOAuthCredentials(existing);
      mcpRuntime.getStore().deleteServer(id);
      await syncMcpConfig('mcp-server-deleted');
      return { success: true, servers: mcpRuntime.getDisplayServers() };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete MCP server',
      };
    }
  });

  ipcMain.handle(McpIpcChannel.DeleteByRegistryId, async (_event, registryId: string) => {
    if (deps.isAuthGateBlocked?.()) return createAuthRequiredIpcError();
    try {
      const normalizedRegistryId = registryId.trim();
      if (normalizedRegistryId === McpManagedProvider.Qichacha) cancelMcpOAuthLogin(normalizedRegistryId);
      if (!normalizedRegistryId) {
        throw new Error('MCP registry id is required');
      }
      const mcpRuntime = getMcpRuntime();
      const store = mcpRuntime.getStore();
      const matchingServers = store
        .listServers()
        .filter(server => server.registryId === normalizedRegistryId);
      for (const server of matchingServers) {
        if (isOAuthRemoteServer(server)) await clearOAuthCredentials(server);
        store.deleteServer(server.id);
      }
      await syncMcpConfig('mcp-registry-deleted');
      return { success: true, servers: mcpRuntime.getDisplayServers() };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete MCP registry servers',
      };
    }
  });

  ipcMain.handle(McpIpcChannel.SetEnabled, async (_event, options: { id: string; enabled: boolean }) => {
    if (deps.isAuthGateBlocked?.()) return createAuthRequiredIpcError();
    try {
      const mcpRuntime = getMcpRuntime();
      mcpRuntime.getStore().setEnabled(options.id, options.enabled);
      if (options.enabled) {
        mcpRuntime.ensureLaunchResolution(options.id, 'mcp-server-enabled');
      } else {
        cancelMcpOAuthLogin(options.id);
        if (mcpRuntime.getStore().getServer(options.id)?.registryId === NeteaseMail.RegistryId) deps.mail?.invalidateConfirmations();
      }
      await syncMcpConfig('mcp-server-toggled');
      return { success: true, servers: mcpRuntime.getDisplayServers() };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update MCP server',
      };
    }
  });

  ipcMain.handle(
    McpIpcChannel.SetEnabledByRegistryId,
    async (_event, options: { registryId: string; enabled: boolean }) => {
      if (deps.isAuthGateBlocked?.()) return createAuthRequiredIpcError();
      try {
        const normalizedRegistryId = options.registryId.trim();
        if (!options.enabled && normalizedRegistryId === McpManagedProvider.Qichacha) cancelMcpOAuthLogin(normalizedRegistryId);
        if (!normalizedRegistryId) {
          throw new Error('MCP registry id is required');
        }
        const mcpRuntime = getMcpRuntime();
        const store = mcpRuntime.getStore();
        const matchingServers = store
          .listServers()
          .filter(server => server.registryId === normalizedRegistryId);
        for (const server of matchingServers) {
          store.setEnabled(server.id, options.enabled);
          if (options.enabled) {
            mcpRuntime.ensureLaunchResolution(server.id, 'mcp-registry-enabled');
          } else {
            cancelMcpOAuthLogin(server.id);
            if (normalizedRegistryId === NeteaseMail.RegistryId) deps.mail?.invalidateConfirmations();
          }
        }
        await syncMcpConfig('mcp-registry-toggled');
        return { success: true, servers: mcpRuntime.getDisplayServers() };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update MCP registry servers',
        };
      }
    },
  );

  ipcMain.handle(McpIpcChannel.RetryLaunchResolution, async (_event, id: string) => {
    try {
      const mcpRuntime = getMcpRuntime();
      await mcpRuntime.getLaunchResolverManager().retry(id);
      await syncMcpConfig('mcp-launch-manual-retry');
      return { success: true, servers: mcpRuntime.getDisplayServers() };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to retry MCP launch resolution',
      };
    }
  });

  ipcMain.handle(
    McpIpcChannel.ListTools,
    async (_event, rawRequest: unknown): Promise<McpToolDiscoveryResult> => {
      const request = normalizeMcpToolDiscoveryRequest(rawRequest);
      if (typeof request === 'string') {
        return { success: false, code: McpToolDiscoveryErrorCode.InvalidRequest, error: request };
      }
      const startedAt = Date.now();
      const timeoutMs = request.transportType === 'stdio'
        ? McpToolDiscoveryTimeoutMs.Stdio
        : McpToolDiscoveryTimeoutMs.Remote;
      try {
        const launch = await getMcpRuntime().resolveToolDiscoveryLaunch(request);
        if (launch.transportType !== 'stdio' && request.serverId) {
          const saved = getMcpRuntime().getStore().getServer(request.serverId);
          if (isOAuthRemoteServer(saved) && saved.registryId !== NeteaseMail.RegistryId) {
            const authHeaders = await getMcpOAuthManager()
              ?.resolveAuthorizationHeaders(saved.id)
              .catch((): null => null);
            if (authHeaders) {
              const mergedHeaders: Record<string, string> = { ...(launch.headers ?? {}) };
              for (const key of Object.keys(mergedHeaders)) {
                if (key.toLowerCase() === 'authorization') {
                  delete mergedHeaders[key];
                }
              }
              launch.headers = { ...mergedHeaders, ...authHeaders };
            }
          }
        }
        const tools = await discoverMcpTools(launch, {
          timeoutMs,
          fetch: sessionFetch,
          clientVersion: app.getVersion(),
        });
        const durationMs = Date.now() - startedAt;
        console.log(`[MCP] listed ${tools.length} tool(s) from "${request.name}" (${request.transportType}) in ${durationMs}ms`);
        return { success: true, tools, durationMs };
      } catch (error) {
        const failure = error instanceof McpToolDiscoveryError
          ? error
          : new McpToolDiscoveryError(
            McpToolDiscoveryErrorCode.Failed,
            error instanceof Error ? error.message : String(error),
          );
        console.warn(
          `[MCP] tool discovery failed for "${request.name}" (${request.transportType}, ${failure.code}) after ${Date.now() - startedAt}ms: ${failure.message.split('\n')[0].slice(0, 300)}`,
        );
        return {
          success: false,
          code: failure.code,
          error: failure.message,
          ...(failure.timeoutMs ? { timeoutMs: failure.timeoutMs } : {}),
        };
      }
    },
  );

  ipcMain.handle(McpIpcChannel.ConnectQichacha, async (event) => {
    if (deps.isAuthGateBlocked?.()) return createAuthRequiredIpcError();
    const oauthManager = getMcpOAuthManager();
    if (!oauthManager) return { success: false, error: 'MCP OAuth is unavailable' };
    const id = McpManagedProvider.Qichacha;
    if (oauthLoginControllers.has(id)) return { success: false, error: 'Sign-in is already in progress' };
    const controller = new AbortController();
    const cancel = () => controller.abort();
    oauthLoginControllers.set(id, controller);
    event.sender.once('destroyed', cancel);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(OAUTH_LOGIN_TIMEOUT_MS)]);
    try {
      const runtime = getMcpRuntime();
      await authorizeQichachaBundle(deps.getMainWindow?.(), runtime.getStore(), oauthManager, signal);
      const syncSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      try {
        await untilAborted(syncMcpConfig('qichacha-mcp-connected', true), syncSignal);
      } catch (error) {
        if (signal.aborted) throw error;
        console.warn('[QichachaMCP] Saved grant but runtime configuration sync did not complete');
        return { success: false, error: t('mcpQichachaSyncFailed') };
      }
      return { success: true, servers: runtime.getDisplayServers() };
    } catch (error) {
      console.warn('[QichachaMCP] Connection ended before completion', signal.aborted ? 'aborted' : 'failed');
      const reason = signal.aborted ? signal.reason : error;
      const message = reason instanceof Error && reason.name === 'TimeoutError' ? t('mcpQichachaTimeout')
        : reason instanceof Error ? reason.message : t('mcpQichachaPageFailed');
      return { success: false, error: message };
    } finally {
      event.sender.removeListener('destroyed', cancel);
      oauthLoginControllers.delete(id);
    }
  });

  ipcMain.handle(McpIpcChannel.OAuthLogin, async (_event, id: string): Promise<McpOAuthActionResult> => {
    const server = getMcpRuntime().getStore().getServer(id);
    if (!isOAuthRemoteServer(server) || server.registryId === NeteaseMail.RegistryId) {
      return { success: false, code: McpOAuthErrorCode.NotOAuthServer, error: 'This MCP server does not use OAuth.' };
    }
    if (!server.enabled) {
      return { success: false, code: McpOAuthErrorCode.Failed, error: 'Enable the MCP server before signing in.' };
    }
    if (!server.url) {
      return { success: false, code: McpOAuthErrorCode.Failed, error: INVALID_URL_ERROR };
    }
    const oauthManager = getMcpOAuthManager();
    if (!oauthManager) {
      return { success: false, code: McpOAuthErrorCode.RuntimeUnavailable, error: 'MCP OAuth manager is not initialized.' };
    }
    if (oauthLoginControllers.has(id)) {
      return {
        success: false,
        code: McpOAuthErrorCode.AlreadyInProgress,
        error: 'Sign-in is already in progress for this server.',
      };
    }
    const controller = new AbortController();
    oauthLoginControllers.set(id, controller);
    try {
      const provider = marketplaceOAuthProvider(server.registryId);
      if (provider) {
        if (server.url !== provider.resource) throw new Error('Invalid marketplace MCP endpoint');
        const sessionKey = deps.getAuthSessionKey?.();
        const getAccessToken = () => sessionKey && deps.getAuthSessionKey?.() === sessionKey
          ? deps.getAuthTokens?.()?.accessToken : undefined;
        if (!getAccessToken()) throw new Error(`请先登录 LobsterAI，再连接${provider.name}`);
        await runMarketplaceLogin({
          provider,
          oauthManager, serverId: id, getAccessToken, signal: controller.signal, openExternal: openAuthorizationUrl,
          fetch: sessionFetch,
        });
        try {
          if (!getAccessToken() || controller.signal.aborted) throw new Error('CANCELLED');
          await syncMcpConfig('mcp-oauth-authorized', true, provider.id === McpManagedProvider.Pkulaw ? id : undefined);
          if (!getAccessToken() || controller.signal.aborted) throw new Error('CANCELLED');
        } catch (error) {
          oauthManager.deleteToken(id);
          await syncMcpConfig('mcp-oauth-sync-failed');
          throw error;
        }
      } else {
        await runNativeMcpOAuthLogin({
          oauthManager, serverId: id, serverUrl: server.url, signal: controller.signal,
        });
        await syncMcpConfig('mcp-oauth-authorized');
      }
      return { success: true, state: McpOAuthState.Authorized };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (controller.signal.aborted || msg === 'CANCELLED') {
        return { success: false, code: McpOAuthErrorCode.Cancelled, error: 'Sign-in cancelled.' };
      }
      if (msg === 'TIMEOUT') {
        return { success: false, code: McpOAuthErrorCode.Timeout, error: 'OAuth sign-in timed out.' };
      }
      console.warn('[MCP] OAuth sign-in failed:', msg);
      return { success: false, code: McpOAuthErrorCode.Failed, error: msg };
    } finally {
      oauthLoginControllers.delete(id);
    }
  });

  ipcMain.handle(McpIpcChannel.ManageGitHubRepositories, async (_event, id: string): Promise<void> => {
    const server = getMcpRuntime().getStore().getServer(id);
    const slug = getMcpOAuthManager()?.getToken(id)?.githubAppSlug;
    if (server?.registryId !== 'connector-github' || !slug) throw new Error('请先连接 GitHub App');
    await openAuthorizationUrl(gitHubInstallationUrl(slug));
  });

  ipcMain.handle(McpIpcChannel.OAuthCancel, (_event, id: string): boolean => {
    const controller = oauthLoginControllers.get(id);
    if (!controller) return false;
    controller.abort();
    return true;
  });

  ipcMain.handle(McpIpcChannel.OAuthLogout, async (_event, id: string): Promise<McpOAuthActionResult> => {
    const server = getMcpRuntime().getStore().getServer(id);
    if (!isOAuthRemoteServer(server) || server.registryId === NeteaseMail.RegistryId) {
      return { success: false, code: McpOAuthErrorCode.NotOAuthServer, error: 'This MCP server does not use OAuth.' };
    }
    const oauthManager = getMcpOAuthManager();
    if (!oauthManager) {
      return { success: false, code: McpOAuthErrorCode.RuntimeUnavailable, error: 'MCP OAuth manager is not initialized.' };
    }
    cancelMcpOAuthLogin(server.id);
    oauthManager.deleteToken(server.id);
    await syncMcpConfig('mcp-oauth-logout');
    return { success: true, state: McpOAuthState.RequiresAuthorization };
  });

  ipcMain.handle(McpIpcChannel.OAuthStatus, async (): Promise<McpOAuthStatusResult> => {
    const servers = getMcpRuntime().getStore().listServers().filter(server => isOAuthRemoteServer(server) && server.registryId !== NeteaseMail.RegistryId);
    if (servers.length === 0) return { success: true, states: {} };
    const oauthManager = getMcpOAuthManager();
    const states: Record<string, McpOAuthState> = {};
    let refreshedAny = false;
    for (const server of servers) {
      if (!server.enabled || !oauthManager) {
        states[server.id] = McpOAuthState.Unknown;
        continue;
      }
      const status = await oauthManager.checkAuthorizationStatus(server.id);
      if (status.refreshed) refreshedAny = true;
      states[server.id] = status.authorized
        ? McpOAuthState.Authorized
        : McpOAuthState.RequiresAuthorization;
    }
    if (refreshedAny) {
      await syncMcpConfig('mcp-oauth-refreshed');
    }
    return { success: true, states };
  });

  ipcMain.handle(McpIpcChannel.FetchMarketplace, async () => {
    const localCatalogPath = app.isPackaged ? '' : process.env.LOBSTERAI_MCP_MARKETPLACE_FILE?.trim();
    if (localCatalogPath) {
      try {
        const marketplace = JSON.parse(await fs.promises.readFile(localCatalogPath, 'utf8'));
        console.log('[MCP] using local marketplace catalog from LOBSTERAI_MCP_MARKETPLACE_FILE');
        return { success: true, data: marketplace, source: McpMarketplaceSource.LocalFile };
      } catch (error) {
        console.error('[MCP] failed to read LOBSTERAI_MCP_MARKETPLACE_FILE:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to read local marketplace' };
      }
    }
    const url = getMcpMarketplaceUrl();
    console.log(`[MCP] fetching marketplace from: ${url}`);
    try {
      const data = await fetchMarketplaceText(url);
      const json = JSON.parse(data);
      const value = json?.data?.value;
      if (!value) {
        return { success: false, error: 'Invalid response: missing data.value' };
      }
      const marketplace = typeof value === 'string' ? JSON.parse(value) : value;
      return { success: true, data: marketplace, source: McpMarketplaceSource.Remote };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch marketplace',
      };
    }
  });
}
