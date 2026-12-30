import type { WorkbenchTab } from '@shared/dshEngine/workbench';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import { dshHostService } from '@/services/dshHost';
import {
  fetchSessionExtensionCatalog,
  getCachedDshSessionExtensionSettings,
  getCachedSessionExtensionCatalog,
  loadDshSessionExtensionSettings,
  saveDshSessionExtensionSettings,
  subscribeDshSessionExtensionSettings,
  subscribeSessionExtensionCatalog,
} from '@/services/dshSessionExtensions';
import { i18nService } from '@/services/i18n';
import type { RootState } from '@/store';

import {
  BuiltinSessionViewId,
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  type DshSessionExtensionSettings,
  EMPTY_SESSION_EXTENSION_CATALOG,
  type SessionExtensionCatalogSnapshot,
} from '../../../shared/dshEngine/sessionExtensions';
import {
  computeSessionHeaderExtensionLayout,
  type SessionHeaderExtensionLayout,
  sessionSidebarTabs,
  togglePinnedSessionView,
} from './sessionExtensionViewModel';
import {
  currentSessionView,
  selectSessionView,
  type SessionViewSelection,
  TRAJECTORY_RETAIN_MS,
} from './sessionViewRetention';

export interface SessionWorkbenchState {
  open: boolean;
  initialTabId?: string;
}

export interface UseSessionExtensionsOptions {
  sessionId: string | undefined;
  dshSessionId: string | null;
  canOpenWorkbench: boolean;
  guideOpen: boolean;
  isConversationSearchOpen: boolean;
  isExportingImage: boolean;
}

export interface UseSessionExtensionsResult {
  settings: DshSessionExtensionSettings;
  layout: SessionHeaderExtensionLayout;
  effectiveViewId: string;
  mountedViewId: string | null;
  hasActivatedView: boolean;
  workbenchState: SessionWorkbenchState;
  sidebarTabs?: WorkbenchTab[];
  setHeaderWidthPx: (width: number | null) => void;
  selectView: (viewId: string) => void;
  togglePin: (viewId: string) => void;
  openWorkbench: (tabId?: string) => boolean;
  closeWorkbench: () => void;
}

