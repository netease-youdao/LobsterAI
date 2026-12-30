import { BlankDocumentKind } from '@shared/artifactPreview/blankDocument';
import { ArtifactContentView, ArtifactSpecialTab } from '@shared/artifactPreview/tabs';
import {
  ArtifactSurfaceAction, type ArtifactSurfacePresentation,
  SurfaceScope,
} from '@shared/dshEngine/artifactSurface';
import { TrustedRightSidebarKind } from '@shared/dshEngine/rightSidebarSlots';
import { ImageEditorEvent, type ImageEditRequest } from '@shared/imageEditing/types';
import React, { lazy, Suspense, useLayoutEffect, useMemo, useState } from 'react';
import { Provider } from 'react-redux';

import { bindDesktopReporter, type reportYdAnalyzer } from '@/services/logReporter';

import { ArtifactTabBody, type ArtifactTabBodyProps } from './components/artifacts/ArtifactPanel';
import { type SurfaceContext, withSurfaceContext } from './components/artifacts/artifactSurfaceContext';
import { ProjectedDeliveryContext } from './components/artifacts/DesktopDeliveryButton';
import SideChatPanelContent from './components/artifacts/SideChatPanelContent';
import SubagentPanelContent from './components/artifacts/SubagentPanelContent';
import UserAttachmentPanelContent from './components/artifacts/UserAttachmentPanelContent';
import { bindSurface } from './services/artifactSurfaceBindings';
import { observeSurfaceDocument } from './services/artifactSurfaceDocument';
import { store } from './store';

const TerminalScreen = lazy(() => import('./components/terminal/TerminalScreen'));
const guest = window.artifactSurfaceGuest!;

type Body = ArtifactTabBodyProps & NonNullable<ArtifactTabBodyProps['projection']> & {
  onDelivery?: () => void;
  onAnalytics?: typeof reportYdAnalyzer;
  onImageEdit?: (request: ImageEditRequest) => Promise<boolean>;
};

export default function SurfaceDocument({ panel }: { panel: ArtifactSurfacePresentation }) {
  const context = panel.tab?.body.values.surfaceContext as SurfaceContext | undefined;
  const projectedStore = useMemo(() => withSurfaceContext(store, context), [context]);
  return <Provider store={projectedStore}><EditorContent panel={panel} /></Provider>;
}

function EditorContent({ panel }: { panel: ArtifactSurfacePresentation }) {
  const { token, tab, artifact, sessionId, workingDirectory } = panel;
  const body = useMemo(() => bindSurface<Body>(token, SurfaceScope.Body, tab?.body), [token, tab?.body]);
  const content = useMemo(() => bindSurface<object>(token, SurfaceScope.Content, tab?.content), [token, tab?.content]);
  const scroll = useMemo(() => new Map<string, number>(), []);
  const [contentView, setContentView] = useState(ArtifactContentView.Preview as ArtifactContentView);
  useLayoutEffect(() => bindDesktopReporter(body.onAnalytics), [body.onAnalytics]);
  useLayoutEffect(() => { guest.presented(token); }, [token]);
  useLayoutEffect(() => {
    const submit = body.onImageEdit;
    if (!submit) return;
    const submitEdit = (event: Event) => {
      const { request, complete } = (event as CustomEvent<import('./services/imageEditing').ImageEditSubmitEvent>).detail;
      if (event.defaultPrevented || request.source.sessionId !== sessionId) return;
      event.preventDefault();
      void submit(request).then(accepted => complete(accepted), () => complete(false));
    };
    window.addEventListener(ImageEditorEvent.Submit, submitEdit);
    return () => window.removeEventListener(ImageEditorEvent.Submit, submitEdit);
  }, [body.onImageEdit, sessionId]);
  useLayoutEffect(() => {
    if (!artifact?.filePath) return undefined;
    return observeSurfaceDocument(artifact.filePath, dirty => {
      guest.action({ token, action: ArtifactSurfaceAction.Dirty, dirty });
    });
  }, [artifact?.filePath, token]);

  const preview = tab?.preview ?? (artifact && { id: token, artifactId: artifact.id, contentView, openedAt: 0 });
  const send = (action: ArtifactSurfaceAction, filePath?: string) => guest.action({ token, action, filePath });
  const defaults: ArtifactTabBodyProps = {
    sessionId, workingDirectory, artifacts: artifact ? [artifact] : [],
    onOpenWorkspaceFile: path => send(ArtifactSurfaceAction.OpenWorkspaceFile, path),
    onOpenLocalFilePicker: () => send(ArtifactSurfaceAction.OpenLocalFilePicker),
    onCreateBlankDocumentFromFileList: () => guest.action({
      token, action: ArtifactSurfaceAction.CreateBlankDocument, blankKind: BlankDocumentKind.Word,
    }),
    onRevealWorkspaceFromFileList: () => send(ArtifactSurfaceAction.RevealWorkspace),
    onAddSelectedText: snippet => guest.action({ token, action: ArtifactSurfaceAction.AddToChat, snippet }),
    selectedTextEnabled: true,
  };

  return (
    <div className="flex h-full min-w-0 bg-background text-foreground" data-artifact-surface={tab?.kind ?? panel.kind}>
      <ProjectedDeliveryContext.Provider value={body.onDelivery}>
        <ArtifactTabBody
          {...defaults}
          {...body}
          projection={{
            preview, annotationBatches: body.annotationBatches,
            onView: body.onView ?? setContentView, onSelect: body.onSelect ?? (() => {}),
            onShare: body.onShare, onAnnotation: body.onAnnotation ?? (() => {}),
          }}
          activeSpecialTab={tab?.special ?? ArtifactSpecialTab.FileList}
          sideChatPanel={tab?.kind === TrustedRightSidebarKind.SideChat && (
            <SideChatPanelContent {...content as React.ComponentProps<typeof SideChatPanelContent>} />
          )}
          subagentPanel={tab?.kind === TrustedRightSidebarKind.Subagents && (
            <SubagentPanelContent {...content as React.ComponentProps<typeof SubagentPanelContent>} />
          )}
          userAttachmentPanel={tab?.kind === TrustedRightSidebarKind.Attachment && (
            <UserAttachmentPanelContent {...content as React.ComponentProps<typeof UserAttachmentPanelContent>} />
          )}
          terminalPanel={tab?.kind === TrustedRightSidebarKind.Terminal && (
            <Suspense fallback={null}>
              <TerminalScreen {...content as React.ComponentProps<typeof TerminalScreen>} scroll={scroll} />
            </Suspense>
          )}
        />
      </ProjectedDeliveryContext.Provider>
    </div>
  );
}
