import { PluginPanelSource } from './pluginPanel';
import { isValidSidebarTabId } from './sessionExtensions';

export const WebUiSource = {
  ...PluginPanelSource,
  Catalog: 'plugin-discovery',
  Prewarm: 'legacy-prewarm',
  HomeChat: 'legacy-home',
  History: 'legacy-history',
  Workbench: 'legacy-workbench',
  PluginPage: 'plugin-page',
  PluginSettings: 'plugin-settings',
  Permissions: 'computer-use-permissions',
  SessionExtension: 'session-extension',
  Expanded: 'legacy-expand',
  Install: 'plugin-install',
  Menu: 'plugin-menu',
  Details: 'plugin-details',
  RecoveryWindow: 'legacy-recovery-window',
} as const;
export type WebUiSource = typeof WebUiSource[keyof typeof WebUiSource];

export const WebUiSurface = {
  Background: 'background', Chat: 'chat', Panel: 'panel', Embed: 'embed', Window: 'window',
} as const;
export type WebUiSurface = typeof WebUiSurface[keyof typeof WebUiSurface];

export const WebUiPhase = {
  Request: 'request', Mounted: 'mounted', Failed: 'failed', Tab: 'tab', Retry: 'retry', Reload: 'reload', Closed: 'closed',
} as const;
export type WebUiPhase = typeof WebUiPhase[keyof typeof WebUiPhase];
export const WEB_UI_LOG_TAG = 'DshWebUI';

// Never stringify a navigation request. Even plugin titles and error messages
// may include a local path, prompt or authenticated URL.
export function webUiDiagnostic(surface: WebUiSurface, source: WebUiSource, phase: WebUiPhase, target?: string) {
  const parts = [`surface=${surface}`, `source=${source}`, `phase=${phase}`];
  if (isValidSidebarTabId(target) && /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:[/:][\w.-]+)?$/.test(target)
    && !target.includes('..') && !/^(?:session-|[\da-f]{8}-)/i.test(target)) parts.push('target=' + target);
  return parts.join(' ');
}
