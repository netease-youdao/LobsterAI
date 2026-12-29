// Pure presentation helpers for the LobsterAI Plugins settings view.
// Kept React- and DOM-free so Vitest can test every rule under Node.

import {
  DSH_BASE_BUNDLE_NAME,
  DSH_CHANNELS_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
  DSH_WEB_APP_BUNDLE_NAME,
  DshAdvancedPluginPanel,
  DshHostPhase,
  DshPluginHealth,
  DshPluginPanelKind,
  DshPluginSurface,
  DshPluginUpdateKind,
} from '../../../shared/dshEngine/hostConstants';
import {
  type DshPluginEntry,
  type DshPluginInspectResult,
  type DshPluginLocalizedText,
  type DshPluginMutationResult,
  type DshPluginRegistriesResult,
  sanitizeDshPluginOrder,
} from '../../services/dshHost';

export const OFFICIAL_NPM_REGISTRY = 'https://registry.npmjs.org/';
export const NPMMIRROR_REGISTRY = 'https://registry.npmmirror.com/';

export const RegistryPreset = {
  Auto: 'auto',
  NpmMirror: 'npmmirror',
  Official: 'official',
  Custom: 'custom',
} as const;
export type RegistryPreset = typeof RegistryPreset[keyof typeof RegistryPreset];

export function getSettingsPlugins(
  plugins: readonly DshPluginEntry[],
  displayOrder: readonly string[],
): DshPluginEntry[] {
  return sortPluginsByDisplayOrder(plugins.filter(plugin => !plugin.managed), displayOrder);
}

export function getAdvancedPluginPanels(query: string, t: (key: string) => string) {
  const panels = [
    { panelId: DshAdvancedPluginPanel.Subagent, title: t('subagentPanelTitle') },
    { panelId: DshAdvancedPluginPanel.AgentLoop, title: t('dshAgentLoopTitle') },
    { panelId: DshAdvancedPluginPanel.Shell, title: t('terminalLabel') },
  ];
  const needle = query.trim().toLowerCase();
  return panels.map(panel => ({
    ...panel,
    name: panel.panelId,
    panelKind: DshPluginPanelKind.PluginsItem,
    panelModule: `@deepseek-ai/dsh-client-ui-settings-${panel.panelId}`,
  })).filter(panel => t('advancedSettings').toLowerCase().includes(needle)
    || matchesPluginSearch(panel, needle, panel.title, panel.name.replace('-', ' ')));
}

export function pickLocalizedText(
  text: DshPluginLocalizedText | undefined,
  language: 'zh' | 'en',
): string | undefined {
  if (!text) return undefined;
  if (language === 'zh') {
    return text.zh?.trim() || text.en?.trim() || undefined;
  }
  return text.en?.trim() || text.zh?.trim() || undefined;
}

const CORE_COMPONENT_LABEL_KEYS: Record<string, string> = {
  [DSH_BASE_BUNDLE_NAME]: 'dshPluginsCoreBase',
  [DSH_WEB_APP_BUNDLE_NAME]: 'dshPluginsCoreWebApp',
  [DSH_HOST_BUNDLE_NAME]: 'dshPluginsCoreHostBridge',
  [DSH_CHANNELS_BUNDLE_NAME]: 'dshPluginsCoreChannels',
};

export function resolveCoreComponentLabelKey(packageName: string): string | null {
  return CORE_COMPONENT_LABEL_KEYS[packageName] ?? null;
}

export function resolvePluginDisplayTitle(
  plugin: DshPluginEntry,
  language: 'zh' | 'en',
  t: (key: string) => string,
): string {
  const localized = pickLocalizedText(plugin.title, language);
  if (localized && localized !== plugin.name) return localized;
  const panelLabel = pickLocalizedText(plugin.panelLabel, language);
  if (panelLabel) return panelLabel;
  if (localized) return localized;
  if (plugin.managed) {
    const coreKey = resolveCoreComponentLabelKey(plugin.name);
    if (coreKey) return t(coreKey);
  }
  return plugin.name;
}

// Total sidebar row budget reserved for DSH plugin panels.
// Up to this many panels render directly; once exceeded, the final slot
// becomes the "More" overflow menu so plugins never occupy more than this many rows.
export const MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS = 2;

