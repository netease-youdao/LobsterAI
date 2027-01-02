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
  isSessionViewBinding,
  selectSessionView,
  type SessionGuest,
  type SessionViewSelection,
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
  isExportingImage: boolean;
}

export interface UseSessionExtensionsResult {
  settings: DshSessionExtensionSettings;
  layout: SessionHeaderExtensionLayout;
  effectiveViewId: string;
  guests: SessionGuest[];
  workbenchState: SessionWorkbenchState;
  sidebarTabs?: WorkbenchTab[];
  setHeaderWidthPx: (width: number | null) => void;
  selectView: (viewId: string) => void;
  prepareView: (viewId: string) => void;
  releaseViews: () => void;
  togglePin: (viewId: string) => void;
  openWorkbench: (tabId?: string) => boolean;
  closeWorkbench: () => void;
}

export function useSessionExtensions({
  sessionId,
  dshSessionId,
  canOpenWorkbench,
  guideOpen,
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
  const owner = useMemo(() => settings.enabled && !isExportingImage && sessionId && dshSessionId
    ? { sessionId, dshSessionId, accountGeneration, permissionPreset } : undefined,
  [settings.enabled, isExportingImage, sessionId, dshSessionId, accountGeneration, permissionPreset]);
  const access = useMemo(() => owner && {
    owner, nativeChat, canOpenWorkbench, trajectory: settings.builtinViews.trajectory, catalog,
  }, [owner, nativeChat, canOpenWorkbench, settings.builtinViews.trajectory, catalog]);
  const [selection, setSelection] = useState<SessionViewSelection>();
  const selected = currentSessionView(selection, access, Date.now());
  const requestedViewId = selected?.id ?? BuiltinSessionViewId.Chat;
  const [workbench, setWorkbenchState] = useState<SessionWorkbenchState & { owner?: string }>({ open: false });
  const workbenchState = workbench.owner === sessionId ? workbench : { open: false };

  useEffect(() => {
    // Discard removed plugins even if the inventory later reverts to the same fingerprint.
    if (selected !== selection) setSelection(previous => previous === selection ? selected : previous);
  }, [selected, selection]);

  useEffect(() => {
    if (!selected) return;
    const expiresAt = Math.min(...selected.guests.map(guest => guest.expiresAt ?? Infinity));
    if (!Number.isFinite(expiresAt)) return;
    const release = (now: number) => setSelection(previous => previous === selected
      ? currentSessionView(previous, access, now) : previous);
    const timer = setTimeout(() => release(Math.max(expiresAt, Date.now())), Math.max(0, expiresAt - Date.now()));
    // A live tab has its own reconnect logic. A hidden document must not reconnect.
    const off = dshHostService.onConnectionChanged(() => release(Infinity));
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [access, selected]);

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
      requestedViewId,
      headerWidthPx,
      hasDshSession: isSessionViewBinding(dshSessionId),
      ready: isReady,
      language,
      t: (key) => i18nService.t(key),
    }),
    [
      catalog,
      dshSessionId,
      headerWidthPx,
      isReady,
      language,
      requestedViewId,
      settings,
    ],
  );

  const effectiveViewId = layout.effectiveViewId;

  useEffect(() => {
    setWorkbenchState({ open: false });
  }, [sessionId]);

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
    const now = Date.now();
    setSelection(previous => selectSessionView(previous, access, viewId, now));
  }, [access]);

  const prepareView = useCallback((viewId: string) => {
    const now = Date.now();
    setSelection(previous => selectSessionView(previous, access, viewId, now, true));
  }, [access]);

  const releaseViews = useCallback(() => setSelection(undefined), []);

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

  return {
    settings,
    layout,
    effectiveViewId,
    guests: selected?.guests ?? [],
    workbenchState,
    sidebarTabs,
    setHeaderWidthPx: handleHeaderWidthChange,
    selectView,
    prepareView,
    releaseViews,
    togglePin,
    openWorkbench,
    closeWorkbench,
  };
}
