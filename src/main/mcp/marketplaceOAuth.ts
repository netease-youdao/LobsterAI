import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  getTdxMcpUrl,
  McpManagedProvider,
  TDX_MCP_PROD_URL,
  TDX_MCP_TEST_URL,
} from '../../shared/mcp/constants';
import { getServerApiBaseUrl, isTestModeEnabled } from '../libs/endpoints';
import type { McpOAuthClientCredentials, McpOAuthManager } from './mcpOAuthManager';

export const TDX_TEST_RESOURCE = TDX_MCP_TEST_URL;
export const TDX_PROD_RESOURCE = TDX_MCP_PROD_URL;
export const TDX_RESOURCE = TDX_PROD_RESOURCE;
export const GITHUB_RESOURCE = 'https://api.githubcopilot.com/mcp/';
export const PKULAW_RESOURCE = 'https://apim-gateway.pkulaw.com/mcp-law-agg/1.0.0/mcp';
const GITHUB_AUTHORIZE = 'https://github.com/login/oauth/authorize';
const TDX_AUTH_ORIGIN = 'https://auth.tdx.com.cn';
const TDX_DEFAULT_SCOPE = 'mcp.read';

export function getTdxResourceUrl(testMode = isTestModeEnabled()): string {
  return getTdxMcpUrl(testMode);
}

export interface MarketplaceOAuthProvider {
  id: 'tdx' | 'github' | typeof McpManagedProvider.Pkulaw;
  name: string;
  resource: string;
}

export function marketplaceOAuthProvider(registryId?: string): MarketplaceOAuthProvider | undefined {
  switch (registryId) {
    case McpManagedProvider.Tdx:
      return { id: McpManagedProvider.Tdx, name: '通达信', resource: getTdxResourceUrl() };
    case 'connector-github':
      return { id: 'github', name: 'GitHub', resource: GITHUB_RESOURCE };
    case McpManagedProvider.Pkulaw:
      return { id: McpManagedProvider.Pkulaw, name: '北大法宝', resource: PKULAW_RESOURCE };
    default:
      return undefined;
  }
}

interface MarketplaceSession {
  state: string;
  claimToken: string;
  redirectUri: string;
  clientId: string;
  authorizationEndpoint: string;
  appSlug?: string;
  tokenEndpoint?: string;
}

interface ClaimResult {
  status: string;
  code?: string;
  accessToken?: string;
  expiresIn?: number | null;
}

interface LoginOptions {
  provider: MarketplaceOAuthProvider;
  oauthManager: McpOAuthManager;
  serverId: string;
  getAccessToken: () => string | undefined;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  openExternal: (url: string) => Promise<void>;
  signal: AbortSignal;
}

export async function runMarketplaceLogin(options: LoginOptions): Promise<void> {
  const { oauthManager, serverId, getAccessToken, openExternal } = options;
  const { id: provider, name } = options.provider;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(300_000)]);
  const sessionsUrl = getServerApiBaseUrl() + `/api/connectors/${provider}/oauth/sessions`;

  async function post<T>(suffix: string, body: object, requestSignal: AbortSignal): Promise<T> {
    const accessToken = getAccessToken();
    if (!accessToken) throw new Error('CANCELLED');
    const response = await options.fetch(sessionsUrl + suffix, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      signal: requestSignal,
    });
    if (!response.ok) throw new Error('LobsterAI OAuth session: HTTP ' + response.status);
    const result = await response.json();
    if (result?.code !== 0 || !result.data) throw new Error(result?.message || 'OAuth session unavailable');
    return result.data as T;
  }

  const github = provider === 'github';
  const session = await post<MarketplaceSession>(github ? '?githubApp=true' : '', {}, signal);
  const claim = { state: session.state, claimToken: session.claimToken };
  try {
    const githubFlow = github ? beginGitHubLogin(session) : undefined;
    const url = githubFlow?.url ?? (provider === McpManagedProvider.Pkulaw
      ? beginPkulawLogin(options, session)
      : await beginTdxLogin(options, session, signal));
    signal.throwIfAborted();
    await openExternal(url);
    for (;;) {
      const result = await post<ClaimResult>('/claim', {
        ...claim, codeVerifier: githubFlow?.verifier,
      }, signal);
      if (result.status === 'received') {
        signal.throwIfAborted();
        if (!getAccessToken()) throw new Error('CANCELLED');
        if (githubFlow) {
          if (!result.accessToken) throw new Error('GitHub 授权未完成，请重新连接');
          const now = Date.now();
          oauthManager.saveToken({
            serverId,
            resource: GITHUB_RESOURCE,
            githubAppSlug: githubFlow.appSlug,
            accessToken: result.accessToken,
            tokenType: 'Bearer',
            expiresAtMs: result.expiresIn == null ? undefined : now + result.expiresIn * 1000,
            updatedAt: now,
          });
        } else {
          if (!result.code) throw new Error(`${name}授权未完成，请重新连接`);
          await oauthManager.completePkceFlow(session.state, result.code, signal);
        }
        return;
      }
      if (result.status === 'denied') throw new Error(`${name}授权未完成，请重新连接`);
      if (result.status !== 'pending') throw new Error('TIMEOUT');
      await delay(1500, undefined, { signal });
    }
  } catch (error) {
    if (options.signal.aborted) throw new Error('CANCELLED');
    if (signal.aborted && error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new Error('TIMEOUT');
    }
    throw error;
  } finally {
    if (!github) oauthManager.discardPkceFlow(session.state);
    void post('/cancel', claim, AbortSignal.timeout(3000)).catch(() => {
      // An unreachable relay also expires the session in Redis.
    });
  }
}

