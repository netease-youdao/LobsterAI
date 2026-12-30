import { contextBridge, ipcRenderer, sharedTexture, webUtils } from 'electron';

import { userAttachmentBlock } from '../shared/cowork/userAttachmentLines';
import { PLUGIN_PANEL_ARGUMENT } from '../shared/dshEngine/pluginPanel';
import { sanitizePluginSlots } from '../shared/dshEngine/pluginSlots';
import {
  RightSidebarSlotIpc,
  sanitizeAgentBrowserCommand,
  sanitizeCloseConfirmRequest,
  sanitizeGuideInvokeRequest,
  sanitizeGuideQueryRequest,
  sanitizeRightSidebarLayout,
  sanitizeSlotBoundsReport,
  sanitizeSlotLifecycleReport,
  UNIFIED_RIGHTBAR_ARGUMENT,
} from '../shared/dshEngine/rightSidebarSlots';
import { SessionExtensionIpc } from '../shared/dshEngine/sessionExtensions';
import {
  CUA_TEXTURE_ARGUMENT,
  PREVIEW_ARGUMENT,
  PreviewAction,
  previewInteraction,
  PreviewTurnCommandKind,
  WorkbenchIpc,
  type WorkbenchNavigation,
  workbenchOfficeFormat,
} from '../shared/dshEngine/workbench';
import { workbenchDocumentFormat, workbenchDocumentLinks, workbenchDocumentPath } from '../shared/dshEngine/workbenchDocuments';
import { createCuaTextureReceiver } from './libs/dsh/cuaTextureReceiver';
import { restoreDshDesktopLayout } from './libs/dsh/desktopLayout';
import { readPreviewDrop } from './libs/dsh/previewDrop';

