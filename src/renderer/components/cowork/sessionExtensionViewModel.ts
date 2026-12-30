// Pure, React-free layout and selection logic for the unified Cowork session
// header extension strip.

import {
  BETTER_SIDEBAR_FILES,
  BuiltinSessionViewId,
  type DshSessionExtensionSettings,
  isPreviewSidebarTab,
  isValidSessionExtensionId,
  MAX_PINNED_SESSION_VIEWS,
  type SessionExtensionCatalogSnapshot,
  type SessionExtensionItem,
  SessionExtensionKind,
  type SessionExtensionLocale,
} from '../../../shared/dshEngine/sessionExtensions';

export const SessionExtensionLayoutMode = {
  Wide: 'wide',
  Medium: 'medium',
  Compact: 'compact',
} as const;
export type SessionExtensionLayoutMode =
  typeof SessionExtensionLayoutMode[keyof typeof SessionExtensionLayoutMode];

export const WIDE_SESSION_HEADER_MIN_PX = 720;
export const MEDIUM_SESSION_HEADER_MIN_PX = 560;
export const MAX_WIDE_DIRECT_VIEWS = 2;
export const MAX_MEDIUM_DIRECT_VIEWS = 1;

export interface SessionHeaderViewOption {
  id: string;
  label: string;
  subtitle?: string;
  builtin: boolean;
  pinned: boolean;
  active: boolean;
  temporary: boolean;
}

export interface SessionHeaderExtensionLayout {
  shouldRender: boolean;
  layoutMode: SessionExtensionLayoutMode;
  effectiveViewId: string;
  chatLabel: string;
  activeViewLabel: string;
  visibleViews: SessionHeaderViewOption[];
  overflowViews: SessionHeaderViewOption[];
  allViews: SessionHeaderViewOption[];
  showOverflowTrigger: boolean;
  canOpenStatsView: boolean;
}

export function resolveHeaderLayoutMode(headerWidthPx: number | null): SessionExtensionLayoutMode {
  if (headerWidthPx === null || !Number.isFinite(headerWidthPx)) {
    return SessionExtensionLayoutMode.Wide;
  }
  if (headerWidthPx >= WIDE_SESSION_HEADER_MIN_PX) {
    return SessionExtensionLayoutMode.Wide;
  }
  if (headerWidthPx >= MEDIUM_SESSION_HEADER_MIN_PX) {
    return SessionExtensionLayoutMode.Medium;
  }
  return SessionExtensionLayoutMode.Compact;
}

export function togglePinnedSessionView(
  currentPinnedIds: readonly string[],
  targetId: string,
  maxPinned: number = MAX_PINNED_SESSION_VIEWS,
): string[] {
  if (!isValidSessionExtensionId(targetId) || targetId === BuiltinSessionViewId.Chat || maxPinned <= 0) {
    return [...currentPinnedIds];
  }
  const existingIndex = currentPinnedIds.indexOf(targetId);
  if (existingIndex >= 0) {
    return currentPinnedIds.filter((id) => id !== targetId);
  }
  const next = [...currentPinnedIds, targetId];
  return next.length > maxPinned ? next.slice(next.length - maxPinned) : next;
}

export function resolveEffectiveSessionViewId(
  requestedViewId: string,
  availableViewIds: readonly string[],
): string {
  if (!requestedViewId || requestedViewId === BuiltinSessionViewId.Chat) {
    return BuiltinSessionViewId.Chat;
  }
  return availableViewIds.includes(requestedViewId) ? requestedViewId : BuiltinSessionViewId.Chat;
}

function pickLocalized(
  localized: { zh?: string; en?: string } | undefined,
  language: SessionExtensionLocale,
): string | undefined {
  if (!localized) return undefined;
  return language === 'zh'
    ? (localized.zh?.trim() || localized.en?.trim() || undefined)
    : (localized.en?.trim() || localized.zh?.trim() || undefined);
}

function resolveViewLabel(
  item: SessionExtensionItem,
  language: SessionExtensionLocale,
  t: (key: string) => string,
): string {
  if (item.builtin && item.id === BuiltinSessionViewId.Trajectory) {
    return t('coworkSessionViewTrajectory');
  }
  if (item.builtin && item.id === BuiltinSessionViewId.Stats) {
    return t('coworkSessionViewStats');
  }
  return pickLocalized(item.localizedLabel, language) || item.label || item.id;
}

// Home has no mounted transcript yet. Use the DSH sidebar slot catalog,
// excluding conversation views and unconfirmed plugin manifests.
export function homeSidebarTabs(
  catalog: SessionExtensionCatalogSnapshot, language: SessionExtensionLocale, t: (key: string) => string,
) {
  return catalog.items.filter(item => item.kind === SessionExtensionKind.RightSidebarTab
    && item.verifiedAtRuntime && isPreviewSidebarTab(item.id)).map(item => {
    const title = resolveViewLabel(item, language, t);
    return { id: item.id, title: item.id === BETTER_SIDEBAR_FILES ? t('workbenchBetterSidebar').replace('{title}', title) : title };
  });
}

function resolvePluginDisplayName(
  item: SessionExtensionItem,
  language: SessionExtensionLocale,
): string | undefined {
  return pickLocalized(item.pluginTitle, language) || item.pluginName || undefined;
}