export const SidebarPluginPlacement = {
  Pinned: 'pinned',
  Overflow: 'overflow',
} as const;
export type SidebarPluginPlacement =
  typeof SidebarPluginPlacement[keyof typeof SidebarPluginPlacement];

export interface SidebarPluginPanelItem {
  name: string;
  panelId: string;
  panelKind?: DshPluginPanelKind;
  panelModule?: string;
  title: string;
  icon?: string;
  description?: string;
}

export function getDshPluginPanelKey(panel: {
  panelId: string;
  panelKind?: DshPluginPanelKind;
  panelModule?: string;
}): string {
  const key = `${panel.panelKind ?? DshPluginPanelKind.Main}:${panel.panelId}`;
  return panel.panelModule ? `${key}|${panel.panelModule}` : key;
}

export interface PartitionedSidebarPluginPanels {
  visiblePanels: SidebarPluginPanelItem[];
  overflowPanels: SidebarPluginPanelItem[];
}

export function sortPluginsByDisplayOrder(
  plugins: readonly DshPluginEntry[],
  displayOrder: readonly string[],
): DshPluginEntry[] {
  const normalizedOrder = sanitizeDshPluginOrder(displayOrder);
  if (plugins.length <= 1) {
    return [...plugins];
  }
  const rankByName = new Map<string, number>();
  normalizedOrder.forEach((name, index) => {
    rankByName.set(name, index);
  });
  return plugins
    .map((plugin, index) => ({
      plugin,
      index,
      rank: rankByName.get(plugin.name),
    }))
    .sort((a, b) => {
      if (a.rank !== undefined && b.rank !== undefined) {
        return a.rank - b.rank;
      }
      if (a.rank !== undefined) return -1;
      if (b.rank !== undefined) return 1;
      // Keep explicit pins first, then use the same order as sidebar.panellist.
      const left = a.plugin.panels?.find(panel => panel.sidebar);
      const right = b.plugin.panels?.find(panel => panel.sidebar);
      if (left && right) return (left.order ?? 0) - (right.order ?? 0) || a.index - b.index;
      if (left || right) return left ? -1 : 1;
      return a.index - b.index;
    })
    .map((item) => item.plugin);
}

export function resolveSidebarDirectVisibleCount(
  totalPanelCount: number,
  maxSlots: number = MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS,
): number {
  const safeMax = Math.max(0, Math.floor(maxSlots));
  if (totalPanelCount <= safeMax) {
    return totalPanelCount;
  }
  return Math.max(0, safeMax - 1);
}

export const PluginListFilter = {
  All: 'all',
  Attention: 'attention',
  Updatable: 'updatable',
} as const;
export type PluginListFilter = typeof PluginListFilter[keyof typeof PluginListFilter];

export const PluginCardStatusTone = {
  Danger: 'danger',
  Warning: 'warning',
  Primary: 'primary',
  Neutral: 'neutral',
} as const;
export type PluginCardStatusTone = typeof PluginCardStatusTone[keyof typeof PluginCardStatusTone];

export interface PluginCardStatusBadge {
  tone: PluginCardStatusTone;
  labelKey: string;
  tooltipKey?: string;
}

function collectSidebarEligiblePlugins(
  orderedPlugins: readonly DshPluginEntry[],
): DshPluginEntry[] {
  const eligible: DshPluginEntry[] = [];
  const seenPanelKeys = new Set<string>();
  for (const plugin of orderedPlugins) {
    if (plugin.managed || !canOpenEmbeddedPluginPanel(plugin)) continue;
    const panelId = plugin.panelId?.trim();
    if (!panelId) continue;
    const panelKey = getDshPluginPanelKey({ panelId, panelKind: plugin.panelKind });
    if (seenPanelKeys.has(panelKey)) continue;
    seenPanelKeys.add(panelKey);
    eligible.push(plugin);
  }
  return eligible;
}

export function getSidebarOrderablePlugins(
  orderedPlugins: readonly DshPluginEntry[],
): DshPluginEntry[] {
  return collectSidebarEligiblePlugins(orderedPlugins);
}

export function sidebarPanelCount(plugin: DshPluginEntry): number {
  return plugin.panels?.filter(panel => panel.sidebar).length || 1;
}

