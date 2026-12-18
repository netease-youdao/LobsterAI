import { useCallback, useEffect, useRef, useState } from 'react';

import { type PptCatalog, PptCreation } from '../../../shared/pptCreation/constants';
import { ConfigServiceEvent } from '../../services/config';
import { isTestModeEnabled } from '../../services/endpoints';

let cachedCatalog: { testMode: boolean; catalog: PptCatalog } | null = null;

export function usePptCatalog() {
  const [catalog, setCatalog] = useState(() =>
    cachedCatalog?.testMode === isTestModeEnabled() ? cachedCatalog.catalog : null,
  );
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    const testMode = isTestModeEnabled();
    try {
      const next = await window.electron.pptCreation.getCatalog();
      if (sequence.current !== request) return;
      cachedCatalog = { testMode, catalog: next };
      setCatalog(next);
      setFailed(false);
    } catch (error) {
      console.warn('[PptCreation] Could not load catalog:', error);
      if (sequence.current === request) setFailed(true);
    }
  }, []);
  useEffect(() => {
    let testMode = isTestModeEnabled();
    void load();
    const invalidate = () => { sequence.current++; };
    const refresh = () => { void load(); };
    const configChanged = () => {
      // Ordinary settings changes can refresh in place. A different endpoint must start clean.
      const nextMode = isTestModeEnabled();
      if (nextMode !== testMode) {
        testMode = nextMode;
        cachedCatalog = null;
        setCatalog(null);
        setFailed(false);
      }
      void load();
    };
    const timer = window.setInterval(refresh, PptCreation.RefreshMs);
    window.addEventListener('focus', refresh);
    window.addEventListener(ConfigServiceEvent.Updated, configChanged);
    return () => {
      invalidate();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(ConfigServiceEvent.Updated, configChanged);
    };
  }, [load]);
  return { catalog, failed, retry: load };
}
