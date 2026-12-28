import { afterEach, describe, expect, test, vi } from 'vitest';

import { McpAuthMode } from '../../shared/mcp/auth';
import { McpManagedConnection } from '../../shared/mcp/constants';
import { createMcpLaunchSourceFingerprint, McpLaunchResolutionStatus, McpLaunchResolverKind } from './mcpLaunchResolution';
import { McpRuntime } from './mcpRuntime';
import type { McpServerRecord, McpStore } from './mcpStore';

const TEST_USER_DATA = process.cwd();

vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => process.cwd()),
    getName: vi.fn(() => 'LobsterAI'),
    getPath: vi.fn((name: string) => (name === 'userData' ? TEST_USER_DATA : '')),
    isPackaged: false,
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
}));

const mockEnabledServers: unknown[] = [];

vi.mock('./mcpStore', () => ({
  McpStore: class {
    getEnabledServers(): unknown[] {
      return mockEnabledServers;
    }
  },
}));

test('holds a chat turn until DSH acknowledges a managed MCP connection', async () => {
  const server: McpServerRecord = {
    id: 'context7',
    name: 'Context7',
    description: '',
    enabled: true,
    transportType: 'stdio',
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp'],
    isBuiltIn: true,
    createdAt: 1,
    updatedAt: 1,
  };
  const resolution = {
    serverId: server.id,
    sourceFingerprint: createMcpLaunchSourceFingerprint(server),
    resolverKind: McpLaunchResolverKind.Npx,
    status: McpLaunchResolutionStatus.Ready,
    command: 'node',
    args: ['context7.js'],
    updatedAt: 2,
  };
  server.launchResolution = resolution;
  const store = {
    getServer: vi.fn(() => server),
    listServers: vi.fn(() => [server]),
    getLaunchResolution: vi.fn(() => resolution),
  };
  const { promise, resolve } = Promise.withResolvers<{
    success: boolean;
    changed: boolean;
    mcpServerConnected: boolean;
  }>();
  const syncOpenClawConfig = vi.fn(() => promise);
  const runtime = new McpRuntime({ getStore: vi.fn(), syncOpenClawConfig });
  vi.spyOn(runtime, 'getStore').mockReturnValue(store as unknown as McpStore);

  runtime.ensureLaunchResolution(server.id, 'mcp-server-enabled');
  expect(runtime.getDisplayServers()[0].runtimeConnection).toBe(McpManagedConnection.Connecting);
  const controller = new AbortController();
  const proceeded = vi.fn();
  const ongoingTurn = runtime.waitForPendingLaunchConnections(controller.signal).then(proceeded);
  await Promise.resolve();
  expect(syncOpenClawConfig).toHaveBeenCalledWith(expect.objectContaining({ waitForMcpServerId: server.id }));
  expect(proceeded).not.toHaveBeenCalled();

  const cancelled = new AbortController();
  const cancelledTurn = runtime.waitForPendingLaunchConnections(cancelled.signal);
  cancelled.abort();
  await cancelledTurn;
  expect(runtime.getDisplayServers()[0].runtimeConnection).toBe(McpManagedConnection.Connecting);

  resolve({ success: true, changed: true, mcpServerConnected: true });
  await ongoingTurn;
  expect(proceeded).toHaveBeenCalledOnce();
  expect(runtime.getDisplayServers()[0].runtimeConnection).toBe(McpManagedConnection.Connected);
});