export function resolveSidebarPluginPlacement(
  orderedPlugins: readonly DshPluginEntry[],
  maxSlots: number = MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS,
): Record<string, SidebarPluginPlacement> {
  const eligible = collectSidebarEligiblePlugins(orderedPlugins);
  const total = eligible.reduce((count, plugin) => count + sidebarPanelCount(plugin), 0);
  const directVisibleCount = resolveSidebarDirectVisibleCount(total, maxSlots);
  const placement: Record<string, SidebarPluginPlacement> = {};
  let index = 0;
  for (const plugin of eligible) {
    placement[plugin.name] =
      index < directVisibleCount
        ? SidebarPluginPlacement.Pinned
        : SidebarPluginPlacement.Overflow;
    index += sidebarPanelCount(plugin);
  }
  return placement;
}

export function partitionSidebarPluginPanels(
  panels: readonly SidebarPluginPanelItem[],
  maxSlots: number = MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS,
): PartitionedSidebarPluginPanels {
  const directVisibleCount = resolveSidebarDirectVisibleCount(panels.length, maxSlots);
  if (directVisibleCount >= panels.length) {
    return {
      visiblePanels: [...panels],
      overflowPanels: [],
    };
  }
  return {
    visiblePanels: panels.slice(0, directVisibleCount),
    overflowPanels: panels.slice(directVisibleCount),
  };
}

export function pinPluginToSidebarOrder(
  orderedNames: readonly string[],
  targetName: string,
): string[] {
  const normalized = sanitizeDshPluginOrder(orderedNames);
  const index = normalized.indexOf(targetName);
  if (index <= 0) {
    return normalized;
  }
  return [targetName, ...normalized.slice(0, index), ...normalized.slice(index + 1)];
}

/**
 * Reorders only the sidebar-eligible subset within `orderedNames`, leaving
 * non-panel and disabled plugins anchored in their existing slots.
 */
export function applySidebarPanelSuborder(
  orderedNames: readonly string[],
  nextPanelNames: readonly string[],
): string[] {
  const normalized = sanitizeDshPluginOrder(orderedNames);
  const validSet = new Set(normalized);
  const reorderedSubset = sanitizeDshPluginOrder(nextPanelNames).filter((name) => validSet.has(name));
  if (reorderedSubset.length <= 1) {
    return normalized;
  }
  const subsetSet = new Set(reorderedSubset);
  let cursor = 0;
  return normalized.map((name) => (subsetSet.has(name) ? reorderedSubset[cursor++] : name));
}

export function getSidebarPluginPanels(
  plugins: readonly DshPluginEntry[],
  language: 'zh' | 'en',
  t: (key: string) => string,
): SidebarPluginPanelItem[] {
  return collectSidebarEligiblePlugins(plugins).flatMap(plugin => {
    const entries = plugin.panels?.filter(panel => panel.sidebar);
    if (!entries?.length) return [plugin];
    return entries.map(panel => ({ ...plugin, ...panel }));
  }).map((plugin) => ({
    name: plugin.name,
    panelId: plugin.panelId!.trim(),
    ...(plugin.panelKind ? { panelKind: plugin.panelKind } : {}),
    ...(plugin.panelModule ? { panelModule: plugin.panelModule } : {}),
    title: plugin.panels?.find(panel => panel.sidebar && panel.panelId === plugin.panelId)?.label
      || resolvePluginDisplayTitle(plugin, language, t),
    ...(plugin.icon ? { icon: plugin.icon } : {}),
    ...(resolvePluginDisplayDescription(plugin, language)
      ? { description: resolvePluginDisplayDescription(plugin, language) }
      : {}),
  }));
}

// An earlier panel or a detached guest cannot acknowledge a new target.
export function currentEmbeddedPanel(url: string | undefined, initialUrl: string, key: string): URLSearchParams | null {
  if (!url || !URL.canParse(url) || !URL.canParse(initialUrl)) return null;
  const target = new URL(url);
  if (target.origin !== new URL(initialUrl).origin || target.origin === 'null') return null;
  const params = new URLSearchParams(target.hash.slice(1));
  const id = params.get('panel');
  if (params.get('lobster-embed') !== '1' || params.has('full') || !id) return null;
  const owner = params.get('panelModule');
  const targetKey = `${params.get('panelKind') ?? DshPluginPanelKind.Main}:${id}`;
  return (owner ? `${targetKey}|${owner}` : targetKey) === key ? params : null;
}

