import { ipcRenderer } from 'electron';

import { WorkbenchIpc, type WorkbenchNavigation } from '../shared/dshEngine/workbench';

// Sandboxed DSH top frame only. Never expose ipcRenderer or LobsterAI's preload API.
if (process.isMainFrame) {
  ipcRenderer.on(WorkbenchIpc.Navigate, (_event, request: WorkbenchNavigation | null) => {
    window.postMessage({ type: WorkbenchIpc.Navigate, request }, window.location.origin);
  });
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (data?.type === WorkbenchIpc.Ready) {
      ipcRenderer.send(WorkbenchIpc.Ready);
    } else if (data?.type === WorkbenchIpc.Reply && typeof data.id === 'string' && data.id.length === 36) {
      const tabs = Array.isArray(data.tabs) ? data.tabs.slice(0, 24).map((tab: unknown) => {
        const item = tab as { id?: unknown; title?: unknown } | null;
        return {
          id: typeof item?.id === 'string' ? item.id.slice(0, 161) : '',
          title: typeof item?.title === 'string' ? item.title.slice(0, 80) : '',
        };
      }) : [];
      ipcRenderer.send(WorkbenchIpc.Reply, {
        id: data.id, matched: data.matched === true, tabMatched: data.tabMatched === true, tabs,
      });
    }
  });
}