describe('McpRuntime resolved server metadata', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('carries real SQLite server.id and timeouts across raw stdio, optimized stdio, and remote servers', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const enabledServers: McpServerRecord[] = [
      {
        id: 'uuid-raw-stdio',
        name: '高德地图',
        description: '',
        enabled: true,
        transportType: 'stdio',
        command: 'node',
        args: ['server.js'],
        requestTimeoutMs: 75_000,
        connectionTimeoutMs: 12_000,
        isBuiltIn: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'uuid-npx-opt',
        name: 'Context7',
        description: '',
        enabled: true,
        transportType: 'stdio',
        command: 'npx',
        args: ['-y', '@upstash/context7-mcp'],
        requestTimeoutMs: 90_000,
        connectionTimeoutMs: 25_000,
        isBuiltIn: false,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: 'uuid-remote-http',
        name: 'Linear Remote',
        description: '',
        enabled: true,
        transportType: 'http',
        url: 'https://mcp.linear.app/mcp',
        headers: { 'X-Client': 'lobsterai' },
        auth: McpAuthMode.OAuth,
        requestTimeoutMs: 120_000,
        connectionTimeoutMs: 30_000,
        isBuiltIn: false,
        createdAt: 3,
        updatedAt: 3,
      },
    ];

    const runtime = new McpRuntime({
      getStore: () => ({ get: () => undefined, set: () => {}, getDatabase: () => ({}) }) as never,
      syncOpenClawConfig: vi.fn(async () => ({ success: true, changed: false })),
    });
    vi.spyOn(runtime, 'getStore').mockReturnValue({
      getEnabledServers: () => enabledServers,
    } as never);
    vi.spyOn(runtime, 'getLaunchResolverManager').mockReturnValue({
      canOptimize: (srv: McpServerRecord) => srv.id === 'uuid-npx-opt',
      getReadyResolution: (srv: McpServerRecord) => (
        srv.id === 'uuid-npx-opt'
          ? {
            serverId: srv.id,
            resolverKind: McpLaunchResolverKind.Npx,
            sourceFingerprint: 'fp',
            status: McpLaunchResolutionStatus.Ready,
            command: '/electron/node',
            args: ['/userData/mcp-packages/uuid-npx-opt/bin.js'],
            updatedAt: 1,
          }
          : undefined
      ),
    } as never);

    const resolved = await runtime.refreshResolvedServersCache();
    expect(resolved).toHaveLength(3);
    expect(resolved[0]).toMatchObject({
      id: 'uuid-raw-stdio',
      name: '高德地图',
      transportType: 'stdio',
      requestTimeoutMs: 75_000,
      connectionTimeoutMs: 12_000,
    });
    expect(resolved[1]).toMatchObject({
      id: 'uuid-npx-opt',
      name: 'Context7',
      transportType: 'stdio',
      command: '/electron/node',
      args: ['/userData/mcp-packages/uuid-npx-opt/bin.js'],
      requestTimeoutMs: 90_000,
      connectionTimeoutMs: 25_000,
    });
    expect(resolved[2]).toMatchObject({
      id: 'uuid-remote-http',
      name: 'Linear Remote',
      transportType: 'http',
      url: 'https://mcp.linear.app/mcp',
      auth: McpAuthMode.OAuth,
      requestTimeoutMs: 120_000,
      connectionTimeoutMs: 30_000,
    });
  });
});

describe('McpRuntime resolved server IDs', () => {
  afterEach(() => {
    mockEnabledServers.length = 0;
  });

  test('preserves SQLite server.id on resolved remote OAuth servers', async () => {
    mockEnabledServers.push({
      id: 'srv-uuid-1234',
      name: 'Linear OAuth',
      description: 'Remote OAuth server',
      enabled: true,
      transportType: 'http',
      url: 'https://mcp.linear.app/mcp',
      auth: McpAuthMode.OAuth,
      isBuiltIn: false,
      createdAt: 1,
      updatedAt: 1,
    });

    const sqliteStore = {
      get: vi.fn(() => undefined),
      set: vi.fn(),
      getDatabase: vi.fn(() => ({})),
    };
    const runtime = new McpRuntime({
      getStore: () => sqliteStore as never,
      syncOpenClawConfig: vi.fn(async () => ({ success: true, changed: false })),
    });

    const resolved = await runtime.refreshResolvedServersCache();
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      id: 'srv-uuid-1234',
      name: 'Linear OAuth',
      transportType: 'http',
      url: 'https://mcp.linear.app/mcp',
      auth: McpAuthMode.OAuth,
    });
  });
});

describe('McpRuntime remote SSE resolution', () => {
  test('preserves server id, transportType sse, headers, timeouts, and oauth mode', async () => {
    const sqliteStore = {
      get: vi.fn(() => undefined),
      set: vi.fn(),
      getDatabase: vi.fn(() => ({})),
    };
    const runtime = new McpRuntime({
      getStore: () => sqliteStore as never,
      syncOpenClawConfig: vi.fn(async () => ({ success: true, changed: false })),
    });
    vi.spyOn(runtime, 'getStore').mockReturnValue({
      getEnabledServers: () => [
        {
          id: 'srv-uuid-sse-1',
          name: 'Legacy SSE',
          description: '',
          enabled: true,
          transportType: 'sse',
          url: 'https://legacy.example.com/sse',
          headers: { Authorization: 'Bearer tok-123' },
          auth: McpAuthMode.OAuth,
          requestTimeoutMs: 30_000,
          connectionTimeoutMs: 10_000,
          isBuiltIn: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    } as never);

    const servers = await runtime.refreshResolvedServersCache();
    expect(servers).toEqual([
      {
        id: 'srv-uuid-sse-1',
        name: 'Legacy SSE',
        transportType: 'sse',
        url: 'https://legacy.example.com/sse',
        headers: { Authorization: 'Bearer tok-123' },
        auth: McpAuthMode.OAuth,
        requestTimeoutMs: 30_000,
        connectionTimeoutMs: 10_000,
      },
    ]);
  });
});
