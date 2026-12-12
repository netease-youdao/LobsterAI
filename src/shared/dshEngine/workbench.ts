// Only the native shell can request a navigation. The DSH page can report UI state.
export const WorkbenchIpc = {
  Open: 'dshHost:workbench:open',
  Resize: 'dshHost:workbench:resize',
  Hide: 'dshHost:workbench:hide',
  Detach: 'dshHost:workbench:detach',
  Commands: 'dshHost:workbench:commands',
  ToolGroups: 'dshHost:workbench:toolGroups',
  ModelSource: 'dshHost:workbench:modelSource',
  Closed: 'dshHost:workbench:closed',
  Navigate: 'dshHost:workbench:navigate',
  Ready: 'dshHost:workbench:ready',
  Reply: 'dshHost:workbench:reply',
} as const;

export interface WorkbenchTab {
  id: string;
  title: string;
}

export interface WorkbenchRequest {
  viewId: string;
  coworkSessionId: string;
  top: number;
  tabId?: string;
}

export interface WorkbenchResult {
  ok: boolean;
  tabs?: WorkbenchTab[];
  tabMissing?: boolean;
}

export const PluginToolMode = { Auto: 'auto', Always: 'always', Hidden: 'hidden' } as const;
export type PluginToolMode = typeof PluginToolMode[keyof typeof PluginToolMode];
export const PluginToolId = { Pencil: 'openpencil', Game: 'game-studio' } as const;
export type PluginToolId = typeof PluginToolId[keyof typeof PluginToolId];

export interface PluginToolChoice {
  id: PluginToolId;
  mode: PluginToolMode;
  open: boolean;
}

// A snapshot of the currently selected model, never a payment receipt.
export const WorkbenchModelSource = {
  Plan: 'plan', Configured: 'configured', Independent: 'independent', Unknown: 'unknown',
} as const;
export type WorkbenchModelSource = typeof WorkbenchModelSource[keyof typeof WorkbenchModelSource];

export interface WorkbenchApi {
  modelSource(viewId: string): Promise<WorkbenchModelSource>;
  toolGroups(viewId: string, id?: PluginToolId, mode?: PluginToolMode): Promise<PluginToolChoice[] | null>;
  open(request: WorkbenchRequest): Promise<WorkbenchResult>;
  resize(viewId: string, top: number): void;
  hide(viewId: string): void;
  detach(viewId: string): Promise<boolean>;
  commands(viewId: string): Promise<string[] | null>;
  onClosed(listener: (viewId: string) => void): () => void;
}

export interface WorkbenchNavigation {
  id: string;
  sessionId: string;
  tabId?: string;
}
