import { BrowserCredentialLoginTool, BrowserCredentialTimeout } from '../../../shared/browserCredentials/constants';
import { AgentBrowserMcpToolPrefix } from '../../../shared/browserWebAccess/constants';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type { BrowserToolRequest, BrowserToolResponse } from '../mcpBridgeServer';
import type { HostToolProvider } from './dshHostBridgeWiring';

const toolName = AgentBrowserMcpToolPrefix + BrowserCredentialLoginTool.Name;

interface Dependencies {
  session(id: string): { claudeSessionId?: string | null } | null | undefined;
  turnSignal(id: string): AbortSignal | undefined;
  execute(request: BrowserToolRequest, sessionId: string): Promise<BrowserToolResponse>;
}

// The generic MCP stdio transport cannot identify the calling Cowork session. Keep the
// published tool name, but resolve its source through the authenticated native DSH call.
export function createDshBrowserCredentialProvider(deps: Dependencies): HostToolProvider {
  return {
    listDescriptors: () => [{
      name: toolName, timeoutMs: BrowserCredentialTimeout.McpRequest,
      description: 'Sign in to the current website with a saved credential. Approve the account on the desktop. The password stays on the desktop.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        pageId: { type: 'number' }, accountHint: { type: 'string' }, reason: { type: 'string' },
      } },
    }],
    async execute(name, args, ctx) {
      const id = ctx.coworkSessionId;
      const nativeId = ctx.sessionId;
      const persisted = id && deps.session(id)?.claudeSessionId;
      const turn = id && deps.turnSignal(id);
      if (name !== toolName || !id || !nativeId || !ctx.callId || !ctx.signal || !turn
        || (persisted !== nativeId && persisted !== DSH_SESSION_ID_PREFIX + nativeId)) {
        throw new Error('Saved-credential sign-in requires the calling desktop session.');
      }
      const signal = AbortSignal.any([turn, ctx.signal, AbortSignal.timeout(BrowserCredentialTimeout.Bridge)]);
      signal.throwIfAborted();
      return deps.execute({ tool: BrowserCredentialLoginTool.Name, args, signal }, id);
    },
  };
}
