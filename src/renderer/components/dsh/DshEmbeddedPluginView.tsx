import {
  ArrowPathIcon,
  ArrowUturnLeftIcon,
  Cog6ToothIcon,
  EllipsisHorizontalIcon,
  ExclamationTriangleIcon,
  PuzzlePieceIcon,
  ViewColumnsIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type DshEmbeddedPluginTarget, dshHostService, logWebUi } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { DSH_ECOSYSTEM_PARTITION } from '../../../shared/dshEngine/hostConstants';
import { WebUiPhase, WebUiSource } from '../../../shared/dshEngine/webUiDiagnostics';
import { validPluginDraft, WorkbenchIpc } from '../../../shared/dshEngine/workbench';
import { MANAGEMENT_PAGE_TITLE_TEXT } from '../common/managementTypography';
import { isDismissEscapeEvent } from '../common/modalEscape';
import ComposeIcon from '../icons/ComposeIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import { MAC_TRAFFIC_LIGHT_INSET_CLASS } from '../window/windowZoom';
import {
  buildDshEmbeddedPluginHash,
  buildDshEmbeddedPluginUrl,
  currentEmbeddedPanel,
  getDshPluginPanelKey,
} from './pluginViewModel';
import { useDshEmbedUrl } from './useDshEmbedUrl';

interface DshPluginWebviewElement extends HTMLElement {
  reload?: () => void;
  executeJavaScript?: (code: string) => Promise<unknown>;
  getURL?: () => string;
}

interface DshWebviewFailLoadEvent extends Event {
  errorCode?: number;
  errorDescription?: string;
  isMainFrame?: boolean;
}

export interface DshEmbeddedPluginViewProps {
  plugin: DshEmbeddedPluginTarget;
  settingsOnly?: boolean;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  onDraft?: (text: string) => void;
  onManagePlugins?: () => void;
  updateBadge?: React.ReactNode;
}

const readDocumentTheme = (): 'light' | 'dark' =>
  typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';

