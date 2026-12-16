import { ipcRenderer } from 'electron';

import { SessionExtensionIpc } from '../shared/dshEngine/sessionExtensions';

// Minimal read-only sandboxed preload for the embedded DSH `<webview>` in
// `persist:dsh-ecosystem`. Never expose ipcRenderer, navigation commands, or
// LobsterAI's main preload API.
if (process.isMainFrame) {
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (data?.type !== SessionExtensionIpc.RuntimeCatalog) return;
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
  });
}
