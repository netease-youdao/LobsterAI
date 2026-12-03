import { McpAuthMode } from '../../shared/mcp/auth';
import { getQichachaServiceUrl, McpManagedProvider, QICHACHA_SERVICES } from '../../shared/mcp/constants';
import { t } from '../i18n';
import type { McpOAuthManager, McpOAuthMetadata, McpOAuthTokenRecord } from './mcpOAuthManager';
import type { McpStore } from './mcpStore';

export const QICHACHA_ISSUER = 'https://agent.qcc.com';
type AuthorizeResource = (serverId: string, metadata: McpOAuthMetadata & { resource: string; registrationEndpoint: string }) => Promise<McpOAuthTokenRecord>;

export async function connectQichachaBundle(
  store: McpStore,
  oauth: McpOAuthManager,
  signal: AbortSignal,
  authorize: AuthorizeResource,
): Promise<void> {
  const listBundle = () => store.listServers().filter(server => server.registryId === McpManagedProvider.Qichacha);
  const original = listBundle();
  const tokens = new Map<string, McpOAuthTokenRecord>();
  for (const service of QICHACHA_SERVICES) {
    signal.throwIfAborted();
    const name = 'qcc-' + service;
    const url = getQichachaServiceUrl(service);
    const existing = original.find(server => server.name === name && server.url === url);
    if (existing?.auth === McpAuthMode.OAuth && oauth.getToken(existing.id)?.resource === url
      && (await oauth.checkAuthorizationStatus(existing.id)).authorized) continue;
    // Existing API-key installations can keep using their original credentials.
    if (existing && !existing.auth && existing.headers?.Authorization?.startsWith('Bearer ')) continue;
    signal.throwIfAborted();
    const token = await authorize(existing?.id ?? name, {
      issuer: QICHACHA_ISSUER,
      authorizationEndpoint: QICHACHA_ISSUER + '/oauth/authorize',
      tokenEndpoint: QICHACHA_ISSUER + '/oauth/token',
      registrationEndpoint: QICHACHA_ISSUER + '/oauth/register',
      defaultScope: 'mcp:tools',
      resource: url,
    });
    tokens.set(name, token);
  }

  signal.throwIfAborted();
  // Save the six server configs and their matching credentials together after consent.
  store.transaction(() => {
    const current = listBundle();
    if (current.length !== original.length || original.some(previous =>
      !current.some(server => server.id === previous.id && server.updatedAt === previous.updatedAt))) {
      throw new Error(t('mcpQichachaConfigChanged'));
    }
    for (const service of QICHACHA_SERVICES) {
      const name = 'qcc-' + service;
      let server = current.find(item => item.name === name);
      const token = tokens.get(name);
      if (token) {
        const data = {
          name, description: 'Qichacha ' + service + ' MCP server', url: getQichachaServiceUrl(service),
          transportType: 'http' as const, auth: McpAuthMode.OAuth, headers: {},
          isBuiltIn: true, registryId: McpManagedProvider.Qichacha,
        };
        server = server ? store.updateServer(server.id, data)! : store.createServer(data);
        oauth.saveToken({ ...token, serverId: server.id });
      }
      if (server && !server.enabled) store.setEnabled(server.id, true);
    }
  });
}
