import { expect, test } from 'vitest';

import { McpToolStatus } from '../../../shared/mcp/constants';
import { classifyMcpTools } from './dshMcpToolStatus';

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
