import { DshPluginPanelKind } from './hostConstants';
import { isValidSessionExtensionId, isValidSidebarTabId, SessionExtensionKind } from './sessionExtensions';

// Mirrored by the uncompiled DSH workbench client. Only plain navigation
// metadata crosses the boundary, never components, callbacks, URLs or paths.
export const PluginSlotKind = {
  ...DshPluginPanelKind,
  ...SessionExtensionKind,
  Workbench: 'workbench',
} as const;
export type PluginSlotKind = typeof PluginSlotKind[keyof typeof PluginSlotKind];

export interface RuntimePluginSlot {
  module: string;
  kind: PluginSlotKind;
  id: string;
  label?: string;
  order?: number;
  sidebar?: boolean;
}

export interface DshPluginPanel {
  panelModule: string;
  panelId: string;
  panelKind: DshPluginPanelKind;
  label?: string;
  order?: number;
  sidebar?: boolean;
}

const kinds = new Set<string>(Object.values(PluginSlotKind));
const moduleName = /^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*$/;
const panelKey = /^[\w@][\w@./:-]{0,159}$/;
const reserved = new Map<PluginSlotKind, Set<string>>([
  [PluginSlotKind.Main, new Set(['conversation', 'plugins'])],
  [PluginSlotKind.PluginsTab, new Set(['installed'])],
  [PluginSlotKind.SettingsSection, new Set(['general', 'account', 'models', 'plugins', 'agent-presets', 'archived-sessions'])],
]);

// Apply the same bounds before IPC and again in main. An absent field is a
// partial session report, whereas [] explicitly revokes all previous entries.
export function sanitizePluginSlots(value: unknown): RuntimePluginSlot[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: RuntimePluginSlot[] = [];
  const seen = new Set<string>();
  for (const raw of value.slice(0, 512)) {
    if (!raw || typeof raw !== 'object') continue;
    const { module, kind, id, order, label, sidebar } = raw;
    if (typeof module !== 'string' || module.length > 256 || !moduleName.test(module)
      || module.startsWith('@lobsterai/') || module.split('/').some(part => part === '.' || part === '..')
      || !kinds.has(kind) || typeof id !== 'string' || !panelKey.test(id) || reserved.get(kind)?.has(id)) continue;
    if (kind === PluginSlotKind.ConversationView && !isValidSessionExtensionId(id)) continue;
    if (kind === PluginSlotKind.RightSidebarTab && !isValidSidebarTabId(id)) continue;
    const key = JSON.stringify([module, kind, id]);
    if (seen.has(key)) continue;
    seen.add(key);
    const text = typeof label === 'string' ? label.slice(0, 160).replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) : '';
    result.push({
      module, kind, id,
      ...(text ? { label: text } : {}),
      ...(typeof order === 'number' && Number.isFinite(order) ? { order } : {}),
      ...(sidebar === true && kind === PluginSlotKind.Main ? { sidebar: true } : {}),
    });
  }
  return result;
}
