import './index.css';

import {
  ArtifactSurfaceAction, type ArtifactSurfacePresentation,
  ArtifactSurfaceSessionAction, SurfaceScope,
} from '@shared/dshEngine/artifactSurface';
import { TrustedRightSidebarKind } from '@shared/dshEngine/rightSidebarSlots';
import { WorkbenchColors, type WorkbenchTab } from '@shared/dshEngine/workbench';
import React, { lazy, Suspense, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import ArtifactNewTabContent, { type ArtifactNewTabContentProps } from './components/artifacts/ArtifactNewTabContent';
import { bindSurface } from './services/artifactSurfaceBindings';
import { i18nService } from './services/i18n';
import {
  installOfficeAgentBridges, refreshOpenOfficeEditor, requestOfficeAutoFocus,
} from './services/office/officeFormats';

const guest = window.artifactSurfaceGuest!;
const SurfaceDocument = lazy(() => import('./artifactSurfaceBody'));

function Guide({ panel }: { panel: ArtifactSurfacePresentation }) {
  const { token, tab } = panel;
  useLayoutEffect(() => { guest.presented(token); }, [token]);
  const body = bindSurface<{ tabs?: WorkbenchTab[]; onPlugin: (id: string) => Promise<boolean> }>(
    token, SurfaceScope.Body, tab?.body,
  );
  return (
    <div data-artifact-guide="" className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <ArtifactNewTabContent
        {...bindSurface<ArtifactNewTabContentProps>(token, SurfaceScope.Content, tab?.content)}
        terminal={tab?.launcher && bindSurface(token, SurfaceScope.Launcher, tab.launcher)}
        plugins={{ tabs: body.tabs ?? [], open: body.onPlugin }}
      />
    </div>
  );
}

function ArtifactSurfaceApp(): React.ReactElement | null {
  const [panel, setPanel] = useState<ArtifactSurfacePresentation | null>(null);

  useLayoutEffect(() => {
    let active: ArtifactSurfacePresentation | null = null;
    const stopAgent = installOfficeAgentBridges();
    const stopSession = guest.onSession((action, filePath) => (
      action === ArtifactSurfaceSessionAction.Refresh
        ? refreshOpenOfficeEditor(filePath)
        : import('./services/artifactSurfaceDocument').then(module => module.settleSurfaceDocument(filePath, action))
    ));
    const stopPresent = guest.onPresent(next => {
      if (next) {
        i18nService.setLanguage(next.language, { persist: false });
        const root = document.documentElement;
        root.lang = next.language;
        root.dataset.theme = next.theme;
        for (const key of WorkbenchColors) {
          root.style.setProperty('--lobster-' + key, next.palette?.[key] ?? '');
        }
        root.classList.toggle('dark', next.dark);
        root.classList.toggle('light', !next.dark);
        if (next.autoFocus && next.artifact?.filePath && next.token !== active?.token) {
          requestOfficeAutoFocus(next.artifact.filePath);
        }
      }
      active = next;
      setPanel(next);
    });
    const toast = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      if (active && typeof text === 'string') {
        guest.action({ token: active.token, action: ArtifactSurfaceAction.Toast, text });
      }
    };
    const shortcut = (event: KeyboardEvent) => {
      if (!active || event.defaultPrevented || event.repeat || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
      const { key, code, metaKey, ctrlKey, shiftKey, altKey } = event;
      guest.action({
        token: active.token,
        action: ArtifactSurfaceAction.Shortcut,
        shortcut: { key, code, metaKey, ctrlKey, shiftKey, altKey },
      });
    };
    window.addEventListener('app:showToast', toast);
    window.addEventListener('keydown', shortcut);
    guest.ready();
    return () => {
      stopAgent();
      stopSession();
      stopPresent();
      window.removeEventListener('app:showToast', toast);
      window.removeEventListener('keydown', shortcut);
    };
  }, []);

  if (!panel) return null;
  if (panel.tab?.kind === TrustedRightSidebarKind.Guide) return <Guide key={panel.token} panel={panel} />;
  return <Suspense fallback={null}><SurfaceDocument key={panel.token} panel={panel} /></Suspense>;
}

createRoot(document.getElementById('root')!).render(<ArtifactSurfaceApp />);
