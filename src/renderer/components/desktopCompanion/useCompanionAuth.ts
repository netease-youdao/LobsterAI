import { useCallback, useEffect, useRef, useState } from 'react';

import { AuthSessionStatus } from '../../../shared/auth/constants';
import { hasAccessToken } from '../../services/authGate';

/** Check sign-in status without registering a second OAuth callback consumer. */
export function useCompanionAuth(selectionId?: string) {
  const [isLoggedIn, setIsLoggedIn] = useState<boolean | null>(null);
  const revision = useRef(0);
  const requireLogin = useCallback(() => {
    revision.current += 1;
    setIsLoggedIn(false);
  }, []);

  useEffect(() => {
    let disposed = false;
    const auth = window.electron.auth;
    const refresh = () => {
      const current = ++revision.current;
      void hasAccessToken().then(present => {
        if (!disposed && current === revision.current) setIsLoggedIn(present);
      }).catch(() => {
        if (!disposed && current === revision.current) setIsLoggedIn(false);
      });
    };
    const offSession = auth.onSessionChanged(event => {
      if (event.status === AuthSessionStatus.Unauthenticated || event.status === AuthSessionStatus.Expired) requireLogin();
      else refresh();
    });
    const offQuota = auth.onQuotaChanged(refresh);
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      offSession();
      offQuota();
      window.removeEventListener('focus', refresh);
    };
  }, [selectionId, requireLogin]);

  return { isLoggedIn, requireLogin };
}
