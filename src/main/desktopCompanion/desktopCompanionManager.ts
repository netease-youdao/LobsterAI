import { randomUUID } from 'crypto';
import {
  type BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  type Rectangle,
  screen,
  type WebContents,
} from 'electron';
import fs from 'fs';
import path from 'path';

import {
  CompanionAnalyticsAction as AnalyticsAction, CompanionAnalyticsInteraction as Interaction,
  CompanionAnalyticsOutcome as AnalyticsOutcome, CompanionAnalyticsSource as AnalyticsSource,
  CompanionAnalyticsTool, normalizeCompanionAnalyticsEvent,
} from '../../shared/desktopCompanion/analytics';
import { categorizeCompanionApp, CompanionAppCategory } from '../../shared/desktopCompanion/appCategories';
import {
  CompanionCapability,
  CompanionPermission as CompanionPermissionValue,
  type CompanionQuickAnswerRequest,
  type CompanionSurfaceSize,
  DEFAULT_DESKTOP_COMPANION_PREFERENCES,
  type DesktopCompanionAttachment,
  type DesktopCompanionDraft,
  type DesktopCompanionDragEvent,
  DesktopCompanionDragPhase,
  type DesktopCompanionDropFile,
  DesktopCompanionDropSource,
  DesktopCompanionFileDragPhase,
  DesktopCompanionIpc,
  DesktopCompanionMainPage,
  DesktopCompanionPanelPlacement,
  type DesktopCompanionPreferences,
  type DesktopCompanionResult,
  type DesktopCompanionSelectionCommand,
  DesktopCompanionSize,
  type DesktopCompanionSnooze,
  DesktopCompanionSnoozeMode,
  type DesktopCompanionStageCommand,
  DesktopCompanionStageKind,
  DesktopCompanionStageSide,
  type DesktopCompanionState,
  DesktopCompanionStoreKey,
  DesktopCompanionSurface,
  DesktopCompanionTiming,
  EMPTY_DESKTOP_COMPANION_DRAFT,
} from '../../shared/desktopCompanion/constants';
import {
  activeFileActionCopyKeys,
  CompanionContextActionFileFilter,
  CompanionContextActionKind,
  CompanionContextClipboardKind,
  type DesktopCompanionContextActionRequest,
  type DesktopCompanionContextActionResult,
  type DesktopCompanionContextSnapshot,
  findCompanionContextAction,
  isCompanionContextActionId,
} from '../../shared/desktopCompanion/contextActions';
import {
  type CompanionFileKind,
  CompanionFileKind as FileKind,
  companionFileKindFromName,
  isCompanionDocumentKind,
} from '../../shared/desktopCompanion/fileKinds';
import {
  clampCompanionBounds,
  type CompanionComposerLayout,
  companionDragGrabOffset,
  type CompanionOrbPosition,
  type CompanionPoint,
  type CompanionRect,
  companionStageOpensLeft,
  createCompanionOrbPosition,
  normalizeCompanionOrbPosition,
  resolveCompanionBounds,
  resolveCompanionComposerLayout,
  resolveCompanionLoginLayout,
  snapCompanionOrbToEdge,
} from '../../shared/desktopCompanion/geometry';
import { isSpeechActive, LanguageTool } from '../../shared/desktopCompanion/languageTools';
import { canOpenCompanionLauncher, CompanionLauncherAction } from '../../shared/desktopCompanion/launcher';
import type { CompanionPortraitSummary } from '../../shared/desktopCompanion/portraits';
import type { CompanionTaskInfo } from '../../shared/desktopCompanion/results';
import { normalizeSelectionTaskContext } from '../../shared/desktopCompanion/selectionTaskContext';
import { normalizeCompanionToolbarOrder } from '../../shared/desktopCompanion/selectionToolbar';
import { COMPANION_SKINS, companionOrbSize, normalizeCompanionSkin } from '../../shared/desktopCompanion/skins';
import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';
import { t } from '../i18n';
import { CompanionAnalytics, type CompanionAnalyticsReporter } from './companionAnalytics';
import { copyCompanionText } from './companionClipboard';
import { CompanionContextInspector } from './companionContextInspector';
import { compactCharacterChoices, CompanionContextMenuController, type CompanionMenuEntry } from './companionContextMenu';
import { CompanionLauncherHover } from './companionLauncher';
import { CompanionLoginTracker, isCompanionLoginSource, normalizeCompanionLoginStart } from './companionLogin';
import { CompanionPermissionGuideController, type CompanionPermissionGuideServices } from './companionPermissionGuide';
import { CompanionResultsController } from './companionResults';
import {
  CompanionScreenPermissionError,
  CompanionScreenshotController,
  hasCompanionScreenPermission,
  requestCompanionScreenAccess,
} from './companionScreenshot';
import { CompanionSelectionController, type SelectionHookModule } from './companionSelection';
import { CompanionStageController } from './companionStage';
import {
  type CompanionWindowEnvironment,
  createCompanionWindow,
  dismissCompanionPanelOnBlur,
  onCompanionWindowReadyToShow,
} from './companionWindow';
import { CompanionFileDragMonitor, FileDragEvent, type FileDragMonitor, type FileDragStart } from './fileDragMonitor';
import { CompanionFileDragProximity } from './fileDragProximity';
import { CompanionForegroundMonitor, type ForegroundAppMonitor } from './foregroundAppMonitor';
import type { CompanionLanguageClient } from './languageToolClient';
import { CompanionLanguageToolsController } from './languageToolsController';
import { CompanionQuickAnswerService } from './quickAnswerService';
import { getCompanionSelectionApps } from './selectionApps';
import { readWindowsNative } from './windowsNative';

const MAX_SNOOZE_TIMER_MS = 24 * 60 * 60_000;
const MAX_DRAFT_ATTACHMENTS = 20;
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|webp|gif|bmp|heic)$/i;

interface CompanionStore {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
}

export interface DesktopCompanionServices {
  languageClient?: CompanionLanguageClient;
  beforeSpeech?: () => void;
  foreground?: ForegroundAppMonitor;
  fileDrag?: FileDragMonitor;
  quickAnswer?: CompanionQuickAnswerService;
  contextInspector?: CompanionContextInspector;
  loadSelectionHook?: () => SelectionHookModule | null;
  permissionGuide?: CompanionPermissionGuideServices;
  /** Lists LobsterAI in System Settings' Screen Recording list; macOS prompts the first time. */
  requestScreenAccess?: () => void;
}

interface DesktopCompanionOptions {
  enginePhase: OpenClawEnginePhase;
  authGateBlocked?: boolean;
  store: CompanionStore;
  preloadPath: string;
  rendererDirectory: string;
  devServerUrl?: string;
  getMainWindow(): BrowserWindow | null;
  hasPortrait?(id: string): boolean;
  listPortraits?(): CompanionPortraitSummary[];
  getTaskInfo(sessionId: string): CompanionTaskInfo | null;
  openMain(sessionId?: string | null): void;
  openSettings?(): void;
  /** Quit and reopen LobsterAI, e.g. so macOS applies a Screen Recording grant. */
  relaunch?(): void;
  onPreferencesChanged(): void;
  reportAnalytics?: CompanionAnalyticsReporter;
  getAnalyticsOwner?: () => string | null;
  services?: DesktopCompanionServices;
}

export function normalizeCompanionPreferences(value: unknown, hasPortrait?: (id: string) => boolean): DesktopCompanionPreferences {
  const stored = (value && typeof value === 'object' ? value : {}) as Partial<DesktopCompanionPreferences>;
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_DESKTOP_COMPANION_PREFERENCES.enabled,
    shortcut: typeof stored.shortcut === 'string' ? stored.shortcut : DEFAULT_DESKTOP_COMPANION_PREFERENCES.shortcut,
    skin: normalizeCompanionSkin(stored.skin, hasPortrait),
    selectionToolbar: stored.selectionToolbar !== false,
    contextHints: stored.contextHints !== false,
    selectionToolbarOrder: normalizeCompanionToolbarOrder(stored.selectionToolbarOrder),
    selectionExcludedApps: Array.isArray(stored.selectionExcludedApps)
      ? stored.selectionExcludedApps.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map(item => item.trim().slice(0, 200)).slice(0, 100)
      : [],
  };
}

export function normalizeCompanionDraft(value: unknown): DesktopCompanionDraft {
  const draft = value as Partial<DesktopCompanionDraft> | null;
  return {
    prompt: typeof draft?.prompt === 'string' ? draft.prompt.slice(0, 64_000) : EMPTY_DESKTOP_COMPANION_DRAFT.prompt,
    workingDirectory: typeof draft?.workingDirectory === 'string' ? draft.workingDirectory.slice(0, 4096) : '',
    selectionContext: normalizeSelectionTaskContext(draft?.selectionContext),
    attachments: Array.isArray(draft?.attachments) ? draft.attachments.filter(file => (
      file && typeof file.path === 'string' && typeof file.name === 'string'
      && file.path.length > 0 && file.path.length <= 4096
    )).slice(0, 20).map(file => ({
      path: file.path, name: file.name.slice(0, 255), isImage: file.isImage === true, isDirectory: file.isDirectory === true,
    })) : [],
  };
}

function normalizeSnooze(value: unknown, now: number): DesktopCompanionSnooze | null {
  const snooze = value as Partial<DesktopCompanionSnooze> | null;
  if (!snooze || typeof snooze.until !== 'number' || snooze.until <= now) return null;
  if (snooze.mode !== DesktopCompanionSnoozeMode.Hidden && snooze.mode !== DesktopCompanionSnoozeMode.Quiet) return null;
  return { mode: snooze.mode, until: snooze.until };
}

