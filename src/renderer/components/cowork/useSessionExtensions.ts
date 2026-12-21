import { useCallback, useEffect, useMemo, useState } from 'react';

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
  togglePinnedSessionView,
} from './sessionExtensionViewModel';

export interface SessionWorkbenchState {
  open: boolean;
  initialTabId?: string;
}

export interface UseSessionExtensionsOptions {
  sessionId: string | undefined;
  dshSessionId: string | null;
  canOpenWorkbench: boolean;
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
  setHeaderWidthPx: (width: number | null) => void;
  selectView: (viewId: string) => void;
  togglePin: (viewId: string) => void;
  openWorkbench: (tabId?: string) => void;
  closeWorkbench: () => void;
}

export function useSessionExtensions({
  sessionId,
  dshSessionId,
  canOpenWorkbench,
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
  const [requestedViewId, setRequestedViewId] = useState<string>(BuiltinSessionViewId.Chat);
  const [lastActiveExtensionViewId, setLastActiveExtensionViewId] = useState<string | null>(null);
  const [hasActivatedView, setHasActivatedView] = useState(false);
  const [workbenchState, setWorkbenchState] = useState<SessionWorkbenchState>({ open: false });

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
    if (!settings.enabled || !dshSessionId) {
      setRequestedViewId(BuiltinSessionViewId.Chat);
      setHasActivatedView(false);
      setLastActiveExtensionViewId(null);
    }
  }, [dshSessionId, isReady, settings.enabled]);

  useEffect(() => {
    setRequestedViewId(BuiltinSessionViewId.Chat);
    setWorkbenchState({ open: false });
  }, [sessionId]);

  useEffect(() => {
    if (isConversationSearchOpen || isExportingImage) {
      setRequestedViewId(BuiltinSessionViewId.Chat);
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
    setRequestedViewId(viewId || BuiltinSessionViewId.Chat);
  }, []);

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
    if (!canOpenWorkbench) return;
    setWorkbenchState({ open: true, ...(tabId ? { initialTabId: tabId } : {}) });
  }, [canOpenWorkbench]);

  const closeWorkbench = useCallback(() => {
    setWorkbenchState({ open: false });
  }, []);

  const mountedViewId = effectiveViewId !== BuiltinSessionViewId.Chat
    ? effectiveViewId
    : lastActiveExtensionViewId;

  return {
    settings,
    layout,
    effectiveViewId,
    mountedViewId,
    hasActivatedView: hasActivatedView && Boolean(dshSessionId) && settings.enabled && Boolean(mountedViewId),
    workbenchState,
    setHeaderWidthPx: handleHeaderWidthChange,
    selectView,
    togglePin,
    openWorkbench,
    closeWorkbench,
  };
}
