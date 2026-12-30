import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  shell,
  type WebContents,
} from 'electron';

import type { Artifact, ArtifactType } from '../../../renderer/types/artifact';
import { BlankDocumentKind } from '../../../shared/artifactPreview/blankDocument';
import type { AgentBrowserHostState } from '../../../shared/browserWebAccess/constants';
import { CoworkSelectedTextSource } from '../../../shared/cowork/selectedText';
import {
  ArtifactSurfaceAction,
  type ArtifactSurfaceEvent,
  ArtifactSurfaceIpc,
  type ArtifactSurfaceSync,
  type ResumeArtifactEditor,
} from '../../../shared/dshEngine/artifactSurface';
import {
  isUnifiedRightSidebarEnabled,
  RightSidebarGuideIconKind,
  RightSidebarSlotIpc,
} from '../../../shared/dshEngine/rightSidebarSlots';
import { OfficeEditorId } from '../../../shared/office/core/officeEditor';
import { WordPanelAction } from '../../../shared/office/word/constants';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import type { LibraryFileAccessPolicy } from '../../library/libraryFileAccess';
import type { AgentBrowserHost } from '../../libs/agentBrowserHost';
import { ArtifactSurfaceHostPool } from '../../libs/dsh/artifactSurfaceHost';
import type { DshBootstrap } from '../../libs/dsh/dshBootstrap';
import type { DshWorkbench } from '../../libs/dsh/dshWorkbench';
import {
  type GuideCandidateItem,
  RightSidebarSlotCoordinator,
} from '../../libs/dsh/rightSidebarSlotCoordinator';
import { createBlankDocumentInDirectory } from '../../office/blankDocuments';
import type { OfficeEditing } from '../../office/officeEditing';
import { hasUnsafeMarkdownEdits, onMarkdownUnsafeEditsChanged } from '../markdownEditing';
import type { WordPanelHost } from '../wordPanel';

const MAX_TEXT_PREVIEW_BYTES = 5 * 1024 * 1024;

export interface RightSidebarSlotHandlerDeps {
  getWindow: () => BrowserWindow | null;
  getBootstrap: () => DshBootstrap | null;
  getCoworkStore: () => CoworkStore | null;
  getWordPanel: () => WordPanelHost | null;
  getOfficeEditing: () => OfficeEditing;
  getAgentBrowser: () => AgentBrowserHost | null;
  captureFileAccess: LibraryFileAccessPolicy['capture'];
  canView: (coworkSessionId: string) => boolean;
  getAppearance: () => { language: 'zh' | 'en'; theme: string; dark: boolean };
  artifactSurfacePreload: string;
  browserPreload: string;
  artifactSurfacePageUrl: string;
}

export interface RightSidebarSlotController {
  attachBootstrap(bootstrap: DshBootstrap): void;
  accountChanged(): void;
  publishAgentBrowserState(state: AgentBrowserHostState): void;
  getImageEditors(sessionId: string): readonly WebContents[];
  getTrustedSurfaceContents(): readonly WebContents[];
  openWordForSession(dshSessionId: string, filePath: string): Promise<boolean>;
  openFileForSession(dshSessionId: string, filePath: string): Promise<boolean>;
  openFilesForSession(dshSessionId: string): Promise<boolean>;
  openAgentBrowserForSession(dshSessionId: string): boolean;
}

function inferGuideIconKind(fileName: string): RightSidebarGuideIconKind {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.docx' || ext === '.doc') return RightSidebarGuideIconKind.Word;
  if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') return RightSidebarGuideIconKind.Sheet;
  if (ext === '.pptx' || ext === '.ppt') return RightSidebarGuideIconKind.Slides;
  if (ext === '.md' || ext === '.markdown' || ext === '.mdx') return RightSidebarGuideIconKind.Markdown;
  if (ext === '.pdf') return RightSidebarGuideIconKind.Pdf;
  if (ext === '.html' || ext === '.htm') return RightSidebarGuideIconKind.Html;
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return RightSidebarGuideIconKind.Image;
  if (['.mp4', '.mov', '.webm'].includes(ext)) return RightSidebarGuideIconKind.Video;
  if (['.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs', '.java', '.json', '.yaml', '.yml'].includes(ext)) {
    return RightSidebarGuideIconKind.Code;
  }
  return RightSidebarGuideIconKind.File;
}

