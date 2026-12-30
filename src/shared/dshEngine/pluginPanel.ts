// Only a presentation hint crosses this boundary. A call id is not an editor
// grant. The plugin must resolve its entry in the authenticated Host projection.
export const PluginResultKind = { Design: 'design', Game: 'game', View: 'view' } as const;
export type PluginResultKind = typeof PluginResultKind[keyof typeof PluginResultKind];

export const PluginPanelSource = {
  ...PluginResultKind,
  Toolbar: 'toolbar', Recovery: 'extension-recovery',
} as const;
export type PluginPanelSource = typeof PluginPanelSource[keyof typeof PluginPanelSource];

export interface PluginPanel {
  source: PluginPanelSource;
  callId?: string;
  seq?: number;
}

export const PLUGIN_PANEL_ARGUMENT = '--lobsterai-plugin-panel';

export function isResultPanel(source: PluginPanelSource) {
  return source === PluginPanelSource.View || source === PluginPanelSource.Design;
}

export function validPluginPanel(input: unknown): input is PluginPanel {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const panel = input as PluginPanel;
  if (!Object.values(PluginPanelSource).includes(panel.source)) return false;
  if (!isResultPanel(panel.source)) return Object.keys(input).length === 1;
  return Object.keys(input).every(key => key === 'source' || key === 'callId' || key === 'seq')
    && typeof panel.callId === 'string' && panel.callId.length > 0 && panel.callId.length <= 256
    && !/[\p{Cc}]/u.test(panel.callId)
    && (panel.seq === undefined || (Number.isSafeInteger(panel.seq) && panel.seq > 0));
}
