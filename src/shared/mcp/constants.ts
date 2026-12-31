export const TEAM_MCP_SERVER_PREFIX = 'team-';

export const McpIpcChannel = {
  Team: 'mcp:team',
  TeamCancel: 'mcp:team-cancel',
  List: 'mcp:list',
  Create: 'mcp:create',
  Update: 'mcp:update',
  Delete: 'mcp:delete',
  DeleteByRegistryId: 'mcp:deleteByRegistryId',
  SetEnabled: 'mcp:setEnabled',
  SetEnabledByRegistryId: 'mcp:setEnabledByRegistryId',
  RetryLaunchResolution: 'mcp:retryLaunchResolution',
  ListTools: 'mcp:listTools',
  ToolsReady: 'mcp:toolsReady',
  ToolStatus: 'mcp:toolStatus',
  FetchMarketplace: 'mcp:fetchMarketplace',
  ConnectQichacha: 'mcp:qichachaConnect',
  ConnectCli: 'mcp:connectCli',
  CliConnectProgress: 'mcp:cliConnectProgress',
  WecomRecovery: 'mcp:wecomRecovery',
  WecomRecoveryChanged: 'mcp:wecomRecoveryChanged',
  CliAccountConnected: 'mcp:cliAccountConnected',
  CancelCli: 'mcp:cancelCli',
  OAuthLogin: 'mcp:oauthLogin',
  ManageGitHubRepositories: 'mcp:manageGitHubRepositories',
  OAuthCancel: 'mcp:oauthCancel',
  OAuthLogout: 'mcp:oauthLogout',
  OAuthStatus: 'mcp:oauthStatus',
  Changed: 'mcp:changed',
} as const;
export type McpIpcChannel = typeof McpIpcChannel[keyof typeof McpIpcChannel];

export const McpManagedProvider = { Qichacha: 'qichacha', NeteaseMail: 'netease-mail', Pkulaw: 'pkulaw', Tdx: 'tdx' } as const;
export type McpManagedProvider = typeof McpManagedProvider[keyof typeof McpManagedProvider];
export const TDX_MCP_TEST_URL = 'https://testmcp.tdx.com.cn:3001/lobstermcp';
export const TDX_MCP_PROD_URL = 'https://txmcp.tdx.com.cn:3001/LobsterAImcp';
export function getTdxMcpUrl(testMode: boolean): string {
  return testMode ? TDX_MCP_TEST_URL : TDX_MCP_PROD_URL;
}
// The six services included in the built-in Qichacha connector.
export const QICHACHA_SERVICES = ['company', 'risk', 'ipr', 'operation', 'executive', 'history'] as const;

export function getQichachaServiceUrl(service: typeof QICHACHA_SERVICES[number]): string {
  return 'https://agent.qcc.com/mcp/' + service + '/stream';
}

export const McpManagedConnection = {
  Connecting: 'connecting',
  Connected: 'connected',
} as const;
export type McpManagedConnection = typeof McpManagedConnection[keyof typeof McpManagedConnection];

export const McpMarketplaceSource = {
  Remote: 'remote',
  LocalFile: 'local-file',
} as const;
export type McpMarketplaceSource = typeof McpMarketplaceSource[keyof typeof McpMarketplaceSource];

export const McpToolStatus = {
  Ready: 'ready',
  Connecting: 'connecting',
  RequiresAuthorization: 'requires-authorization',
  Unavailable: 'unavailable',
} as const;
export type McpToolStatus = typeof McpToolStatus[keyof typeof McpToolStatus];

export const MCP_PACKAGES_DIR_NAME = 'mcp-packages';

/** Node.js env names that matter when launching stdio MCP servers. */
export const McpNodeEnv = {
  // Dropped by OpenClaw's stdio env policy; the server form warns about it.
  Options: 'NODE_OPTIONS',
  // Same effect as --use-system-ca (Node.js 22.19+), and allowed through.
  UseSystemCa: 'NODE_USE_SYSTEM_CA',
} as const;
export type McpNodeEnv = typeof McpNodeEnv[keyof typeof McpNodeEnv];