function classifyArtifactType(filePath: string): { type: ArtifactType; language?: string; readText: boolean } {
  const ext = path.extname(filePath).toLowerCase();
  if (['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf', '.csv', '.tsv'].includes(ext)) {
    return { type: 'document', readText: false };
  }
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico'].includes(ext)) {
    return { type: 'image', readText: false };
  }
  if (['.mp4', '.mov', '.webm'].includes(ext)) {
    return { type: 'video', readText: false };
  }
  if (ext === '.html' || ext === '.htm') return { type: 'html', readText: true };
  if (ext === '.svg') return { type: 'svg', readText: true };
  if (ext === '.mmd' || ext === '.mermaid') return { type: 'mermaid', readText: true };
  if (ext === '.md' || ext === '.markdown' || ext === '.mdx') return { type: 'markdown', readText: true };
  if (ext === '.txt' || ext === '.log') return { type: 'text', readText: true };
  const langMap: Record<string, string> = {
    '.ts': 'typescript', '.tsx': 'tsx', '.js': 'javascript', '.jsx': 'jsx',
    '.mjs': 'javascript', '.cjs': 'javascript', '.py': 'python', '.go': 'go',
    '.rs': 'rust', '.java': 'java', '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml',
    '.css': 'css', '.scss': 'scss', '.sh': 'bash', '.zsh': 'bash', '.sql': 'sql',
    '.xml': 'xml', '.toml': 'toml',
  };
  if (ext in langMap) return { type: 'code', language: langMap[ext], readText: true };
  return { type: 'text', readText: true };
}

async function loadLocalFileArtifact(
  coworkSessionId: string,
  filePath: string,
  capture: LibraryFileAccessPolicy['capture'],
): Promise<Artifact | null> {
  const lease = capture(filePath);
  lease.assertAllowed();
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) return null;
  const info = classifyArtifactType(filePath);
  let content = '';
  if (info.readText && stat.size <= MAX_TEXT_PREVIEW_BYTES) {
    content = await fs.readFile(filePath, 'utf8');
    lease.assertAllowed();
  }
  const fileName = path.basename(filePath);
  return {
    id: `surface-file:${filePath}`,
    messageId: '',
    sessionId: coworkSessionId,
    type: info.type,
    title: fileName,
    fileName,
    filePath,
    content,
    ...(info.language ? { language: info.language } : {}),
    source: 'file',
    createdAt: Date.now(),
  };
}

async function listWorkspaceGuideFiles(cwd: string, query: string, limit = 6): Promise<GuideCandidateItem[]> {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return [];
  try {
    const entries = await fs.readdir(cwd, { withFileTypes: true });
    const matches: GuideCandidateItem[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().includes(keyword)) continue;
      const fullPath = path.join(cwd, entry.name);
      matches.push({
        title: entry.name,
        subtitle: path.basename(cwd),
        iconKind: inferGuideIconKind(entry.name),
        target: { kind: 'file', filePath: fullPath },
      });
      if (matches.length >= limit) break;
    }
    return matches;
  } catch {
    return [];
  }
}

