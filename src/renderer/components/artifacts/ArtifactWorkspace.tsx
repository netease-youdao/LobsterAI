import { type ArtifactPreviewTab, ArtifactSpecialTab } from '@shared/artifactPreview/tabs';
import type { CoworkBrowserAnnotationBatch } from '@shared/cowork/browserAnnotations';
import {
  ArtifactSurfaceAction, type ArtifactSurfaceTab, SurfaceScope,
} from '@shared/dshEngine/artifactSurface';
import { RightSidebarGuideAction, TrustedRightSidebarKind } from '@shared/dshEngine/rightSidebarSlots';
import type { ImageEditRequest } from '@shared/imageEditing/types';
import { type TerminalTab } from '@shared/terminal/constants';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { shallowEqual, useDispatch, useSelector } from 'react-redux';

import { normalizeFilePathForDedup } from '@/services/artifactParser';
import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';
import { submitImageEdit } from '@/services/imageEditing';
import { reportYdAnalyzer } from '@/services/logReporter';
import { observeWordPanelBounds } from '@/services/office/word/wordPanelBounds';
import type { RootState } from '@/store';
import {
  openArtifactPreviewTab, selectActivePreviewTab, selectPreviewTabs, setPreviewTabContentView,
} from '@/store/slices/artifactSlice';
import { removeDraftBrowserAnnotationBatch, upsertDraftBrowserAnnotationBatch } from '@/store/slices/coworkSlice';
import { type Artifact, ArtifactTypeValue } from '@/types/artifact';

import type { ArtifactTabActionTarget } from '../cowork/artifactTabActions';
import { type CommandAccess, useMountedWorkbench } from '../dsh/WorkbenchCommandContext';
import { useWorkbenchOffice } from '../dsh/workbenchPreference';
import { ArtifactPreviewActionSource, ArtifactPublishEntryPoint } from './artifactAnalytics';
import { useOptionalArtifactFileShare } from './ArtifactFileShareController';
import type { ArtifactNewTabContentProps } from './ArtifactNewTabContent';
import { guideArtifactIndex } from './artifactNewTabModel';
import { ArtifactTabBody, type ArtifactTabBodyProps } from './ArtifactPanel';
import { selectSurfaceContext } from './artifactSurfaceContext';
import { resolveSurfaceKind, sameSurfaceTab, type SurfaceCallback, surfaceProps } from './artifactSurfaceModel';
import { getBrowserPreviewTabLabel } from './browserPreviewTabs';
import { ProjectedDeliveryDialog, useDesktopDestination } from './DesktopDeliveryButton';
import type { SideChatPanelContentProps } from './SideChatPanelContent';

interface Props extends ArtifactTabBodyProps {
  selected?: boolean;
  preferredWidth?: number;
  targets?: ArtifactTabActionTarget[];
  onGuide?: () => void;
  terminal?: {
    id: string;
    sessionId: string;
    title: string;
    onUpdate: (info: TerminalTab) => void;
    onCreate: () => void;
  };
}

const propsOf = <T extends object>(node: React.ReactNode) =>
  React.isValidElement<T>(node) ? node.props : undefined;

const titleKeys = {
  [ArtifactSpecialTab.NewTab]: 'artifactNewTabTitle',
  [ArtifactSpecialTab.FileList]: 'artifactFiles',
  [ArtifactSpecialTab.Browser]: 'artifactBrowserTab',
  [ArtifactSpecialTab.AgentBrowser]: 'agentBrowserTab',
  [ArtifactSpecialTab.Subagents]: 'subagentPanelTitle',
  [ArtifactSpecialTab.UserAttachment]: 'artifactUserAttachmentTab',
  [ArtifactSpecialTab.SideChat]: 'coworkSideChatTitle',
  [ArtifactSpecialTab.Terminal]: 'terminalLabel',
};

export function ArtifactWorkspace(props: Props) {
  const workbench = useMountedWorkbench(props.sessionId);
  if (workbench?.toggleRightSidebar && workbench.viewId) {
    return <ProjectedTabs {...props} workbench={workbench} viewId={workbench.viewId} />;
  }
  // Home and sessions without a live workbench editor mount the body locally.
  if (!props.targets || !props.selected) return <ArtifactTabBody {...props} />;
  return <ProjectedTabs {...props} viewId="" />;
}

