import { describe, expect, test } from 'vitest';

import { TDX_MCP_PROD_URL, TDX_MCP_TEST_URL } from '../../shared/mcp/constants';
import { NeteaseMail } from '../../shared/neteaseMail/constants';
import { neteaseMailEntry, qichachaEntry, selectMarketplaceRegistry } from '../data/mcpRegistry';
import type { McpRegistryEntry, McpServerConfig } from '../types/mcp';
import { McpRegistryEntryKind } from '../types/mcp';
import { buildRegistryRemoteServerData } from './mcpMarketplaceInstall';
import {
  buildInstalledMcpItems,
  getRegistryEntryDisplayName,
  getRegistryEntryLocalizedDescription,
} from './mcpRegistryPresentation';

function registryEntry(id: string, overrides: Partial<McpRegistryEntry> = {}): McpRegistryEntry {
  return {
    id,
    name: id,
    descriptionKey: '',
    category: 'developer',
    categoryKey: '',
    transportType: 'stdio',
    command: 'npx',
    defaultArgs: [],
    ...overrides,
  };
}

function server(id: string, registryId?: string): McpServerConfig {
  return {
    id,
    name: id,
    description: '',
    enabled: true,
    transportType: 'http',
    url: `https://example.com/${id}`,
    isBuiltIn: Boolean(registryId),
    registryId,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('curated connector marketplace', () => {
  test('puts NetEase Mail before the bundled providers for a legacy catalog', () => {
    expect(selectMarketplaceRegistry().map(entry => entry.id)).toEqual([
      NeteaseMail.RegistryId, 'tdx', 'connector-wecom', 'connector-feishu', 'connector-dingtalk', 'connector-github', 'notion-oauth', 'pkulaw', 'baidu-drive', 'atomicmail',
    ]);
    expect(selectMarketplaceRegistry(undefined, true)[3]).toBe(qichachaEntry);
    expect(selectMarketplaceRegistry([])).toEqual([]);
  });

  test('Atomic Mail requires an inbox key and sends it in the bearer header', () => {
    const mail = selectMarketplaceRegistry().find(entry => entry.id === 'atomicmail');
    if (!mail) throw new Error('Missing Atomic Mail connector');
    expect(buildRegistryRemoteServerData(mail, {}).ok).toBe(false);
    expect(buildRegistryRemoteServerData(mail, { ATOMICMAIL_API_KEY: 'test-key' })).toMatchObject({
      ok: true,
      data: {
        transportType: 'http',
        url: 'https://mcp.atomicmail.ai/mcp',
        headers: { Authorization: 'Bearer test-key' },
      },
    });
  });

  test('applies listing switches and stable numeric order to all providers in either environment', () => {
    const feishu = { id: 'connector-feishu', name: 'Feishu', transportType: 'skill', category: 'productivity' };
    const mail = { id: NeteaseMail.RegistryId, sortOrder: 20 };
    const qcc = { id: qichachaEntry.id, name: 'QCC', transportType: 'http', category: 'data-api', sortOrder: 5 };
    for (const testMode of [true, false]) {
      expect(selectMarketplaceRegistry([feishu, mail, qcc], testMode)).toEqual([
        qichachaEntry, neteaseMailEntry, expect.objectContaining({ id: feishu.id }),
      ]);
      expect(selectMarketplaceRegistry([mail, { ...qcc, sortOrder: 20 }], testMode)).toEqual([neteaseMailEntry, qichachaEntry]);
      expect(selectMarketplaceRegistry([mail, qcc, feishu].map(entry => ({ ...entry, enabled: false })), testMode)).toEqual([]);
      expect(selectMarketplaceRegistry([{ ...feishu, enabled: true }], testMode).map(entry => entry.id)).toEqual([feishu.id]);
    }
    expect(selectMarketplaceRegistry([feishu], true).map(entry => entry.id)).toEqual([neteaseMailEntry.id, feishu.id, qichachaEntry.id]);
  });

  test('keeps only supported providers in published order and uses their bundled icons', () => {
    const feishu = { id: 'connector-feishu', name: 'Feishu', category: 'productivity', transportType: 'skill', icon: 'old.png' };
    const github = { ...feishu, id: 'connector-github', name: 'GitHub' };
    const retired = { ...feishu, id: 'tavily', transportType: 'stdio' };
    const mail = { ...feishu, id: NeteaseMail.RegistryId, transportType: 'http' };
    const result = selectMarketplaceRegistry([github, retired, mail, feishu, github]);
    expect(result[0]).toMatchObject({
      transportType: 'http', connector: { auth: 'oauth', url: 'https://api.githubcopilot.com/mcp/' },
    });
    expect(result.map(entry => [entry.id, entry.icon])).toEqual([
      ['connector-github', 'connector-icons/connector-github.png'],
      [NeteaseMail.RegistryId, 'connector-icons/netease-mail.png'],
      ['connector-feishu', 'connector-icons/connector-feishu.png'],
    ]);
  });

  test('resolves Tongdaxin endpoint per environment even for legacy catalog entries', () => {
    const legacyTdx = {
      id: 'tdx',
      name: 'Tongdaxin',
      category: 'data-api',
      transportType: 'http',
      url: 'https://txmcp.tdx.com.cn:3001/txmcp',
      auth: 'oauth',
      enabled: true,
      sortOrder: 20,
    };
    expect(selectMarketplaceRegistry([legacyTdx], true)[0]?.connector?.url).toBe(TDX_MCP_TEST_URL);
    expect(selectMarketplaceRegistry([legacyTdx], false)[0]?.connector?.url).toBe(TDX_MCP_PROD_URL);
    expect(selectMarketplaceRegistry(undefined, true).find(entry => entry.id === 'tdx')?.connector?.url).toBe(TDX_MCP_TEST_URL);
    expect(selectMarketplaceRegistry(undefined, false).find(entry => entry.id === 'tdx')?.connector?.url).toBe(TDX_MCP_PROD_URL);
  });
});

describe('buildInstalledMcpItems', () => {
  test('groups servers for registry entries declared as bundles', () => {
    const bundle = registryEntry('bundle', { kind: McpRegistryEntryKind.Bundle });
    const items = buildInstalledMcpItems([server('one', 'bundle')], [bundle]);

    expect(items).toEqual([expect.objectContaining({
      kind: 'registryGroup',
      registryId: 'bundle',
      servers: [expect.objectContaining({ id: 'one' })],
    })]);
  });

  test('infers a group from multiple historical records with the same registry id', () => {
    const items = buildInstalledMcpItems([
      server('first'),
      server('bundle-one', 'bundle'),
      server('bundle-two', 'bundle'),
      server('last'),
    ], []);

    expect(items.map(item => item.id)).toEqual(['first', 'bundle', 'last']);
    expect(items[1]).toEqual(expect.objectContaining({
      kind: 'registryGroup',
      servers: [
        expect.objectContaining({ id: 'bundle-one' }),
        expect.objectContaining({ id: 'bundle-two' }),
      ],
    }));
  });

  test('keeps an ordinary single registry server as an individual item', () => {
    const single = registryEntry('single');
    const items = buildInstalledMcpItems([server('one', 'single')], [single]);

    expect(items).toEqual([expect.objectContaining({ kind: 'server', id: 'one' })]);
  });
});


describe('localized registry text', () => {
  test('uses the Chinese name in zh and the plain name in en', () => {
    const entry = registryEntry('amap', { name: 'Amap Maps', name_zh: '高德地图' });
    expect(getRegistryEntryDisplayName(entry, 'zh')).toBe('高德地图');
    expect(getRegistryEntryDisplayName(entry, 'en')).toBe('Amap Maps');
  });

  test('falls back to the plain name when no Chinese name is published', () => {
    const legacy = registryEntry('amap', { name: 'Amap Maps' });
    expect(getRegistryEntryDisplayName(legacy, 'zh')).toBe('Amap Maps');
  });

  test('ignores a blank Chinese name', () => {
    const entry = registryEntry('amap', { name: 'Amap Maps', name_zh: '   ' });
    expect(getRegistryEntryDisplayName(entry, 'zh')).toBe('Amap Maps');
  });

  test('resolves descriptions from the per-language pair', () => {
    const entry = registryEntry('amap', { description_zh: '地图服务', description_en: 'Maps' });
    expect(getRegistryEntryLocalizedDescription(entry, 'zh')).toBe('地图服务');
    expect(getRegistryEntryLocalizedDescription(entry, 'en')).toBe('Maps');
    expect(getRegistryEntryLocalizedDescription(registryEntry('x'), 'zh')).toBe('');
  });

  test('falls back to the other language when one description is missing', () => {
    const zhOnly = registryEntry('amap', { description_zh: '地图服务' });
    expect(getRegistryEntryLocalizedDescription(zhOnly, 'en')).toBe('地图服务');
  });
});
