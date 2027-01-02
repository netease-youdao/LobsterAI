import { contextBridge, ipcRenderer } from 'electron';

import {
  BuiltinSessionViewId,
  DSH_SESSION_VIEW_PANEL_KIND,
  isDshContextView,
  SessionExtensionIpc,
} from '../shared/dshEngine/sessionExtensions';
import { validPluginDraft, WorkbenchIpc } from '../shared/dshEngine/workbench';
import { restoreDshDesktopLayout } from './libs/dsh/desktopLayout';

// Minimal read-only sandboxed preload for the embedded DSH `<webview>` in
// `persist:dsh-ecosystem`. Never expose ipcRenderer, navigation commands, or
// LobsterAI's main preload API.
if (process.isMainFrame) {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const embedded = params.get('lobster-embed') === '1';
  const sessionId = params.get('sessionId');
  const view = params.get('view') ?? '';
  const scoped = embedded && !params.has('full') && params.get('panelKind') === DSH_SESSION_VIEW_PANEL_KIND
    && sessionId && sessionId.length <= 256;
  const trajectory = scoped && view === BuiltinSessionViewId.Trajectory;
  const context = scoped && params.get('contextPlugin') === '1' && isDshContextView(view);
  if (embedded) {
    restoreDshDesktopLayout();
  }
  // The guest has its own lifetime per session. This hint narrows the
  // controller's normal authorized list, and grants no access to Electron.
  if (trajectory || context) {
    contextBridge.exposeInMainWorld(trajectory ? 'lobsterTrajectorySessionId' : 'lobsterContextSessionId', sessionId);
  }
  // Webview.executeJavaScript can wait for every subresource. The DSH shell
  // marks the requested panel ready earlier, even with an image still loading.
  window.addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    let last: string | undefined;
    const report = () => {
      const { lobsterEmbedReady, lobsterEmbedTarget } = root.dataset;
      const key = lobsterEmbedReady === 'true' ? lobsterEmbedTarget : undefined;
      if (last === key) return;
      last = key;
      if (key && key.length <= 512) ipcRenderer.sendToHost(WorkbenchIpc.EmbeddedReady, key);
    };
    const observer = new MutationObserver(report);
    observer.observe(root, { attributeFilter: ['data-lobster-embed-ready', 'data-lobster-embed-target'] });
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
    report();
  }, { once: true });
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (data?.type === WorkbenchIpc.EmbeddedDraft && validPluginDraft(data.draft)) {
      const hash = new URLSearchParams(location.hash.slice(1));
      if (hash.get('composer') === 'product' && !hash.has('full') && hash.get('panel') === data.panel) {
        ipcRenderer.sendToHost(WorkbenchIpc.EmbeddedDraft, data.panel, data.draft);
      }
      return;
    }
    // Neither scoped client can advertise the full plugin inventory.
    if (trajectory || context || data?.type !== SessionExtensionIpc.RuntimeCatalog) return;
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
