// Join the Host inventory to the active DSH client's slot registrations.
// Session labels can be cached for display. Global navigation is live only.

import { createHash } from 'node:crypto';

import { DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import { PluginSlotKind, type RuntimePluginSlot, sanitizePluginSlots } from '../../../shared/dshEngine/pluginSlots';
import {
  BuiltinSessionViewId,
  DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY,
  type DshPluginSessionCapabilities,
  type LocalizedLabelMap,
  type RuntimeSessionCatalogPayload,
  type SessionExtensionCatalogSnapshot,
  type SessionExtensionItem,
  SessionExtensionKind,
  type SessionExtensionLocale,
  UNATTRIBUTED_HEADER_ACTIONS_ID,
} from '../../../shared/dshEngine/sessionExtensions';
import { projectPluginSlots } from './pluginSlots';
import { sanitizeRuntimeSessionCatalog } from './workbenchPolicy';

const DEFAULT_LOCALE_BUCKET = 'default';
const DEFAULT_PLUGIN_VIEW_ORDER = 100;
const BUILTIN_TRAJECTORY_ORDER = 20;
const BUILTIN_STATS_ORDER = 40;
const BUILTIN_VIEW_IDS = new Set<string>([
  BuiltinSessionViewId.Chat,
  BuiltinSessionViewId.Trajectory,
  BuiltinSessionViewId.Stats,
]);
const BUILTIN_PACKAGE_PREFIX = '@deepseek-ai/';

export interface SessionExtensionKvPort {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
}

export interface RegistryPluginInput {
  name: string;
  managed: boolean;
  modules?: readonly string[];
  enabled: boolean;
  version?: string;
  title?: LocalizedLabelMap;
  activeRowCount?: number;
  health?: DshPluginHealth;
  sessionCapabilities?: DshPluginSessionCapabilities;
}

export interface SyncSessionExtensionsOptions {
  runtimeVersion: string;
  plugins: readonly RegistryPluginInput[];
  safeMode: boolean;
  /** True when `plugins` came from offline/pre-boot fallback rather than the live host. */
  provisional?: boolean;
}

type RuntimeLocaleBucket = SessionExtensionLocale | typeof DEFAULT_LOCALE_BUCKET;

interface PersistedRuntimeCache {
  runtimeVersion: string;
  pluginsFingerprint: string;
  installedFingerprint?: string;
  updatedAt: number;
  byLocale: Partial<Record<RuntimeLocaleBucket, RuntimeSessionCatalogPayload>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isActivePlugin(plugin: RegistryPluginInput): boolean {
  return !plugin.managed && plugin.enabled && plugin.health !== DshPluginHealth.Failed;
}

function hasUnsettledPluginLiveness(plugins: readonly RegistryPluginInput[]): boolean {
  return plugins.some(
    (plugin) => isActivePlugin(plugin) && (plugin.activeRowCount === undefined || plugin.health === DshPluginHealth.Starting),
  );
}

function computeInstalledPluginFingerprint(
  runtimeVersion: string,
  plugins: readonly RegistryPluginInput[],
  safeMode: boolean,
): string {
  if (safeMode) {
    return `${runtimeVersion}:safe`;
  }
  const active = plugins
    .filter(isActivePlugin)
    .map((plugin) => `${plugin.name}@${plugin.version ?? ''}`)
    .sort();
  const digest = createHash('sha256')
    .update(JSON.stringify({ runtimeVersion, active }))
    .digest('hex')
    .slice(0, 16);
  return `${runtimeVersion}:${digest}`;
}

export function computeSessionExtensionFingerprint(
  runtimeVersion: string,
  plugins: readonly RegistryPluginInput[],
  safeMode: boolean,
): string {
  if (safeMode) {
    return `${runtimeVersion}:safe`;
  }
  const active = plugins
    .filter(isActivePlugin)
    .map((plugin) => `${plugin.name}@${plugin.version ?? ''}:${plugin.activeRowCount ?? ''}`)
    .sort();
  const digest = createHash('sha256')
    .update(JSON.stringify({ runtimeVersion, active }))
    .digest('hex')
    .slice(0, 16);
  return `${runtimeVersion}:${digest}`;
}

function buildBuiltinItems(): SessionExtensionItem[] {
  return [
    {
      id: BuiltinSessionViewId.Trajectory,
      kind: SessionExtensionKind.ConversationView,
      label: 'Trajectory',
      localizedLabel: { en: 'Trajectory', zh: '轨迹' },
      builtin: true,
      order: BUILTIN_TRAJECTORY_ORDER,
      targetKey: BuiltinSessionViewId.Trajectory,
      verifiedAtRuntime: true,
    },
    {
      id: BuiltinSessionViewId.Stats,
      kind: SessionExtensionKind.ConversationView,
      label: 'Stats',
      localizedLabel: { en: 'Stats', zh: '统计' },
      builtin: true,
      order: BUILTIN_STATS_ORDER,
      targetKey: BuiltinSessionViewId.Stats,
      verifiedAtRuntime: true,
    },
  ];
}

function pickDefaultLabel(localized: LocalizedLabelMap | undefined, fallback: string): string {
  return localized?.zh?.trim() || localized?.en?.trim() || fallback;
}

function mergeLocalized(
  base: LocalizedLabelMap | undefined,
  locale: SessionExtensionLocale | undefined,
  text: string,
): LocalizedLabelMap | undefined {
  if (!locale) return base;
  return {
    ...(base ?? {}),
    [locale]: text,
  };
}

function snapshotSignature(snapshot: SessionExtensionCatalogSnapshot): string {
  return JSON.stringify({
    runtimeVersion: snapshot.runtimeVersion,
    pluginsFingerprint: snapshot.pluginsFingerprint,
    items: snapshot.items,
    hasWorkbenchFeatures: snapshot.hasWorkbenchFeatures,
    runtimeCalibrated: snapshot.runtimeCalibrated,
    provisional: Boolean(snapshot.provisional),
  });
}

export class SessionExtensionRegistry {
  private slots?: RuntimePluginSlot[];
  private earlyCatalog?: RuntimeSessionCatalogPayload;
  private slotLocale?: SessionExtensionLocale;
  private readonly onSlotsChanged?: () => void;
  private readonly kv?: SessionExtensionKvPort;
  private readonly onChanged?: (snapshot: SessionExtensionCatalogSnapshot) => void;
  private runtimeVersion = '';
  private pluginsFingerprint = '';
  private installedFingerprint = '';
  private safeMode = false;
  private provisional = false;
  private hasAuthoritativeSync = false;
  private plugins: RegistryPluginInput[] = [];
  private runtimeByLocale: Partial<Record<RuntimeLocaleBucket, RuntimeSessionCatalogPayload>> = {};
  private latestBucket: RuntimeLocaleBucket = DEFAULT_LOCALE_BUCKET;
  private version = 0;
  private snapshot: SessionExtensionCatalogSnapshot;
  private lastSignature = '';

  constructor(options: {
    kvStorage?: SessionExtensionKvPort;
    onSlotsChanged?: () => void;
    onChanged?: (snapshot: SessionExtensionCatalogSnapshot) => void;
  } = {}) {
    this.kv = options.kvStorage;
    this.onSlotsChanged = options.onSlotsChanged;
    this.onChanged = options.onChanged;
    this.snapshot = {
      version: 0,
      runtimeVersion: '',
      pluginsFingerprint: '',
      items: buildBuiltinItems(),
      hasWorkbenchFeatures: false,
      runtimeCalibrated: false,
    };
    this.lastSignature = snapshotSignature(this.snapshot);
  }

  get needsPluginCatalog(): boolean {
    return !this.safeMode && !this.provisional && !this.slots
      && this.plugins.some(plugin => plugin.modules && isActivePlugin(plugin));
  }

  withPluginSlots<T extends RegistryPluginInput>(plugins: readonly T[]) {
    return projectPluginSlots(plugins, this.safeMode ? [] : this.slots ?? [], this.slotLocale);
  }

  resetPluginSlots(): void {
    this.earlyCatalog = undefined;
    if (!this.slots) return;
    this.slots = undefined;
    this.slotLocale = undefined;
    this.onSlotsChanged?.();
  }

  getSnapshot(): SessionExtensionCatalogSnapshot {
    return this.snapshot;
  }

  hasKnownRightSidebarTab(tabId: string): boolean {
    if (!tabId) return false;
    return this.snapshot.items.some(
      (item) => item.kind === SessionExtensionKind.RightSidebarTab && item.id === tabId,
    );
  }

  hasKnownConversationView(viewId: string): boolean {
    if (!viewId) return false;
    return this.snapshot.items.some(
      (item) => item.kind === SessionExtensionKind.ConversationView && item.id === viewId,
    );
  }

  syncPlugins(options: SyncSessionExtensionsOptions): SessionExtensionCatalogSnapshot {
    const nextProvisional = Boolean(options.provisional) && !options.safeMode;
    // Never downgrade an already-authoritative snapshot during a brief host restart;
    // entering safe mode is always authoritative and clears third-party items.
    if (nextProvisional && this.hasAuthoritativeSync) {
      return this.snapshot;
    }

    const nextVersion = options.runtimeVersion.trim();
    const nextFingerprint = computeSessionExtensionFingerprint(nextVersion, options.plugins, options.safeMode);
    const nextInstalledFingerprint = computeInstalledPluginFingerprint(nextVersion, options.plugins, options.safeMode);
    const fingerprintChanged = nextFingerprint !== this.pluginsFingerprint;
    const becameLive = !nextProvisional && (!this.hasAuthoritativeSync || this.safeMode);
    const allowInstalledFallback = nextProvisional || hasUnsettledPluginLiveness(options.plugins);

    this.runtimeVersion = nextVersion;
    this.pluginsFingerprint = nextFingerprint;
    this.installedFingerprint = nextInstalledFingerprint;
    this.safeMode = options.safeMode;
    if (this.safeMode) this.resetPluginSlots();
    this.provisional = nextProvisional;
    if (!nextProvisional) {
      this.hasAuthoritativeSync = true;
    }
    this.plugins = [...options.plugins];

    if (fingerprintChanged) {
      this.runtimeByLocale = {};
      this.latestBucket = DEFAULT_LOCALE_BUCKET;
      if (!this.safeMode) {
        this.hydrateRuntimeCache(allowInstalledFallback);
      }
    }

    if (!nextProvisional && this.earlyCatalog) {
      this.applyRuntimeCatalog(this.earlyCatalog);
      this.earlyCatalog = undefined;
    }
    this.rebuildAndNotify();
    // A slow Host can come up after the sidebar's startup retries have ended.
    if (becameLive && this.needsPluginCatalog) this.onSlotsChanged?.();
    return this.snapshot;
  }

  updateRuntimeCatalog(rawPayload: unknown): SessionExtensionCatalogSnapshot | null {
    if (this.safeMode) return null;
    const sanitized = sanitizeRuntimeSessionCatalog(rawPayload);
    if (!sanitized) return null;

    // The workbench may finish loading before pluginManager/listBundles.
    // Store the report independently and join it when inventory arrives.
    // An embedded panel reports only conversation views. It cannot remove
    // registrations or overwrite the complete active workbench inventory.
    if (this.slots && !sanitized.hasTabsInfo) return this.snapshot;
    const slots = sanitized.hasTabsInfo
      ? sanitizePluginSlots((rawPayload as { pluginSlots?: unknown }).pluginSlots)?.filter(slot =>
          slot.kind !== PluginSlotKind.RightSidebarTab || sanitized.tabs.some(tab => tab.id === slot.id))
      : undefined;
    if (slots && (this.slotLocale !== sanitized.locale || JSON.stringify(slots) !== JSON.stringify(this.slots))) {
      this.slots = slots;
      this.slotLocale = sanitized.locale;
      this.onSlotsChanged?.();
    }
    if (slots && (!this.pluginsFingerprint || this.provisional)) this.earlyCatalog = sanitized;
    if (!this.pluginsFingerprint) return null;
    this.applyRuntimeCatalog(sanitized);
    this.rebuildAndNotify();
    return this.snapshot;
  }

  private applyRuntimeCatalog(sanitized: RuntimeSessionCatalogPayload): void {
    const bucket: RuntimeLocaleBucket = sanitized.locale ?? DEFAULT_LOCALE_BUCKET;
    const previous = this.runtimeByLocale[bucket];
    // Preserve previously verified right-sidebar tabs when the update arrives from
    // `embed-shell` (which does not inject `sidebarRightTabs`).
    const merged: RuntimeSessionCatalogPayload = {
      ...(sanitized.locale ? { locale: sanitized.locale } : {}),
      views: sanitized.views,
      tabs: sanitized.hasTabsInfo ? sanitized.tabs : (previous?.tabs ?? []),
      headerActionCount: sanitized.headerActionCount,
      hasTabsInfo: sanitized.hasTabsInfo || Boolean(previous?.hasTabsInfo),
    };

    this.runtimeByLocale = { ...this.runtimeByLocale, [bucket]: merged };
    this.latestBucket = bucket;
    this.persistRuntimeCache();
  }

  private hydrateRuntimeCache(allowInstalledFallback: boolean): void {
    if (!this.kv || !this.runtimeVersion) return;
    try {
      const raw = this.kv.get(DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return;
      if (parsed.runtimeVersion !== this.runtimeVersion) {
        return;
      }
      const matchesExact = parsed.pluginsFingerprint === this.pluginsFingerprint;
      const matchesInstalled = allowInstalledFallback
        && typeof parsed.installedFingerprint === 'string'
        && parsed.installedFingerprint === this.installedFingerprint;
      if (!matchesExact && !matchesInstalled) {
        return;
      }
      if (!isRecord(parsed.byLocale)) return;
      const restored: Partial<Record<RuntimeLocaleBucket, RuntimeSessionCatalogPayload>> = {};
      for (const bucket of ['zh', 'en', DEFAULT_LOCALE_BUCKET] as const) {
        const entry = parsed.byLocale[bucket];
        if (!entry) continue;
        const sanitized = sanitizeRuntimeSessionCatalog(entry);
        if (sanitized) {
          restored[bucket] = sanitized;
          this.latestBucket = bucket;
        }
      }
      this.runtimeByLocale = restored;
      // Backfill installedFingerprint on legacy exact-match entries once live so the
      // next cold start can hydrate immediately while plugins are still starting.
      if (matchesExact && !parsed.installedFingerprint && !this.provisional && Object.keys(restored).length > 0) {
        this.persistRuntimeCache();
      }
    } catch {
      // Ignore malformed cache entries; wait for a live catalog.
    }
  }

  private persistRuntimeCache(): void {
    if (!this.kv || !this.pluginsFingerprint || this.safeMode || this.provisional) return;
    try {
      const payload: PersistedRuntimeCache = {
        runtimeVersion: this.runtimeVersion,
        pluginsFingerprint: this.pluginsFingerprint,
        installedFingerprint: this.installedFingerprint,
        updatedAt: Date.now(),
        byLocale: this.runtimeByLocale,
      };
      this.kv.set(DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY, JSON.stringify(payload));
    } catch {
      // Best-effort display metadata cache.
    }
  }

  private rebuildAndNotify(): void {
    const next = this.buildSnapshot();
    const signature = snapshotSignature(next);
    if (signature === this.lastSignature) return;
    this.version += 1;
    this.snapshot = { ...next, version: this.version };
    this.lastSignature = signature;
    this.onChanged?.(this.snapshot);
  }

  private buildSnapshot(): SessionExtensionCatalogSnapshot {
    const items: SessionExtensionItem[] = buildBuiltinItems();
    if (this.safeMode) {
      return {
        version: this.version,
        runtimeVersion: this.runtimeVersion,
        pluginsFingerprint: this.pluginsFingerprint,
        items,
        hasWorkbenchFeatures: false,
        runtimeCalibrated: false,
      };
    }

    const activePlugins = this.withPluginSlots(this.plugins).filter(
      (plugin) => !plugin.managed && plugin.enabled && plugin.health !== DshPluginHealth.Failed,
    );

    const viewById = new Map<string, {
      plugin: RegistryPluginInput;
      label?: LocalizedLabelMap;
      order?: number;
    }>();
    const tabById = new Map<string, {
      plugin: RegistryPluginInput;
      kind?: string;
      label?: LocalizedLabelMap;
    }>();
    const headerPlugins: RegistryPluginInput[] = [];
    let hasWorkbenchFeatures = false;

    for (const plugin of activePlugins) {
      const cap = plugin.sessionCapabilities;
      if (!cap) continue;
      for (const view of cap.conversationViews ?? []) {
        if (BUILTIN_VIEW_IDS.has(view.id) || view.id.startsWith(BUILTIN_PACKAGE_PREFIX)) continue;
        if (!viewById.has(view.id)) {
          viewById.set(view.id, { plugin, label: view.label, order: view.order });
        }
      }
      for (const tab of cap.rightSidebarTabs ?? []) {
        if (tab.id.startsWith(BUILTIN_PACKAGE_PREFIX)) continue;
        if (!tabById.has(tab.id)) {
          tabById.set(tab.id, { plugin, kind: tab.kind, label: tab.label });
        }
      }
      if (cap.hasHeaderActions) {
        headerPlugins.push(plugin);
      }
      if (cap.hasWorkbenchFeatures) {
        hasWorkbenchFeatures = true;
      }
    }

    const runtimeBuckets = Object.values(this.runtimeByLocale).filter(
      (entry): entry is RuntimeSessionCatalogPayload => Boolean(entry),
    );
    const primaryRuntime = this.runtimeByLocale[this.latestBucket] ?? runtimeBuckets[0] ?? null;
    const runtimeCalibrated = primaryRuntime !== null;

    // 1. Conversation views (excluding built-ins which are already seeded above)
    if (primaryRuntime) {
      const localizedViews = new Map<string, LocalizedLabelMap>();
      for (const bucket of runtimeBuckets) {
        for (const view of bucket.views) {
          const merged = mergeLocalized(localizedViews.get(view.id), bucket.locale, view.label);
          if (merged) localizedViews.set(view.id, merged);
        }
      }
      for (const view of primaryRuntime.views) {
        if (BUILTIN_VIEW_IDS.has(view.id)) continue;
        const attribution = viewById.get(view.id);
        const localized = localizedViews.get(view.id) ?? attribution?.label;
        items.push({
          id: view.id,
          kind: SessionExtensionKind.ConversationView,
          label: view.label || pickDefaultLabel(localized, view.id),
          ...(localized ? { localizedLabel: localized } : {}),
          ...(attribution ? {
            pluginName: attribution.plugin.name,
            ...(attribution.plugin.title ? { pluginTitle: attribution.plugin.title } : {}),
          } : {}),
          builtin: false,
          order: view.order,
          targetKey: view.id,
          verifiedAtRuntime: true,
        });
      }
    } else {
      for (const [id, meta] of viewById.entries()) {
        items.push({
          id,
          kind: SessionExtensionKind.ConversationView,
          label: pickDefaultLabel(meta.label, id),
          ...(meta.label ? { localizedLabel: meta.label } : {}),
          pluginName: meta.plugin.name,
          ...(meta.plugin.title ? { pluginTitle: meta.plugin.title } : {}),
          builtin: false,
          order: meta.order ?? DEFAULT_PLUGIN_VIEW_ORDER,
          targetKey: id,
          verifiedAtRuntime: false,
        });
      }
    }

    // 2. Right-sidebar tabs (only switch to runtime authority once a tabs-aware client reports)
    const tabsBucket = runtimeBuckets.find((bucket) => bucket.hasTabsInfo) ?? null;
    if (tabsBucket) {
      const localizedTabs = new Map<string, LocalizedLabelMap>();
      for (const bucket of runtimeBuckets) {
        if (!bucket.hasTabsInfo) continue;
        for (const tab of bucket.tabs) {
          const merged = mergeLocalized(localizedTabs.get(tab.id), bucket.locale, tab.title);
          if (merged) localizedTabs.set(tab.id, merged);
        }
      }
      const primaryTabs = primaryRuntime?.hasTabsInfo ? primaryRuntime.tabs : tabsBucket.tabs;
      primaryTabs.forEach((tab, index) => {
        const attribution = tabById.get(tab.id);
        const localized = localizedTabs.get(tab.id) ?? attribution?.label;
        items.push({
          id: tab.id,
          kind: SessionExtensionKind.RightSidebarTab,
          label: tab.title || pickDefaultLabel(localized, tab.id),
          ...(localized ? { localizedLabel: localized } : {}),
          ...(attribution ? {
            pluginName: attribution.plugin.name,
            ...(attribution.plugin.title ? { pluginTitle: attribution.plugin.title } : {}),
          } : {}),
          builtin: false,
          order: DEFAULT_PLUGIN_VIEW_ORDER + index,
          targetKey: tab.kind || tab.id,
          verifiedAtRuntime: true,
        });
      });
    } else {
      let index = 0;
      for (const [id, meta] of tabById.entries()) {
        items.push({
          id,
          kind: SessionExtensionKind.RightSidebarTab,
          label: pickDefaultLabel(meta.label, meta.plugin.title?.zh ?? meta.plugin.title?.en ?? id),
          ...(meta.label ? { localizedLabel: meta.label } : {}),
          pluginName: meta.plugin.name,
          ...(meta.plugin.title ? { pluginTitle: meta.plugin.title } : {}),
          builtin: false,
          order: DEFAULT_PLUGIN_VIEW_ORDER + index,
          targetKey: meta.kind ?? id,
          verifiedAtRuntime: false,
        });
        index += 1;
      }
    }

    // 3. Session header actions / utilities (cannot embed arbitrary third-party React into renderer)
    if (primaryRuntime) {
      if (primaryRuntime.headerActionCount > 0) {
        if (headerPlugins.length > 0) {
          headerPlugins.forEach((plugin, index) => {
            items.push({
              id: `header-actions/${plugin.name}`,
              kind: SessionExtensionKind.HeaderActionGroup,
              label: pickDefaultLabel(plugin.title, plugin.name),
              ...(plugin.title ? { localizedLabel: plugin.title } : {}),
              pluginName: plugin.name,
              ...(plugin.title ? { pluginTitle: plugin.title } : {}),
              builtin: false,
              order: 200 + index,
              verifiedAtRuntime: true,
            });
          });
        } else {
          items.push({
            id: UNATTRIBUTED_HEADER_ACTIONS_ID,
            kind: SessionExtensionKind.HeaderActionGroup,
            label: 'Plugin session actions',
            builtin: false,
            order: 200,
            verifiedAtRuntime: true,
          });
        }
      }
    } else {
      headerPlugins.forEach((plugin, index) => {
        items.push({
          id: `header-actions/${plugin.name}`,
          kind: SessionExtensionKind.HeaderActionGroup,
          label: pickDefaultLabel(plugin.title, plugin.name),
          ...(plugin.title ? { localizedLabel: plugin.title } : {}),
          pluginName: plugin.name,
          ...(plugin.title ? { pluginTitle: plugin.title } : {}),
          builtin: false,
          order: 200 + index,
          verifiedAtRuntime: false,
        });
      });
    }

    items.sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));

    return {
      version: this.version,
      runtimeVersion: this.runtimeVersion,
      pluginsFingerprint: this.pluginsFingerprint,
      items,
      hasWorkbenchFeatures,
      runtimeCalibrated,
      ...(this.provisional ? { provisional: true } : {}),
    };
  }
}
