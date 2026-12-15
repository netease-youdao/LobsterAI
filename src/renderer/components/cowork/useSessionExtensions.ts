import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  fetchSessionExtensionCatalog,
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
    DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  );
  const [catalog, setCatalog] = useState<SessionExtensionCatalogSnapshot>(
    EMPTY_SESSION_EXTENSION_CATALOG,
  );
  const [headerWidthPx, setHeaderWidthPx] = useState<number | null>(null);
  const [requestedViewId, setRequestedViewId] = useState<string>(BuiltinSessionViewId.Chat);
  const [lastActiveExtensionViewId, setLastActiveExtensionViewId] = useState<string | null>(null);
  const [hasActivatedView, setHasActivatedView] = useState(false);
  const [workbenchState, setWorkbenchState] = useState<SessionWorkbenchState>({ open: false });

  useEffect(() => {
    let active = true;
    void loadDshSessionExtensionSettings().then((loaded) => {
      if (active) setSettings(loaded);
    });
    const offSettings = subscribeDshSessionExtensionSettings((next) => {
      if (active) setSettings(next);
    });
    void fetchSessionExtensionCatalog().then((snapshot) => {
      if (active) setCatalog(snapshot);
    });
    const offCatalog = subscribeSessionExtensionCatalog((snapshot) => {
      if (active) setCatalog(snapshot);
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
      language,
      t: (key) => i18nService.t(key),
    }),
    [
      catalog,
      dshSessionId,
      headerWidthPx,
      isConversationSearchOpen,
      isExportingImage,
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
    if (!settings.enabled || !dshSessionId) {
      setRequestedViewId(BuiltinSessionViewId.Chat);
      setHasActivatedView(false);
      setLastActiveExtensionViewId(null);
    }
  }, [dshSessionId, settings.enabled]);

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
    setHeaderWidthPx,
    selectView,
    togglePin,
    openWorkbench,
    closeWorkbench,
  };
}