function ensureBuiltinSeedItems(
  items: readonly SessionExtensionItem[],
  settings: DshSessionExtensionSettings,
): SessionExtensionItem[] {
  const result = [...items];
  const hasTrajectory = result.some(
    (item) => item.kind === SessionExtensionKind.ConversationView && item.id === BuiltinSessionViewId.Trajectory,
  );
  const hasStats = result.some(
    (item) => item.kind === SessionExtensionKind.ConversationView && item.id === BuiltinSessionViewId.Stats,
  );
  if (!hasTrajectory && settings.builtinViews.trajectory) {
    result.push({
      id: BuiltinSessionViewId.Trajectory,
      kind: SessionExtensionKind.ConversationView,
      label: 'Trajectory',
      builtin: true,
      order: 20,
      targetKey: BuiltinSessionViewId.Trajectory,
      verifiedAtRuntime: true,
    });
  }
  if (!hasStats && settings.builtinViews.stats) {
    result.push({
      id: BuiltinSessionViewId.Stats,
      kind: SessionExtensionKind.ConversationView,
      label: 'Stats',
      builtin: true,
      order: 40,
      targetKey: BuiltinSessionViewId.Stats,
      verifiedAtRuntime: true,
    });
  }
  result.sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return result;
}

export function computeSessionHeaderExtensionLayout(options: {
  catalog: SessionExtensionCatalogSnapshot;
  settings: DshSessionExtensionSettings;
  requestedViewId: string;
  headerWidthPx: number | null;
  hasDshSession: boolean;
  ready?: boolean;
  language: SessionExtensionLocale;
  t: (key: string) => string;
}): SessionHeaderExtensionLayout {
  const {
    catalog,
    settings,
    requestedViewId,
    headerWidthPx,
    hasDshSession,
    ready = true,
    language,
    t,
  } = options;
  const chatLabel = t('coworkSessionViewChat');
  const layoutMode = resolveHeaderLayoutMode(headerWidthPx);
  const canOpenStatsView = ready && hasDshSession && settings.enabled && settings.builtinViews.stats;

  if (!ready || !hasDshSession || !settings.enabled) {
    return {
      shouldRender: false,
      layoutMode,
      effectiveViewId: BuiltinSessionViewId.Chat,
      chatLabel,
      activeViewLabel: chatLabel,
      visibleViews: [],
      overflowViews: [],
      allViews: [],
      showOverflowTrigger: false,
      canOpenStatsView,
    };
  }

  const seededItems = ensureBuiltinSeedItems(catalog.items, settings);
  const pinnedSet = new Set(settings.pinnedViewIds);

  const rawViews = seededItems.filter((item) => {
    if (item.kind !== SessionExtensionKind.ConversationView) return false;
    if (item.builtin && item.id === BuiltinSessionViewId.Trajectory) {
      return settings.builtinViews.trajectory;
    }
    if (item.builtin && item.id === BuiltinSessionViewId.Stats) {
      return settings.builtinViews.stats;
    }
    return true;
  });

  const availableViewIds = rawViews.map((item) => item.id);
  const effectiveViewId = resolveEffectiveSessionViewId(requestedViewId, availableViewIds);

  const allViews: SessionHeaderViewOption[] = rawViews.map((item) => {
    const label = resolveViewLabel(item, language, t);
    const pluginDisplay = item.builtin ? undefined : resolvePluginDisplayName(item, language);
    const subtitle = pluginDisplay && pluginDisplay !== label ? pluginDisplay : undefined;
    return {
      id: item.id,
      label,
      ...(subtitle ? { subtitle } : {}),
      builtin: item.builtin,
      pinned: pinnedSet.has(item.id),
      active: effectiveViewId === item.id,
      temporary: false,
    };
  });

  if (allViews.length === 0) {
    return {
      shouldRender: false,
      layoutMode,
      effectiveViewId,
      chatLabel,
      activeViewLabel: chatLabel,
      visibleViews: [],
      overflowViews: [],
      allViews,
      showOverflowTrigger: false,
      canOpenStatsView,
    };
  }

  const directSlotBudget = layoutMode === SessionExtensionLayoutMode.Wide
    ? MAX_WIDE_DIRECT_VIEWS
    : (layoutMode === SessionExtensionLayoutMode.Medium ? MAX_MEDIUM_DIRECT_VIEWS : 0);

  const viewById = new Map(allViews.map((view) => [view.id, view]));
  const preferred: SessionHeaderViewOption[] = [];
  const preferredIds = new Set<string>();
  for (const pinnedId of settings.pinnedViewIds) {
    const matched = viewById.get(pinnedId);
    if (matched && !preferredIds.has(matched.id)) {
      preferred.push(matched);
      preferredIds.add(matched.id);
    }
  }
  for (const view of allViews) {
    if (!preferredIds.has(view.id)) {
      preferred.push(view);
      preferredIds.add(view.id);
    }
  }

  const visibleViews = preferred.slice(0, directSlotBudget);
  if (
    directSlotBudget > 0
    && effectiveViewId !== BuiltinSessionViewId.Chat
    && !visibleViews.some((view) => view.id === effectiveViewId)
  ) {
    const activeView = viewById.get(effectiveViewId);
    if (activeView) {
      visibleViews[directSlotBudget - 1] = { ...activeView, temporary: true };
    }
  }

  const visibleIds = new Set(visibleViews.map((view) => view.id));
  const overflowViews = allViews.filter((view) => !visibleIds.has(view.id));
  const showOverflowTrigger =
    layoutMode !== SessionExtensionLayoutMode.Compact && overflowViews.length > 0;
  const activeViewLabel =
    effectiveViewId === BuiltinSessionViewId.Chat
      ? chatLabel
      : (viewById.get(effectiveViewId)?.label ?? chatLabel);

  return {
    shouldRender: true,
    layoutMode,
    effectiveViewId,
    chatLabel,
    activeViewLabel,
    visibleViews,
    overflowViews,
    allViews,
    showOverflowTrigger,
    canOpenStatsView,
  };
}