// Keep the session controller in the main renderer, including its async
// actions, unsent drafts and modal owners. No React nodes or Redux store cross
// the bridge. The same content components render in both desktop hosts.
function ProjectedTabs(props: Props & { workbench?: CommandAccess; viewId: string }) {
  const { workbench, viewId, sessionId, targets, onGuide } = props;
  const dispatch = useDispatch();
  const surfaceContext = useSelector(selectSurfaceContext);
  const destination = useDesktopDestination();
  const [deliveryEpoch, setDeliveryEpoch] = useState<string>();
  const share = useOptionalArtifactFileShare();
  const previews = useSelector((state: RootState) => selectPreviewTabs(state, sessionId), shallowEqual);
  const preview = useSelector((state: RootState) => selectActivePreviewTab(state, sessionId));
  const annotations = useSelector((state: RootState) => state.cowork.draftBrowserAnnotationBatches[sessionId]);
  const api = dshHostService.workbench;
  const handlers = useRef(new Map<string, Map<SurfaceScope, Map<string, SurfaceCallback>>>());
  const sent = useRef(new Map<string, ArtifactSurfaceTab>());
  const selected = useRef<string | undefined>();
  const activePath = preview ? props.artifacts.find(item => item.id === preview.artifactId)?.filePath : undefined;
  const formatEnabled = useWorkbenchOffice(activePath);
  const current = useRef({ targets, onGuide, open: props.selected, formatEnabled });
  current.current = { targets, onGuide, open: props.selected, formatEnabled };

  useLayoutEffect(() => {
    selected.current = undefined;
    sent.current.clear();
    handlers.current.clear();
    const stopGuide = api.onRightSidebarFallbackAction?.(event => {
      if (event.coworkSessionId !== sessionId || event.action !== RightSidebarGuideAction.OpenGuide) return;
      const tab = sent.current.get(ArtifactSpecialTab.NewTab);
      if (tab) api.syncArtifactTab?.(viewId, { sessionId, tab, activate: false, restore: true });
    });
    const stopActions = api.onArtifactSurfaceAction?.((owner, event) => {
      const id = event.tabId;
      if (sessionId !== owner || !id) return;
      const target = current.current.targets?.find(item => item.id === id);
      if (event.action === ArtifactSurfaceAction.Activate) {
        selected.current = id;
        // Returning from a disabled Office format can remount the
        // previous dock tab. Do not reopen the local panel just closed.
        if (!target?.active || (!current.current.open && current.current.formatEnabled)) {
          if (id === ArtifactSpecialTab.NewTab) current.current.onGuide?.();
          else target?.activate();
        }
      } else if (event.action === ArtifactSurfaceAction.Closed) {
        const tab = sent.current.get(id);
        const close = target?.close();
        if (close && tab?.kind === TrustedRightSidebarKind.Terminal) {
          // DSH already removed the tab. Restore it only if closing the shell failed.
          void close.then(closed => {
            if (sent.current.get(id) !== tab) return;
            if (!closed) {
              api.syncArtifactTab?.(viewId, { sessionId, tab, activate: true });
              return;
            }
            handlers.current.delete(id);
            sent.current.delete(id);
          });
        } else {
          handlers.current.delete(id);
          sent.current.delete(id);
        }
        if (selected.current === id) selected.current = undefined;
      } else if (event.action === ArtifactSurfaceAction.Call && event.scope && event.callback) {
        const fn = handlers.current.get(id)?.get(event.scope)?.get(event.callback);
        const reply = (ok: boolean) => {
          if (event.requestId) api.replyArtifactTab?.(viewId, event.token, event.requestId, ok);
        };
        if (!fn) return reply(false);
        void Promise.resolve().then(() => fn(...(event.args ?? []))).then(
          result => reply(result !== false),
          error => {
            console.warn('[ArtifactWorkspace] Tab action failed', error);
            reply(false);
          },
        );
      }
    });
    return () => { stopGuide?.(); stopActions?.(); };
  }, [api, sessionId, viewId]);

  const filePath = !workbench ? activePath : undefined;
  const editorId = filePath && /\.(xlsx|pptx)$/i.test(filePath) ? preview?.id : undefined;
  const host = useRef<HTMLDivElement>(null);
  const [localTab, setLocalTab] = useState<string>();
  const retain = Boolean(editorId && localTab !== editorId && api.resumeArtifactEditor);
  useLayoutEffect(() => {
    if (!editorId) setLocalTab(undefined);
    if (!retain || !filePath || !editorId || !host.current || !api.resumeArtifactEditor) return;
    const resume = api.resumeArtifactEditor;
    const editor = { sessionId, tabId: editorId, filePath };
    let disposed = false;
    const fallback = () => { if (!disposed) setLocalTab(editorId); };
    const stop = api.onArtifactSurfaceAction?.((owner, event) => {
      if (owner === sessionId && event.tabId === editorId && event.action === ArtifactSurfaceAction.Failed) fallback();
    });
    const stopBounds = observeWordPanelBounds(host.current, bounds => {
      void resume({ ...editor, bounds }).then(attached => { if (!attached) fallback(); }, fallback);
    });
    return () => {
      disposed = true;
      stopBounds();
      stop?.();
      void resume(editor).catch(() => {});
    };
  }, [api, editorId, filePath, retain, sessionId]);
  const guide = propsOf<ArtifactNewTabContentProps>(props.newTabPanel);
  const guideArtifacts = guide?.artifacts;
  const index = useMemo(() => guideArtifactIndex(guideArtifacts ?? []), [guideArtifacts]);
  useLayoutEffect(() => {
    if (!guide || !api.syncArtifactTab) return;
    const active = targets?.find(target => target.active);
    const special = props.activeSpecialTab ?? ArtifactSpecialTab.NewTab;
    const artifact = preview && props.artifacts.find(item => item.id === preview.artifactId);
    const restore = sent.current.size === 0;
    const sync = (tab: ArtifactSurfaceTab, activate: boolean) => {
      if (!workbench) return;
      tab.appearance = workbench.appearance;
      // Skip prop-only rerenders caused by unrelated transcript streaming.
      if (!activate && sameSurfaceTab(sent.current.get(tab.id), tab)) return;
      sent.current.set(tab.id, tab);
      api.syncArtifactTab?.(viewId, { sessionId, tab, activate, restore });
    };
    const bind = (id: string, scope: SurfaceScope, input: object) => {
      const callbacks = new Map<string, SurfaceCallback>();
      const slots = handlers.current.get(id) ?? new Map();
      slots.set(scope, callbacks);
      handlers.current.set(id, slots);
      return surfaceProps(input, callbacks);
    };
    const bindBody = (targetId: string, browser?: NonNullable<Props['browserTabs']>[number]) => {
      const projection: Omit<NonNullable<ArtifactTabBodyProps['projection']>, 'preview'> = {
        annotationBatches: browser ? annotations : undefined,
        onSelect: artifactId => dispatch(openArtifactPreviewTab({ sessionId, artifactId })),
        onView: contentView => dispatch(setPreviewTabContentView({ sessionId, tabId: targetId, contentView })),
        onShare: share ? (item: Artifact) => void share.openShare(item, {
          source: ArtifactPreviewActionSource.ArtifactPanel,
          entryPoint: ArtifactPublishEntryPoint.ArtifactToolbar,
        }) : undefined,
        onAnnotation: (batch: CoworkBrowserAnnotationBatch | null, batchId?: string) => {
          if (batch) dispatch(upsertDraftBrowserAnnotationBatch({ draftKey: sessionId, batch }));
          else if (batchId) dispatch(removeDraftBrowserAnnotationBatch({ draftKey: sessionId, batchId }));
        },
      };
      const { sessionId: owner, workingDirectory, artifacts, selectedTextEnabled, localServiceDeploymentRequest } = props;
      const body = {
        onDelivery: destination ? () => setDeliveryEpoch(destination.accountEpoch) : undefined,
        onAnalytics: reportYdAnalyzer,
        onImageEdit: (request: ImageEditRequest) => {
          const current = previews.find(item => item.id === targetId);
          if (request.source.sessionId !== owner || !current
            || !artifacts.some(item => item.id === current.artifactId && item.type === ArtifactTypeValue.Image)) return false;
          return submitImageEdit(request);
        },
        surfaceContext, ...projection, sessionId: owner, workingDirectory, artifacts, selectedTextEnabled, localServiceDeploymentRequest,
        activeBrowserTabId: browser?.id, browserTabs: browser ? [browser] : undefined,
        onBrowserAddressChange: props.onBrowserAddressChange, onBrowserUrlChange: props.onBrowserUrlChange,
        onBrowserTitleChange: props.onBrowserTitleChange, onBrowserLocalServiceContextChange: props.onBrowserLocalServiceContextChange,
        onLocalServiceDeploymentRequestConsumed: props.onLocalServiceDeploymentRequestConsumed,
        onOpenBrowserTab: props.onOpenBrowserTab, onOpenFileListTab: props.onOpenFileListTab,
        onOpenLocalServiceInBrowser: props.onOpenLocalServiceInBrowser, onOpenHtmlFileInBrowser: props.onOpenHtmlFileInBrowser,
        onAddSelectedText: props.onAddSelectedText, onOpenLocalFilePicker: props.onOpenLocalFilePicker,
        onOpenWorkspaceFile: props.onOpenWorkspaceFile, onCreateBlankDocumentFromFileList: props.onCreateBlankDocumentFromFileList,
        onRevealWorkspaceFromFileList: props.onRevealWorkspaceFromFileList, onAnnotationSend: props.onAnnotationSend,
      };
      return bind(targetId, SurfaceScope.Body, body);
    };
    const bindFile = (tab: ArtifactPreviewTab, file: Artifact, activate: boolean) => {
      const fileKey = file.filePath && normalizeFilePathForDedup(file.filePath);
      if (fileKey) {
        for (const [id, previous] of sent.current) {
          if (id === tab.id || previous.fileKey !== fileKey) continue;
          handlers.current.delete(id);
          sent.current.delete(id);
        }
      }
      sync({
        id: tab.id, fileKey, kind: resolveSurfaceKind(special, tab, file.filePath), preview: tab,
        title: file.fileName || file.title, body: bindBody(tab.id),
      }, activate);
    };
    // On the first send the desktop can already own several tabs. Register
    // the selected tab before any background documents so DockKit has
    // an active pane to restore them into. Later remounts reuse
    // the existing DSH occurrences and their split/visibility state.
    const restoreBackground = () => {
      if (!restore || !props.selected) return;
      for (const tab of previews) {
        if (tab.id === preview?.id) continue;
        const file = props.artifacts.find(item => item.id === tab.artifactId);
        if (file) bindFile(tab, file, false);
      }
      for (const browser of props.browserTabs ?? []) {
        if (browser.id === active?.id) continue;
        sync({
          id: browser.id, kind: TrustedRightSidebarKind.Browser, special: ArtifactSpecialTab.Browser,
          title: getBrowserPreviewTabLabel(browser, i18nService.t(titleKeys.browser)),
          body: bindBody(browser.id, browser),
        }, false);
      }
      const files = ArtifactSpecialTab.FileList;
      if (targets?.some(target => target.id === files && !target.active)) {
        sync({ id: files, kind: TrustedRightSidebarKind.Files, special: files,
          title: i18nService.t(titleKeys[files]), body: bindBody(files) }, false);
      }
    };
    if (!workbench) {
      if (preview) bindBody(preview.id);
      return;
    }
    const { terminal, ...guideProps } = guide;
    const guideId = ArtifactSpecialTab.NewTab;
    const showGuide = Boolean(props.selected && !preview && special === guideId && selected.current !== guideId);
    sync({
      id: guideId,
      kind: TrustedRightSidebarKind.Guide,
      title: i18nService.t(titleKeys[guideId]),
      special: guideId,
      body: bind(guideId, SurfaceScope.Body, {
        preferredWidth: props.preferredWidth, tabs: workbench.tabs, onPlugin: (id: string) => api.openPreviewTab(viewId, id),
      }),
      content: bind(guideId, SurfaceScope.Content, { ...guideProps, artifacts: index }),
      launcher: terminal && bind(guideId, SurfaceScope.Launcher, terminal),
    }, showGuide);
    if (showGuide) {
      selected.current = guideId;
      restoreBackground();
    }
    if (!props.selected || !active || (!preview && special === guideId) || (preview && !artifact)) return;
    const { id } = active;
    if (preview && artifact) {
      bindFile(preview, artifact, selected.current !== id);
      restoreBackground();
      selected.current = id;
      return;
    }
    const kind = resolveSurfaceKind(special);
    const browser = kind === TrustedRightSidebarKind.Browser
      ? props.browserTabs?.find(item => item.id === props.activeBrowserTabId) : undefined;
    const side = propsOf<SideChatPanelContentProps>(props.sideChatPanel);
    let content: object | undefined;
    let title = i18nService.t(titleKeys[special]);
    if (browser) title = getBrowserPreviewTabLabel(browser, title);
    if (kind === TrustedRightSidebarKind.SideChat && side) {
      title = side.sideChat?.title || title;
      content = {
        ...side,
        parentSession: side.parentSession && { ...side.parentSession, messages: [] },
        resolveLocalFilePath: undefined,
      };
    }
    if (kind === TrustedRightSidebarKind.Subagents) content = propsOf(props.subagentPanel);
    if (kind === TrustedRightSidebarKind.Attachment) content = propsOf(props.userAttachmentPanel);
    if (kind === TrustedRightSidebarKind.Terminal) {
      content = props.terminal;
      title = props.terminal?.title || title;
    }
    sync({
      id, kind, title, special, body: bindBody(id, browser),
      content: content && bind(id, SurfaceScope.Content, content),
    }, selected.current !== id);
    restoreBackground();
    selected.current = id;
  });
  if (!workbench) {
    return <ArtifactTabBody {...props} retainedEditor={retain
      ? <div ref={host} data-retained-editor="" className="h-full w-full" /> : undefined} />;
  }
  return deliveryEpoch && destination?.accountEpoch === deliveryEpoch
    ? <ProjectedDeliveryDialog sessionId={sessionId} close={() => setDeliveryEpoch(undefined)} /> : null;
}
