import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { Artifact } from '../../../renderer/types/artifact';
import { BlankDocumentKind } from '../../../shared/artifactPreview/blankDocument';
import type { AgentBrowserHostState } from '../../../shared/browserWebAccess/constants';
import {
  ArtifactSurfaceAction,
  type ArtifactSurfaceEvent,
  ArtifactSurfaceKind,
  type ArtifactSurfacePresentation,
  ArtifactSurfaceSessionAction,
  type ArtifactSurfaceSync,
  type ArtifactSurfaceTab,
  type ResumeArtifactEditor,
  SurfaceScope,
} from '../../../shared/dshEngine/artifactSurface';
import {
  clampSlotRectToContainer,
  EMPTY_RIGHT_SIDEBAR_LAYOUT,
  RightSidebarAgentBrowserCommand,
  type RightSidebarAgentBrowserCommandRequest,
  type RightSidebarCloseConfirmRequest,
  type RightSidebarFallbackActionEvent,
  RightSidebarGuideAction,
  RightSidebarGuideIconKind,
  type RightSidebarGuideInvokeRequest,
  type RightSidebarGuideQueryRequest,
  type RightSidebarGuideQueryResponse,
  type RightSidebarGuideResultItem,
  type RightSidebarLayoutState,
  type RightSidebarOpenSlotPayload,
  type RightSidebarRect,
  type RightSidebarSlotBoundsReport,
  RightSidebarSlotIpc,
  RightSidebarSlotLifecycleEvent,
  type RightSidebarSlotLifecycleReport,
  type RightSidebarSlotMetaPayload,
  TrustedRightSidebarKind,
} from '../../../shared/dshEngine/rightSidebarSlots';
import {
  WordPanelAction,
  type WordPanelBounds,
  type WordPanelEvent,
  type WordPanelPresentation,
  WordPanelSessionAction,
} from '../../../shared/office/word/constants';
import type { WordPanelExternalCallbacks } from '../../ipcHandlers/wordPanel';
import type { ArtifactSurfaceExternalCallbacks } from './artifactSurfaceHost';

export type GuideItemTarget =
  | { readonly kind: 'file'; readonly filePath: string }
  | { readonly kind: 'url'; readonly url: string };

export interface GuideCandidateItem {
  readonly title: string;
  readonly subtitle?: string;
  readonly iconKind: RightSidebarGuideIconKind;
  readonly isSearch?: boolean;
  readonly target: GuideItemTarget;
}

export interface WordPanelProjectionPort {
  present(panel: WordPanelPresentation, external?: WordPanelExternalCallbacks): Promise<void>;
  setBounds(token: string, bounds: WordPanelBounds | null): void;
  hide(token: string): void;
  runSessionAction(action: WordPanelSessionAction, filePath: string): Promise<boolean>;
  isActiveToken(token: string): boolean;
}

export interface ArtifactSurfaceProjectionPort {
  prepareGuide?(): void;
  releaseUnusedGuide?(): void;
  present(panel: ArtifactSurfacePresentation, external?: ArtifactSurfaceExternalCallbacks): Promise<void>;
  setBounds(token: string, bounds: RightSidebarRect | null): void;
  hide(token: string): void;
  runSessionAction(token: string, action: ArtifactSurfaceSessionAction, filePath: string): Promise<boolean>;
  isActiveToken(token: string): boolean;
  accountChanged(): void;
}

export interface AgentBrowserProjectionPort {
  setView(options: {
    sessionId?: string;
    visible: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
  }): AgentBrowserHostState;
  getState(): AgentBrowserHostState;
  navigate(url: string, sessionId?: string): Promise<AgentBrowserHostState>;
  goBack(): AgentBrowserHostState;
  goForward(): AgentBrowserHostState;
  reload(): AgentBrowserHostState;
  captureActiveViewSnapshot(): Promise<string | null>;
}

export type UnsavedCloseDecision = 'save' | 'discard' | 'cancel';
export type EditableSurfaceCategory = 'sheet' | 'slides' | 'markdown';

export interface RightSidebarSlotCoordinatorDeps {
  sendToDsh(channel: RightSidebarSlotIpc, payload: unknown): void;
  sendToMainWindow(channel: string, ...args: unknown[]): void;
  getDshBounds(): RightSidebarRect | null;
  isDshVisible(): boolean;
  getMountedViewId(): string | null;
  getMountedSessionId?(): string | null;
  resolveSession(dshSessionId: string): { coworkSessionId: string; cwd?: string } | null;
  getAppearance(): { language: 'zh' | 'en'; theme: string; dark: boolean };
  getWordPanel(): WordPanelProjectionPort | null;
  getArtifactSurface?(): ArtifactSurfaceProjectionPort | null;
  isWordDirty(): boolean;
  isSurfaceCategoryDirty?(category: EditableSurfaceCategory): boolean;
  getAgentBrowser(): AgentBrowserProjectionPort | null;
  captureFileAccess?(filePath: string): { assertAllowed(): void };
  confirmUnsavedClose(title: string): Promise<UnsavedCloseDecision>;
  createBlankWord?(cwd: string, language: 'zh' | 'en'): Promise<{ filePath: string; title: string } | null>;
  createBlankDocument?(
    cwd: string,
    kind: BlankDocumentKind,
    language: 'zh' | 'en',
  ): Promise<{ filePath: string; title: string } | null>;
  loadFileArtifact?(coworkSessionId: string, filePath: string): Promise<Artifact | null>;
  queryGuideItems?(
    coworkSessionId: string,
    cwd: string | undefined,
    query: string,
  ): Promise<{
    items: readonly GuideCandidateItem[];
    isGitRepository?: boolean;
    hasWorkingDirectory?: boolean;
  }>;
  revealPath?(filePath: string): void;
  openExternalPath?(filePath: string): void;
  onWordAction?(coworkSessionId: string, filePath: string, event: WordPanelEvent): void;
  onSurfaceAction?(coworkSessionId: string, event: ArtifactSurfaceEvent): void;
}

type SlotDescriptor =
  | {
      readonly kind: typeof TrustedRightSidebarKind.Guide | typeof TrustedRightSidebarKind.Browser
        | typeof TrustedRightSidebarKind.SideChat | typeof TrustedRightSidebarKind.Terminal
        | typeof TrustedRightSidebarKind.Attachment | typeof TrustedRightSidebarKind.Subagents;
      readonly title: string;
    }
  | { readonly kind: typeof TrustedRightSidebarKind.Word; readonly filePath: string; readonly title: string }
  | {
      readonly kind: typeof TrustedRightSidebarKind.Office | typeof TrustedRightSidebarKind.Artifact;
      readonly filePath: string;
      readonly title: string;
      readonly iconKind: RightSidebarGuideIconKind;
      readonly editableCategory?: EditableSurfaceCategory;
      artifact: Artifact;
    }
  | { readonly kind: typeof TrustedRightSidebarKind.Files; readonly title: string; readonly workingDirectory?: string }
  | { readonly kind: typeof TrustedRightSidebarKind.AgentBrowser; readonly title: string };

interface AuthorizedSlotRecord {
  readonly slotToken: string;
  readonly accountEpoch: number;
  readonly coworkSessionId: string;
  readonly dshSessionId: string;
  descriptor: SlotDescriptor;
  tab?: ArtifactSurfaceTab;
  accessLease?: { assertAllowed(): void };
  tabId?: string;
  occurrenceId?: string;
  lastDshRect: RightSidebarRect | null;
  visible: boolean;
  isFloating: boolean;
  dirty: boolean;
  visibilityEpoch: number;
  presented: boolean;
  lastRecoveryAt?: number;
}

const MAX_GUIDE_ITEM_CACHE = 200;
const SURFACE_RESTART_WINDOW_MS = 30_000;

function isWordPath(filePath: string): boolean {
  return path.isAbsolute(filePath) && path.extname(filePath).toLowerCase() === '.docx';
}

