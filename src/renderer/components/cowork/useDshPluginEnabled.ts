import { useEffect, useState } from 'react';

import { DSH_PLUGINS_CHANGED_EVENT,dshHostService } from '../../services/dshHost';

/**
 * Tracks whether a DSH bundle is enabled. Follows renderer-side plugin
 * mutations, host-side plugin changes, and host reconnects; defaults to false
 * until the DSH host confirms the bundle is enabled.
 */
export function useDshPluginEnabled(packageName: string): boolean {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void dshHostService.isPluginEnabled(packageName).then((next) => {
        if (active) setEnabled(next);
      });
    };

    refresh();
    const offHostPlugins = dshHostService.onPluginsChanged(refresh);
    const offConnection = dshHostService.onConnectionChanged(refresh);
    window.addEventListener(DSH_PLUGINS_CHANGED_EVENT, refresh);
    return () => {
      active = false;
      offHostPlugins();
      offConnection();
      window.removeEventListener(DSH_PLUGINS_CHANGED_EVENT, refresh);
    };
  }, [packageName]);

  return enabled;
}
