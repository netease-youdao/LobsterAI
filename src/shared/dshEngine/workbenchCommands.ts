// Only the trusted desktop composer can send command lines. The host resolves
// the agent from the selected desktop task, a mounted preview or its own home draft.
export const WorkbenchCommandScope = { Home: 'home', Session: 'session', Desktop: 'desktop' } as const;
export type WorkbenchCommandTarget =
  | { scope: typeof WorkbenchCommandScope.Home; cwd: string; agentPreset?: string }
  | { scope: typeof WorkbenchCommandScope.Desktop; sessionId: string }
  | { scope: typeof WorkbenchCommandScope.Session; sessionId: string; viewId: string };

export interface WorkbenchCommand {
  name: string;
  description: string;
  skill?: boolean;
  acceptsAttachments?: boolean;
  hint?: string;
}

export interface WorkbenchCommandFiles {
  stageIds: string[];
  images: Array<{ name: string; mimeType: string; base64Data: string }>;
}

export interface WorkbenchCommandResult {
  ok: boolean;
  text?: string;
}

// Keep the DSH grammar in sync with dsh-commands.parseCommand. In particular,
// paths such as /Users/me and /usr/bin are ordinary prompts.
export const WORKBENCH_COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u;
export const PRODUCT_COMMANDS = ['plan', 'goal', 'btw'] as const;
export function workbenchCommandName(line: string): string | undefined {
  const name = /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u.exec(line)?.[1];
  return name && !PRODUCT_COMMANDS.some(command => command === name) ? name : undefined;
}