export const DshEmbeddedPluginView: React.FC<DshEmbeddedPluginViewProps> = ({
  plugin,
  settingsOnly = false,
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  onDraft,
  onManagePlugins,
  updateBadge,
}) => {
  const t = (key: string) => i18nService.t(key);
  const language: 'zh' | 'en' = i18nService.getLanguage() === 'en' ? 'en' : 'zh';
  const isMac = window.electron.platform === 'darwin';
  const isWindows = window.electron.platform === 'win32';

  const [effectiveTheme, setEffectiveTheme] = useState<'light' | 'dark'>(readDocumentTheme);
  const [isWebviewReady, setIsWebviewReady] = useState(false);

  const panelKey = getDshPluginPanelKey(plugin);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const [missingKey, setMissingKey] = useState<string | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const canExpand = !settingsOnly && !dshHostService.nativeChat;
  const expanded = canExpand && expandedKey === panelKey;
  const source = expanded ? WebUiSource.Expanded : settingsOnly ? WebUiSource.PluginSettings : WebUiSource.PluginPage;
  const productComposer = !!onDraft;

  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const webviewRef = useRef<DshPluginWebviewElement | null>(null);
  const [webviewNode, setWebviewNode] = useState<DshPluginWebviewElement | null>(null);
  const latestTargetRef = useRef({
    productComposer,
    panelId: plugin.panelId,
    panelKind: plugin.panelKind,
    panelModule: plugin.panelModule,
    expanded,
    theme: effectiveTheme,
    language,
  });
  latestTargetRef.current = {
    productComposer,
    panelId: plugin.panelId,
    panelKind: plugin.panelKind,
    panelModule: plugin.panelModule,
    expanded,
    theme: effectiveTheme,
    language,
  };

  // Keep embedded DSH plugin appearance aligned with LobsterAI's live light/dark theme.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const syncTheme = () => setEffectiveTheme(readDocumentTheme());
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  const { initialWebviewUrl, webviewMountKey, isLoadingUrl, loadError, setLoadError, fetchAuthenticatedUrl } =
    useDshEmbedUrl(base => buildDshEmbeddedPluginUrl(base, latestTargetRef.current), source, plugin.panelId);

  const handleWebviewRef = useCallback((node: DshPluginWebviewElement | null) => {
    if (webviewRef.current === node) return;
    webviewRef.current = node;
    setIsWebviewReady(false);
    setWebviewNode(node);
  }, []);

  const syncEmbedHash = useCallback((node: DshPluginWebviewElement | null) => {
    if (!node?.executeJavaScript) return;
    const hash = buildDshEmbeddedPluginHash(latestTargetRef.current);
    const nextHash = `#${hash}${latestTargetRef.current.expanded ? '&full=1' : ''}`;
    void node
      .executeJavaScript(
        `if (window.location.hash !== ${JSON.stringify(nextHash)}) { window.location.hash = ${JSON.stringify(nextHash)}; }`,
      )
      .catch(() => {
        // Ignore transient execution errors during navigation/teardown.
      });
  }, []);

  useLayoutEffect(() => {
    setConfirmedKey(null);
    setMissingKey(null);
  }, [expanded, panelKey, webviewNode]);

  useLayoutEffect(() => {
    if (!webviewNode || expanded || !initialWebviewUrl) return;
    const receive = (event: Event) => {
      const { channel, args } = event as Event & { channel?: string; args?: unknown[] };
      if (!args || webviewRef.current !== webviewNode
        || (channel !== WorkbenchIpc.EmbeddedReady && channel !== WorkbenchIpc.EmbeddedDraft)) return;
      const params = currentEmbeddedPanel(webviewNode.getURL?.(), initialWebviewUrl, panelKey);
      if (!params) return;
      if (channel === WorkbenchIpc.EmbeddedReady && args[0] === panelKey) {
        setLoadError(null);
        setIsWebviewReady(true);
        setConfirmedKey(panelKey);
        setMissingKey(null);
      }
      if (channel === WorkbenchIpc.EmbeddedDraft && onDraft && isWebviewReady && args[0] === plugin.panelId
        && params.get('composer') === 'product' && validPluginDraft(args[1])) onDraft(args[1]);
    };
    webviewNode.addEventListener('ipc-message', receive);
    return () => webviewNode.removeEventListener('ipc-message', receive);
  }, [expanded, initialWebviewUrl, isWebviewReady, onDraft, panelKey, plugin.panelId, setLoadError, webviewNode]);

  useLayoutEffect(() => {
    if (!webviewNode) return undefined;

    const handleDomReady = () => {
      setLoadError(null);
      setIsWebviewReady(true);
      syncEmbedHash(webviewNode);
    };

    const handleFailLoad = (event: Event) => {
      const failEvent = event as DshWebviewFailLoadEvent;
      // Ignore ERR_ABORTED (-3, fired during normal 303 auth redirects) and subframes.
      if (failEvent.errorCode === -3 || failEvent.isMainFrame === false) {
        return;
      }
      setLoadError(failEvent.errorDescription || t('dshPluginsEmbeddedLoadFailed'));
      setIsWebviewReady(true);
    };

    // A cached guest can finish parsing while the view ref is being attached.
    // The final navigation event also lets a missed dom-ready recover.
    webviewNode.addEventListener('dom-ready', handleDomReady);
    webviewNode.addEventListener('did-finish-load', handleDomReady);
    webviewNode.addEventListener('did-fail-load', handleFailLoad);
    return () => {
      webviewNode.removeEventListener('dom-ready', handleDomReady);
      webviewNode.removeEventListener('did-finish-load', handleDomReady);
      webviewNode.removeEventListener('did-fail-load', handleFailLoad);
    };
  }, [setLoadError, syncEmbedHash, webviewNode]);

  useEffect(() => {
    if (!webviewNode || isWebviewReady || loadError) return;
    const timer = window.setTimeout(() => setLoadError(i18nService.t('dshPluginsEmbeddedLoadFailed')), 15_000);
    return () => window.clearTimeout(timer);
  }, [isWebviewReady, loadError, setLoadError, webviewNode]);

  // Switch plugin panel / theme / language instantaneously without reloading the webview.
  useEffect(() => {
    if (!isWebviewReady || !webviewNode) return;
    syncEmbedHash(webviewNode);
    if (expanded || confirmedKey === panelKey) return;
    let disposed = false;
    let expired = false;
    let timer: number;
    // A hanging guest script must not hide the existing retry action.
    const timeout = window.setTimeout(() => {
      // Keep accepting an in-flight confirmation for this exact guest.
      expired = true;
      window.clearTimeout(timer);
      setMissingKey(panelKey);
    }, 10_000);
    const checkTarget = async () => {
      const state = await webviewNode.executeJavaScript?.(
        '({ready:document.documentElement.dataset.lobsterEmbedReady,target:document.documentElement.dataset.lobsterEmbedTarget})',
      ).catch(() => undefined) as { ready?: string; target?: string } | undefined;
      if (disposed) return;
      if (state?.ready === 'true' && state.target === panelKey) {
        window.clearTimeout(timeout);
        setConfirmedKey(panelKey);
        setMissingKey(null);
        return;
      }
      if (state?.ready === 'missing') setMissingKey(panelKey);
      if (!expired) timer = window.setTimeout(checkTarget, 500);
    };
    timer = window.setTimeout(checkTarget, 80);
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      window.clearTimeout(timer);
    };
  }, [confirmedKey, effectiveTheme, expanded, isWebviewReady, language, panelKey, productComposer, syncEmbedHash, webviewNode]);

  useEffect(() => {
    setExpandedKey(null);
    setMoreMenuOpen(false);
  }, [panelKey]);

  useEffect(() => {
    if (!moreMenuOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isDismissEscapeEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setMoreMenuOpen(false);
    };
    // Electron <webview> captures clicks without bubbling pointerdown to the host document.
    const handleClose = () => setMoreMenuOpen(false);
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleClose);
    window.addEventListener('resize', handleClose);
    webviewNode?.addEventListener('focus', handleClose);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleClose);
      window.removeEventListener('resize', handleClose);
      webviewNode?.removeEventListener('focus', handleClose);
    };
  }, [moreMenuOpen, webviewNode]);

  const handleReload = () => {
    setLoadError(null);
    if (webviewRef.current && initialWebviewUrl && isWebviewReady) {
      setIsWebviewReady(false);
      setConfirmedKey(null);
      setMissingKey(null);
      logWebUi(source, WebUiPhase.Reload, plugin.panelId);
      webviewRef.current.reload?.();
      return;
    }
    void fetchAuthenticatedUrl(true);
  };

  const unconfirmed = !expanded && confirmedKey !== panelKey;
  const showLoadingOverlay = (isLoadingUrl || (Boolean(initialWebviewUrl)
    && (!isWebviewReady || (unconfirmed && missingKey !== panelKey)))) && !loadError;

  return (
    <div
      data-skin-management-page="true"
      className="relative z-10 flex h-full flex-col bg-background"
    >
      {/* Native LobsterAI Header Strip */}
      {!settingsOnly && <div className="draggable relative z-20 flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2.5 h-8">
          {isSidebarCollapsed && !isWindows && (
            <div className={`non-draggable flex items-center gap-1 ${isMac ? MAC_TRAFFIC_LIGHT_INSET_CLASS : ''}`}>
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label={t('expand')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
              >
                <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
              </button>
              <button
                type="button"
                onClick={onNewChat}
                aria-label={t('newChat')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
              >
                <ComposeIcon className="h-4 w-4" />
              </button>
              {updateBadge}
            </div>
          )}

          <div className="flex min-w-0 items-center gap-2">
            {plugin.icon ? (
              <img
                src={plugin.icon}
                alt=""
                className="h-[18px] w-[18px] shrink-0 rounded object-contain"
              />
            ) : (
              <PuzzlePieceIcon className="h-[18px] w-[18px] shrink-0 text-secondary" />
            )}
            <h1 className={`truncate ${MANAGEMENT_PAGE_TITLE_TEXT} font-semibold text-foreground`}>
              {plugin.title}
            </h1>
          </div>
        </div>

        <div ref={moreMenuRef} className="non-draggable relative shrink-0">
          <button
            type="button"
            onClick={() => setMoreMenuOpen((prev) => !prev)}
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            aria-label={t('dshPluginsMoreActions')}
            title={t('dshPluginsMoreActions')}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised hover:text-foreground ${
              moreMenuOpen ? 'bg-surface-raised text-foreground' : ''
            }`}
          >
            <EllipsisHorizontalIcon className="h-4 w-4" />
          </button>

          {moreMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 z-30 mt-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface p-1 shadow-popover"
            >
              {canExpand && (expanded ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setExpandedKey(null);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                >
                  <ArrowUturnLeftIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate">{t('dshPanelRestore')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setExpandedKey(panelKey);
                  }}
                  className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-raised"
                >
                  <ViewColumnsIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-foreground">
                      {t('dshPanelExpand')}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-secondary">
                      {t('dshPanelExpandHint')}
                    </span>
                  </span>
                </button>
              ))}

              <button
                type="button"
                role="menuitem"
                title={t('dshPluginsEmbeddedReloadHint')}
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleReload();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
              >
                <ArrowPathIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                <span className="min-w-0 flex-1 truncate">{t('dshPluginsEmbeddedReload')}</span>
              </button>

              {onManagePlugins && (
                <>
                  <div className="my-1 h-px bg-border" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onManagePlugins();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                  >
                    <Cog6ToothIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1 truncate">{t('dshPluginsEmbeddedManage')}</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>}

      {/* Chromeless Embedded Plugin Content */}
      <div className="relative flex-1 min-h-0 bg-background">
        {initialWebviewUrl && !loadError && (
          React.createElement('webview', {
            key: webviewMountKey,
            ref: handleWebviewRef,
            src: initialWebviewUrl,
            partition: DSH_ECOSYSTEM_PARTITION,
            className: unconfirmed ? 'invisible h-full w-full' : 'h-full w-full',
            allowpopups: settingsOnly ? undefined : 'true',
          })
        )}

        {unconfirmed && missingKey === panelKey && !showLoadingOverlay && !loadError && (
          <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-secondary">
            <ExclamationTriangleIcon className="h-6 w-6 text-amber-500" />
            {t(settingsOnly ? 'dshPluginsEmbeddedLoadFailed' : 'dshPanelUnavailable')}
            <div className="flex items-center gap-4">
              <button type="button" className="text-action underline" onClick={handleReload}>{t('dshPluginsEmbeddedReload')}</button>
              {canExpand && <button type="button" className="text-action underline" onClick={() => setExpandedKey(panelKey)}>{t('dshPanelExpand')}</button>}
            </div>
          </div>
        )}

        {showLoadingOverlay && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-background">
            <ArrowPathIcon className="h-5 w-5 animate-spin text-secondary" />
            <p className="text-xs text-secondary">{t('dshPluginsEmbeddedLoading')}</p>
          </div>
        )}

        {loadError && (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400/15 text-amber-600 dark:text-amber-400">
              <ExclamationTriangleIcon className="h-5 w-5" />
            </span>
            <h2 className="mt-3 text-sm font-medium text-foreground">
              {t('dshPluginsEmbeddedLoadFailed')}
            </h2>
            <p className="mt-1 max-w-md text-xs text-secondary">{loadError}</p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void fetchAuthenticatedUrl(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-action px-3.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover"
              >
                <ArrowPathIcon className="h-3.5 w-3.5" />
                {t('dshPluginsEmbeddedRetry')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
