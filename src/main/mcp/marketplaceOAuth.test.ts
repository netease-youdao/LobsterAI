import { beforeEach, expect, test, vi } from 'vitest';

import {
  marketplaceOAuthProvider,
  PKULAW_RESOURCE,
  runMarketplaceLogin,
  TDX_PROD_RESOURCE,
  TDX_TEST_RESOURCE,
} from './marketplaceOAuth';
import { McpOAuthManager } from './mcpOAuthManager';

const endpointState = vi.hoisted(() => ({ testMode: false }));

vi.mock('../libs/endpoints', () => ({
  getServerApiBaseUrl: () => 'https://desktop.example',
  isTestModeEnabled: () => endpointState.testMode,
}));

beforeEach(() => {
  endpointState.testMode = false;
});

test('PKULaw requests the aggregate resource and service scopes throughout login and token refresh', async () => {
  const kv = new Map<string, string>();
  const issuer = 'https://cas.pkulaw.com/auth/realms/fabao/protocol/openid-connect';
  const scope = 'openid wso2-role pkulaw-extensions';
  let now = 0;
  const grantTypes: string[] = [];
  const manager = new McpOAuthManager({
    now: () => now,
    storage: { get: k => kv.get(k) ?? null, set: (k, v) => kv.set(k, v), delete: k => kv.delete(k) },
    fetcher: async (url, init) => {
      expect(url).toBe(issuer + '/token');
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('resource')).toBe(PKULAW_RESOURCE);
      expect(body.get('scope')).toBe(scope);
      grantTypes.push(body.get('grant_type')!);
      return Response.json({ access_token: 'resource-grant', refresh_token: 'renew', expires_in: 300, token_type: 'Bearer', scope });
    },
  });
  await runMarketplaceLogin({
    provider: marketplaceOAuthProvider('pkulaw')!, serverId: 'saved', oauthManager: manager,
    getAccessToken: () => 'desktop-grant', signal: new AbortController().signal,
    fetch: async url => Response.json({ code: 0, data: url.endsWith('/claim') ? { status: 'received', code: 'code' } : {
      state: 'state', claimToken: 'claim', clientId: 'client', redirectUri: 'https://desktop.example/callback',
      authorizationEndpoint: issuer + '/auth', tokenEndpoint: issuer + '/token',
    } }),
    openExternal: async value => {
      const url = new URL(value);
      expect(url.searchParams.get('resource')).toBe(PKULAW_RESOURCE);
      expect(url.searchParams.get('scope')).toBe(scope);
    },
  });
  now += 300_000;
  expect(await manager.resolveAuthorizationHeaders('saved')).toEqual({ Authorization: 'Bearer resource-grant' });
  expect(grantTypes).toEqual(['authorization_code', 'refresh_token']);
});