function endOfToday(now: number): number {
  const date = new Date(now);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

/** Lists dropped paths with their kinds; folders are recognised so they can be organised. */
function describeDraggedPaths(paths: string[]): DesktopCompanionDropFile[] {
  return paths.slice(0, 20).map(filePath => {
    const name = path.basename(filePath);
    let kind: CompanionFileKind = companionFileKindFromName(name);
    if (kind === FileKind.Other) {
      try { if (fs.statSync(filePath).isDirectory()) kind = FileKind.Folder; } catch { /* vanished mid-drag */ }
    }
    return { name, kind };
  });
}

export class DesktopCompanionManager {
  private enginePhase: OpenClawEnginePhase;
  private authGateBlocked: boolean;
  private pendingPanelSource: AnalyticsSource | null = null;
  private pendingMainPage: DesktopCompanionMainPage | null = null;
  private orb: BrowserWindow | null = null;
  private panel: BrowserWindow | null = null;
  private panelVisible = false;
  private panelShowRevision: number | null = null;
  private panelOpenRevision = 0;
  private panelJourneyId?: string;
  private orbPressVisible = false;
  private panelLoginVisible = false;
  /** Height of the composer card plus its shadow margin, as the panel last reported it. */
  private panelCardHeight: number = DesktopCompanionSize.PanelCompactHeight;
  private panelPlacement: DesktopCompanionPanelPlacement = DesktopCompanionPanelPlacement.Left;
  /** The display a panel opened without the orb stays on while it is open. */
  private panelWorkArea: Rectangle | null = null;
  private preferences: DesktopCompanionPreferences;
  private draft: DesktopCompanionDraft;
  private sessionId: string | null;
  private position: CompanionOrbPosition | undefined;
  /** The display currently hosting an open orb, kept in memory so undragged orbs stay on their display. */
  private activeOrbDisplayId: number | undefined;
  private snooze: DesktopCompanionSnooze | null;
  private revision = 0;
  private accountRevision = 0;
  private shortcutUnavailable = false;
  private registeredShortcut = '';
  private disposing = false;
  private capturing = false;
  /** The launcher's file dialog is open. */
  private choosingFiles = false;
  private fileDragActive = false;
  private draggedFiles: DesktopCompanionDropFile[] = [];
  private foregroundAppId: string | null = null;
  private foregroundPid: number | null = null;
  private contextSnapshot: DesktopCompanionContextSnapshot | null = null;
  private contextInspectSeq = 0;
  /** Where the pointer holds the orb during a drag, and where the drag last placed it. */
  private drag: { grab: CompanionPoint; placed: CompanionRect | null } | null = null;
  private draftSaveTimer: ReturnType<typeof setTimeout> | undefined;
  private snoozeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly env: CompanionWindowEnvironment;
  private readonly foreground: ForegroundAppMonitor;
  private readonly fileDrag: FileDragMonitor;
  private readonly dragProximity: CompanionFileDragProximity;
  private readonly quickAnswer: CompanionQuickAnswerService;
  private readonly stage: CompanionStageController;
  private readonly launcher: CompanionLauncherHover;
  private readonly contextInspector: CompanionContextInspector;
  private readonly selection: CompanionSelectionController;
  private readonly languageTools: CompanionLanguageToolsController;
  private readonly screenshot: CompanionScreenshotController;
  private readonly results: CompanionResultsController;
  private readonly permissionGuide: CompanionPermissionGuideController;
  private readonly contextMenu: CompanionContextMenuController;
  private readonly analytics: CompanionAnalytics;
  private readonly login: CompanionLoginTracker;

  constructor(private readonly options: DesktopCompanionOptions) {
    this.enginePhase = options.enginePhase;
    this.authGateBlocked = options.authGateBlocked === true;
    this.analytics = new CompanionAnalytics(options.reportAnalytics, options.getAnalyticsOwner);
    this.login = new CompanionLoginTracker(this.analytics);
    const { store } = options;
    this.preferences = normalizeCompanionPreferences(store.get(DesktopCompanionStoreKey.Preferences), options.hasPortrait);
    this.draft = normalizeCompanionDraft(store.get(DesktopCompanionStoreKey.Draft));
    const sessionId = store.get(DesktopCompanionStoreKey.Session);
    this.sessionId = typeof sessionId === 'string' ? sessionId : null;
    this.position = normalizeCompanionOrbPosition(store.get(DesktopCompanionStoreKey.Position));
    this.snooze = normalizeSnooze(store.get(DesktopCompanionStoreKey.Snooze), Date.now());
    this.env = {
      preloadPath: options.preloadPath,
      rendererDirectory: options.rendererDirectory,
      devServerUrl: options.devServerUrl,
      title: t('desktopCompanionTitle'),
    };
    const services = options.services ?? {};
    this.foreground = services.foreground ?? new CompanionForegroundMonitor();
    this.fileDrag = services.fileDrag ?? new CompanionFileDragMonitor();
    this.quickAnswer = services.quickAnswer ?? new CompanionQuickAnswerService();
    this.screenshot = new CompanionScreenshotController(this.env);
    this.contextMenu = new CompanionContextMenuController({
      createWindow: () => this.createWindow(DesktopCompanionSurface.Menu, true),
      anchor: () => this.orbBounds(),
      nativeOwner: () => (this.panelVisible ? this.panel : this.orb),
      focusedWindow: () => this.companionWindows().find(win => !!win && !win.isDestroyed() && win.isFocused()) ?? null,
      publish: () => this.publish(),
    });
    this.results = new CompanionResultsController({
      analytics: this.analytics,
      store,
      getTaskInfo: id => options.getTaskInfo(id),
      getOrbBounds: () => this.orbBounds(),
      createWindow: () => this.createWindow(DesktopCompanionSurface.Result, true),
      assertSender: id => this.assertSender(id),
      beforeOpen: () => { this.hidePanel(); this.stage.clear(); this.selection.hide(); },
      openMain: sessionId => this.options.openMain(sessionId),
      isCapturing: () => this.capturing,
      isContextMenuOpen: () => this.contextMenu.isOpen,
      publish: () => this.publish(),
    }, this.sessionId);
    this.stage = new CompanionStageController({
      analytics: this.analytics,
      getOrbBounds: () => this.orbBounds(),
      createWindow: (surface, focusable) => this.createWindow(surface, focusable),
      publish: () => this.publish(),
    }, {
      onDropAsk: attachments => this.openPanelWithAttachments(attachments),
      onDropStarted: id => this.followTask(id),
      onTaskOpen: id => this.openTask(id),
      onLauncherRun: action => this.runLauncherAction(action),
    });
    this.launcher = new CompanionLauncherHover({
      getCursor: () => screen.getCursorScreenPoint(),
      getOrbBounds: () => this.orbBounds(),
      getCardBounds: () => (this.isLauncherOpen() ? this.stage.browserWindow?.getBounds() ?? null : null),
      canOpen: () => this.canOpenLauncher(),
      isOpen: () => this.isLauncherOpen(),
      open: () => {
        this.refreshContextSnapshot(false);
        return this.stage.showLauncher();
      },
      close: () => {
        this.stage.closeLauncher();
        if (!this.panelVisible) this.clearContextSnapshot();
      },
    });
    this.dragProximity = new CompanionFileDragProximity({
      getCursor: () => screen.getCursorScreenPoint(),
      getOrbBounds: () => this.orbBounds(),
      onEnter: () => this.stage.showDrop(DesktopCompanionDropSource.Orb, this.draggedFiles),
      onLeave: () => this.stage.releaseDrop(DesktopCompanionDropSource.Orb),
    });
    this.contextInspector = services.contextInspector ?? new CompanionContextInspector();
    this.contextInspector.captureBaselineClipboard();
    this.selection = new CompanionSelectionController({
      analytics: this.analytics,
      preferences: () => this.preferences,
      // Selection tools use direct HTTP, not the agent gateway. A gateway restart
      // must not hide their answer card and cancel an otherwise healthy request.
      isAvailable: () => !this.authGateBlocked && this.preferences.enabled && !this.snooze && !this.capturing,
      isCapturing: () => this.capturing,
      createWindow: (surface, focusable) => this.createWindow(surface, focusable),
      setPreferences: patch => { this.setPreferences(patch, AnalyticsSource.Selection); },
      publish: () => this.publish(),
      openSettings: () => this.options.openSettings?.(),
      pointerKind: () => readWindowsNative(native => native.cursorKind()),
      foregroundApp: () => readWindowsNative(native => native.foregroundProcessName()),
    }, this.quickAnswer, services.loadSelectionHook);
    this.permissionGuide = new CompanionPermissionGuideController({
      // Key-capable on macOS, like the orb: pressing a window that cannot become key half-activates the app.
      createWindow: bounds => this.createWindow(DesktopCompanionSurface.PermissionGuide, process.platform === 'darwin', bounds),
      requestAccess: permission => {
        if (permission !== CompanionPermissionValue.ScreenRecording) return;
        this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.ContextMenu, interactionType: Interaction.Permission });
        (services.requestScreenAccess ?? requestCompanionScreenAccess)();
      },
      onGranted: permission => { if (permission === CompanionPermissionValue.Accessibility) this.selection.sync(); },
      relaunch: () => this.options.relaunch?.(),
    }, services.permissionGuide);

    this.languageTools = new CompanionLanguageToolsController({
      analytics: this.analytics,
      createWindow: () => this.createWindow(DesktopCompanionSurface.LanguageTools, true),
      getSelectionAnchor: () => this.selection.selectionAnchor,
      getSelectionToolbarBounds: () => this.selection.selectionToolbarBounds,
      assertSender: id => this.assertSender(id),
      publish: () => this.publish(),
      hideSelection: () => this.selection.hide(),
      abortFollowUp: id => this.quickAnswer.abortOwnedBy(id),
      isCapturing: () => this.selection.capturing,
      beforeSpeech: services.beforeSpeech,
    }, services.languageClient);

    this.foreground.on('change', this.onForegroundChange);
    this.fileDrag.on(FileDragEvent.Start, this.onGlobalDragStart);
    this.fileDrag.on(FileDragEvent.End, this.onGlobalDragEnd);
    this.registerIpc();
    screen.on('display-added', this.reposition);
    screen.on('display-removed', this.reposition);
    screen.on('display-metrics-changed', this.reposition);
    this.shortcutUnavailable = this.authGateBlocked ? false : !this.registerShortcut(this.preferences.shortcut);
    this.scheduleSnoozeWake();
    this.applyActivity();
  }

  setAuthGateBlocked(blocked: boolean): void {
    if (this.disposing || this.authGateBlocked === blocked) return;
    this.authGateBlocked = blocked;
    if (blocked) {
      this.pendingPanelSource = null;
      this.unregisterShortcut();
      this.hidePanel();
      this.languageTools.reset();
      this.clearTaskAnalytics();
      this.contextMenu.hide();
      this.permissionGuide.close();
      this.stage.clear();
      this.results.hide();
      this.applyActivity();
    } else {
      this.shortcutUnavailable = !this.registerShortcut(this.preferences.shortcut);
      this.applyActivity();
    }
    this.publish();
  }

  isComposerWebContents(webContents: WebContents): boolean {
    return !!this.panel && !this.panel.isDestroyed() && this.panel.webContents === webContents;
  }

  /** Runtime files being ready does not mean the gateway can accept a task yet. */
  setEnginePhase(phase: OpenClawEnginePhase): void {
    if (this.disposing || phase === this.enginePhase) return;
    const wasReady = this.isTaskReady();
    this.enginePhase = phase;
    if (wasReady === this.isTaskReady()) return;
    console.log('[DesktopCompanion] Task availability changed', { phase, ready: this.isTaskReady() });
    if (!this.isTaskReady()) this.hidePanel();
    this.applyActivity();
    if (this.isTaskReady() && this.pendingPanelSource) {
      const source = this.pendingPanelSource;
      this.pendingPanelSource = null;
      this.showPanel(source);
    }
    this.publish();
  }

  getState(): DesktopCompanionState {
    const category = this.foregroundAppId ? categorizeCompanionApp(this.foregroundAppId) : null;
    return {
      result: this.results.state,
      revision: this.revision,
      speechStatus: this.languageTools.speechStatus,
      preferences: {
        ...this.preferences,
        selectionExcludedApps: [...this.preferences.selectionExcludedApps],
        selectionToolbarOrder: [...this.preferences.selectionToolbarOrder],
      },
      panelVisible: this.panelVisible,
      panelOpenRevision: this.panelOpenRevision,
      sessionId: this.sessionId,
      draft: { ...this.draft, attachments: [...this.draft.attachments] },
      shortcutUnavailable: this.shortcutUnavailable,
      snooze: this.snooze ? { ...this.snooze } : null,
      stage: this.stage.stage,
      stageSide: this.stageSide(),
      panelPlacement: this.panelPlacement,
      contextMenu: this.contextMenu.state,
      fileDragActive: this.fileDragActive,
      foreground: this.foregroundAppId && category ? { appId: this.foregroundAppId, category } : null,
      context: this.preferences.contextHints ? this.contextSnapshot : null,
      capabilities: {
        selection: this.selection.capability,
        foregroundApp: this.foreground.capability,
        globalDrag: this.fileDrag.capability,
      },
    };
  }

  setPreferences(patch: Partial<DesktopCompanionPreferences>, source: AnalyticsSource = AnalyticsSource.Settings): DesktopCompanionResult {
    const next = { ...this.preferences };
    if (typeof patch?.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch?.shortcut === 'string') next.shortcut = patch.shortcut.trim().slice(0, 100);
    if (typeof patch?.skin === 'string') next.skin = normalizeCompanionSkin(patch.skin, this.options.hasPortrait);
    if (typeof patch?.selectionToolbar === 'boolean') next.selectionToolbar = patch.selectionToolbar;
    if (typeof patch?.contextHints === 'boolean') next.contextHints = patch.contextHints;
    if (Array.isArray(patch?.selectionToolbarOrder)) {
      next.selectionToolbarOrder = normalizeCompanionToolbarOrder(patch.selectionToolbarOrder);
    }
    if (Array.isArray(patch?.selectionExcludedApps)) {
      next.selectionExcludedApps = normalizeCompanionPreferences({ selectionExcludedApps: patch.selectionExcludedApps }).selectionExcludedApps;
    }
    const updatingShortcut = typeof patch?.shortcut === 'string';
    if (updatingShortcut && !this.authGateBlocked && !this.registerShortcut(next.shortcut)) {
      return { success: false, state: this.getState(), error: t('desktopCompanionShortcutConflict') };
    }
    if (updatingShortcut) this.shortcutUnavailable = false;
    const turningOn = next.enabled && !this.preferences.enabled;
    const exclusionsChanged = next.selectionExcludedApps.join('\n') !== this.preferences.selectionExcludedApps.join('\n');
    const previousOrbSize = this.orbSize();
    const previous = this.preferences;
    this.preferences = next;
    this.resizeOrb(previousOrbSize);
    if (!next.enabled) this.languageTools.reset();
    this.options.store.set(DesktopCompanionStoreKey.Preferences, next);
    if (turningOn && this.snooze) this.wake(false);
    if (!next.contextHints) this.clearContextSnapshot();
    this.applyActivity();
    if (exclusionsChanged) this.selection.updateExclusions();
    this.publish();
    this.options.onPreferencesChanged();
    this.analytics.preferences(previous, next, source);
    return { success: true, state: this.getState() };
  }

  private toggleOrb(fromPointer: boolean): void {
    // Activating the orb is the user's choice; the hover launcher does not also offer it.
    this.launcher.suppress();
    if (this.capturing || !this.isTaskReady()) return;
    this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.Orb, interactionType: Interaction.Click });
    const closeOnly = fromPointer && this.orbPressVisible;
    this.orbPressVisible = false;
    if (closeOnly || this.panelVisible || this.results.state.visible) {
      this.hidePanel();
      this.results.hide();
      return;
    }
    this.results.open();
    if (!this.results.state.visible) this.showPanel(AnalyticsSource.Orb);
  }

  togglePanel(source: AnalyticsSource = AnalyticsSource.Tray): void {
    if (this.capturing) return;
    if (this.authGateBlocked) {
      this.options.openMain(null);
      return;
    }
    if (this.pendingPanelSource) { this.pendingPanelSource = null; return; }
    if (this.panelVisible) this.hidePanel();
    else this.showPanel(source);
  }

  resetForAccountChange(preserveLoginRequest = false): void {
    const loginSource = preserveLoginRequest ? this.login.pendingSource : null;
    if (!loginSource) {
      this.login.clear();
      this.languageTools.dropLoginResume();
    }
    this.accountRevision += 1;
    this.quickAnswer.dispose();
    this.sessionId = null;
    this.draft = normalizeCompanionDraft(null);
    this.options.store.set(DesktopCompanionStoreKey.Session, null);
    this.flushDraft();
    this.pendingMainPage = null;
    this.pendingPanelSource = null;
    this.panelOpenRevision++;
    this.contextInspectSeq++;
    this.contextSnapshot = null;
    this.contextMenu.hide();
    this.panelVisible = false;
    this.panelShowRevision = null;
    this.panelLoginVisible = false;
    this.results.resetForAccountChange();
    this.panel?.destroy();
    this.panel = null;
    this.hideOrb();
    this.stage.resetForAccountChange();
    // Only an explicitly requested guest sign-in may keep its unanswered selection card.
    if (loginSource !== AnalyticsSource.Selection) this.selection.resetForAccountChange();
    this.resetLanguageTools();
    this.dragProximity.stop();
    this.fileDragActive = false;
    this.draggedFiles = [];
    this.applyActivity();
    this.publish();
  }

  resetLanguageTools(): void { this.languageTools.reset(); this.clearTaskAnalytics(); }
  stopSpeech(): void { this.languageTools.stopSpeech(); }

  /**
   * Call once a user login has switched the account in and its session reset has been sent.
   * A selection card kept open for the sign-in runs its request itself when it sees the new session.
   */
  handleLoginSucceeded(): void {
    // Runs inside the auth exchange: a companion failure must never turn a successful login into an error.
    try {
      if (this.login.succeed()) this.languageTools.resumeAfterLogin();
      else this.languageTools.dropLoginResume();
    } catch (error) {
      console.warn('[DesktopCompanion] Continuing a card after login failed:', error);
    }
  }

  clearTaskAnalytics(): void { this.analytics.clearTasks(); this.panelJourneyId = undefined; }

  captureTaskAnalytics(senderId: number): ReturnType<CompanionAnalytics['captureTask']> { return this.analytics.captureTask(senderId); }

  hidePanel(): void {
    this.pendingPanelSource = null;
    if (!this.panelVisible) return;
    this.panelVisible = false;
    this.panelShowRevision = null;
    this.panel?.hide();
    if (!this.isLauncherOpen()) this.clearContextSnapshot();
    this.flushDraft();
    this.publish();
  }

  snoozeFor(mode: DesktopCompanionSnoozeMode): void {
    const now = Date.now();
    this.snooze = { mode, until: mode === DesktopCompanionSnoozeMode.Hidden ? now + DesktopCompanionTiming.SnoozeHourMs : endOfToday(now) };
    this.options.store.set(DesktopCompanionStoreKey.Snooze, this.snooze);
    this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.ContextMenu,
      interactionType: Interaction.Pause, snoozeMode: mode });
    this.stage.clear();
    this.scheduleSnoozeWake();
    this.applyActivity();
    this.publish();
  }

  wake(apply = true): void {
    clearTimeout(this.snoozeTimer);
    this.snooze = null;
    this.options.store.set(DesktopCompanionStoreKey.Snooze, null);
    if (!apply) return;
    this.applyActivity();
    this.publish();
  }

  dispose(): void {
    this.disposing = true;
    this.screenshot.dispose();
    this.permissionGuide.dispose();
    this.flushDraft();
    if (this.registeredShortcut) globalShortcut.unregister(this.registeredShortcut);
    clearTimeout(this.snoozeTimer);
    screen.removeListener('display-added', this.reposition);
    screen.removeListener('display-removed', this.reposition);
    screen.removeListener('display-metrics-changed', this.reposition);
    for (const channel of [
      DesktopCompanionIpc.Drag, DesktopCompanionIpc.OrbFileDrag, DesktopCompanionIpc.ResizeSurface,
      DesktopCompanionIpc.TaskUpdated, DesktopCompanionIpc.PanelPassThrough, DesktopCompanionIpc.PanelLoginVisible,
      DesktopCompanionIpc.OrbHover, DesktopCompanionIpc.StagePassThrough,
    ]) ipcMain.removeAllListeners(channel);
    for (const channel of Object.values(DesktopCompanionIpc)) ipcMain.removeHandler(channel);
    this.foreground.removeListener('change', this.onForegroundChange);
    this.fileDrag.removeListener(FileDragEvent.Start, this.onGlobalDragStart);
    this.fileDrag.removeListener(FileDragEvent.End, this.onGlobalDragEnd);
    this.dragProximity.stop();
    this.foreground.stop();
    this.fileDrag.stop();
    this.launcher.reset();
    this.clearContextSnapshot();
    this.selection.dispose();
    this.stage.dispose();
    this.quickAnswer.dispose();
    this.languageTools.dispose();
    this.results.dispose();
    this.contextMenu.dispose();
    this.orb?.destroy();
    this.panel?.destroy();
    this.orb = null;
    this.panel = null;
  }

  private stageSide(): DesktopCompanionStageSide {
    const orb = this.orbBounds() ?? this.defaultOrbBounds();
    return companionStageOpensLeft(orb, screen.getDisplayMatching(orb).workArea)
      ? DesktopCompanionStageSide.Left
      : DesktopCompanionStageSide.Right;
  }

  // ── Activity ──────────────────────────────────────────────

  private isTaskReady(): boolean {
    return this.enginePhase === OpenClawEnginePhase.Running;
  }

  /** Present only when the gateway can accept tasks and the user enables it. */
  private isPresent(): boolean {
    return !this.authGateBlocked && this.isTaskReady() && this.preferences.enabled && !this.snooze;
  }

  /** Reconciles windows and system monitors with preferences and snooze. */
  private applyActivity(): void {
    if (this.disposing || this.capturing) return;
    const present = this.isPresent();
    if (present) this.showOrb();
    else this.hideOrb();
    this.selection.sync();
    if (present || this.selection.capability === CompanionCapability.Ready) this.foreground.start();
    else this.foreground.stop();
    if (present && !this.snooze) this.fileDrag.start();
    else {
      this.fileDrag.stop();
      this.dragProximity.stop();
      this.fileDragActive = false;
      this.draggedFiles = [];
      if (this.stage.stage.kind === DesktopCompanionStageKind.Drop) this.stage.clear();
    }
    if (!present || this.snooze) { this.stage.clear(); this.results.hide(); }
  }

  private scheduleSnoozeWake(): void {
    clearTimeout(this.snoozeTimer);
    if (!this.snooze) return;
    const delay = Math.max(0, Math.min(this.snooze.until - Date.now(), MAX_SNOOZE_TIMER_MS));
    this.snoozeTimer = setTimeout(() => {
      if (this.snooze && Date.now() >= this.snooze.until) this.wake();
      else this.scheduleSnoozeWake();
    }, delay + 500);
  }

  // ── Orb ───────────────────────────────────────────────────

  private createWindow(surface: DesktopCompanionSurface, focusable: boolean, bounds?: Rectangle): BrowserWindow {
    const anchor = bounds ?? this.orbBounds() ?? this.defaultOrbBounds();
    return createCompanionWindow(this.env, { surface, focusable, bounds: { ...anchor } });
  }

  private displayIdOf(display: Electron.Display): number | undefined {
    return typeof display.id === 'number' && Number.isFinite(display.id) ? display.id : undefined;
  }

  private findDisplayById(id: number | undefined): Electron.Display | undefined {
    if (id === undefined || typeof screen.getAllDisplays !== 'function') return undefined;
    return screen.getAllDisplays().find(display => this.displayIdOf(display) === id);
  }

  private resolveOrbDisplay(): Electron.Display {
    if (this.position) {
      return this.findDisplayById(this.position.displayId) ?? screen.getDisplayNearestPoint(this.position);
    }
    if (this.orb && !this.orb.isDestroyed()) {
      const active = this.findDisplayById(this.activeOrbDisplayId);
      if (active) return active;
    }
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  }

  private defaultOrbBounds(): Rectangle {
    return resolveCompanionBounds(this.position, this.resolveOrbDisplay().workArea, this.orbSize());
  }

  private orbSize(): { width: number; height: number } {
    return companionOrbSize(this.preferences.skin);
  }

  /** A skin with a different window size keeps a free orb centered and a docked orb flush against its edge. */
  private resizeOrb(previous: { width: number; height: number }): void {
    const size = this.orbSize();
    if (size.width === previous.width && size.height === previous.height) return;
    if (this.position) {
      if (this.position.edge) {
        if (this.position.yRatio === undefined) {
          this.savePosition({
            ...this.position,
            y: Math.round(this.position.y + (previous.height - size.height) / 2),
          });
        }
      } else {
        this.savePosition({
          ...this.position,
          x: Math.round(this.position.x + (previous.width - size.width) / 2),
          y: Math.round(this.position.y + (previous.height - size.height) / 2),
        });
      }
    }
    if (this.orb && !this.orb.isDestroyed()) this.reposition();
  }

  /** Where the orb sits, or null when it is not on screen. */
  private orbBounds(): Rectangle | null {
    if (!this.orb || this.orb.isDestroyed()) return null;
    if (this.drag?.placed) return this.drag.placed;
    return this.defaultOrbBounds();
  }

  private showOrb(): void {
    if (!this.orb || this.orb.isDestroyed()) {
      const display = this.resolveOrbDisplay();
      this.activeOrbDisplayId = this.displayIdOf(display);
      const bounds = resolveCompanionBounds(this.position, display.workArea, this.orbSize());
      // Electron's macOS panel only emulates a nonactivating panel: clicking a window
      // that cannot become key half-activates LobsterAI, so the quick panel loses key
      // focus at once and the main window can come forward. A key-capable orb takes
      // the click without activating the app, like the composer panel does.
      const win = this.createWindow(DesktopCompanionSurface.Mascot, process.platform === 'darwin', bounds);
      // A key orb receives the app menu's Close (Cmd+W); only dispose removes it.
      win.on('close', event => { if (!this.disposing) event.preventDefault(); });
      win.on('closed', () => {
        if (this.orb === win) {
          this.orb = null;
          this.activeOrbDisplayId = undefined;
        }
      });
      onCompanionWindowReadyToShow(win, () => {
        if (this.disposing || win.isDestroyed() || !this.isPresent()) return;
        if (process.platform === 'win32') {
          const target = this.orbBounds();
          const actual = win.getBounds();
          if (target && (actual.x !== target.x || actual.y !== target.y || actual.width !== target.width || actual.height !== target.height)) {
            win.setBounds(target);
          }
        }
        const wasVisible = win.isVisible();
        win.showInactive();
        if (!wasVisible) this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.System,
          interactionType: Interaction.Open, surface: DesktopCompanionSurface.Mascot, skin: this.preferences.skin });
      });
      this.orb = win;
    } else if (!this.orb.webContents.isLoadingMainFrame() && !this.orb.isVisible()) {
      this.orb.showInactive();
      this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.System,
        interactionType: Interaction.Open, surface: DesktopCompanionSurface.Mascot, skin: this.preferences.skin });
    }
  }

  private hideOrb(): void {
    this.launcher.reset();
    if (this.orb && !this.orb.isDestroyed()) this.orb.destroy();
    this.orb = null;
    this.activeOrbDisplayId = undefined;
  }

  private savePosition(position: CompanionOrbPosition): void {
    const normalized = normalizeCompanionOrbPosition(position);
    if (!normalized) return;
    this.position = normalized;
    this.options.store.set(DesktopCompanionStoreKey.Position, this.position);
  }

  private move(phase: DesktopCompanionDragPhase, grab?: unknown): void {
    if (!this.orb || this.orb.isDestroyed()) return;
    if (phase === DesktopCompanionDragPhase.Cancel) { this.drag = null; return; }
    const cursor = screen.getCursorScreenPoint();
    const size = this.orbSize();
    if (phase === DesktopCompanionDragPhase.Start) {
      // A press is a click or the start of a move; either way the hover launcher is no longer wanted.
      this.launcher.suppress();
      // Capture before blur can hide the surface, using main-process state even during rapid clicks.
      this.orbPressVisible = this.panelVisible || this.results.state.visible;
      // The cursor has often moved on by the time this message arrives. Measuring the drag
      // from here would leave the orb behind the pointer, so use where the press landed.
      const start = this.orbBounds() ?? this.orb.getBounds();
      this.drag = {
        grab: companionDragGrabOffset(grab, size) ?? { x: cursor.x - start.x, y: cursor.y - start.y },
        placed: null,
      };
      return;
    }
    if (!this.drag) return;
    const display = screen.getDisplayNearestPoint(cursor);
    const workArea = display.workArea;
    const moved = clampCompanionBounds({ ...size, x: cursor.x - this.drag.grab.x, y: cursor.y - this.drag.grab.y }, workArea);
    // Moving the window under a still cursor produces pointer events too. Moving again for
    // them would fight anything else that places the window, which shows as flicker.
    const placed = this.drag.placed;
    if (phase === DesktopCompanionDragPhase.Move && placed?.x === moved.x && placed.y === moved.y) return;
    // Follow the pointer freely; settle near the left or right edge only after release.
    const settled = phase === DesktopCompanionDragPhase.End ? snapCompanionOrbToEdge(moved, workArea) : moved;
    this.orb.setBounds(settled, settled.x !== moved.x);
    if (phase === DesktopCompanionDragPhase.End) {
      this.drag = null;
      this.activeOrbDisplayId = this.displayIdOf(display);
      this.savePosition(createCompanionOrbPosition(settled, workArea, this.activeOrbDisplayId));
      this.publish();
    } else {
      this.drag.placed = moved;
    }
    this.stage.reposition();
    this.positionPanel();
    this.results.reposition();
  }

  private reposition = (): void => {
    if (this.orb && !this.orb.isDestroyed()) {
      const display = this.resolveOrbDisplay();
      this.activeOrbDisplayId = this.displayIdOf(display);
      const bounds = resolveCompanionBounds(this.position, display.workArea, this.orbSize());
      this.orb.setBounds(bounds);
    }
    if (this.panelWorkArea && this.panel && !this.panel.isDestroyed()) {
      this.panelWorkArea = screen.getDisplayMatching(this.panel.getBounds()).workArea;
    }
    this.stage.reposition();
    this.positionPanel();
    this.results.reposition();
    this.publish();
  };

  // ── Panel ─────────────────────────────────────────────────

  private showPanel(source: AnalyticsSource = AnalyticsSource.System): void {
    if (this.authGateBlocked) return;
    if (!this.isTaskReady()) {
      this.pendingPanelSource = source;
      return;
    }
    const opening = !this.panelVisible || !this.panel || this.panel.isDestroyed();
    if (opening) this.panelJourneyId = randomUUID();
    this.results.hide();
    const stageKind = this.stage.stage.kind;
    if (stageKind === DesktopCompanionStageKind.Task || stageKind === DesktopCompanionStageKind.Launcher) this.stage.clear();
    if (!this.panelVisible) {
      this.analytics.report({ action: AnalyticsAction.Action, source, interactionType: Interaction.Open,
        surface: DesktopCompanionSurface.Panel, enabled: this.preferences.enabled, journeyId: this.panelJourneyId });
      // Without the orb, the panel opens on the display in use and stays there while it is open.
      this.panelWorkArea = this.orbBounds() ? null : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    }
    if (!this.panel || this.panel.isDestroyed()) {
      this.panelLoginVisible = false;
      const win = this.createWindow(DesktopCompanionSurface.Panel, true, this.panelLayout().bounds);
      // The orb's menu takes key focus on macOS, where a native menu would not; it hands focus back.
      dismissCompanionPanelOnBlur(win, () => this.hidePanel(), () => !this.contextMenu.isOpen);
      win.on('close', event => {
        if (this.disposing) return;
        event.preventDefault();
        this.hidePanel();
      });
      // A native hide notification can arrive after a rapid reopen.
      win.on('hide', () => { if (!win.isVisible() && this.panelShowRevision === null) this.hidePanel(); });
      win.on('closed', () => {
        if (this.panel !== win) return;
        this.panel = null;
        this.panelLoginVisible = false;
        this.panelShowRevision = null;
      });
      this.panel = win;
    }
    if (opening) {
      this.panelOpenRevision = this.revision + 1;
      this.panelShowRevision = this.panelOpenRevision;
    }
    this.panelVisible = true;
    this.refreshContextSnapshot(true);
    // Clicks go through the empty room above the card only while the pointer is there.
    this.panel.setIgnoreMouseEvents(false);
    this.positionPanel();
    // The renderer prepares each opening before showing the window. Showing here
    // would expose the previous frame before the new fade-in starts.
    if (this.panel.isVisible()) this.panel.focus();
    this.publish();
  }

  private panelLayout(): CompanionComposerLayout {
    // Opens like the hint bubbles, beside the character. A shortcut pressed while the orb
    // is off or hidden has nothing to point at, so the card opens a little below mid-screen.
    const orb = this.orbBounds();
    const workArea = orb
      ? screen.getDisplayMatching(orb).workArea
      : this.panelWorkArea ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    if (this.panelLoginVisible) {
      return resolveCompanionLoginLayout(orb, workArea);
    }
    const card = { width: DesktopCompanionSize.Composer.width + DesktopCompanionSize.SurfacePad * 2, height: this.panelCardHeight };
    const room = { above: DesktopCompanionSize.ComposerMenuRoom, side: DesktopCompanionSize.ComposerSideRoom };
    return resolveCompanionComposerLayout(orb, card, room, workArea);
  }

  /** The panel reports its card size as the prompt grows. */
  private setPanelContentSize(size: CompanionSurfaceSize): void {
    const pad = DesktopCompanionSize.SurfacePad;
    const height = Math.max(pad * 4, Math.min(Math.ceil(size.height), DesktopCompanionSize.Composer.maxHeight + pad * 2));
    if (height === this.panelCardHeight) return;
    this.panelCardHeight = height;
    this.positionPanel();
  }

  /** Follow the task and show compact activity beside the pet. */
  private followTask(sessionId: string): void {
    this.results.record(sessionId);
    this.selectSession(sessionId);
    this.showTaskActivity();
  }

  markSessionViewed(sessionId: string): void { this.results.markSessionViewed(sessionId); }

  private showTaskActivity(): void {
    if (!this.isPresent() || this.snooze || this.capturing || this.panelVisible || this.stage.stage.kind === DesktopCompanionStageKind.Drop
      || this.selection.browserWindow?.isVisible() || this.languageTools.browserWindow?.isVisible()) return;
    this.results.notify();
  }

  /** The status strip opens the corresponding task in the main window. */
  private openTask(sessionId: string): void {
    this.results.open(sessionId);
  }

  private positionPanel(): void {
    if (!this.panel || this.panel.isDestroyed()) return;
    const { bounds, placement } = this.panelLayout();
    this.panel.setBounds(bounds);
    if (placement === this.panelPlacement) return;
    // The card moves to the other side of its window, and its corner points the other way.
    this.panelPlacement = placement;
    this.publish();
  }

  private openPanelWithAttachments(
    attachments: DesktopCompanionAttachment[],
    source: AnalyticsSource = AnalyticsSource.FileDrop,
    prompt?: string,
  ): void {
    const files = [...new Map([...this.draft.attachments, ...attachments].map(file => [file.path, file])).values()].slice(0, MAX_DRAFT_ATTACHMENTS);
    const nextPrompt = prompt && !this.draft.prompt.trim() ? prompt : this.draft.prompt;
    this.setDraft({ ...this.draft, attachments: files, prompt: nextPrompt });
    this.showPanel(source);
  }

  // ── On-demand foreground context ──────────────────────────

  private clearContextSnapshot(): void {
    this.contextInspectSeq += 1;
    this.contextSnapshot = null;
  }

  private refreshContextSnapshot(includeClipboard: boolean): void {
    const seq = ++this.contextInspectSeq;
    if (!this.preferences.contextHints) {
      this.contextSnapshot = null;
      return;
    }
    const category = this.foregroundAppId ? categorizeCompanionApp(this.foregroundAppId) : null;
    const foreground = this.foregroundAppId && category
      ? { appId: this.foregroundAppId, category, pid: this.foregroundPid }
      : null;
    this.contextSnapshot = this.contextInspector.inspectSync(foreground, includeClipboard);
    if (!foreground) return;
    void this.contextInspector.resolveActiveFile(foreground).then(activeFile => {
      if (this.disposing || seq !== this.contextInspectSeq || !this.preferences.contextHints) return;
      if (!this.panelVisible && !this.isLauncherOpen()) return;
      if (!activeFile) return;
      this.contextSnapshot = {
        ...(this.contextSnapshot ?? { capturedAt: Date.now(), appId: foreground.appId, category: foreground.category }),
        activeFile,
      };
      this.publish();
    });
  }

  private async runContextAction(raw: unknown): Promise<DesktopCompanionContextActionResult> {
    const request = raw as Partial<DesktopCompanionContextActionRequest> | null;
    if (!request || !isCompanionContextActionId(request.actionId)) {
      return { success: false, error: t('desktopCompanionContextUnavailable') };
    }
    const category = this.foregroundAppId ? categorizeCompanionApp(this.foregroundAppId) : null;
    const action = findCompanionContextAction(request.actionId, this.contextSnapshot, category);
    if (!action) return { success: false, error: t('desktopCompanionContextUnavailable') };
    this.analytics.report({
      action: AnalyticsAction.Action,
      source: AnalyticsSource.Panel,
      interactionType: Interaction.ContextAction,
      ...(category ? { topic: category } : {}),
    });
    const prompt = action.promptKey ? t(action.promptKey) : '';
    switch (action.kind) {
      case CompanionContextActionKind.Template:
        return { success: true, prompt };
      case CompanionContextActionKind.ActiveFile: {
        const active = this.contextSnapshot?.activeFile;
        const verified = active ? this.contextInspector.validateLocalFile(active.path) : null;
        if (!verified) {
          if (this.contextSnapshot) {
            this.contextSnapshot = { ...this.contextSnapshot, activeFile: undefined };
            this.publish();
          }
          return { success: false, error: t('desktopCompanionContextUnavailable') };
        }
        return {
          success: true,
          prompt,
          attachments: [{
            path: verified.path,
            name: verified.name,
            isImage: verified.isImage,
            isDirectory: verified.isDirectory,
          }],
        };
      }
      case CompanionContextActionKind.Clipboard: {
        if (action.clipboardKind === CompanionContextClipboardKind.Image) {
          const result = await this.contextInspector.materializeClipboardImage(action.clipboardFingerprint);
          this.clearSnapshotClipboard(action.clipboardFingerprint);
          if (!result) return { success: false, error: t('desktopCompanionContextUnavailable') };
          return { success: true, attachments: [result.attachment] };
        }
        const result = this.contextInspector.materializeClipboardText(action.clipboardFingerprint);
        this.clearSnapshotClipboard(action.clipboardFingerprint);
        if (!result) return { success: false, error: t('desktopCompanionContextUnavailable') };
        return { success: true, prompt, pastedText: result.text };
      }
      case CompanionContextActionKind.Screenshot:
        void this.askScreenshot(AnalyticsSource.Panel, prompt || undefined);
        return { success: true };
      case CompanionContextActionKind.PickFiles:
        void this.chooseFiles(AnalyticsSource.Panel, {
          prompt: prompt || undefined,
          fileFilter: action.fileFilter,
          allowDirectory: action.allowDirectory,
          restorePanelOnCancel: true,
        });
        return { success: true };
      default:
        return { success: false, error: t('desktopCompanionContextUnavailable') };
    }
  }

  private clearSnapshotClipboard(fingerprint?: string): void {
    if (!this.contextSnapshot?.clipboard) return;
    if (fingerprint && this.contextSnapshot.clipboard.fingerprint !== fingerprint) return;
    this.contextSnapshot = { ...this.contextSnapshot, clipboard: undefined };
    this.publish();
  }

  private dismissContextClipboard(fingerprint: unknown): void {
    if (typeof fingerprint !== 'string' || !fingerprint) return;
    this.contextInspector.dismissClipboard(fingerprint);
    this.clearSnapshotClipboard(fingerprint);
    const category = this.foregroundAppId ? categorizeCompanionApp(this.foregroundAppId) : null;
    this.analytics.report({
      action: AnalyticsAction.Action,
      source: AnalyticsSource.Panel,
      interactionType: Interaction.ContextDismiss,
      ...(category ? { topic: category } : {}),
    });
  }

  // ── Hover launcher ────────────────────────────────────────

  private isLauncherOpen(): boolean {
    return this.stage.stage.kind === DesktopCompanionStageKind.Launcher;
  }

  private canOpenLauncher(): boolean {
    return canOpenCompanionLauncher({
      orbVisible: this.isPresent() && !!this.orb && !this.orb.isDestroyed() && this.orb.isVisible(),
      panelVisible: this.panelVisible,
      resultsVisible: this.results.state.visible,
      stageBusy: this.stage.stage.kind !== DesktopCompanionStageKind.None,
      fileDragActive: this.fileDragActive,
      orbDragging: this.drag !== null,
      contextMenuOpen: this.contextMenu.isOpen,
      capturing: this.capturing,
    });
  }

  /** The stage has already closed the launcher; each entry opens what it names. */
  private runLauncherAction(action: CompanionLauncherAction): void {
    switch (action) {
      case CompanionLauncherAction.ContextFile: {
        const category = this.foregroundAppId ? categorizeCompanionApp(this.foregroundAppId) : null;
        this.analytics.report({
          action: AnalyticsAction.Action,
          source: AnalyticsSource.Launcher,
          interactionType: Interaction.ContextAction,
          ...(category ? { topic: category } : {}),
        });
        const active = this.contextSnapshot?.activeFile;
        const verified = active ? this.contextInspector.validateLocalFile(active.path) : null;
        if (verified) {
          const prompt = t(activeFileActionCopyKeys(verified).promptKey);
          this.openPanelWithAttachments([{
            path: verified.path,
            name: verified.name,
            isImage: verified.isImage,
            isDirectory: verified.isDirectory,
          }], AnalyticsSource.Launcher, prompt);
        } else {
          this.showPanel(AnalyticsSource.Launcher);
        }
        return;
      }
      case CompanionLauncherAction.Ask:
        this.showPanel(AnalyticsSource.Launcher);
        return;
      case CompanionLauncherAction.Screenshot:
        void this.askScreenshot(AnalyticsSource.Launcher);
        return;
      case CompanionLauncherAction.Files:
        void this.chooseFiles(AnalyticsSource.Launcher);
        return;
      case CompanionLauncherAction.OpenApp:
        this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.Launcher, interactionType: Interaction.OpenMain, hasSession: !!this.sessionId });
        this.hidePanel();
        this.options.openMain(this.sessionId);
        return;
      default:
    }
  }

  /** Picks files to hand to the quick panel, where the user says what to do with them. */
  private async chooseFiles(
    source: AnalyticsSource = AnalyticsSource.Launcher,
    options?: {
      prompt?: string;
      fileFilter?: CompanionContextActionFileFilter;
      allowDirectory?: boolean;
      restorePanelOnCancel?: boolean;
    },
  ): Promise<void> {
    if (this.choosingFiles || this.capturing || this.disposing) return;
    if (this.draft.attachments.length >= MAX_DRAFT_ATTACHMENTS) {
      await dialog.showMessageBox({ type: 'info', message: t('desktopCompanionLauncherFilesFull') });
      return;
    }
    const accountRevision = this.accountRevision;
    this.choosingFiles = true;
    let paths: string[] = [];
    let failed = false;
    try {
      const filters = this.fileDialogFilters(options?.fileFilter);
      const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = options?.allowDirectory
        ? (process.platform === 'darwin' ? ['openFile', 'openDirectory', 'multiSelections'] : ['openDirectory'])
        : ['openFile', 'multiSelections'];
      const dialogOptions: Electron.OpenDialogOptions = {
        title: t(options?.allowDirectory ? 'desktopCompanionContextPickFolderTitle' : 'desktopCompanionLauncherFilesTitle'),
        properties,
        ...(filters ? { filters } : {}),
      };
      const result = await dialog.showOpenDialog(dialogOptions);
      if (!result.canceled) paths = result.filePaths;
    } catch (error) {
      failed = true;
      console.error('[DesktopCompanion] Choosing files failed', error);
    } finally {
      this.choosingFiles = false;
    }
    if (this.disposing || accountRevision !== this.accountRevision) return;
    const attachments = paths.slice(0, MAX_DRAFT_ATTACHMENTS).map(filePath => {
      let isDirectory = false;
      try { isDirectory = fs.statSync(filePath).isDirectory(); } catch { /* treat as regular file */ }
      return {
        path: filePath,
        name: path.basename(filePath),
        isImage: !isDirectory && IMAGE_FILE_PATTERN.test(filePath),
        isDirectory,
      };
    });
    this.analytics.report({ action: AnalyticsAction.Action, source, interactionType: Interaction.AttachFiles,
      outcome: failed ? AnalyticsOutcome.Failed : attachments.length ? AnalyticsOutcome.Success : AnalyticsOutcome.Cancelled,
      attachmentCount: attachments.length });
    if (attachments.length && !this.disposing) this.openPanelWithAttachments(attachments, source, options?.prompt);
    else if (options?.restorePanelOnCancel && !this.disposing) this.showPanel(source);
  }

  private fileDialogFilters(filter?: CompanionContextActionFileFilter): Electron.FileFilter[] | undefined {
    switch (filter) {
      case CompanionContextActionFileFilter.Spreadsheet:
        return [{ name: 'Spreadsheets', extensions: ['xlsx', 'xls', 'xlsm', 'csv', 'tsv', 'numbers', 'et', 'ods'] }];
      case CompanionContextActionFileFilter.Document:
        return [{ name: 'Documents', extensions: ['doc', 'docx', 'wps', 'pages', 'rtf', 'odt', 'txt', 'md', 'pdf'] }];
      case CompanionContextActionFileFilter.Pdf:
        return [{ name: 'PDF', extensions: ['pdf'] }];
      case CompanionContextActionFileFilter.Presentation:
        return [{ name: 'Presentations', extensions: ['ppt', 'pptx', 'key', 'dps', 'odp'] }];
      default:
        return undefined;
    }
  }

  private async askScreenshot(source: AnalyticsSource = AnalyticsSource.ContextMenu, prompt?: string): Promise<void> {
    if (this.capturing || this.disposing) return;
    if (this.draft.attachments.length >= MAX_DRAFT_ATTACHMENTS) {
      await dialog.showMessageBox({ type: 'info', message: t('desktopCompanionScreenshotFull') });
      return;
    }
    // Without it macOS hands back only the wallpaper, or no screens at all.
    if (!hasCompanionScreenPermission()) {
      this.permissionGuide.explain(CompanionPermissionValue.ScreenRecording);
      return;
    }
    const finish = this.analytics.tool({ source, tool: CompanionAnalyticsTool.Screenshot });
    this.capturing = true;
    const accountRevision = this.accountRevision;
    const restorePanel = this.panelVisible;
    this.hidePanel();
    this.stage.clear();
    this.fileDrag.stop();
    this.dragProximity.stop();
    this.selection.sync();
    let attachment: DesktopCompanionAttachment | null = null;
    let failed = false;
    let permissionMissing = false;
    try {
      attachment = await this.screenshot.capture(this.companionWindows());
    } catch (error) {
      failed = true;
      permissionMissing = error instanceof CompanionScreenPermissionError;
      if (permissionMissing) console.warn('[DesktopCompanion] Screenshot needs Screen Recording permission');
      else console.error('[DesktopCompanion] Screenshot failed', error);
    } finally {
      const currentAccount = accountRevision === this.accountRevision;
      finish(!currentAccount ? AnalyticsOutcome.Cancelled : failed ? AnalyticsOutcome.Failed : attachment ? AnalyticsOutcome.Success : AnalyticsOutcome.Cancelled);
      this.capturing = false;
      if (!this.disposing) {
        this.applyActivity();
        if (currentAccount && attachment) this.openPanelWithAttachments([attachment], source, prompt);
        else if (currentAccount && restorePanel) this.showPanel();
      }
    }
    if (failed && !this.disposing && accountRevision === this.accountRevision) {
      if (permissionMissing) this.permissionGuide.explain(CompanionPermissionValue.ScreenRecording);
      else await dialog.showMessageBox({ type: 'error', message: t('desktopCompanionScreenshotFailed') });
    }
  }

  private setDraft(value: unknown): void {
    this.draft = normalizeCompanionDraft(value);
    clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = setTimeout(() => this.flushDraft(), 300);
    this.publish();
  }

  private selectSession(value: unknown): void {
    this.sessionId = typeof value === 'string' ? value.slice(0, 200) : null;
    this.options.store.set(DesktopCompanionStoreKey.Session, this.sessionId);
    this.publish();
  }

  private flushDraft(): void {
    clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = undefined;
    this.options.store.set(DesktopCompanionStoreKey.Draft, this.draft);
  }

  // ── Stage & monitors ──────────────────────────────────────

  private onForegroundChange = (appId: string): void => {
    this.permissionGuide.onForegroundChange(appId);
    // Clicking a companion surface can activate LobsterAI itself. That must not
    // dismiss the toolbar mid-click or forget which app the user came from.
    const category = categorizeCompanionApp(appId);
    if (category === CompanionAppCategory.Self) return;
    const previous = this.foregroundAppId ? categorizeCompanionApp(this.foregroundAppId) : null;
    if (previous === CompanionAppCategory.Password && category !== CompanionAppCategory.Password) {
      this.contextInspector.suppressCurrentClipboard();
    }
    this.foregroundAppId = appId;
    this.foregroundPid = this.foreground.currentPid ?? null;
    this.selection.onForegroundChange(appId);
    if (previous !== category) this.publish();
  };

  private onGlobalDragStart = (event: FileDragStart): void => {
    if (!this.isPresent() || this.snooze || this.capturing) return;
    const files = describeDraggedPaths(event.paths);
    // macOS tells us what is being dragged; ignore apps, archives and other non-documents.
    if (files.length && !files.some(file => isCompanionDocumentKind(file.kind) || file.kind === FileKind.Folder)) return;
    this.fileDragActive = true;
    // Keep file metadata for an intentional hover; ordinary desktop drags stay quiet.
    this.draggedFiles = files;
    this.dragProximity.start();
    this.publish();
  };

  private onGlobalDragEnd = (): void => {
    if (!this.fileDragActive) return;
    this.fileDragActive = false;
    this.draggedFiles = [];
    this.dragProximity.stop();
    this.stage.releaseDrop();
    this.publish();
  };

  private onOrbFileDrag(phase: DesktopCompanionFileDragPhase, kinds: CompanionFileKind[]): void {
    if (!this.isPresent() || this.snooze || this.capturing) return;
    if (phase === DesktopCompanionFileDragPhase.Enter) {
      const known = Array.isArray(kinds) ? kinds.filter(kind => Object.values(FileKind).includes(kind)).slice(0, 8) : [];
      this.stage.showDrop(DesktopCompanionDropSource.Orb, this.draggedFiles, known);
    } else if (phase === DesktopCompanionFileDragPhase.Leave) {
      if (!this.dragProximity.isActive) this.stage.releaseDrop(DesktopCompanionDropSource.Orb);
    } else {
      this.stage.clear();
    }
  }

  // ── Shortcut, menu, IPC ───────────────────────────────────

  private registerShortcut(shortcut: string): boolean {
    if (this.authGateBlocked) return true;
    if (shortcut === this.registeredShortcut) return true;
    if (shortcut && !/(?:^|\+)(?:CommandOrControl|Command|Cmd|Control|Ctrl|Alt|Option)\+/i.test(shortcut)) return false;
    try {
      if (shortcut && !globalShortcut.register(shortcut, () => this.togglePanel(AnalyticsSource.Shortcut))) return false;
    } catch {
      return false;
    }
    if (this.registeredShortcut) globalShortcut.unregister(this.registeredShortcut);
    this.registeredShortcut = shortcut;
    return true;
  }

  private unregisterShortcut(): void {
    if (!this.registeredShortcut) return;
    try {
      globalShortcut.unregister(this.registeredShortcut);
    } catch {
      // Ignore unregister errors when shortcut was already released.
    }
    this.registeredShortcut = '';
  }

  private companionWindows(): Array<BrowserWindow | null> {
    return [this.orb, this.panel, this.stage.browserWindow, this.selection.browserWindow, this.languageTools.browserWindow, this.results.browserWindow,
      this.permissionGuide.browserWindow, this.contextMenu.browserWindow];
  }

  private publish(): void {
    this.revision += 1;
    const state = this.getState();
    for (const win of [this.options.getMainWindow(), ...this.companionWindows()]) {
      if (win && !win.isDestroyed()) win.webContents.send(DesktopCompanionIpc.Changed, state);
    }
  }

  private assertSender(senderId: number): void {
    const allowed = [this.options.getMainWindow()?.webContents.id, this.orb?.webContents.id, this.panel?.webContents.id,
      this.stage.webContentsId, this.selection.webContentsId, this.languageTools.webContentsId, this.results.webContentsId,
      this.permissionGuide.webContentsId, this.contextMenu.webContentsId];
    if (!allowed.some(id => id !== undefined && id !== null && id === senderId)) throw new Error('Unknown desktop companion IPC sender');
  }

  /**
   * The orb's menu holds what changes the companion itself. What the companion
   * can do for the user is in the hover launcher; only playback that is already
   * running keeps a way back to its card here.
   */
  private showContextMenu(): void {
    this.launcher.suppress();
    this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.Orb, interactionType: Interaction.ContextMenu });
    const portraits = this.options.listPortraits?.() ?? [];
    const officialEntries = COMPANION_SKINS.map(skin => ({
      label: t(skin.nameKey), checked: this.preferences.skin === skin.id,
      click: () => this.setPreferences({ skin: skin.id }, AnalyticsSource.ContextMenu),
    }));
    const customEntries: CompanionMenuEntry[] = portraits.map(({ id, name }) => ({
      label: name, checked: this.preferences.skin === id,
      click: () => this.setPreferences({ skin: id }, AnalyticsSource.ContextMenu),
    }));
    if (customEntries.length === 0 && this.options.openSettings) {
      customEntries.push({ label: t('desktopCompanionPortraitOpenSettings'), click: () => this.options.openSettings?.() });
    }
    const entries: CompanionMenuEntry[] = [
      ...(isSpeechActive(this.languageTools.speechStatus)
        ? [{ label: t('desktopToolsPlayback'), click: () => this.languageTools.open({ tool: LanguageTool.Tts }) }, { type: 'separator' as const }]
        : []),
      {
        label: t('desktopCompanionChangeSkin'),
        submenu: [
          ...compactCharacterChoices(officialEntries, t('desktopCompanionMoreOfficialCharacters')),
          ...(customEntries.length ? [{ type: 'separator' as const },
            ...compactCharacterChoices(customEntries, t('desktopCompanionMoreMyCharacters'))] : []),
        ],
      },
      this.snooze
        ? { label: t('desktopCompanionWake'), click: () => this.wake() }
        : { label: t('desktopCompanionSnoozeToday'), click: () => this.snoozeFor(DesktopCompanionSnoozeMode.Quiet) },
      ...(this.options.openSettings ? [{ type: 'separator' as const }, { label: t('desktopCompanionSettings'), click: () => {
        this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.ContextMenu, interactionType: Interaction.OpenSettings });
        this.options.openSettings?.();
      } }] : []),
    ];
    this.contextMenu.show(entries);
  }

  private registerIpc(): void {
    const handle = (channel: string, callback: (value: unknown, sender: Electron.WebContents) => unknown) => {
      ipcMain.handle(channel, (event, value: unknown) => {
        this.assertSender(event.sender.id);
        if (event.senderFrame !== event.sender.mainFrame) throw new Error('Desktop companion IPC requires the main frame');
        return callback(value, event.sender);
      });
    };
    handle(DesktopCompanionIpc.ReportAnalytics, (value, sender) => {
      const event = normalizeCompanionAnalyticsEvent(value);
      if (!event) return;
      const source = this.analyticsSource(sender.id);
      // Renderer-owned task/drop interactions only; native events have one owner.
      if (event.action === AnalyticsAction.Task && [AnalyticsSource.Panel, AnalyticsSource.FileDrop, AnalyticsSource.Result].some(item => item === source)) {
        this.analytics.task(event, sender.id, source,
          source === AnalyticsSource.Panel ? this.panelJourneyId : undefined);
      } else if (event.action === AnalyticsAction.FileDrop && source === AnalyticsSource.FileDrop) {
        this.analytics.report({ ...event, source });
      } else if (event.action === AnalyticsAction.Action && event.interactionType === Interaction.Stop && source === AnalyticsSource.Result) {
        this.analytics.report({ ...event, source });
      } else if (event.action === AnalyticsAction.Action && event.interactionType === Interaction.LoginShown && isCompanionLoginSource(source)) {
        this.analytics.report({ ...event, source });
      }
    });
    handle(DesktopCompanionIpc.LoginStart, (value, sender) => {
      const source = this.analyticsSource(sender.id);
      const request = normalizeCompanionLoginStart(value);
      if (!request || !isCompanionLoginSource(source)) return;
      // The browser takes focus next; an unpinned card would close and lose what the user asked for.
      if (source === AnalyticsSource.Selection) this.selection.holdForLogin();
      else this.languageTools.holdForLogin(request.resume);
      this.login.begin(source, request);
    });
    handle(DesktopCompanionIpc.GetState, () => this.getState());
    handle(DesktopCompanionIpc.SetPreferences, (value, sender) => this.setPreferences(value as Partial<DesktopCompanionPreferences>, this.analyticsSource(sender.id)));
    handle(DesktopCompanionIpc.GetSelectionExcludedApps, () => getCompanionSelectionApps(this.preferences.selectionExcludedApps));
    handle(DesktopCompanionIpc.SetDraft, value => { this.setDraft(value); return this.getState(); });
    handle(DesktopCompanionIpc.SelectSession, value => { this.selectSession(value); return this.getState(); });
    handle(DesktopCompanionIpc.TaskStarted, (value, sender) => {
      if (sender.id !== this.panel?.webContents.id) return;
      if (typeof value !== 'string' || !value) return;
      this.hidePanel();
      this.followTask(value.slice(0, 200));
    });
    handle(DesktopCompanionIpc.ToggleOrb, value => this.toggleOrb(value === true));
    handle(DesktopCompanionIpc.TogglePanel, (_value, sender) => this.togglePanel(this.analyticsSource(sender.id)));
    handle(DesktopCompanionIpc.HidePanel, () => this.hidePanel());
    handle(DesktopCompanionIpc.PanelReady, (value, sender) => {
      const win = this.panel;
      if (!win || win.isDestroyed() || this.disposing || sender.id !== win.webContents.id || !this.panelVisible
        || value !== this.panelOpenRevision) return false;
      // A renderer remount may prepare the same opening again; do not show or focus twice.
      if (this.panelShowRevision === null) return win.isVisible();
      this.panelShowRevision = null;
      win.show();
      win.focus();
      return true;
    });
    handle(DesktopCompanionIpc.OpenMain, (value, sender) => {
      this.analytics.report({ action: AnalyticsAction.Action, source: this.analyticsSource(sender.id), interactionType: Interaction.OpenMain, hasSession: typeof value === 'string' && !!value });
      if (sender.id === this.selection.webContentsId) this.selection.hide();
      if (sender.id === this.results.webContentsId) this.results.hide();
      this.hidePanel();
      this.options.openMain(typeof value === 'string' ? value : null);
    });
    handle(DesktopCompanionIpc.OpenMainPage, (value, sender) => {
      if (value !== DesktopCompanionMainPage.Kits && value !== DesktopCompanionMainPage.Skills) return;
      this.analytics.report({ action: AnalyticsAction.Action, source: this.analyticsSource(sender.id),
        interactionType: value === DesktopCompanionMainPage.Kits ? Interaction.OpenKits : Interaction.OpenSkills });
      // Keep the destination until the main renderer is ready, including window recreation.
      this.pendingMainPage = value;
      this.hidePanel();
      this.options.openMain(null);
      const main = this.options.getMainWindow();
      if (main && !main.isDestroyed()) main.webContents.send(DesktopCompanionIpc.MainPageRequested);
    });
    handle(DesktopCompanionIpc.ConsumeMainPage, (_value, sender) => {
      if (sender.id !== this.options.getMainWindow()?.webContents.id) return null;
      const page = this.pendingMainPage;
      this.pendingMainPage = null;
      return page;
    });
    handle(DesktopCompanionIpc.ContextMenu, () => this.showContextMenu());
    handle(DesktopCompanionIpc.StageCommand, value => this.stage.handleCommand(value as DesktopCompanionStageCommand));
    handle(DesktopCompanionIpc.SelectionCommand, value => this.selection.handleCommand(value as DesktopCompanionSelectionCommand));
    handle(DesktopCompanionIpc.QuickAnswerStart, (value, sender) => this.quickAnswer.start(sender, value as CompanionQuickAnswerRequest, this.analyticsSource(sender.id)));
    handle(DesktopCompanionIpc.QuickAnswerAbort, value => { if (typeof value === 'string') this.quickAnswer.abort(value); });
    handle(DesktopCompanionIpc.RequestPermission, value => {
      if (value === CompanionPermissionValue.Accessibility) {
        this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.Settings, interactionType: Interaction.Permission });
        if (this.selection.requestPermission()) this.permissionGuide.open(CompanionPermissionValue.Accessibility);
      }
      return this.getState();
    });
    handle(DesktopCompanionIpc.CopyText, (value, sender) => {
      const result = copyCompanionText(value);
      this.analytics.report({ action: AnalyticsAction.Action, source: this.analyticsSource(sender.id), interactionType: Interaction.Copy,
        outcome: result.success ? AnalyticsOutcome.Success : AnalyticsOutcome.Failed });
      return result;
    });
    handle(DesktopCompanionIpc.RunContextAction, value => this.runContextAction(value));
    handle(DesktopCompanionIpc.DismissContextClipboard, value => this.dismissContextClipboard(value));

    const on = (channel: string, callback: (value: unknown, senderId: number) => void) => {
      ipcMain.on(channel, (event, value: unknown) => {
        if (event.senderFrame !== event.sender.mainFrame) return;
        try { this.assertSender(event.sender.id); } catch { return; }
        callback(value, event.sender.id);
      });
    };
    on(DesktopCompanionIpc.Drag, (value, senderId) => {
      if (senderId !== this.orb?.webContents.id) return;
      const payload = value as Partial<DesktopCompanionDragEvent> | null;
      if (payload?.phase && Object.values(DesktopCompanionDragPhase).includes(payload.phase)) this.move(payload.phase, payload.grab);
    });
    on(DesktopCompanionIpc.TaskUpdated, (_value, senderId) => {
      if (senderId !== this.orb?.webContents.id) return;
      if (this.sessionId) this.showTaskActivity();
    });
    on(DesktopCompanionIpc.PanelPassThrough, (value, senderId) => {
      if (!this.panel || this.panel.isDestroyed() || senderId !== this.panel.webContents.id) return;
      this.panel.setIgnoreMouseEvents(value === true, { forward: true });
    });
    on(DesktopCompanionIpc.PanelLoginVisible, (value, senderId) => {
      if (!this.panel || this.panel.isDestroyed() || senderId !== this.panel.webContents.id || typeof value !== 'boolean') return;
      if (this.panelLoginVisible === value) return;
      if (value) this.analytics.report({ action: AnalyticsAction.Action, source: AnalyticsSource.Panel, interactionType: Interaction.LoginShown });
      this.panelLoginVisible = value;
      this.positionPanel();
    });
    on(DesktopCompanionIpc.OrbHover, (value, senderId) => {
      if (senderId !== this.orb?.webContents.id || typeof value !== 'boolean') return;
      this.launcher.setOrbHover(value);
    });
    on(DesktopCompanionIpc.StagePassThrough, (value, senderId) => {
      if (senderId !== this.stage.webContentsId || typeof value !== 'boolean') return;
      this.stage.setPassThrough(value);
    });
    on(DesktopCompanionIpc.OrbFileDrag, (value, senderId) => {
      if (senderId !== this.orb?.webContents.id) return;
      const payload = value as { phase?: DesktopCompanionFileDragPhase; kinds?: CompanionFileKind[] } | null;
      if (payload?.phase && Object.values(DesktopCompanionFileDragPhase).includes(payload.phase)) {
        this.onOrbFileDrag(payload.phase, payload.kinds ?? []);
      }
    });
    on(DesktopCompanionIpc.ResizeSurface, (value, senderId) => {
      const size = value as CompanionSurfaceSize | null;
      if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return;
      if (this.panel && !this.panel.isDestroyed() && senderId === this.panel.webContents.id) this.setPanelContentSize(size);
      else if (senderId === this.stage.webContentsId) this.stage.setContentSize(size);
      else if (senderId === this.selection.webContentsId) this.selection.setContentSize(size);
      else if (senderId === this.languageTools.webContentsId) this.languageTools.setContentSize(size);
      else if (senderId === this.results.webContentsId) this.results.setContentSize(size);
    });
  }

  private analyticsSource(senderId: number): AnalyticsSource {
    if (senderId === this.orb?.webContents.id) return AnalyticsSource.Orb;
    if (senderId === this.panel?.webContents.id) return AnalyticsSource.Panel;
    if (senderId === this.stage.webContentsId) return AnalyticsSource.FileDrop;
    if (senderId === this.selection.webContentsId) return AnalyticsSource.Selection;
    if (senderId === this.languageTools.webContentsId) return AnalyticsSource.LanguageTools;
    if (senderId === this.results.webContentsId) return AnalyticsSource.Result;
    return AnalyticsSource.Settings;
  }
}
