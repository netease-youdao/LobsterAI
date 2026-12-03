import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { DSH_ECOSYSTEM_PARTITION } from '../../../shared/dshEngine/hostConstants';
import {
  buildDshSessionViewHash,
  buildDshSessionViewUrl,
  type DshSessionObservabilityViewId,
} from './sessionObservability';

interface DshSessionWebviewElement extends HTMLElement {
  reload?: () => void;
  executeJavaScript?: (code: string) => Promise<unknown>;
}

interface DshWebviewFailLoadEvent extends Event {
  errorCode?: number;
  errorDescription?: string;
  isMainFrame?: boolean;
}

export interface DshSessionObservabilityViewProps {
  dshSessionId: string;
  view: DshSessionObservabilityViewId;
  visible: boolean;
  onReturnToChat: () => void;
}

const EMBED_READY_POLL_INTERVAL_MS = 120;
const EMBED_READY_TIMEOUT_MS = 4500;

const readDocumentTheme = (): 'light' | 'dark' =>
  typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';

export const DshSessionObservabilityView: React.FC<DshSessionObservabilityViewProps> = ({
  dshSessionId,
  view,
  visible,
  onReturnToChat,
}) => {
  const t = (key: string) => i18nService.t(key);
  const language: 'zh' | 'en' = i18nService.getLanguage() === 'en' ? 'en' : 'zh';

  const [effectiveTheme, setEffectiveTheme] = useState<'light' | 'dark'>(readDocumentTheme);
  const [initialWebviewUrl, setInitialWebviewUrl] = useState<string | null>(null);
  const [webviewMountKey, setWebviewMountKey] = useState(0);
  const [isLoadingUrl, setIsLoadingUrl] = useState(true);
  const [isWebviewReady, setIsWebviewReady] = useState(false);
  const [isEmbedReady, setIsEmbedReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const webviewRef = useRef<DshSessionWebviewElement | null>(null);
  const [webviewNode, setWebviewNode] = useState<DshSessionWebviewElement | null>(null);
  const latestOriginRef = useRef<string | null>(null);
  const latestTargetRef = useRef({
    sessionId: dshSessionId,
    view,
    theme: effectiveTheme,
    language,
  });
  latestTargetRef.current = {
    sessionId: dshSessionId,
    view,
    theme: effectiveTheme,
    language,
  };

  // Keep embedded DSH view aligned with LobsterAI's live light/dark theme.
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

  const fetchAuthenticatedUrl = useCallback(async (forceRemount = false) => {
    setIsLoadingUrl(true);
    setLoadError(null);
    try {
      const res = await dshHostService.getWebUrl();
      if (!res?.ok || !res.url) {
        setLoadError(res?.error || t('dshPluginsEmbeddedHostUnavailable'));
        setInitialWebviewUrl(null);
        return;
      }
      let nextOrigin: string | null = null;
      try {
        nextOrigin = new URL(res.url).origin;
      } catch {
        nextOrigin = null;
      }
      const originChanged = !latestOriginRef.current || latestOriginRef.current !== nextOrigin;
      if (originChanged || forceRemount || !initialWebviewUrl) {
        latestOriginRef.current = nextOrigin;
        setIsWebviewReady(false);
        setIsEmbedReady(false);
        const { sessionId, view: targetView, theme, language: lang } = latestTargetRef.current;
        setInitialWebviewUrl(
          buildDshSessionViewUrl(res.url, {
            sessionId,
            view: targetView,
            theme,
            language: lang,
          }),
        );
        setWebviewMountKey((prev) => prev + 1);
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
      setInitialWebviewUrl(null);
    } finally {
      setIsLoadingUrl(false);
    }
  }, [initialWebviewUrl]);

  useEffect(() => {
    void fetchAuthenticatedUrl(false);
    // Run on initial mount; subsequent view/session/theme/lang changes update hash in-place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleWebviewRef = useCallback((node: DshSessionWebviewElement | null) => {
    if (webviewRef.current === node) return;
    webviewRef.current = node;
    setIsWebviewReady(false);
    setIsEmbedReady(false);
    setWebviewNode(node);
  }, []);

  const syncEmbedHash = useCallback((node: DshSessionWebviewElement | null) => {
    if (!node?.executeJavaScript) return;
    const { sessionId, view: targetView, theme, language: lang } = latestTargetRef.current;
    const nextHash = `#${buildDshSessionViewHash({
      sessionId,
      view: targetView,
      theme,
      language: lang,
    })}`;
    void node
      .executeJavaScript(
        `if (window.location.hash !== ${JSON.stringify(nextHash)}) { window.location.hash = ${JSON.stringify(nextHash)}; }`,
      )
      .catch(() => {
        // Ignore transient execution errors during navigation/teardown.
      });
  }, []);

  useEffect(() => {
    if (!webviewNode) return undefined;

    let cancelled = false;
    let pollTimer: number | null = null;

    const clearPoll = () => {
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const waitForEmbedReady = (startedAt: number) => {
      if (cancelled || !webviewNode.executeJavaScript) {
        setIsEmbedReady(true);
        return;
      }
      void webviewNode
        .executeJavaScript('document.documentElement.dataset.lobsterEmbedReady === "true"')
        .then((ready) => {
          if (cancelled) return;
          if (ready === true || Date.now() - startedAt >= EMBED_READY_TIMEOUT_MS) {
            setIsEmbedReady(true);
            return;
          }
          pollTimer = window.setTimeout(() => {
            waitForEmbedReady(startedAt);
          }, EMBED_READY_POLL_INTERVAL_MS);
        })
        .catch(() => {
          if (cancelled) return;
          if (Date.now() - startedAt >= EMBED_READY_TIMEOUT_MS) {
            setIsEmbedReady(true);
            return;
          }
          pollTimer = window.setTimeout(() => {
            waitForEmbedReady(startedAt);
          }, EMBED_READY_POLL_INTERVAL_MS);
        });
    };

    const handleDomReady = () => {
      setLoadError(null);
      setIsWebviewReady(true);
      syncEmbedHash(webviewNode);
      clearPoll();
      waitForEmbedReady(Date.now());
    };

    const handleFailLoad = (event: Event) => {
      const failEvent = event as DshWebviewFailLoadEvent;
      // Ignore ERR_ABORTED (-3, fired during normal 303 auth redirects) and subframes.
      if (failEvent.errorCode === -3 || failEvent.isMainFrame === false) {
        return;
      }
      clearPoll();
      setLoadError(failEvent.errorDescription || t('dshPluginsEmbeddedLoadFailed'));
      setIsWebviewReady(true);
      setIsEmbedReady(true);
    };

    webviewNode.addEventListener('dom-ready', handleDomReady);
    webviewNode.addEventListener('did-fail-load', handleFailLoad);
    return () => {
      cancelled = true;
      clearPoll();
      webviewNode.removeEventListener('dom-ready', handleDomReady);
      webviewNode.removeEventListener('did-fail-load', handleFailLoad);
    };
  }, [syncEmbedHash, webviewNode]);

  // Switch between Trajectory / Stats / sessions / theme / language without reloading the webview.
  useEffect(() => {
    if (!isWebviewReady || !webviewNode) return;
    syncEmbedHash(webviewNode);
  }, [dshSessionId, effectiveTheme, isWebviewReady, language, syncEmbedHash, view, webviewNode]);

  const showLoadingOverlay =
    visible && (isLoadingUrl || (Boolean(initialWebviewUrl) && (!isWebviewReady || !isEmbedReady))) && !loadError;

  return (
    <div
      data-session-observability-view={view}
      aria-hidden={!visible}
      className={`absolute inset-0 bg-background ${
        visible ? 'z-20 visible opacity-100' : '-z-10 invisible pointer-events-none opacity-0'
      }`}
    >
      {initialWebviewUrl && !loadError && (
        React.createElement('webview', {
          key: webviewMountKey,
          ref: handleWebviewRef,
          src: initialWebviewUrl,
          partition: DSH_ECOSYSTEM_PARTITION,
          className: 'h-full w-full',
          allowpopups: 'true',
        })
      )}

      {showLoadingOverlay && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-background">
          <ArrowPathIcon className="h-5 w-5 animate-spin text-secondary" />
          <p className="text-xs text-secondary">{t('coworkSessionObservabilityLoading')}</p>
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
            <button
              type="button"
              onClick={onReturnToChat}
              className="inline-flex h-8 items-center rounded-lg border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised"
            >
              {t('coworkSessionObservabilityReturnToChat')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default DshSessionObservabilityView;