export function buildDshEmbeddedPluginHash(options: {
  productComposer?: boolean;
  panelId: string;
  panelKind?: DshPluginPanelKind;
  panelModule?: string;
  theme: 'light' | 'dark';
  language: 'zh' | 'en';
}): string {
  const entries: Record<string, string> = {
    'lobster-embed': '1',
    panel: options.panelId,
    ...(options.panelModule ? { panelModule: options.panelModule } : {}),
    ...(options.productComposer ? { composer: 'product' } : {}),
    ...(options.panelKind && options.panelKind !== DshPluginPanelKind.Main
      ? { panelKind: options.panelKind }
      : {}),
    theme: options.theme,
    lang: options.language,
  };
  const params = new URLSearchParams(entries);
  return params.toString();
}

export function buildDshEmbeddedPluginUrl(
  baseUrl: string,
  options: {
    productComposer?: boolean;
    panelId: string;
    panelKind?: DshPluginPanelKind;
    panelModule?: string;
    theme: 'light' | 'dark';
    language: 'zh' | 'en';
    stripQuery?: boolean;
  },
): string {
  const hash = buildDshEmbeddedPluginHash(options);
  try {
    const parsed = new URL(baseUrl);
    if (options.stripQuery) {
      parsed.search = '';
    }
    parsed.hash = hash;
    return parsed.href;
  } catch {
    const withoutHash = baseUrl.split('#')[0];
    const cleanBase = options.stripQuery ? withoutHash.split('?')[0] : withoutHash;
    return `${cleanBase}#${hash}`;
  }
}

export function resolvePluginDisplayDescription(
  plugin: DshPluginEntry,
  language: 'zh' | 'en',
): string | undefined {
  return pickLocalizedText(plugin.description, language);
}

export function formatPluginVersion(version: string | undefined): string | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('v') ? trimmed : `v${trimmed}`;
}

export function isHostPhaseHealthy(phase: string | undefined): boolean {
  return phase === DshHostPhase.Ready;
}

export function resolveHostPhaseLabelKey(phase: string | undefined): string {
  switch (phase) {
    case DshHostPhase.Ready:
      return 'dshPluginsEngineReady';
    case DshHostPhase.Starting:
      return 'dshPluginsEngineStarting';
    case DshHostPhase.Restarting:
      return 'dshPluginsEngineRestarting';
    case DshHostPhase.Failed:
      return 'dshPluginsEngineFailed';
    default:
      return 'dshPluginsEngineStopped';
  }
}

export function hasPluginIssue(
  plugin: Pick<DshPluginEntry, 'health' | 'errorCode' | 'errorMessage'> | null | undefined,
): boolean {
  return Boolean(
    plugin
    && (
      plugin.health === DshPluginHealth.Failed
      || plugin.health === DshPluginHealth.Partial
      || Boolean(plugin.errorCode)
      || Boolean(plugin.errorMessage?.trim())
    ),
  );
}

export function canOpenEmbeddedPluginPanel(
  plugin: Pick<DshPluginEntry, 'enabled' | 'panelId' | 'isThemePlugin' | 'health'> | null | undefined,
): boolean {
  return Boolean(
    plugin?.enabled
    && plugin.panelId?.trim()
    && !plugin.isThemePlugin
    && plugin.health !== DshPluginHealth.Failed,
  );
}

export function hasEmbeddablePluginPanel(
  plugin: Pick<DshPluginEntry, 'panelId' | 'isThemePlugin'> | null | undefined,
): boolean {
  return Boolean(plugin?.panelId?.trim() && !plugin.isThemePlugin);
}

export function hasSessionExtension(plugin?: Pick<DshPluginEntry, 'sessionCapabilities'> | null): boolean {
  const caps = plugin?.sessionCapabilities;
  return Boolean(caps?.conversationViews?.length || caps?.rightSidebarTabs?.length || caps?.hasHeaderActions || caps?.hasWorkbenchFeatures);
}

export function pluginOwnsPanel(plugin: DshPluginEntry, target: SidebarPluginPanelItem): boolean {
  if (plugin.name !== target.name || plugin.managed || !canOpenEmbeddedPluginPanel(plugin)) return false;
  const key = getDshPluginPanelKey(target);
  return plugin.panels?.some(panel => getDshPluginPanelKey(panel) === key)
    ?? getDshPluginPanelKey({ ...plugin, panelId: plugin.panelId! }) === key;
}

