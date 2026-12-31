import type { EnterpriseAccountIdentity } from '@shared/enterpriseAccount/types';
import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';

import type { RootState } from '../../store';
import { logEnterpriseAccountDiagnostic } from './diagnostics';

interface Snapshot {
  scope: string;
  identities: EnterpriseAccountIdentity[];
  failed?: boolean;
}

// Reuse only the row count for layout while reopening. Never show cached identities or permissions.
let lastLayout: { scope: string; count: number } | undefined;

let pending: { scope: string; promise: ReturnType<typeof window.electron.enterpriseAccount.getIdentities> } | undefined;

function loadIdentities(scope: string) {
  if (pending?.scope === scope) return pending.promise;
  const promise = window.electron.enterpriseAccount.getIdentities().finally(() => {
    if (pending?.promise === promise) pending = undefined;
  });
  pending = { scope, promise };
  return promise;
}

// The active menu owns one lookup, shared by team administration and the switcher.
export function useAccountIdentities() {
  const scope = useSelector((state: RootState) => [
    state.auth.ownerAccountKey, state.auth.accountGeneration, state.enterpriseAccount.context?.enterpriseId,
    state.enterpriseAccount.context?.role, state.enterpriseAccount.context?.permissions.manageEnterprise,
  ].join('|'));
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const result = await loadIdentities(scope);
        if (!active) return;
        if (result.success) {
          logEnterpriseAccountDiagnostic('debug', 'Loaded account menu identities: ' + result.identities.length);
          lastLayout = { scope, count: result.identities.length };
          setSnapshot({ scope, identities: result.identities });
          return;
        }
      } catch {
        if (!active) return;
      }
      logEnterpriseAccountDiagnostic('warn', 'Account menu identity lookup failed');
      setSnapshot({ scope, identities: [], failed: true });
    };
    void load();
    return () => { active = false; };
  }, [scope, attempt]);

  const current = snapshot?.scope === scope ? snapshot : undefined;
  return {
    identities: current?.identities ?? [],
    loading: !current,
    pendingRows: !current && lastLayout?.scope === scope ? lastLayout.count : 0,
    failed: !!current?.failed,
    retry: () => { setSnapshot(undefined); setAttempt(value => value + 1); },
  };
}
