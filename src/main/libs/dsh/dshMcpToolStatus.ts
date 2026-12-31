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

interface ServerView {
  name: string;
  configured: boolean;
  transport?: string;
  status?: DshMcpToolHealth;
}

// The standard manager's serverConnected flag excludes the legacy SSE bridge.
export function mcpSyncConnected(result: Record<string, unknown>, name?: string): boolean {
  if (result.serverConnected === true) return true;
  if (!name || !Array.isArray(result.statuses)) return false;
  return result.statuses.some((entry: ServerView) => entry?.transport === 'sse'
    && entry.name === name && entry.configured && classifyMcpTools(entry.status) === McpToolStatus.Ready);
}

// One bounded check for all restored connectors, only before their first turn.
// An offline service must not indefinitely delay other tools or regular chat.
export async function waitForRestoredMcpTools(
  names: string[],
  readHealth: (signal: AbortSignal) => Promise<{ mcpServers: ServerView[] }>,
): Promise<void> {
  if (!names.length) return;
  const deadline = AbortSignal.timeout(2000);
  try {
    for (const delay of [0, 50, 100, 200, 400, 800]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (deadline.aborted) break;
      const { mcpServers } = await readHealth(deadline);
      const states = new Map(mcpServers.filter(s => s.configured).map(s => [s.name, s.status]));
      if (names.every(name => {
        const state = states.get(name);
        return state && (state.state === 'connected' || state.state === 'failed'
          || state.state === 'disabled' || state.state === 'waiting-credentials');
      })) return;
    }
  } catch {
    // The runtime can restart while a health request is in flight.
  }
  console.warn(`[TeamMcp] Restored tools not ready count=${names.length}`);
}