export function canOpenInFullDshView(
  plugin: Pick<DshPluginEntry, 'enabled' | 'surface' | 'panelId' | 'isThemePlugin' | 'health' | 'sessionCapabilities' | 'catalogPending'> | null | undefined,
): boolean {
  return Boolean(
    plugin?.enabled
    && !plugin.catalogPending && plugin.health !== DshPluginHealth.Starting
    && (plugin.surface === DshPluginSurface.WebOnly || plugin.surface === DshPluginSurface.Hybrid)
    && !hasEmbeddablePluginPanel(plugin) && !hasSessionExtension(plugin) && plugin.health !== DshPluginHealth.Failed,
  );
}

export function isWebOnlyOrThemeInspection(result: DshPluginInspectResult | null): boolean {
  if (!result || result.status !== 'accepted') return false;
  return result.surface === DshPluginSurface.WebOnly || result.isThemePlugin === true;
}

export function normalizeRegistryHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function resolveEffectiveRegistryUrl(
  preset: RegistryPreset,
  customUrl: string,
  registries: DshPluginRegistriesResult | null,
): string | null | undefined {
  switch (preset) {
    case RegistryPreset.Auto:
      return registries?.fastest ?? undefined;
    case RegistryPreset.NpmMirror:
      return NPMMIRROR_REGISTRY;
    case RegistryPreset.Official:
      return OFFICIAL_NPM_REGISTRY;
    case RegistryPreset.Custom: {
      const trimmed = customUrl.trim();
      return trimmed || undefined;
    }
  }
}

export function formatRegistryDisplayName(
  url: string | null | undefined,
  t: (key: string) => string,
): string {
  const host = normalizeRegistryHost(url);
  if (!host) return t('dshPluginsRegistryDefault');
  if (host === 'registry.npmmirror.com') return t('dshPluginsRegistryNpmMirror');
  if (host === 'registry.npmjs.org') return t('dshPluginsRegistryOfficial');
  return host;
}

export function resolveInspectProblemMessage(
  result: DshPluginInspectResult,
  t: (key: string) => string,
): string {
  if (!result.ok) {
    return result.error || t('dshPluginsInspectFailed');
  }
  switch (result.problem) {
    case 'already-installed':
      return t('dshPluginsProblemAlreadyInstalled');
    case 'not-found':
      return t('dshPluginsProblemNotFound');
    case 'not-a-bundle':
      return t('dshPluginsProblemNotBundle');
    case 'not-a-package':
      return t('dshPluginsProblemNotPackage');
    case 'invalid-spec':
      return t('dshPluginsProblemInvalidSpec');
    case 'network':
      return t('dshPluginsProblemNetwork');
    default:
      return result.reason || t('dshPluginsInspectFailed');
  }
}

export function resolvePluginSourceLabelKey(
  plugin: Pick<DshPluginEntry, 'official' | 'update' | 'specifier'>,
): string {
  if (plugin.official) return 'official';
  if (plugin.update === DshPluginUpdateKind.Registry) return 'dshPluginsSourceNpmShort';
  if (plugin.update === DshPluginUpdateKind.Git) return 'dshPluginsSourceGitShort';
  const spec = plugin.specifier.trim();
  if (spec.startsWith('file:') || spec.startsWith('/') || spec.startsWith('~') || /^[a-zA-Z]:[\\/]/.test(spec)) {
    return 'dshPluginsSourceLocalShort';
  }
  return 'dshPluginsSourceCustomShort';
}

export function resolvePluginSurfaceLabelKey(
  plugin: Pick<DshPluginEntry, 'surface' | 'panelId' | 'isThemePlugin' | 'sessionCapabilities'>,
): string {
  if (plugin.isThemePlugin) return 'dshPluginsBadgeWebTheme';
  if (hasEmbeddablePluginPanel(plugin)) return 'dshPluginsSurfaceHybrid';
  if (hasSessionExtension(plugin)) return 'dshPluginsSessionExtension';
  if (plugin.surface === DshPluginSurface.WebOnly) return 'dshPluginsBadgeWebOnly';
  return 'dshPluginsSurfaceNative';
}

