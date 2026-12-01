import { McpAuthMode } from '../../shared/mcp/auth';
import { McpManagedProvider } from '../../shared/mcp/constants';
import { NeteaseMail, NeteaseMailReadTools } from '../../shared/neteaseMail/constants';
import { convertMarketplaceToRegistry } from '../services/mcpMarketplaceInstall';
import { type McpMarketplaceServer, type McpRegistryEntry, McpRegistryEntryKind } from '../types/mcp';
import catalog from './mcpRegistry.json';

const neteaseMailEntry: McpRegistryEntry = {
  id: NeteaseMail.RegistryId,
  name: 'NetEase Mail',
  name_zh: '网易邮箱',
  descriptionKey: 'neteaseMailDescription',
  category: 'productivity',
  categoryKey: 'mcpCategoryProductivity',
  transportType: 'http',
  command: '',
  defaultArgs: [],
  oauthProvider: McpManagedProvider.NeteaseMail,
  connector: {
    url: NeteaseMail.Endpoint,
    auth: McpAuthMode.OAuth,
    allowedTools: [...NeteaseMailReadTools],
  },
};

const bundledRegistry = convertMarketplaceToRegistry(catalog.servers);
const bundledById = new Map(bundledRegistry.map(entry => [entry.id, entry]));

/** NetEase Mail is always first. Older Overmind payloads use the bundled selection. */
export function selectMarketplaceRegistry(featured?: McpMarketplaceServer[]): McpRegistryEntry[] {
  if (!Array.isArray(featured)) return [neteaseMailEntry, ...bundledRegistry];
  const selected: McpRegistryEntry[] = [neteaseMailEntry];
  const seen = new Set<string>();
  // Upgrade the GitHub CLI entry in previously cached catalogs at its published position.
  const github = catalog.servers.find(server => server.id === 'connector-github');
  const current = featured.map(server => github && server.id === github.id && server.transportType === 'skill'
    ? github : server);
  for (const entry of convertMarketplaceToRegistry(current)) {
    const bundled = bundledById.get(entry.id);
    if (!bundled || seen.has(entry.id) || entry.transportType !== bundled.transportType
      || entry.connector?.auth !== bundled.connector?.auth) continue;
    seen.add(entry.id);
    selected.push({ ...entry, icon: bundled.icon });
  }
  return selected;
}

/** Metadata used to manage existing bundle installations. */
export const legacyInstalledRegistry: McpRegistryEntry[] = [
  {
    id: 'qichacha',
    name: '企查查',
    descriptionKey: 'mcpDesc_qichacha',
    category: 'data-api',
    categoryKey: 'mcpCategoryDataApi',
    transportType: 'http',
    command: 'https://agent.qcc.com/mcp',
    defaultArgs: ['6 servers'],
    oauthProvider: McpManagedProvider.Qichacha,
    kind: McpRegistryEntryKind.Bundle,
  },
];

/**
 * Category fallbacks with their i18n keys, used until the server list (which
 * carries its own localized names) has loaded.
 */
export const mcpCategories = [
  { id: 'all', key: 'mcpCategoryAll' },
  { id: 'search', key: 'mcpCategorySearch' },
  { id: 'developer', key: 'mcpCategoryDeveloper' },
  { id: 'productivity', key: 'mcpCategoryProductivity' },
  { id: 'browser', key: 'mcpCategoryBrowser' },
  { id: 'design', key: 'mcpCategoryDesign' },
  { id: 'data-api', key: 'mcpCategoryDataApi' },
] as const;
