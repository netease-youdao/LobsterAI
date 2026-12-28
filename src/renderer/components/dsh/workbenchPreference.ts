import { workbenchOfficeFormat, type WorkbenchPreferences } from '@shared/dshEngine/workbench';
import { OpenClawEnginePhase } from '@shared/openclawEngine/constants';
import { useEffect, useSyncExternalStore } from 'react';
import { useSelector } from 'react-redux';

import { coworkService } from '@/services/cowork';
import { dshHostService } from '@/services/dshHost';
import type { RootState } from '@/store';

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

let activeGeneration = -1;
let revision = 0;
let snapshot: WorkbenchPreferences | null = null;
function update(next: WorkbenchPreferences | null) {
  if (snapshot && !next) dshHostService.workbench.closePreview();
  snapshot = next;
  listeners.forEach(notify => notify());
}

// Only the app root owns this subscription. Stale IPC responses cannot
// restore the previous account's access or override a newer Office selection.
export function useWorkbenchAccess() {
  const generation = useSelector((state: RootState) => state.auth.accountGeneration);
  useEffect(() => {
    activeGeneration = generation;
    let active = true;
    const refresh = async () => {
      const request = ++revision;
      const next = await dshHostService.workbench.preferences().catch(() => null);
      if (active && request === revision) update(next);
    };
    void refresh();
    const unsubscribe = dshHostService.onConnectionChanged(() => { void refresh(); });
    // The first read can precede runtime version detection. Initial startup
    // doesn't emit a reconnect event, so retry once the engine is running.
    const stopEngine = coworkService.onOpenClawEngineStatus(status => {
      if (!snapshot && status.phase === OpenClawEnginePhase.Running) void refresh();
    });
    return () => {
      active = false;
      unsubscribe();
      stopEngine();
      update(null);
    };
  }, [generation]);
  return useWorkbenchPreference();
}

export function useWorkbenchPreference() {
  const generation = useSelector((state: RootState) => state.auth.accountGeneration);
  const state = useSyncExternalStore(subscribe, () => generation === activeGeneration ? snapshot : null);
  const changeOffice = async (office: WorkbenchPreferences['office']) => {
    if (!state || generation !== activeGeneration) return;
    const request = ++revision;
    const after = await dshHostService.workbench.updatePreferences({ scope: state.scope, office })
      .catch(() => null);
    if (request === revision && generation === activeGeneration) {
      update(after);
    }
  };
  return { state, enabled: !!state, key: state?.scope ?? '', changeOffice };
}

export function useWorkbenchOffice(file?: string) {
  const { state } = useWorkbenchPreference();
  if (!state) return false;
  const format = file && workbenchOfficeFormat(file);
  return !format || state.office.includes(format);
}