export function gitHubInstallationUrl(slug: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error('GitHub App 标识无效');
  return `https://github.com/apps/${slug}/installations/new`;
}

function beginGitHubLogin(session: MarketplaceSession) {
  if (!session.appSlug) {
    throw new Error('服务端尚未启用 GitHub App，请联系管理员');
  }
  if (session.authorizationEndpoint !== GITHUB_AUTHORIZE || !session.clientId) {
    throw new Error('GitHub 连接器授权配置无效');
  }
  const verifier = randomBytes(32).toString('base64url');
  const url = new URL(GITHUB_AUTHORIZE);
  url.search = new URLSearchParams({
    client_id: session.clientId, redirect_uri: session.redirectUri, state: session.state,
    response_type: 'code', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString();
  return { url: url.href, verifier, appSlug: session.appSlug };
}

function beginPkulawLogin(options: LoginOptions, session: MarketplaceSession): string {
  const issuer = 'https://cas.pkulaw.com/auth/realms/fabao/protocol/openid-connect';
  if (!session.clientId || session.authorizationEndpoint !== issuer + '/auth' || session.tokenEndpoint !== issuer + '/token') {
    throw new Error('北大法宝授权端点与当前环境不符，请检查服务端配置');
  }
  return options.oauthManager.beginPkceFlow({
    serverId: options.serverId,
    state: session.state,
    clientId: session.clientId,
    redirectUri: session.redirectUri,
    resource: PKULAW_RESOURCE,
    scope: 'openid wso2-role pkulaw-extensions',
    tokenEndpointAuthMethod: 'none',
    metadata: { authorizationEndpoint: session.authorizationEndpoint, tokenEndpoint: session.tokenEndpoint },
  }).authorizationUrl;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function assertTdxAuthUrl(raw: string | undefined, label: string): URL {
  if (!raw) throw new Error(`Invalid Tongdaxin ${label}`);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid Tongdaxin ${label}`);
  }
  if (parsed.origin !== TDX_AUTH_ORIGIN || parsed.username || parsed.password) {
    throw new Error(`Invalid Tongdaxin ${label}`);
  }
  return parsed;
}

async function beginTdxLogin(options: LoginOptions, session: MarketplaceSession, signal: AbortSignal): Promise<string> {
  const resource = options.provider.resource;
  const metadata = await options.oauthManager.discoverMetadata(resource, signal);
  if (metadata.resource && stripTrailingSlash(metadata.resource) !== stripTrailingSlash(resource)) {
    throw new Error('通达信服务授权配置与当前环境不匹配，请稍后重试');
  }
  assertTdxAuthUrl(metadata.issuer, 'OAuth issuer');
  const tokenEndpoint = assertTdxAuthUrl(metadata.tokenEndpoint, 'token endpoint');
  const sameAuthServer = !session.tokenEndpoint || session.tokenEndpoint === tokenEndpoint.href;
  const authorizationEndpoint = assertTdxAuthUrl(
    (sameAuthServer && session.authorizationEndpoint) || metadata.authorizationEndpoint,
    'authorization endpoint',
  );
  const scope = metadata.defaultScope
    ?? (metadata.scopesSupported?.length ? metadata.scopesSupported.join(' ') : TDX_DEFAULT_SCOPE);
  let client: McpOAuthClientCredentials;
  if (sameAuthServer && session.clientId) {
    client = { clientId: session.clientId, tokenEndpointAuthMethod: 'none' };
  } else if (metadata.registrationEndpoint) {
    const registrationEndpoint = assertTdxAuthUrl(metadata.registrationEndpoint, 'registration endpoint');
    client = await options.oauthManager.registerDynamicClient({
      registrationEndpoint: registrationEndpoint.href,
      redirectUri: session.redirectUri,
      scope,
      signal,
    });
  } else {
    throw new Error('通达信尚未配置 LobsterAI 客户端');
  }
  signal.throwIfAborted();
  const flow = options.oauthManager.beginPkceFlow({
    ...client,
    state: session.state,
    serverId: options.serverId,
    metadata: {
      ...metadata,
      authorizationEndpoint: authorizationEndpoint.href,
      tokenEndpoint: tokenEndpoint.href,
    },
    resource: metadata.resource ?? resource,
    redirectUri: session.redirectUri,
    scope,
  });
  return flow.authorizationUrl;
}