test('Tongdaxin discovers path-based lobster issuer in test mode, reuses server DCR client, and refreshes tokens', async () => {
  endpointState.testMode = true;
  const provider = marketplaceOAuthProvider('tdx')!;
  expect(provider.resource).toBe(TDX_TEST_RESOURCE);

  const kv = new Map<string, string>();
  let now = 1_000_000;
  let dcrCalls = 0;
  const grantTypes: string[] = [];
  const manager = new McpOAuthManager({
    now: () => now,
    storage: { get: k => kv.get(k) ?? null, set: (k, v) => kv.set(k, v), delete: k => kv.delete(k) },
    fetcher: async (url, init) => {
      if (url === TDX_TEST_RESOURCE && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401,
          headers: {
            'WWW-Authenticate':
              'Bearer resource_metadata="https://testmcp.tdx.com.cn:3001/.well-known-lobster/oauth-protected-resource"',
          },
        });
      }
      if (url === 'https://testmcp.tdx.com.cn:3001/.well-known-lobster/oauth-protected-resource') {
        return Response.json({
          resource: TDX_TEST_RESOURCE,
          authorization_servers: ['https://auth.tdx.com.cn/lobster'],
          bearer_methods_supported: ['header'],
        });
      }
      if (url === 'https://auth.tdx.com.cn/.well-known/oauth-authorization-server/lobster') {
        return Response.json({
          issuer: 'https://auth.tdx.com.cn/lobster',
          authorization_endpoint: 'https://auth.tdx.com.cn/tdx-oauth/page_lobster_oauth.html',
          token_endpoint: 'https://auth.tdx.com.cn/token/lobster',
          registration_endpoint: 'https://auth.tdx.com.cn/register/lobster',
          scopes_supported: ['mcp.read', 'mcp.write'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      }
      if (url === 'https://auth.tdx.com.cn/register/lobster') {
        dcrCalls += 1;
        return Response.json({ client_id: 'unexpected' }, { status: 201 });
      }
      if (url === 'https://auth.tdx.com.cn/token/lobster' && init?.method === 'POST') {
        const body = new URLSearchParams(String(init.body));
        expect(body.get('client_id')).toBe('server-cached-client');
        expect(body.get('resource')).toBe(TDX_TEST_RESOURCE);
        expect(body.get('scope')).toBe('mcp.read mcp.write');
        grantTypes.push(body.get('grant_type')!);
        return Response.json({
          access_token: grantTypes.length === 1 ? 'tdx-access-1' : 'tdx-access-2',
          refresh_token: 'tdx-refresh-1',
          expires_in: 120,
          token_type: 'Bearer',
        });
      }
      return new Response('not found', { status: 404 });
    },
  });

  await runMarketplaceLogin({
    provider,
    serverId: 'tdx-srv',
    oauthManager: manager,
    getAccessToken: () => 'desktop-grant',
    signal: new AbortController().signal,
    fetch: async url => Response.json({
      code: 0,
      data: url.endsWith('/claim')
        ? { status: 'received', code: 'tdx-auth-code' }
        : {
          state: 'tdx-state',
          claimToken: 'tdx-claim',
          clientId: 'server-cached-client',
          redirectUri: 'https://desktop.example/api/connectors/tdx/oauth/callback',
          authorizationEndpoint: 'https://auth.tdx.com.cn/tdx-oauth/page_lobster_oauth.html',
          tokenEndpoint: 'https://auth.tdx.com.cn/token/lobster',
        },
    }),
    openExternal: async value => {
      const url = new URL(value);
      expect(url.origin + url.pathname).toBe('https://auth.tdx.com.cn/tdx-oauth/page_lobster_oauth.html');
      expect(url.searchParams.get('client_id')).toBe('server-cached-client');
      expect(url.searchParams.get('redirect_uri')).toBe(
        'https://desktop.example/api/connectors/tdx/oauth/callback',
      );
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('resource')).toBe(TDX_TEST_RESOURCE);
      expect(url.searchParams.get('scope')).toBe('mcp.read mcp.write');
    },
  });

  expect(dcrCalls).toBe(0);
  expect(await manager.resolveAuthorizationHeaders('tdx-srv')).toEqual({ Authorization: 'Bearer tdx-access-1' });
  now += 100_000;
  expect(await manager.resolveAuthorizationHeaders('tdx-srv')).toEqual({ Authorization: 'Bearer tdx-access-2' });
  expect(grantTypes).toEqual(['authorization_code', 'refresh_token']);
});