function classifySurfaceFile(filePath: string): {
  kind: typeof TrustedRightSidebarKind.Office | typeof TrustedRightSidebarKind.Artifact;
  iconKind: RightSidebarGuideIconKind;
  editableCategory?: EditableSurfaceCategory;
} {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.xlsx' || ext === '.xls') {
    return {
      kind: TrustedRightSidebarKind.Office,
      iconKind: RightSidebarGuideIconKind.Sheet,
      ...(ext === '.xlsx' ? { editableCategory: 'sheet' } : {}),
    };
  }
  if (ext === '.pptx' || ext === '.ppt') {
    return {
      kind: TrustedRightSidebarKind.Office,
      iconKind: RightSidebarGuideIconKind.Slides,
      ...(ext === '.pptx' ? { editableCategory: 'slides' } : {}),
    };
  }
  if (ext === '.md' || ext === '.markdown' || ext === '.mdx') {
    return {
      kind: TrustedRightSidebarKind.Artifact,
      iconKind: RightSidebarGuideIconKind.Markdown,
      editableCategory: 'markdown',
    };
  }
  if (ext === '.pdf') return { kind: TrustedRightSidebarKind.Artifact, iconKind: RightSidebarGuideIconKind.Pdf };
  if (ext === '.html' || ext === '.htm') return { kind: TrustedRightSidebarKind.Artifact, iconKind: RightSidebarGuideIconKind.Html };
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.svg'].includes(ext)) {
    return { kind: TrustedRightSidebarKind.Artifact, iconKind: RightSidebarGuideIconKind.Image };
  }
  if (['.mp4', '.mov', '.webm'].includes(ext)) {
    return { kind: TrustedRightSidebarKind.Artifact, iconKind: RightSidebarGuideIconKind.Video };
  }
  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.json', '.yaml', '.yml', '.css', '.sh', '.sql'].includes(ext)) {
    return { kind: TrustedRightSidebarKind.Artifact, iconKind: RightSidebarGuideIconKind.Code };
  }
  return { kind: TrustedRightSidebarKind.Artifact, iconKind: RightSidebarGuideIconKind.File };
}

function normalizeNavigableUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Single trust root coordinating DSH right-sidebar placeholder slots with
 * trusted main-process WebContentsView hosts (WordPanelHost, AgentBrowserHost,
 * and ArtifactSurfaceHostPool).
 */
export class RightSidebarSlotCoordinator {
  private accountEpoch = 0;
  private readonly slots = new Map<string, AuthorizedSlotRecord>();
  private readonly fileSlotByKey = new Map<string, string>();
  private readonly filesSlotBySession = new Map<string, string>();
  private readonly browserSlotBySession = new Map<string, string>();
  private readonly desktopTabs = new Map<string, AuthorizedSlotRecord>();
  private readonly guideItems = new Map<string, { accountEpoch: number; dshSessionId: string; target: GuideItemTarget }>();
  private readonly pendingCloseConfirms = new Set<string>();
  private resumedEditor?: string;
  private readonly layoutBySession = new Map<string, RightSidebarLayoutState>();
  private lastLayout: RightSidebarLayoutState = EMPTY_RIGHT_SIDEBAR_LAYOUT;
  private lastSentLayoutKey = '';
  private activeWordToken: string | null = null;
  private activeBrowserToken: string | null = null;

  constructor(private readonly deps: RightSidebarSlotCoordinatorDeps) {}

  getLayout(): RightSidebarLayoutState {
    return this.lastLayout;
  }

  accountChanged(): void {
    this.resumedEditor = undefined;
    this.accountEpoch += 1;
    const wordPanel = this.deps.getWordPanel();
    if (this.activeWordToken && wordPanel) {
      wordPanel.hide(this.activeWordToken);
    }
    this.deps.getArtifactSurface?.()?.accountChanged();
    const browser = this.deps.getAgentBrowser();
    if (this.activeBrowserToken && browser) {
      browser.setView({ visible: false });
    }
    this.activeWordToken = null;
    this.activeBrowserToken = null;
    this.slots.clear();
    this.fileSlotByKey.clear();
    this.filesSlotBySession.clear();
    this.browserSlotBySession.clear();
    this.desktopTabs.clear();
    this.guideItems.clear();
    this.pendingCloseConfirms.clear();
    this.layoutBySession.clear();
    this.lastLayout = EMPTY_RIGHT_SIDEBAR_LAYOUT;
    this.lastSentLayoutKey = '';
    const viewId = this.deps.getMountedViewId();
    if (viewId) {
      this.deps.sendToMainWindow(RightSidebarSlotIpc.LayoutChanged, viewId, EMPTY_RIGHT_SIDEBAR_LAYOUT);
    }
  }

  private emitLayoutForMountedView(dshSessionId: string | null, layout: RightSidebarLayoutState): void {
    const viewId = this.deps.getMountedViewId();
    if (!viewId) return;
    const mountedSession = this.deps.getMountedSessionId?.();
    if (mountedSession && dshSessionId && mountedSession !== dshSessionId) return;
    const key = `${viewId}:${layout.expanded ? 1 : 0}:${layout.fullscreen ? 1 : 0}:${layout.rightbarWidth}`;
    if (key === this.lastSentLayoutKey && !layout.userResized) return;
    this.lastSentLayoutKey = key;
    this.deps.sendToMainWindow(RightSidebarSlotIpc.LayoutChanged, viewId, layout);
  }

  /** Called by DshWorkbench whenever the preview view resizes, hides, or re-shows. */
  syncDshContainer(): void {
    const dshVisible = this.deps.isDshVisible();
    const dshBounds = dshVisible ? this.deps.getDshBounds() : null;
    const mountedSession = this.deps.getMountedSessionId?.() ?? null;
    if (mountedSession && this.resumedEditor) {
      this.deps.getArtifactSurface?.()?.setBounds(this.resumedEditor, null);
      this.resumedEditor = undefined;
    }
    if (!mountedSession) this.deps.getArtifactSurface?.()?.releaseUnusedGuide?.();
    if (mountedSession) {
      const cachedLayout = this.layoutBySession.get(mountedSession) ?? EMPTY_RIGHT_SIDEBAR_LAYOUT;
      this.lastLayout = cachedLayout;
      this.emitLayoutForMountedView(mountedSession, cachedLayout);
    }
    for (const record of this.slots.values()) {
      if (record.slotToken === this.resumedEditor || !record.visible || !record.lastDshRect) continue;
      if (!dshVisible || !dshBounds || (mountedSession && record.dshSessionId !== mountedSession)) {
        this.hideSlotProjection(record, false);
      } else {
        this.projectSlot(record, dshBounds);
      }
    }
  }

  hasResumedEditor(token: string): boolean {
    return Boolean(token && this.resumedEditor === token && !this.deps.getMountedSessionId?.());
  }

  // Preserve the live sheet/slide undo stack on emergency rollback. Never
  // create a renderer, open a path or grant access from this request.
  resumeEditor({ sessionId, tabId, filePath, bounds }: ResumeArtifactEditor): boolean {
    if (this.deps.getMountedSessionId?.() || this.deps.isDshVisible()) return false;
    const surface = this.deps.getArtifactSurface?.();
    if (!surface) return false;
    for (const record of this.slots.values()) {
      if (record.coworkSessionId !== sessionId || record.tab?.id !== tabId
        || record.descriptor.kind !== TrustedRightSidebarKind.Office || record.descriptor.filePath !== filePath
        || !surface.isActiveToken(record.slotToken)) continue;
      const token = record.slotToken;
      if (bounds === undefined) {
        if (this.resumedEditor !== token) return false;
        this.resumedEditor = undefined;
        surface.setBounds(token, null);
        return true;
      }
      if (!this.getValidSlot(token, record.dshSessionId)) return false;
      try { record.accessLease?.assertAllowed(); } catch { return false; }
      if (this.resumedEditor && this.resumedEditor !== token) surface.setBounds(this.resumedEditor, null);
      this.resumedEditor = token;
      surface.setBounds(token, bounds);
      return true;
    }
    return false;
  }

  toggleRightSidebar(dshSessionId: string): boolean {
    if (!this.deps.resolveSession(dshSessionId)) return false;
    this.deps.sendToDsh(RightSidebarSlotIpc.Toggle, { sessionId: dshSessionId });
    return true;
  }

  private desktopKey(session: string, id: string, fileKey?: string): string {
    // Rebinding a later artifact for the same file must preserve the native
    // tab, dirty-close guard and editor. Only its desktop callback id moves.
    return JSON.stringify(fileKey ? [session, null, fileKey] : [session, id]);
  }

  private notifyTab(record: AuthorizedSlotRecord, action: ArtifactSurfaceAction): void {
    if (!record.tab) return;
    this.deps.onSurfaceAction?.(record.coworkSessionId, { token: record.slotToken, tabId: record.tab.id, action });
  }

