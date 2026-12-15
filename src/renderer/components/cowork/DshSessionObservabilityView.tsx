import { ArrowPathIcon, ArrowTopRightOnSquareIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import { DSH_ECOSYSTEM_PARTITION } from '../../../shared/dshEngine/hostConstants';
import { SessionViewReadyState } from '../../../shared/dshEngine/sessionExtensions';
import { useDshEmbedUrl } from '../dsh/useDshEmbedUrl';
import {
  buildDshSessionViewHash,
  buildDshSessionViewTargetKey,
  buildDshSessionViewUrl,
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

export interface DshSessionViewHostProps {
  dshSessionId: string;
  view: string;
  visible: boolean;
  onReturnToChat: () => void;
  onOpenWorkbench?: () => void;
}

export type DshSessionObservabilityViewProps = DshSessionViewHostProps;

const EMBED_READY_POLL_INTERVAL_MS = 120;
const EMBED_READY_TIMEOUT_MS = 4500;

const readDocumentTheme = (): 'light' | 'dark' =>
  typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';

export const DshSessionViewHost: React.FC<DshSessionViewHostProps> = ({
  dshSessionId,
  view,
  visible,
  onReturnToChat,
  onOpenWorkbench,
}) => {
  const t = (key: string) => i18nService.t(key);
  const language: 'zh' | 'en' = i18nService.getLanguage() === 'en' ? 'en' : 'zh';

  const [effectiveTheme, setEffectiveTheme] = useState<'light' | 'dark'>(readDocumentTheme);
  const [isWebviewReady, setIsWebviewReady] = useState(false);
  const [embedStatus, setEmbedStatus] = useState<SessionViewReadyState>(SessionViewReadyState.Loading);

  const webviewRef = useRef<DshSessionWebviewElement | null>(null);
  const [webviewNode, setWebviewNode] = useState<DshSessionWebviewElement | null>(null);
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

  const { initialWebviewUrl, webviewMountKey, isLoadingUrl, loadError, setLoadError, fetchAuthenticatedUrl } =
    useDshEmbedUrl(base => buildDshSessionViewUrl(base, latestTargetRef.current));

  const handleWebviewRef = useCallback((node: DshSessionWebviewElement | null) => {
    if (webviewRef.current === node) return;
    webviewRef.current = node;
    setIsWebviewReady(false);
    setEmbedStatus(SessionViewReadyState.Loading);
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

    const handleDomReady = () => {
      setLoadError(null);
      setIsWebviewReady(true);
    };

    const handleFailLoad = (event: Event) => {
      const failEvent = event as DshWebviewFailLoadEvent;
      // Ignore ERR_ABORTED (-3, fired during normal 303 auth redirects) and subframes.
      if (failEvent.errorCode === -3 || failEvent.isMainFrame === false) {
        return;
      }
      setLoadError(failEvent.errorDescription || t('dshPluginsEmbeddedLoadFailed'));
      setIsWebviewReady(true);
      setEmbedStatus(SessionViewReadyState.Error);
    };

    webviewNode.addEventListener('dom-ready', handleDomReady);
    webviewNode.addEventListener('did-fail-load', handleFailLoad);
    return () => {
      webviewNode.removeEventListener('dom-ready', handleDomReady);
      webviewNode.removeEventListener('did-fail-load', handleFailLoad);
    };
  }, [setLoadError, webviewNode]);

  // Switch between views / sessions / theme / language without reloading the webview,
  // and wait for `embed-shell` to confirm the exact `session-view:<sessionId>:<view>` target.
  useEffect(() => {
    if (!isWebviewReady || !webviewNode || loadError) return undefined;
    syncEmbedHash(webviewNode);
    const expectedTarget = buildDshSessionViewTargetKey(dshSessionId, view);
    setEmbedStatus(SessionViewReadyState.Loading);

    let cancelled = false;
    let pollTimer: number | null = null;
    const startedAt = Date.now();

    const clearPoll = () => {
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const pollReady = () => {
      if (cancelled || !webviewNode.executeJavaScript) return;
      void webviewNode
        .executeJavaScript(
          '({ready:document.documentElement.dataset.lobsterEmbedReady,target:document.documentElement.dataset.lobsterEmbedTarget})',
        )
        .then((raw) => {
          if (cancelled) return;
          const state = raw as { ready?: string; target?: string } | undefined;
          if (state?.ready === 'true' && state.target === expectedTarget) {
            setEmbedStatus(SessionViewReadyState.Ready);
            return;
          }
          if (state?.ready === 'missing' || Date.now() - startedAt >= EMBED_READY_TIMEOUT_MS) {
            setEmbedStatus(SessionViewReadyState.Missing);
            return;
          }
          pollTimer = window.setTimeout(pollReady, EMBED_READY_POLL_INTERVAL_MS);
        })
        .catch(() => {
          if (cancelled) return;
          if (Date.now() - startedAt >= EMBED_READY_TIMEOUT_MS) {
            setEmbedStatus(SessionViewReadyState.Missing);
            return;
          }
          pollTimer = window.setTimeout(pollReady, EMBED_READY_POLL_INTERVAL_MS);
        });
    };

    pollTimer = window.setTimeout(pollReady, 40);
    return () => {
      cancelled = true;
      clearPoll();
    };
  }, [dshSessionId, effectiveTheme, isWebviewReady, language, loadError, syncEmbedHash, view, webviewNode]);

  const handleRetry = () => {
    setLoadError(null);
    setEmbedStatus(SessionViewReadyState.Loading);
    if (webviewRef.current && initialWebviewUrl && isWebviewReady) {
      setIsWebviewReady(false);
      webviewRef.current.reload?.();
      return;
    }
    void fetchAuthenticatedUrl(true);
  };

  const isMissing = !loadError && embedStatus === SessionViewReadyState.Missing;
  const isConfirmedReady = !loadError && isWebviewReady && embedStatus === SessionViewReadyState.Ready;
  const showLoadingOverlay =
    visible && !loadError && !isMissing && (isLoadingUrl || (Boolean(initialWebviewUrl) && !isConfirmedReady));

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
          className: isConfirmedReady ? 'h-full w-full' : 'invisible h-full w-full',
          allowpopups: 'true',
        })
      )}

      {showLoadingOverlay && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-background">
          <ArrowPathIcon className="h-5 w-5 animate-spin text-secondary" />
          <p className="text-xs text-secondary">{t('coworkSessionObservabilityLoading')}</p>
        </div>
      )}

      {(loadError || isMissing) && (
        <div className="absolute inset-0 z-10 flex h-full flex-col items-center justify-center bg-background px-6 text-center">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400/15 text-amber-600 dark:text-amber-400">
            <ExclamationTriangleIcon className="h-5 w-5" />
          </span>
          <h2 className="mt-3 text-sm font-medium text-foreground">
            {t(loadError ? 'dshPluginsEmbeddedLoadFailed' : 'coworkSessionViewMissingTitle')}
          </h2>
          <p className="mt-1 max-w-md text-xs text-secondary">
            {loadError || t('coworkSessionViewMissingDesc')}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-action px-3.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover"
            >
              <ArrowPathIcon className="h-3.5 w-3.5" />
              {t('dshPluginsEmbeddedRetry')}
            </button>
            {onOpenWorkbench && (
              <button
                type="button"
                onClick={onOpenWorkbench}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised"
              >
                <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
                {t('coworkSessionExtensionOpenWorkbench')}
              </button>
            )}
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

export const DshSessionObservabilityView = DshSessionViewHost;
export default DshSessionViewHost;
