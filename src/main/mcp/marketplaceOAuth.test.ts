import { expect, test, vi } from 'vitest';

import { marketplaceOAuthProvider, PKULAW_RESOURCE, runMarketplaceLogin } from './marketplaceOAuth';
import { McpOAuthManager } from './mcpOAuthManager';

vi.mock('../libs/endpoints', () => ({ getServerApiBaseUrl: () => 'https://desktop.example' }));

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
