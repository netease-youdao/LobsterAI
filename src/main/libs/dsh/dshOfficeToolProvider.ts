import type { OfficeEditorId, OfficeEditorSpec } from '../../../shared/office/core/officeEditor';
import type { OfficeAgentToolResult } from '../../../shared/office/core/officeFile';
import type { HostToolProvider } from './dshHostBridgeWiring';
import type { DshHostToolDescriptor } from './dshHostManager';

const OFFICE_HOST_TOOL_TIMEOUT_BUFFER_MS = 5_000;

export interface OfficeToolExecutionPort {
  readonly editors: readonly OfficeEditorSpec[];
  callTool(id: OfficeEditorId, tool: string, args: Record<string, unknown>): Promise<OfficeAgentToolResult>;
}

/**
 * Exposes LobsterAI's built-in Office editor tools (`lobster-word`,
 * `lobster-excel`, `lobster-ppt`) directly through DSH's native host tool
 * bridge instead of spawning three separate `ELECTRON_RUN_AS_NODE=1` stdio MCP
 * processes on startup.
 *
 * Tool names keep the `mcp__<serverName>__<toolName>` format so progressive
 * disclosure (`PROGRESSIVE_TOOL_GROUPS`), delivery witness hooks, and prompts
 * continue working identically.
 */
export function createDshOfficeToolProvider(office: OfficeToolExecutionPort): HostToolProvider {
  const routes = new Map<string, { editorId: OfficeEditorId; toolName: string }>();

  const buildDescriptors = (): DshHostToolDescriptor[] => {
    routes.clear();
    const descriptors: DshHostToolDescriptor[] = [];
    for (const spec of office.editors) {
      const serverName = spec.agent.serverName;
      const timeoutMs = spec.agent.timeoutMs + OFFICE_HOST_TOOL_TIMEOUT_BUFFER_MS;
      for (const tool of spec.agent.tools) {
        const fullName = `mcp__${serverName}__${tool.name}`;
        routes.set(fullName, { editorId: spec.id, toolName: tool.name });
        descriptors.push({
          name: fullName,
          description: tool.description,
          inputSchema: tool.inputSchema as Record<string, unknown>,
          timeoutMs,
        });
      }
    }
    return descriptors;
  };

  buildDescriptors();

  return {
    listDescriptors: () => buildDescriptors(),
    async execute(toolName, args) {
      const target = routes.get(toolName);
      if (!target) {
        throw new Error(`Unknown LobsterAI Office tool: ${toolName}`);
      }
      return office.callTool(target.editorId, target.toolName, args);
    },
  };
}
