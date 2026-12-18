import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { McpAuthMode } from '../../shared/mcp/auth';
import { McpManagedProvider, QICHACHA_SERVICES } from '../../shared/mcp/constants';
import { buildDshMcpServerSpecs } from '../libs/dsh/dshProviderSync';
import { McpOAuthManager } from './mcpOAuthManager';
import { McpStore, normalizeMcpToolFilter } from './mcpStore';
import { connectQichachaBundle } from './qichachaMcpAuth';

describe('McpStore', () => {
  let db: Database.Database | undefined;
  let store: McpStore;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        transport_type TEXT NOT NULL DEFAULT 'stdio',
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE mcp_launch_resolutions (
        server_id TEXT PRIMARY KEY,
        resolver_kind TEXT NOT NULL,
        source_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,
        package_name TEXT,
        requested_version TEXT,
        resolved_version TEXT,
        install_dir TEXT,
        command TEXT,
        args_json TEXT,
        env_json TEXT,
        error TEXT,
        installed_at INTEGER,
        resolved_at INTEGER,
        last_probe_at INTEGER,
        last_probe_status TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
    store = new McpStore(db);
  });

  afterEach(() => {
    db?.close();
    db = undefined;
  });

  test('commits Qichacha credentials per resource only after consent for the whole bundle', async () => {
    const credentials = new Map<string, string>();
    const oauth = new McpOAuthManager({ storage: {
      get: key => credentials.get(key) ?? null,
      set: (key, value) => { credentials.set(key, value); },
      delete: key => { credentials.delete(key); },
    } });
    const legacy = store.createServer({
      name: 'qcc-company', description: '', transportType: 'http', url: 'https://agent.qcc.com/mcp/company/stream',
      registryId: McpManagedProvider.Qichacha, headers: { Authorization: 'Bearer legacy-key' },
    });
    const login = (failOnHistory: boolean) => connectQichachaBundle(store, oauth, new AbortController().signal,
      async (serverId, { resource }) => {
        if (failOnHistory && resource.endsWith('/history/stream')) throw new Error('Consent denied');
        return { serverId, resource, accessToken: 'mock-' + serverId, tokenType: 'Bearer', updatedAt: 1 };
      });
    await expect(login(true)).rejects.toThrow('Consent denied');
    expect(store.listServers().map(server => server.id)).toEqual([legacy.id]);
    expect(credentials.size).toBe(0);
    await login(false);
    expect(store.listServers()).toHaveLength(QICHACHA_SERVICES.length);
    for (const server of store.listServers()) {
      if (server.id === legacy.id) {
        expect(server.headers).toEqual(legacy.headers);
      } else {
        expect(server.auth).toBe(McpAuthMode.OAuth);
        expect(oauth.getToken(server.id)?.resource).toBe(server.url);
      }
    }
    await connectQichachaBundle(store, oauth, new AbortController().signal, () => {
      throw new Error('Already connected services should not need consent again');
    });
    expect(store.listServers()).toHaveLength(QICHACHA_SERVICES.length);
  });

  test('keeps connector credentials and timeouts, and drops credentials on a switch to stdio', () => {
    const server = store.createServer({
      name: 'baidu-maps',
      description: '',
      transportType: 'http',
      url: 'https://mcp.map.baidu.com/mcp?ak=abc',
      tokenValues: { BAIDU_MAP_AK: 'abc', IGNORED: 42 as unknown as string },
      requestTimeoutMs: 60000,
      connectionTimeoutMs: -1,
      isBuiltIn: true,
      registryId: 'baidu-maps',
    });
    expect(server.tokenValues).toEqual({ BAIDU_MAP_AK: 'abc' });
    expect(server.requestTimeoutMs).toBe(60000);
    expect(server.connectionTimeoutMs).toBeUndefined();

    const updated = store.updateServer(server.id, { tokenValues: { BAIDU_MAP_AK: 'next' } });
    expect(updated?.tokenValues).toEqual({ BAIDU_MAP_AK: 'next' });
    expect(updated?.requestTimeoutMs).toBe(60000);

    const stdio = store.updateServer(server.id, { transportType: 'stdio', command: 'node' });
    expect(stdio?.tokenValues).toBeUndefined();
    expect(stdio?.url).toBeUndefined();
  });

  test('clears remote headers when update passes an empty headers object', () => {
    const server = store.createServer({
      name: 'remote',
      description: '',
      transportType: 'http',
      url: 'https://mcp.example.com',
      headers: {
        Authorization: 'Bearer token',
        'X-Tenant-Id': 'tenant-123',
      },
    });

    const updated = store.updateServer(server.id, { headers: {} });

    expect(updated?.headers).toBeUndefined();
    expect(updated?.url).toBe('https://mcp.example.com');
  });

  test('roundtrips toolFilter and supportsParallelToolCalls, surviving unrelated updates', () => {
    const server = store.createServer({
      name: 'docs-server',
      description: '',
      transportType: 'http',
      url: 'https://mcp.example.com/mcp',
      toolFilter: { include: ['doc.get', ' sheet.* ', ''], exclude: [] },
      supportsParallelToolCalls: true,
    });

    // Normalized on write: names are trimmed, blanks dropped, and an empty exclude list is not stored.
    expect(server.toolFilter).toEqual({ include: ['doc.get', 'sheet.*'] });
    expect(server.supportsParallelToolCalls).toBe(true);

    // Updating an unrelated field must keep both knobs; updateServer rebuilds the record field by field.
    const updated = store.updateServer(server.id, { description: 'renamed' });
    expect(updated?.toolFilter).toEqual({ include: ['doc.get', 'sheet.*'] });
    expect(updated?.supportsParallelToolCalls).toBe(true);

    // An all-empty filter clears the setting.
    const cleared = store.updateServer(server.id, { toolFilter: { include: [], exclude: [] } });
    expect(cleared?.toolFilter).toBeUndefined();
  });

  test('preserves upgraded legacy mcp_servers toolFilter rows verbatim into buildDshMcpServerSpecs', async () => {
    const now = Date.now();
    db!.prepare(
      `INSERT INTO mcp_servers (id, name, description, enabled, transport_type, config_json, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
    ).run(
      'legacy-row-1',
      'Legacy Filter Demo',
      'Migrated from OpenClaw',
      'stdio',
      JSON.stringify({
        command: 'node',
        args: ['demo-mcp.mjs'],
        toolFilter: {
          include: ['allowed_echo', 'sheet.*'],
          exclude: ['blocked_secret'],
        },
      }),
      now,
      now,
    );

    const enabled = store.getEnabledServers();
    expect(enabled).toHaveLength(1);
    expect(enabled[0].toolFilter).toEqual({
      include: ['allowed_echo', 'sheet.*'],
      exclude: ['blocked_secret'],
    });

    const { servers } = await buildDshMcpServerSpecs(enabled);
    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({
      name: 'legacy-filter-demo',
      transport: 'stdio',
      command: 'node',
      args: ['demo-mcp.mjs'],
      toolFilter: {
        include: ['allowed_echo', 'sheet.*'],
        exclude: ['blocked_secret'],
      },
    });
  });

  test('roundtrips the OAuth auth mode and clears it on demand or when switching to stdio', () => {
    const server = store.createServer({
      name: 'oauth-server',
      description: '',
      transportType: 'http',
      url: 'https://mcp.example.com/mcp',
      auth: 'oauth',
    });
    expect(server.auth).toBe('oauth');

    // Unrelated updates keep the mode; an explicit `none` turns it off.
    expect(store.updateServer(server.id, { description: 'renamed' })?.auth).toBe('oauth');
    expect(store.updateServer(server.id, { auth: 'none' })?.auth).toBeUndefined();

    store.updateServer(server.id, { auth: 'oauth' });
    const stdio = store.updateServer(server.id, { transportType: 'stdio', command: 'npx', args: ['-y', 'x'] });
    expect(stdio?.auth).toBeUndefined();
  });

  test('drops stale remote fields when switching to stdio', () => {
    const server = store.createServer({
      name: 'switchable',
      description: '',
      transportType: 'http',
      url: 'https://mcp.example.com',
      headers: { Authorization: 'Bearer token' },
    });

    const updated = store.updateServer(server.id, {
      transportType: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { API_KEY: 'key' },
    });

    expect(updated).toMatchObject({
      transportType: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { API_KEY: 'key' },
    });
    expect(updated?.url).toBeUndefined();
    expect(updated?.headers).toBeUndefined();
  });

  test('drops stale stdio fields when switching to remote', () => {
    const server = store.createServer({
      name: 'stdio-server',
      description: '',
      transportType: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { API_KEY: 'key' },
    });

    const updated = store.updateServer(server.id, {
      transportType: 'sse',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer token' },
    });

    expect(updated).toMatchObject({
      transportType: 'sse',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer token' },
    });
    expect(updated?.command).toBeUndefined();
    expect(updated?.args).toBeUndefined();
    expect(updated?.env).toBeUndefined();
  });

  test('rejects invalid stdio commands on create', () => {
    expect(() =>
      store.createServer({
        name: 'invalid-stdio',
        description: '',
        transportType: 'stdio',
        command: 'npx -y evil',
      }),
    ).toThrow(/arguments must be listed separately/);
    expect(store.listServers()).toEqual([]);
  });

  test('rejects invalid stdio commands on update without changing the record', () => {
    const server = store.createServer({
      name: 'valid-stdio',
      description: '',
      transportType: 'stdio',
      command: 'node',
      args: ['server.js'],
    });

    expect(() => store.updateServer(server.id, { command: 'node; calc' })).toThrow(
      /shell metacharacters/,
    );
    expect(store.getServer(server.id)).toMatchObject({
      command: 'node',
      args: ['server.js'],
    });
  });

  test('skips legacy invalid stdio servers in enabled server resolution', () => {
    db!.exec(`
      INSERT INTO mcp_servers (id, name, description, enabled, transport_type, config_json, created_at, updated_at)
      VALUES ('legacy-invalid', 'Legacy Invalid', '', 1, 'stdio', '{"command":"npx -y evil","args":[]}', 1, 1)
    `);

    expect(store.getEnabledServers()).toEqual([]);
    expect(store.listServers()).toHaveLength(1);
  });
});

// Pure function, independent of sqlite: still runs when the better-sqlite3 native
// binding is built for the Electron ABI and the store tests above are skipped.
describe('normalizeMcpToolFilter', () => {
  test('trims names, drops empties, and collapses an all-empty filter to undefined', () => {
    expect(normalizeMcpToolFilter(undefined)).toBeUndefined();
    expect(normalizeMcpToolFilter({})).toBeUndefined();
    expect(normalizeMcpToolFilter({ include: ['', '  '], exclude: [] })).toBeUndefined();
    expect(normalizeMcpToolFilter({ include: [' doc.get ', 'sheet.*', ''] }))
      .toEqual({ include: ['doc.get', 'sheet.*'] });
    expect(normalizeMcpToolFilter({ exclude: ['dangerous_delete'] }))
      .toEqual({ exclude: ['dangerous_delete'] });
  });
});