  private sendDesktopSlot(record: AuthorizedSlotRecord, activate: boolean): void {
    if (!record.tab) return;
    const { kind, title } = record.tab;
    const preferredWidth = kind === TrustedRightSidebarKind.Guide && !record.tabId
      ? record.tab.body.values.preferredWidth : undefined;
    const iconKind = 'iconKind' in record.descriptor ? record.descriptor.iconKind : undefined;
    this.deps.sendToDsh(RightSidebarSlotIpc.OpenSlot, {
      sessionId: record.dshSessionId, slotToken: record.slotToken, kind, title, iconKind, activate,
      ...(kind === TrustedRightSidebarKind.Guide && record.tabId ? { guideTabId: record.tabId } : {}),
      ...(typeof preferredWidth === 'number' && Number.isFinite(preferredWidth) ? { preferredWidth } : {}),
    } satisfies RightSidebarOpenSlotPayload);
  }

  // This entry point is only reachable from the trusted main window. Bind every
  // model to the mounted Cowork/DSH pair before communicating an opaque token.
  syncDesktopTab(dshSessionId: string, update: ArtifactSurfaceSync): void {
    const resolved = this.deps.resolveSession(dshSessionId);
    const tab = update?.tab;
    if (!resolved || resolved.coworkSessionId !== update?.sessionId || !tab?.id
      || !Object.values(TrustedRightSidebarKind).includes(tab.kind)) return;
    if (tab.kind === TrustedRightSidebarKind.AgentBrowser) {
      if (update.activate && !(update.restore && this.browserSlotBySession.has(dshSessionId))) {
        this.openAgentBrowserSlot(dshSessionId);
      }
      const browserToken = this.browserSlotBySession.get(dshSessionId);
      const browser = browserToken && this.slots.get(browserToken);
      if (browser && browser.coworkSessionId === update.sessionId) browser.tab = tab;
      return;
    }
    const guide = tab.kind === TrustedRightSidebarKind.Guide;
    if (guide && update.restore) this.deps.getArtifactSurface?.()?.prepareGuide?.();
    const key = this.desktopKey(dshSessionId, guide ? tab.kind : tab.id, tab.fileKey);
    const existing = this.desktopTabs.get(key);
    if (existing && (existing.accountEpoch !== this.accountEpoch || existing.coworkSessionId !== resolved.coworkSessionId)) return;
    let descriptor: SlotDescriptor;
    let accessLease: AuthorizedSlotRecord['accessLease'];
    if (tab.kind === TrustedRightSidebarKind.Office || tab.kind === TrustedRightSidebarKind.Artifact
      || tab.kind === TrustedRightSidebarKind.Word) {
      const artifacts = tab.body.values.artifacts as Artifact[];
      if (!Array.isArray(artifacts)) return;
      const artifact = artifacts.find(item => item.id === tab.preview?.artifactId);
      if (!artifact || artifact.sessionId !== resolved.coworkSessionId) return;
      const filePath = artifact.filePath || '';
      if (filePath) {
        try {
          accessLease = this.deps.captureFileAccess?.(filePath);
          accessLease?.assertAllowed();
        } catch { return; }
      }
      if (tab.kind === TrustedRightSidebarKind.Word) {
        if (!isWordPath(filePath)) return;
        descriptor = { kind: tab.kind, filePath, title: tab.title };
      } else {
        descriptor = { ...classifySurfaceFile(filePath), kind: tab.kind, filePath, artifact, title: tab.title };
      }
    } else if (tab.kind === TrustedRightSidebarKind.Files) {
      descriptor = { kind: tab.kind, title: tab.title, workingDirectory: resolved.cwd };
    } else {
      descriptor = { kind: tab.kind, title: tab.title };
    }
    const record: AuthorizedSlotRecord = existing ?? {
      slotToken: randomUUID(), accountEpoch: this.accountEpoch,
      coworkSessionId: resolved.coworkSessionId, dshSessionId, descriptor, accessLease,
      visible: false, lastDshRect: null, isFloating: false, dirty: false, visibilityEpoch: 0, presented: false,
    };
    const titleChanged = record.tab?.title !== tab.title;
    const widthChanged = guide && record.tab?.body.values.preferredWidth !== tab.body.values.preferredWidth;
    record.tab = tab;
    record.accessLease = accessLease;
    record.descriptor = descriptor;
    this.desktopTabs.set(key, record);
    this.slots.set(record.slotToken, record);
    // A renderer remount must rebind its callbacks without selecting every
    // existing tab or reopening a sidebar the user deliberately collapsed.
    if (guide && (!existing || update.restore || widthChanged)) this.sendDesktopSlot(record, update.activate && (!existing || !update.restore));
    else if (update.restore && !existing) this.sendDesktopSlot(record, update.activate);
    else if (update.activate && !update.restore) this.sendDesktopSlot(record, true);
    else if (titleChanged) this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
      slotToken: record.slotToken, title: tab.title,
    });
    if (guide) {
      for (const instance of this.slots.values()) {
        if (instance.dshSessionId !== dshSessionId || instance.tab?.kind !== tab.kind || instance === record) continue;
        instance.tab = tab;
        if (instance.visible && this.deps.getArtifactSurface?.()?.isActiveToken(instance.slotToken)) {
          void this.ensureSurfacePresented(instance, false);
        }
      }
    }
    // Hidden tabs are just descriptors. Allocate a renderer on first visible
    // bounds, never while a second inactive tab is being created.
    if (record.visible && this.deps.getArtifactSurface?.()?.isActiveToken(record.slotToken)) {
      void this.ensureSurfacePresented(record, false);
    }
  }

  async openWordSlot(
    dshSessionId: string,
    filePath: string,
    options?: { replaceTabId?: string; autoFocus?: boolean },
  ): Promise<boolean> {
    const resolved = this.deps.resolveSession(dshSessionId);
    const wordPanel = this.deps.getWordPanel();
    if (!resolved || !wordPanel || !isWordPath(filePath)) return false;
    let lease: { assertAllowed(): void } | undefined;
    try {
      lease = this.deps.captureFileAccess?.(filePath);
      lease?.assertAllowed();
    } catch {
      return false;
    }

    const dedupeKey = `${dshSessionId}:${filePath}`;
    const existingToken = this.fileSlotByKey.get(dedupeKey);
    const existing = existingToken ? this.slots.get(existingToken) : undefined;
    const record: AuthorizedSlotRecord = existing && existing.accountEpoch === this.accountEpoch
      ? existing
      : {
          slotToken: randomUUID(),
          accountEpoch: this.accountEpoch,
          coworkSessionId: resolved.coworkSessionId,
          dshSessionId,
          descriptor: {
            kind: TrustedRightSidebarKind.Word,
            filePath,
            title: path.basename(filePath) || filePath,
          },
          accessLease: lease,
          lastDshRect: null,
          visible: false,
          isFloating: false,
          dirty: false,
          visibilityEpoch: 0,
          presented: false,
        };

    this.slots.set(record.slotToken, record);
    this.fileSlotByKey.set(dedupeKey, record.slotToken);

    const payload: RightSidebarOpenSlotPayload = {
      sessionId: dshSessionId,
      slotToken: record.slotToken,
      kind: TrustedRightSidebarKind.Word,
      title: record.descriptor.title,
      iconKind: RightSidebarGuideIconKind.Word,
      ...(options?.replaceTabId ? { replaceTabId: options.replaceTabId } : {}),
    };
    this.deps.sendToDsh(RightSidebarSlotIpc.OpenSlot, payload);

    await this.ensureWordPresented(record, options?.autoFocus ?? true);
    return true;
  }

  async openFileSlot(
    dshSessionId: string,
    filePath: string,
    options?: { replaceTabId?: string; autoFocus?: boolean },
  ): Promise<boolean> {
    if (isWordPath(filePath)) {
      return this.openWordSlot(dshSessionId, filePath, options);
    }
    const resolved = this.deps.resolveSession(dshSessionId);
    const surface = this.deps.getArtifactSurface?.();
    if (!resolved || !surface || !path.isAbsolute(filePath) || !this.deps.loadFileArtifact) return false;
    let lease: { assertAllowed(): void } | undefined;
    try {
      lease = this.deps.captureFileAccess?.(filePath);
      lease?.assertAllowed();
    } catch {
      return false;
    }

    const artifact = await this.deps.loadFileArtifact(resolved.coworkSessionId, filePath).catch((): null => null);
    if (!artifact || this.deps.resolveSession(dshSessionId)?.coworkSessionId !== resolved.coworkSessionId) return false;
    try { lease?.assertAllowed(); } catch { return false; }

    const classification = classifySurfaceFile(filePath);
    const dedupeKey = `${dshSessionId}:${filePath}`;
    const existingToken = this.fileSlotByKey.get(dedupeKey);
    const existing = existingToken ? this.slots.get(existingToken) : undefined;
    let record: AuthorizedSlotRecord;
    if (existing && existing.accountEpoch === this.accountEpoch
      && (existing.descriptor.kind === TrustedRightSidebarKind.Office
        || existing.descriptor.kind === TrustedRightSidebarKind.Artifact)) {
      existing.descriptor.artifact = artifact;
      record = existing;
    } else {
      record = {
        slotToken: randomUUID(),
        accountEpoch: this.accountEpoch,
        coworkSessionId: resolved.coworkSessionId,
        dshSessionId,
        descriptor: {
          kind: classification.kind,
          filePath,
          title: path.basename(filePath) || filePath,
          iconKind: classification.iconKind,
          editableCategory: classification.editableCategory,
          artifact,
        },
        accessLease: lease,
        lastDshRect: null,
        visible: false,
        isFloating: false,
        dirty: false,
        visibilityEpoch: 0,
        presented: false,
      };
    }

    this.slots.set(record.slotToken, record);
    this.fileSlotByKey.set(dedupeKey, record.slotToken);

    const payload: RightSidebarOpenSlotPayload = {
      sessionId: dshSessionId,
      slotToken: record.slotToken,
      kind: classification.kind,
      title: record.descriptor.title,
      iconKind: classification.iconKind,
      ...(options?.replaceTabId ? { replaceTabId: options.replaceTabId } : {}),
    };
    this.deps.sendToDsh(RightSidebarSlotIpc.OpenSlot, payload);
    await this.ensureSurfacePresented(record, options?.autoFocus ?? true);
    return true;
  }

  async openFilesSlot(dshSessionId: string, options?: { replaceTabId?: string }): Promise<boolean> {
    const resolved = this.deps.resolveSession(dshSessionId);
    const surface = this.deps.getArtifactSurface?.();
    if (!resolved || !surface) return false;
    const existingToken = this.filesSlotBySession.get(dshSessionId);
    const existing = existingToken ? this.slots.get(existingToken) : undefined;
    const record: AuthorizedSlotRecord = existing && existing.accountEpoch === this.accountEpoch
      ? existing
      : {
          slotToken: randomUUID(),
          accountEpoch: this.accountEpoch,
          coworkSessionId: resolved.coworkSessionId,
          dshSessionId,
          descriptor: {
            kind: TrustedRightSidebarKind.Files,
            title: this.deps.getAppearance().language === 'en' ? 'Files' : '文件',
            workingDirectory: resolved.cwd,
          },
          lastDshRect: null,
          visible: false,
          isFloating: false,
          dirty: false,
          visibilityEpoch: 0,
          presented: false,
        };

    this.slots.set(record.slotToken, record);
    this.filesSlotBySession.set(dshSessionId, record.slotToken);

    const payload: RightSidebarOpenSlotPayload = {
      sessionId: dshSessionId,
      slotToken: record.slotToken,
      kind: TrustedRightSidebarKind.Files,
      title: record.descriptor.title,
      iconKind: RightSidebarGuideIconKind.File,
      ...(options?.replaceTabId ? { replaceTabId: options.replaceTabId } : {}),
    };
    this.deps.sendToDsh(RightSidebarSlotIpc.OpenSlot, payload);
    await this.ensureSurfacePresented(record, false);
    return true;
  }

  openAgentBrowserSlot(dshSessionId: string, options?: { replaceTabId?: string }): boolean {
    const resolved = this.deps.resolveSession(dshSessionId);
    if (!resolved) return false;
    const existingToken = this.browserSlotBySession.get(dshSessionId);
    const existing = existingToken ? this.slots.get(existingToken) : undefined;
    const record: AuthorizedSlotRecord = existing && existing.accountEpoch === this.accountEpoch
      ? existing
      : {
          slotToken: randomUUID(),
          accountEpoch: this.accountEpoch,
          coworkSessionId: resolved.coworkSessionId,
          dshSessionId,
          descriptor: {
            kind: TrustedRightSidebarKind.AgentBrowser,
            title: this.deps.getAppearance().language === 'en' ? 'Browser' : '浏览器',
          },
          lastDshRect: null,
          visible: false,
          isFloating: false,
          dirty: false,
          visibilityEpoch: 0,
          presented: false,
        };

    this.slots.set(record.slotToken, record);
    this.browserSlotBySession.set(dshSessionId, record.slotToken);

    const payload: RightSidebarOpenSlotPayload = {
      sessionId: dshSessionId,
      slotToken: record.slotToken,
      kind: TrustedRightSidebarKind.AgentBrowser,
      title: record.descriptor.title,
      iconKind: RightSidebarGuideIconKind.Browser,
      ...(options?.replaceTabId ? { replaceTabId: options.replaceTabId } : {}),
    };
    this.deps.sendToDsh(RightSidebarSlotIpc.OpenSlot, payload);
    const host = this.deps.getAgentBrowser();
    if (host) this.publishAgentBrowserMeta(record, host.getState());
    return true;
  }

  publishAgentBrowserState(state: AgentBrowserHostState): void {
    for (const record of this.slots.values()) {
      if (record.accountEpoch !== this.accountEpoch) continue;
      if (record.descriptor.kind !== TrustedRightSidebarKind.AgentBrowser) continue;
      this.publishAgentBrowserMeta(record, state);
    }
  }

  handleWordUnsafeEditsChanged(dirty: boolean): void {
    if (!this.activeWordToken) return;
    const record = this.slots.get(this.activeWordToken);
    if (!record || record.tab || record.accountEpoch !== this.accountEpoch) return;
    record.dirty = dirty;
    this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
      slotToken: record.slotToken,
      dirty,
    } satisfies RightSidebarSlotMetaPayload);
  }

  handleSurfaceCategoryUnsafeEditsChanged(category: EditableSurfaceCategory, dirty: boolean): void {
    const surface = this.deps.getArtifactSurface?.();
    if (!surface) return;
    for (const record of this.slots.values()) {
      if (record.tab || record.accountEpoch !== this.accountEpoch) continue;
      if ((record.descriptor.kind !== TrustedRightSidebarKind.Office
        && record.descriptor.kind !== TrustedRightSidebarKind.Artifact)
        || record.descriptor.editableCategory !== category) continue;
      if (!surface.isActiveToken(record.slotToken) && !record.dirty) continue;
      record.dirty = dirty;
      this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
        slotToken: record.slotToken,
        dirty,
      } satisfies RightSidebarSlotMetaPayload);
    }
  }

  handleLayoutReport(dshSessionId: string, layout: RightSidebarLayoutState): void {
    if (!this.deps.resolveSession(dshSessionId)) return;
    const { expanded, fullscreen, rightbarWidth } = layout;
    const cached = { expanded, fullscreen, rightbarWidth };
    this.layoutBySession.set(dshSessionId, cached);
    const mountedSession = this.deps.getMountedSessionId?.();
    if (!mountedSession || mountedSession === dshSessionId) {
      this.lastLayout = cached;
    }
    this.emitLayoutForMountedView(dshSessionId, layout);
  }

  handleBoundsReport(report: RightSidebarSlotBoundsReport): void {
    const record = this.getValidSlot(report.slotToken, report.sessionId);
    if (!record) {
      this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
        slotToken: report.slotToken,
        expired: true,
      } satisfies RightSidebarSlotMetaPayload);
      return;
    }

    const entering = report.visible && !record.visible;
    record.tabId = report.tabId;
    record.occurrenceId = report.occurrenceId;
    record.visible = report.visible;
    if (entering && record.tab && this.deps.getMountedSessionId?.() === record.dshSessionId) {
      this.notifyTab(record, ArtifactSurfaceAction.Activate);
    }
    record.isFloating = report.isFloating;
    record.lastDshRect = report.bounds;
    record.visibilityEpoch += 1;

    const dshVisible = this.deps.isDshVisible();
    const dshBounds = dshVisible ? this.deps.getDshBounds() : null;
    const mountedSession = this.deps.getMountedSessionId?.();
    if (!report.visible || !report.bounds || !dshVisible || !dshBounds
      || (mountedSession && record.dshSessionId !== mountedSession)) {
      this.hideSlotProjection(record, true);
      return;
    }

    // React may commit the incoming tab before the outgoing tab reports
    // unmount. The same docked pane must not consume both renderer slots.
    if (!record.isFloating) {
      for (const previous of this.slots.values()) {
        if (previous === record || !previous.visible || previous.isFloating
          || previous.dshSessionId !== record.dshSessionId || !previous.lastDshRect) continue;
        const a = previous.lastDshRect;
        const b = report.bounds;
        const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        // A newly split pane can report before the old full-width pane
        // shrinks. Keep the old renderer alive until its own resize arrives.
        if (overlap < a.width * 0.9) continue;
        previous.visible = false;
        previous.lastDshRect = null;
        this.hideSlotProjection(previous, false);
      }
    }
    this.projectSlot(record, dshBounds);
  }

  async handleLifecycleReport(report: RightSidebarSlotLifecycleReport): Promise<void> {
    const record = this.getValidSlot(report.slotToken, report.sessionId);
    if (!record) return;
    // A delayed cleanup of the outgoing React tree must not hide its replacement.
    if (report.event === RightSidebarSlotLifecycleEvent.Unmounted && record.occurrenceId
      && record.occurrenceId !== report.occurrenceId) return;
    record.tabId = report.tabId;
    record.occurrenceId = report.occurrenceId;

    if (report.event === RightSidebarSlotLifecycleEvent.Closed) {
      if (!this.isRecordDirty(record)) this.disposeSlot(record);
      return;
    }
    if (report.event === RightSidebarSlotLifecycleEvent.Unmounted) {
      record.visible = false;
      record.lastDshRect = null;
      record.visibilityEpoch += 1;
      this.hideSlotProjection(record, false);
      return;
    }

    if (report.event === RightSidebarSlotLifecycleEvent.Refresh) {
      if (record.descriptor.kind === TrustedRightSidebarKind.Word) {
        await this.deps.getWordPanel()?.runSessionAction(
          WordPanelSessionAction.Refresh, record.descriptor.filePath,
        ).catch(() => false);
      } else if (record.descriptor.kind === TrustedRightSidebarKind.Office
        || record.descriptor.kind === TrustedRightSidebarKind.Artifact) {
        const surface = this.deps.getArtifactSurface?.();
        const handled = await surface?.runSessionAction(
          record.slotToken, ArtifactSurfaceSessionAction.Refresh, record.descriptor.filePath,
        ).catch(() => false);
        if (!handled && this.deps.loadFileArtifact) {
          const refreshed = await this.deps.loadFileArtifact(record.coworkSessionId, record.descriptor.filePath)
            .catch((): null => null);
          if (refreshed) {
            record.descriptor.artifact = refreshed;
            record.presented = false;
            await this.ensureSurfacePresented(record, false);
          }
        }
      } else if (record.descriptor.kind === TrustedRightSidebarKind.AgentBrowser) {
        const host = this.deps.getAgentBrowser();
        if (host) this.publishAgentBrowserMeta(record, host.reload());
      }
      return;
    }

    if (report.event === RightSidebarSlotLifecycleEvent.Retry) {
      this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
        slotToken: record.slotToken,
        failed: false,
      } satisfies RightSidebarSlotMetaPayload);
      if (record.descriptor.kind === TrustedRightSidebarKind.Word) {
        record.presented = false;
        await this.ensureWordPresented(record, false);
      } else if (this.isSurfaceRecord(record)) {
        record.presented = false;
        await this.ensureSurfacePresented(record, false);
      }
      const dshBounds = this.deps.isDshVisible() ? this.deps.getDshBounds() : null;
      if (record.visible && record.lastDshRect && dshBounds) {
        this.projectSlot(record, dshBounds);
      }
    }
  }

  private async documentAction(record: AuthorizedSlotRecord, action: ArtifactSurfaceSessionAction): Promise<boolean> {
    const descriptor = record.descriptor;
    if (descriptor.kind === TrustedRightSidebarKind.Word) {
      const command = action === ArtifactSurfaceSessionAction.Close && record.tab ? WordPanelSessionAction.Save : action;
      return this.deps.getWordPanel()?.runSessionAction(command, descriptor.filePath).catch(() => false) ?? false;
    }
    if (descriptor.kind === TrustedRightSidebarKind.Office || descriptor.kind === TrustedRightSidebarKind.Artifact) {
      return this.deps.getArtifactSurface?.()?.runSessionAction(record.slotToken, action, descriptor.filePath)
        .catch(() => false) ?? false;
    }
    return false;
  }

  async handleCloseConfirmRequest(req: RightSidebarCloseConfirmRequest): Promise<void> {
    const record = this.getValidSlot(req.slotToken, req.sessionId);
    const forceClose = () => this.deps.sendToDsh(RightSidebarSlotIpc.ForceCloseTab, {
      sessionId: req.sessionId, tabId: req.tabId, slotToken: req.slotToken,
    });
    if (!record) return forceClose();
    if (this.pendingCloseConfirms.has(record.slotToken)) return;
    const current = () => this.getValidSlot(req.slotToken, req.sessionId) === record;
    this.pendingCloseConfirms.add(record.slotToken);
    try {
      if (this.isRecordDirty(record)) {
        if (record.tab) {
          const held = await this.documentAction(record, ArtifactSurfaceSessionAction.Hold);
          if (!held || !current()) return;
        }
        this.hideSlotProjection(record, true);
        const decision = await this.deps.confirmUnsavedClose(record.descriptor.title);
        if (!current() || decision === 'cancel') return;
        if (decision === 'save' || record.tab) {
          const settled = await this.documentAction(record, decision === 'discard'
            ? ArtifactSurfaceSessionAction.Discard : ArtifactSurfaceSessionAction.Close);
          if (!settled || !current()) return;
        }
      }
      record.dirty = false;
      this.disposeSlot(record);
      forceClose();
    } finally {
      if (current()) {
        if (record.tab) await this.documentAction(record, ArtifactSurfaceSessionAction.Resume);
        const bounds = this.deps.isDshVisible() ? this.deps.getDshBounds() : null;
        if (current() && record.visible && record.lastDshRect && bounds) this.projectSlot(record, bounds);
      }
      this.pendingCloseConfirms.delete(record.slotToken);
    }
  }

  async handleGuideQuery(req: RightSidebarGuideQueryRequest): Promise<void> {
    const resolved = this.deps.resolveSession(req.sessionId);
    if (!resolved) {
      this.deps.sendToDsh(RightSidebarSlotIpc.GuideQueryResult, {
        requestId: req.requestId,
        sessionId: req.sessionId,
        items: [],
      } satisfies RightSidebarGuideQueryResponse);
      return;
    }

    const epoch = this.accountEpoch;
    const result = await this.deps.queryGuideItems?.(resolved.coworkSessionId, resolved.cwd, req.query)
      .catch(() => ({ items: [] as readonly GuideCandidateItem[] }));
    if (epoch !== this.accountEpoch) return;

    const items: RightSidebarGuideResultItem[] = [];
    for (const candidate of result?.items ?? []) {
      const itemToken = randomUUID();
      this.rememberGuideItem(itemToken, epoch, req.sessionId, candidate.target);
      items.push({
        itemToken,
        title: candidate.title,
        ...(candidate.subtitle ? { subtitle: candidate.subtitle } : {}),
        iconKind: candidate.iconKind,
        ...(candidate.isSearch ? { isSearch: true } : {}),
      });
    }

    this.deps.sendToDsh(RightSidebarSlotIpc.GuideQueryResult, {
      requestId: req.requestId,
      sessionId: req.sessionId,
      items,
      ...(result && 'isGitRepository' in result ? { isGitRepository: result.isGitRepository } : {}),
      ...(result && 'hasWorkingDirectory' in result ? { hasWorkingDirectory: result.hasWorkingDirectory } : {}),
    } satisfies RightSidebarGuideQueryResponse);
  }

  async handleGuideInvoke(req: RightSidebarGuideInvokeRequest): Promise<void> {
    const resolved = this.deps.resolveSession(req.sessionId);
    if (!resolved) return;

    if (req.action === RightSidebarGuideAction.OpenGuide) {
      const guide = this.desktopTabs.get(this.desktopKey(req.sessionId, TrustedRightSidebarKind.Guide));
      if (!req.tabId) return;
      if (!guide) {
        // A fast history restore can race the desktop's first tab sync.
        // Ask only the current owner to rebind. Never issue a token from
        // untrusted tab data or make a background task visible.
        if (this.deps.getMountedSessionId?.() === req.sessionId && this.deps.isDshVisible()) {
          this.emitFallbackAction({ coworkSessionId: resolved.coworkSessionId, action: req.action });
        }
        return;
      }
      if (guide.accountEpoch !== this.accountEpoch || guide.coworkSessionId !== resolved.coworkSessionId) return;
      // Each pane may have a guide. Reusing the template token would let a
      // hidden guide clear the visible guide's bounds in the other pane.
      const guides = [...this.slots.values()].filter(item => item !== guide && item.dshSessionId === req.sessionId
        && item.tab?.kind === TrustedRightSidebarKind.Guide);
      let instance = guides.find(item => item.tabId === req.tabId);
      if (!instance) {
        if (guides.length >= 2) {
          const inactive = guides.find(item => !item.visible);
          if (!inactive) return;
          this.disposeSlot(inactive);
        }
        instance = { ...guide, slotToken: randomUUID(), tabId: req.tabId };
        this.slots.set(instance.slotToken, instance);
      }
      this.sendDesktopSlot(instance, false);
      return;
    }
    const epoch = this.accountEpoch;
    if (req.action === RightSidebarGuideAction.CreateBlankDocument && req.blankKind) {
      if (resolved.cwd) {
        const lang = this.deps.getAppearance().language;
        const created = req.blankKind === BlankDocumentKind.Word && !this.deps.createBlankDocument
          ? await this.deps.createBlankWord?.(resolved.cwd, lang).catch((): null => null)
          : await this.deps.createBlankDocument?.(resolved.cwd, req.blankKind, lang).catch((): null => null);
        if (epoch !== this.accountEpoch) return;
        if (created) {
          if (!await this.openFileSlot(req.sessionId, created.filePath, {
            replaceTabId: req.tabId, autoFocus: true,
          }) && epoch === this.accountEpoch) {
            this.emitFallbackAction({
              coworkSessionId: resolved.coworkSessionId, action: RightSidebarGuideAction.OpenItem, filePath: created.filePath,
            });
          }
          return;
        }
      }
    }

    if (req.action === RightSidebarGuideAction.OpenFiles) {
      if (await this.openFilesSlot(req.sessionId, { replaceTabId: req.tabId })) return;
    }

    if (req.action === RightSidebarGuideAction.OpenAgentBrowser) {
      this.openAgentBrowserSlot(req.sessionId, { replaceTabId: req.tabId });
      return;
    }

    if (req.action === RightSidebarGuideAction.RevealWorkspace) {
      if (resolved.cwd) this.deps.revealPath?.(resolved.cwd);
      return;
    }

    if (req.action === RightSidebarGuideAction.OpenItem) {
      if (!req.itemToken) return;
      const entry = this.guideItems.get(req.itemToken);
      if (!entry || entry.accountEpoch !== this.accountEpoch || entry.dshSessionId !== req.sessionId) return;
      if (entry.target.kind === 'file') {
        if (await this.openFileSlot(req.sessionId, entry.target.filePath, { replaceTabId: req.tabId, autoFocus: true })) {
          return;
        }
        this.emitFallbackAction({
          coworkSessionId: resolved.coworkSessionId,
          action: RightSidebarGuideAction.OpenItem,
          filePath: entry.target.filePath,
        });
      } else {
        this.emitFallbackAction({
          coworkSessionId: resolved.coworkSessionId,
          action: RightSidebarGuideAction.OpenUrl,
          url: entry.target.url,
        });
      }
      return;
    }

    // Remaining actions (SideChat, LocalFilePicker, legacy Browser URL) route cleanly to main window.
    this.emitFallbackAction({
      coworkSessionId: resolved.coworkSessionId,
      action: req.action,
      ...(req.blankKind ? { blankKind: req.blankKind } : {}),
      ...(req.url ? { url: req.url } : {}),
    });
  }

  async handleAgentBrowserCommand(req: RightSidebarAgentBrowserCommandRequest): Promise<void> {
    const record = this.getValidSlot(req.slotToken, req.sessionId);
    if (!record || record.descriptor.kind !== TrustedRightSidebarKind.AgentBrowser) return;
    const host = this.deps.getAgentBrowser();
    if (!host) return;
    let nextState: AgentBrowserHostState;
    switch (req.command) {
      case RightSidebarAgentBrowserCommand.Back:
        nextState = host.goBack();
        break;
      case RightSidebarAgentBrowserCommand.Forward:
        nextState = host.goForward();
        break;
      case RightSidebarAgentBrowserCommand.Reload:
        nextState = host.reload();
        break;
      case RightSidebarAgentBrowserCommand.Navigate: {
        const normalized = req.url ? normalizeNavigableUrl(req.url) : null;
        if (!normalized) return;
        nextState = await host.navigate(normalized, record.coworkSessionId);
        break;
      }
      default:
        return;
    }
    this.publishAgentBrowserMeta(record, nextState);
  }

  private isSurfaceRecord(record: AuthorizedSlotRecord): boolean {
    return Boolean(record.tab && record.descriptor.kind !== TrustedRightSidebarKind.Word
      && record.descriptor.kind !== TrustedRightSidebarKind.AgentBrowser)
      || record.descriptor.kind === TrustedRightSidebarKind.Office
      || record.descriptor.kind === TrustedRightSidebarKind.Artifact
      || record.descriptor.kind === TrustedRightSidebarKind.Files;
  }

  private isRecordDirty(record: AuthorizedSlotRecord): boolean {
    if (record.tab) return record.dirty;
    if (record.descriptor.kind === TrustedRightSidebarKind.Word) {
      return record.dirty || (this.activeWordToken === record.slotToken && this.deps.isWordDirty());
    }
    if (record.descriptor.kind === TrustedRightSidebarKind.Office
      || record.descriptor.kind === TrustedRightSidebarKind.Artifact) {
      const cat = record.descriptor.editableCategory;
      return record.dirty || Boolean(cat && this.deps.getArtifactSurface?.()?.isActiveToken(record.slotToken)
        && this.deps.isSurfaceCategoryDirty?.(cat));
    }
    return false;
  }

  private getValidSlot(slotToken: string, dshSessionId: string): AuthorizedSlotRecord | null {
    const record = this.slots.get(slotToken);
    if (!record || record.accountEpoch !== this.accountEpoch || record.dshSessionId !== dshSessionId) return null;
    if (this.deps.resolveSession(dshSessionId)?.coworkSessionId !== record.coworkSessionId) return null;
    return record;
  }

  private rememberGuideItem(itemToken: string, accountEpoch: number, dshSessionId: string, target: GuideItemTarget): void {
    this.guideItems.set(itemToken, { accountEpoch, dshSessionId, target });
    if (this.guideItems.size > MAX_GUIDE_ITEM_CACHE) {
      const oldest = this.guideItems.keys().next().value;
      if (oldest) this.guideItems.delete(oldest);
    }
  }

  private emitFallbackAction(event: RightSidebarFallbackActionEvent): void {
    this.deps.sendToMainWindow(RightSidebarSlotIpc.FallbackAction, event);
  }

  private async ensureWordPresented(record: AuthorizedSlotRecord, autoFocus: boolean): Promise<void> {
    if (record.descriptor.kind !== TrustedRightSidebarKind.Word) return;
    const wordPanel = this.deps.getWordPanel();
    if (!wordPanel) return;
    const appearance = this.desktopTabs.get(this.desktopKey(record.dshSessionId, TrustedRightSidebarKind.Guide))
      ?.tab?.appearance ?? this.deps.getAppearance();
    const { filePath } = record.descriptor;
    const panel: WordPanelPresentation = {
      token: record.slotToken,
      filePath,
      language: appearance.language,
      theme: appearance.theme,
      dark: appearance.dark,
      autoFocus,
      actions: [
        WordPanelAction.Download,
        WordPanelAction.Refresh,
        WordPanelAction.Reveal,
        WordPanelAction.AddToChat,
        ...(record.tab ? [WordPanelAction.Dirty] : []),
        ...(record.tab?.body.callbacks.includes('onShare') ? [WordPanelAction.Share] : []),
        ...(record.tab?.body.callbacks.includes('onOpenFileListTab') ? [WordPanelAction.FileList] : []),
      ],
      fileListOpen: false,
    };
    const epoch = record.accountEpoch;
    try {
      this.activeWordToken = record.slotToken;
      await wordPanel.present(panel, {
        onSnapshot: dataUrl => {
          if (epoch !== this.accountEpoch || !this.slots.has(record.slotToken)) return;
          if (record.visible && record.lastDshRect && this.deps.isDshVisible()) return;
          this.deps.sendToDsh(RightSidebarSlotIpc.PushSnapshot, { slotToken: record.slotToken, dataUrl });
        },
        onAction: event => {
          if (epoch !== this.accountEpoch || !this.slots.has(record.slotToken)) return;
          if (event.action === WordPanelAction.Dirty && record.tab) {
            this.handleSurfaceAction(record, { ...event, action: ArtifactSurfaceAction.Dirty });
            return;
          }
          if (record.tab && (event.action === WordPanelAction.Share || event.action === WordPanelAction.FileList)) {
            const share = event.action === WordPanelAction.Share;
            const artifact = (record.tab.body.values.artifacts as Artifact[]).find(item => item.id === record.tab?.preview?.artifactId);
            if (share && !artifact) return;
            this.handleSurfaceAction(record, {
              token: record.slotToken, action: ArtifactSurfaceAction.Call, scope: SurfaceScope.Body,
              callback: share ? 'onShare' : 'onOpenFileListTab', args: share ? [artifact] : [],
            });
            return;
          }
          if (event.action === WordPanelAction.Failed) {
            this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
              slotToken: record.slotToken,
              failed: true,
            } satisfies RightSidebarSlotMetaPayload);
            return;
          }
          if (event.action === WordPanelAction.OpenExternal) {
            this.deps.openExternalPath?.(filePath);
            return;
          }
          if (event.action === WordPanelAction.Reveal) {
            this.deps.revealPath?.(filePath);
            return;
          }
          if (event.action === WordPanelAction.Refresh) {
            void wordPanel.runSessionAction(WordPanelSessionAction.Refresh, filePath).catch(() => false);
            return;
          }
          this.deps.onWordAction?.(record.coworkSessionId, filePath, event);
        },
      });
      record.presented = true;
    } catch {
      record.presented = false;
      this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
        slotToken: record.slotToken,
        failed: true,
      } satisfies RightSidebarSlotMetaPayload);
    }
  }

  private async ensureSurfacePresented(record: AuthorizedSlotRecord, autoFocus: boolean): Promise<void> {
    const surface = this.deps.getArtifactSurface?.();
    if (!surface) return;
    if (!this.isSurfaceRecord(record)) return;
    const appearance = this.desktopTabs.get(this.desktopKey(record.dshSessionId, TrustedRightSidebarKind.Guide))
      ?.tab?.appearance ?? this.deps.getAppearance();
    const resolved = this.deps.resolveSession(record.dshSessionId);
    const panel: ArtifactSurfacePresentation = record.tab
      ? {
          token: record.slotToken,
          sessionId: record.coworkSessionId,
          workingDirectory: resolved?.cwd,
          kind: record.descriptor.kind === TrustedRightSidebarKind.Files ? ArtifactSurfaceKind.Files : ArtifactSurfaceKind.Artifact,
          tab: record.tab,
          artifact: 'artifact' in record.descriptor ? record.descriptor.artifact : undefined,
          ...appearance, autoFocus,
        }
      : record.descriptor.kind === TrustedRightSidebarKind.Files
      ? {
          token: record.slotToken,
          sessionId: record.coworkSessionId,
          workingDirectory: record.descriptor.workingDirectory ?? resolved?.cwd,
          kind: ArtifactSurfaceKind.Files,
          language: appearance.language,
          theme: appearance.theme,
          dark: appearance.dark,
          autoFocus,
        }
      : {
          token: record.slotToken,
          sessionId: record.coworkSessionId,
          workingDirectory: resolved?.cwd,
          kind: ArtifactSurfaceKind.Artifact,
          artifact: (record.descriptor as Extract<SlotDescriptor, { artifact: Artifact }>).artifact,
          language: appearance.language,
          theme: appearance.theme,
          dark: appearance.dark,
          autoFocus,
        };
    const epoch = record.accountEpoch;
    try {
      await surface.present(panel, {
        onSnapshot: dataUrl => {
          if (epoch !== this.accountEpoch || !this.slots.has(record.slotToken)) return;
          if (record.visible && record.lastDshRect && this.deps.isDshVisible()) return;
          this.deps.sendToDsh(RightSidebarSlotIpc.PushSnapshot, { slotToken: record.slotToken, dataUrl });
        },
        onAction: event => {
          if (epoch !== this.accountEpoch || !this.slots.has(record.slotToken)) return;
          this.handleSurfaceAction(record, event);
        },
      });
      record.presented = true;
    } catch {
      // An obsolete prepare() can reject after recovery already reserved a
      // replacement. Do not cover that view with its predecessor's error.
      if (epoch !== this.accountEpoch || !this.slots.has(record.slotToken)
        || (record.lastRecoveryAt && surface.isActiveToken(record.slotToken))) return;
      record.presented = false;
      this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
        slotToken: record.slotToken,
        failed: true,
      } satisfies RightSidebarSlotMetaPayload);
    }
  }

  private handleSurfaceAction(record: AuthorizedSlotRecord, event: ArtifactSurfaceEvent): void {
    if (event.action === ArtifactSurfaceAction.Call && record.tab) {
      if (this.hasResumedEditor(record.slotToken) || (record.visible && record.dshSessionId === this.deps.getMountedSessionId?.())) {
        this.deps.onSurfaceAction?.(record.coworkSessionId, { ...event, tabId: record.tab.id });
      }
      return;
    }
    if (event.action === ArtifactSurfaceAction.Dirty && record.tab) {
      record.dirty = Boolean(event.dirty);
      this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, { slotToken: record.slotToken, dirty: record.dirty });
      return;
    }
    if (event.action === ArtifactSurfaceAction.Failed) {
      record.presented = false;
      if (this.hasResumedEditor(record.slotToken)) {
        this.resumedEditor = undefined;
        this.notifyTab(record, ArtifactSurfaceAction.Failed);
        return;
      }
      const now = Date.now();
      const bounds = this.deps.isDshVisible() ? this.deps.getDshBounds() : null;
      if (record.visible && record.lastDshRect && bounds && this.deps.getMountedSessionId?.() === record.dshSessionId
        && !this.deps.getArtifactSurface?.()?.isActiveToken(record.slotToken)
        && (!record.lastRecoveryAt || now - record.lastRecoveryAt > SURFACE_RESTART_WINDOW_MS)) {
        record.lastRecoveryAt = now;
        this.projectSlot(record, bounds);
        return;
      }
      this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
        slotToken: record.slotToken,
        failed: true,
      } satisfies RightSidebarSlotMetaPayload);
      return;
    }
    if (event.action === ArtifactSurfaceAction.OpenWorkspaceFile && event.filePath) {
      void this.openFileSlot(record.dshSessionId, event.filePath, { autoFocus: true });
      return;
    }
    if (event.action === ArtifactSurfaceAction.CreateBlankDocument && event.blankKind) {
      void this.handleGuideInvoke({
        sessionId: record.dshSessionId,
        action: RightSidebarGuideAction.CreateBlankDocument,
        blankKind: event.blankKind,
      });
      return;
    }
    if (event.action === ArtifactSurfaceAction.OpenLocalFilePicker) {
      this.emitFallbackAction({
        coworkSessionId: record.coworkSessionId,
        action: RightSidebarGuideAction.OpenLocalFile,
      });
      return;
    }
    if (event.action === ArtifactSurfaceAction.RevealWorkspace) {
      const resolved = this.deps.resolveSession(record.dshSessionId);
      if (resolved?.cwd) this.deps.revealPath?.(resolved.cwd);
      return;
    }
    if (event.action === ArtifactSurfaceAction.OpenExternal && event.filePath) {
      this.deps.openExternalPath?.(event.filePath);
      return;
    }
    if (event.action === ArtifactSurfaceAction.Reveal && event.filePath) {
      this.deps.revealPath?.(event.filePath);
      return;
    }
    if (event.action === ArtifactSurfaceAction.Refresh && record.tabId && record.occurrenceId) {
      void this.handleLifecycleReport({
        sessionId: record.dshSessionId,
        slotToken: record.slotToken,
        tabId: record.tabId,
        occurrenceId: record.occurrenceId,
        event: RightSidebarSlotLifecycleEvent.Refresh,
      });
      return;
    }
    this.deps.onSurfaceAction?.(record.coworkSessionId, event);
  }

  private projectSlot(record: AuthorizedSlotRecord, dshBounds: RightSidebarRect): void {
    if (!record.lastDshRect) return;
    const clamped = clampSlotRectToContainer(dshBounds, record.lastDshRect);
    if (!clamped) {
      this.hideSlotProjection(record, true);
      return;
    }

    if (record.descriptor.kind === TrustedRightSidebarKind.Word) {
      const wordPanel = this.deps.getWordPanel();
      if (!wordPanel) return;
      try {
        record.accessLease?.assertAllowed();
      } catch {
        this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
          slotToken: record.slotToken,
          expired: true,
        } satisfies RightSidebarSlotMetaPayload);
        return;
      }
      if (!wordPanel.isActiveToken(record.slotToken)) {
        void this.ensureWordPresented(record, false).then(() => {
          const latestBounds = this.deps.isDshVisible() ? this.deps.getDshBounds() : null;
          if (record.visible && record.lastDshRect && latestBounds && record.accountEpoch === this.accountEpoch) {
            const nextClamped = clampSlotRectToContainer(latestBounds, record.lastDshRect);
            if (nextClamped) wordPanel.setBounds(record.slotToken, nextClamped);
          }
        });
      } else {
        this.activeWordToken = record.slotToken;
        wordPanel.setBounds(record.slotToken, clamped);
      }
      this.deps.sendToDsh(RightSidebarSlotIpc.PushSnapshot, { slotToken: record.slotToken, dataUrl: null });
      return;
    }

    if (this.isSurfaceRecord(record)) {
      const surface = this.deps.getArtifactSurface?.();
      if (!surface) return;
      try {
        record.accessLease?.assertAllowed();
      } catch {
        this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
          slotToken: record.slotToken,
          expired: true,
        } satisfies RightSidebarSlotMetaPayload);
        return;
      }
      if (!surface.isActiveToken(record.slotToken)) {
        // present reserves the host synchronously. Reserve its bounds before
        // the next split pane arrives, even while the renderer is loading.
        void this.ensureSurfacePresented(record, false);
      }
      surface.setBounds(record.slotToken, clamped);
      this.deps.sendToDsh(RightSidebarSlotIpc.PushSnapshot, { slotToken: record.slotToken, dataUrl: null });
      return;
    }

    if (record.descriptor.kind === TrustedRightSidebarKind.AgentBrowser) {
      const host = this.deps.getAgentBrowser();
      if (!host) return;
      this.activeBrowserToken = record.slotToken;
      const state = host.setView({
        sessionId: record.coworkSessionId,
        visible: true,
        bounds: clamped,
      });
      this.publishAgentBrowserMeta(record, state);
      this.deps.sendToDsh(RightSidebarSlotIpc.PushSnapshot, { slotToken: record.slotToken, dataUrl: null });
    }
  }

  private hideSlotProjection(record: AuthorizedSlotRecord, captureSnapshot: boolean): void {
    if (record.descriptor.kind === TrustedRightSidebarKind.Word) {
      const wordPanel = this.deps.getWordPanel();
      if (wordPanel && wordPanel.isActiveToken(record.slotToken)) {
        wordPanel.setBounds(record.slotToken, null);
      }
      return;
    }

    if (this.isSurfaceRecord(record)) {
      const surface = this.deps.getArtifactSurface?.();
      if (surface && surface.isActiveToken(record.slotToken)) {
        surface.setBounds(record.slotToken, null);
      }
      return;
    }

    if (record.descriptor.kind === TrustedRightSidebarKind.AgentBrowser) {
      const host = this.deps.getAgentBrowser();
      if (!host || this.activeBrowserToken !== record.slotToken) return;
      const capturedEpoch = record.visibilityEpoch;
      const accountEpoch = this.accountEpoch;
      if (captureSnapshot) {
        void host.captureActiveViewSnapshot().then(dataUrl => {
          if (!dataUrl || accountEpoch !== this.accountEpoch || record.visibilityEpoch !== capturedEpoch) return;
          this.deps.sendToDsh(RightSidebarSlotIpc.PushSnapshot, { slotToken: record.slotToken, dataUrl });
        });
      }
      host.setView({ sessionId: record.coworkSessionId, visible: false });
    }
  }

  private disposeSlot(record: AuthorizedSlotRecord): void {
    if (this.resumedEditor === record.slotToken) this.resumedEditor = undefined;
    this.slots.delete(record.slotToken);
    if (record.tab) {
      const key = this.desktopKey(record.dshSessionId, record.tab.kind === TrustedRightSidebarKind.Guide
        ? record.tab.kind : record.tab.id, record.tab.fileKey);
      if (this.desktopTabs.get(key) === record) this.desktopTabs.delete(key);
      if (this.activeWordToken === record.slotToken) {
        this.deps.getWordPanel()?.hide(record.slotToken);
        this.activeWordToken = null;
      }
      if (this.isSurfaceRecord(record)) this.deps.getArtifactSurface?.()?.hide(record.slotToken);
      if (record.tab.kind === TrustedRightSidebarKind.AgentBrowser) {
        this.browserSlotBySession.delete(record.dshSessionId);
        if (this.activeBrowserToken === record.slotToken) {
          this.deps.getAgentBrowser()?.setView({ sessionId: record.coworkSessionId, visible: false });
          this.activeBrowserToken = null;
        }
      }
      if (record.tab.kind !== TrustedRightSidebarKind.Guide) this.notifyTab(record, ArtifactSurfaceAction.Closed);
      return;
    }
    if (record.descriptor.kind === TrustedRightSidebarKind.Word) {
      const key = `${record.dshSessionId}:${record.descriptor.filePath}`;
      if (this.fileSlotByKey.get(key) === record.slotToken) this.fileSlotByKey.delete(key);
      if (this.activeWordToken === record.slotToken) {
        this.deps.getWordPanel()?.hide(record.slotToken);
        this.activeWordToken = null;
      }
    } else if (record.descriptor.kind === TrustedRightSidebarKind.Office
      || record.descriptor.kind === TrustedRightSidebarKind.Artifact) {
      const key = `${record.dshSessionId}:${record.descriptor.filePath}`;
      if (this.fileSlotByKey.get(key) === record.slotToken) this.fileSlotByKey.delete(key);
      this.deps.getArtifactSurface?.()?.hide(record.slotToken);
    } else if (record.descriptor.kind === TrustedRightSidebarKind.Files) {
      if (this.filesSlotBySession.get(record.dshSessionId) === record.slotToken) {
        this.filesSlotBySession.delete(record.dshSessionId);
      }
      this.deps.getArtifactSurface?.()?.hide(record.slotToken);
    } else if (record.descriptor.kind === TrustedRightSidebarKind.AgentBrowser) {
      if (this.browserSlotBySession.get(record.dshSessionId) === record.slotToken) {
        this.browserSlotBySession.delete(record.dshSessionId);
      }
      if (this.activeBrowserToken === record.slotToken) {
        this.deps.getAgentBrowser()?.setView({ sessionId: record.coworkSessionId, visible: false });
        this.activeBrowserToken = null;
      }
    }
  }

  private publishAgentBrowserMeta(record: AuthorizedSlotRecord, state: AgentBrowserHostState): void {
    const selected = state.tabs.find(tab => tab.pageId === state.selectedPageId);
    this.deps.sendToDsh(RightSidebarSlotIpc.UpdateSlotMeta, {
      slotToken: record.slotToken,
      title: selected?.title || record.descriptor.title,
      browserUrl: selected?.url ?? '',
      browserLoading: Boolean(selected?.loading),
      browserCanGoBack: Boolean(selected?.canGoBack),
      browserCanGoForward: Boolean(selected?.canGoForward),
    } satisfies RightSidebarSlotMetaPayload);
  }
}
