import { ArrowPathIcon, ArrowTopRightOnSquareIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';

import { i18nService } from '@/services/i18n';

import { DSH_ECOSYSTEM_PARTITION } from '../../../shared/dshEngine/hostConstants';
import { BuiltinSessionViewId, SessionViewReadyState } from '../../../shared/dshEngine/sessionExtensions';
import { WebUiSource } from '../../../shared/dshEngine/webUiDiagnostics';
import { useDshEmbedUrl } from '../dsh/useDshEmbedUrl';
import {
  buildDshSessionViewHash,
  buildDshSessionViewTargetKey,
  buildDshSessionViewUrl,
} from './sessionObservability';
import { type SessionViewCheck, watchSessionView } from './sessionViewReadiness';

interface DshSessionWebviewElement extends HTMLElement {
  executeJavaScript?: (code: string) => Promise<unknown>;
  getURL?: () => string;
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

const readDocumentTheme = (): 'light' | 'dark' =>
  typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';

function logViewLoad(message: string) {
  try {
    window.electron?.log?.fromRenderer?.('info', 'DshSessionView', message);
  } catch {
    // Diagnostics cannot interrupt view recovery.
  }
}

// A trajectory guest is scoped to one binding. Other extension views can
// continue switching within their own shared client by changing the hash.
export const DshSessionViewHost: React.FC<DshSessionViewHostProps> = props => (
  <SessionViewGuest key={props.view === BuiltinSessionViewId.Trajectory ? props.dshSessionId : undefined} {...props} />
);

const SessionViewGuest: React.FC<DshSessionViewHostProps> = ({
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
  const [result, setResult] = useState<SessionViewCheck | null>(null);
  const [webviewNode, setWebviewNode] = useState<DshSessionWebviewElement | null>(null);
  const target = buildDshSessionViewTargetKey(dshSessionId, view);
  const options = { sessionId: dshSessionId, view, theme: effectiveTheme, language };
  const hash = buildDshSessionViewHash(options);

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
    useDshEmbedUrl(base => buildDshSessionViewUrl(base, options), WebUiSource.SessionExtension, view);

  const handleWebviewRef = useCallback((node: DshSessionWebviewElement | null) => {
    setIsWebviewReady(false);
    setResult(null);
    setWebviewNode(node);
  }, []);

  useLayoutEffect(() => {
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
      setIsWebviewReady(false);
    };

    webviewNode.addEventListener('dom-ready', handleDomReady);
    webviewNode.addEventListener('did-finish-load', handleDomReady);
    webviewNode.addEventListener('did-fail-load', handleFailLoad);
    return () => {
      webviewNode.removeEventListener('dom-ready', handleDomReady);
      webviewNode.removeEventListener('did-finish-load', handleDomReady);
      webviewNode.removeEventListener('did-fail-load', handleFailLoad);
    };
  }, [setLoadError, webviewNode]);

  useLayoutEffect(() => {
    if (!visible || !isWebviewReady || !webviewNode?.executeJavaScript || loadError) {
      setResult(null);
      return undefined;
    }
    const source = view === BuiltinSessionViewId.Trajectory && initialWebviewUrl
      ? { node: webviewNode, initialUrl: initialWebviewUrl } : undefined;
    return watchSessionView(target, hash, webviewNode.executeJavaScript.bind(webviewNode), setResult, logViewLoad, source);
  }, [visible, isWebviewReady, webviewNode, loadError, target, hash, view, initialWebviewUrl]);

  useEffect(() => {
    if (loadError) logViewLoad('status=error');
  }, [loadError]);

  const handleRetry = () => {
    setIsWebviewReady(false);
    setResult(null);
    void fetchAuthenticatedUrl(true);
  };

  // Compare during render so a new session can never paint the previous session's webview.
  const status = result?.target === target ? result.status : SessionViewReadyState.Loading;
  const isSlow = !loadError && status === SessionViewReadyState.Slow;
  const isConfirmedReady = visible && !loadError && isWebviewReady && status === SessionViewReadyState.Ready;
  const showActions = Boolean(loadError) || isSlow || status === SessionViewReadyState.Missing;
  const showLoadingOverlay = visible && !showActions && (isLoadingUrl || !isConfirmedReady);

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

      {visible && showActions && (
        <div className="absolute inset-0 z-10 flex h-full flex-col items-center justify-center bg-background px-6 text-center">
          {isSlow ? (
            <ArrowPathIcon className="h-5 w-5 animate-spin text-secondary" />
          ) : (
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400/15 text-amber-600 dark:text-amber-400">
              <ExclamationTriangleIcon className="h-5 w-5" />
            </span>
          )}
          <h2 className="mt-3 text-sm font-medium text-foreground">
            {loadError ? t('dshPluginsEmbeddedLoadFailed')
              : t(isSlow ? 'coworkSessionViewSlowTitle' : 'coworkSessionViewMissingTitle')}
          </h2>
          <p className="mt-1 max-w-md text-xs text-secondary">
            {loadError || t(isSlow ? 'coworkSessionViewSlowDesc' : 'coworkSessionViewMissingDesc')}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={isLoadingUrl}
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
