import { ipcRenderer } from 'electron';

import { SessionExtensionIpc } from '../shared/dshEngine/sessionExtensions';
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
    } else if (data?.type === SessionExtensionIpc.RuntimeCatalog) {
      const views = Array.isArray(data.views) ? data.views.slice(0, 24).map((entry: unknown) => {
        const item = entry as { id?: unknown; label?: unknown; order?: unknown } | null;
        return {
          id: typeof item?.id === 'string' ? item.id.slice(0, 161) : '',
          label: typeof item?.label === 'string' ? item.label.slice(0, 80) : '',
          order: typeof item?.order === 'number' && Number.isFinite(item.order) ? item.order : 100,
        };
      }) : [];
      const tabs = Array.isArray(data.tabs) ? data.tabs.slice(0, 24).map((entry: unknown) => {
        const item = entry as { id?: unknown; kind?: unknown; title?: unknown } | null;
        return {
          id: typeof item?.id === 'string' ? item.id.slice(0, 161) : '',
          kind: typeof item?.kind === 'string' ? item.kind.slice(0, 161) : '',
          title: typeof item?.title === 'string' ? item.title.slice(0, 80) : '',
        };
      }) : [];
      ipcRenderer.send(SessionExtensionIpc.RuntimeCatalog, {
        locale: typeof data.locale === 'string' ? data.locale.slice(0, 16) : undefined,
        views,
        tabs,
        headerActionCount: typeof data.headerActionCount === 'number' ? data.headerActionCount : 0,
        hasTabsInfo: data.hasTabsInfo === true,
      });
    }
  });
}