export function resolvePluginCardStatus(options: {
  plugin: Pick<DshPluginEntry, 'health' | 'errorCode' | 'isThemePlugin'>;
  pendingRestart: boolean;
  checkFailed: boolean;
  hasBlockedNewer: boolean;
  hasIncompatibleStable: boolean;
  showWebOnlyBadge: boolean;
  hasSidebarOverflow: boolean;
  sidebarPlacement?: SidebarPluginPlacement;
}): PluginCardStatusBadge | null {
  const {
    plugin,
    pendingRestart,
    checkFailed,
    hasBlockedNewer,
    hasIncompatibleStable,
    showWebOnlyBadge,
    hasSidebarOverflow,
    sidebarPlacement,
  } = options;

  if (plugin.health === DshPluginHealth.Failed) {
    return { tone: PluginCardStatusTone.Danger, labelKey: 'dshPluginHealth_failed' };
  }
  if (plugin.health === DshPluginHealth.Partial) {
    return { tone: PluginCardStatusTone.Danger, labelKey: 'dshPluginHealth_partial' };
  }
  if (plugin.errorCode) {
    return { tone: PluginCardStatusTone.Danger, labelKey: 'dshPluginsBadgeError' };
  }
  if (pendingRestart) {
    return { tone: PluginCardStatusTone.Warning, labelKey: 'dshPluginsBadgePendingRestart' };
  }
  if (checkFailed) {
    return { tone: PluginCardStatusTone.Danger, labelKey: 'dshPluginsBadgeCheckFailed' };
  }
  if (hasBlockedNewer) {
    return {
      tone: PluginCardStatusTone.Warning,
      labelKey: hasIncompatibleStable
        ? 'dshPluginsBadgeIncompatibleUpdate'
        : 'dshPluginsBadgePrereleaseOnly',
    };
  }
  if (plugin.health === DshPluginHealth.Starting) {
    return { tone: PluginCardStatusTone.Warning, labelKey: 'dshPluginHealth_starting' };
  }
  if (plugin.health === DshPluginHealth.Unverified) {
    return { tone: PluginCardStatusTone.Neutral, labelKey: 'dshPluginHealth_unverified' };
  }
  if (showWebOnlyBadge) {
    return {
      tone: PluginCardStatusTone.Warning,
      labelKey: plugin.isThemePlugin ? 'dshPluginsBadgeWebTheme' : 'dshPluginsBadgeWebOnly',
      tooltipKey: 'dshPluginsWebOnlyTooltip',
    };
  }
  if (hasSidebarOverflow && sidebarPlacement === SidebarPluginPlacement.Pinned) {
    return {
      tone: PluginCardStatusTone.Primary,
      labelKey: 'dshPluginsSidebarPinnedBadge',
      tooltipKey: 'dshPluginsSidebarPinnedTooltip',
    };
  }
  return null;
}

export function matchesPluginSearch(
  plugin: Pick<DshPluginEntry, 'name'>,
  query: string,
  title: string,
  description?: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (title.toLowerCase().includes(needle)) return true;
  if (plugin.name.toLowerCase().includes(needle)) return true;
  if (description && description.toLowerCase().includes(needle)) return true;
  return false;
}

export function resolveMutationErrorMessage(
  result: DshPluginMutationResult,
  fallbackKey: string,
  t: (key: string) => string,
): string {
  if (result.errorCode === 'already-installed') {
    return t('dshPluginsProblemAlreadyInstalled');
  }
  if (result.errorCode === 'not-bundle') {
    return t('dshPluginsProblemNotBundle');
  }
  if (result.errorCode === 'incompatible-version') {
    return t('dshPluginsErrorIncompatible');
  }
  if (result.errorCode === 'unsupported-platform') {
    return t('dshPluginsErrorUnsupportedPlatform');
  }
  if (result.failureKind === 'network' || result.failureKind === 'timeout') {
    return t('dshPluginsProblemNetwork');
  }
  if (result.failureKind === 'not-found') {
    return t('dshPluginsProblemNotFound');
  }
  if (result.failureKind === 'build-blocked') {
    return t('dshPluginsBuildBlockedTitle');
  }
  return result.error || result.stderr || t(fallbackKey);
}