export function registerRightSidebarSlotHandlers(deps: RightSidebarSlotHandlerDeps): RightSidebarSlotController {
  let attachedWorkbench: DshWorkbench | null = null;
  const surfacePool = new ArtifactSurfaceHostPool({
    getWindow: deps.getWindow,
    capture: deps.captureFileAccess,
    preload: deps.artifactSurfacePreload,
    browserPreload: deps.browserPreload,
    pageUrl: deps.artifactSurfacePageUrl,
  });

  deps.getOfficeEditing().setExtraTrustedContentsProvider(() => surfacePool.getLiveContents());

  const senderWindow = (event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null => {
    const win = deps.getWindow();
    return win && !win.isDestroyed() && event.sender === win.webContents
      && event.senderFrame === win.webContents.mainFrame ? win : null;
  };

  const resolveSession = (dshSessionId: string): { coworkSessionId: string; cwd?: string } | null => {
    const bootstrap = deps.getBootstrap();
    const store = deps.getCoworkStore();
    if (!bootstrap || !store) return null;
    const binding = bootstrap.localDshBindingStore.getByDshSessionId(dshSessionId);
    if (!binding || !deps.canView(binding.coworkSessionId)) return null;
    // Bounds reports arrive every frame while resizing. canView already
    // verifies ownership and existence. Avoid counting messages or loading
    // the entire session metadata just to obtain its project directory.
    const [cwd] = store.listSessionCwds([binding.coworkSessionId]);
    return { coworkSessionId: binding.coworkSessionId, cwd };
  };

  const blankBaseName = (kind: BlankDocumentKind, language: 'zh' | 'en'): string => {
    if (language === 'en') {
      switch (kind) {
        case BlankDocumentKind.Word: return 'Untitled Document';
        case BlankDocumentKind.Slides: return 'Untitled Presentation';
        case BlankDocumentKind.Sheet: return 'Untitled Spreadsheet';
        case BlankDocumentKind.Markdown: return 'Untitled Note';
      }
    }
    switch (kind) {
      case BlankDocumentKind.Word: return '未命名文档';
      case BlankDocumentKind.Slides: return '未命名演示文稿';
      case BlankDocumentKind.Sheet: return '未命名表格';
      case BlankDocumentKind.Markdown: return '未命名笔记';
    }
  };

  const coordinator = new RightSidebarSlotCoordinator({
    sendToDsh: (channel, payload) => {
      deps.getBootstrap()?.previewWorkbench.sendRightSidebarMessage(channel, payload);
    },
    sendToMainWindow: (channel, ...args) => {
      const win = deps.getWindow();
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, ...args);
      }
    },
    getDshBounds: () => deps.getBootstrap()?.previewWorkbench.getPreviewBounds() ?? null,
    isDshVisible: () => deps.getBootstrap()?.previewWorkbench.isPreviewVisible() ?? false,
    getMountedViewId: () => deps.getBootstrap()?.previewWorkbench.getMountedViewId() ?? null,
    getMountedSessionId: () => deps.getBootstrap()?.previewWorkbench.getMountedSessionId() ?? null,
    resolveSession,
    getAppearance: deps.getAppearance,
    getWordPanel: deps.getWordPanel,
    getArtifactSurface: () => surfacePool,
    isWordDirty: () => deps.getOfficeEditing().hasWordUnsafeEdits(),
    isSurfaceCategoryDirty: category => {
      if (category === 'sheet') return deps.getOfficeEditing().hasFormatUnsafeEdits(OfficeEditorId.Sheet);
      if (category === 'slides') return deps.getOfficeEditing().hasFormatUnsafeEdits(OfficeEditorId.Slides);
      return hasUnsafeMarkdownEdits();
    },
    getAgentBrowser: deps.getAgentBrowser,
    captureFileAccess: deps.captureFileAccess,
    confirmUnsavedClose: async title => {
      const win = deps.getWindow();
      const buttons = [
        t('workbenchUnsavedCloseSave'),
        t('workbenchUnsavedCloseDiscard'),
        t('workbenchUnsavedCloseCancel'),
      ];
      const opts = {
        type: 'warning' as const,
        buttons,
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        message: t('workbenchUnsavedCloseTitle', { title }),
        detail: t('workbenchUnsavedCloseDetail'),
      };
      const result = win && !win.isDestroyed()
        ? await dialog.showMessageBox(win, opts)
        : await dialog.showMessageBox(opts);
      if (result.response === 0) return 'save';
      if (result.response === 1) return 'discard';
      return 'cancel';
    },
    createBlankDocument: async (cwd, kind, language) => {
      const lease = deps.captureFileAccess(cwd);
      const created = await createBlankDocumentInDirectory(
        cwd,
        kind,
        blankBaseName(kind, language),
        () => lease.assertAllowed(),
      );
      return { filePath: created.filePath, title: created.fileName };
    },
    loadFileArtifact: (coworkSessionId, filePath) =>
      loadLocalFileArtifact(coworkSessionId, filePath, deps.captureFileAccess),
    queryGuideItems: async (_coworkSessionId, cwd, query) => {
      const hasWorkingDirectory = Boolean(cwd && path.isAbsolute(cwd));
      const items = hasWorkingDirectory && cwd ? await listWorkspaceGuideFiles(cwd, query) : [];
      return { items, hasWorkingDirectory };
    },
    revealPath: filePath => {
      try {
        deps.captureFileAccess(filePath).assertAllowed();
        shell.showItemInFolder(filePath);
      } catch { /* Ignore unauthorized path reveals. */ }
    },
    openExternalPath: filePath => {
      try {
        deps.captureFileAccess(filePath).assertAllowed();
        void shell.openPath(filePath);
      } catch { /* Ignore unauthorized path opens. */ }
    },
    onWordAction: (coworkSessionId, filePath, event) => {
      const win = deps.getWindow();
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      let forwarded: ArtifactSurfaceEvent | null = null;
      if (event.action === WordPanelAction.Toast && event.text) {
        forwarded = { token: event.token, action: ArtifactSurfaceAction.Toast, text: event.text };
      } else if (event.action === WordPanelAction.Shortcut && event.shortcut) {
        forwarded = { token: event.token, action: ArtifactSurfaceAction.Shortcut, shortcut: event.shortcut };
      } else if (event.action === WordPanelAction.Download) {
        forwarded = { token: event.token, action: ArtifactSurfaceAction.Download, filePath };
      } else if (event.action === WordPanelAction.AddToChat && event.text?.trim()) {
        const artifactId = `surface-file:${filePath}`;
        forwarded = {
          token: event.token,
          action: ArtifactSurfaceAction.AddToChat,
          text: event.text,
          filePath,
          snippet: {
            id: `selected-text-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            text: event.text,
            sourceId: artifactId,
            sourceType: CoworkSelectedTextSource.ArtifactWord,
            artifactId,
            sourceTitle: path.basename(filePath),
            sourcePath: filePath,
            createdAt: Date.now(),
          },
        };
      }
      if (forwarded) {
        win.webContents.send(ArtifactSurfaceIpc.Action, coworkSessionId, forwarded);
      }
    },
    onSurfaceAction: (coworkSessionId, event) => {
      const win = deps.getWindow();
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      if (event.action === ArtifactSurfaceAction.Call || event.action === ArtifactSurfaceAction.Failed || event.action === ArtifactSurfaceAction.Activate
        || event.action === ArtifactSurfaceAction.Closed || event.action === ArtifactSurfaceAction.Toast || event.action === ArtifactSurfaceAction.Shortcut
        || event.action === ArtifactSurfaceAction.AddToChat || event.action === ArtifactSurfaceAction.Download) {
        win.webContents.send(ArtifactSurfaceIpc.Action, coworkSessionId, event);
      }
    },
  });

  const office = deps.getOfficeEditing();
  office.onWordUnsafeEditsChanged(dirty => coordinator.handleWordUnsafeEditsChanged(dirty));
  office.onFormatUnsafeEditsChanged(OfficeEditorId.Sheet, dirty =>
    coordinator.handleSurfaceCategoryUnsafeEditsChanged('sheet', dirty));
  office.onFormatUnsafeEditsChanged(OfficeEditorId.Slides, dirty =>
    coordinator.handleSurfaceCategoryUnsafeEditsChanged('slides', dirty));
  onMarkdownUnsafeEditsChanged(dirty =>
    coordinator.handleSurfaceCategoryUnsafeEditsChanged('markdown', dirty));

  const attachBootstrap = (bootstrap: DshBootstrap): void => {
    if (attachedWorkbench === bootstrap.previewWorkbench) return;
    attachedWorkbench?.setRightSidebarBridge(null);
    attachedWorkbench = bootstrap.previewWorkbench;
    attachedWorkbench.setRightSidebarBridge({
      onContainerChanged: () => coordinator.syncDshContainer(),
      onLayoutReport: (sessionId, layout) => coordinator.handleLayoutReport(sessionId, layout),
      onBoundsReport: report => coordinator.handleBoundsReport(report),
      onLifecycleReport: report => { void coordinator.handleLifecycleReport(report); },
      onCloseConfirmRequest: req => { void coordinator.handleCloseConfirmRequest(req); },
      onGuideQuery: req => { void coordinator.handleGuideQuery(req); },
      onGuideInvoke: req => { void coordinator.handleGuideInvoke(req); },
      onAgentBrowserCommand: req => { void coordinator.handleAgentBrowserCommand(req); },
    });
  };

  ipcMain.handle(ArtifactSurfaceIpc.ResumeEditor, (event, update: ResumeArtifactEditor) => {
    const win = senderWindow(event);
    if (!win || !update?.sessionId || !update.tabId || !update.filePath) return false;
    if (update.bounds) {
      const { x, y, width, height } = update.bounds;
      const viewport = win.getContentBounds();
      const zoom = win.webContents.getZoomFactor();
      if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
        || Math.round((x + width) * zoom) > viewport.width + 1
        || Math.round((y + height) * zoom) > viewport.height + 1) return false;
    }
    return coordinator.resumeEditor(update);
  });

  ipcMain.on(ArtifactSurfaceIpc.Result, (event, viewId: string, token: string, requestId: string, ok: boolean) => {
    if (!senderWindow(event) || !(viewId
      ? deps.getBootstrap()?.previewWorkbench.commandSession(viewId)
      : coordinator.hasResumedEditor(token))) return;
    surfacePool.reply(token, requestId, ok === true);
  });

  ipcMain.on(ArtifactSurfaceIpc.Sync, (event, viewId: string, update: ArtifactSurfaceSync) => {
    if (!isUnifiedRightSidebarEnabled() || !senderWindow(event) || typeof viewId !== 'string') return;
    const bootstrap = deps.getBootstrap();
    if (!bootstrap) return;
    attachBootstrap(bootstrap);
    const session = bootstrap.previewWorkbench.commandSession(viewId);
    if (session) coordinator.syncDesktopTab(session, update);
  });

  ipcMain.on(RightSidebarSlotIpc.ToggleFromRenderer, (event, viewId: unknown) => {
    if (!isUnifiedRightSidebarEnabled() || !senderWindow(event) || typeof viewId !== 'string') return;
    const bootstrap = deps.getBootstrap();
    if (!bootstrap) return;
    attachBootstrap(bootstrap);
    const dshSessionId = bootstrap.previewWorkbench.commandSession(viewId);
    if (dshSessionId) coordinator.toggleRightSidebar(dshSessionId);
  });

  ipcMain.handle(RightSidebarSlotIpc.OpenWordDocument, async (event, viewId: unknown, filePath: unknown) => {
    if (!isUnifiedRightSidebarEnabled() || !senderWindow(event)
      || typeof viewId !== 'string' || typeof filePath !== 'string') return false;
    const bootstrap = deps.getBootstrap();
    if (!bootstrap) return false;
    attachBootstrap(bootstrap);
    const dshSessionId = bootstrap.previewWorkbench.commandSession(viewId);
    if (!dshSessionId) return false;
    return coordinator.openWordSlot(dshSessionId, filePath, { autoFocus: true });
  });

  ipcMain.handle(RightSidebarSlotIpc.OpenFile, async (event, viewId: unknown, filePath: unknown) => {
    if (!isUnifiedRightSidebarEnabled() || !senderWindow(event)
      || typeof viewId !== 'string' || typeof filePath !== 'string') return false;
    const bootstrap = deps.getBootstrap();
    if (!bootstrap) return false;
    attachBootstrap(bootstrap);
    const dshSessionId = bootstrap.previewWorkbench.commandSession(viewId);
    if (!dshSessionId) return false;
    return coordinator.openFileSlot(dshSessionId, filePath, { autoFocus: true });
  });

  ipcMain.handle(RightSidebarSlotIpc.OpenFiles, async (event, viewId: unknown) => {
    if (!isUnifiedRightSidebarEnabled() || !senderWindow(event) || typeof viewId !== 'string') return false;
    const bootstrap = deps.getBootstrap();
    if (!bootstrap) return false;
    attachBootstrap(bootstrap);
    const dshSessionId = bootstrap.previewWorkbench.commandSession(viewId);
    if (!dshSessionId) return false;
    return coordinator.openFilesSlot(dshSessionId);
  });

  ipcMain.handle(RightSidebarSlotIpc.OpenAgentBrowser, (event, viewId: unknown) => {
    if (!isUnifiedRightSidebarEnabled() || !senderWindow(event) || typeof viewId !== 'string') return false;
    const bootstrap = deps.getBootstrap();
    if (!bootstrap) return false;
    attachBootstrap(bootstrap);
    const dshSessionId = bootstrap.previewWorkbench.commandSession(viewId);
    if (!dshSessionId) return false;
    return coordinator.openAgentBrowserSlot(dshSessionId);
  });

  return {
    attachBootstrap,
    accountChanged: () => coordinator.accountChanged(),
    publishAgentBrowserState: state => coordinator.publishAgentBrowserState(state),
    getImageEditors: sessionId => surfacePool.getImageEditors(sessionId),
    getTrustedSurfaceContents: () => surfacePool.getLiveContents(),
    openWordForSession: (dshSessionId, filePath) => {
      const bootstrap = deps.getBootstrap();
      if (bootstrap) attachBootstrap(bootstrap);
      return coordinator.openWordSlot(dshSessionId, filePath, { autoFocus: true });
    },
    openFileForSession: (dshSessionId, filePath) => {
      const bootstrap = deps.getBootstrap();
      if (bootstrap) attachBootstrap(bootstrap);
      return coordinator.openFileSlot(dshSessionId, filePath, { autoFocus: true });
    },
    openFilesForSession: dshSessionId => {
      const bootstrap = deps.getBootstrap();
      if (bootstrap) attachBootstrap(bootstrap);
      return coordinator.openFilesSlot(dshSessionId);
    },
    openAgentBrowserForSession: dshSessionId => {
      const bootstrap = deps.getBootstrap();
      if (bootstrap) attachBootstrap(bootstrap);
      return coordinator.openAgentBrowserSlot(dshSessionId);
    },
  };
}
