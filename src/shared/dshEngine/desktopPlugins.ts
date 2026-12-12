export const DesktopPluginSource = {
  Registry: 'registry',
  GitHub: 'github',
  Directory: 'directory',
  Unknown: 'unknown',
} as const;
export type DesktopPluginSource = typeof DesktopPluginSource[keyof typeof DesktopPluginSource];

export interface DesktopPlugin {
  name: string;
  source: DesktopPluginSource;
  installed: boolean;
  version?: string;
  declaredDsh?: string;
  spec?: string;
}

export interface DesktopPluginList {
  ok: boolean;
  plugins: DesktopPlugin[];
}

export const DESKTOP_PLUGIN_CHANGED = 'desktop-plugin-changed';
