import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { normalizeMcpPolicy, type TeamConnector } from '../../shared/enterpriseAccount/mcpPolicy';
import type { EnterpriseAccountContext } from '../../shared/enterpriseAccount/types';
import { createDshAccountConfigSync } from '../libs/dsh/dshAccountConfigSync';
import { RemoteAccountTransition } from '../remote/remoteAccountTransition';
import { createTeamMcpPublisher, type Probe, TeamMcpStore } from './teamMcpStore';

const base: TeamConnector = {
  id: 'docs', name: 'Docs', department: 'Engineering', description: '',
  url: 'https://docs.example.com/mcp', auth: 'none', transport: 'http',
};
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function fixture(c = base) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-mcp-'));
  dirs.push(dir);
  const ctx = { enterpriseId: 1, memberId: 2, mcpPolicy: normalizeMcpPolicy({ teamConnectors: [c] }) } as EnterpriseAccountContext;
  const deps = {
    origin: () => 'test', userData: () => dir, current: () => ctx,
    encrypt: (key: string) => Buffer.from(key).toString('base64'),
    decrypt: (value: string) => Buffer.from(value, 'base64').toString(),
    forgetToken: vi.fn(), publish: vi.fn(async (_id?: string) => true),
  };
  const store = new TeamMcpStore(deps);
  const refresh = () => store.sync({ success: true, context: ctx });
  const change = (enabled: boolean | null = true, apiKey?: string, probe: Probe = async () => 3) =>
    store.change({ enterpriseId: 1, memberId: 2, connector: c, enabled, apiKey }, refresh, probe);
  await refresh();
  return { ctx, deps, store, refresh, change };
}

