import { expect, test } from 'vitest';

import { McpToolStatus } from '../../../shared/mcp/constants';
import { classifyMcpTools, mcpSyncConnected, waitForRestoredMcpTools } from './dshMcpToolStatus';

test('distinguishes a rejected MCP grant from startup, transport failure and an empty tool list', () => {
  const lastError = 'SdkHttpError: Version negotiation failed: the server requires authorization (HTTP 401)';
  expect(classifyMcpTools({ state: 'reconnecting', lastError })).toBe(McpToolStatus.RequiresAuthorization);
  expect(classifyMcpTools({ state: 'failed', lastError })).toBe(McpToolStatus.RequiresAuthorization);
  expect(classifyMcpTools({ state: 'reconnecting', lastError: 'connection timed out' })).toBe(McpToolStatus.Connecting);
  expect(classifyMcpTools({ state: 'connecting' })).toBe(McpToolStatus.Connecting);
  expect(classifyMcpTools({ state: 'failed', lastError: 'HTTP 503' })).toBe(McpToolStatus.Unavailable);
  expect(classifyMcpTools({ state: 'connected', toolCount: 0 })).toBe(McpToolStatus.Unavailable);
  expect(classifyMcpTools({ state: 'connected', toolCount: 3 })).toBe(McpToolStatus.Ready);
});

test('only treats the matching configured SSE server with tools as ready', () => {
  const item = { name: 'docs', transport: 'sse', configured: true, status: { state: 'connected', toolCount: 1 } };
  expect(mcpSyncConnected({ statuses: [item] }, 'docs')).toBe(true);
  expect(mcpSyncConnected({ statuses: [item] }, 'other')).toBe(false);
  expect(mcpSyncConnected({ statuses: [{ ...item, configured: false }] }, 'docs')).toBe(false);
  expect(mcpSyncConnected({ statuses: [{ ...item, transport: 'http' }] }, 'docs')).toBe(false);
  expect(mcpSyncConnected({ serverConnected: true }, 'docs')).toBe(true);
});

test('checks all restored servers together, tolerates terminal failures and stops once settled', async () => {
  let calls = 0;
  await waitForRestoredMcpTools(['docs', 'search'], async () => {
    calls++;
    return { mcpServers: [
      { name: 'docs', configured: true, status: { state: calls === 1 ? 'connecting' : 'connected' } },
      { name: 'search', configured: true, status: { state: 'failed' } },
    ] };
  });
  expect(calls).toBe(2);
});
