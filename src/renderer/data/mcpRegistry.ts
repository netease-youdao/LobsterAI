import { McpAuthMode } from '../../shared/mcp/auth';
import { getTdxMcpUrl, McpManagedProvider } from '../../shared/mcp/constants';
import { NeteaseMail, NeteaseMailReadTools } from '../../shared/neteaseMail/constants';
import { convertMarketplaceToRegistry } from '../services/mcpMarketplaceInstall';
import { getRegistryEntryDisplayName, getRegistryEntryLocalizedDescription, type McpLanguage } from '../services/mcpRegistryPresentation';
import { type McpFeaturedConnector, type McpRegistryEntry, McpRegistryEntryKind } from '../types/mcp';
import catalog from './mcpRegistry.json';

export const neteaseMailEntry: McpRegistryEntry = {
  id: NeteaseMail.RegistryId,
  icon: 'connector-icons/netease-mail.png',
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
    examples_zh: ['总结今天收到的未读邮件', '找出本周需要我回复的邮件', '帮我起草对最近一封会议邀请的回复'],
    examples_en: ['Summarize the unread emails I received today', 'Find emails from this week that need a reply', 'Draft a reply to my latest meeting invitation'],
  },
};

export const qichachaEntry: McpRegistryEntry = {
  id: McpManagedProvider.Qichacha,
  icon: 'connector-icons/qichacha.png',
  name: '企查查',
  descriptionKey: 'mcpDesc_qichacha',
  category: 'data-api',
  categoryKey: 'mcpCategoryDataApi',
  transportType: 'http',
  command: 'https://agent.qcc.com/mcp',
  defaultArgs: ['6 servers'],
  oauthProvider: McpManagedProvider.Qichacha,
  kind: McpRegistryEntryKind.Bundle,
  connector: {
    examples_zh: ['查一下网易的工商登记信息', '梳理比亚迪的股东和对外投资', '看看宁德时代最近有哪些经营风险'],
    examples_en: ['Look up the business registration for NetEase', 'List BYD’s shareholders and investments', 'Check recent business risks for CATL'],
  },
};

const bundledRegistry = convertMarketplaceToRegistry(catalog.servers);
export const supportedMarketplaceEntries = [neteaseMailEntry, ...bundledRegistry, qichachaEntry];
const bundledById = new Map(supportedMarketplaceEntries.map(entry => [entry.id, entry]));

const imConnectorSkillIds = new Set(['connector-dingtalk', 'connector-feishu', 'connector-wecom']);

/** Older example messages stored the connector skill ID without recording its source. */
export function matchesBundledConnectorExample(skillId: string, text: string): boolean {
  const entry = bundledById.get(skillId);
  if (entry?.transportType !== 'skill') return false;
  const prompt = text.trim();
  return entry.connector?.examples_zh?.includes(prompt) === true
    || entry.connector?.examples_en?.includes(prompt) === true;
}

export function getImConnectorChatChip(skillId: string, language: McpLanguage) {
  if (!imConnectorSkillIds.has(skillId)) return undefined;
  const entry = bundledById.get(skillId);
  if (!entry) return undefined;
  return {
    name: getRegistryEntryDisplayName(entry, language),
    iconUrl: entry.icon,
    description: getRegistryEntryLocalizedDescription(entry, language),
  };
}

function resolveFeaturedConnector(server: McpFeaturedConnector): McpRegistryEntry | undefined {
  const bundled = bundledById.get(server.id);
  if (!bundled) return;
  if (bundled.oauthProvider) return bundled;
  if (!('transportType' in server)) return;
  // Older cached catalogs listed GitHub as a CLI skill.
  if (server.id === 'connector-github' && server.transportType === 'skill') return bundled;
  const [entry] = convertMarketplaceToRegistry([server]);
  if (entry && entry.transportType === bundled.transportType && entry.connector?.auth === bundled.connector?.auth) {
    return { ...entry, icon: bundled.icon };
  }
}

function featuredSortOrder(server: McpFeaturedConnector): number {
  return typeof server.sortOrder === 'number' && Number.isFinite(server.sortOrder)
    ? server.sortOrder : Infinity;
}

function normalizeConnectorForEnvironment(entry: McpRegistryEntry, testMode: boolean): McpRegistryEntry {
  if (entry.id !== McpManagedProvider.Tdx || !entry.connector) return entry;
  return {
    ...entry,
    connector: {
      ...entry.connector,
      url: getTdxMcpUrl(testMode),
    },
  };
}

export function selectMarketplaceRegistry(featured?: McpFeaturedConnector[], testMode = false): McpRegistryEntry[] {
  let entries = bundledRegistry.map(entry => normalizeConnectorForEnvironment(entry, testMode));
  if (Array.isArray(featured)) {
    const selected = new Map<string, McpRegistryEntry>();
    const providers = featured.filter(server => server && typeof server.id === 'string');
    const sorted = [...providers].sort((a, b) => featuredSortOrder(a) - featuredSortOrder(b));
    for (const server of sorted) {
      if (server.enabled === false || selected.has(server.id)) continue;
      const entry = resolveFeaturedConnector(server);
      if (entry) selected.set(entry.id, normalizeConnectorForEnvironment(entry, testMode));
    }
    entries = [...selected.values()];
    // Catalogs published before listing controls implicitly pinned both managed providers.
    const legacy = featured.length > 0 && providers.every(server =>
      server.enabled === undefined && server.sortOrder === undefined && !bundledById.get(server.id)?.oauthProvider);
    if (!legacy) return entries;
  }
  const fallback = [neteaseMailEntry, ...entries];
  if (testMode) fallback.splice(3, 0, qichachaEntry);
  return fallback;
}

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