export function useSessionExtensions({
  sessionId,
  dshSessionId,
  canOpenWorkbench,
  guideOpen,
  isConversationSearchOpen,
  isExportingImage,
}: UseSessionExtensionsOptions): UseSessionExtensionsResult {
  const [settings, setSettings] = useState<DshSessionExtensionSettings>(
    () => getCachedDshSessionExtensionSettings() ?? DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  );
  const [catalog, setCatalog] = useState<SessionExtensionCatalogSnapshot>(
    () => getCachedSessionExtensionCatalog() ?? EMPTY_SESSION_EXTENSION_CATALOG,
  );
  const [isReady, setIsReady] = useState<boolean>(
    () => getCachedDshSessionExtensionSettings() !== null && getCachedSessionExtensionCatalog() !== null,
  );
  const [headerWidthPx, setHeaderWidthPx] = useState<number | null>(null);
  const nativeChat = dshHostService.nativeChat;
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const permissionPreset = useSelector((state: RootState) => state.cowork.currentSession?.permissionPreset);
  // A new binding or access change invalidates the guest during render, even on A → B → A.
  // External read-only sessions can show trajectory without plugin workbench access.
  const allowTrajectory = nativeChat && settings.enabled && settings.builtinViews.trajectory
    && !isConversationSearchOpen && !isExportingImage;
  const trajectory = useMemo(() => allowTrajectory && sessionId && dshSessionId
    ? { sessionId, dshSessionId, accountGeneration, permissionPreset } : undefined,
  [allowTrajectory, sessionId, dshSessionId, accountGeneration, permissionPreset]);
  const [selection, setSelection] = useState<SessionViewSelection>();
  const selected = currentSessionView(selection, sessionId, trajectory);
  const requestedViewId = selected?.id ?? BuiltinSessionViewId.Chat;
  const retained = selected?.id === BuiltinSessionViewId.Chat && selected.trajectory ? selected : undefined;
  const [lastActiveExtensionViewId, setLastActiveExtensionViewId] = useState<string | null>(null);
  const [hasActivatedView, setHasActivatedView] = useState(false);
  const [workbench, setWorkbenchState] = useState<SessionWorkbenchState & { owner?: string }>({ open: false });
  const workbenchState = workbench.owner === sessionId ? workbench : { open: false };

  useEffect(() => {
    if (!retained) return;
    const release = () => setSelection(previous => previous === retained ? undefined : previous);
    const timer = setTimeout(release, TRAJECTORY_RETAIN_MS);
    const off = dshHostService.onConnectionChanged(release);
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [retained]);

  useEffect(() => {
    let active = true;
    const initialCachedSettings = getCachedDshSessionExtensionSettings();
    const initialCachedCatalog = getCachedSessionExtensionCatalog();
    let settingsDone = initialCachedSettings !== null;
    let catalogDone = initialCachedCatalog !== null;
    let hasLiveSettings = false;
    let hasLiveCatalog = false;
    let pendingSettings: DshSessionExtensionSettings | null = initialCachedSettings;
    let pendingCatalog: SessionExtensionCatalogSnapshot | null = initialCachedCatalog;

    // Wait until both settings and catalog have hydrated at least once before
    // revealing the switcher so unpinned built-ins never flash in place of pinned plugins.
    const commitIfReady = () => {
      if (!active || !settingsDone || !catalogDone) return;
      if (pendingSettings) {
        const nextSettings = pendingSettings;
        pendingSettings = null;
        setSettings((prev) => (prev === nextSettings ? prev : nextSettings));
      }
      if (pendingCatalog) {
        const nextCatalog = pendingCatalog;
        pendingCatalog = null;
        setCatalog((prev) => (prev === nextCatalog ? prev : nextCatalog));
      }
      setIsReady(true);
    };

    commitIfReady();

    const offSettings = subscribeDshSessionExtensionSettings((next) => {
      if (!active) return;
      hasLiveSettings = true;
      settingsDone = true;
      pendingSettings = next;
      commitIfReady();
    });
    const offCatalog = subscribeSessionExtensionCatalog((snapshot) => {
      if (!active) return;
      hasLiveCatalog = true;
      catalogDone = true;
      pendingCatalog = snapshot;
      commitIfReady();
    });

    void loadDshSessionExtensionSettings().then((loaded) => {
      if (!active || hasLiveSettings) return;
      settingsDone = true;
      pendingSettings = loaded;
      commitIfReady();
    });
    void fetchSessionExtensionCatalog().then((snapshot) => {
      if (!active || hasLiveCatalog) return;
      catalogDone = true;
      pendingCatalog = snapshot;
      commitIfReady();
    });

    return () => {
      active = false;
      offSettings();
      offCatalog();
    };
  }, []);

  const language: 'zh' | 'en' = i18nService.getLanguage() === 'en' ? 'en' : 'zh';
  const canDiscover = nativeChat && canOpenWorkbench && !!sessionId && !!dshSessionId && isReady;
  const showSessionTools = canDiscover && guideOpen;
  const discoverSlots = showSessionTools || (canDiscover && settings.enabled && catalog.needsSessionViewDiscovery);
  const sidebarTabs = useMemo(() => showSessionTools
    ? sessionSidebarTabs(catalog, language, key => i18nService.t(key))
    : undefined, [showSessionTools, catalog, language]);

  // The same client reports conversation views and sidebar tabs. An uncached
  // plugin can register its views before the user opens the right sidebar.
  useEffect(() => {
    if (!discoverSlots || !catalog.pluginsFingerprint || catalog.provisional) return;
    void window.electron.dshHost.listSessionExtensions({ discoverSidebarTabs: true }).catch(error => {
      console.warn('[SessionExtensions] Could not discover plugin views', error);
    });
  }, [discoverSlots, catalog.pluginsFingerprint, catalog.provisional]);

  const layout = useMemo(
    () => computeSessionHeaderExtensionLayout({
      catalog,
      settings,
      requestedViewId: (isConversationSearchOpen || isExportingImage)
        ? BuiltinSessionViewId.Chat
        : requestedViewId,
      headerWidthPx,
      hasDshSession: Boolean(dshSessionId),
      ready: isReady,
      language,
      t: (key) => i18nService.t(key),
    }),
    [
      catalog,
      dshSessionId,
      headerWidthPx,
      isConversationSearchOpen,
      isExportingImage,
      isReady,
      language,
      requestedViewId,
      settings,
    ],
  );

  const effectiveViewId = layout.effectiveViewId;

  useEffect(() => {
    if (effectiveViewId !== BuiltinSessionViewId.Chat) {
      setHasActivatedView(true);
      setLastActiveExtensionViewId(effectiveViewId);
    }
  }, [effectiveViewId]);

  useEffect(() => {
    if (!isReady) return;
    // Forget a removed view so re-enabling its plugin cannot steal focus.
    if (!settings.enabled || !dshSessionId
      || (lastActiveExtensionViewId && !layout.allViews.some(view => view.id === lastActiveExtensionViewId))) {
      setSelection(undefined);
      setHasActivatedView(false);
      setLastActiveExtensionViewId(null);
    }
  }, [dshSessionId, isReady, settings.enabled, lastActiveExtensionViewId, layout.allViews]);

  useEffect(() => {
    setSelection(undefined);
    setWorkbenchState({ open: false });
  }, [sessionId]);

  useEffect(() => {
    if (isConversationSearchOpen || isExportingImage) {
      setSelection(undefined);
    }
  }, [isConversationSearchOpen, isExportingImage]);

  useEffect(() => {
    if (!canOpenWorkbench && workbenchState.open) {
      setWorkbenchState({ open: false });
    }
  }, [canOpenWorkbench, workbenchState.open]);

  const handleHeaderWidthChange = useCallback((width: number | null) => {
    if (width !== null && (!Number.isFinite(width) || width <= 0)) return;
    setHeaderWidthPx((prev) => (prev === width ? prev : width));
  }, []);

  const selectView = useCallback((viewId: string) => {
    setSelection(previous => selectSessionView(previous, sessionId, viewId || BuiltinSessionViewId.Chat, trajectory));
  }, [sessionId, trajectory]);

  const togglePin = useCallback((viewId: string) => {
    setSettings((prev) => {
      const next: DshSessionExtensionSettings = {
        ...prev,
        pinnedViewIds: togglePinnedSessionView(prev.pinnedViewIds, viewId),
      };
      void saveDshSessionExtensionSettings(next);
      return next;
    });
  }, []);

  const openWorkbench = useCallback((tabId?: string) => {
    if (!canOpenWorkbench || !sessionId || (tabId && !sidebarTabs?.some(tab => tab.id === tabId))) return false;
    setWorkbenchState({ open: true, owner: sessionId, ...(tabId ? { initialTabId: tabId } : {}) });
    return true;
  }, [canOpenWorkbench, sessionId, sidebarTabs]);

  const closeWorkbench = useCallback(() => {
    setWorkbenchState({ open: false });
  }, []);

  const mountedViewId = effectiveViewId !== BuiltinSessionViewId.Chat
    ? effectiveViewId
    : retained ? BuiltinSessionViewId.Trajectory : nativeChat ? null : lastActiveExtensionViewId;

  return {
    settings,
    layout,
    effectiveViewId,
    mountedViewId,
    hasActivatedView: (nativeChat || hasActivatedView) && Boolean(dshSessionId) && settings.enabled && Boolean(mountedViewId),
    workbenchState,
    sidebarTabs,
    setHeaderWidthPx: handleHeaderWidthChange,
    selectView,
    togglePin,
    openWorkbench,
    closeWorkbench,
  };
}
