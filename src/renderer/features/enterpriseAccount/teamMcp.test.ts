import { describe, expect, it } from 'vitest';

import { normalizeMcpPolicy, type TeamConnector } from '../../../shared/enterpriseAccount/mcpPolicy';
import type { EnterpriseAccountContext } from '../../../shared/enterpriseAccount/types';
import { McpTab, mcpTabsForTeam } from '../../components/mcp/mcpTabs';
import { setLoggedOut } from '../../store/slices/authSlice';
import reducer, { setEnterpriseAccountContext, setTeamMcpInstall } from './enterpriseAccountSlice';
import { teamMcpCards } from './teamMcp';

const connector: TeamConnector = {
  id: 'docs', name: 'Documents', description: 'Shared notes', department: 'Product',
  auth: 'oauth', transport: 'http', url: 'https://docs.example.com/mcp',
};
const context = (teamConnectors = [connector], enterpriseId = 1, memberId = 2) => setEnterpriseAccountContext({
  enterpriseId, memberId, mcpPolicy: normalizeMcpPolicy({ teamConnectors }),
} as EnterpriseAccountContext);
const select = (enabled: boolean | null) => setTeamMcpInstall({ connector, enabled });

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
  it('keeps removed entries unavailable in Installed, prevents reactivation and permits removal', () => {
    const installed = reducer(reducer(undefined, context()), select(true));
    expect(installed.mcpInstalls[0].enabled).toBe(true);
    const revoked = reducer(installed, context([]));
    const blocked = reducer(revoked, select(true));
    expect(blocked.mcpInstalls[0].enabled).toBe(false);
    expect(teamMcpCards([], blocked.mcpInstalls, true, '')[0].unavailable).toBe(true);
    expect(teamMcpCards([], blocked.mcpInstalls, false, '')).toEqual([]);
    expect(reducer(blocked, select(null)).mcpInstalls).toEqual([]);
  });
  it('requires reconnect only for changes to the endpoint or authentication', () => {
    const saved = [{ connector, enabled: true }];
    const reconnect = (patch: Partial<TeamConnector>) => teamMcpCards([{ ...connector, ...patch }], saved, true, '')[0].reconnect;
    expect(reconnect({ name: 'Renamed' })).toBe(false);
    expect(reconnect({ url: 'https://another.example.com' })).toBe(true);
    expect(reconnect({ auth: 'apiKey' })).toBe(true);
    expect(reconnect({ transport: 'sse' })).toBe(true);
  });
  it('rejects stale confirmations after a change to a connector with the same id', () => {
    const installed = reducer(reducer(undefined, context()), select(true));
    const next = { ...connector, url: 'https://new.example.com' };
    const changed = reducer(installed, context([next]));
    expect(reducer(changed, select(true)).mcpInstalls[0].enabled).toBe(false);
    const updated = reducer(changed, setTeamMcpInstall({ connector: next, enabled: true }));
    expect(updated.mcpInstalls).toEqual([{ connector: next, enabled: true }]);
  });
  it('does not carry local installs across accounts, teams or logout', () => {
    const installed = reducer(reducer(undefined, context()), select(true));
    expect(reducer(installed, context([connector], 2)).mcpInstalls).toEqual([]);
    expect(reducer(installed, context([connector], 1, 3)).mcpInstalls).toEqual([]);
    expect(reducer(installed, setLoggedOut()).mcpInstalls).toEqual([]);
    expect(reducer(installed, context()).mcpInstalls).toHaveLength(1);
  });
});
