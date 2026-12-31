import { describe, expect, it } from 'vitest';

import { normalizeMcpPolicy, type TeamConnector } from '../../../shared/enterpriseAccount/mcpPolicy';
import type { EnterpriseAccountContext } from '../../../shared/enterpriseAccount/types';
import { McpTab, mcpTabsForTeam } from '../../components/mcp/mcpTabs';
import { setLoggedOut } from '../../store/slices/authSlice';
import reducer, { setEnterpriseAccountContext } from './enterpriseAccountSlice';
import { teamMcpCards } from './teamMcp';

const connector: TeamConnector = {
  id: 'docs', name: 'Documents', description: 'Shared notes', department: 'Product',
  auth: 'oauth', transport: 'http', url: 'https://docs.example.com/mcp',
};
const context = (teamConnectors = [connector], enterpriseId = 1, memberId = 2, mcpInstalls: EnterpriseAccountContext['mcpInstalls'] = []) => setEnterpriseAccountContext({
  enterpriseId, memberId, mcpInstalls, mcpPolicy: normalizeMcpPolicy({ teamConnectors }),
} as EnterpriseAccountContext);
const install = { connector, enabled: true, toolCount: 2 };
const installed = () => reducer(undefined, context([connector], 1, 2, [install]));

describe('team MCP directory', () => {
  it('accepts public fields only and rejects local commands, secrets and hidden entries', () => {
    const policy = normalizeMcpPolicy({
      teamConnectors: [
        { ...connector, headers: { Authorization: 'ignored' }, command: 'ignored' }, connector,
        { ...connector, id: 'local', transport: 'stdio' },
        { ...connector, id: 'url', url: 'https://user:pass@example.com' },
        { ...connector, id: 'blank', url: 'https:///example.com' },
        { ...connector, id: 'empty-user', url: 'https://@example.com' },
        { ...connector, id: 'port', url: 'https://example.com:0' },
        { ...connector, id: 'invalid-header', auth: 'apiKey', header: 'X-Test' },
        { ...connector, id: 'query', url: 'https://example.com?token=example' },
        { ...connector, id: 'hidden', visible: false },
        { ...connector, id: 'off', enabled: false }, null,
      ], disabledOfficialIds: ['connector-wecom', null, 12], allowCustom: false,
    });
    expect(policy).toEqual({ teamConnectors: [connector], disabledOfficialIds: ['connector-wecom'], allowCustom: false });
    expect(normalizeMcpPolicy(undefined)).toBeUndefined();
    expect(normalizeMcpPolicy({})?.allowCustom).toBe(true);
  });
  it('keeps the team tab on an empty search and hides it when there is no team directory', () => {
    expect(mcpTabsForTeam(0)).toEqual([McpTab.Marketplace, McpTab.Installed]);
    expect(mcpTabsForTeam(1)[1]).toBe(McpTab.Team);
    expect(teamMcpCards([connector], [], false, 'not found')).toEqual([]);
    expect(teamMcpCards([connector], [], false, 'PRODUCT')).toHaveLength(1);
  });
  it('renders a revoked installation only in Installed until removed in main', () => {
    const blocked = reducer(installed(), context([], 1, 2, [{ ...install, enabled: false }]));
    expect(blocked.mcpInstalls[0].enabled).toBe(false);
    expect(teamMcpCards([], blocked.mcpInstalls, true, '')[0].unavailable).toBe(true);
    expect(teamMcpCards([], blocked.mcpInstalls, false, '')).toEqual([]);
    expect(reducer(blocked, context([])).mcpInstalls).toEqual([]);
  });
  it('requires reconnect only for changes to the endpoint or authentication', () => {
    const saved = [install];
    const reconnect = (patch: Partial<TeamConnector>) => teamMcpCards([{ ...connector, ...patch }], saved, true, '')[0].reconnect;
    expect(reconnect({ name: 'Renamed' })).toBe(false);
    expect(reconnect({ url: 'https://another.example.com' })).toBe(true);
    expect(reconnect({ auth: 'apiKey' })).toBe(true);
    expect(reconnect({ transport: 'sse' })).toBe(true);
  });
  it('uses the main process snapshot and clears it on account switch or logout', () => {
    expect(installed().mcpInstalls).toEqual([install]);
    expect(reducer(installed(), context([connector], 2)).mcpInstalls).toEqual([]);
    expect(reducer(installed(), context([connector], 1, 3)).mcpInstalls).toEqual([]);
    expect(reducer(installed(), setLoggedOut()).mcpInstalls).toEqual([]);
  });
});
