import { McpToolStatus } from '../../../shared/mcp/constants';

export interface DshMcpToolHealth {
  state: string;
  toolCount?: number;
  lastError?: string;
}

export function classifyMcpTools(status?: DshMcpToolHealth): McpToolStatus {
  if (status?.state === 'connected') {
    return (status.toolCount ?? 0) > 0 ? McpToolStatus.Ready : McpToolStatus.Unavailable;
  }
  if (status?.state === 'reconnecting' || status?.state === 'failed') {
    // DSH exposes the failed handshake as diagnostic text, not a numeric HTTP status.
    if (/\bHTTP 401\b/i.test(status.lastError ?? '')) return McpToolStatus.RequiresAuthorization;
  }
  if (status?.state === 'connecting' || status?.state === 'reconnecting') return McpToolStatus.Connecting;
  return McpToolStatus.Unavailable;
}
