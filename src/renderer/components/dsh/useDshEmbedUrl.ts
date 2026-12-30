import { useCallback, useEffect, useRef, useState } from 'react';

import { dshHostService, logWebUi } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';
import {
  beginLatestAsyncRequest,
  invalidateLatestAsyncRequest,
  isLatestAsyncRequest,
} from '@/services/latestAsyncRequest';

import { WebUiPhase, type WebUiSource } from '../../../shared/dshEngine/webUiDiagnostics';
import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';

// Both embedded surfaces keep their webview across hash changes. A restarted
// host has a new authenticated URL, even if it happens to reuse the same port.
export function useDshEmbedUrl(buildUrl: (base: string) => string, source: WebUiSource, target: string) {
  const origin = useRef({ source, target });
  origin.current = { source, target };
  const logged = useRef<string>();
  useEffect(() => {
    const key = source + '/' + target;
    if (logged.current !== key) logWebUi(source, WebUiPhase.Request, target);
    logged.current = key;
  }, [source, target]);
  const buildUrlRef = useRef(buildUrl);
  buildUrlRef.current = buildUrl;
  const request = useRef(0);
  const currentBase = useRef<string | null>(null);
  const [initialWebviewUrl, setInitialWebviewUrl] = useState<string | null>(null);
  const [webviewMountKey, setWebviewMountKey] = useState(0);
  const [isLoadingUrl, setIsLoadingUrl] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchAuthenticatedUrl = useCallback(async (forceRemount = false) => {
    const id = beginLatestAsyncRequest(request);
    if (forceRemount) logWebUi(origin.current.source, WebUiPhase.Retry, origin.current.target);
    if (!currentBase.current || forceRemount) setIsLoadingUrl(true);
    try {
      const res = await dshHostService.getWebUrl();
      if (!isLatestAsyncRequest(request, id)) return;
      if (!res?.ok || !res.url) {
        throw new Error(res?.error || i18nService.t('dshPluginsEmbeddedHostUnavailable'));
      }
      if (!forceRemount && currentBase.current === res.url) return;
      if (currentBase.current && !forceRemount) logWebUi(origin.current.source, WebUiPhase.Reload, origin.current.target);
      setInitialWebviewUrl(buildUrlRef.current(res.url));
      currentBase.current = res.url;
      setLoadError(null);
      setWebviewMountKey(key => key + 1);
    } catch (error) {
      if (!isLatestAsyncRequest(request, id)) return;
      logWebUi(origin.current.source, WebUiPhase.Failed, origin.current.target);
      currentBase.current = null;
      setInitialWebviewUrl(null);
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (isLatestAsyncRequest(request, id)) setIsLoadingUrl(false);
    }
  }, []);

  useEffect(() => {
    // Engine progress covers deliberate restarts as well as crash recovery.
    // The transport's connection change event alone misses explicit restarts.
    const unsubscribe = window.electron.openclaw.engine.onProgress(({ phase }) => {
      if (phase === OpenClawEnginePhase.Running) void fetchAuthenticatedUrl();
    });
    void fetchAuthenticatedUrl();
    return () => {
      unsubscribe();
      invalidateLatestAsyncRequest(request);
    };
  }, [fetchAuthenticatedUrl]);

  return { initialWebviewUrl, webviewMountKey, isLoadingUrl, loadError, setLoadError, fetchAuthenticatedUrl };
}