test('Tongdaxin falls back to client-side DCR in prod mode when server session omits clientId', async () => {
  endpointState.testMode = false;
  const provider = marketplaceOAuthProvider('tdx')!;
  expect(provider.resource).toBe(TDX_PROD_RESOURCE);

  const kv = new Map<string, string>();
  let dcrCalls = 0;
  const manager = new McpOAuthManager({
    storage: { get: k => kv.get(k) ?? null, set: (k, v) => kv.set(k, v), delete: k => kv.delete(k) },
    fetcher: async (url, init) => {
      if (url === TDX_PROD_RESOURCE && init?.method === 'POST') {
        return new Response('', {
          status: 401,
          headers: {
            'WWW-Authenticate': 'Bearer resource_metadata="/.well-known-lobster/oauth-protected-resource"',
          },
        });
      }
      if (url === 'https://txmcp.tdx.com.cn:3001/.well-known-lobster/oauth-protected-resource') {
        return Response.json({
          resource: TDX_PROD_RESOURCE,
          authorization_servers: ['https://auth.tdx.com.cn/lobster'],
        });
      }
      if (url === 'https://auth.tdx.com.cn/.well-known/oauth-authorization-server/lobster') {
        return Response.json({
          issuer: 'https://auth.tdx.com.cn/lobster',
          authorization_endpoint: '/tdx-oauth/page_lobster_oauth.html',
          token_endpoint: '/token/lobster',
          registration_endpoint: '/register/lobster',
          scopes_supported: ['mcp.read'],
        });
      }
      if (url === 'https://auth.tdx.com.cn/register/lobster' && init?.method === 'POST') {
        dcrCalls += 1;
        const body = JSON.parse(String(init.body));
        expect(body.redirect_uris).toEqual([
          'https://desktop.example/api/connectors/tdx/oauth/callback',
        ]);
        expect(body.token_endpoint_auth_method).toBe('none');
        return Response.json({ client_id: 'dcr-prod-client', token_endpoint_auth_method: 'none' }, { status: 201 });
      }
      if (url === 'https://auth.tdx.com.cn/token/lobster' && init?.method === 'POST') {
        const body = new URLSearchParams(String(init.body));
        expect(body.get('client_id')).toBe('dcr-prod-client');
        expect(body.get('resource')).toBe(TDX_PROD_RESOURCE);
        return Response.json({ access_token: 'prod-token', token_type: 'Bearer', expires_in: 3600 });
      }
      return new Response('not found', { status: 404 });
    },
  });

  await runMarketplaceLogin({
    provider,
    serverId: 'tdx-prod',
    oauthManager: manager,
    getAccessToken: () => 'desktop-grant',
    signal: new AbortController().signal,
    fetch: async url => Response.json({
      code: 0,
      data: url.endsWith('/claim')
        ? { status: 'received', code: 'prod-code' }
        : {
          state: 'prod-state',
          claimToken: 'prod-claim',
          clientId: '',
          redirectUri: 'https://desktop.example/api/connectors/tdx/oauth/callback',
          authorizationEndpoint: '',
        },
    }),
    openExternal: async value => {
      const url = new URL(value);
      expect(url.searchParams.get('client_id')).toBe('dcr-prod-client');
      expect(url.searchParams.get('resource')).toBe(TDX_PROD_RESOURCE);
    },
  });

  expect(dcrCalls).toBe(1);
  expect(await manager.resolveAuthorizationHeaders('tdx-prod')).toEqual({ Authorization: 'Bearer prod-token' });
});

test('Tongdaxin refuses mismatched WorkBuddy resource metadata discovered from root well-known fallback', async () => {
  endpointState.testMode = false;
  const provider = marketplaceOAuthProvider('tdx')!;
  const manager = new McpOAuthManager({
    storage: { get: () => null, set: () => {}, delete: () => {} },
    fetcher: async url => {
      if (url === 'https://txmcp.tdx.com.cn:3001/.well-known/oauth-protected-resource') {
        return Response.json({
          resource: 'https://txmcp.tdx.com.cn:3001/txmcp',
          authorization_servers: ['https://auth.tdx.com.cn'],
        });
      }
      if (url === 'https://auth.tdx.com.cn/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: 'https://auth.tdx.com.cn',
          authorization_endpoint: 'https://auth.tdx.com.cn/tdx-oauth/page_workbuddy_oauth.html',
          token_endpoint: 'https://auth.tdx.com.cn/token',
        });
      }
      return new Response('not found', { status: 404 });
    },
  });

  await expect(runMarketplaceLogin({
    provider,
    serverId: 'tdx-mismatch',
    oauthManager: manager,
    getAccessToken: () => 'desktop-grant',
    signal: new AbortController().signal,
    fetch: async () => Response.json({
      code: 0,
      data: {
        state: 's',
        claimToken: 'c',
        clientId: '',
        redirectUri: 'https://desktop.example/api/connectors/tdx/oauth/callback',
        authorizationEndpoint: '',
      },
    }),
    openExternal: async () => {
      throw new Error('should not open external browser on resource mismatch');
    },
  })).rejects.toThrow('通达信服务授权配置与当前环境不匹配');
});
