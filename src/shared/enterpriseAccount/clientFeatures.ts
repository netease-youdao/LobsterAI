// These IDs are shared with the enterprise console. New task is intentionally not configurable.
export const ClientFeature = {
  ScheduledTasks: 'nav.scheduledTasks',
  Library: 'nav.library',
  Experts: 'nav.experts',
  Kits: 'cap.kits',
  Skills: 'cap.skills',
  Connectors: 'cap.connectors',
  General: 'settings.general',
  Appearance: 'settings.appearance',
  DesktopCompanion: 'settings.desktopCompanion',
  Model: 'settings.model',
  Im: 'settings.im',
  RemoteDevices: 'settings.remoteDevices',
  Browser: 'settings.browserWebAccess',
  Memory: 'settings.coworkMemory',
  Email: 'settings.email',
  Plugins: 'settings.plugins',
  Experimental: 'settings.experimental',
  Shortcuts: 'settings.shortcuts',
  DataPrivacy: 'settings.dataPrivacy',
} as const;

export type ClientFeature = typeof ClientFeature[keyof typeof ClientFeature];
export interface ClientFeaturePolicy { hiddenKeys: ClientFeature[] }

const known = new Set<string>(Object.values(ClientFeature));
export function normalizeClientFeaturePolicy(value: unknown): ClientFeaturePolicy | undefined {
  if (!value || typeof value !== 'object' || !('hiddenKeys' in value)) return undefined;
  const keys = value.hiddenKeys;
  if (!Array.isArray(keys) || !keys.every(key => typeof key === 'string')) return undefined;
  return { hiddenKeys: [...new Set(keys.filter((key): key is ClientFeature => known.has(key)))] };
}