// Sandboxed DSH top frame only. Never expose ipcRenderer or LobsterAI's preload API.
if (process.isMainFrame) {
  const preview = process.argv.includes(PREVIEW_ARGUMENT);
  if (preview && process.argv.includes(CUA_TEXTURE_ARGUMENT)) {
    contextBridge.exposeInMainWorld('dshDesktop', { textures: createCuaTextureReceiver(sharedTexture) });
  }
  let sessionId: string | undefined;
  let productNavigation: string | undefined;
  if (preview) {
    restoreDshDesktopLayout();
    // DSH's document drop handler would otherwise add these to a hidden
    // composer. Leave internal drags, plugin panes and the native editor alone.
    window.addEventListener('drop', event => {
      const navigation = productNavigation;
      const data = event.dataTransfer;
      if (!navigation || !sessionId || !data?.types.includes('Files') || data.types.includes('application/x-dsh-file')
        || !(event.target instanceof Element) || !event.target.closest('[data-slot="main.conversation"] [data-conversation-scroll]')
        || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Close DSH's drag overlay even though its document handler won't run.
      window.dispatchEvent(new Event('dragend'));
      if (!event.isTrusted || !data.files.length) return;
      void readPreviewDrop(data.files, file => webUtils.getPathForFile(file)).then(files => {
        if (navigation === productNavigation) ipcRenderer.send(WorkbenchIpc.PreviewDrop, navigation, files);
      });
    }, true);
    // Only a physical click or keyboard activation in the transcript can
    // request a document. Page messages never carry filesystem authority.
    window.addEventListener('click', event => {
      if (!(event.target instanceof Element)) return;
      const attachment = event.target.closest<HTMLButtonElement>('[data-chat-flow-kind="user"] button[data-lob-attachment]');
      if (attachment) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.isTrusted && productNavigation && sessionId && !attachment.disabled) {
          ipcRenderer.send(WorkbenchIpc.PreviewAttachment, productNavigation, attachment.dataset.lobAttachment);
        }
        return;
      }
      // DSH renders a plain path as a button, but a file: URI as an anchor.
      const button = event.target.closest<HTMLButtonElement>('[data-chat-flow] button[title]');
      const anchor = event.target.closest<HTMLAnchorElement>('[data-chat-flow] a[href^="file:" i]');
      const file = anchor ? workbenchDocumentPath(anchor.getAttribute('href') ?? '') : button?.title;
      // Native path buttons already open DSH's file viewer. Only take over
      // Office buttons, our turn cards and file: anchors Chromium cannot open.
      if (!file || (!anchor && !button?.hasAttribute('data-lob-document') && !workbenchOfficeFormat(file))
        || !workbenchDocumentFormat(file)) return;
      // Consume synthetic activations too. Letting them bubble opens DSH's
      // own Office pane and moves the link before a real user can click it.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.isTrusted || !sessionId || button?.disabled) return;
      ipcRenderer.send(WorkbenchIpc.PreviewDocument, sessionId, file);
    }, true);
    contextBridge.exposeInMainWorld('lobsterWorkbenchPreview', {
      // Pure display parsing. No local state or filesystem access.
      pluginPanel: process.argv.includes(PLUGIN_PANEL_ARGUMENT),
      userAttachmentBlock,
      documentLinks: workbenchDocumentLinks,
      unifiedRightbar: process.argv.includes(UNIFIED_RIGHTBAR_ARGUMENT),
      canOpen: (id: unknown) => typeof id === 'string' && id.length <= 256
        && ipcRenderer.invoke(WorkbenchIpc.CanOpenPreviewSession, id),
    });
  }
  let connected = !preview;
  let queued: WorkbenchNavigation | null = null;
  let lastNavigate: WorkbenchNavigation | null = null;
  const deliver = (request: WorkbenchNavigation | null) => {
    window.postMessage({ type: WorkbenchIpc.Navigate, request }, window.location.origin);
  };
  ipcRenderer.on(WorkbenchIpc.Navigate, (_event, request: WorkbenchNavigation | null) => {
    sessionId = request?.sessionId;
    productNavigation = request?.preview?.nativeInput === false ? request.id : undefined;
    lastNavigate = request;
    if (!connected) queued = request;
    else deliver(request);
  });
  if (preview) ipcRenderer.on(WorkbenchIpc.PreviewSubmitted, (_event, id: unknown) => {
    if (!sessionId || !productNavigation || id !== productNavigation) return;
    window.dispatchEvent(new CustomEvent(WorkbenchIpc.PreviewSubmitted, { detail: sessionId }));
  });
  if (preview) ipcRenderer.on(WorkbenchIpc.OpenPreviewTab, (_event, request: WorkbenchNavigation) => {
    window.postMessage({ type: WorkbenchIpc.OpenPreviewTab, request }, window.location.origin);
  });
  if (preview) ipcRenderer.on(WorkbenchIpc.PreviewSidebar, (_event, collapsed: boolean, artifactsOpen: boolean) => {
    window.postMessage({ type: WorkbenchIpc.PreviewSidebar, collapsed, artifactsOpen }, window.location.origin);
  });
  if (preview) ipcRenderer.on(WorkbenchIpc.PreviewTurnMeta, (_event, state: unknown) => {
    window.postMessage({ type: WorkbenchIpc.PreviewTurnMeta, state }, window.location.origin);
  });
  if (preview) {
    for (const channel of [
      RightSidebarSlotIpc.OpenSlot,
      RightSidebarSlotIpc.UpdateSlotMeta,
      RightSidebarSlotIpc.PushSnapshot,
      RightSidebarSlotIpc.ForceCloseTab,
      RightSidebarSlotIpc.Toggle,
      RightSidebarSlotIpc.GuideQueryResult,
    ]) {
      ipcRenderer.on(channel, (_event, payload: unknown) => {
        window.postMessage({ type: channel, payload }, window.location.origin);
      });
    }
  }
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (preview && data?.type === WorkbenchIpc.PreviewInteraction) {
      const value = previewInteraction(data);
      if (value && typeof data.sessionId === 'string' && data.sessionId.length <= 256) {
        ipcRenderer.send(WorkbenchIpc.PreviewInteraction, data.sessionId, value);
      }
    } else if (preview && data?.type === WorkbenchIpc.PreviewAction && Object.values(PreviewAction).includes(data.action)) {
      ipcRenderer.send(WorkbenchIpc.PreviewAction, data.action);
    } else if (preview && data?.type === WorkbenchIpc.PreviewTurnCommand) {
      const command = data.command;
      if (command?.kind === PreviewTurnCommandKind.ToggleSpeech
        && typeof command.messageId === 'string' && command.messageId.length > 0 && command.messageId.length <= 256
        && typeof command.text === 'string' && command.text.length > 0) {
        ipcRenderer.send(WorkbenchIpc.PreviewTurnCommand, {
          kind: PreviewTurnCommandKind.ToggleSpeech,
          messageId: command.messageId,
          text: command.text.slice(0, 20_000),
        });
      } else if (command?.kind === PreviewTurnCommandKind.RefreshTurnUsage
        && typeof command.userMessageId === 'string' && command.userMessageId.length > 0
        && command.userMessageId.length <= 256) {
        ipcRenderer.send(WorkbenchIpc.PreviewTurnCommand, {
          kind: PreviewTurnCommandKind.RefreshTurnUsage,
          userMessageId: command.userMessageId,
        });
      }
    } else if (preview && data?.type === RightSidebarSlotIpc.ClientReady) {
      if (connected && lastNavigate) deliver(lastNavigate);
    } else if (preview && data?.type === RightSidebarSlotIpc.ReportLayout) {
      const payload = data.payload as { sessionId?: unknown } | undefined;
      const layout = sanitizeRightSidebarLayout(payload);
      if (layout && typeof payload?.sessionId === 'string' && payload.sessionId.length > 0 && payload.sessionId.length <= 256) {
        ipcRenderer.send(RightSidebarSlotIpc.ReportLayout, payload.sessionId, layout);
      }
    } else if (preview && data?.type === RightSidebarSlotIpc.ReportSlotBounds) {
      const report = sanitizeSlotBoundsReport(data.payload);
      if (report) ipcRenderer.send(RightSidebarSlotIpc.ReportSlotBounds, report);
    } else if (preview && data?.type === RightSidebarSlotIpc.SlotLifecycle) {
      const report = sanitizeSlotLifecycleReport(data.payload);
      if (report) ipcRenderer.send(RightSidebarSlotIpc.SlotLifecycle, report);
    } else if (preview && data?.type === RightSidebarSlotIpc.RequestCloseConfirm) {
      const request = sanitizeCloseConfirmRequest(data.payload);
      if (request) ipcRenderer.send(RightSidebarSlotIpc.RequestCloseConfirm, request);
    } else if (preview && data?.type === RightSidebarSlotIpc.GuideQuery) {
      const request = sanitizeGuideQueryRequest(data.payload);
      if (request) ipcRenderer.send(RightSidebarSlotIpc.GuideQuery, request);
    } else if (preview && data?.type === RightSidebarSlotIpc.GuideInvoke) {
      const request = sanitizeGuideInvokeRequest(data.payload);
      if (request) ipcRenderer.send(RightSidebarSlotIpc.GuideInvoke, request);
    } else if (preview && data?.type === RightSidebarSlotIpc.AgentBrowserCommand) {
      const request = sanitizeAgentBrowserCommand(data.payload);
      if (request) ipcRenderer.send(RightSidebarSlotIpc.AgentBrowserCommand, request);
    } else if (data?.type === WorkbenchIpc.Ready && !!data.preview === preview) {
      ipcRenderer.send(WorkbenchIpc.Ready);
      connected = true;
      if (queued) {
        deliver(queued);
        queued = null;
      }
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
        pluginSlots: sanitizePluginSlots(data.pluginSlots),
      });
    }
  });
}