describe('team MCP runtime', () => {
  it('restores an authorized installation, skips unchanged sync and supports disable and removal', async () => {
    const { deps, store, ctx, refresh, change } = await fixture();
    expect(await change()).toEqual({ success: true });
    const [server] = store.servers;
    expect(server.name).toMatch(/^team-docs-[a-f0-9]{8}$/);
    expect(deps.publish).toHaveBeenCalledWith(server.id);
    expect((await refresh()).context?.mcpInstalls?.[0]).toMatchObject({ enabled: true, toolCount: 3 });
    expect(deps.publish).toHaveBeenCalledTimes(1);
    const waitForTools = vi.fn(async () => {});
    const restarted = new TeamMcpStore({ ...deps, waitForTools });
    expect(restarted.servers).toEqual([]);
    await restarted.sync({ success: true, context: ctx });
    expect(restarted.servers).toEqual([server]);
    const reload = () => restarted.sync({ success: true, context: ctx });
    await Promise.all([restarted.readyForTurn(reload), restarted.readyForTurn(reload)]);
    await restarted.readyForTurn(reload);
    expect(waitForTools).toHaveBeenCalledExactlyOnceWith([server.id]);
    await change(false);
    expect(store.servers).toEqual([]);
    await change();
    expect(store.servers).toEqual([server]);
    await change(null);
    expect((await refresh()).context?.mcpInstalls).toEqual([]);
    expect(store.servers).toEqual([]);
    const fetch = vi.fn(refresh);
    expect(await store.readyForTurn(fetch)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['Authorization', 'X-API-Key'] as const)('protects credentials for %s', async header => {
    const { deps, store, refresh, change } = await fixture({ ...base, auth: 'apiKey', header });
    for (const key of ['', 'foo\nbar', '$' + '{env}']) expect((await change(true, key)).reason).toBe('auth');
    const key = 'credential-sensitive';
    expect((await change(true, key)).success).toBe(true);
    expect(store.servers[0].headers).toEqual({ [header]: header === 'Authorization' ? 'Bearer ' + key : key });
    const dir = path.join(deps.userData(), 'team-mcp');
    const read = () => fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
    expect(read()).not.toContain(key);
    expect(JSON.stringify(await refresh())).not.toContain('sealedKey');
    await change(false);
    expect(read()).not.toContain('sealedKey');
  });

  it('drops OAuth access when an endpoint changes and requires fresh confirmation', async () => {
    const connector: TeamConnector = { ...base, auth: 'oauth' };
    const { store, ctx, deps, refresh, change } = await fixture(connector);
    await change();
    const id = store.servers[0].id;
    ctx.mcpPolicy!.teamConnectors = [{ ...connector, url: 'https://other.example.com' }];
    await refresh();
    expect(deps.forgetToken).toHaveBeenCalledWith(id);
    expect(store.servers).toEqual([]);
    expect((await change()).reason).toBe('changed');
    ctx.mcpPolicy!.teamConnectors = [connector];
    await refresh();
    expect(store.servers).toEqual([]);
  });

  it('rejects a late probe and withdraws already active servers before a new turn', async () => {
    const { ctx, store, refresh, change } = await fixture();
    expect((await change(true, undefined, async () => {
      ctx.mcpPolicy!.teamConnectors = [];
      return 2;
    })).reason).toBe('changed');
    expect(store.servers).toEqual([]);
    ctx.mcpPolicy!.teamConnectors = [base];
    await refresh();
    await change();
    expect(store.servers).toHaveLength(1);
    ctx.mcpPolicy!.teamConnectors = [];
    expect(await store.readyForTurn(refresh)).toBe(true);
    expect(store.servers).toEqual([]);
  });

  it('withdraws tools immediately but waits for account isolation before publishing the reset', async () => {
    const { store, deps, change, refresh } = await fixture();
    const transition = new RemoteAccountTransition();
    const apply = vi.fn(async () => ({ success: true }));
    const sync = createDshAccountConfigSync(transition, apply);
    const connect = vi.fn(async () => ({ success: true, mcpServerConnected: true }));
    deps.publish.mockImplementation(createTeamMcpPublisher(sync, connect));
    expect(await change()).toEqual({ success: true });
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ waitForMcpServerId: store.servers[0].id }));

    const ready = Promise.withResolvers<void>();
    const warn = vi.spyOn(console, 'warn');
    store.reset();
    const switching = transition.run(() => ready.promise);
    expect(store.servers).toEqual([]);
    const nextTurn = store.readyForTurn(refresh);
    await Promise.resolve();
    expect(apply).not.toHaveBeenCalled();
    const models = sync('server-models-updated');
    ready.resolve();
    await Promise.all([switching, models]);
    expect(await nextTurn).toBe(true);
    expect(apply).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps a failed reset blocked until a successful retry and checks connector authorization', async () => {
    const { store, deps, change, refresh } = await fixture();
    const apply = vi.fn().mockResolvedValue({ success: false, error: 'host unavailable' });
    const sync = createDshAccountConfigSync(new RemoteAccountTransition(), apply);
    const connect = vi.fn().mockResolvedValue({ success: true, mcpServerConnected: true });
    deps.publish.mockImplementation(createTeamMcpPublisher(sync, connect));
    expect(await change()).toEqual({ success: true });
    const id = store.servers[0].id;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    store.reset();
    expect(await store.readyForTurn(refresh)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[TeamMcp] Runtime sync failed'));
    apply.mockResolvedValue({ success: true });
    expect(await store.readyForTurn(refresh)).toBe(true);
    connect.mockResolvedValue({ success: true, mcpServerConnected: true, needsReauthMcpIds: [id] });
    expect(await deps.publish(id)).toBe(false);
  });

  it('isolates members, teams and server environments and cancels pending login on logout', async () => {
    const { ctx, deps, store, refresh, change } = await fixture();
    await change();
    ctx.memberId++;
    expect(store.servers).toEqual([]);
    expect((await refresh()).context?.mcpInstalls).toEqual([]);
    ctx.memberId--;
    ctx.enterpriseId++;
    expect((await refresh()).context?.mcpInstalls).toEqual([]);
    ctx.enterpriseId--;
    deps.origin = () => 'production';
    expect((await refresh()).context?.mcpInstalls).toEqual([]);
    expect((await change(true, undefined, async (_, signal) => {
      store.reset();
      expect(signal.aborted).toBe(true);
      return 3;
    })).success).toBe(false);
    expect(store.servers).toEqual([]);
  });

  it('rolls back empty discovery and failed registration, blocking turns until removal is synced', async () => {
    const { deps, store, refresh, change } = await fixture();
    expect((await change(true, undefined, async () => 0)).reason).toBe('connection');
    deps.publish.mockResolvedValue(false);
    expect((await change()).reason).toBe('sync');
    expect(store.servers).toEqual([]);
    expect(await store.readyForTurn(refresh)).toBe(false);
    deps.publish.mockResolvedValue(true);
    expect(await store.readyForTurn(refresh)).toBe(true);
    expect((await refresh()).context?.mcpInstalls).toEqual([]);
  });

  it('does not rewrite or republish on repeated policy refreshes', async () => {
    const { deps, store, change, refresh } = await fixture();
    await change();
    const writes = vi.spyOn(fs, 'writeFileSync');
    for (let i = 0; i < 1000; ++i) await refresh();
    expect(writes).not.toHaveBeenCalled();
    expect(deps.publish).toHaveBeenCalledTimes(1);
    expect(store.servers).toHaveLength(1);
  });

  it('preserves an unreadable or newer installation file across startup', async () => {
    const { store, deps, change, refresh } = await fixture();
    await change();
    const dir = path.join(deps.userData(), 'team-mcp');
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    for (const data of ['{', '{"format":2}', ' '.repeat(4 * 1024 * 1024 + 1)]) {
      store.reset();
      fs.writeFileSync(file, data);
      await refresh();
      expect(store.servers).toHaveLength(0);
      expect((await change()).reason).toBe('sync');
      expect(fs.readFileSync(file, 'utf8')).toEqual(data);
    }
  });

  it('rolls back a locked destination and cleans up temporary files', async () => {
    const { store, change, deps, refresh } = await fixture();
    const locked = () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }); };
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(locked);
    expect((await change()).reason).toBe('sync');
    expect(store.servers).toHaveLength(0);
    expect(fs.readdirSync(path.join(deps.userData(), 'team-mcp'))).toEqual([]);
    expect((await change()).success).toBe(true);
    rename.mockImplementationOnce(locked);
    expect((await change(null)).success).toBe(false);
    expect((await refresh()).context?.mcpInstalls?.[0]?.enabled).toBe(true);
    expect(store.servers).toHaveLength(1);
    expect((await change(null)).success).toBe(true);
  });

  it('aborts pending authorization, ignores late results and allows another attempt', async () => {
    const { store, refresh, change } = await fixture();
    const cancel = new AbortController();
    const result = await store.change({ connector: base, enterpriseId: 1, memberId: 2, enabled: true },
      refresh, async (_, signal) => {
        expect((await change()).reason).toBe('busy');
        cancel.abort();
        expect(signal.aborted).toBe(true);
        return 1;
      }, cancel.signal);
    expect(result.reason).toBe('changed');
    expect(store.servers).toHaveLength(0);
    expect((await change()).success).toBe(true);
  });

  it('requires a new login on OAuth expiry without affecting unrelated records', async () => {
    const { store, refresh, change } = await fixture({ ...base, auth: 'oauth' });
    await change();
    store.needsReauth(['other']);
    expect(store.servers).toHaveLength(1);
    store.needsReauth([store.servers[0].id]);
    expect((await refresh()).context?.mcpInstalls?.[0]?.enabled).toBe(false);
    expect(store.servers).toHaveLength(0);
    expect((await change()).success).toBe(true);
  });

  it('withdraws tools on a failed refresh and only restores them after a fresh policy', async () => {
    const { store, refresh, change } = await fixture();
    await change();
    expect(await store.readyForTurn(async () => { throw new Error('offline'); })).toBe(true);
    expect(store.servers).toHaveLength(0);
    await refresh();
    expect(store.servers).toHaveLength(1);
  });
});
