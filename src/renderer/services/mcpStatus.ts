import type { McpIpcChannel } from '../../shared/mcp/constants';

// Main-process IPC registrations live for the lifetime of the Electron process.
// A newer renderer can be running against the previous set during development.
const missingHandlers = new Set<McpIpcChannel>();

export async function readOptionalMcpStatus<T>(
  channel: McpIpcChannel,
  read: () => Promise<T> | undefined,
): Promise<T | undefined> {
  if (missingHandlers.has(channel)) return undefined;
  try {
    return await read();
  } catch (error) {
    if (!String(error).includes(`No handler registered for '${channel}'`)) throw error;
    missingHandlers.add(channel);
    return undefined;
  }
}
