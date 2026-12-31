import { useEffect } from 'react';
import { useSelector } from 'react-redux';

import { browserLoginSession } from '../../services/browserLoginSession';
import { store } from '../../store';
import { refreshEnterpriseAccountContext } from './context';
import { selectEnterpriseAccountContext } from './selectors';

export function useTeamSkillSync(loggedIn: boolean) {
  const account = useSelector(selectEnterpriseAccountContext);
  const enterpriseId = account?.enterpriseId;
  const memberId = account?.memberId;
  useEffect(() => {
    if (!loggedIn || !enterpriseId || !memberId) return;
    let mounted = true;
    const refresh = () => {
      void refreshEnterpriseAccountContext({ shouldApply: () => {
        const current = store.getState().enterpriseAccount.context;
        return mounted && current?.enterpriseId === enterpriseId && current.memberId === memberId;
      } });
    };
    refresh();
    const onFocus = () => {
      if (!browserLoginSession.isActive()) refresh();
    };
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(refresh, 60000);
    return () => {
      mounted = false;
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [loggedIn, enterpriseId, memberId]);
}
